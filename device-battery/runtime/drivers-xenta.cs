// Passive battery reports on the Xenta 1D57:FA60 status collection (OGM ONE).
// Protocol facts: Attack-Shark-Battery-KDE (Gabriel Marques Ferrarezi, MIT),
// daeoxide/attackshark-battery-windows (MIT). No output/feature writes are sent.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class XentaQuery
{
    // OGM ONE switches from receiver FA60 to cable FA61. The cable does not
    // publish battery frames; its presence counts as charging by user choice.
    public static string[] WiredReceiverIds(IEnumerable<string[]> collections)
    {
        bool wired = false;
        var receivers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string[] c in collections)
        {
            if (!string.Equals(c[1], "1d57", StringComparison.OrdinalIgnoreCase)) continue;
            if (string.Equals(c[2], "fa61", StringComparison.OrdinalIgnoreCase)) wired = true;
            if (string.Equals(c[2], "fa60", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(c[8], "OGM ONE", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(c[9])) receivers.Add(c[9]);
        }
        // Without a unique receiver, the cable cannot be assigned to a device.
        return wired && receivers.Count == 1 ? new List<string>(receivers).ToArray() : new string[0];
    }

    [StructLayout(LayoutKind.Sequential)]
    struct OVERLAPPED
    {
        public IntPtr Internal, InternalHigh;
        public uint Offset, OffsetHigh;
        public IntPtr Event;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(IntPtr file, IntPtr buffer, int size, out int read, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetOverlappedResult(IntPtr file, IntPtr overlapped, out int read, bool wait);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CancelIoEx(IntPtr file, IntPtr overlapped);
    [DllImport("kernel32.dll")]
    static extern IntPtr CreateEventW(IntPtr attributes, bool manualReset, bool initialState, IntPtr name);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")]
    static extern bool ResetEvent(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    // 03 model 40 state percent. Ignore reconnect/link reports and malformed data.
    public static int[] Decode(byte[] report)
    {
        if (report == null || report.Length != 5 || report[0] != 3 || report[2] != 0x40) return null;
        // After charging, model 00 reports a tier in byte 3 (03 00 40 F7 0A is 100%).
        // Byte 4 is not the percentage in this variant.
        if (report[1] == 0 && report[3] >= 0x10)
        {
            int tierPercent;
            switch (report[3] >> 4)
            {
                case 1: tierPercent = 25; break;
                case 3: tierPercent = 50; break;
                case 7: tierPercent = 75; break;
                case 15: tierPercent = 100; break;
                default: return null;
            }
            return new int[] { tierPercent, 1 };
        }
        if (report[3] < 1 || report[3] > 3 || report[4] > 100) return null;
        int percent = report[4];
        if (report[1] == 0x10 && percent <= 10) percent *= 10;
        return new int[] { percent, report[3] };
    }

    // OGM ONE reports ordinary levels as 0..10 steps (0A is full).
    public static int PercentFor(string product, int level)
    {
        return string.Equals(product, "OGM ONE", StringComparison.OrdinalIgnoreCase) && level <= 10
            ? level * 10
            : level;
    }

    public static int[] Read(string path)
    {
        IntPtr file = CreateFileW(path, 0x80000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
        if (file == (IntPtr)(-1)) return null;
        IntPtr ev = CreateEventW(IntPtr.Zero, true, false, IntPtr.Zero);
        if (ev == IntPtr.Zero) { CloseHandle(file); return null; }
        IntPtr ov = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(OVERLAPPED)));
        IntPtr buffer = Marshal.AllocHGlobal(5);
        try
        {
            var clock = Stopwatch.StartNew();
            byte[] previous = null;
            while (clock.ElapsedMilliseconds < 5500)
            {
                ResetEvent(ev);
                Marshal.StructureToPtr(new OVERLAPPED { Event = ev }, ov, false);
                int read;
                if (!ReadFile(file, buffer, 5, out read, ov))
                {
                    if (Marshal.GetLastWin32Error() != 997) return null;
                    uint remaining = (uint)Math.Max(1, 5500 - clock.ElapsedMilliseconds);
                    if (WaitForSingleObject(ev, remaining) != 0)
                    {
                        CancelIoEx(file, ov);
                        // Cancellation must complete before the native buffers are freed.
                        GetOverlappedResult(file, ov, out read, true);
                        return null;
                    }
                    if (!GetOverlappedResult(file, ov, out read, false)) return null;
                }
                if (read != 5) continue;
                var report = new byte[5];
                Marshal.Copy(buffer, report, 0, 5);
                int[] reading = Decode(report);
                if (reading == null) continue;
                // Require two identical frames: reconnect can briefly advertise a false 100%.
                if (previous != null && previous[1] == report[1] && previous[3] == report[3] && previous[4] == report[4]) return reading;
                previous = report;
            }
            return null;
        }
        finally
        {
            CloseHandle(file);
            CloseHandle(ev);
            Marshal.FreeHGlobal(buffer);
            Marshal.FreeHGlobal(ov);
        }
    }
}
