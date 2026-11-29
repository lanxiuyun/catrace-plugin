// Logitech HID++ battery driver for the device-battery Catrace plugin.
//
// Ported from BatteryHub v2 (github.com/ferloom/Wireless-Device-Battery-Monitor,
// src/drivers/logitech.rs, GPL-3.0, (c) ferloom) — a Rust recode of the original
// krisgfx9 BatteryHub. Upstream protocol facts credit Solaar (GPL-2.0+) and
// HeadsetControl. This C# port is AGPL-3.0 with the Catrace host; changes from
// the Rust original are marked PORT NOTE.
//
// Message format: [report][device index][feature index][function<<4 | sw id][params...]
//   report 0x10 = short (7 bytes), 0x11 = long (20 bytes)
//   HID++ 2.0 error: [.., 0xFF, feature, fn|sw, code]   HID++ 1.0 error: [.., 0x8F, sub, address, code]
// Battery features: 0x1004 unified battery, 0x1000 battery status, 0x1001 battery voltage,
// 0x1F20 ADC measurement (headsets). HID++ 1.0 devices: registers 0x0D and 0x07.
// Receivers (Unifying / LIGHTSPEED / Nano / Bolt): pairing register 0xB5 (sub 0x20+n-1,
// Bolt 0x50+n; extended serial 0x30+n-1), notification flags 0x00, 0x41 link notifications.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class LogitechDriver
{
    const ushort VID = 0x046D;
    const byte SW_ID = 0x0D;

    // LIGHTSPEED dongles that speak only HID++ 2.0 and relay one paired device on index 1.
    static bool IsPassthroughDongle(ushort pid) { return pid == 0xC54F; }
    // Logi Bolt receivers keep pairing info in 0x50 + n instead of 0x20 + n - 1.
    static bool IsBoltReceiver(ushort pid) { return pid == 0xC548; }

    public class DeviceResult
    {
        public string Id = "";
        public string Name = "";
        public int Percent = -1;
        public bool Charging;
        public bool HasBattery;
        public string Source = "logitech-hidpp";
    }

    class Coll
    {
        public string Path; public ushort Page, Usage, InLen, OutLen; public string Product;
    }

    class Dev
    {
        public IntPtr H; public int InLen, OutLen;
        public IntPtr OvMem; public IntPtr Ev;

        public static Dev Open(Coll c)
        {
            IntPtr h = RapooQuery.OpenCollection(c.Path);
            if (h == IntPtr.Zero || h == (IntPtr)(-1)) return null;
            var d = new Dev { H = h, InLen = c.InLen, OutLen = c.OutLen };
            d.Ev = CreateEvent(IntPtr.Zero, false, false, null);
            var ov = new OVERLAPPED { EventHandle = d.Ev };
            d.OvMem = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(OVERLAPPED)));
            Marshal.StructureToPtr(ov, d.OvMem, false);
            return d;
        }

        public void Close()
        {
            if (OvMem != IntPtr.Zero) Marshal.FreeHGlobal(OvMem);
            if (Ev != IntPtr.Zero) CloseHandle(Ev);
            if (H != IntPtr.Zero && H != (IntPtr)(-1)) CloseHandle(H);
            OvMem = IntPtr.Zero; Ev = IntPtr.Zero; H = IntPtr.Zero;
        }

        // Full overlapped write; vendor writes complete quickly.
        public bool Write(byte[] buf)
        {
            ResetEvent(Ev);
            int read;
            if (!WriteFile(H, buf, buf.Length, out read, OvMem))
            {
                int err = Marshal.GetLastWin32Error();
                if (err != 997 /*ERROR_IO_PENDING*/) return false;
                int w = WaitForSingleObject(Ev, 2000);
                if (w != 0) { CancelIoEx(H, IntPtr.Zero); return false; }
                int got;
                if (!GetOverlappedResult(H, OvMem, out got, false)) return false;
            }
            return true;
        }

        // One overlapped read with a timeout; null when nothing arrived in time.
        public byte[] Read(int timeoutMs)
        {
            var buf = new byte[InLen > 0 ? InLen : 32];
            ResetEvent(Ev);
            int read;
            if (!ReadFile(H, buf, buf.Length, out read, OvMem))
            {
                int err = Marshal.GetLastWin32Error();
                if (err != 997) return null;
                int w = WaitForSingleObject(Ev, timeoutMs);
                if (w != 0) { CancelIoEx(H, IntPtr.Zero); return null; }
                if (!GetOverlappedResult(H, OvMem, out read, false)) return null;
            }
            if (read <= 0) return null;
            var outBuf = new byte[read];
            Array.Copy(buf, outBuf, read);
            return outBuf;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct OVERLAPPED
    {
        public IntPtr Internal; public IntPtr InternalHigh;
        public uint OffsetLow, OffsetHigh; public IntPtr Pointer; public IntPtr EventHandle;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(IntPtr h, byte[] buf, int count, out int read, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteFile(IntPtr h, byte[] buf, int count, out int written, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetOverlappedResult(IntPtr h, IntPtr overlapped, out int read, bool wait);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CancelIoEx(IntPtr h, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateEvent(IntPtr attrs, bool manual, bool initial, string name);
    [DllImport("kernel32.dll")] static extern bool ResetEvent(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern int WaitForSingleObject(IntPtr h, int ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    enum ReplyKind { Ok, Err, None }
    class Reply { public ReplyKind Kind; public byte[] Params; public byte Code; }

    class Hidpp
    {
        public Dev S, L;

        public static Hidpp Open(Coll shortC, Coll longC)
        {
            Dev s = shortC != null ? Dev.Open(shortC) : null;
            Dev l = longC != null ? Dev.Open(longC) : null;
            if (s == null && l == null) return null;
            return new Hidpp { S = s, L = l };
        }

        public void CloseAll()
        {
            if (S != null) S.Close();
            if (L != null) L.Close();
        }

        // request(): write the message, then read both channels until a reply for
        // (idx, b2, b3) or an error reply arrives, or the deadline passes.
        public Reply Request(byte idx, byte b2, byte b3, byte[] parameters, bool forceShort, int timeoutMs)
        {
            Dev dev = (L != null && !forceShort) ? L : (S != null ? S : null);
            if (dev == null) return new Reply { Kind = ReplyKind.None };
            bool useLong = L != null && !forceShort;
            int len = useLong ? 20 : 7;
            var msg = new byte[len];
            msg[0] = useLong ? (byte)0x11 : (byte)0x10;
            msg[1] = idx; msg[2] = b2; msg[3] = b3;
            for (int i = 0; i < parameters.Length && 4 + i < len; i++) msg[4 + i] = parameters[i];
            if (!dev.Write(msg)) return new Reply { Kind = ReplyKind.None };

            DateTime end = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < end)
            {
                foreach (Dev d in new Dev[] { L, S })
                {
                    if (d == null) continue;
                    byte[] r = d.Read(15);
                    if (r == null || r.Length < 7 || (r[0] != 0x10 && r[0] != 0x11) || r[1] != idx) continue;
                    if (r[2] == b2 && r[3] == b3)
                    {
                        var ok = new byte[r.Length - 4];
                        Array.Copy(r, 4, ok, 0, ok.Length);
                        return new Reply { Kind = ReplyKind.Ok, Params = ok };
                    }
                    if ((r[2] == 0xFF || r[2] == 0x8F) && r[3] == b2 && r[4] == b3)
                        return new Reply { Kind = ReplyKind.Err, Code = r[5] };
                }
            }
            return new Reply { Kind = ReplyKind.None };
        }

        // HID++ 2.0 call: feature index + function number.
        public byte[] Call(byte idx, byte feature, byte func, byte[] parameters)
        {
            Reply r = Request(idx, feature, (byte)((func << 4) | SW_ID), parameters, false, 500);
            return r.Kind == ReplyKind.Ok ? r.Params : null;
        }

        // Root feature 0x0000 function 0 = GetFeature: resolve a feature id to its index (0 = missing).
        public byte FeatureIndex(byte idx, ushort featureId)
        {
            byte[] p = Call(idx, 0x00, 0, new byte[] { (byte)(featureId >> 8), (byte)(featureId & 0xFF) });
            return (p != null && p.Length >= 1) ? p[0] : (byte)0;
        }

        // Send and drain every reply/notification for ms: used to collect 0x41 link events.
        public List<byte[]> SendAndCollect(byte b2, byte b3, byte[] parameters, int ms)
        {
            var outList = new List<byte[]>();
            Dev dev = L != null ? L : S;
            if (dev == null) return outList;
            bool useLong = L != null;
            int len = useLong ? 20 : 7;
            var msg = new byte[len];
            msg[0] = useLong ? (byte)0x11 : (byte)0x10;
            msg[1] = 0xFF; msg[2] = b2; msg[3] = b3;
            for (int i = 0; i < parameters.Length && 4 + i < len; i++) msg[4 + i] = parameters[i];
            if (!dev.Write(msg)) return outList;
            DateTime end = DateTime.UtcNow.AddMilliseconds(ms);
            while (DateTime.UtcNow < end)
            {
                foreach (Dev d in new Dev[] { L, S })
                {
                    if (d == null) continue;
                    byte[] r = d.Read(15);
                    if (r == null || r.Length < 4 || (r[0] != 0x10 && r[0] != 0x11)) continue;
                    var payload = new byte[r.Length - 2];
                    Array.Copy(r, 2, payload, 0, payload.Length);
                    outList.Add(payload);
                }
            }
            return outList;
        }
    }

    class Slot { public byte Idx; public ushort Wpid; public bool? Link; public uint Serial; public bool HasSerial; public string Kind; }

    static string PairingKind(byte k)
    {
        switch (k & 0x0F)
        {
            case 0x01: return "keyboard";
            case 0x02: case 0x08: return "mouse";
            case 0x0B: case 0x0C: return "gamepad";
            case 0x0D: return "headset";
            default: return "";
        }
    }

    // 0xB5 reply of sub 0x20 + n - 1 -> (wpid, kind nibble). None when the slot is empty.
    static bool ParsePairing(byte sub, byte[] p, out ushort wpid, out byte kind)
    {
        wpid = 0; kind = 0;
        if (p.Length < 8 || p[0] != sub) return false;
        wpid = (ushort)((p[3] << 8) | p[4]);
        if (wpid == 0 || wpid == 0xFFFF) return false;
        kind = (byte)(p[7] & 0x0F);
        return true;
    }

    // Bolt: sub 0x50 + n, layout [sub][kind lo][wpid lo][wpid hi][serial x4].
    static bool ParseBoltPairing(byte sub, byte[] p, out ushort wpid, out byte kind, out uint serial, out bool hasSerial)
    {
        wpid = 0; kind = 0; serial = 0; hasSerial = false;
        if (p.Length < 4 || p[0] != sub) return false;
        wpid = (ushort)((p[3] << 8) | p[2]);
        if (wpid == 0 || wpid == 0xFFFF) return false;
        kind = (byte)(p[1] & 0x0F);
        if (p.Length >= 8)
        {
            uint s = ((uint)p[4] << 24) | ((uint)p[5] << 16) | ((uint)p[6] << 8) | p[7];
            if (s != 0 && s != 0xFFFFFFFF) { serial = s; hasSerial = true; }
        }
        return true;
    }

    // Extended pairing: sub 0x30 + n - 1 -> [sub][serial x4].
    static bool ParseExtPairing(byte sub, byte[] p, out uint serial)
    {
        serial = 0;
        if (p.Length < 5 || p[0] != sub) return false;
        serial = ((uint)p[1] << 24) | ((uint)p[2] << 16) | ((uint)p[3] << 8) | p[4];
        return serial != 0 && serial != 0xFFFFFFFF;
    }

    // A 0x41 device connection notification -> (device index, link established).
    static bool ParseLinkNotification(byte[] r, out byte idx, out bool link)
    {
        idx = 0; link = false;
        if (r.Length < 7 || r[0] != 0x10 || r[2] != 0x41 || r[3] == 0 || r[1] < 1 || r[1] > 6) return false;
        idx = r[1]; link = (r[4] & 0x40) == 0;
        return true;
    }

    // Paired slots of a receiver from its pairing registers. Null when the receiver has no
    // readable pairing register (then every index is pinged instead).
    static List<Slot> ReceiverSlots(Hidpp h, bool bolt)
    {
        var slots = new List<Slot>();
        bool answered = false;
        for (byte n = 1; n <= 6; n++)
        {
            byte sub = bolt ? (byte)(0x50 + n) : (byte)(0x20 + n - 1);
            Reply r = h.Request(0xFF, 0x83, 0xB5, new byte[] { sub }, true, 900);
            if (r.Kind == ReplyKind.Ok)
            {
                answered = true;
                ushort wpid; byte kind; uint serial; bool hasSerial;
                bool paired = bolt
                    ? ParseBoltPairing(sub, r.Params, out wpid, out kind, out serial, out hasSerial)
                    : ParsePairing(sub, r.Params, out wpid, out kind) && SerialFor(h, n, out serial, out hasSerial);
                if (paired)
                {
                    slots.Add(new Slot { Idx = n, Wpid = wpid, Kind = PairingKind(kind), Serial = serial, HasSerial = hasSerial });
                }
            }
            else if (r.Kind == ReplyKind.Err)
            {
                answered = true; // empty slot
            }
        }
        if (!answered || slots.Count == 0) return null;
        // Wireless notifications on (Solaar does the same), then collect one 0x41 per device.
        Reply f = h.Request(0xFF, 0x81, 0x00, new byte[] { }, true, 900);
        if (f.Kind == ReplyKind.Ok && f.Params.Length >= 3 && (f.Params[1] & 0x01) == 0)
        {
            h.Request(0xFF, 0x80, 0x00, new byte[] { f.Params[0], (byte)(f.Params[1] | 0x01), f.Params[2] }, true, 900);
        }
        foreach (byte[] r in h.SendAndCollect(0x80, 0x02, new byte[] { 0x02 }, 400))
        {
            byte idx; bool up;
            if (ParseLinkNotification(r, out idx, out up))
            {
                foreach (Slot s in slots) if (s.Idx == idx) s.Link = up;
            }
        }
        return slots;
    }

    static bool SerialFor(Hidpp h, byte n, out uint serial, out bool hasSerial)
    {
        byte ext = (byte)(0x30 + n - 1);
        Reply r = h.Request(0xFF, 0x83, 0xB5, new byte[] { ext }, true, 900);
        if (r.Kind == ReplyKind.Ok && ParseExtPairing(ext, r.Params, out serial)) { hasSerial = true; return true; }
        serial = 0; hasSerial = false;
        return true; // slot paired even without a serial
    }

    // Voltage -> % for a typical Li-ion cell (mice/keyboards).
    static int LiIonPercent(int mv)
    {
        int[] v = { 4186, 4067, 3989, 3922, 3859, 3811, 3778, 3751, 3717, 3671, 3646, 3579, 3500 };
        int[] p = { 100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 5, 2, 0 };
        return Interpolate(mv, v, p);
    }

    // Voltage -> % for G headsets (HeadsetControl and G HUB power models).
    static int HeadsetPercent(int mv)
    {
        int[] p6 = { 100, 50, 30, 20, 5, 0 };
        int[] p21 = { 100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5, 0 };
        int[] v;
        int[] p;
        // PORT NOTE: the Rust original switches on the headset PID; the generic default
        // curve is used here because the PID is not threaded through this function yet.
        v = new int[] { 4100, 3850, 3780, 3730, 3650, 3300 };
        p = p6;
        return Interpolate(mv, v, p);
    }

    static int Interpolate(int x, int[] xs, int[] ys)
    {
        if (x <= xs[0]) return ys[0];
        for (int i = 1; i < xs.Length; i++)
        {
            if (x <= xs[i])
            {
                int span = xs[i] - xs[i - 1];
                if (span == 0) return ys[i];
                return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / span;
            }
        }
        return ys[ys.Length - 1];
    }

    class Status { public int Percent = -1; public bool Charging; public bool Full; public int Millivolts; public string LevelText = ""; public string Name = ""; public string Kind = ""; }

    // Fills battery fields from whichever battery feature the device has. False when none.
    static bool ReadBattery20(Hidpp h, byte idx, Status s)
    {
        byte f = h.FeatureIndex(idx, 0x1004); // UNIFIED_BATTERY: get_status (fn 1)
        if (f != 0)
        {
            byte[] p = h.Call(idx, f, 1, new byte[] { });
            if (p != null && p.Length >= 3)
            {
                int soc = p[0]; byte level = p[1]; byte st = p[2];
                if (soc > 0 && soc <= 100) s.Percent = soc;
                else if (level != 0)
                {
                    if ((level & 8) != 0) { s.Percent = 100; s.LevelText = "Full"; }
                    else if ((level & 4) != 0) { s.Percent = 60; s.LevelText = "Good"; }
                    else if ((level & 2) != 0) { s.Percent = 20; s.LevelText = "Low"; }
                    else { s.Percent = 5; s.LevelText = "Critical"; }
                }
                s.Charging = st >= 1 && st <= 3;
                s.Full = st == 3;
                return true;
            }
        }
        f = h.FeatureIndex(idx, 0x1000); // BATTERY_STATUS
        if (f != 0)
        {
            byte[] p = h.Call(idx, f, 0, new byte[] { });
            if (p != null && p.Length >= 3)
            {
                byte st = p[2];
                s.Charging = st >= 1 && st <= 4;
                s.Full = st == 3;
                s.Percent = p[0] <= 100 ? p[0] : -1;
                if (s.Percent == 0 && st == 3) s.Percent = 100;
                return true;
            }
        }
        f = h.FeatureIndex(idx, 0x1001); // BATTERY_VOLTAGE
        if (f != 0)
        {
            byte[] p = h.Call(idx, f, 0, new byte[] { });
            if (p != null && p.Length >= 3)
            {
                s.Millivolts = (p[0] << 8) | p[1];
                s.Charging = (p[2] & 0x80) != 0;
                if (s.Millivolts != 0) s.Percent = LiIonPercent(s.Millivolts);
                return true;
            }
        }
        f = h.FeatureIndex(idx, 0x1F20); // ADC_MEASUREMENT (headsets)
        if (f != 0)
        {
            byte[] p = h.Call(idx, f, 0, new byte[] { });
            if (p != null && p.Length >= 3)
            {
                s.Millivolts = (p[0] << 8) | p[1];
                s.Charging = p[2] == 0x03;
                if (s.Millivolts != 0) s.Percent = HeadsetPercent(s.Millivolts);
                return true;
            }
        }
        return false;
    }

    // DEVICE_NAME (0x0005): len + chunked reads; type from fn 2.
    static void ReadNameAndType20(Hidpp h, byte idx, Status s)
    {
        byte f = h.FeatureIndex(idx, 0x0005);
        if (f == 0) return;
        byte[] p = h.Call(idx, f, 0, new byte[] { });
        if (p != null && p.Length >= 1)
        {
            int len = p[0];
            var bytes = new List<byte>();
            while (bytes.Count < len)
            {
                byte[] chunk = h.Call(idx, f, 1, new byte[] { (byte)bytes.Count });
                if (chunk == null || chunk.Length == 0) break;
                int take = Math.Min(chunk.Length, len - bytes.Count);
                int zero = Array.IndexOf(chunk, (byte)0);
                if (zero >= 0) { for (int i = 0; i < Math.Min(zero, take); i++) bytes.Add(chunk[i]); break; }
                for (int i = 0; i < take; i++) bytes.Add(chunk[i]);
            }
            if (bytes.Count > 0)
            {
                string name = Encoding.UTF8.GetString(bytes.ToArray());
                if (name.Length > 0)
                {
                    if (name.StartsWith("Logitech") || name.StartsWith("G ") || name.StartsWith("MX")) s.Name = name;
                    else s.Name = "Logitech " + name;
                }
            }
        }
        byte[] t = h.Call(idx, f, 2, new byte[] { });
        if (t != null && t.Length >= 1)
        {
            switch (t[0])
            {
                case 0x00: case 0x02: s.Kind = "keyboard"; break;
                case 0x03: case 0x04: case 0x05: s.Kind = "mouse"; break;
                case 0x08: s.Kind = "headset"; break;
                case 0x0B: case 0x0C: s.Kind = "gamepad"; break;
            }
        }
    }

    // DEVICE_INFORMATION (0x0003) unit id: identifies the physical device across receiver / cable.
    static string ReadUnitId20(Hidpp h, byte idx)
    {
        byte f = h.FeatureIndex(idx, 0x0003);
        if (f == 0) return "";
        byte[] p = h.Call(idx, f, 0, new byte[] { });
        if (p != null && p.Length >= 5 && (p[1] | p[2] | p[3] | p[4]) != 0)
            return Hex4(((p[1] << 8) | p[2]) & 0xFFFF) + Hex4(((p[3] << 8) | p[4]) & 0xFFFF);
        return "";
    }

    static string Hex4(int v) { return (v & 0xFFFF).ToString("X4"); }

    // HID++ 1.0 devices: register 0x0D (battery %) or 0x07 (battery level 1..7).
    static bool ReadBattery10(Hidpp h, byte idx, Status s)
    {
        Reply r = h.Request(idx, 0x81, 0x0D, new byte[] { }, true, 500);
        if (r.Kind == ReplyKind.Ok && r.Params.Length >= 3 && r.Params[0] != 0 && r.Params[0] <= 100)
        {
            s.Percent = r.Params[0];
            s.Charging = r.Params[2] >= 0x21 && r.Params[2] <= 0x26;
            return true;
        }
        r = h.Request(idx, 0x81, 0x07, new byte[] { }, true, 500);
        if (r.Kind == ReplyKind.Ok && r.Params.Length >= 2 && r.Params[0] != 0)
        {
            int[] pct = { 0, 5, 10, 20, 35, 50, 75, 100 };
            int lvl = Math.Min(r.Params[0], (byte)7);
            s.Percent = pct[lvl];
            switch (lvl)
            {
                case 7: s.LevelText = "Full"; break;
                case 5: case 6: s.LevelText = "Good"; break;
                case 3: case 4: s.LevelText = "Low"; break;
                default: s.LevelText = "Critical"; break;
            }
            s.Charging = r.Params[1] >= 0x21 && r.Params[1] <= 0x26;
            return true;
        }
        return false;
    }

    // Identifies the physical device a collection belongs to (strips "&colNN" and the last "&NNNN").
    static string PhysicalKey(Coll c)
    {
        string p = c.Path.ToLowerInvariant();
        string[] parts = p.Split(new[] { '#' }, 4);
        if (parts.Length < 4) return "";
        string hw = parts[1];
        int col = hw.IndexOf("&col", StringComparison.Ordinal);
        if (col >= 0) hw = hw.Remove(col, Math.Min(6, hw.Length - col));
        string inst = parts[2];
        int amp = inst.LastIndexOf('&');
        if (amp >= 0) inst = inst.Substring(0, amp);
        return hw + "#" + inst;
    }

    static byte PingMs(Hidpp h, byte idx, int ms, out Reply reply)
    {
        reply = h.Request(idx, 0x00, (byte)(0x10 | SW_ID), new byte[] { 0, 0, 0x5A }, false, ms);
        return idx;
    }

    static string GuessKind(string name)
    {
        string n = (name ?? "").ToLowerInvariant();
        if (n.Contains("headset") || n.Contains("g733") || n.Contains("g535") || n.Contains("g321")) return "headset";
        if (n.Contains("keyboard") || n.Contains("k3") || n.Contains("g513") || n.Contains("g515") || n.Contains("mx key")) return "keyboard";
        if (n.Contains("mouse") || n.Contains("g502") || n.Contains("g309") || n.Contains("pro x")) return "mouse";
        return "";
    }

    /// <summary>Collect battery status for every present Logitech device/receiver.</summary>
    public static List<DeviceResult> Collect()
    {
        var results = new List<DeviceResult>();
        var all = RapooQuery.EnumerateAllCollections();
        var products = new Dictionary<string, ushort>(); // pidHex -> pid value (dedup)
        foreach (string[] c in all)
        {
            if (string.Equals(c[1], "046d", StringComparison.OrdinalIgnoreCase))
            {
                ushort pidVal;
                if (ushort.TryParse(c[2], System.Globalization.NumberStyles.HexNumber, null, out pidVal))
                    products[c[2].ToLowerInvariant()] = pidVal;
            }
        }
        foreach (var kv in products)
        {
            ushort pid = kv.Value;
            bool passthrough = IsPassthroughDongle(pid);
            var shorts = new List<Coll>();
            var longs = new List<Coll>();
            foreach (string[] c in all)
            {
                if (!string.Equals(c[1], "046d", StringComparison.OrdinalIgnoreCase) || !string.Equals(c[2], kv.Key, StringComparison.OrdinalIgnoreCase)) continue;
                var coll = new Coll
                {
                    Path = c[0],
                    Page = Convert.ToUInt16(c[3].Substring(2), 16),
                    Usage = Convert.ToUInt16(c[4].Substring(2), 16),
                    InLen = ushort.Parse(c[5]),
                    OutLen = ushort.Parse(c[6]),
                    Product = c[8],
                };
                if (coll.OutLen == 7 && ((coll.Page == 0xFF00 && coll.Usage == 0x0001) || (passthrough && coll.Page == 0xFF43 && coll.Usage == 0x0301))) shorts.Add(coll);
                if (coll.OutLen == 20 && ((coll.Page == 0xFF00 && coll.Usage == 0x0002) || (coll.Page == 0xFF43 && (coll.Usage == 0x0202 || (passthrough && coll.Usage == 0x0302))))) longs.Add(coll);
            }
            if (shorts.Count == 0 && longs.Count == 0) continue;

            // group by physical device (two receivers with the same pid are separate)
            var groups = new List<string>();
            var keyToIndex = new Dictionary<string, int>();
            foreach (Coll c in shorts) GroupOf(c, groups, keyToIndex);
            foreach (Coll c in longs) GroupOf(c, groups, keyToIndex);
            for (int g = 0; g < groups.Count; g++)
            {
                string key = groups[g];
                Coll shortC = shorts.Find(x => PhysicalKey(x) == key);
                Coll longC = longs.Find(x => PhysicalKey(x) == key);
                string suffix = g > 0 ? "#" + (g + 1) : "";
                DeviceResult found = PollDevice(pid, shortC, longC, suffix);
                if (found != null) results.Add(found);
            }
        }
        return results;
    }

    static void GroupOf(Coll c, List<string> groups, Dictionary<string, int> keyToIndex)
    {
        string k = PhysicalKey(c);
        if (string.IsNullOrEmpty(k)) k = c.Path;
        if (!keyToIndex.ContainsKey(k)) { keyToIndex[k] = groups.Count; groups.Add(k); }
    }

    static DeviceResult PollDevice(ushort pid, Coll shortC, Coll longC, string suffix)
    {
        if (shortC == null && longC == null) return null;
        Hidpp h = Hidpp.Open(shortC, longC);
        if (h == null) return null;
        try
        {
            Coll main = longC ?? shortC;
            string product = main.Product ?? "";
            bool isReceiver = product.IndexOf("Receiver", StringComparison.OrdinalIgnoreCase) >= 0;
            string pathLower = main.Path.ToLowerInvariant();
            bool bluetooth = pathLower.Contains("{00001812-") || pathLower.Contains("{00001124-");
            bool passthrough = IsPassthroughDongle(pid);

            List<Slot> slots = (isReceiver && !passthrough && !bluetooth) ? ReceiverSlots(h, IsBoltReceiver(pid)) : null;

            List<byte> indices = new List<byte>();
            if (slots != null) foreach (Slot s in slots) indices.Add(s.Idx);
            else if (passthrough) indices.Add(1);
            else
            {
                Reply pingFf = h.Request(0xFF, 0x00, (byte)(0x10 | SW_ID), new byte[] { 0, 0, 0x5A }, false, 400);
                bool direct = pingFf.Kind == ReplyKind.Ok && pingFf.Params != null && pingFf.Params.Length >= 3 && pingFf.Params[0] >= 2;
                if (bluetooth || direct) indices.Add(0xFF);
                else for (byte i = 1; i <= 6; i++) indices.Add(i);
            }

            DeviceResult best = null;
            foreach (byte idx in indices)
            {
                var s = new Status();
                s.Name = (idx == 0xFF && product.Length > 0) ? product : "Logitech wireless device";
                Slot slot = null;
                if (slots != null) foreach (Slot sl in slots) if (sl.Idx == idx) slot = sl;
                if (slot != null && slot.Kind.Length > 0) s.Kind = slot.Kind;

                Reply reply;
                if (slot != null && slot.Link == false) PingMs(h, idx, 400, out reply);       // not linked: short try
                else if (slot != null) PingMs(h, idx, 2000, out reply);                       // paired: give a sleeping device time
                else PingMs(h, idx, 400, out reply);

                bool okReply = reply.Kind == ReplyKind.Ok && reply.Params != null && reply.Params.Length >= 3 && reply.Params[0] >= 2;
                bool found = false;
                if (okReply)
                {
                    ReadNameAndType20(h, idx, s);
                    found = ReadBattery20(h, idx, s);
                }
                else if (reply.Kind == ReplyKind.Err && reply.Code == 0x01)
                {
                    found = ReadBattery10(h, idx, s); // HID++ 1.0 device
                }
                if (!found) continue;

                // stable id: unit id when readable, else the slot serial, else receiver+index
                string unit = found ? ReadUnitId20(h, idx) : "";
                string id;
                if (unit.Length > 0) id = "logi:unit:" + unit;
                else if (slot != null && slot.HasSerial) id = "logi:unit:" + slot.Serial.ToString("X8");
                else id = "logi:" + pid.ToString("X4") + suffix + ":" + idx;

                if (s.Kind.Length == 0) s.Kind = GuessKind(s.Name);
                string name = s.Name.Length > 0 ? s.Name : "Logitech wireless device";

                if (best == null || (s.Percent > best.Percent && s.Percent >= 0))
                {
                    best = new DeviceResult
                    {
                        Id = id,
                        Name = name,
                        Percent = s.Percent,
                        Charging = s.Charging,
                        HasBattery = true,
                    };
                }
            }
            return best;
        }
        finally
        {
            h.CloseAll();
        }
    }
}
