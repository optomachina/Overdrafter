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
    const int MaxResolveRounds = 8, MaxJobFiles = 500, ResolveBatch = 50, DownloadConcurrency = 4, MaxReferencedBy = 20;
    // A reference-resolution limit: its message is reported to the server as the job's error.
    class ResolveLimitException : InvalidOperationException
    {
        public ResolveLimitException(string message) : base(message) { }
    }
    static string Text(Dictionary<string, object> d, string key) { return Convert.ToString(d[key]); }
    static Dictionary<string, object> Map(object value) { return (Dictionary<string, object>)value; }
    static string SafeName(string name)
    {
        if (String.IsNullOrWhiteSpace(name) || name == "." || name == ".." || name != Path.GetFileName(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.Contains("/") || name.Contains("\\"))
            throw new InvalidOperationException("Invalid file name");
        return name;
    }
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
    static SldWorks EnsureSw()
    {
        try { return (SldWorks)Marshal.GetActiveObject("SldWorks.Application.30"); }
        catch (COMException) { }
        Process.Start(Text(config, "swExe"), "/r");
        Stopwatch timer = Stopwatch.StartNew();
        while (timer.Elapsed.TotalSeconds < 90) {
            Thread.Sleep(2000);
            try { return (SldWorks)Marshal.GetActiveObject("SldWorks.Application.30"); }
            catch (COMException) { }
        }
        throw new InvalidOperationException("SOLIDWORKS did not start");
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
        object raw = sw.GetDocumentDependencies2(file, false, false, false);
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
    class Download
    {
        public string Name, Url;
        public byte[] Bytes;
        public Exception Error;
    }
    // Download into memory concurrently; callers validate and write each distinct target serially.
    static void DownloadAll(List<Download> downloads)
    {
        Parallel.ForEach(downloads, new ParallelOptions { MaxDegreeOfParallelism = DownloadConcurrency }, delegate(Download download) {
            try { download.Bytes = (byte[])Request(download.Url, "GET", null, null, false); }
            catch (Exception ex) { download.Error = ex; }
        });
    }
    static bool ExpiredUrl(Exception error)
    {
        WebException web = error as WebException;
        HttpWebResponse response = web == null ? null : web.Response as HttpWebResponse;
        return response != null && ReferencePlan.IsExpiredUrlStatus((int)response.StatusCode);
    }
    static List<Download> ResolvedDownloads(Dictionary<string, object> response, List<string> requested, HashSet<string> ambiguous)
    {
        HashSet<string> allowed = new HashSet<string>(requested, StringComparer.OrdinalIgnoreCase);
        object rawAmbiguous;
        if (response.TryGetValue("ambiguous", out rawAmbiguous)) {
            object[] entries = rawAmbiguous as object[];
            if (entries == null) throw new InvalidOperationException("Invalid ambiguous references");
            foreach (object item in entries) {
                string name = SafeName(Text(Map(item), "name"));
                if (!allowed.Contains(name)) throw new InvalidOperationException("Unexpected ambiguous reference");
                ambiguous.Add(name);
            }
        }
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        List<Download> result = new List<Download>();
        foreach (object item in (object[])response["resolved"]) {
            Dictionary<string, object> resolved = Map(item);
            string name = SafeName(Text(resolved, "name"));
            if (!allowed.Contains(name) || !String.Equals(Text(resolved, "fileName"), name, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Unexpected resolved reference");
            if (!ambiguous.Contains(name) && seen.Add(name)) result.Add(new Download { Name = name, Url = Text(resolved, "url") });
        }
        return result;
    }
    static Dictionary<string, object> Resolve(string id, List<string> batch, Dictionary<string, List<string>> referencers)
    {
        Dictionary<string, object> referencedBy = new Dictionary<string, object>();
        foreach (string name in batch) if (referencers[name].Count > 0) referencedBy[name] = referencers[name].ToArray();
        return Post("resolve", new { id = id, worker = Text(config, "workerId"), names = batch.ToArray(), referencedBy = referencedBy });
    }
    static void SaveDownload(Download download, string folder, HashSet<string> names, List<string> saved)
    {
        if (!names.Add(download.Name)) return;
        if (names.Count > MaxJobFiles) throw new ResolveLimitException("Reference resolution exceeded " + MaxJobFiles + " files");
        string target = Path.Combine(folder, download.Name);
        File.WriteAllBytes(target, download.Bytes);
        if (saved != null) saved.Add(target);
    }
    static void DownloadSiblings(string id, string folder, HashSet<string> names, List<ReferencePlan.Sibling> siblings, HashSet<string> ambiguousNames)
    {
        Dictionary<string, List<ReferencePlan.Sibling>> groups = ReferencePlan.FallbackGroups(siblings, names, ambiguousNames);
        List<Download> downloads = new List<Download>();
        foreach (List<ReferencePlan.Sibling> group in groups.Values) {
            foreach (ReferencePlan.Sibling sibling in group) downloads.Add(new Download { Name = sibling.Name, Url = sibling.Url });
        }
        DownloadAll(downloads);
        foreach (Download download in downloads) if (download.Error != null) throw download.Error;
        Dictionary<string, List<byte[]>> contents = new Dictionary<string, List<byte[]>>(StringComparer.OrdinalIgnoreCase);
        foreach (Download download in downloads) {
            List<byte[]> bytes;
            if (!contents.TryGetValue(download.Name, out bytes)) { bytes = new List<byte[]>(); contents.Add(download.Name, bytes); }
            bytes.Add(download.Bytes);
        }
        int ambiguous = 0;
        foreach (KeyValuePair<string, List<byte[]>> entry in contents) {
            if (!ReferencePlan.IdenticalBytes(entry.Value)) { ambiguous++; continue; }
            SaveDownload(new Download { Name = entry.Key, Bytes = entry.Value[0] }, folder, names, null);
        }
        if (ambiguous > 0) Console.Error.WriteLine("{0:o} {1} ambiguous sibling names: {2}", DateTime.UtcNow, id, ambiguous);
    }
    // Resolve missing references through the server's project tier, then its owner tier in the same organization.
    // Ambiguous names stay missing. Only an unavailable resolve action uses ambiguity-checked claim siblings.
    static void ResolveReferences(SldWorks sw, string id, string folder, HashSet<string> names, List<ReferencePlan.Sibling> siblings)
    {
        HashSet<string> ambiguousNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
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
                    if (!ResolvableName(referenceName) || names.Contains(referenceName)) continue;
                    if (asked.Add(referenceName)) { wanted.Add(referenceName); referencers[referenceName] = new List<string>(); }
                    List<string> by;
                    if (referencers.TryGetValue(referenceName, out by) && ResolvableName(fileName) && by.Count < MaxReferencedBy
                        && !by.Exists(delegate(string known) { return String.Equals(known, fileName, StringComparison.OrdinalIgnoreCase); })) by.Add(fileName);
                }
            }
            if (wanted.Count == 0) return;
            if (round >= MaxResolveRounds) throw new ResolveLimitException("Reference resolution exceeded " + MaxResolveRounds + " rounds");
            List<string> downloaded = new List<string>();
            foreach (List<string> batch in ReferencePlan.Batches(wanted, ResolveBatch)) {
                Dictionary<string, object> response;
                try { response = Resolve(id, batch, referencers); }
                catch (WebException ex) {
                    string code = ErrorCode(ex);
                    if (code != "resolution_unavailable" && code != "invalid_action") throw;
                    Console.Error.WriteLine("{0:o} {1} reference resolution unavailable ({2}); using siblings only", DateTime.UtcNow, id, code);
                    DownloadSiblings(id, folder, names, siblings, ambiguousNames);
                    return;
                }
                List<Download> downloads = ResolvedDownloads(response, batch, ambiguousNames);
                int additional = 0;
                foreach (Download download in downloads) if (!names.Contains(download.Name)) additional++;
                if (names.Count + additional > MaxJobFiles) throw new ResolveLimitException("Reference resolution exceeded " + MaxJobFiles + " files");
                DownloadAll(downloads);
                List<string> refresh = new List<string>();
                foreach (Download download in downloads) {
                    if (download.Error == null) continue;
                    if (ExpiredUrl(download.Error)) refresh.Add(download.Name);
                    else throw download.Error;
                }
                foreach (Download download in downloads) if (download.Error == null) SaveDownload(download, folder, names, downloaded);
                if (refresh.Count > 0) {
                    Dictionary<string, object> refreshed;
                    try { refreshed = Resolve(id, refresh, referencers); }
                    catch (WebException ex) {
                        string code = ErrorCode(ex);
                        if (code != "resolution_unavailable" && code != "invalid_action") throw;
                        Console.Error.WriteLine("{0:o} {1} reference resolution unavailable ({2}); using siblings only", DateTime.UtcNow, id, code);
                        DownloadSiblings(id, folder, names, siblings, ambiguousNames);
                        return;
                    }
                    List<Download> retry = ResolvedDownloads(refreshed, refresh, ambiguousNames);
                    DownloadAll(retry);
                    foreach (Download download in retry) if (download.Error != null) throw download.Error;
                    foreach (Download download in retry) SaveDownload(download, folder, names, downloaded);
                }
            }
            scan = downloaded;
        }
    }
    // Reference isolation: rewrite every stored reference in the downloaded files (temp copies only) to the copy in the
    // job folder, or to <job>\_missing\<name> when the job has no such file, so SOLIDWORKS never loads a file from
    // Blaine's disk via a stored absolute path.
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
    // SOLIDWORKS resolves references to documents already in memory by file name first; refuse to run if one of the
    // job's file names is open from somewhere else in Blaine's session.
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
    static void RunJob(SldWorks sw, Dictionary<string, object> job)
    {
        string id = Text(job, "id"), name = "unknown", folder = null;
        ModelDoc2 doc = null;
        Stopwatch timer = Stopwatch.StartNew();
        string result = "failed";
        bool searchRules = false, restoreSearchRules = false;
        try {
            Guid parsed;
            if (!Guid.TryParse(id, out parsed)) throw new InvalidOperationException("Invalid conversion id");
            folder = Path.Combine(Text(config, "tempRoot"), parsed.ToString());
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
            Directory.CreateDirectory(folder);
            name = SafeName(Text(job, "sourceFileName"));
            string source = Path.Combine(folder, name);
            File.WriteAllBytes(source, (byte[])Request(Text(job, "sourceUrl"), "GET", null, null, false));
            HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase); names.Add(name);
            List<ReferencePlan.Sibling> siblings = new List<ReferencePlan.Sibling>();
            foreach (object item in (object[])job["siblings"]) {
                Dictionary<string, object> sibling = Map(item);
                siblings.Add(new ReferencePlan.Sibling(SafeName(Text(sibling, "fileName")), Text(sibling, "url")));
            }
            string ext = Path.GetExtension(name).ToLowerInvariant();
            int type = ext == ".sldprt" ? (int)swDocumentTypes_e.swDocPART : ext == ".sldasm" ? (int)swDocumentTypes_e.swDocASSEMBLY : 0;
            if (type == 0) throw new InvalidOperationException("Unsupported source type");
            ResolveReferences(sw, id, folder, names, siblings);
            IsolateReferences(sw, folder);
            EnsureNoConflictingOpenDocuments(sw, folder);
            // Folder search rules would look in Blaine's Referenced Documents folders first; off for the job, restored after.
            searchRules = sw.GetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules);
            sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules, false);
            restoreSearchRules = true;
            int errors = 0, warnings = 0;
            doc = (ModelDoc2)sw.OpenDoc6(source, type, (int)swOpenDocOptions_e.swOpenDocOptions_Silent | (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly, "", ref errors, ref warnings);
            if (doc == null) throw new InvalidOperationException("SOLIDWORKS could not open source");
            List<string> missing = new List<string>();
            if (type == (int)swDocumentTypes_e.swDocASSEMBLY) {
                object[] components = ((AssemblyDoc)doc).GetComponents(false) as object[];
                if (components != null) foreach (object entry in components) {
                    Component2 component = (Component2)entry;
                    // Only a file that cannot be found is missing. SOLIDWORKS silently suppresses components whose file is
                    // missing, so a suppressed component still counts when its file does not exist.
                    string reference = component.GetPathName();
                    if (String.IsNullOrEmpty(reference)) continue;
                    if (component.IsSuppressed() && File.Exists(reference)) continue;
                    if (File.Exists(reference)) {
                        // Safety net for the isolation above: never export geometry loaded from outside the job folder.
                        if (!Inside(reference, folder)) throw new InvalidOperationException("A reference resolved outside the job folder");
                        continue;
                    }
                    string referenceName = Path.GetFileName(reference);
                    if (!missing.Contains(referenceName)) missing.Add(referenceName);
                }
            }
            sw.SetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swStepAP, 214);
            // SOLIDWORKS names the STEP product after the output file, so keep the part's own name (the viewer shows it).
            string outFolder = Path.Combine(folder, "out"); Directory.CreateDirectory(outFolder);
            string step = Path.Combine(outFolder, Path.GetFileNameWithoutExtension(name) + ".step"); errors = 0; warnings = 0;
            bool saved = doc.Extension.SaveAs(step, (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)swSaveAsOptions_e.swSaveAsOptions_Silent | (int)swSaveAsOptions_e.swSaveAsOptions_Copy, null, ref errors, ref warnings);
            if (!saved || !File.Exists(step) || new FileInfo(step).Length == 0) throw new InvalidOperationException("STEP export failed");
            sw.CloseDoc(doc.GetTitle()); doc = null;
            Dictionary<string, object> upload = Map(job["upload"]);
            byte[] bytes = File.ReadAllBytes(step);
            Request(Text(upload, "signedUrl"), "PUT", bytes, "application/octet-stream", false);
            Post("complete", new { id = id, worker = Text(config, "workerId"), stepPath = Text(upload, "path"), stepSha256 = HashFile(step), stepBytes = bytes.LongLength, swVersion = sw.RevisionNumber(), missingReferences = missing.ToArray() });
            result = "succeeded";
        } catch (Exception ex) {
            string message = ex is ResolveLimitException ? ex.Message : ex is WebException ? "Network request failed" : ex is COMException ? "SOLIDWORKS operation failed" : ex is IOException ? "File operation failed" : "Conversion failed";
            Console.Error.WriteLine("{0:o} {1} job error: {2} {3}", DateTime.UtcNow, id, ex.GetType().Name, Describe(ex));
            try { Post("fail", new { id = id, worker = Text(config, "workerId"), error = message }); } catch { result = "failed (report failed)"; }
        } finally {
            if (doc != null) { try { sw.CloseDoc(doc.GetTitle()); } catch { } }
            if (restoreSearchRules) { try { sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swUseFolderSearchRules, searchRules); } catch { } }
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
        try { sw = (SldWorks)Marshal.GetActiveObject("SldWorks.Application.30"); }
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
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--bom") return ExportBom(args);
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
                int backoff = 1;
                while (true) {
                    try {
                        SldWorks sw = EnsureSw();
                        Dictionary<string, object> response = Post("claim", new { worker = Text(config, "workerId") });
                        backoff = 1;
                        if (response["conversion"] == null) { if (once) return 0; Thread.Sleep(TimeSpan.FromSeconds(poll)); }
                        else { RunJob(sw, Map(response["conversion"])); if (once) return 0; }
                    } catch (Exception ex) {
                        Console.Error.WriteLine("{0:o} Runner error ({1}); retrying in {2}s", DateTime.UtcNow, ex.GetType().Name, backoff);
                        if (once) return 1;
                        Thread.Sleep(TimeSpan.FromSeconds(backoff)); backoff = Math.Min(backoff * 2, 300);
                    }
                }
            } catch (Exception) { Console.Error.WriteLine("{0:o} Runner configuration error", DateTime.UtcNow); return 1; }
            finally { if (acquired) mutex.ReleaseMutex(); }
        }
    }
}
