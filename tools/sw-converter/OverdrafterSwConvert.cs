using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

class OverdrafterSwConvert
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static Dictionary<string, object> config;
    static string token;
    const int MaxResolveRounds = 8, DownloadConcurrency = 4, MaxReferencedBy = 20;
    static string Text(Dictionary<string, object> d, string key) { return Convert.ToString(d[key]); }
    static Dictionary<string, object> Map(object value) { return (Dictionary<string, object>)value; }
    static string SafeName(string name) { return ReferencePlan.SafeName(name); }
    static object Request(string url, string method, byte[] data, string contentType, bool auth)
    {
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.Method = method;
        request.Timeout = 120000;
        request.ReadWriteTimeout = 120000;
        if (auth) request.Headers[HttpRequestHeader.Authorization] = "Bearer " + token;
        if (data != null) {
            request.ContentType = contentType;
            request.ContentLength = data.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(data, 0, data.Length);
        }
        using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
        using (Stream stream = response.GetResponseStream()) {
            if (method == "PUT") return null;
            if (method == "GET") { using (MemoryStream buffer = new MemoryStream()) { stream.CopyTo(buffer); return buffer.ToArray(); } }
            using (StreamReader reader = new StreamReader(stream)) { string body = reader.ReadToEnd(); return body.Length == 0 ? null : Json.DeserializeObject(body); }
        }
    }
    static Dictionary<string, object> Post(string action, object body)
    {
        string url = Text(config, "apiBase").TrimEnd('/') + "/api/native-conversion?action=" + action;
        return Map(Request(url, "POST", System.Text.Encoding.UTF8.GetBytes(Json.Serialize(body)), "application/json", true));
    }
    // The converter owns one separate, hidden SOLIDWORKS process. It never attaches to a SOLIDWORKS session it did not
    // start: the instance is found by the process id it launched (ROT name SolidWorks_PID_<pid>), not GetActiveObject.
    static Process ownedProcess;
    static SldWorks ownedSw;
    static int ownedJobs;
    [DllImport("ole32.dll")]
    static extern int CreateBindCtx(uint reserved, out System.Runtime.InteropServices.ComTypes.IBindCtx context);
    static string PidFilePath() { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "owned-sw.pid"); }
    static int ConfigSeconds(string key, int fallback, int min, int max) { return SessionRules.ConfigSeconds(config, key, fallback, min, max); }
    // The first SOLIDWORKS in the Running Object Table whose process id the filter accepts.
    static SldWorks FindSw(Func<int, bool> accept)
    {
        System.Runtime.InteropServices.ComTypes.IBindCtx context = null;
        System.Runtime.InteropServices.ComTypes.IRunningObjectTable rot = null;
        System.Runtime.InteropServices.ComTypes.IEnumMoniker monikers = null;
        try {
            CreateBindCtx(0, out context);
            context.GetRunningObjectTable(out rot);
            rot.EnumRunning(out monikers);
            System.Runtime.InteropServices.ComTypes.IMoniker[] moniker = new System.Runtime.InteropServices.ComTypes.IMoniker[1];
            while (monikers.Next(1, moniker, IntPtr.Zero) == 0) {
                object app = null;
                try {
                    string display = null; int pid;
                    // Other programs' entries can fail in any way; one bad entry must not end the scan.
                    try { moniker[0].GetDisplayName(context, null, out display); } catch (Exception) { continue; }
                    if (SessionRules.TryParseMonikerPid(display, out pid) && accept(pid)) rot.GetObject(moniker[0], out app);
                } finally { try { Marshal.ReleaseComObject(moniker[0]); } catch (Exception) { } }
                if (app != null) return (SldWorks)app;
            }
        } finally {
            if (monikers != null) Marshal.ReleaseComObject(monikers);
            if (rot != null) Marshal.ReleaseComObject(rot);
            if (context != null) Marshal.ReleaseComObject(context);
        }
        return null;
    }
    // The process id recorded for the converter's own SOLIDWORKS, or 0.
    static int RecordedOwnPid()
    {
        int pid; long ticks;
        try {
            if (!File.Exists(PidFilePath()) || !SessionRules.ParsePidFile(File.ReadAllText(PidFilePath()), out pid, out ticks)) return 0;
            // A recycled pid (the same number, a different process) is not ours.
            using (Process process = Process.GetProcessById(pid)) return SessionRules.SameProcessStart(ticks, process.StartTime.ToUniversalTime().Ticks) ? pid : 0;
        } catch (Exception) { return 0; }
    }
    // After a hard stop (task stopped, logoff) the previous runner's own SOLIDWORKS can be left behind. Only the
    // process recorded in the pid file (same pid, name and start time) is ever killed. The record is removed only when
    // that process is gone; false means one could not be stopped.
    static bool KillOrphan()
    {
        try {
            int pid; long ticks;
            if (!File.Exists(PidFilePath())) return true;
            if (!SessionRules.ParsePidFile(File.ReadAllText(PidFilePath()), out pid, out ticks)) { File.Delete(PidFilePath()); return true; }
            Process orphan = null;
            try { orphan = Process.GetProcessById(pid); } catch (ArgumentException) { }
            if (orphan != null) {
                using (orphan) {
                    if (String.Equals(orphan.ProcessName, "SLDWORKS", StringComparison.OrdinalIgnoreCase) && SessionRules.SameProcessStart(ticks, orphan.StartTime.ToUniversalTime().Ticks)) {
                        orphan.Kill();
                        if (!orphan.WaitForExit(15000)) return false;
                        Console.Error.WriteLine("{0:o} Stopped an own SOLIDWORKS left by an earlier run", DateTime.UtcNow);
                    }
                }
            }
            File.Delete(PidFilePath());
            return true;
        } catch (Exception) { return false; }
    }
    static SldWorks StartOwnSw()
    {
        if (!KillOrphan()) throw new InvalidOperationException("An earlier own SOLIDWORKS could not be stopped");
        Directory.CreateDirectory(Text(config, "tempRoot"));
        ProcessStartInfo info = new ProcessStartInfo(Text(config, "swExe"), "/r");
        info.UseShellExecute = true; info.WindowStyle = ProcessWindowStyle.Hidden;
        Process process = Process.Start(info);
        if (process == null) throw new InvalidOperationException("Own SOLIDWORKS could not be started");
        ownedProcess = process; ownedJobs = 0;
        try { File.WriteAllText(PidFilePath(), SessionRules.FormatPidFile(process.Id, process.StartTime.ToUniversalTime().Ticks)); }
        catch (Exception) { StopOwnSw(); throw new InvalidOperationException("Own SOLIDWORKS could not be recorded"); }
        Stopwatch timer = Stopwatch.StartNew();
        int limit = ConfigSeconds("startupTimeoutSeconds", SessionRules.DefaultStartupSeconds, 30, 900);
        while (timer.Elapsed.TotalSeconds < limit) {
            Thread.Sleep(1000);
            if (process.HasExited) { StopOwnSw(); throw new InvalidOperationException("Own SOLIDWORKS process exited at startup"); }
            try {
                int own = process.Id;
                SldWorks sw = FindSw(delegate(int pid) { return pid == own; });
                if (sw == null) continue;
                bool same = false;
                // A registered but not yet ready SOLIDWORKS can hang a call; the watchdog kills our own process then.
                WatchedOn(process, SessionRules.PingSeconds * 2, delegate {
                    same = sw.GetProcessID() == own;
                    if (!same) return;
                    sw.Visible = false; sw.UserControl = false;
                    sw.DocumentVisible(false, (int)swDocumentTypes_e.swDocPART);
                    sw.DocumentVisible(false, (int)swDocumentTypes_e.swDocASSEMBLY);
                });
                if (!same) { StopOwnSw(); throw new InvalidOperationException("Own SOLIDWORKS process id mismatch"); }
                ownedSw = sw;
                Console.WriteLine("{0:o} Own SOLIDWORKS started", DateTime.UtcNow);
                return sw;
            } catch (COMException) { /* registered but not ready for calls yet; try again until the startup limit */ }
        }
        StopOwnSw();
        throw new InvalidOperationException("Own SOLIDWORKS did not start in " + limit + "s (a second session may be unavailable under the license)");
    }
    // Kill only the given process (always one this runner started).
    static void KillProcess(Process process)
    {
        try { if (process != null && !process.HasExited) process.Kill(); } catch (Exception) { }
    }
    // Runs a SOLIDWORKS call with a watchdog: if it does not return in time, the process captured now (our own) is
    // killed so the blocked COM call fails and the instance is restarted.
    static void WatchedOn(Process process, int seconds, Action action)
    {
        object gate = new object(); bool done = false;
        using (Timer watchdog = new Timer(delegate {
            lock (gate) { if (done) return; Console.Error.WriteLine("{0:o} SOLIDWORKS did not respond in {1}s; restarting it", DateTime.UtcNow, seconds); KillProcess(process); }
        }, null, seconds * 1000, Timeout.Infinite))
            try { action(); } finally { lock (gate) { done = true; } }
    }
    static void Watched(int seconds, Action action) { WatchedOn(ownedProcess, seconds, action); }
    // Close the documents the runner opened (inside its temp folder). Returns false when anything else is open: a
    // document that is not the runner's (for example a file the user opened by double-click that landed in this
    // instance) is never closed.
    static bool CloseOwnDocuments(SldWorks sw, Process process)
    {
        bool onlyOurs = false;
        WatchedOn(process, SessionRules.PingSeconds * 2, delegate {
            object[] open = sw.GetDocuments() as object[];
            bool foreign = false;
            string root = LongPath(Text(config, "tempRoot"));
            if (open != null) foreach (object entry in open) {
                ModelDoc2 doc = (ModelDoc2)entry;
                string path = doc.GetPathName();
                if (!String.IsNullOrEmpty(path) && Inside(LongPath(path), root)) sw.CloseDoc(doc.GetTitle());
                else foreign = true;
            }
            onlyOurs = !foreign;
        });
        return onlyOurs;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetLongPathName(string shortPath, System.Text.StringBuilder longPath, int size);
    // Long form of an existing path (8.3 short names such as BLAINE~1 expanded), so the two sides of a comparison agree.
    static string LongPath(string path)
    {
        System.Text.StringBuilder buffer = new System.Text.StringBuilder(1024);
        int length = GetLongPathName(path, buffer, buffer.Capacity);
        return length > 0 && length < buffer.Capacity ? buffer.ToString() : path;
    }
    // The user took over this instance (a document we did not open is in it): make it a normal visible session, let it
    // go without closing or killing anything, and forget it so the next job gets a fresh one.
    static void HandOver()
    {
        SldWorks sw = Interlocked.Exchange(ref ownedSw, null);
        Process process = Interlocked.Exchange(ref ownedProcess, null);
        // Forget the record first, so no later start can mistake the user's session for an orphan; if the file cannot be
        // removed it is overwritten with something that never matches.
        try { if (File.Exists(PidFilePath())) File.Delete(PidFilePath()); } catch (Exception) { }
        try { if (File.Exists(PidFilePath())) File.WriteAllText(PidFilePath(), "handed-over"); } catch (Exception) { }
        if (sw != null) {
            try {
                if (process != null) WatchedOn(process, SessionRules.PingSeconds, delegate {
                    sw.DocumentVisible(true, (int)swDocumentTypes_e.swDocPART);
                    sw.DocumentVisible(true, (int)swDocumentTypes_e.swDocASSEMBLY);
                    sw.Visible = true; sw.UserControl = true;
                });
            } catch (Exception) { }
            try { Marshal.FinalReleaseComObject(sw); } catch (Exception) { }
        }
        if (process != null) process.Dispose();
        try { Console.Error.WriteLine("{0:o} A document the runner did not open appeared in its SOLIDWORKS; handed that instance to the user", DateTime.UtcNow); } catch (Exception) { }
    }
    // Quit our SOLIDWORKS cleanly (close our documents, ExitApp), then kill it if it does not exit. An instance holding
    // a document that is not ours is handed over instead of quit.
    static void StopOwnSw()
    {
        Process process = Interlocked.Exchange(ref ownedProcess, null);
        SldWorks sw = Interlocked.Exchange(ref ownedSw, null);
        if (process == null) return;
        bool gone = false;
        try {
            if (sw == null) KillProcess(process);
            else if (!process.HasExited) {
                bool ours = false;
                try { ours = CloseOwnDocuments(sw, process); } catch (Exception) { }
                // Unknown counts as not ours, unless the process is already gone.
                if (!ours && !process.HasExited) {
                    ownedSw = sw; ownedProcess = process;
                    HandOver();
                    return;
                }
                try { WatchedOn(process, SessionRules.PingSeconds, delegate { sw.ExitApp(); }); } catch (Exception) { }
            }
            if (!process.HasExited && !process.WaitForExit(30000)) KillProcess(process);
            gone = process.HasExited || process.WaitForExit(10000);
        } catch (Exception) { KillProcess(process); try { gone = process.HasExited; } catch (Exception) { } }
        if (sw != null) { try { Marshal.FinalReleaseComObject(sw); } catch (Exception) { } }
        process.Dispose();
        // The record stays while the process might still be alive, so the next start can clean it up.
        if (gone) { try { if (File.Exists(PidFilePath())) File.Delete(PidFilePath()); } catch (Exception) { } }
    }
    static bool Reachable(SldWorks sw)
    {
        bool ok = false;
        try { Watched(SessionRules.PingSeconds, delegate { ok = ownedProcess != null && sw.GetProcessID() == ownedProcess.Id; }); } catch (Exception) { ok = false; }
        return ok;
    }
    // A healthy, empty own instance: starts it, or restarts it when it crashed, hung, was taken over by the user, or has
    // served enough jobs. Runs before every claim, so a startup problem never uses up a job attempt.
    static SldWorks EnsureSw()
    {
        if (ownedSw != null) {
            Process process = ownedProcess;
            bool exited = process == null || process.HasExited;
            bool reachable = !exited && Reachable(ownedSw);
            bool clean = true;
            if (!exited && reachable) { try { clean = CloseOwnDocuments(ownedSw, process); } catch (Exception) { reachable = false; } }
            if (!clean) HandOver();
            else if (!SessionRules.ShouldRecycle(exited, reachable, ownedJobs, ConfigSeconds("recycleAfterJobs", SessionRules.DefaultRecycleJobs, 0, 100000))) return ownedSw;
            else {
                Console.WriteLine("{0:o} Restarting own SOLIDWORKS ({1})", DateTime.UtcNow, exited ? "exited" : !reachable ? "unreachable" : "recycle");
                StopOwnSw();
            }
        }
        return StartOwnSw();
    }
    // Empty our own instance after every job. A failure or a foreign document means the instance is not reused.
    static void CleanOwnDocuments(SldWorks sw, Process process)
    {
        try {
            if (!CloseOwnDocuments(sw, process)) HandOver();
        } catch (Exception ex) {
            Console.Error.WriteLine("{0:o} Own SOLIDWORKS cleanup failed ({1}); restarting it", DateTime.UtcNow, ex.GetType().Name);
            StopOwnSw();
        }
    }
    // Diagnostic detail without URLs, tokens or paths: HTTP status, COM HRESULT, or the message of our own errors.
    static string Describe(Exception ex)
    {
        WebException web = ex as WebException;
        if (web != null) { HttpWebResponse r = web.Response as HttpWebResponse; return r != null ? "http " + (int)r.StatusCode : web.Status.ToString(); }
        if (ex is COMException) return "hresult 0x" + ex.HResult.ToString("X8");
        if (ex is InvalidOperationException) return ex.Message;
        return "";
    }
    static bool Inside(string path, string folder)
    {
        string root = Path.GetFullPath(folder).TrimEnd('\\') + "\\";
        return Path.GetFullPath(path).StartsWith(root, StringComparison.OrdinalIgnoreCase);
    }
    // Direct references stored in a native file (full stored paths, as written on the uploader's machine).
    static List<string> StoredReferences(SldWorks sw, string file)
    {
        List<string> stored = new List<string>();
        object raw = null;
        // A hostile or corrupt upload must not be able to hang the runner: watched when this is our own instance.
        if (sw == ownedSw && ownedProcess != null) WatchedOn(ownedProcess, SessionRules.PingSeconds * 2, delegate { raw = sw.GetDocumentDependencies2(file, false, false, false); });
        else raw = sw.GetDocumentDependencies2(file, false, false, false);
        object[] deps = raw as object[];
        if (deps == null) { string[] typed = raw as string[]; if (typed != null) deps = typed; }
        if (deps == null) return stored;
        for (int i = 0; i + 1 < deps.Length; i += 2) {
            string path = Convert.ToString(deps[i + 1]);
            if (!String.IsNullOrEmpty(path)) stored.Add(path);
        }
        return stored;
    }
    // Same rule as the server's resolve validation: a bare .sldprt/.sldasm name of at most 255 characters.
    static bool ResolvableName(string name)
    {
        if (String.IsNullOrEmpty(name) || name.Length > 255 || name.Contains("..") || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
        string ext = Path.GetExtension(name).ToLowerInvariant();
        return ext == ".sldprt" || ext == ".sldasm";
    }
    // The "error" code of an API error response, or null.
    static string ErrorCode(WebException ex)
    {
        HttpWebResponse response = ex.Response as HttpWebResponse;
        if (response == null) return null;
        try {
            using (Stream stream = response.GetResponseStream()) using (StreamReader reader = new StreamReader(stream)) {
                Dictionary<string, object> body = Json.DeserializeObject(reader.ReadToEnd()) as Dictionary<string, object>;
                return body != null && body.ContainsKey("error") ? Convert.ToString(body["error"]) : null;
            }
        } catch { return null; }
    }
    // Download into memory concurrently; the plan validates and writes each distinct target serially.
    static void DownloadAll(List<ReferencePlan.Download> downloads)
    {
        Parallel.ForEach(downloads, new ParallelOptions { MaxDegreeOfParallelism = DownloadConcurrency }, delegate(ReferencePlan.Download download) {
            try { download.Bytes = (byte[])Request(download.Url, "GET", null, null, false); }
            catch (Exception ex) { download.Error = ex; download.Status = HttpStatus(ex); }
        });
    }
    // The HTTP status of a failed request (the plan refreshes URLs failing with 400, 401 or 403), or 0.
    static int HttpStatus(Exception error)
    {
        WebException web = error as WebException;
        HttpWebResponse response = web == null ? null : web.Response as HttpWebResponse;
        return response == null ? 0 : (int)response.StatusCode;
    }
    static Dictionary<string, object> Resolve(string id, List<string> batch, Dictionary<string, List<string>> referencers)
    {
        Dictionary<string, object> referencedBy = new Dictionary<string, object>();
        foreach (string name in batch) if (referencers[name].Count > 0) referencedBy[name] = referencers[name].ToArray();
        return Post("resolve", new { id = id, worker = Text(config, "workerId"), names = batch.ToArray(), referencedBy = referencedBy });
    }
    // Resolve missing references through the server's project tier, then its owner tier in the same organization.
    // Ambiguous names stay missing. Only an unavailable resolve action uses ambiguity-checked claim siblings, and
    // never for a name the server reported ambiguous or missing.
    static void ResolveReferences(SldWorks sw, string id, string folder, string source, List<ReferencePlan.Sibling> siblings)
    {
        ReferencePlan.State state = new ReferencePlan.State();
        state.Present.Add(source);
        HashSet<string> asked = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        List<string> scan = new List<string>(Directory.GetFiles(folder));
        for (int round = 0; ; round++) {
            List<string> wanted = new List<string>();
            Dictionary<string, List<string>> referencers = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            foreach (string file in scan) {
                string ext = Path.GetExtension(file).ToLowerInvariant();
                if (ext != ".sldasm" && ext != ".sldprt") continue;
                string fileName = Path.GetFileName(file);
                foreach (string stored in StoredReferences(sw, file)) {
                    string referenceName = Path.GetFileName(stored);
                    if (!ResolvableName(referenceName) || state.Present.Contains(referenceName)) continue;
                    if (asked.Add(referenceName)) { wanted.Add(referenceName); referencers[referenceName] = new List<string>(); }
                    List<string> by;
                    if (referencers.TryGetValue(referenceName, out by) && ResolvableName(fileName) && by.Count < MaxReferencedBy
                        && !by.Exists(delegate(string known) { return String.Equals(known, fileName, StringComparison.OrdinalIgnoreCase); })) by.Add(fileName);
                }
            }
            if (wanted.Count == 0) return;
            if (round >= MaxResolveRounds) throw new ResolveLimitException("Reference resolution exceeded " + MaxResolveRounds + " rounds");
            ReferencePlan.Io io = new ReferencePlan.Io();
            io.Resolve = delegate(List<string> batch) {
                try {
                    Dictionary<string, object> response = Resolve(id, batch, referencers);
                    if (response == null) throw new InvalidOperationException("Invalid resolve response");
                    return response;
                } catch (WebException ex) {
                    string code = ErrorCode(ex);
                    if (code != "resolution_unavailable" && code != "invalid_action") throw;
                    Console.Error.WriteLine("{0:o} {1} reference resolution unavailable ({2}); using siblings only", DateTime.UtcNow, id, code);
                    return null;
                }
            };
            io.Download = DownloadAll;
            io.Save = delegate(string name, byte[] bytes) {
                string target = Path.Combine(folder, SafeName(name));
                if (!Inside(target, folder)) throw new InvalidOperationException("Invalid file name");
                File.WriteAllBytes(target, bytes);
            };
            io.Log = delegate(string message) { Console.Error.WriteLine("{0:o} {1} {2}", DateTime.UtcNow, id, message); };
            List<string> downloaded = new List<string>();
            if (!ReferencePlan.ResolveRound(state, wanted, siblings, io, downloaded)) return;
            scan = downloaded.ConvertAll(delegate(string name) { return Path.Combine(folder, name); });
        }
    }
    // Reference isolation: rewrite every stored reference in the downloaded files (temp copies only) to the copy in the
    // job folder, or to <job>\_missing\<name> when the job has no such file, so SOLIDWORKS never loads a file from
    // the Workstation disk via a stored absolute path.
    static void IsolateReferences(SldWorks sw, string folder)
    {
        string missingDir = Path.Combine(folder, "_missing");
        foreach (string file in Directory.GetFiles(folder)) {
            string ext = Path.GetExtension(file).ToLowerInvariant();
            if (ext != ".sldasm" && ext != ".sldprt") continue;
            foreach (string stored in StoredReferences(sw, file)) {
                string referenceName = Path.GetFileName(stored);
                if (String.IsNullOrEmpty(referenceName) || referenceName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) continue;
                string local = Path.Combine(folder, referenceName);
                string target = File.Exists(local) ? local : Path.Combine(missingDir, referenceName);
                if (String.Equals(stored, target, StringComparison.OrdinalIgnoreCase)) continue;
                if (!sw.ReplaceReferencedDocument(file, stored, target)) throw new InvalidOperationException("Could not isolate a reference");
            }
        }
    }
    // SOLIDWORKS resolves references to documents already in memory by file name first. Our own instance is emptied
    // after every job, so this is an invariant check: refuse to run if a job file name is open from somewhere else.
    static void EnsureNoConflictingOpenDocuments(SldWorks sw, string folder)
    {
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string file in Directory.GetFiles(folder)) names.Add(Path.GetFileName(file));
        object[] open = sw.GetDocuments() as object[];
        if (open == null) return;
        foreach (object entry in open) {
            string path = ((ModelDoc2)entry).GetPathName();
            if (!String.IsNullOrEmpty(path) && names.Contains(Path.GetFileName(path)) && !Inside(path, folder))
                throw new InvalidOperationException("A same-named document is open in SOLIDWORKS");
        }
    }
    static string HashFile(string path)
    {
        using (SHA256 sha = SHA256.Create()) using (Stream stream = File.OpenRead(path))
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }
    // Reporting only (as are the export-state helpers below): never fail a conversion because a state cannot be read.
    static string ActiveConfigurationName(ModelDoc2 doc)
    {
        try {
            Configuration active = (Configuration)doc.ConfigurationManager.ActiveConfiguration;
            return active == null ? null : ReferencePlan.ReportableConfiguration(active.Name);
        } catch (Exception) { return null; }
    }
    // A component's own state. Failed load is claimed only for a component SOLIDWORKS reports as resolved (not
    // lightweight, whose model is legitimately not loaded) that still has no model; an unreadable state counts as exported.
    static ReferencePlan.ExportState OwnExportState(Component2 component)
    {
        try {
            if (component.IsSuppressed()) return ReferencePlan.ExportState.Suppressed;
            if (component.IsEnvelope()) return ReferencePlan.ExportState.Excluded;
            int suppression = component.GetSuppression();
            bool resolved = suppression == (int)swComponentSuppressionState_e.swComponentResolved
                || suppression == (int)swComponentSuppressionState_e.swComponentFullyResolved;
            if (resolved && component.GetModelDoc2() == null) return ReferencePlan.ExportState.FailedLoad;
            return ReferencePlan.ExportState.Exported;
        } catch (Exception) { return ReferencePlan.ExportState.Exported; }
    }
    // The instance's effective state: a suppressed, envelope or unloaded ancestor decides before the component itself.
    static ReferencePlan.ExportState InstanceExportState(Component2 component)
    {
        List<Component2> chain = new List<Component2>();
        try {
            for (Component2 current = component; current != null && chain.Count < 64; current = current.GetParent() as Component2) chain.Add(current);
        } catch (Exception) { }
        ReferencePlan.ExportState state = ReferencePlan.ExportState.Exported;
        for (int i = chain.Count - 1; i >= 0; i--) state = ReferencePlan.Inherit(state, OwnExportState(chain[i]));
        return state;
    }
    static void RunJob(SldWorks sw, Dictionary<string, object> job)
    {
        string id = Text(job, "id"), name = "unknown", folder = null;
        ModelDoc2 doc = null;
        Stopwatch timer = Stopwatch.StartNew();
        string result = "failed";
        bool searchRules = false, restoreSearchRules = false, restoreStepAp = false;
        int stepAp = 0;
        // Watchdog for the whole job: a hung export kills our own SOLIDWORKS, the blocked call fails and the next job gets a fresh one.
        Process jobProcess = ownedProcess;
        object jobGate = new object(); bool jobDone = false;
        Timer jobWatchdog = new Timer(delegate {
            lock (jobGate) { if (jobDone) return; Console.Error.WriteLine("{0:o} {1} job exceeded its time limit; restarting own SOLIDWORKS", DateTime.UtcNow, id); KillProcess(jobProcess); }
        }, null, Timeout.Infinite, Timeout.Infinite);
        int jobSeconds = ConfigSeconds("jobTimeoutSeconds", SessionRules.DefaultJobSeconds, 60, 14400);
        try {
            if (ownedProcess == null || ownedProcess.HasExited || sw != ownedSw || sw.GetProcessID() != ownedProcess.Id) throw new InvalidOperationException("Not the converter's own SOLIDWORKS");
            Guid parsed;
            if (!Guid.TryParse(id, out parsed)) throw new InvalidOperationException("Invalid conversion id");
            folder = Path.Combine(Text(config, "tempRoot"), parsed.ToString());
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
            Directory.CreateDirectory(folder);
            name = SafeName(Text(job, "sourceFileName"));
            string source = Path.Combine(folder, name);
            File.WriteAllBytes(source, (byte[])Request(Text(job, "sourceUrl"), "GET", null, null, false));
            List<ReferencePlan.Sibling> siblings = new List<ReferencePlan.Sibling>();
            foreach (object item in (object[])job["siblings"]) {
                Dictionary<string, object> sibling = Map(item);
                siblings.Add(new ReferencePlan.Sibling(SafeName(Text(sibling, "fileName")), Text(sibling, "url")));
            }
            string ext = Path.GetExtension(name).ToLowerInvariant();
            int type = ext == ".sldprt" ? (int)swDocumentTypes_e.swDocPART : ext == ".sldasm" ? (int)swDocumentTypes_e.swDocASSEMBLY : 0;
            if (type == 0) throw new InvalidOperationException("Unsupported source type");
            ResolveReferences(sw, id, folder, name, siblings);
            // Armed once downloads are done, so a slow network never counts against the hang limit.
            jobWatchdog.Change(jobSeconds * 1000, Timeout.Infinite);
            IsolateReferences(sw, folder);
            EnsureNoConflictingOpenDocuments(sw, folder);
            // Folder search rules would look in the user's Referenced Documents folders first; off for the job, restored after.
            searchRules = sw.GetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules);
            sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules, false);
            restoreSearchRules = true;
            int errors = 0, warnings = 0;
            doc = (ModelDoc2)sw.OpenDoc6(source, type, (int)swOpenDocOptions_e.swOpenDocOptions_Silent | (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly, "", ref errors, ref warnings);
            if (doc == null) throw new InvalidOperationException("SOLIDWORKS could not open source");
            List<string> missing = new List<string>();
            // The configuration SOLIDWORKS opened (the one last saved) is the one exported; sent for parts too.
            string configuration = ActiveConfigurationName(doc);
            List<ReferencePlan.Instance> instances = new List<ReferencePlan.Instance>();
            if (type == (int)swDocumentTypes_e.swDocASSEMBLY) {
                HashSet<string> folderNames = ReferencePlan.JobFolderNames(Directory.GetFiles(folder));
                object[] components = ((AssemblyDoc)doc).GetComponents(false) as object[];
                if (components != null) foreach (object entry in components) {
                    Component2 component = (Component2)entry;
                    // Only a file that cannot be found is missing. SOLIDWORKS silently suppresses components whose file is
                    // missing, so a suppressed component still counts when its file does not exist.
                    string reference = component.GetPathName();
                    if (String.IsNullOrEmpty(reference)) continue;
                    bool suppressed = component.IsSuppressed();
                    // A suppressed component's path can be the as-saved one, so it is matched to the job folder by bare name.
                    string present = ReferencePlan.JobFolderName(reference, folderNames);
                    bool presentSuppressed = suppressed && present != null;
                    // Files present in the job folder are checked for dropped geometry (reported by bare name only).
                    if (presentSuppressed || (File.Exists(reference) && Inside(reference, folder)))
                        instances.Add(new ReferencePlan.Instance(present != null ? present : Path.GetFileName(reference), InstanceExportState(component)));
                    if (suppressed && (presentSuppressed || File.Exists(reference))) continue;
                    if (File.Exists(reference)) {
                        // Safety net for the isolation above: never export geometry loaded from outside the job folder.
                        if (!Inside(reference, folder)) throw new InvalidOperationException("A reference resolved outside the job folder");
                        continue;
                    }
                    string referenceName = Path.GetFileName(reference);
                    if (!missing.Contains(referenceName)) missing.Add(referenceName);
                }
            }
            // The STEP preference is saved in the user's settings when SOLIDWORKS exits, so it is put back after the job.
            stepAp = sw.GetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swStepAP); restoreStepAp = true;
            sw.SetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swStepAP, 214);
            // SOLIDWORKS names the STEP product after the output file, so keep the part's own name (the viewer shows it).
            string outFolder = Path.Combine(folder, "out"); Directory.CreateDirectory(outFolder);
            string step = Path.Combine(outFolder, Path.GetFileNameWithoutExtension(name) + ".step"); errors = 0; warnings = 0;
            bool saved = doc.Extension.SaveAs(step, (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)swSaveAsOptions_e.swSaveAsOptions_Silent | (int)swSaveAsOptions_e.swSaveAsOptions_Copy, null, ref errors, ref warnings);
            if (!saved || !File.Exists(step) || new FileInfo(step).Length == 0) throw new InvalidOperationException("STEP export failed");
            sw.CloseDoc(doc.GetTitle()); doc = null;
            // The SOLIDWORKS part is done: stop the hang watchdog so a slow upload cannot kill the instance and fail a finished job.
            lock (jobGate) { jobDone = true; }
            jobWatchdog.Change(Timeout.Infinite, Timeout.Infinite);
            string swVersion = sw.RevisionNumber();
            Dictionary<string, object> upload = Map(job["upload"]);
            byte[] bytes = File.ReadAllBytes(step);
            Request(Text(upload, "signedUrl"), "PUT", bytes, "application/octet-stream", false);
            List<object> dropped = new List<object>();
            foreach (ReferencePlan.Dropped item in ReferencePlan.DroppedReferences(instances, name))
                dropped.Add(new { name = item.Name, reason = item.Reason, instances = item.Instances });
            if (dropped.Count > 0) Console.Error.WriteLine("{0:o} {1} dropped references: {2}", DateTime.UtcNow, id, dropped.Count);
            Post("complete", new { id = id, worker = Text(config, "workerId"), stepPath = Text(upload, "path"), stepSha256 = HashFile(step), stepBytes = bytes.LongLength, swVersion = swVersion, missingReferences = missing.ToArray(),
                exportedConfiguration = configuration, droppedReferences = dropped.ToArray() });
            result = "succeeded";
        } catch (Exception ex) {
            string message = ex is ResolveLimitException ? ex.Message : ex is WebException ? "Network request failed" : ex is COMException ? "SOLIDWORKS operation failed" : ex is IOException ? "File operation failed" : "Conversion failed";
            Console.Error.WriteLine("{0:o} {1} job error: {2} {3}", DateTime.UtcNow, id, ex.GetType().Name, Describe(ex));
            try { Post("fail", new { id = id, worker = Text(config, "workerId"), error = message }); } catch { result = "failed (report failed)"; }
        } finally {
            if (doc != null) { try { sw.CloseDoc(doc.GetTitle()); } catch { } }
            lock (jobGate) { jobDone = true; }
            jobWatchdog.Dispose();
            try {
                WatchedOn(jobProcess, SessionRules.PingSeconds, delegate {
                    if (restoreSearchRules) sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules, searchRules);
                    if (restoreStepAp) sw.SetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swStepAP, stepAp);
                });
            } catch { }
            ownedJobs++;
            CleanOwnDocuments(sw, jobProcess);
            if (folder != null) { try { if (Directory.Exists(folder)) Directory.Delete(folder, true); } catch { } }
            Console.WriteLine("{0:o} {1} {2} {3}ms {4}", DateTime.UtcNow, id, name.Replace('\r', '_').Replace('\n', '_'), timer.ElapsedMilliseconds, result);
        }
    }
    class BomQuantity
    {
        public string file { get; set; }
        public string configuration { get; set; }
        public int quantity { get; set; }
    }
    static void CountBom(Dictionary<string, BomQuantity> counts, string file, string configuration)
    {
        string key = file + "|" + configuration;
        BomQuantity item;
        if (!counts.TryGetValue(key, out item)) {
            item = new BomQuantity { file = file, configuration = configuration, quantity = 0 };
            counts.Add(key, item);
        }
        item.quantity++;
    }
    static List<BomQuantity> SortedBom(Dictionary<string, BomQuantity> counts)
    {
        List<BomQuantity> result = new List<BomQuantity>(counts.Values);
        result.Sort(delegate(BomQuantity a, BomQuantity b) {
            int file = String.CompareOrdinal(a.file, b.file);
            return file != 0 ? file : String.CompareOrdinal(a.configuration, b.configuration);
        });
        return result;
    }
    static void WalkBom(Component2 parent, int depth, bool included, List<object> components,
        Dictionary<string, BomQuantity> parts, Dictionary<string, BomQuantity> top)
    {
        object[] children = parent.GetChildren() as object[];
        if (children == null) return;
        foreach (object entry in children) {
            Component2 component = (Component2)entry;
            string path = component.GetPathName() ?? "";
            string file = Path.GetFileName(path);
            string configuration = component.ReferencedConfiguration ?? "";
            bool suppressed = component.IsSuppressed(), excluded = component.ExcludeFromBOM;
            bool assembly = String.Equals(Path.GetExtension(file), ".sldasm", StringComparison.OrdinalIgnoreCase);
            components.Add(new { file = file, configuration = configuration, name = component.Name2, depth = depth,
                suppressed = suppressed, excludeFromBOM = excluded, isVirtual = component.IsVirtual,
                fileExists = File.Exists(path), isAssembly = assembly });
            bool count = included && !suppressed && !excluded;
            if (count && depth == 1) CountBom(top, file, configuration);
            if (count && !assembly) CountBom(parts, file, configuration);
            WalkBom(component, depth + 1, count, components, parts, top);
        }
    }
    static object ReadSwBom(SldWorks sw, ModelDoc2 doc, string configuration)
    {
        string template = sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swFileLocationsBOMTemplates);
        if (template == null || !template.EndsWith(".sldbomtbt", StringComparison.OrdinalIgnoreCase)) template = "";
        BomTableAnnotation bom = doc.Extension.InsertBomTable3(template, 0, 0,
            (int)swBomType_e.swBomType_PartsOnly, configuration, false, 0, false);
        if (bom == null) throw new InvalidOperationException("Could not insert BOM table");
        TableAnnotation table = (TableAnnotation)bom;
        List<string[]> rows = new List<string[]>();
        for (int row = 0; row < table.RowCount; row++) {
            string[] cells = new string[table.ColumnCount];
            for (int column = 0; column < cells.Length; column++) {
                cells[column] = table.get_Text(row, column);
                if (cells[column] != null && System.Text.RegularExpressions.Regex.IsMatch(cells[column], @"[A-Za-z]:[\\/]|\\\\"))
                    throw new InvalidOperationException("BOM table contains a path");
            }
            rows.Add(cells);
        }
        if (rows.Count == 0) throw new InvalidOperationException("BOM table has no header");
        string[] headers = rows[0]; rows.RemoveAt(0);
        return new { configuration = configuration, headers = headers, rows = rows };
    }
    static int ExportBom(string[] args)
    {
        SldWorks sw;
        try {
            // The user's session: any SOLIDWORKS except the converter's own hidden instance.
            int own = RecordedOwnPid();
            sw = FindSw(delegate(int pid) { return pid != own; });
            if (sw == null) { Console.Error.WriteLine("SOLIDWORKS is not running"); return 2; }
        }
        catch (COMException) { Console.Error.WriteLine("SOLIDWORKS is not running"); return 2; }
        catch (Exception ex) {
            Console.Error.WriteLine("BOM export failed: " + ex.GetType().Name + (ex is InvalidOperationException ? ": " + ex.Message : ""));
            return 1;
        }
        ModelDoc2 doc = null;
        bool opened = false;
        string active = null;
        try {
            if (args.Length != 3) throw new InvalidOperationException("Expected assembly and output paths");
            bool alreadyOpen = sw.GetOpenDocumentByName(args[1]) != null;
            int errors = 0, warnings = 0;
            doc = (ModelDoc2)sw.OpenDoc6(args[1], (int)swDocumentTypes_e.swDocASSEMBLY,
                (int)swOpenDocOptions_e.swOpenDocOptions_Silent | (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly,
                "", ref errors, ref warnings);
            if (doc == null) throw new InvalidOperationException("SOLIDWORKS could not open assembly");
            opened = !alreadyOpen;
            active = doc.ConfigurationManager.ActiveConfiguration.Name;
            List<object> configurations = new List<object>();
            object[] names = doc.GetConfigurationNames() as object[];
            if (names == null) throw new InvalidOperationException("Could not read configurations");
            foreach (object entry in names) {
                string name = Convert.ToString(entry);
                if (!doc.ShowConfiguration2(name)) throw new InvalidOperationException("Could not activate configuration");
                Component2 root = doc.ConfigurationManager.ActiveConfiguration.GetRootComponent3(true);
                if (root == null) throw new InvalidOperationException("Could not read component tree");
                List<object> components = new List<object>();
                Dictionary<string, BomQuantity> parts = new Dictionary<string, BomQuantity>();
                Dictionary<string, BomQuantity> top = new Dictionary<string, BomQuantity>();
                WalkBom(root, 1, true, components, parts, top);
                configurations.Add(new { name = name, components = components, partsOnly = SortedBom(parts), topLevel = SortedBom(top) });
            }
            object swBomTable = null;
            string swBomTableError = null;
            // The table is inserted in memory only; skip it when Blaine already had the assembly open.
            if (!opened) swBomTableError = "AssemblyAlreadyOpen";
            else try {
                if (!doc.ShowConfiguration2(active)) throw new InvalidOperationException("Could not activate configuration");
                swBomTable = ReadSwBom(sw, doc, active);
            } catch (Exception ex) { swBomTableError = ex.GetType().Name; }
            JavaScriptSerializer serializer = new JavaScriptSerializer(); serializer.MaxJsonLength = int.MaxValue;
            File.WriteAllText(args[2], serializer.Serialize(new { schema = "sw-bom.v1", assembly = Path.GetFileName(args[1]),
                swVersion = sw.RevisionNumber(), activeConfiguration = active, configurations = configurations,
                swBomTable = swBomTable, swBomTableError = swBomTableError }));
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine("BOM export failed: " + ex.GetType().Name + (ex is InvalidOperationException ? ": " + ex.Message : ""));
            return 1;
        } finally {
            if (doc != null && active != null) { try { doc.ShowConfiguration2(active); } catch { } }
            if (doc != null && opened) { try { sw.CloseDoc(doc.GetTitle()); } catch { } }
        }
    }
    // --session-check: starts our own SOLIDWORKS, checks it is a separate hidden process, then quits it. Touches no other session.
    static int SessionCheck()
    {
        // Same mutex as the runner: a check must never run beside it (it would treat the runner's own SOLIDWORKS as an orphan).
        bool acquired = false;
        Mutex mutex = new Mutex(false, "Local\\OverdrafterSwConvert");
        try {
            try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) { Console.Error.WriteLine("The runner is already running; stop it before a session check"); return 1; }
            config = Map(Json.DeserializeObject(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "config.json"))));
            SldWorks sw = EnsureSw();
            Watched(SessionRules.PingSeconds, delegate {
                Console.WriteLine("own pid {0}; process id from SOLIDWORKS {1}; visible {2}; documents {3}; version {4}", ownedProcess.Id, sw.GetProcessID(), sw.Visible, sw.GetDocumentCount(), sw.RevisionNumber());
            });
            return 0;
        } catch (Exception ex) { Console.Error.WriteLine("Session check failed: " + ex.GetType().Name + " " + Describe(ex)); return 1; }
        finally { if (acquired) { StopOwnSw(); mutex.ReleaseMutex(); } mutex.Dispose(); }
    }
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--bom") return ExportBom(args);
        if (args.Length > 0 && args[0] == "--session-check") return SessionCheck();
        bool acquired = false;
        using (Mutex mutex = new Mutex(false, "Local\\OverdrafterSwConvert")) {
            try { try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) return 1;
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                // Leave one connection available for the resolve POST.
                ServicePointManager.DefaultConnectionLimit = Math.Max(ServicePointManager.DefaultConnectionLimit, DownloadConcurrency + 1);
                config = Map(Json.DeserializeObject(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "config.json"))));
                token = System.Environment.GetEnvironmentVariable("OVERDRAFTER_CONVERTER_TOKEN");
                if (String.IsNullOrWhiteSpace(token)) token = System.Environment.GetEnvironmentVariable("OVERDRAFTER_CONVERTER_TOKEN", EnvironmentVariableTarget.User);
                if (String.IsNullOrWhiteSpace(token)) throw new InvalidOperationException("Converter token is not set");
                int poll = Convert.ToInt32(config["pollSeconds"]); if (poll < 1) throw new InvalidOperationException("Invalid poll interval");
                // --once: claim and convert at most one job, then exit (used to verify an install).
                bool once = Array.IndexOf(args, "--once") >= 0;
                // Quit our own SOLIDWORKS when the runner is stopped from the console or exits.
                Console.CancelKeyPress += delegate { StopOwnSw(); };
                AppDomain.CurrentDomain.ProcessExit += delegate { StopOwnSw(); };
                int backoff = 1;
                while (true) {
                    try {
                        SldWorks sw = EnsureSw();
                        Dictionary<string, object> response = Post("claim", new { worker = Text(config, "workerId") });
                        backoff = 1;
                        if (response["conversion"] == null) { if (once) return 0; Thread.Sleep(TimeSpan.FromSeconds(poll)); }
                        else { RunJob(sw, Map(response["conversion"])); if (once) return 0; }
                    } catch (Exception ex) {
                        Console.Error.WriteLine("{0:o} Runner error ({1} {2}); retrying in {3}s", DateTime.UtcNow, ex.GetType().Name, Describe(ex), backoff);
                        if (once) return 1;
                        Thread.Sleep(TimeSpan.FromSeconds(backoff)); backoff = Math.Min(backoff * 2, 300);
                    }
                }
            } catch (Exception) { Console.Error.WriteLine("{0:o} Runner configuration error", DateTime.UtcNow); return 1; }
            finally { StopOwnSw(); if (acquired) mutex.ReleaseMutex(); }
        }
    }
}
