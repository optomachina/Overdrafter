using System;
using System.Collections.Generic;

class ReferencePlanTests
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static int Main()
    {
        try {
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
            Console.WriteLine("ReferencePlan tests passed"); return 0;
        } catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
    }
}
