using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Web.Script.Serialization;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

class OverdrafterSwConvert
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static Dictionary<string, object> config;
    static string token;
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
            foreach (object item in (object[])job["siblings"]) {
                Dictionary<string, object> sibling = Map(item);
                string siblingName = SafeName(Text(sibling, "fileName"));
                if (!names.Add(siblingName)) continue; // same name in another job of the project: keep the first copy
                File.WriteAllBytes(Path.Combine(folder, siblingName), (byte[])Request(Text(sibling, "url"), "GET", null, null, false));
            }
            string ext = Path.GetExtension(name).ToLowerInvariant();
            int type = ext == ".sldprt" ? (int)swDocumentTypes_e.swDocPART : ext == ".sldasm" ? (int)swDocumentTypes_e.swDocASSEMBLY : 0;
            if (type == 0) throw new InvalidOperationException("Unsupported source type");
            int errors = 0, warnings = 0;
            doc = (ModelDoc2)sw.OpenDoc6(source, type, (int)swOpenDocOptions_e.swOpenDocOptions_Silent | (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly, "", ref errors, ref warnings);
            if (doc == null) throw new InvalidOperationException("SOLIDWORKS could not open source");
            List<string> missing = new List<string>();
            if (type == (int)swDocumentTypes_e.swDocASSEMBLY) {
                object[] components = ((AssemblyDoc)doc).GetComponents(false) as object[];
                if (components != null) foreach (object entry in components) {
                    Component2 component = (Component2)entry;
                    // Suppressed and lightweight components have no ModelDoc; only a file that cannot be found is missing.
                    if (component.IsSuppressed()) continue;
                    string reference = component.GetPathName();
                    if (String.IsNullOrEmpty(reference) || File.Exists(reference)) continue;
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
            string message = ex is WebException ? "Network request failed" : ex is COMException ? "SOLIDWORKS operation failed" : ex is IOException ? "File operation failed" : "Conversion failed";
            Console.Error.WriteLine("{0:o} {1} job error: {2} {3}", DateTime.UtcNow, id, ex.GetType().Name, Describe(ex));
            try { Post("fail", new { id = id, worker = Text(config, "workerId"), error = message }); } catch { result = "failed (report failed)"; }
        } finally {
            if (doc != null) { try { sw.CloseDoc(doc.GetTitle()); } catch { } }
            if (folder != null) { try { if (Directory.Exists(folder)) Directory.Delete(folder, true); } catch { } }
            Console.WriteLine("{0:o} {1} {2} {3}ms {4}", DateTime.UtcNow, id, name.Replace('\r', '_').Replace('\n', '_'), timer.ElapsedMilliseconds, result);
        }
    }
    [STAThread]
    static int Main(string[] args)
    {
        bool acquired = false;
        using (Mutex mutex = new Mutex(false, "Local\\OverdrafterSwConvert")) {
            try { try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) return 1;
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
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
