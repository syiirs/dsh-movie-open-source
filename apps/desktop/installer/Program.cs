using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

internal static class Program
{
    private const string AppName = "DSH 影视";
    private const uint ErrorMessageBox = 0x10;
    private static readonly byte[] Marker = Encoding.ASCII.GetBytes("DSHAPP01");

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int MessageBoxW(IntPtr window, string message, string title, uint style);

    [STAThread]
    private static int Main(string[] args)
    {
        bool silent = args.Contains("--silent");
        bool noLaunch = args.Contains("--no-launch");
        string defaultHome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DSH Movie");
        string? homeOverride = Environment.GetEnvironmentVariable("DSH_DESKTOP_HOME");
        string home = Path.TrimEndingDirectorySeparator(Path.GetFullPath(string.IsNullOrWhiteSpace(homeOverride)
            ? defaultHome : homeOverride));
        bool writeShortcut = string.Equals(home, defaultHome, StringComparison.OrdinalIgnoreCase);
        try
        {
            WaitForClient(args, home);
            Directory.CreateDirectory(home);
            RejectDirectoryLink(home);
            // Only one installer may switch the active version at a time.
            string app;
            using (FileStream gate = new(Path.Combine(home, "install.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
                app = Install(home, writeShortcut);
            if (!noLaunch)
                Process.Start(new ProcessStartInfo(app) { WorkingDirectory = Path.GetDirectoryName(app)!, UseShellExecute = true });
            return 0;
        }
        catch (Exception ex)
        {
            try
            {
                Directory.CreateDirectory(home);
                RejectDirectoryLink(home);
                File.WriteAllText(Path.Combine(home, "install-error.log"), ex.Message);
            }
            catch (Exception) { /* The installation directory might be unavailable. */ }
            if (!silent) _ = MessageBoxW(IntPtr.Zero, ex.Message, $"{AppName}安装未完成", ErrorMessageBox);
            return 1;
        }
    }

    private static void WaitForClient(string[] args, string home)
    {
        int wait = Array.IndexOf(args, "--wait-pid");
        if (wait < 0) return;
        if (wait + 1 >= args.Length || !int.TryParse(args[wait + 1], out int pid) || pid <= 0)
            throw new InvalidOperationException("安装器收到了无效的客户端进程编号。");
        Process process;
        try { process = Process.GetProcessById(pid); }
        catch (ArgumentException) { return; }
        using (process)
        {
            if (process.HasExited) return;
            string? image = process.MainModule?.FileName;
            string versions = Path.Combine(home, "versions") + Path.DirectorySeparatorChar;
            if (image is null || !image.StartsWith(versions, StringComparison.OrdinalIgnoreCase) ||
                !Path.GetFileName(image).Equals("DshMovie.exe", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("请退出当前影视客户端后重试升级。");
            if (!process.WaitForExit(45_000))
                throw new TimeoutException("旧版客户端尚未退出，请关闭后重新执行安装包。");
        }
    }

    private static string Install(string home, bool writeShortcut)
    {
        using var bundle = new FileStream(Environment.ProcessPath!, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (bundle.Length < 16) throw new InvalidDataException("安装包缺少应用数据。");
        Span<byte> footer = stackalloc byte[16];
        bundle.Seek(-footer.Length, SeekOrigin.End);
        bundle.ReadExactly(footer);
        long size = BinaryPrimitives.ReadInt64LittleEndian(footer[8..]);
        if (!footer[..8].SequenceEqual(Marker) || size <= 0 || size >= bundle.Length - footer.Length)
            throw new InvalidDataException("安装包不完整，请重新获取完整文件。");

        using var slice = new PayloadStream(bundle, bundle.Length - footer.Length - size, size);
        using var zip = new ZipArchive(slice, ZipArchiveMode.Read);
        var metadata = zip.GetEntry("version.txt");
        if (metadata is null || metadata.Length > 100) throw new InvalidDataException("安装包缺少应用版本。");
        string revision;
        using (var reader = new StreamReader(metadata.Open())) revision = reader.ReadToEnd().Trim();
        if (!Version.TryParse(revision, out var requested) || requested.ToString(3) != revision)
            throw new InvalidDataException("安装包的版本号无效。");
        const string bundledNode = "runtime/node/node.exe";
        if (zip.GetEntry(bundledNode) is null) throw new InvalidDataException("安装包缺少核心运行组件。");

        string current = Path.Combine(home, "current-version.txt");
        if (File.Exists(current) && Version.TryParse(File.ReadAllText(current).Trim(), out var installed) && requested < installed)
            throw new InvalidOperationException("已安装较新版本。请使用同版本或更新的安装包。");

        string versions = Path.Combine(home, "versions");
        Directory.CreateDirectory(versions);
        RejectDirectoryLink(versions);
        string destination = Path.Combine(versions, revision);
        if (Directory.Exists(destination))
        {
            RejectDirectoryLink(destination);
            if (!File.Exists(Path.Combine(destination, bundledNode)))
                ExtractVersion(zip, versions, destination, replace: true);
        }
        else ExtractVersion(zip, versions, destination);

        string app = RequireApp(destination);
        if (writeShortcut) InstallShortcut(app, destination);
        string temp = current + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(temp, revision + Environment.NewLine);
        File.Move(temp, current, overwrite: true);
        ConfigureSources(home, destination);
        return app;
    }

    private static void ConfigureSources(string home, string destination)
    {
        string installerDirectory = Path.GetDirectoryName(Environment.ProcessPath!)!;
        if (File.Exists(Path.Combine(installerDirectory, "DSH-Movie-RIFE-win-x64.zip")))
            File.WriteAllText(Path.Combine(destination, "component-source.txt"), installerDirectory);

        string config = Path.Combine(home, "update-source.json");
        if (File.Exists(config))
        {
            try
            {
                using JsonDocument existing = JsonDocument.Parse(File.ReadAllBytes(config));
                if (existing.RootElement.ValueKind == JsonValueKind.Object &&
                    existing.RootElement.TryGetProperty("manifest", out JsonElement value) && value.ValueKind == JsonValueKind.String &&
                    Uri.TryCreate(value.GetString(), UriKind.Absolute, out Uri? address) && address.Scheme == Uri.UriSchemeHttps)
                    return;
            }
            catch (JsonException) { /* A valid bundled or adjacent feed may repair the local configuration. */ }
        }
        string packagedUrl = Path.Combine(destination, "update-url.txt");
        string manifest = File.Exists(packagedUrl) ? File.ReadAllText(packagedUrl).Trim() : Path.Combine(installerDirectory, "updates.json");
        if (!File.Exists(packagedUrl) && !File.Exists(manifest)) return;
        File.WriteAllText(config, JsonSerializer.Serialize(new { manifest }));
    }

    private static void ExtractVersion(ZipArchive zip, string versions, string destination, bool replace = false)
    {
        string staging = Path.Combine(versions, ".install-" + Guid.NewGuid().ToString("N"));
        string stage = Path.Combine(staging, "next");
        string previous = Path.Combine(staging, "previous");
        Directory.CreateDirectory(stage);
        bool preservePrevious = false;
        try
        {
            zip.ExtractToDirectory(stage);
            RequireApp(stage);
            if (replace) Directory.Move(destination, previous);
            try { Directory.Move(stage, destination); }
            catch
            {
                if (replace)
                {
                    preservePrevious = true;
                    Directory.Move(previous, destination);
                    preservePrevious = false;
                }
                throw;
            }
        }
        finally
        {
            if (!preservePrevious && Directory.Exists(staging) && string.Equals(Path.GetDirectoryName(staging), versions, StringComparison.OrdinalIgnoreCase))
                Directory.Delete(staging, recursive: true);
        }
    }

    private static string RequireApp(string directory)
    {
        string app = Path.Combine(directory, "DshMovie.exe");
        if (!File.Exists(app) || (File.GetAttributes(app) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("安装目录缺少影视客户端程序。");
        return app;
    }

    private static void RejectDirectoryLink(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidOperationException("安装目录不能指向文件系统链接。");
    }

    private static void InstallShortcut(string executable, string workingDirectory)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell")!;
        dynamic shell = Activator.CreateInstance(shellType)!;
        dynamic shortcut = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), $"{AppName}.lnk"));
        try
        {
            shortcut.TargetPath = executable;
            shortcut.WorkingDirectory = workingDirectory;
            shortcut.Description = "打开 DSH 影视客户端";
            shortcut.Save();
        }
        finally
        {
            _ = Marshal.FinalReleaseComObject(shortcut);
            _ = Marshal.FinalReleaseComObject(shell);
        }
    }

    // ZipArchive offsets are relative to the embedded ZIP, not the outer EXE.
    private sealed class PayloadStream(FileStream source, long start, long size) : Stream
    {
        private long position;
        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => false;
        public override long Length => size;
        public override long Position { get => position; set => Seek(value, SeekOrigin.Begin); }
        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
        public override int Read(Span<byte> buffer)
        {
            source.Position = start + position;
            int read = source.Read(buffer[..(int)Math.Min(size - position, buffer.Length)]);
            position += read;
            return read;
        }
        public override long Seek(long offset, SeekOrigin origin)
        {
            long next = origin switch
            {
                SeekOrigin.Begin => offset,
                SeekOrigin.Current => checked(position + offset),
                SeekOrigin.End => checked(size + offset),
                _ => throw new ArgumentOutOfRangeException(nameof(origin)),
            };
            if (next < 0 || next > size) throw new IOException("安装包索引指向无效位置。");
            return position = next;
        }
        public override void Flush() { }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
