using System.IO.Compression;
using System.Text.Json;

namespace DshMovie.Desktop;

internal sealed class ComponentStore(string installRoot, string profileRoot)
{
    internal const string Core = "core";
    internal const string Rife = "rife";
    private const long ExpandedLimit = 2L * 1024 * 1024 * 1024;
    private const string RifeArchive = "DSH-Movie-RIFE-win-x64.zip";
    private readonly SemaphoreSlim gate = new(1, 1);
    private Dictionary<string, Component>? catalog;

    internal string? FindInstalled(string id)
    {
        if (!ReadCatalog().TryGetValue(id, out Component? component)) return null;
        string destination = Destination(id, component.Digest);
        if (!Directory.Exists(destination)) return null;
        RequireUnlinked(Path.GetDirectoryName(destination)!);
        RequireUnlinked(destination);
        return File.Exists(Path.Combine(destination, ".verified")) && HasRequiredFiles(id, destination) ? destination : null;
    }

    internal async Task<string> EnsureAsync(string id, IProgress<int>? progress, CancellationToken token)
    {
        await gate.WaitAsync(token);
        try
        {
            string? installed = FindInstalled(id);
            if (installed is not null) return installed;
            if (!ReadCatalog().TryGetValue(id, out Component? component))
                throw new InvalidDataException("安装包缺少所需组件的签名清单。");
            Uri source = FindSource(component);
            string destination = Destination(id, component.Digest);
            string cache = Path.GetDirectoryName(destination)!;
            Directory.CreateDirectory(cache);
            RequireUnlinked(cache);
            if (Directory.Exists(destination)) RequireUnlinked(destination);
            string staging = Path.Combine(cache, ".prepare-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(staging);
            string archive = Path.Combine(staging, "component.zip");
            string payload = Path.Combine(staging, "content");
            try
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
                deadline.CancelAfter(TimeSpan.FromMinutes(30));
                await DownloadComponentAsync(source, archive, component, progress, deadline.Token);
                await Task.Run(() => Extract(id, archive, payload), deadline.Token);
                deadline.Token.ThrowIfCancellationRequested();
                if (Directory.Exists(destination)) Directory.Move(destination, Path.Combine(staging, "previous"));
                Directory.Move(payload, destination);
                return destination;
            }
            finally
            {
                try { Directory.Delete(staging, recursive: true); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
        finally { gate.Release(); }
    }

    private static async Task DownloadComponentAsync(Uri source, string archive, Component component, IProgress<int>? progress, CancellationToken token)
    {
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                await UpdateClient.CopyVerifiedAsync(source, archive, component.Size, component.Digest, token, progress);
                return;
            }
            catch (Exception error) when (UpdateClient.IsHttps(source) && (error is HttpRequestException or HttpIOException))
            {
                if (attempt >= 2) throw new IOException("运行组件下载失败。请检查网络后重试，或使用标准安装包。", error);
                File.Delete(archive);
                progress?.Report(0);
                await Task.Delay(TimeSpan.FromSeconds(attempt + 1), token);
            }
        }
    }

    private Dictionary<string, Component> ReadCatalog()
    {
        if (catalog is not null) return catalog;
        string file = Path.Combine(installRoot, "components.json");
        if (!File.Exists(file)) return catalog = [];
        if (new FileInfo(file).Length > 64 * 1024) throw new InvalidDataException("组件清单过大。");
        using var signed = UpdateClient.ReadSignedDocument(File.ReadAllBytes(file), Path.Combine(installRoot, "updates-public.pem"));
        JsonElement root = signed.RootElement;
        UpdateClient.RequireX64(root);
        if (root.GetProperty("schema").GetInt32() != 1) throw new InvalidDataException("不支持这个组件清单版本。");
        Uri? remote = null;
        if (root.TryGetProperty("baseUrl", out JsonElement url) && url.GetString() is { Length: > 0 } remoteText)
        {
            if (!Uri.TryCreate(remoteText, UriKind.Absolute, out remote) || !UpdateClient.IsHttps(remote) ||
                remote.Query.Length != 0 || remote.Fragment.Length != 0 || !remote.AbsolutePath.EndsWith('/'))
                throw new InvalidDataException("组件下载地址需要使用 HTTPS 目录地址。");
        }
        var result = new Dictionary<string, Component>(StringComparer.Ordinal);
        foreach (JsonProperty entry in root.GetProperty("components").EnumerateObject())
        {
            string name = entry.Name switch
            {
                Rife => RifeArchive,
                _ => throw new InvalidDataException("组件清单包含未知组件。"),
            };
            result.Add(entry.Name, new(name, UpdateClient.ReadSize(entry.Value), UpdateClient.ReadDigest(entry.Value), remote));
        }
        return catalog = result;
    }

    private Uri FindSource(Component component)
    {
        string location = Path.Combine(installRoot, "component-source.txt");
        string? folder = File.Exists(location) && new FileInfo(location).Length < 8192 ? File.ReadAllText(location).Trim() : null;
        if (folder is not null && Path.IsPathFullyQualified(folder) && TryLocal(Path.Combine(folder, component.Archive)) is Uri local)
            return local;
        if (component.Remote is Uri remote) return new Uri(remote, component.Archive);

        Uri? feed = UpdateClient.ReadConfiguredUpdateSource(Path.Combine(profileRoot, "update-source.json"));
        if (feed is not null)
        {
            if (UpdateClient.IsHttps(feed)) return new Uri(feed, component.Archive);
            string? sibling = Path.GetDirectoryName(feed.LocalPath);
            if (sibling is not null && TryLocal(Path.Combine(sibling, component.Archive)) is Uri alongside)
                return alongside;
        }
        throw new FileNotFoundException($"找不到运行组件 {component.Archive}。请将组件与安装程序放在同一目录后再运行安装程序，或使用已配置下载地址的发行包。");
    }

    private static Uri? TryLocal(string path)
    {
        var uri = new Uri(Path.GetFullPath(path));
        if (!UpdateClient.IsLocalFile(uri) || !File.Exists(uri.LocalPath)) return null;
        RequireUnlinked(uri.LocalPath);
        return uri;
    }

    private string Destination(string id, byte[] digest) => Path.Combine(profileRoot, "components", $"{id}-{Convert.ToHexString(digest)}");

    private static void Extract(string id, string archive, string payload)
    {
        using ZipArchive zip = ZipFile.OpenRead(archive);
        if (zip.Entries.Count > 20_000 || zip.Entries.Sum(entry => entry.Length) > ExpandedLimit)
            throw new InvalidDataException("组件解压后的大小超出限制。");
        Directory.CreateDirectory(payload);
        zip.ExtractToDirectory(payload);
        if (!HasRequiredFiles(id, payload)) throw new InvalidDataException("组件包缺少运行文件。");
        File.WriteAllText(Path.Combine(payload, ".verified"), "verified\n");
    }

    internal static bool HasRequiredFiles(string id, string folder)
    {
        string[] files = id switch
        {
            Core => ["node/node.exe", "mpv/mpv.exe", "openlist/openlist.exe", "ffmpeg/ffprobe.exe", "ffmpeg/ffmpeg.exe"],
            Rife => ["python312/python312.dll", "python312/Lib/site-packages/vapoursynth/vsscript.dll",
                "python312/Lib/site-packages/vapoursynth/plugins/vsort/DirectML.dll",
                "python312/Lib/site-packages/vapoursynth/plugins/models/rife/rife_v4.6.onnx"],
            _ => [],
        };
        return files.Length > 0 && files.All(file => File.Exists(Path.Combine(folder, file)));
    }

    private static void RequireUnlinked(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("组件路径不能指向文件系统链接。");
    }

    private sealed record Component(string Archive, long Size, byte[] Digest, Uri? Remote);
}
