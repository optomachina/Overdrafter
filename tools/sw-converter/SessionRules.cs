using System;
using System.Collections.Generic;

// Pure rules for the converter's own SOLIDWORKS process (no COM, so they are unit tested off the Workstation).
static class SessionRules
{
    public const int DefaultStartupSeconds = 120, DefaultJobSeconds = 900, DefaultRecycleJobs = 40, PingSeconds = 30;
    // The ROT name SOLIDWORKS registers for a process: SolidWorks_PID_<pid>.
    public static string MonikerName(int pid) { return "SolidWorks_PID_" + pid; }
    // ROT display names carry a leading "!".
    public static bool IsMonikerFor(string displayName, int pid)
    {
        if (String.IsNullOrEmpty(displayName)) return false;
        return String.Equals(displayName.TrimStart('!'), MonikerName(pid), StringComparison.OrdinalIgnoreCase);
    }
    // COM errors meaning the SOLIDWORKS process is gone or unreachable (as opposed to a bad input file).
    public static bool IsDisconnect(int hresult)
    {
        uint code = unchecked((uint)hresult);
        return code == 0x80010108u || code == 0x80010007u || code == 0x80010012u || code == 0x800706BAu
            || code == 0x800706BEu || code == 0x800706BFu || code == 0x800401FDu;
    }
    // Recycle the instance when it is dead, gone, still holding documents after cleanup, or has served enough jobs.
    public static bool ShouldRecycle(bool processExited, bool reachable, int jobsServed, int recycleAfter, bool leftoverDocuments)
    {
        return processExited || !reachable || leftoverDocuments || (recycleAfter > 0 && jobsServed >= recycleAfter);
    }
    // The pid file records the process this runner started so a later run can clean up an orphan after a hard stop.
    public static string FormatPidFile(int pid, long startUtcTicks) { return pid + ";" + startUtcTicks; }
    public static bool ParsePidFile(string text, out int pid, out long startUtcTicks)
    {
        pid = 0; startUtcTicks = 0;
        if (String.IsNullOrEmpty(text)) return false;
        string[] parts = text.Trim().Split(';');
        return parts.Length == 2 && Int32.TryParse(parts[0], out pid) && pid > 0 && Int64.TryParse(parts[1], out startUtcTicks) && startUtcTicks > 0;
    }
    // A recycled pid must not match: same process start time, within a few seconds of clock rounding.
    public static bool SameProcessStart(long recordedTicks, long actualTicks)
    {
        return Math.Abs(recordedTicks - actualTicks) <= TimeSpan.FromSeconds(5).Ticks;
    }
    public static int ConfigSeconds(Dictionary<string, object> config, string key, int fallback, int min, int max)
    {
        object value;
        if (config == null || !config.TryGetValue(key, out value) || value == null) return fallback;
        int parsed;
        if (!Int32.TryParse(Convert.ToString(value), out parsed) || parsed < min || parsed > max) return fallback;
        return parsed;
    }
}
