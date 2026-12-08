using System;
using System.Collections.Generic;

// Pure rules for the converter's own SOLIDWORKS process (no COM, so they are unit tested off the Workstation).
static class SessionRules
{
    public const int DefaultStartupSeconds = 120, DefaultJobSeconds = 900, DefaultRecycleJobs = 40, PingSeconds = 30;
    // The process id in a SolidWorks_PID_<pid> ROT display name.
    public static bool TryParseMonikerPid(string displayName, out int pid)
    {
        pid = 0;
        if (String.IsNullOrEmpty(displayName)) return false;
        string name = displayName.TrimStart('!');
        const string prefix = "SolidWorks_PID_";
        return name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && Int32.TryParse(name.Substring(prefix.Length), out pid) && pid > 0;
    }
    // Recycle the instance when it is dead, unreachable, or has served enough jobs.
    public static bool ShouldRecycle(bool processExited, bool reachable, int jobsServed, int recycleAfter)
    {
        return processExited || !reachable || (recycleAfter > 0 && jobsServed >= recycleAfter);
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
