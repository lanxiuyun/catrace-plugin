# device-battery sidecar query script (Windows).
#
# Two read paths:
# 1. Bluetooth: battery percentage from PnP device nodes under DEVPROPKEY
#    {104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2 (BLE container nodes + Classic
#    service nodes such as Hands-Free). Built-in cmdlets only.
# 2. Rapoo 2.4G dongles: the vendor collection with usage 0x000E accepts a
#    read-only battery query command; the dongle answers on the same channel.
#    Command/response format documented by Chaliang300/vt9 (MIT) for VT9
#    dongles: write [reportId, 0xA5, 0xAA], the answer carries
#    [0x01, charge(1=discharging,>1=charging), percent]. Re-implemented here;
#    the write report id differs per firmware generation (0x06 / 0xBA observed),
#    so both candidates are tried and only a well-formed answer is accepted.
#    These dongles do NOT broadcast status frames on their own, so a passive
#    listener alone never sees anything.
#
# NOTE: this file MUST keep its UTF-8 BOM. Windows PowerShell 5.1 reads BOM-less
# scripts with the ANSI code page, which corrupts non-ASCII comments/strings.
# NOTE: the C# block stays pure ASCII so CodeDom compiles never depend on
# script encoding.
#
# Result is written as UTF-8 JSON to -OutFile (file round-trip avoids console
# code-page mojibake for non-ASCII device names).
param([string]$OutFile)

$ErrorActionPreference = 'Stop'
$K_BATT = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'
$DEBUG = ($env:CATRACE_BATTERY_DEBUG -eq '1')

function Write-Result([string]$json) {
    [IO.File]::WriteAllText($OutFile, $json, [Text.UTF8Encoding]::new($false))
}

# ---------------------------------------------------------------------------
# C# helper: Rapoo battery query + HID enumeration (classic Win32 P/Invoke).
# ---------------------------------------------------------------------------
$cs = @'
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

    static readonly Guid CONTAINER_FMTID = new Guid("8C7ED206-3F8A-4827-B3AB-AE9E1FAEFC6C");

    public class Answer
    {
        public string Container = "";
        public bool HasMousePeer, HasKbdPeer;
        public int Percent = -1;
        public int ChargeStatus = -1;
        public string RawHex = "";
    }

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
    // >1=charging) and a percent <= 100. Percent 0 is treated as "no answer"
    // (a mouse that still reports never sits exactly at 0 in practice, while
    // unrelated reports can carry that pattern with a zero tail).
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

    public static string Hex(byte[] b, int n)
    {
        var sb = new StringBuilder();
        for (int i = 0; i < n && i < b.Length; i++) sb.Append(b[i].ToString("X2")).Append(' ');
        return sb.ToString().TrimEnd();
    }

    /// <summary>Query every Rapoo (VID 0x24AE) charge channel; returns answers keyed by container.</summary>
    public static List<Answer> QueryRapoo()
    {
        var answers = new List<Answer>();
        Guid hidGuid; HidD_GetHidGuid(out hidGuid);
        IntPtr set = SetupDiGetClassDevs(ref hidGuid, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (set == (IntPtr)(-1)) return answers;
        try
        {
            // pass 1: plain mouse/keyboard collections per container (for naming)
            var mouseContainers = new HashSet<string>();
            var kbdContainers = new HashSet<string>();
            var chargePaths = new List<object[]>();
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
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return answers;
    }
}
'@

# ---------------------------------------------------------------------------
# Path 1: Bluetooth PnP node battery
# ---------------------------------------------------------------------------
function Get-BluetoothDevices {
    $byMac = @{}
    $nodes = Get-PnpDevice -PresentOnly | Where-Object {
        $_.InstanceId -like 'BTHENUM*' -or $_.InstanceId -like 'BTHLE*'
    }
    foreach ($d in $nodes) {
        if ($d.InstanceId -match '([0-9A-Fa-f]{12})(?!.*[0-9A-Fa-f]{12})') {
            $mac = $Matches[1].ToUpperInvariant()
        } else {
            continue
        }
        $batt = $null
        try {
            $p = Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName $K_BATT -ErrorAction SilentlyContinue
            if ($p -and $null -ne $p.Data) { $batt = [int]$p.Data }
        } catch {
            $batt = $null
        }
        $entry = $byMac[$mac]
        if (-not $entry) {
            $entry = [ordered]@{
                id = $mac
                name = [string]$d.FriendlyName
                battery = $batt
                status = [string]$d.Status
                instanceId = [string]$d.InstanceId
                source = 'bluetooth'
            }
            $byMac[$mac] = $entry
        } else {
            if ($null -ne $batt) {
                $entry.battery = $batt
                $entry.instanceId = [string]$d.InstanceId
            }
            if ($d.InstanceId -like 'BTHLE\DEV_*' -or $d.InstanceId -like 'BTHENUM\DEV_*') {
                $entry.name = [string]$d.FriendlyName
            }
        }
    }
    return @($byMac.Values | Where-Object { $null -ne $_.battery } | ForEach-Object { $_ })
}

# ---------------------------------------------------------------------------
# Path 2: Rapoo dongle battery query
# ---------------------------------------------------------------------------
try {
    Add-Type -TypeDefinition $cs -Language CSharp | Out-Null
} catch {
    Write-Result ('{"ok":false,"error":' + ($_ | ConvertTo-Json -Compress) + '}')
    exit 1
}

$devices = New-Object 'System.Collections.Generic.List[object]'
foreach ($d in (Get-BluetoothDevices)) { $devices.Add($d) }

$debugChannels = ''
try {
    foreach ($ans in [RapooQuery]::QueryRapoo()) {
        if ($ans.Percent -lt 0) { continue }
        if ($ans.HasMousePeer) { $name = '无线鼠标' }
        elseif ($ans.HasKbdPeer) { $name = '无线键盘' }
        else { $name = '无线外设' }
        $name = "雷柏$name"
        $charging = $ans.ChargeStatus -gt 1
        $id = if ($ans.Container) { $ans.Container } else { 'rapoo:' + $ans.RawHex }
        $devices.Add([ordered]@{
            id = $id
            name = $name
            battery = $ans.Percent
            charging = $charging
            status = 'OK'
            instanceId = ''
            source = 'rapoo-query'
        })
        if ($DEBUG) { $debugChannels = $ans.RawHex }
    }
} catch {
    if ($DEBUG) { $debugChannels = 'query-error: ' + $_.Exception.Message }
}

# Same-name twins get an id suffix to stay distinguishable. Last 4 chars: MAC
# twins differ at the end (0955/0956), and so do container GUIDs.
$array = @($devices.ToArray())
$dupes = $array | Group-Object name | Where-Object { $_.Count -gt 1 }
foreach ($g in $dupes) {
    foreach ($item in $g.Group) {
        $flatId = ($item.id -replace '[-{}]', '')
        $suffix = $flatId.Substring($flatId.Length - 4).ToUpperInvariant()
        $item.name = '{0} ({1})' -f $item.name, $suffix
    }
}

$parts = @()
foreach ($item in $array) { $parts += ($item | ConvertTo-Json -Compress -Depth 3) }
$payload = '{"ok":true,"devices":[' + ($parts -join ',') + ']'
if ($DEBUG) {
    $payload += ',"debug":{"rapoo":' + ($debugChannels | ConvertTo-Json -Compress) + '}'
}
$payload += '}'
Write-Result $payload
exit 0
