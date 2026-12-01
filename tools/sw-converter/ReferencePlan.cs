using System;
using System.Collections.Generic;
using System.Security.Cryptography;

static class ReferencePlan
{
    internal class Sibling
    {
        public string Name;
        public string Url;
        public Sibling(string name, string url) { Name = name; Url = url; }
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
        HashSet<string> excluded = new HashSet<string>(present, StringComparer.OrdinalIgnoreCase);
        excluded.UnionWith(ambiguous);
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
}
