// Lấy tiếng của riêng một chương trình (Windows 10 bản 20348 trở lên, Windows 11).
//   app-audio.exe list               -> JSON các chương trình có thể chọn, usesMic là đang dùng mic
//   app-audio.exe meter              -> mỗi 0,3 giây một dòng JSON như list, kèm level là độ lớn tiếng 0..1
//   app-audio.exe listen zoom.exe    -> stdout: [uint16 nguồn][uint16 số mẫu][int16 mono 16 kHz...]
//                                       stderr: "open N" mỗi khi số tiến trình đang nghe thay đổi,
//                                       "mic [...]" mỗi khi các chương trình đang dùng mic thay đổi
// Tự thoát khi chương trình mẹ đóng stdin. Chỉ đọc, không đổi âm lượng hay thiết bị nào.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

[StructLayout(LayoutKind.Sequential, Pack = 1)]
struct WaveFormat { public ushort Tag, Channels; public uint Rate, BytesPerSec; public ushort Align, Bits, Extra; }

[StructLayout(LayoutKind.Sequential)]
struct LoopbackParams { public int ActivationType; public uint ProcessId; public int Mode; }

[StructLayout(LayoutKind.Explicit, Size = 24)]
struct BlobVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public int Size; [FieldOffset(16)] public IntPtr Data; }

[ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAgileObject { }

[ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateOperation {
    [PreserveSig] int GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object unknown);
}

[ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateHandler { [PreserveSig] int ActivateCompleted(IActivateOperation operation); }

[ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient {
    [PreserveSig] int Initialize(int shareMode, uint flags, long duration, long period, ref WaveFormat format, IntPtr session);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint frames);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long normal, out long minimum);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}

[ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong position, out ulong time);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class DeviceEnumerator { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDeviceEnumerator { [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IDeviceCollection devices); }

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDeviceCollection {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDevice {
    [PreserveSig] int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessionManager {
    [PreserveSig] int GetAudioSessionControl(IntPtr session, int flags, out IntPtr control);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr session, int flags, out IntPtr volume);
    [PreserveSig] int GetSessionEnumerator(out ISessionEnumerator sessions);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
}

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessionControl {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
    [PreserveSig] int GetIconPath(out IntPtr path);
    [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
    [PreserveSig] int GetGroupingParam(out Guid group);
    [PreserveSig] int SetGroupingParam(IntPtr group, IntPtr context);
    [PreserveSig] int RegisterNotification(IntPtr events);
    [PreserveSig] int UnregisterNotification(IntPtr events);
    [PreserveSig] int GetSessionIdentifier(out IntPtr id);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
    [PreserveSig] int GetProcessId(out uint processId);
}

[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMeter { [PreserveSig] int GetPeakValue(out float peak); }

class ActivateHandler : IActivateHandler, IAgileObject {
    public readonly ManualResetEvent Done = new ManualResetEvent(false);
    public int Result = -1;
    public object Client;
    public int ActivateCompleted(IActivateOperation operation) {
        int hr = operation.GetActivateResult(out Result, out Client);
        if (hr < 0) Result = hr;
        Done.Set();
        return 0;
    }
}

class Proc { public uint Id, Parent; public string Exe; }

static class Processes {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public uint Size, Usage, Id; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Exe;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint id);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder path, ref uint size);

    public static Dictionary<uint, Proc> Snapshot() {
        var all = new Dictionary<uint, Proc>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return all;
        var entry = new Entry(); entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
        for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry))
            all[entry.Id] = new Proc { Id = entry.Id, Parent = entry.Parent, Exe = entry.Exe };
        CloseHandle(snapshot);
        return all;
    }

    static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

    /// Tiến trình gốc: Chrome có hàng chục tiến trình con, nghe gốc là nghe đủ cả cây.
    public static List<uint> Roots(string exe) {
        var all = Snapshot(); Proc parent;
        return all.Values.Where(p => Same(p.Exe, exe) && !(all.TryGetValue(p.Parent, out parent) && Same(parent.Exe, exe)))
            .Select(p => p.Id).ToList();
    }

    /// Teams và vài app khác phát tiếng qua WebView2, nên tính cho chương trình đứng trên nó.
    public static Proc AppOf(Dictionary<uint, Proc> all, uint id) {
        Proc p;
        if (!all.TryGetValue(id, out p)) return null;
        Proc up;
        for (int i = 0; i < 8 && Same(p.Exe, "msedgewebview2.exe") && all.TryGetValue(p.Parent, out up); i++) p = up;
        return p;
    }

    public static string NameOf(Proc p) {
        try {
            IntPtr handle = OpenProcess(0x1000, false, p.Id);
            var path = new StringBuilder(1024); uint size = 1024;
            bool ok = QueryFullProcessImageNameW(handle, 0, path, ref size);
            CloseHandle(handle);
            string name = ok ? FileVersionInfo.GetVersionInfo(path.ToString()).FileDescription : null;
            if (!string.IsNullOrWhiteSpace(name)) return name.Trim();
        } catch { }
        return Path.GetFileNameWithoutExtension(p.Exe);
    }
}

class Capture {
    [DllImport("mmdevapi.dll", CharSet = CharSet.Unicode)]
    static extern int ActivateAudioInterfaceAsync(string path, ref Guid id, ref BlobVariant parameters, IActivateHandler handler, out IActivateOperation operation);

    const int SampleRate = 16000; // đúng tần số máy dịch cần, Windows tự hạ và lọc
    const int FramesPerPacket = 320; // 20 ms, phải khớp FRAME_SAMPLES trong appAudio.ts
    public readonly uint ProcessId;
    readonly ushort source;
    readonly Action<ushort, short[], int> write;
    volatile bool stopped;
    public volatile bool Failed;

    public Capture(uint processId, ushort source, Action<ushort, short[], int> write) {
        ProcessId = processId; this.source = source; this.write = write;
        new Thread(Run) { IsBackground = true, Priority = ThreadPriority.AboveNormal }.Start();
    }
    public void Stop() { stopped = true; }

    static void Check(int hr, string step) { if (hr < 0) throw new Exception(step + " 0x" + hr.ToString("X8")); }

    void Run() {
        try { Listen(); }
        catch (Exception e) { Failed = true; Console.Error.WriteLine("error " + ProcessId + " " + e.Message); }
    }

    static IAudioClient Activate(uint processId) {
        var parameters = new LoopbackParams { ActivationType = 1, ProcessId = processId, Mode = 0 };
        IntPtr memory = Marshal.AllocHGlobal(Marshal.SizeOf(parameters));
        try {
            Marshal.StructureToPtr(parameters, memory, false);
            var blob = new BlobVariant { Type = 65, Size = Marshal.SizeOf(parameters), Data = memory };
            var id = typeof(IAudioClient).GUID; var handler = new ActivateHandler(); IActivateOperation operation;
            Check(ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref id, ref blob, handler, out operation), "activate");
            if (!handler.Done.WaitOne(5000)) throw new Exception("activate timeout");
            Check(handler.Result, "activate result");
            GC.KeepAlive(operation);
            return (IAudioClient)handler.Client;
        } finally { Marshal.FreeHGlobal(memory); }
    }

    void Listen() {
        IAudioClient client = Activate(ProcessId);
        var format = new WaveFormat { Tag = 1, Channels = 2, Rate = SampleRate, Bits = 16, Align = 4, BytesPerSec = SampleRate * 4 };
        // LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY
        Check(client.Initialize(0, 0x00020000u | 0x00040000u | 0x80000000u | 0x08000000u, 200000, 0, ref format, IntPtr.Zero), "initialize");
        using (var ready = new AutoResetEvent(false)) {
            Check(client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle()), "event");
            var id = typeof(IAudioCaptureClient).GUID; object service;
            Check(client.GetService(ref id, out service), "service");
            var capture = (IAudioCaptureClient)service;
            Check(client.Start(), "start");
            var mono = new short[FramesPerPacket]; int filled = 0; var stereo = new short[0];
            while (!stopped) {
                ready.WaitOne(200);
                uint frames;
                while (!stopped && capture.GetNextPacketSize(out frames) >= 0 && frames > 0) {
                    IntPtr data; uint flags; ulong position, time;
                    if (capture.GetBuffer(out data, out frames, out flags, out position, out time) < 0) break;
                    if (stereo.Length < frames * 2) stereo = new short[frames * 2];
                    bool silent = (flags & 2) != 0;
                    if (!silent) Marshal.Copy(data, stereo, 0, (int)frames * 2);
                    capture.ReleaseBuffer(frames);
                    for (int i = 0; i < frames; i++) {
                        mono[filled++] = silent ? (short)0 : (short)((stereo[i * 2] + stereo[i * 2 + 1]) / 2);
                        if (filled == FramesPerPacket) { write(source, mono, filled); filled = 0; }
                    }
                }
            }
            client.Stop();
        }
    }
}

static class Program {
    // Có mở mà chưa phát tiếng thì vẫn nên có trong danh sách
    static readonly string[] CallApps = { "zoom.exe", "ms-teams.exe", "teams.exe", "chrome.exe", "msedge.exe", "firefox.exe",
        "brave.exe", "browser.exe", "opera.exe", "discord.exe", "skype.exe", "slack.exe", "webex.exe", "telegram.exe", "zalo.exe", "whatsapp.exe" };

    [MTAThread]
    static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "list") return List();
            if (args.Length == 1 && args[0] == "meter") return Meter();
            if (args.Length == 2 && args[0] == "listen") return Listen(args[1]);
        } catch (Exception e) { Console.Error.WriteLine("error 0 " + e.Message); return 1; }
        return 2;
    }

    static string Json(string s) {
        var b = new StringBuilder("\"");
        foreach (char c in s) b.Append(c == '"' || c == '\\' || c < 32 || c > 126 ? "\\u" + ((int)c).ToString("x4") : c.ToString());
        return b.Append('"').ToString();
    }

    static int List() {
        var all = Processes.Snapshot(); var micUsers = MicUsers(all);
        Console.Out.Write("[" + string.Join(",", Choices(all).Select(p => Row(p, micUsers.ContainsKey(p.Exe)))) + "]");
        return 0;
    }

    static int Meter() {
        ExitWithParent();
        while (true) {
            var peaks = new Dictionary<uint, float>();
            for (int i = 0; i < 3; i++) { // lấy đỉnh của ba lần đo để không trượt vào quãng nghỉ giữa hai từ
                foreach (var peak in Peaks()) { float old; peaks.TryGetValue(peak.Key, out old); peaks[peak.Key] = Math.Max(old, peak.Value); }
                Thread.Sleep(100);
            }
            var all = Processes.Snapshot(); var micUsers = MicUsers(all); var levels = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            foreach (var peak in peaks) {
                Proc p = Processes.AppOf(all, peak.Key); float old;
                if (p == null) continue;
                levels.TryGetValue(p.Exe, out old); levels[p.Exe] = Math.Max(old, peak.Value);
            }
            var rows = Choices(all).Select(p => {
                float level; levels.TryGetValue(p.Exe, out level);
                return Row(p, micUsers.ContainsKey(p.Exe), level);
            });
            Console.Out.WriteLine("[" + string.Join(",", rows) + "]"); Console.Out.Flush();
        }
    }

    /// Các chương trình có thể chọn để nghe, không tính chính Mark 5.
    static List<Proc> Choices(Dictionary<uint, Proc> all) {
        var found = new Dictionary<string, Proc>(StringComparer.OrdinalIgnoreCase);
        var own = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Proc up; uint next = (uint)Process.GetCurrentProcess().Id;
        for (int i = 0; i < 2 && all.TryGetValue(next, out up); i++) { own.Add(up.Exe); next = up.Parent; }

        foreach (uint id in SessionProcesses(0, false)) {
            Proc p = Processes.AppOf(all, id);
            if (p != null && p.Id > 4 && !found.ContainsKey(p.Exe)) found[p.Exe] = p;
        }
        foreach (Proc p in all.Values)
            if (CallApps.Contains(p.Exe.ToLowerInvariant()) && !found.ContainsKey(p.Exe)) found[p.Exe] = p;

        return found.Values.Where(p => !own.Contains(p.Exe)).ToList();
    }

    static readonly Dictionary<string, string> names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    static string Row(Proc p, bool usesMic, float? level = null) {
        string name;
        if (!names.TryGetValue(p.Exe, out name)) names[p.Exe] = name = Processes.NameOf(p);
        return "{\"exe\":" + Json(p.Exe.ToLowerInvariant()) + ",\"name\":" + Json(name) + ",\"usesMic\":" + (usesMic ? "true" : "false")
            + (level == null ? "" : ",\"level\":" + level.Value.ToString("0.0000", CultureInfo.InvariantCulture)) + "}";
    }

    /// Chương trình đang mở mic, kể cả mic ảo: dấu hiệu rõ nhất là cuộc gọi đang ở đó.
    static SortedDictionary<string, Proc> MicUsers(Dictionary<uint, Proc> all) {
        var users = new SortedDictionary<string, Proc>(StringComparer.OrdinalIgnoreCase);
        foreach (uint id in SessionProcesses(1, true)) {
            Proc p = Processes.AppOf(all, id);
            if (p != null && p.Id > 4) users[p.Exe] = p;
        }
        return users;
    }

    static List<uint> SessionProcesses(int flow, bool activeOnly) {
        var ids = new List<uint>();
        EachSession(flow, (pid, control) => {
            int state;
            if (!activeOnly || (control.GetState(out state) >= 0 && state == 1)) ids.Add(pid);
        });
        return ids;
    }

    static Dictionary<uint, float> Peaks() {
        var peaks = new Dictionary<uint, float>();
        EachSession(0, (pid, control) => {
            var meter = control as IMeter; float peak, old;
            if (meter == null || meter.GetPeakValue(out peak) < 0) return;
            peaks.TryGetValue(pid, out old); peaks[pid] = Math.Max(old, peak);
        });
        return peaks;
    }

    /// flow: 0 là loa, 1 là mic.
    static void EachSession(int flow, Action<uint, ISessionControl> visit) {
        IDeviceCollection devices; int count;
        if (((IDeviceEnumerator)(object)new DeviceEnumerator()).EnumAudioEndpoints(flow, 1, out devices) < 0) return;
        devices.GetCount(out count);
        for (int i = 0; i < count; i++) {
            IDevice device; object manager; ISessionEnumerator sessions; int total;
            var id = typeof(ISessionManager).GUID;
            if (devices.Item(i, out device) < 0 || device.Activate(ref id, 23, IntPtr.Zero, out manager) < 0) continue;
            if (((ISessionManager)manager).GetSessionEnumerator(out sessions) < 0 || sessions.GetCount(out total) < 0) continue;
            for (int k = 0; k < total; k++) {
                object session; uint pid;
                if (sessions.GetSession(k, out session) < 0) continue;
                var control = session as ISessionControl;
                if (control != null && control.GetProcessId(out pid) >= 0 && pid != 0) visit(pid, control);
                Marshal.ReleaseComObject(session);
            }
            Marshal.ReleaseComObject(sessions); Marshal.ReleaseComObject(manager); Marshal.ReleaseComObject(device);
        }
    }

    static string MicLine() {
        try { return "mic [" + string.Join(",", MicUsers(Processes.Snapshot()).Values.Select(p => Row(p, true))) + "]"; }
        catch { return null; } // thiết bị vừa bị rút giữa lúc đọc: lần sau đọc lại
    }

    static void ExitWithParent() {
        var input = Console.OpenStandardInput();
        new Thread(() => {
            var b = new byte[64];
            try { while (input.Read(b, 0, b.Length) > 0) { } } catch { }
            Environment.Exit(0);
        }) { IsBackground = true }.Start();
    }

    static int Listen(string exe) {
        ExitWithParent();
        var output = Console.OpenStandardOutput(); var gate = new object();
        Action<ushort, short[], int> write = (source, samples, count) => {
            var packet = new byte[4 + count * 2];
            packet[0] = (byte)source; packet[1] = (byte)(source >> 8); packet[2] = (byte)count; packet[3] = (byte)(count >> 8);
            Buffer.BlockCopy(samples, 0, packet, 4, count * 2);
            try { lock (gate) { output.Write(packet, 0, packet.Length); output.Flush(); } } catch { Environment.Exit(0); }
        };

        var open = new List<Capture>(); ushort nextSource = 0; int reported = -1;
        string mic = null, micReported = null;
        while (true) { // chương trình họp có thể mở sau, hoặc khởi động lại giữa cuộc gọi
            var roots = Processes.Roots(exe);
            foreach (var c in open.Where(c => c.Failed || !roots.Contains(c.ProcessId)).ToList()) { c.Stop(); open.Remove(c); }
            foreach (uint id in roots.Where(id => open.All(c => c.ProcessId != id))) open.Add(new Capture(id, nextSource++, write));
            if (open.Count != reported) { reported = open.Count; Console.Error.WriteLine("open " + reported); }
            string before = mic; mic = MicLine();
            if (mic != null && mic == before && mic != micReported) Console.Error.WriteLine(micReported = mic); // bỏ qua lần mở mic thoáng qua
            Thread.Sleep(1000);
        }
    }
}
