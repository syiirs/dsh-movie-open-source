using System;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace DshMovie.Desktop;

internal enum UpdateStatus
{
    NotConfigured,
    UpToDate,
    ReadyToInstall
}

internal readonly record struct UpdateResult(UpdateStatus Status, Version? Version = null, string? SetupPath = null);

internal static class UpdateClient
{
    private const int ManifestLimit = 64 * 1024;
    private const long PackageLimit = 8L * 1024 * 1024 * 1024;
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false
    })
    {
        Timeout = Timeout.InfiniteTimeSpan
    };

    public static async Task<UpdateResult> CheckAsync(
        string profileRoot, Version installedVersion, CancellationToken cancellationToken = default)
    {
        var source = Path.Combine(profileRoot, "update-source.json");
        var defaultSource = Path.Combine(AppContext.BaseDirectory, "update-url.txt");
        if (!File.Exists(source) && !File.Exists(defaultSource)) return new(UpdateStatus.NotConfigured);

        using var manifestTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        manifestTimeout.CancelAfter(TimeSpan.FromSeconds(20));
        var token = manifestTimeout.Token;
        var manifestUri = ReadConfiguredUpdateSource(source) ?? ParseManifestAddress(File.ReadAllText(defaultSource).Trim());
        var manifestBytes = await ReadSourceAsync(manifestUri, stream => ReadBoundedAsync(stream, token), token, allowHttpsRedirects: true);
        var release = ReadVerifiedRelease(manifestBytes);

        if (Normalize(release.Version) <= Normalize(installedVersion)) return new(UpdateStatus.UpToDate);

        var packageUri = ValidatePackageAddress(manifestUri, release.Url);
        using var packageTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        packageTimeout.CancelAfter(TimeSpan.FromMinutes(30));
        var setup = await DownloadVerifiedAsync(profileRoot, release, packageUri, packageTimeout.Token);
        return new(UpdateStatus.ReadyToInstall, release.Version, setup);
    }

    internal static Uri? ReadConfiguredUpdateSource(string source)
    {
        if (!File.Exists(source)) return null;
        if (new FileInfo(source).Length > ManifestLimit) throw new InvalidDataException("更新配置过大。");
        using var config = JsonDocument.Parse(File.ReadAllBytes(source));
        return ParseManifestAddress(RequiredString(config.RootElement, "manifest"));
    }

    private static Uri ParseManifestAddress(string address)
    {
        if (Uri.TryCreate(address, UriKind.Absolute, out var uri) &&
            (IsHttps(uri) || IsLocalFile(uri)) && uri.Fragment.Length == 0)
        {
            return uri;
        }

        throw new InvalidDataException("更新地址需要使用 HTTPS 或本机文件的完整路径。");
    }

    private static Uri ValidatePackageAddress(Uri manifest, string address)
    {
        if (!Uri.TryCreate(manifest, address, out var package) || package.Fragment.Length != 0 ||
            !package.AbsolutePath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidDataException("更新包地址无效。");
        }

        if (IsHttps(manifest) && IsHttps(package)) return package;

        if (IsLocalFile(manifest) && IsLocalFile(package) &&
            string.Equals(Path.GetDirectoryName(Path.GetFullPath(manifest.LocalPath)),
                Path.GetDirectoryName(Path.GetFullPath(package.LocalPath)), StringComparison.OrdinalIgnoreCase))
        {
            return package;
        }

        throw new InvalidDataException("更新包需要使用 HTTPS 或与清单位于同一本机目录。");
    }

    internal static bool IsHttps(Uri uri) => uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo.Length == 0;

    internal static bool IsLocalFile(Uri uri) => uri.IsFile && !uri.IsUnc && uri.Host.Length == 0 && uri.Query.Length == 0;

    private static async Task<T> ReadSourceAsync<T>(
        Uri uri, Func<Stream, Task<T>> read, CancellationToken token, bool allowHttpsRedirects = false)
    {
        if (IsLocalFile(uri))
        {
            await using var local = new FileStream(uri.LocalPath, FileMode.Open, FileAccess.Read, FileShare.Read,
                64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
            return await read(local);
        }

        for (var redirects = 0; ; redirects++)
        {
            using var response = await Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, token);
            if (response.IsSuccessStatusCode)
            {
                await using var remote = await response.Content.ReadAsStreamAsync(token);
                return await read(remote);
            }

            int status = (int)response.StatusCode;
            if (!allowHttpsRedirects || status is not (301 or 302 or 303 or 307 or 308))
                throw new HttpRequestException($"更新服务器返回了 HTTP {status}。");

            var location = response.Headers.Location;
            if (redirects == 4 || location is null || !Uri.TryCreate(uri, location, out var next) ||
                !IsHttps(next) || next.Fragment.Length != 0)
                throw new InvalidDataException("更新包的重定向无效或次数过多。");

            uri = next;
        }
    }

    private static async Task<byte[]> ReadBoundedAsync(Stream stream, CancellationToken token)
    {
        using var bytes = new MemoryStream();
        var buffer = new byte[4096];
        int count;
        while ((count = await stream.ReadAsync(buffer, token)) != 0)
        {
            if (bytes.Length + count > ManifestLimit) throw new InvalidDataException("更新清单过大。");
            bytes.Write(buffer, 0, count);
        }
        return bytes.ToArray();
    }

    private static Release ReadVerifiedRelease(byte[] manifest)
    {
        using var document = ReadSignedDocument(manifest, Path.Combine(AppContext.BaseDirectory, "updates-public.pem"));
        var data = document.RootElement;
        RequireX64(data);

        var versionText = RequiredString(data, "version");
        if (!Version.TryParse(versionText, out var version) || version.Build < 0 || version.ToString(3) != versionText)
            throw new InvalidDataException("更新清单中的版本无效。");
        return new(version, RequiredString(data, "url"), ReadDigest(data), ReadSize(data));
    }

    internal static JsonDocument ReadSignedDocument(byte[] manifest, string keyFile)
    {
        if (manifest.Length > ManifestLimit) throw new InvalidDataException("签名清单过大。");
        using var envelope = JsonDocument.Parse(manifest);
        var payload = Convert.FromBase64String(RequiredString(envelope.RootElement, "payload"));
        var signature = Convert.FromBase64String(RequiredString(envelope.RootElement, "signature"));

        using var key = RSA.Create();
        if (!File.Exists(keyFile)) throw new InvalidDataException("安装目录缺少更新公钥。");
        key.ImportFromPem(File.ReadAllText(keyFile));
        if (key.KeySize < 2048 || !key.VerifyData(payload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
        {
            throw new InvalidDataException("清单签名无效。");
        }
        return JsonDocument.Parse(payload);
    }

    internal static void RequireX64(JsonElement data)
    {
        if (RequiredString(data, "platform") != "win-x64" || RuntimeInformation.ProcessArchitecture != Architecture.X64)
            throw new InvalidDataException("安装组件不适用于当前 Windows 架构。");
    }

    internal static long ReadSize(JsonElement data)
    {
        if (!data.TryGetProperty("size", out var bytes) || bytes.ValueKind != JsonValueKind.Number ||
            !bytes.TryGetInt64(out var size) || size < 1 || size > PackageLimit)
            throw new InvalidDataException("签名清单中的文件大小无效。");
        return size;
    }

    internal static byte[] ReadDigest(JsonElement data)
    {
        var digest = RequiredString(data, "sha256");
        if (digest.Length != 64) throw new InvalidDataException("清单中的 SHA-256 值无效。");
        return Convert.FromHexString(digest);
    }

    private static string RequiredString(JsonElement document, string key)
    {
        if (document.ValueKind == JsonValueKind.Object && document.TryGetProperty(key, out var value) &&
            value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } text)
        {
            return text;
        }

        throw new InvalidDataException($"更新配置或清单缺少 {key}。");
    }

    private static Version Normalize(Version value) =>
        new(value.Major, value.Minor, Math.Max(0, value.Build), Math.Max(0, value.Revision));

    private static async Task<string> DownloadVerifiedAsync(
        string profileRoot, Release release, Uri uri, CancellationToken token)
    {
        var cache = Path.Combine(profileRoot, "updates-cache");
        if ((Directory.CreateDirectory(cache).Attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("更新缓存目录不能指向文件系统链接。");
        var name = $"DshMovie-Setup-{release.Version}-{Convert.ToHexString(release.Digest)}.exe";
        var finalPath = Path.Combine(cache, name);
        var partialPath = Path.Combine(cache, $"{Guid.NewGuid():N}.download");

        if (File.Exists(finalPath))
        {
            if ((File.GetAttributes(finalPath) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("更新缓存文件不能指向文件系统链接。");

            await using var existing = File.OpenRead(finalPath);
            if (existing.Length == release.Size &&
                CryptographicOperations.FixedTimeEquals(await SHA256.HashDataAsync(existing, token), release.Digest))
            {
                return finalPath;
            }
        }

        try
        {
            await CopyVerifiedAsync(uri, partialPath, release.Size, release.Digest, token);

            token.ThrowIfCancellationRequested();
            File.Move(partialPath, finalPath, overwrite: true);
            return finalPath;
        }
        finally
        {
            try { File.Delete(partialPath); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    internal static Task CopyVerifiedAsync(Uri uri, string targetPath, long size, byte[] digest, CancellationToken token,
        IProgress<int>? progress = null)
    {
        return ReadSourceAsync(uri, async stream =>
        {
            await using var target = new FileStream(targetPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                128 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var buffer = new byte[128 * 1024];
            long length = 0;
            int lastPercent = -1;
            int count;
            while ((count = await stream.ReadAsync(buffer, token)) != 0)
            {
                length += count;
                if (length > size) throw new InvalidDataException("文件大小与签名清单不符。");
                hash.AppendData(buffer, 0, count);
                await target.WriteAsync(buffer.AsMemory(0, count), token);
                int percent = (int)(length * 100 / size);
                if (percent != lastPercent) { progress?.Report(percent); lastPercent = percent; }
            }
            if (length != size || !CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), digest))
                throw new InvalidDataException("下载文件完整性校验失败，请重新下载。");
            return true;
        }, token, allowHttpsRedirects: true);
    }

    private sealed record Release(Version Version, string Url, byte[] Digest, long Size);
}
