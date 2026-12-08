// device-battery Rapoo battery query helper (Windows, classic Win32 P/Invoke).
// Pure ASCII so CodeDom compiles never depend on script encoding.
// Protocol (VT9-class dongles, documented by Chaliang300/vt9 under MIT; the
// write report id differs per firmware generation): on the vendor collection
// usage page 0xFF00 / usage 0x000E, WriteFile [rid, 0xA5|0xFF, 0xAA] then
// HidD_GetInputReport -> answer carries [0x01, charge(1=discharging,>1=charging),
// percent]. Read-only: the 0xAA battery query never writes configuration.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class RapooQuery
{
    // HIDP_CAPS as the runtime actually lays it out: Usage comes FIRST and the
    // byte-length fields are ushort (verified empirically against devices).
    [StructLayout(LayoutKind.Sequential)]
    public struct HIDP_CAPS
    {
        public ushort Usage;
        public ushort UsagePage;
        public ushort InputReportByteLength, OutputReportByteLength, FeatureReportByteLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 17)] public ushort[] Reserved;
        public ushort NumberLinkCollectionNodes;
        public ushort NumberInputButtonCaps, NumberInputValueCaps, NumberInputDataIndices;
        public ushort NumberOutputButtonCaps, NumberOutputValueCaps, NumberOutputDataIndices;
        public ushort NumberFeatureButtonCaps, NumberFeatureValueCaps, NumberFeatureDataIndices;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct SP_DEVINFO_DATA
    {
        public int cbSize; public Guid ClassGuid; public int DevInst; public IntPtr Reserved;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct SP_DEVICE_INTERFACE_DATA
    {
        public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct DEVPROPKEY { public Guid fmtid; public uint pid; }

    [DllImport("hid.dll")] public static extern void HidD_GetHidGuid(out Guid g);
    [DllImport("hid.dll")] public static extern bool HidD_GetPreparsedData(IntPtr f, out IntPtr pp);
    [DllImport("hid.dll")] public static extern bool HidD_FreePreparsedData(IntPtr pp);
    [DllImport("hid.dll")] public static extern int HidP_GetCaps(IntPtr pp, ref HIDP_CAPS caps);
    [DllImport("hid.dll", SetLastError = true)]
    public static extern bool HidD_GetInputReport(IntPtr f, byte[] report, int length);
    [DllImport("hid.dll", SetLastError = true)]
    public static extern bool HidD_GetProductString(IntPtr f, byte[] report, int length);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr enumerator, IntPtr hwnd, int flags);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern bool SetupDiEnumDeviceInterfaces(IntPtr h, IntPtr idx, ref Guid g, int member, ref SP_DEVICE_INTERFACE_DATA d);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr h, ref SP_DEVICE_INTERFACE_DATA d, IntPtr detail, int size, out int req, ref SP_DEVINFO_DATA info);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern bool SetupDiGetDevicePropertyW(IntPtr h, ref SP_DEVINFO_DATA d, ref DEVPROPKEY key, out int type, byte[] buf, int size, out int req, int flags);
    [DllImport("setupapi.dll")] public static extern bool SetupDiDestroyDeviceInfoList(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr tmpl);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool WriteFile(IntPtr h, byte[] buf, int count, out int written, IntPtr overlapped);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)]
    static extern int CM_Locate_DevNodeW(out uint node, string instanceId, uint flags);
    [DllImport("cfgmgr32.dll")]
    static extern int CM_Get_DevNode_PropertyW(uint node, ref DEVPROPKEY key, out uint type, byte[] buffer, ref uint size, uint flags);

    // Read the local PnP property store directly, avoiding the slow WMI cmdlet round-trip.
    public static byte[] ReadDeviceProperty(string instanceId, string fmtid, uint pid)
    {
        uint node;
        if (CM_Locate_DevNodeW(out node, instanceId, 0) != 0) return null;
        var key = new DEVPROPKEY { fmtid = new Guid(fmtid), pid = pid };
        var buffer = new byte[1024];
        uint size = (uint)buffer.Length, type;
        if (CM_Get_DevNode_PropertyW(node, ref key, out type, buffer, ref size, 0) != 0) return null;
        Array.Resize(ref buffer, (int)size);
        return buffer;
    }

    static readonly Guid CONTAINER_FMTID = new Guid("8C7ED206-3F8A-4827-B3AB-AE9E1FAEFC6C");

    public class Answer
    {
        public string Container = "";
        public bool HasMousePeer, HasKbdPeer;
        public int Percent = -1;
        public int ChargeStatus = -1;
        public string RawHex = "";
    }

    public class Binding { public byte Rid; public byte Magic; }

    static string ReadContainer(IntPtr set, ref SP_DEVINFO_DATA info)
    {
        try
        {
            var key = new DEVPROPKEY { fmtid = CONTAINER_FMTID, pid = 2 };
            var buf = new byte[16]; int type, req;
            if (SetupDiGetDevicePropertyW(set, ref info, ref key, out type, buf, 16, out req, 0))
                return new Guid(buf).ToString("B");
        }
        catch { }
        return "";
    }

    static string ReadProductString(IntPtr file)
    {
        var sb = new byte[256];
        if (!HidD_GetProductString(file, sb, 256)) return "";
        int n = 0; while (n + 1 < sb.Length && (sb[n] != 0 || sb[n + 1] != 0)) n += 2;
        return Encoding.Unicode.GetString(sb, 0, n);
    }

    static bool TryTopUsage(string path, out ushort usage, out ushort page)
    {
        usage = 0; page = 0;
        IntPtr file = CreateFile(path, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (file == (IntPtr)(-1)) return false;
        try
        {
            IntPtr pp;
            if (!HidD_GetPreparsedData(file, out pp)) return false;
            try
            {
                var caps = new HIDP_CAPS(); caps.Reserved = new ushort[17];
                if (HidP_GetCaps(pp, ref caps) > 0) { usage = caps.Usage; page = caps.UsagePage; return true; }
                return false;
            }
            finally { HidD_FreePreparsedData(pp); }
        }
        finally { CloseHandle(file); }
    }

    static bool TryCaps(string path, out ushort usage, out ushort page, out ushort inLen, out ushort outLen)
    {
        usage = 0; page = 0; inLen = 0; outLen = 0;
        IntPtr file = CreateFile(path, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (file == (IntPtr)(-1)) return false;
        try
        {
            IntPtr pp;
            if (!HidD_GetPreparsedData(file, out pp)) return false;
            try
            {
                var caps = new HIDP_CAPS(); caps.Reserved = new ushort[17];
                if (HidP_GetCaps(pp, ref caps) > 0)
                {
                    usage = caps.Usage; page = caps.UsagePage;
                    inLen = caps.InputReportByteLength; outLen = caps.OutputReportByteLength;
                    return true;
                }
                return false;
            }
            finally { HidD_FreePreparsedData(pp); }
        }
        finally { CloseHandle(file); }
    }

    // Charge answer: a 0x01 marker followed by charge status (1=discharging,
    // >1=charging) and a percent <= 100. Percent 0 is treated as "no answer".
    public static bool TryParseCharge(byte[] d, out int percent, out int chargeStatus)
    {
        percent = -1; chargeStatus = -1;
        if (d == null || d.Length < 4) return false;
        for (int i = 0; i + 2 < d.Length && i < 8; i++)
        {
            if (d[i] != 0x01) continue;
            int charge = d[i + 1];
            int pct = d[i + 2];
            if ((charge >= 1 && charge <= 4) && pct > 0 && pct <= 100)
            {
                percent = pct; chargeStatus = charge;
                return true;
            }
        }
        return false;
    }

    public static string Hex(byte[] b, int n)
    {
        var sb = new StringBuilder();
        for (int i = 0; i < n && i < b.Length; i++) sb.Append(b[i].ToString("X2")).Append(' ');
        return sb.ToString().TrimEnd();
    }

    // Query one channel: try both firmware write report ids; accept the first
    // well-formed charge answer. Only the read-only 0xAA battery command is sent.
    public static bool QueryChannel(string path, ushort inLen, ushort outLen, out Answer ans)
    {
        ans = null;
        if (outLen == 0) return false;
        IntPtr h = CreateFile(path, 0xC0000000u, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (h == (IntPtr)(-1)) return false;
        try
        {
            foreach (byte rid in new byte[] { 0x06, 0xBA })
            {
                foreach (byte magic in new byte[] { 0xA5, 0xFF })
                {
                    var q = new byte[outLen];
                    q[0] = rid; q[1] = magic; q[2] = 0xAA;
                    int written;
                    if (!WriteFile(h, q, q.Length, out written, IntPtr.Zero)) continue;
                    for (int poll = 0; poll < 4; poll++)
                    {
                        Thread.Sleep(60);
                        var a = new byte[inLen];
                        a[0] = rid;
                        if (!HidD_GetInputReport(h, a, a.Length)) continue;
                        int percent, charge;
                        if (!TryParseCharge(a, out percent, out charge)) continue;
                        ans = new Answer { Percent = percent, ChargeStatus = charge, RawHex = Hex(a, Math.Min(a.Length, 8)) };
                        return true;
                    }
                }
            }
        }
        finally { CloseHandle(h); }
        return false;
    }

    /// <summary>Query every Rapoo (VID 0x24AE) charge channel.</summary>
    public static List<Answer> QueryRapoo()
    {
        var answers = new List<Answer>();
        var mouseContainers = new HashSet<string>();
        var kbdContainers = new HashSet<string>();
        var chargePaths = new List<object[]>();
        Guid hidGuid; HidD_GetHidGuid(out hidGuid);
        IntPtr set = SetupDiGetClassDevs(ref hidGuid, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (set == (IntPtr)(-1)) return answers;
        try
        {
            for (int i = 0; ; i++)
            {
                var ifd = new SP_DEVICE_INTERFACE_DATA(); ifd.cbSize = Marshal.SizeOf(ifd);
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref hidGuid, i, ref ifd)) break;
                int reqSize;
                var info = new SP_DEVINFO_DATA(); info.cbSize = Marshal.SizeOf(info);
                SetupDiGetDeviceInterfaceDetail(set, ref ifd, IntPtr.Zero, 0, out reqSize, ref info);
                IntPtr buf = Marshal.AllocHGlobal(reqSize);
                string path = null;
                try
                {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    int dummy;
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref ifd, buf, reqSize, out dummy, ref info)) continue;
                    path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                }
                finally { Marshal.FreeHGlobal(buf); }
                if (path == null) continue;
                if (path.IndexOf("vid_24ae", StringComparison.OrdinalIgnoreCase) < 0) continue; // Rapoo only

                string container = ReadContainer(set, ref info);
                ushort usage, page, inLen, outLen;
                if (!TryCaps(path, out usage, out page, out inLen, out outLen)) continue;
                if (container != "")
                {
                    if (page == 0x01 && usage == 0x02) mouseContainers.Add(container);
                    if (page == 0x01 && usage == 0x06) kbdContainers.Add(container);
                }
                if (page == 0xFF00 && usage == 0x000E && outLen > 0)
                    chargePaths.Add(new object[] { path, (int)inLen, (int)outLen, container });
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }

        foreach (var entry in chargePaths)
        {
            string path = (string)entry[0];
            ushort inLen = (ushort)((int)entry[1]);
            ushort outLen = (ushort)((int)entry[2]);
            string container = (string)entry[3];
            Answer ans;
            if (!QueryChannel(path, inLen, outLen, out ans)) continue;
            ans.Container = container;
            if (container != "" && mouseContainers.Contains(container)) ans.HasMousePeer = true;
            if (container != "" && kbdContainers.Contains(container)) ans.HasKbdPeer = true;
            answers.Add(ans);
        }
        return answers;
    }

    // ---------------- shared generic enumeration (driver framework) ----------------

    /// <summary>Every present HID top-level collection with caps and identity:
    /// [path, vidHex, pidHex, pageHex, usageHex, inLen, outLen, featLen, product, container].</summary>
    public static List<string[]> EnumerateAllCollections()
    {
        var result = new List<string[]>();
        Guid hidGuid; HidD_GetHidGuid(out hidGuid);
        IntPtr set = SetupDiGetClassDevs(ref hidGuid, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (set == (IntPtr)(-1)) return result;
        try
        {
            for (int i = 0; ; i++)
            {
                var ifd = new SP_DEVICE_INTERFACE_DATA(); ifd.cbSize = Marshal.SizeOf(ifd);
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref hidGuid, i, ref ifd)) break;
                int reqSize;
                var info = new SP_DEVINFO_DATA(); info.cbSize = Marshal.SizeOf(info);
                SetupDiGetDeviceInterfaceDetail(set, ref ifd, IntPtr.Zero, 0, out reqSize, ref info);
                IntPtr buf = Marshal.AllocHGlobal(reqSize);
                string path = null;
                try
                {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    int dummy;
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref ifd, buf, reqSize, out dummy, ref info)) continue;
                    path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                }
                finally { Marshal.FreeHGlobal(buf); }
                if (path == null) continue;

                ushort usage, page, inLen, outLen, featLen;
                if (!TryCapsFull(path, out usage, out page, out inLen, out outLen, out featLen)) continue;
                var m = System.Text.RegularExpressions.Regex.Match(path, @"vid_([0-9a-f]{4})&pid_([0-9a-f]{4})", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                string vid = "", pid = "";
                if (m.Success) { vid = m.Groups[1].Value; pid = m.Groups[2].Value; }
                string product = "";
                IntPtr file = CreateFile(path, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
                if (file != (IntPtr)(-1))
                {
                    product = ReadProductString(file);
                    CloseHandle(file);
                }
                result.Add(new string[] { path, vid, pid,
                    "0x" + page.ToString("X4"), "0x" + usage.ToString("X4"),
                    inLen.ToString(), outLen.ToString(), featLen.ToString(), product, ReadContainer(set, ref info) });
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return result;
    }

    static bool TryCapsFull(string path, out ushort usage, out ushort page, out ushort inLen, out ushort outLen, out ushort featLen)
    {
        usage = 0; page = 0; inLen = 0; outLen = 0; featLen = 0;
        IntPtr file = CreateFile(path, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (file == (IntPtr)(-1)) return false;
        try
        {
            IntPtr pp;
            if (!HidD_GetPreparsedData(file, out pp)) return false;
            try
            {
                var caps = new HIDP_CAPS(); caps.Reserved = new ushort[17];
                if (HidP_GetCaps(pp, ref caps) > 0)
                {
                    usage = caps.Usage; page = caps.UsagePage;
                    inLen = caps.InputReportByteLength; outLen = caps.OutputReportByteLength;
                    featLen = caps.FeatureReportByteLength;
                    return true;
                }
                return false;
            }
            finally { HidD_FreePreparsedData(pp); }
        }
        finally { CloseHandle(file); }
    }

    /// <summary>Open a collection read/write (sync handle; fine for short vendor exchanges).</summary>
    public static IntPtr OpenCollection(string path)
    {
        return CreateFile(path, 0xC0000000u, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    }

    /// <summary>Write an output report on a sync handle (buffer[0] = report id, len = outLen).</summary>
    public static bool WriteReport(IntPtr h, byte[] buf)
    {
        int written;
        return WriteFile(h, buf, buf.Length, out written, IntPtr.Zero);
    }

    /// <summary>One HidD_GetInputReport fetch with the requested input report id.</summary>
    public static bool FetchInputReport(IntPtr h, int inLen, byte reportId, byte[] outBuf)
    {
        if (outBuf.Length < inLen) return false;
        outBuf[0] = reportId;
        return HidD_GetInputReport(h, outBuf, inLen);
    }

    // ---------------- resident watcher support (2s charging watch) ----------------

    /// <summary>Rapoo charge channels as [path, inLen, outLen, container].</summary>
    public static List<object[]> EnumerateChargeChannels()
    {
        var result = new List<object[]>();
        Guid hidGuid; HidD_GetHidGuid(out hidGuid);
        IntPtr set = SetupDiGetClassDevs(ref hidGuid, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (set == (IntPtr)(-1)) return result;
        try
        {
            for (int i = 0; ; i++)
            {
                var ifd = new SP_DEVICE_INTERFACE_DATA(); ifd.cbSize = Marshal.SizeOf(ifd);
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref hidGuid, i, ref ifd)) break;
                int reqSize;
                var info = new SP_DEVINFO_DATA(); info.cbSize = Marshal.SizeOf(info);
                SetupDiGetDeviceInterfaceDetail(set, ref ifd, IntPtr.Zero, 0, out reqSize, ref info);
                IntPtr buf = Marshal.AllocHGlobal(reqSize);
                string path = null;
                try
                {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    int dummy;
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref ifd, buf, reqSize, out dummy, ref info)) continue;
                    path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                }
                finally { Marshal.FreeHGlobal(buf); }
                if (path == null) continue;
                if (path.IndexOf("vid_24ae", StringComparison.OrdinalIgnoreCase) < 0) continue;
                string container = ReadContainer(set, ref info);
                ushort usage, page, inLen, outLen;
                if (!TryCaps(path, out usage, out page, out inLen, out outLen)) continue;
                if (page == 0xFF00 && usage == 0x000E && outLen > 0)
                    result.Add(new object[] { path, (int)inLen, (int)outLen, container });
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return result;
    }

    /// <summary>The charge channel for one container GUID; null when absent.</summary>
    public static string[] FindChargeChannel(string container)
    {
        string flat = container.Replace("{", "").Replace("}", "");
        foreach (var entry in EnumerateChargeChannels())
        {
            string c = ((string)entry[3]).Replace("{", "").Replace("}", "");
            if (String.Equals(c, flat, StringComparison.OrdinalIgnoreCase))
                return new string[] { (string)entry[0], ((int)entry[1]).ToString(), ((int)entry[2]).ToString() };
        }
        return null;
    }

    public static IntPtr OpenChannel(string path)
    {
        return CreateFile(path, 0xC0000000u, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    }

    public static void CloseChannel(IntPtr h)
    {
        if (h != IntPtr.Zero && h != (IntPtr)(-1)) CloseHandle(h);
    }

    /// <summary>Which write report id / magic this firmware answers; null when none.</summary>
    public static Binding DiscoverBinding(IntPtr h, ushort inLen, ushort outLen)
    {
        if (outLen == 0) return null;
        foreach (byte rid in new byte[] { 0x06, 0xBA })
        {
            foreach (byte magic in new byte[] { 0xA5, 0xFF })
            {
                var q = new byte[outLen];
                q[0] = rid; q[1] = magic; q[2] = 0xAA;
                int written;
                if (!WriteFile(h, q, q.Length, out written, IntPtr.Zero)) continue;
                for (int poll = 0; poll < 4; poll++)
                {
                    Thread.Sleep(60);
                    var a = new byte[inLen];
                    a[0] = rid;
                    if (!HidD_GetInputReport(h, a, a.Length)) continue;
                    int percent, charge;
                    if (TryParseCharge(a, out percent, out charge))
                        return new Binding { Rid = rid, Magic = magic };
                }
            }
        }
        return null;
    }

    /// <summary>One battery query over an open channel with a known binding.</summary>
    public static bool QueryOnce(IntPtr h, int inLen, int outLen, Binding b, out int percent, out int charge)
    {
        percent = -1; charge = -1;
        if (b == null || outLen <= 0) return false;
        var q = new byte[outLen];
        q[0] = b.Rid; q[1] = b.Magic; q[2] = 0xAA;
        int written;
        if (!WriteFile(h, q, q.Length, out written, IntPtr.Zero)) return false;
        for (int poll = 0; poll < 3; poll++)
        {
            Thread.Sleep(60);
            var a = new byte[inLen];
            a[0] = b.Rid;
            if (!HidD_GetInputReport(h, a, a.Length)) continue;
            if (TryParseCharge(a, out percent, out charge)) return true;
        }
        return false;
    }
}
