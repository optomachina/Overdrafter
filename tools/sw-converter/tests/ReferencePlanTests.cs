using System;
using System.Collections.Generic;

class ReferencePlanTests
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static void Throws<T>(Action action, string message) where T : Exception
    {
        try { action(); } catch (T) { return; }
        throw new Exception(message);
    }
    static Dictionary<string, object> Resolved(string name, string url)
    {
        Dictionary<string, object> entry = new Dictionary<string, object>();
        entry["name"] = name; entry["fileName"] = name; entry["url"] = url; entry["tier"] = "project";
        return entry;
    }
    static Dictionary<string, object> Ambiguous(string name)
    {
        Dictionary<string, object> entry = new Dictionary<string, object>();
        entry["name"] = name; entry["tier"] = "project"; entry["candidates"] = new object[0];
        return entry;
    }
    static Dictionary<string, object> Response(object[] resolved, object[] missing, object[] ambiguous)
    {
        Dictionary<string, object> response = new Dictionary<string, object>();
        response["resolved"] = resolved;
        if (missing != null) response["missing"] = missing;
        if (ambiguous != null) response["ambiguous"] = ambiguous;
        return response;
    }
    // Fakes: resolve responses in order (null = unavailable), download by URL, record saves, logs and requested URLs.
    class Fake
    {
        public readonly Queue<Dictionary<string, object>> Responses = new Queue<Dictionary<string, object>>();
        public readonly List<List<string>> Requests = new List<List<string>>();
        public readonly Dictionary<string, byte[]> Content = new Dictionary<string, byte[]>();
        public readonly Dictionary<string, int> Failures = new Dictionary<string, int>();
        public readonly List<string> Urls = new List<string>();
        public readonly List<string> Saved = new List<string>();
        public readonly List<string> Logs = new List<string>();
        public ReferencePlan.Io Io()
        {
            ReferencePlan.Io io = new ReferencePlan.Io();
            io.Resolve = delegate(List<string> batch) { Requests.Add(batch); return Responses.Dequeue(); };
            io.Download = delegate(List<ReferencePlan.Download> downloads) {
                foreach (ReferencePlan.Download download in downloads) {
                    Urls.Add(download.Url);
                    int status;
                    if (Failures.TryGetValue(download.Url, out status)) { download.Status = status; download.Error = new Exception("http " + status); }
                    else download.Bytes = Content[download.Url];
                }
            };
            io.Save = delegate(string name, byte[] bytes) { Saved.Add(name); };
            io.Log = delegate(string message) { Logs.Add(message); };
            return io;
        }
    }
    static void ExistingHelpers()
    {
        List<ReferencePlan.Sibling> siblings = new List<ReferencePlan.Sibling>();
        siblings.Add(new ReferencePlan.Sibling("Spacer.SLDPRT", "a"));
        siblings.Add(new ReferencePlan.Sibling("spacer.sldprt", "b"));
        siblings.Add(new ReferencePlan.Sibling("unique.sldprt", "c"));
        Dictionary<string, List<ReferencePlan.Sibling>> groups = ReferencePlan.GroupByName(siblings);
        Check(groups.Count == 2 && groups["SPACER.SLDPRT"].Count == 2 && groups["unique.sldprt"].Count == 1, "grouping");
        List<ReferencePlan.Sibling> fallback = new List<ReferencePlan.Sibling> {
            new ReferencePlan.Sibling("spacer.sldprt", "a"),
            new ReferencePlan.Sibling("Other.SLDPRT", "b"),
            new ReferencePlan.Sibling("present.sldprt", "c")
        };
        Dictionary<string, List<ReferencePlan.Sibling>> eligible = ReferencePlan.FallbackGroups(fallback,
            new List<string> { "Present.SLDPRT" }, new List<string> { "Spacer.SLDPRT" });
        Check(eligible.Count == 1 && eligible.ContainsKey("Other.SLDPRT"), "fallback excludes server ambiguity and present names regardless of case");
        Check(ReferencePlan.FallbackGroups(fallback, new List<string>(), new List<string>(), new List<string> { "OTHER.sldprt" }).Count == 2, "fallback excludes server-missing names");
        List<byte[]> different = new List<byte[]> { new byte[] { 1 }, new byte[] { 2 } };
        List<byte[]> identical = new List<byte[]> { new byte[] { 1 }, new byte[] { 1 } };
        Check(!ReferencePlan.IdenticalBytes(different), "different siblings must be omitted");
        Check(ReferencePlan.IdenticalBytes(identical) && groups["spacer.sldprt"].Count == 2, "identical siblings keep one");
        Check(ReferencePlan.IdenticalBytes(new List<byte[]> { new byte[] { 3 } }), "unique sibling kept");
        List<string> names = new List<string>();
        for (int i = 0; i < 120; i++) names.Add(i.ToString());
        List<List<string>> batches = ReferencePlan.Batches(names, 50);
        Check(batches.Count == 3 && batches[0].Count == 50 && batches[1].Count == 50 && batches[2].Count == 20, "batch sizes");
        Check(ReferencePlan.IsExpiredUrlStatus(400) && ReferencePlan.IsExpiredUrlStatus(401) && ReferencePlan.IsExpiredUrlStatus(403), "refresh statuses");
        Check(!ReferencePlan.IsExpiredUrlStatus(404) && !ReferencePlan.IsExpiredUrlStatus(500), "non-refresh statuses");
    }
    // (a) Names the server reported ambiguous or missing never come from the fallback once resolve becomes unavailable.
    static void FallbackAfterUnavailable()
    {
        List<string> wanted = new List<string> { "Spacer.SLDPRT", "Rod.SLDPRT", "Deck.SLDPRT" };
        for (int i = 0; i < 50; i++) wanted.Add("part" + i + ".sldprt");
        Fake fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "srv-deck") },
            new object[] { "Rod.SLDPRT" }, new object[] { Ambiguous("Spacer.SLDPRT") }));
        fake.Responses.Enqueue(null);
        fake.Content["srv-deck"] = new byte[] { 1 };
        List<ReferencePlan.Sibling> siblings = new List<ReferencePlan.Sibling> {
            new ReferencePlan.Sibling("spacer.sldprt", "sib-spacer"),
            new ReferencePlan.Sibling("rod.sldprt", "sib-rod"),
            new ReferencePlan.Sibling("deck.sldprt", "sib-deck"),
            new ReferencePlan.Sibling("Other.SLDPRT", "sib-other"),
            new ReferencePlan.Sibling("Dup.SLDPRT", "sib-dup1"),
            new ReferencePlan.Sibling("Dup.SLDPRT", "sib-dup2")
        };
        fake.Content["sib-other"] = new byte[] { 2 };
        fake.Content["sib-dup1"] = new byte[] { 3 };
        fake.Content["sib-dup2"] = new byte[] { 4 };
        ReferencePlan.State state = new ReferencePlan.State();
        state.Present.Add("Top.SLDASM");
        List<string> saved = new List<string>();
        bool more = ReferencePlan.ResolveRound(state, wanted, siblings, fake.Io(), saved);
        Check(!more, "unavailable resolve ends the rounds");
        Check(fake.Requests.Count == 2 && fake.Requests[0].Count == 50 && fake.Requests[1].Count == 3, "batches of 50");
        Check(fake.Saved.Count == 2 && fake.Saved[0] == "Deck.SLDPRT" && fake.Saved[1] == "Other.SLDPRT", "only Deck (server) and Other are saved");
        Check(saved.Count == 1 && saved[0] == "Deck.SLDPRT", "only server downloads are scanned again");
        Check(!fake.Urls.Contains("sib-spacer") && !fake.Urls.Contains("sib-rod") && !fake.Urls.Contains("sib-deck"), "ambiguous, missing and present names never downloaded from siblings");
        Check(state.Missing.Contains("rod.sldprt") && state.Ambiguous.Contains("SPACER.sldprt"), "server-reported names recorded");
        Check(fake.Logs.Count == 1 && fake.Logs[0] == "ambiguous sibling names: 1", "differing Dup skipped and counted");
    }
    // (b) An expired URL whose refresh reports the name missing is dropped and logged by name only.
    static void RefreshDropped()
    {
        Fake fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "https://storage.example/deck?token=secret1") }, null, null));
        fake.Responses.Enqueue(Response(new object[0], new object[] { "Deck.SLDPRT" }, null));
        fake.Failures["https://storage.example/deck?token=secret1"] = 403;
        ReferencePlan.State state = new ReferencePlan.State();
        List<string> saved = new List<string>();
        Check(ReferencePlan.ResolveRound(state, new List<string> { "Deck.SLDPRT" }, new List<ReferencePlan.Sibling>(), fake.Io(), saved), "round completes");
        Check(fake.Saved.Count == 0 && saved.Count == 0, "dropped name not saved");
        Check(fake.Requests.Count == 2 && fake.Requests[1].Count == 1 && fake.Requests[1][0] == "Deck.SLDPRT", "refresh requests the expired name");
        Check(fake.Logs.Count == 1 && fake.Logs[0] == "refresh dropped (missing): Deck.SLDPRT", "refresh drop logged");
        Check(!fake.Logs[0].Contains("http") && !fake.Logs[0].Contains("token"), "log has no URL");
        Check(state.Missing.Contains("Deck.SLDPRT"), "refresh-missing name recorded for the fallback");
        fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u1") }, null, null));
        fake.Responses.Enqueue(Response(new object[0], null, new object[] { Ambiguous("Deck.SLDPRT") }));
        fake.Failures["u1"] = 401;
        ReferencePlan.ResolveRound(new ReferencePlan.State(), new List<string> { "Deck.SLDPRT" }, new List<ReferencePlan.Sibling>(), fake.Io(), new List<string>());
        Check(fake.Saved.Count == 0 && fake.Logs.Count == 1 && fake.Logs[0] == "refresh dropped (ambiguous): Deck.SLDPRT", "refresh ambiguity logged");
    }
    // (c) An expired URL refreshed once and saved once; a second failure or a non-expiry failure throws.
    static void RefreshSucceeds()
    {
        Fake fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u1") }, null, null));
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u2") }, null, null));
        fake.Failures["u1"] = 403;
        fake.Content["u2"] = new byte[] { 9 };
        List<string> saved = new List<string>();
        ReferencePlan.ResolveRound(new ReferencePlan.State(), new List<string> { "Deck.SLDPRT" }, new List<ReferencePlan.Sibling>(), fake.Io(), saved);
        Check(fake.Saved.Count == 1 && fake.Saved[0] == "Deck.SLDPRT" && saved.Count == 1 && fake.Logs.Count == 0, "refreshed URL saved once");
        fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u1") }, null, null));
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u2") }, null, null));
        fake.Failures["u1"] = 403;
        fake.Failures["u2"] = 403;
        Fake second = fake;
        Throws<Exception>(delegate { ReferencePlan.ResolveRound(new ReferencePlan.State(), new List<string> { "Deck.SLDPRT" }, new List<ReferencePlan.Sibling>(), second.Io(), new List<string>()); }, "second failure throws");
        fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("Deck.SLDPRT", "u1") }, null, null));
        fake.Failures["u1"] = 404;
        Fake notExpired = fake;
        Throws<Exception>(delegate { ReferencePlan.ResolveRound(new ReferencePlan.State(), new List<string> { "Deck.SLDPRT" }, new List<ReferencePlan.Sibling>(), notExpired.Io(), new List<string>()); }, "non-expiry failure throws");
        Check(notExpired.Requests.Count == 1, "non-expiry failure is not refreshed");
    }
    // (d) Response validation.
    static void Validation()
    {
        List<string> requested = new List<string> { "Deck.SLDPRT", "Rod.SLDPRT" };
        ReferencePlan.Response parsed = ReferencePlan.ParseResolve(Response(new object[] { Resolved("deck.sldprt", "u") }, null, null), requested);
        Check(parsed.Resolved.Count == 1 && parsed.Missing.Count == 0 && parsed.Ambiguous.Count == 0, "absent missing/ambiguous keys are empty");
        parsed = ReferencePlan.ParseResolve(Response(new object[0], new object[] { "ROD.sldprt" }, new object[] { Ambiguous("deck.SLDPRT") }), requested);
        Check(parsed.Missing.Count == 1 && parsed.Ambiguous.Count == 1, "case-insensitive request match");
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[] { Resolved("Other.SLDPRT", "u") }, null, null), requested); }, "resolved not requested");
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[0], new object[] { "Other.SLDPRT" }, null), requested); }, "missing not requested");
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[0], null, new object[] { Ambiguous("Other.SLDPRT") }), requested); }, "ambiguous not requested");
        Dictionary<string, object> mismatch = Resolved("Deck.SLDPRT", "u");
        mismatch["fileName"] = "Other.SLDPRT";
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[] { mismatch }, null, null), requested); }, "fileName mismatch");
        Dictionary<string, object> notArray = Response(new object[0], null, null);
        notArray["missing"] = "Rod.SLDPRT";
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(notArray, requested); }, "missing non-array");
        notArray = Response(new object[0], null, null);
        notArray["ambiguous"] = new Dictionary<string, object>();
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(notArray, requested); }, "ambiguous non-array");
        notArray = Response(new object[0], null, null);
        notArray["resolved"] = "Deck.SLDPRT";
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(notArray, requested); }, "resolved non-array");
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[0], new object[] { 5 }, null), requested); }, "non-string missing entry");
        Throws<InvalidOperationException>(delegate { ReferencePlan.ParseResolve(Response(new object[0], new object[] { "../Rod.SLDPRT" }, null), new List<string> { "../Rod.SLDPRT" }); }, "unsafe missing name");
    }
    // (e) MaxJobFiles: the pre-check before downloading a batch throws the limit exception.
    static void JobFileLimit()
    {
        Fake fake = new Fake();
        fake.Responses.Enqueue(Response(new object[] { Resolved("a.sldprt", "ua"), Resolved("b.sldprt", "ub") }, null, null));
        ReferencePlan.State state = new ReferencePlan.State();
        for (int i = 0; i < ReferencePlan.MaxJobFiles - 1; i++) state.Present.Add("p" + i + ".sldprt");
        try {
            ReferencePlan.ResolveRound(state, new List<string> { "a.sldprt", "b.sldprt" }, new List<ReferencePlan.Sibling>(), fake.Io(), new List<string>());
            throw new Exception("limit not enforced");
        } catch (ResolveLimitException ex) {
            Check(ex.Message == "Reference resolution exceeded 500 files", "limit message");
        }
        Check(fake.Urls.Count == 0, "limit checked before downloading");
    }
    static void Add(List<ReferencePlan.Instance> instances, string name, ReferencePlan.ExportState state, int count)
    {
        for (int i = 0; i < count; i++) instances.Add(new ReferencePlan.Instance(name, state));
    }
    static ReferencePlan.Dropped Find(List<ReferencePlan.Dropped> dropped, string name)
    {
        return dropped.Find(delegate(ReferencePlan.Dropped d) { return String.Equals(d.Name, name, StringComparison.OrdinalIgnoreCase); });
    }
    // (f) Dolly Configs r3.SLDASM saved in SheetMetal-Rivet: the deck and the weldment are suppressed, so they are dropped;
    // one of two tray instances and 4 of 8 rods are suppressed, so those files still contribute geometry.
    static void DroppedDolly()
    {
        ReferencePlan.ExportState exported = ReferencePlan.ExportState.Exported, suppressed = ReferencePlan.ExportState.Suppressed;
        List<ReferencePlan.Instance> instances = new List<ReferencePlan.Instance>();
        Add(instances, "Dolly Enclosure SM One-Piece Tray r3.SLDPRT", exported, 1);
        Add(instances, "Dolly Enclosure SM One-Piece Tray r3.SLDPRT", suppressed, 1);
        Add(instances, "Dolly Deck HDPE.SLDPRT", suppressed, 1);
        Add(instances, "Dolly Frame Weldment TS1.5.SLDPRT", suppressed, 1);
        Add(instances, "Pad Hanger Rod 1-4-20 Nylon.SLDPRT", suppressed, 4);
        Add(instances, "pad hanger rod 1-4-20 nylon.sldprt", exported, 4);
        List<ReferencePlan.Dropped> dropped = ReferencePlan.DroppedReferences(instances, "Dolly Configs r3.SLDASM");
        Check(dropped.Count == 2, "only the deck and the weldment are dropped");
        Check(dropped[0].Name == "Dolly Deck HDPE.SLDPRT" && dropped[1].Name == "Dolly Frame Weldment TS1.5.SLDPRT", "sorted by name");
        Check(dropped[0].Reason == "suppressed" && dropped[0].Instances == 1 && dropped[1].Reason == "suppressed" && dropped[1].Instances == 1, "suppressed reason and instance count");
        Check(Find(dropped, "Dolly Enclosure SM One-Piece Tray r3.SLDPRT") == null, "tray with one exported instance is kept");
        Check(Find(dropped, "Pad Hanger Rod 1-4-20 Nylon.SLDPRT") == null, "rods with exported instances are kept, case-insensitively");
    }
    // (f2) A suppressed component is not loaded, so its path is the as-saved one from the uploader's machine. Its bare
    // name is in the job folder, so it is present and dropped; a name not uploaded is not.
    static void DroppedAsSavedPath()
    {
        HashSet<string> folderNames = ReferencePlan.JobFolderNames(new string[] {
            "C:\\Temp\\job\\Dolly Configs r3.SLDASM", "C:\\Temp\\job\\dolly deck hdpe.sldprt", "C:\\Temp\\job\\Tray.SLDPRT" });
        string deck = ReferencePlan.JobFolderName("C:\\Users\\x\\Documents\\WPT2 Dolly\\Dolly Deck HDPE.SLDPRT", folderNames);
        Check(deck == "Dolly Deck HDPE.SLDPRT", "as-saved path matched to the job folder by bare name, case-insensitively");
        Check(ReferencePlan.JobFolderName("C:\\Users\\x\\Documents\\WPT2 Dolly\\Frame.SLDPRT", folderNames) == null, "name not in the job folder");
        Check(ReferencePlan.JobFolderName("", folderNames) == null && ReferencePlan.JobFolderName("C:\\Users\\x\\", folderNames) == null, "no bare name");
        List<ReferencePlan.Instance> instances = new List<ReferencePlan.Instance>();
        Add(instances, deck, ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "Tray.SLDPRT", ReferencePlan.ExportState.Exported, 1);
        List<ReferencePlan.Dropped> dropped = ReferencePlan.DroppedReferences(instances, "Dolly Configs r3.SLDASM");
        Check(dropped.Count == 1 && dropped[0].Name == "Dolly Deck HDPE.SLDPRT" && dropped[0].Reason == "suppressed", "suppressed as-saved deck is dropped");
    }
    // (g) Reason precedence, inheritance, the source file, name rules, configuration names and the cap.
    static void DroppedRules()
    {
        List<ReferencePlan.Instance> instances = new List<ReferencePlan.Instance>();
        Add(instances, "Bracket.SLDPRT", ReferencePlan.ExportState.Suppressed, 2);
        Add(instances, "Bracket.SLDPRT", ReferencePlan.ExportState.FailedLoad, 1);
        Add(instances, "Envelope.SLDPRT", ReferencePlan.ExportState.Excluded, 1);
        Add(instances, "Envelope.SLDPRT", ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "Keepout.SLDASM", ReferencePlan.ExportState.Excluded, 3);
        Add(instances, "Dolly Configs r3.sldasm", ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "C:\\CAD\\Path.SLDPRT", ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "..Dots.SLDPRT", ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "Drawing.SLDDRW", ReferencePlan.ExportState.Suppressed, 1);
        Add(instances, "Control\u0007.SLDPRT", ReferencePlan.ExportState.Suppressed, 1);
        List<ReferencePlan.Dropped> dropped = ReferencePlan.DroppedReferences(instances, "Dolly Configs r3.SLDASM");
        Check(dropped.Count == 3, "source and unreportable names are skipped");
        Check(Find(dropped, "Bracket.SLDPRT").Reason == "failed_load" && Find(dropped, "Bracket.SLDPRT").Instances == 3, "failed_load wins");
        Check(Find(dropped, "Envelope.SLDPRT").Reason == "suppressed", "suppressed wins over excluded");
        Check(Find(dropped, "Keepout.SLDASM").Reason == "excluded" && Find(dropped, "Keepout.SLDASM").Instances == 3, "envelope only is excluded");
        Check(ReferencePlan.DroppedReferences(new List<ReferencePlan.Instance>(), "Top.SLDASM").Count == 0, "no instances, nothing dropped");
        Check(ReferencePlan.Inherit(ReferencePlan.ExportState.Suppressed, ReferencePlan.ExportState.FailedLoad) == ReferencePlan.ExportState.Suppressed, "suppressed parent wins over an unloaded child");
        Check(ReferencePlan.Inherit(ReferencePlan.ExportState.Excluded, ReferencePlan.ExportState.Exported) == ReferencePlan.ExportState.Excluded, "envelope parent excludes its children");
        Check(ReferencePlan.Inherit(ReferencePlan.ExportState.Exported, ReferencePlan.ExportState.Suppressed) == ReferencePlan.ExportState.Suppressed, "exported parent keeps the child's state");
        Check(ReferencePlan.ReportableConfiguration("SheetMetal-Rivet") == "SheetMetal-Rivet", "configuration name kept");
        Check(ReferencePlan.ReportableConfiguration("") == null && ReferencePlan.ReportableConfiguration(null) == null, "empty configuration is null");
        Check(ReferencePlan.ReportableConfiguration(new string('c', 256)) == null && ReferencePlan.ReportableConfiguration("a\nb") == null, "long or control configuration is null");
        List<ReferencePlan.Instance> many = new List<ReferencePlan.Instance>();
        for (int i = 0; i < 600; i++) Add(many, "part" + i.ToString("D3") + ".sldprt", ReferencePlan.ExportState.Suppressed, 1);
        List<ReferencePlan.Dropped> capped = ReferencePlan.DroppedReferences(many, "Top.SLDASM");
        Check(capped.Count == ReferencePlan.MaxDroppedReferences && capped[0].Name == "part000.sldprt" && capped[499].Name == "part499.sldprt", "capped at 500 after sorting");
    }
    static void SessionRuleChecks()
    {
        Check(SessionRules.MonikerName(1234) == "SolidWorks_PID_1234", "moniker name");
        Check(SessionRules.IsMonikerFor("!SolidWorks_PID_1234", 1234) && SessionRules.IsMonikerFor("solidworks_pid_1234", 1234), "moniker matches with or without bang");
        Check(!SessionRules.IsMonikerFor("!SolidWorks_PID_12345", 1234) && !SessionRules.IsMonikerFor("!SolidWorks_PID_234", 1234) && !SessionRules.IsMonikerFor(null, 1234) && !SessionRules.IsMonikerFor("!SldWorks.Application", 1234), "other processes never match");
        Check(SessionRules.IsDisconnect(unchecked((int)0x80010108)) && SessionRules.IsDisconnect(unchecked((int)0x800706BA)) && SessionRules.IsDisconnect(unchecked((int)0x800706BE)), "disconnect codes");
        Check(!SessionRules.IsDisconnect(unchecked((int)0x80004005)) && !SessionRules.IsDisconnect(0), "other errors are not disconnects");
        Check(!SessionRules.ShouldRecycle(false, true, 3, 40, false), "healthy instance kept");
        Check(SessionRules.ShouldRecycle(true, true, 3, 40, false) && SessionRules.ShouldRecycle(false, false, 3, 40, false) && SessionRules.ShouldRecycle(false, true, 3, 40, true), "dead, unreachable or dirty instance recycled");
        Check(SessionRules.ShouldRecycle(false, true, 40, 40, false) && !SessionRules.ShouldRecycle(false, true, 400, 0, false), "recycle after N jobs; 0 disables");
        int pid; long ticks;
        Check(SessionRules.ParsePidFile(SessionRules.FormatPidFile(4321, 639000000000000000L), out pid, out ticks) && pid == 4321 && ticks == 639000000000000000L, "pid file round trip");
        Check(!SessionRules.ParsePidFile("", out pid, out ticks) && !SessionRules.ParsePidFile("abc;1", out pid, out ticks) && !SessionRules.ParsePidFile("0;5", out pid, out ticks) && !SessionRules.ParsePidFile("12", out pid, out ticks), "bad pid files rejected");
        Check(SessionRules.SameProcessStart(100, 100 + TimeSpan.FromSeconds(2).Ticks) && !SessionRules.SameProcessStart(100, 100 + TimeSpan.FromMinutes(1).Ticks), "start time must match");
        Dictionary<string, object> config = new Dictionary<string, object>();
        config["a"] = 300; config["b"] = "x"; config["c"] = 5;
        Check(SessionRules.ConfigSeconds(config, "a", 1, 30, 900) == 300 && SessionRules.ConfigSeconds(config, "b", 7, 30, 900) == 7 && SessionRules.ConfigSeconds(config, "c", 9, 30, 900) == 9 && SessionRules.ConfigSeconds(config, "missing", 11, 30, 900) == 11, "config seconds with defaults and bounds");
    }
    static int Main()
    {
        try {
            ExistingHelpers();
            FallbackAfterUnavailable();
            RefreshDropped();
            RefreshSucceeds();
            Validation();
            JobFileLimit();
            DroppedDolly();
            DroppedAsSavedPath();
            DroppedRules();
            SessionRuleChecks();
            Console.WriteLine("ReferencePlan tests passed"); return 0;
        } catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
    }
}
