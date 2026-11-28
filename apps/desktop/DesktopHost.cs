using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace DshMovie.Desktop;

internal sealed class DesktopHost(string installRoot, string home) : IDisposable
{
    private static readonly JsonSerializerOptions JsonFormat = new() { WriteIndented = true };
    private readonly HttpClient health = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
    {
        Timeout = TimeSpan.FromSeconds(2),
    };
    private Process? siteProcess;
    private Process? listProcess;
    private readonly ComponentStore components = new(installRoot, home);
    private string? rifeDirectory;
    private int sitePort;

    internal string Home { get; } = home;
    private string Runtime => Path.Combine(installRoot, "runtime");
    private string Site => Path.Combine(installRoot, "site");
    private string Data => Path.Combine(Home, "data");
    private string Logs => Path.Combine(Home, "logs");
    private string ListHome => Path.Combine(Home, "openlist");
    private string ListData => Path.Combine(ListHome, "data");
    private string MpvConfig => Path.Combine(Home, "mpv", "portable_config");
    private string SkillHome => Path.Combine(Home, "local-config");
    private string Temp => Path.Combine(Home, "temp");
    private string NodeExe => Path.Combine(Runtime, "node", "node.exe");
    private string MpvExe => Path.Combine(Runtime, "mpv", "mpv.exe");
    private string Settings => Path.Combine(Data, "settings.json");
    private string ManagedListMarker => Path.Combine(Home, "managed-openlist-url");
    internal Uri SiteUri => new($"http://127.0.0.1:{sitePort}/");
    internal bool RifeReady => rifeDirectory is not null;

    internal static string ProfilePath()
    {
        string? path = Environment.GetEnvironmentVariable("DSH_DESKTOP_HOME");
        return Path.GetFullPath(string.IsNullOrWhiteSpace(path)
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DSH Movie")
            : path);
    }

    internal async Task StartAsync(CancellationToken cancellationToken)
    {
        foreach (string dir in new[] { Data, Logs, ListData, MpvConfig, SkillHome, Temp })
            Directory.CreateDirectory(dir);
        if (!ComponentStore.HasRequiredFiles(ComponentStore.Core, Runtime))
            throw new InvalidDataException("安装目录缺少核心运行组件。请重新运行标准安装包。");
        rifeDirectory = ComponentStore.HasRequiredFiles(ComponentStore.Rife, Runtime)
            ? Runtime : components.FindInstalled(ComponentStore.Rife);
        RequireFile(Path.Combine(Site, "apps", "web", "dist", "index.html"));

        // Package defaults fill only missing paths. Existing player settings survive app updates.
        CopyMissing(Path.Combine(Runtime, "mpv", "portable_config"), MpvConfig);
        CopyMissing(Path.Combine(installRoot, "seed"), Data);
        string index = Path.Combine(Data, "index.json");
        if (!File.Exists(index))
            File.WriteAllText(index, "[]");

        JsonObject settings = ReadObject(Settings);
        JsonObject values = settings["values"] as JsonObject ?? new JsonObject();
        if (values.Parent is null) settings["values"] = values;
        string previousManaged = File.Exists(ManagedListMarker) ? File.ReadAllText(ManagedListMarker).Trim() : "";
        string endpoint = values["openlistUrl"]?.GetValue<string>()?.Trim() ?? "";
        if (endpoint.Length == 0 || string.Equals(endpoint, previousManaged, StringComparison.OrdinalIgnoreCase))
            await StartManagedOpenListAsync(values, cancellationToken);

        sitePort = FreePort();
        values["nodePath"] = NodeExe;
        values["mpvExe"] = MpvExe;
        values["mpvConfigDir"] = MpvConfig;
        values["ffprobePath"] = Path.Combine(Runtime, "ffmpeg", "ffprobe.exe");
        values["serverHost"] = "127.0.0.1";
        values["serverPort"] = sitePort;
        WriteObject(Settings, settings);

        // Existing desktop profiles can contain merged snapshots with no raw scan file.
        var bootstrap = NodeProcess("apps/server/src/db/migrate-cli.ts");
        bootstrap.ArgumentList.Add("--bootstrap-only");
        (int bootstrapCode, _) = await RunAsync(bootstrap, TimeSpan.FromSeconds(90), cancellationToken);
        if (bootstrapCode != 0) throw new InvalidDataException("无法读取本机片库。请检查片库数据后重试。");

        siteProcess = StartLogged(NodeProcess("apps/server/src/index.ts"), "site");
        string database = Path.Combine(Data, "dsh-movie.db");
        await WaitForAsync(siteProcess, new Uri(SiteUri, "api/health"), result =>
            result.TryGetProperty("ok", out JsonElement status) && status.ValueKind == JsonValueKind.True &&
            result.TryGetProperty("db", out JsonElement db) && db.GetString() is string dbPath &&
            string.Equals(Path.GetFullPath(dbPath), database, StringComparison.OrdinalIgnoreCase),
            "影视服务", cancellationToken);
    }

    internal async Task PrepareRifeAsync(IProgress<int> progress, CancellationToken cancellationToken)
    {
        rifeDirectory ??= await components.EnsureAsync(ComponentStore.Rife, progress, cancellationToken);
    }

    private async Task StartManagedOpenListAsync(JsonObject values, CancellationToken cancellationToken)
    {
        string exe = Path.Combine(Runtime, "openlist", "openlist.exe");
        RequireFile(exe);
        string configFile = Path.Combine(ListData, "config.json");
        string password = values["openlistPass"]?.GetValue<string>() ?? "";
        if (!File.Exists(configFile) || string.IsNullOrEmpty(password))
        {
            password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
            var init = Child(exe, ListHome, "admin", "set", password, "--data", ListData);
            init.Environment["OPENLIST_ADMIN_PASSWORD"] = password;
            // Initialization writes the password on some versions of OpenList. Discard both streams.
            var created = await RunAsync(init, TimeSpan.FromSeconds(20), cancellationToken);
            if (created.Code != 0 || !File.Exists(configFile))
                throw new InvalidOperationException("无法初始化本机 OpenList。请确认安装包完整且应用资料目录可写。");
        }

        int port = FreePort();
        JsonObject config = ReadObject(configFile);
        JsonObject scheme = config["scheme"] as JsonObject ?? new JsonObject();
        if (scheme.Parent is null) config["scheme"] = scheme;
        scheme["address"] = "127.0.0.1";
        scheme["http_port"] = port;
        scheme["https_port"] = -1;
        WriteObject(configFile, config);

        var origin = new Uri($"http://127.0.0.1:{port}/");
        var start = Child(exe, ListHome, "server", "--data", ListData);
        listProcess = StartLogged(start, "openlist");
        await WaitForAsync(listProcess, new Uri(origin, "api/public/settings"), result =>
            result.TryGetProperty("code", out JsonElement code) && code.TryGetInt32(out int status) && status == 200,
            "OpenList", cancellationToken);

        string url = origin.GetLeftPart(UriPartial.Authority);
        values["openlistUrl"] = url;
        values["openlistPort"] = port;
        values["openlistUser"] = "admin";
        values["openlistPass"] = password;
        File.WriteAllText(ManagedListMarker, url);
    }

    internal Uri OpenListManagementUri()
    {
        string? url = ReadObject(Settings)["values"]?["openlistUrl"]?.GetValue<string>();
        if (!Uri.TryCreate(url?.TrimEnd('/') + "/@manage", UriKind.Absolute, out Uri? uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) || uri.UserInfo.Length != 0)
            throw new InvalidOperationException("请先在片库的参数页填写有效的 OpenList 地址。");
        return uri;
    }

    internal string ManagedListPassword() =>
        ManagedListSettings()["openlistPass"]?.GetValue<string>()
        ?? throw new InvalidOperationException("读取不到本机 OpenList 的管理密码。");

    private JsonObject ManagedListSettings()
    {
        string? marker = File.Exists(ManagedListMarker) ? File.ReadAllText(ManagedListMarker).Trim() : null;
        if (ReadObject(Settings)["values"] is not JsonObject values ||
            string.IsNullOrEmpty(marker) || !string.Equals(values["openlistUrl"]?.GetValue<string>(), marker, StringComparison.Ordinal) ||
            listProcess is null || listProcess.HasExited)
            throw new InvalidOperationException("此操作仅适用于客户端正在运行的本机 OpenList。");
        return values;
    }

    internal async Task<string> ImportCloudProfilesAsync(string profiles, CancellationToken cancellationToken)
    {
        _ = ManagedListSettings();
        RequireFile(Path.Combine(Site, "scripts", "migration", "cloud.mjs"));
        if (new FileInfo(profiles).Length > 1024 * 1024)
            throw new InvalidDataException("网盘配置文件过大。");
        JsonObject source = ReadObject(profiles);
        List<string> outcomes = [];
        foreach (var (provider, label) in new[] { ("baidu", "百度网盘"), ("quark", "夸克网盘") })
        {
            if (source[provider] is not JsonObject) continue;
            var start = NodeProcess("scripts/migration/cloud.mjs", "apply", provider, "current", profiles, Settings);
            try
            {
                (int code, _) = await RunAsync(start, TimeSpan.FromSeconds(45), cancellationToken);
                outcomes.Add(code == 0 ? $"{label}已导入并验证。" : $"{label}导入失败，请在 OpenList 检查授权或挂载。");
            }
            catch (TimeoutException)
            {
                outcomes.Add($"{label}验证超时，请检查网络后重试。");
            }
        }
        if (outcomes.Count == 0)
            throw new InvalidDataException("没有找到百度或夸克的挂载配置。请选择换机包中的 openlist-mounts.json。");
        return string.Join(Environment.NewLine, outcomes);
    }

    internal async Task<(Process Process, string? PipeName)> PlayAsync(
        string link, IntPtr window, CancellationToken cancellationToken)
    {
        var start = NodeProcess("apps/server/src/tools/play-cli.ts", link);
        start.Environment["DSH_MPV_WINDOW_ID"] = window.ToInt64().ToString(CultureInfo.InvariantCulture);
        (int code, string output) = await RunAsync(start, TimeSpan.FromSeconds(60), cancellationToken);
        try
        {
            string lastLine = output.Split('\n', StringSplitOptions.RemoveEmptyEntries)[^1].Trim();
            using JsonDocument doc = JsonDocument.Parse(lastLine);
            JsonElement result = doc.RootElement;
            if (code != 0 || !result.TryGetProperty("ok", out JsonElement ok) || ok.ValueKind != JsonValueKind.True)
            {
                string message = result.TryGetProperty("err", out JsonElement error) && error.ValueKind == JsonValueKind.String
                    ? error.GetString()! : "片库服务未能启动播放器。";
                throw new InvalidOperationException(message);
            }
            int pid = result.GetProperty("pid").GetInt32();
            var player = Process.GetProcessById(pid);
            try
            {
                if (!string.Equals(player.MainModule?.FileName, MpvExe, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("无法确认嵌入播放器的进程。");
                string? pipe = result.TryGetProperty("ipcPipe", out JsonElement endpoint) &&
                    endpoint.ValueKind == JsonValueKind.String ? endpoint.GetString() : null;
                return (player, pipe);
            }
            catch
            {
                player.Dispose();
                throw;
            }
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or IndexOutOfRangeException or ArgumentException)
        {
            throw new InvalidOperationException("播放器没有启动或已经退出。", error);
        }
    }

    private ProcessStartInfo NodeProcess(string script, params string[] args)
    {
        var start = Child(NodeExe, Site, "--disable-warning=ExperimentalWarning", "--experimental-strip-types",
            Path.Combine(Site, script.Replace('/', Path.DirectorySeparatorChar)));
        foreach (string arg in args) start.ArgumentList.Add(arg);
        // Prevent an inherited Windows shell setting from redirecting the standalone profile.
        foreach (string key in new[] { "DSH_AUTH_TOKEN", "DAV_ROOT", "DAV_AUTH", "PLAY_REQ", "MPVVOD_DUMP_ARGS",
                 "NODE_OPTIONS", "NODE_PATH", "BAIDU_COOKIE", "BAIDU_COOKIE_FILE", "DSH_MPV_WINDOW_ID" })
            start.Environment.Remove(key);
        start.Environment["DSH_ROOT"] = Site;
        start.Environment["DSH_DATA_DIR"] = Data;
        start.Environment["DSH_DB"] = Path.Combine(Data, "dsh-movie.db");
        start.Environment["DSH_INDEX"] = Path.Combine(Data, "index.json");
        start.Environment["DSH_LOG_DIR"] = Logs;
        start.Environment["DSH_OPENLIST"] = ListHome;
        start.Environment["DSH_DESKTOP_HOME"] = Home;
        start.Environment["DSH_DESKTOP_OPENLIST_DATA"] = ListData;
        start.Environment["DSH_CATALOG_PUBLIC_KEY"] = Path.Combine(installRoot, "updates-public.pem");
        start.Environment["DSH_NODE"] = NodeExe;
        start.Environment["DSH_IDLE_MINUTES"] = "0";
        start.Environment["DSH_API"] = SiteUri.GetLeftPart(UriPartial.Authority);
        start.Environment["PORT"] = sitePort.ToString(CultureInfo.InvariantCulture);
        start.Environment["HOST"] = "127.0.0.1";
        start.Environment["COVERS_DIR"] = ListHome;
        start.Environment["IMG_CACHE_DIR"] = Path.Combine(ListHome, "covers_all");
        start.Environment["THUMBS_DIR"] = Path.Combine(Data, "thumbs");
        start.Environment["BAIDU_SKILL_DIR"] = SkillHome;
        start.Environment["SKILL_DIR"] = SkillHome;
        start.Environment["BAIDU_WEB_DIR"] = Path.Combine(Home, "posters");
        start.Environment["EGO_TRANSFER_DIR"] = Path.Combine(Temp, "ego");
        start.Environment["TMDB_KEY_FILE"] = Path.Combine(SkillHome, "tmdb_key.txt");
        start.Environment["MPV_CONFIG_DIR"] = MpvConfig;
        start.Environment["MPV_VS_DIR"] = Path.Combine(MpvConfig, "vs");
        string python = Path.Combine(rifeDirectory ?? Runtime, "python312");
        start.Environment["VS_VENV_DIR"] = python;
        start.Environment["DSH_DESKTOP_RIFE_READY"] = RifeReady ? "1" : "0";
        start.Environment["FFPROBE"] = Path.Combine(Runtime, "ffmpeg", "ffprobe.exe");
        start.Environment["FFMPEG_DIR"] = Path.Combine(Runtime, "ffmpeg");
        start.Environment["TEMP"] = Temp;
        start.Environment["TMP"] = Temp;
        if (RifeReady) start.Environment["PATH"] = python + ";" + start.Environment["PATH"];
        return start;
    }

    private static ProcessStartInfo Child(string exe, string workDir, params string[] args)
    {
        var start = new ProcessStartInfo(exe)
        {
            WorkingDirectory = workDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (string arg in args) start.ArgumentList.Add(arg);
        return start;
    }

    private Process StartLogged(ProcessStartInfo start, string name)
    {
        string log = Path.Combine(Logs, name + ".log");
        if (File.Exists(log) && new FileInfo(log).Length > 4 * 1024 * 1024)
            File.Move(log, log + ".old", overwrite: true);
        object logLock = new();
        void WriteLine(object _, DataReceivedEventArgs args)
        {
            if (args.Data is null) return;
            lock (logLock)
            {
                try { File.AppendAllText(log, args.Data + Environment.NewLine); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
        var process = new Process { StartInfo = start };
        process.OutputDataReceived += WriteLine;
        process.ErrorDataReceived += WriteLine;
        try
        {
            if (!process.Start()) throw new InvalidOperationException("无法启动服务。");
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            return process;
        }
        catch
        {
            process.Dispose();
            throw;
        }
    }

    private static async Task<(int Code, string Output)> RunAsync(
        ProcessStartInfo start, TimeSpan timeout, CancellationToken cancellationToken)
    {
        using Process process = Process.Start(start) ?? throw new InvalidOperationException("无法启动程序。");
        var output = process.StandardOutput.ReadToEndAsync();
        var errors = process.StandardError.ReadToEndAsync();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        try
        {
            await process.WaitForExitAsync(deadline.Token);
            await errors;
            return (process.ExitCode, await output);
        }
        catch (OperationCanceledException)
        {
            KillProcess(process);
            if (cancellationToken.IsCancellationRequested) throw;
            throw new TimeoutException("等待本机服务响应超时。");
        }
    }

    private async Task WaitForAsync(Process process, Uri url, Func<JsonElement, bool> check, string label,
        CancellationToken cancellationToken)
    {
        long start = Stopwatch.GetTimestamp();
        while (Stopwatch.GetElapsedTime(start) < TimeSpan.FromSeconds(25))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (process.HasExited) break;
            try
            {
                using HttpResponseMessage response = await health.GetAsync(url, cancellationToken);
                if (response.IsSuccessStatusCode)
                {
                    using JsonDocument body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
                    if (check(body.RootElement) && !process.HasExited) return;
                }
            }
            catch (HttpRequestException) { }
            catch (JsonException) { }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { }
            await Task.Delay(200, cancellationToken);
        }
        throw new InvalidOperationException($"{label}没有通过启动检查。运行日志位于 {Logs}。");
    }

    private static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    private static void RequireFile(string path)
    {
        if (!File.Exists(path)) throw new FileNotFoundException("安装目录缺少文件：" + path, path);
    }

    private static JsonObject ReadObject(string path) => File.Exists(path)
        ? JsonNode.Parse(File.ReadAllText(path)) as JsonObject
            ?? throw new InvalidDataException("配置文件格式无效：" + Path.GetFileName(path))
        : new JsonObject();

    private static void WriteObject(string path, JsonObject data)
    {
        string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, data.ToJsonString(JsonFormat));
            File.Move(temporary, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    private static void CopyMissing(string source, string destination)
    {
        if (!Directory.Exists(source)) return;
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.EnumerateFiles(source))
        {
            string target = Path.Combine(destination, Path.GetFileName(file));
            if (!File.Exists(target)) File.Copy(file, target);
        }
        foreach (string dir in Directory.EnumerateDirectories(source))
            CopyMissing(dir, Path.Combine(destination, Path.GetFileName(dir)));
    }

    private static void KillProcess(Process process)
    {
        try
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            process.WaitForExit(3000);
        }
        catch (InvalidOperationException) { }
    }

    private void StopServices()
    {
        foreach (Process? process in new[] { siteProcess, listProcess })
        {
            if (process is null) continue;
            KillProcess(process);
            process.Dispose();
        }
        siteProcess = null;
        listProcess = null;
    }

    public void Dispose()
    {
        StopServices();
        health.Dispose();
    }
}
