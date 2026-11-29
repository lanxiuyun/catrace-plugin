// HidBatt battery driver for the device-battery Catrace plugin.
//
// Ported from BatteryHub v2 (github.com/ferloom/Wireless-Device-Battery-Monitor,
// src/drivers/hid_battery.rs, GPL-3.0, (c) ferloom). AGPL-3.0 with the Catrace host.
//
// Devices whose USB mode reports battery through the Windows HidBatt driver: read the
// documented battery IOCTLs on the GUID_DEVICE_BATTERY interface. Only the allowlisted
// ids are read (a UPS or a laptop battery is never taken for a device).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HidBattDriver
{
    // Allowlist from BatteryHub (issue #144, not confirmed on their hardware either).
    static readonly ushort[] DevVid = { 0x3654 };
    static readonly ushort[] DevPid = { 0x4A55 };
    static readonly string[] DevName = { "QCY H3 Pro" };

    // GUID_DEVICE_BATTERY
    static readonly Guid BatteryClass = new Guid("72631e54-78a4-11d0-bcf7-00aa00b7b32a");

    // CTL_CODE(FILE_DEVICE_BATTERY=0x29, fn, METHOD_BUFFERED=0, FILE_READ_ACCESS=1)
    const int IOCTL_BATTERY_QUERY_TAG = 0x00290040;
    const int IOCTL_BATTERY_QUERY_INFORMATION = 0x00290044;
    const int IOCTL_BATTERY_QUERY_STATUS = 0x00290048;
    // BATTERY_POWER_STATE bits
    const uint POWER_CHARGING = 0x00000008;

    [StructLayout(LayoutKind.Sequential)]
    public struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved; }

    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr enumerator, IntPtr hwnd, int flags);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern bool SetupDiEnumDeviceInterfaces(IntPtr h, IntPtr idx, ref Guid g, int member, ref SP_DEVICE_INTERFACE_DATA d);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto)]
    public static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr h, ref SP_DEVICE_INTERFACE_DATA d, IntPtr detail, int size, out int req, IntPtr info);
    [DllImport("setupapi.dll")] public static extern bool SetupDiDestroyDeviceInfoList(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr tmpl);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool DeviceIoControl(IntPtr h, int code, byte[] inBuf, int inSize, byte[] outBuf, int outSize, out int returned, IntPtr overlapped);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

    public class DeviceResult
    {
        public string Id = "";
        public string Name = "";
        public int Percent = -1;
        public bool Charging;
        public bool HasBattery = true;
        public string Source = "hidbatt";
    }

    static bool Ioctl(IntPtr h, int code, byte[] input, byte[] output)
    {
        int returned;
        return DeviceIoControl(h, code, input, input != null ? input.Length : 0, output, output != null ? output.Length : 0, out returned, IntPtr.Zero);
    }

    static uint ReadU32(byte[] b, int off) { return BitConverter.ToUInt32(b, off); }

    /// <summary>(percent, charging) of the battery device at path; false on failure.</summary>
    static bool ReadBattery(string path, out int percent, out bool charging)
    {
        percent = -1; charging = false;
        IntPtr h = CreateFile(path, 0xC0000000u, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (h == (IntPtr)(-1)) return false;
        try
        {
            var tagBuf = new byte[4];
            if (!Ioctl(h, IOCTL_BATTERY_QUERY_TAG, new byte[4], tagBuf)) return false;
            uint tag = ReadU32(tagBuf, 0);
            if (tag == 0) return false;

            // BATTERY_QUERY_INFORMATION { tag, InformationLevel=BatteryInformation(0), AtRate }
            var qi = new byte[12];
            Array.Copy(BitConverter.GetBytes(tag), 0, qi, 0, 4);
            var info = new byte[64];
            if (!Ioctl(h, IOCTL_BATTERY_QUERY_INFORMATION, qi, info)) return false;
            uint full = ReadU32(info, 20); // FullChargedCapacity
            if (full == 0 || full == 0xFFFFFFFF) return false;

            // BATTERY_WAIT_STATUS { tag, 0, 0 } -> BATTERY_STATUS { PowerState, Capacity, Voltage, Rate }
            var ws = new byte[12];
            Array.Copy(BitConverter.GetBytes(tag), 0, ws, 0, 4);
            var st = new byte[16];
            if (!Ioctl(h, IOCTL_BATTERY_QUERY_STATUS, ws, st)) return false;
            uint powerState = ReadU32(st, 0);
            uint capacity = ReadU32(st, 4);
            if (capacity == 0xFFFFFFFF) return false;
            percent = (int)Math.Min(100, ((ulong)capacity * 100 + full / 2) / full);
            charging = (powerState & POWER_CHARGING) != 0;
            return true;
        }
        finally { CloseHandle(h); }
    }

    /// <summary>Battery devices present, for the allowlisted ids only.</summary>
    public static List<DeviceResult> Collect()
    {
        var results = new List<DeviceResult>();
        IntPtr set = SetupDiGetClassDevs(ref BatteryClass, IntPtr.Zero, IntPtr.Zero, 0x12 /*PRESENT|INTERFACE*/);
        if (set == (IntPtr)(-1)) return results;
        try
        {
            for (int i = 0; ; i++)
            {
                var ifd = new SP_DEVICE_INTERFACE_DATA(); ifd.cbSize = Marshal.SizeOf(ifd);
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref BatteryClass, i, ref ifd)) break;
                int reqSize;
                SetupDiGetDeviceInterfaceDetail(set, ref ifd, IntPtr.Zero, 0, out reqSize, IntPtr.Zero);
                IntPtr buf = Marshal.AllocHGlobal(reqSize);
                string path = null;
                try
                {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    int dummy;
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref ifd, buf, reqSize, out dummy, IntPtr.Zero)) continue;
                    path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                }
                finally { Marshal.FreeHGlobal(buf); }
                if (path == null) continue;
                string lower = path.ToLowerInvariant();
                for (int d = 0; d < DevVid.Length; d++)
                {
                    string needle = string.Format("vid_{0:x4}&pid_{1:x4}", DevVid[d], DevPid[d]);
                    if (!lower.Contains(needle)) continue;
                    int percent; bool charging;
                    if (!ReadBattery(path, out percent, out charging)) break;
                    results.Add(new DeviceResult
                    {
                        Id = needle,
                        Name = DevName[d],
                        Percent = percent,
                        Charging = charging,
                    });
                    break;
                }
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return results;
    }
}
