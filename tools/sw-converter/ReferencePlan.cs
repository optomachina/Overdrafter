using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;

// A reference-resolution limit: its message is reported to the server as the job's error.
class ResolveLimitException : InvalidOperationException
{
    public ResolveLimitException(string message) : base(message) { }
}

static class ReferencePlan
{
    public const int MaxJobFiles = 500, ResolveBatch = 50;
    internal class Sibling
    {
        public string Name;
        public string Url;
        public Sibling(string name, string url) { Name = name; Url = url; }
    }
    internal class Download
    {
        public string Name, Url;
        public byte[] Bytes;
        public Exception Error;
        public int Status; // HTTP status of a failed download, or 0
    }
    // One resolve response after validation.
    internal class Response
    {
        public readonly List<Download> Resolved = new List<Download>();
        public readonly List<string> Missing = new List<string>();
        public readonly List<string> Ambiguous = new List<string>();
    }
    // Per-job state across rounds: names in the job folder, and names the server reported ambiguous or missing.
    internal class State
    {
        public readonly HashSet<string> Present = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public readonly HashSet<string> Ambiguous = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public readonly HashSet<string> Missing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    }
    // Resolve returns null when the server cannot resolve; Download fills Bytes or Error (and Status) per item;
    // Save writes one validated name into the job folder; Log gets a message without URLs, tokens or paths.
    internal class Io
    {
        public Func<List<string>, Dictionary<string, object>> Resolve;
        public Action<List<Download>> Download;
        public Action<string, byte[]> Save;
        public Action<string> Log;
    }
    // Whether one component instance contributes geometry to the STEP, and if not, why.
    internal enum ExportState { Exported, Suppressed, Excluded, FailedLoad }
    internal class Instance
    {
        public string Name; // bare file name of the referenced document
        public ExportState State;
        public Instance(string name, ExportState state) { Name = name; State = state; }
    }
    // A referenced file present in the job folder that no exported instance uses.
    internal class Dropped
    {
        public string Name, Reason;
        public int Instances;
    }
    public const int MaxDroppedReferences = 500;
    // A child of a suppressed, envelope or unloaded component is not exported for the parent's reason, whatever its own.
    public static ExportState Inherit(ExportState parent, ExportState own)
    {
        return parent != ExportState.Exported ? parent : own;
    }
    // Same rule as the server: a bare .sldprt/.sldasm name of 1-255 characters, no path, no "..", no control characters.
    public static bool ReportableName(string name)
    {
        if (String.IsNullOrEmpty(name) || name.Length > 255 || name.Contains("..") || name.Contains("/") || name.Contains("\\")
            || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
        foreach (char c in name) if (Char.IsControl(c)) return false;
        string ext = Path.GetExtension(name).ToLowerInvariant();
        return ext == ".sldprt" || ext == ".sldasm";
    }
    // The configuration name as reported to the server, or null when it cannot be sent.
    public static string ReportableConfiguration(string name)
    {
        if (String.IsNullOrEmpty(name) || name.Length > 255) return null;
        foreach (char c in name) if (Char.IsControl(c)) return null;
        return name;
    }
    // Groups the instances of the active configuration's components by file name (case-insensitive). The caller passes
    // only instances whose file exists in the job folder. A file is dropped when none of its instances is exported; the
    // reason is failed_load if any instance failed to load, else suppressed if any was suppressed, else excluded.
    // The source file is never reported. Sorted by name, at most MaxDroppedReferences entries.
    public static List<Dropped> DroppedReferences(IList<Instance> instances, string source)
    {
        Dictionary<string, List<Instance>> groups = new Dictionary<string, List<Instance>>(StringComparer.OrdinalIgnoreCase);
        List<string> order = new List<string>();
        foreach (Instance instance in instances) {
            if (!ReportableName(instance.Name) || String.Equals(instance.Name, source, StringComparison.OrdinalIgnoreCase)) continue;
            List<Instance> group;
            if (!groups.TryGetValue(instance.Name, out group)) { group = new List<Instance>(); groups.Add(instance.Name, group); order.Add(instance.Name); }
            group.Add(instance);
        }
        List<Dropped> dropped = new List<Dropped>();
        foreach (string name in order) {
            List<Instance> group = groups[name];
            if (group.Exists(delegate(Instance i) { return i.State == ExportState.Exported; })) continue;
            string reason = group.Exists(delegate(Instance i) { return i.State == ExportState.FailedLoad; }) ? "failed_load"
                : group.Exists(delegate(Instance i) { return i.State == ExportState.Suppressed; }) ? "suppressed" : "excluded";
            dropped.Add(new Dropped { Name = name, Reason = reason, Instances = group.Count });
        }
        dropped.Sort(delegate(Dropped a, Dropped b) { return String.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase); });
        if (dropped.Count > MaxDroppedReferences) dropped.RemoveRange(MaxDroppedReferences, dropped.Count - MaxDroppedReferences);
        return dropped;
    }
    // Bare names of the files directly in the job folder (case-insensitive); subfolders such as out/ are not listed.
    public static HashSet<string> JobFolderNames(IEnumerable<string> files)
    {
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string file in files) {
            string name = BareName(file);
            if (name != null) names.Add(name);
        }
        return names;
    }
    // The bare name of a component's file when that name is in the job folder, else null. A suppressed component is not
    // loaded, so its path can be the as-saved one from the uploader's machine; the name still identifies the upload.
    public static string JobFolderName(string reference, HashSet<string> folderNames)
    {
        string name = BareName(reference);
        return name != null && folderNames.Contains(name) ? name : null;
    }
    // The last segment of a Windows or forward-slash path, or null when it is not a safe file name.
    static string BareName(string path)
    {
        if (String.IsNullOrEmpty(path)) return null;
        string name = path.Substring(path.LastIndexOfAny(new char[] { '\\', '/' }) + 1);
        try { return SafeName(name); } catch (InvalidOperationException) { return null; }
    }
    public static string SafeName(string name)
    {
        if (String.IsNullOrWhiteSpace(name) || name == "." || name == ".." || name != Path.GetFileName(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.Contains("/") || name.Contains("\\"))
            throw new InvalidOperationException("Invalid file name");
        return name;
    }
    public static Dictionary<string, List<Sibling>> GroupByName(IList<Sibling> siblings)
    {
        Dictionary<string, List<Sibling>> groups = new Dictionary<string, List<Sibling>>(StringComparer.OrdinalIgnoreCase);
        foreach (Sibling sibling in siblings) {
            List<Sibling> group;
            if (!groups.TryGetValue(sibling.Name, out group)) { group = new List<Sibling>(); groups.Add(sibling.Name, group); }
            group.Add(sibling);
        }
        return groups;
    }
    public static Dictionary<string, List<Sibling>> FallbackGroups(IList<Sibling> siblings, ICollection<string> present, ICollection<string> ambiguous)
    {
        return FallbackGroups(siblings, present, ambiguous, new string[0]);
    }
    public static Dictionary<string, List<Sibling>> FallbackGroups(IList<Sibling> siblings, ICollection<string> present, ICollection<string> ambiguous, ICollection<string> missing)
    {
        HashSet<string> excluded = new HashSet<string>(present, StringComparer.OrdinalIgnoreCase);
        excluded.UnionWith(ambiguous);
        excluded.UnionWith(missing);
        Dictionary<string, List<Sibling>> groups = GroupByName(siblings);
        foreach (string name in excluded) groups.Remove(name);
        return groups;
    }
    public static bool IdenticalBytes(IList<byte[]> candidates)
    {
        if (candidates.Count == 0) return false;
        using (SHA256 sha = SHA256.Create()) {
            byte[] first = sha.ComputeHash(candidates[0]);
            for (int i = 1; i < candidates.Count; i++) {
                byte[] next = sha.ComputeHash(candidates[i]);
                for (int j = 0; j < first.Length; j++) if (first[j] != next[j]) return false;
            }
        }
        return true;
    }
    public static List<List<string>> Batches(List<string> names, int size)
    {
        if (size <= 0) throw new ArgumentOutOfRangeException("size");
        List<List<string>> batches = new List<List<string>>();
        for (int i = 0; i < names.Count; i += size) batches.Add(names.GetRange(i, Math.Min(size, names.Count - i)));
        return batches;
    }
    public static bool IsExpiredUrlStatus(int status) { return status == 400 || status == 401 || status == 403; }
    static string Field(Dictionary<string, object> entry, string key, string error)
    {
        object value;
        if (entry == null || !entry.TryGetValue(key, out value)) throw new InvalidOperationException(error);
        return Convert.ToString(value);
    }
    // An optional array (absent means empty); any other type is invalid.
    static object[] OptionalArray(Dictionary<string, object> response, string key, string error)
    {
        object raw;
        if (!response.TryGetValue(key, out raw)) return new object[0];
        object[] entries = raw as object[];
        if (entries == null) throw new InvalidOperationException(error);
        return entries;
    }
    static string RequestedName(string name, HashSet<string> allowed, string error)
    {
        SafeName(name);
        if (!allowed.Contains(name)) throw new InvalidOperationException(error);
        return name;
    }
    // Validates a resolve response against the names requested in that call.
    public static Response ParseResolve(Dictionary<string, object> response, List<string> requested)
    {
        if (response == null) throw new InvalidOperationException("Invalid resolve response");
        HashSet<string> allowed = new HashSet<string>(requested, StringComparer.OrdinalIgnoreCase);
        Response parsed = new Response();
        foreach (object item in OptionalArray(response, "ambiguous", "Invalid ambiguous references"))
            parsed.Ambiguous.Add(RequestedName(Field(item as Dictionary<string, object>, "name", "Invalid ambiguous references"), allowed, "Unexpected ambiguous reference"));
        foreach (object item in OptionalArray(response, "missing", "Invalid missing references")) {
            string name = item as string;
            if (name == null) throw new InvalidOperationException("Invalid missing references");
            parsed.Missing.Add(RequestedName(name, allowed, "Unexpected missing reference"));
        }
        object raw;
        object[] entries = response.TryGetValue("resolved", out raw) ? raw as object[] : null;
        if (entries == null) throw new InvalidOperationException("Invalid resolved references");
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (object item in entries) {
            Dictionary<string, object> resolved = item as Dictionary<string, object>;
            string name = RequestedName(Field(resolved, "name", "Invalid resolved references"), allowed, "Unexpected resolved reference");
            if (!String.Equals(Field(resolved, "fileName", "Invalid resolved references"), name, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Unexpected resolved reference");
            if (seen.Add(name)) parsed.Resolved.Add(new Download { Name = name, Url = Field(resolved, "url", "Invalid resolved references") });
        }
        return parsed;
    }
    // Records the response's ambiguous and missing names; ambiguous names are never downloaded by any path.
    static List<Download> Accept(State state, Response response)
    {
        state.Ambiguous.UnionWith(response.Ambiguous);
        state.Missing.UnionWith(response.Missing);
        return response.Resolved.FindAll(delegate(Download download) { return !state.Ambiguous.Contains(download.Name); });
    }
    static void Save(State state, Io io, string name, byte[] bytes, List<string> saved)
    {
        if (!state.Present.Add(name)) return;
        if (state.Present.Count > MaxJobFiles) throw new ResolveLimitException("Reference resolution exceeded " + MaxJobFiles + " files");
        io.Save(name, bytes);
        if (saved != null) saved.Add(name);
    }
    // Claim siblings when resolve is unavailable: never a name already present or reported ambiguous or missing by
    // the server; same-name siblings are kept once when identical and skipped when they differ.
    public static void DownloadSiblings(State state, IList<Sibling> siblings, Io io)
    {
        Dictionary<string, List<Sibling>> groups = FallbackGroups(siblings, state.Present, state.Ambiguous, state.Missing);
        List<Download> downloads = new List<Download>();
        foreach (List<Sibling> group in groups.Values) {
            foreach (Sibling sibling in group) downloads.Add(new Download { Name = sibling.Name, Url = sibling.Url });
        }
        io.Download(downloads);
        foreach (Download download in downloads) if (download.Error != null) throw download.Error;
        Dictionary<string, List<byte[]>> contents = new Dictionary<string, List<byte[]>>(StringComparer.OrdinalIgnoreCase);
        foreach (Download download in downloads) {
            List<byte[]> bytes;
            if (!contents.TryGetValue(download.Name, out bytes)) { bytes = new List<byte[]>(); contents.Add(download.Name, bytes); }
            bytes.Add(download.Bytes);
        }
        int ambiguous = 0;
        foreach (KeyValuePair<string, List<byte[]>> entry in contents) {
            if (!IdenticalBytes(entry.Value)) { ambiguous++; continue; }
            Save(state, io, entry.Key, entry.Value[0], null);
        }
        if (ambiguous > 0) io.Log("ambiguous sibling names: " + ambiguous);
    }
    static void LogDropped(Io io, string reason, List<string> names)
    {
        if (names.Count > 0) io.Log("refresh dropped (" + reason + "): " + String.Join(", ", names.ToArray()));
    }
    // One resolution round for the wanted names. Adds the names saved from the server to `saved`. Returns false when
    // resolve became unavailable and claim siblings were used instead; no further rounds run then.
    public static bool ResolveRound(State state, List<string> wanted, IList<Sibling> siblings, Io io, List<string> saved)
    {
        foreach (List<string> batch in Batches(wanted, ResolveBatch)) {
            Dictionary<string, object> response = io.Resolve(batch);
            if (response == null) { DownloadSiblings(state, siblings, io); return false; }
            List<Download> downloads = Accept(state, ParseResolve(response, batch));
            int additional = 0;
            foreach (Download download in downloads) if (!state.Present.Contains(download.Name)) additional++;
            if (state.Present.Count + additional > MaxJobFiles) throw new ResolveLimitException("Reference resolution exceeded " + MaxJobFiles + " files");
            io.Download(downloads);
            List<string> refresh = new List<string>();
            foreach (Download download in downloads) {
                if (download.Error == null) continue;
                if (IsExpiredUrlStatus(download.Status)) refresh.Add(download.Name);
                else throw download.Error;
            }
            foreach (Download download in downloads) if (download.Error == null) Save(state, io, download.Name, download.Bytes, saved);
            if (refresh.Count == 0) continue;
            Dictionary<string, object> refreshed = io.Resolve(refresh);
            if (refreshed == null) { DownloadSiblings(state, siblings, io); return false; }
            Response parsed = ParseResolve(refreshed, refresh);
            List<Download> retry = Accept(state, parsed);
            LogDropped(io, "missing", parsed.Missing);
            LogDropped(io, "ambiguous", parsed.Ambiguous);
            io.Download(retry);
            foreach (Download download in retry) if (download.Error != null) throw download.Error;
            foreach (Download download in retry) Save(state, io, download.Name, download.Bytes, saved);
        }
        return true;
    }
}
