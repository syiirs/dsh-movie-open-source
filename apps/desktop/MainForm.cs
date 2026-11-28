using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DshMovie.Desktop;

internal sealed class MainForm : Form
{
    private readonly DesktopHost host;
    private readonly CancellationTokenSource lifetime = new();
    private readonly WebView2 browser = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Panel surface = new() { Dock = DockStyle.Fill, BackColor = Color.Black, Visible = false };
    private readonly TableLayoutPanel layout = new() { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2 };
    private readonly FlowLayoutPanel playbackHeader = new()
    {
        Dock = DockStyle.Fill, WrapContents = false, Padding = new Padding(11, 4, 10, 3),
        Margin = Padding.Empty, BackColor = Color.FromArgb(18, 19, 22), Visible = false,
    };
    private readonly Label status = new()
    {
        Dock = DockStyle.Fill, Text = "正在启动片库…", TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(227, 228, 236), BackColor = Color.FromArgb(18, 19, 22),
        Font = new Font("Microsoft YaHei UI", 11),
    };
    private readonly Button library = new()
    {
        Text = "← 返回片库", AutoSize = true, Height = 30, FlatStyle = FlatStyle.Flat,
        ForeColor = Color.FromArgb(238, 237, 244), BackColor = Color.FromArgb(28, 30, 36),
        Font = new Font("Microsoft YaHei UI", 9), Padding = new Padding(8, 0, 8, 0),
    };
    private static readonly Version InstalledVersion = Assembly.GetExecutingAssembly().GetName().Version ?? new Version(0, 1, 0);
    private Process? mpv;
    private string? mpvPipe;
    private Task? task;
    private Task? rifeTask;
    private int rifePercent;
    private bool ready;
    private bool checkingUpdates;
    private bool closing;
    private bool allowClose;
    private bool darkTheme = true;

    internal MainForm(DesktopHost host)
    {
        this.host = host;
        Text = "DSH 影视";
        AutoScaleMode = AutoScaleMode.Dpi;
        MinimumSize = new Size(600, 390);
        ClientSize = new Size(1280, 760);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(18, 19, 22);
        browser.DefaultBackgroundColor = BackColor;
        library.FlatAppearance.BorderSize = 0;
        library.FlatAppearance.MouseOverBackColor = Color.FromArgb(45, 44, 55);
        playbackHeader.Controls.Add(library);
        var body = new Panel { Dock = DockStyle.Fill, Margin = Padding.Empty };
        body.Controls.AddRange([browser, surface, status]);
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 0));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.Controls.Add(playbackHeader, 0, 0);
        layout.Controls.Add(body, 0, 1);
        Controls.Add(layout);

        Shown += (_, _) => StartTask(StartAsync);
        FormClosing += ClosingAsync;
        library.Click += (_, _) => StartTask(ReturnToLibraryAsync);
        DpiChanged += (_, _) => SetPlaybackHeader(playbackHeader.Visible);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        UpdateCaption();
    }

    private void UpdateCaption()
    {
        bool dark = !SystemInformation.HighContrast && (darkTheme || playbackHeader.Visible);
        int mode = dark ? 1 : 0;
        DwmSetWindowAttribute(Handle, DwmAttribute.ImmersiveDarkMode, ref mode, sizeof(int));
        if (SystemInformation.HighContrast) return;
        int background = ColorTranslator.ToWin32(dark ? Color.FromArgb(25, 26, 30) : Color.FromArgb(238, 238, 243));
        int foreground = ColorTranslator.ToWin32(dark ? Color.FromArgb(239, 240, 244) : Color.FromArgb(33, 33, 41));
        DwmSetWindowAttribute(Handle, DwmAttribute.CaptionColor, ref background, sizeof(int));
        DwmSetWindowAttribute(Handle, DwmAttribute.TextColor, ref foreground, sizeof(int));
    }

    private void SetPlaybackHeader(bool visible)
    {
        playbackHeader.Visible = visible;
        layout.RowStyles[0].Height = visible ? LogicalToDeviceUnits(43) : 0;
        UpdateCaption();
    }

    private enum DwmAttribute { ImmersiveDarkMode = 20, CaptionColor = 35, TextColor = 36 }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, DwmAttribute attribute, ref int value, int size);

    private async void StartTask(Func<Task> action)
    {
        if (closing || task is not null) return;
        try
        {
            task = action();
            await task;
        }
        catch (OperationCanceledException) when (closing) { }
        catch (Exception error)
        {
            if (!closing)
            {
                if (!ready) ShowStatus("片库未能启动。请关闭客户端后重试。");
                MessageBox.Show(this, error.Message, "DSH 影视", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
        finally
        {
            task = null;
        }
    }

    private async Task StartAsync()
    {
        await host.StartAsync(lifetime.Token);
        string profile = Path.Combine(host.Home, "webview");
        CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
        await browser.EnsureCoreWebView2Async(environment);
        if (closing) return;

        CoreWebView2 view = browser.CoreWebView2;
        view.Settings.AreDevToolsEnabled = false;
        view.Settings.AreHostObjectsAllowed = false;
        view.Settings.AreDefaultContextMenusEnabled = false;
        view.Settings.IsWebMessageEnabled = true;
        view.WebMessageReceived += WebCommandReceived;
        view.NavigationStarting += (_, e) =>
        {
            if (SameOrigin(e.Uri)) return;
            e.Cancel = true;
            if (SameOrigin(view.Source)) RequestPlayback(e.Uri);
        };
        view.FrameNavigationStarting += (_, e) => e.Cancel = !SameOrigin(e.Uri);
        view.LaunchingExternalUriScheme += (_, e) =>
        {
            e.Cancel = true;
            if (SameOrigin(e.InitiatingOrigin)) RequestPlayback(e.Uri);
        };
        view.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (SameOrigin(view.Source)) RequestPlayback(e.Uri);
        };
        view.DownloadStarting += (_, e) => e.Cancel = true;
        view.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        view.NavigationCompleted += (_, e) =>
        {
            if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                ShowStatus("片库页面加载失败。请关闭客户端后重试。");
        };
        await view.AddScriptToExecuteOnDocumentCreatedAsync("if (window === window.top) { window.__DSH_DESKTOP__ = true; window.__DSH_DOWNLOAD_RIFE__ = true; }");
        if (closing) return;
        view.Navigate(host.SiteUri.AbsoluteUri);
        ready = true;
        ShowLibrary();
        BeginInvoke((Action)(async () => await CheckForUpdateAsync(manual: false)));
    }

    private bool SameOrigin(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out Uri? uri) &&
        uri.Scheme == Uri.UriSchemeHttp &&
        uri.Host == host.SiteUri.Host &&
        uri.Port == host.SiteUri.Port;

    private void WebCommandReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!ready || closing || !SameOrigin(e.Source) || !SameOrigin(browser.Source?.AbsoluteUri)) return;
        if (e.WebMessageAsJson.Length > 800 * 1024) return;
        string command;
        try { command = e.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        const string saveConfig = "save-config:";
        if (command.StartsWith(saveConfig, StringComparison.Ordinal))
        {
            BeginInvoke((Action)(() => SaveConfig(command[saveConfig.Length..])));
            return;
        }
        if (command.Length > 64) return;
        switch (command)
        {
            case "theme-dark":
            case "theme-light":
                darkTheme = command == "theme-dark";
                UpdateCaption();
                break;
            case "open-cloud": BeginInvoke((Action)(() => StartTask(OpenListManagementAsync))); break;
            case "import-cloud": BeginInvoke((Action)SelectCloudProfiles); break;
            case "copy-cloud-password": BeginInvoke((Action)(() => StartTask(CopyPasswordAsync))); break;
            case "check-updates": BeginInvoke((Action)(async () => await CheckForUpdateAsync(manual: true))); break;
            case "rife-status": SendRifeStatus(); break;
            case "prepare-rife":
                if (rifeTask?.IsCompleted == false || host.RifeReady) SendRifeStatus();
                else rifeTask = PrepareRifeAsync();
                break;
        }
    }

    private void SendRifeStatus(string? error = null, bool downloading = false)
    {
        if (closing || browser.CoreWebView2 is not CoreWebView2 view || !SameOrigin(view.Source)) return;
        string state = host.RifeReady ? "ready" : error is not null ? "failed" :
            downloading || rifeTask?.IsCompleted == false ? "downloading" : "missing";
        view.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "rife-component", state, percent = rifePercent, error }));
    }

    private async Task PrepareRifeAsync()
    {
        rifePercent = 0;
        SendRifeStatus(downloading: true);
        try
        {
            await host.PrepareRifeAsync(new Progress<int>(percent =>
            {
                rifePercent = percent;
                SendRifeStatus(downloading: true);
            }), lifetime.Token);
            SendRifeStatus();
        }
        catch (OperationCanceledException) when (closing) { }
        catch (Exception error) { SendRifeStatus(error.Message); }
    }

    private void RequestPlayback(string input)
    {
        if (!ready || input.Length > 65536 ||
            !Uri.TryCreate(input, UriKind.Absolute, out Uri? uri) || uri.Scheme != "mpvplay" ||
            !uri.Host.Equals("play", StringComparison.OrdinalIgnoreCase) || uri.AbsolutePath != "/" ||
            uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 || uri.Query.Length == 0)
            return;
        BeginInvoke((Action)(() => StartTask(() => PlayAsync(input))));
    }

    private async Task PlayAsync(string link)
    {
        await StopPlayerAsync();
        ShowStatus("正在打开播放器…");
        SetPlaybackHeader(true);
        library.Enabled = false;
        try
        {
            // Make the native parent visible before mpv creates its child window.
            surface.Visible = true;
            surface.BringToFront();
            (Process process, string? pipe) = await host.PlayAsync(link, surface.Handle, lifetime.Token);
            mpv = process;
            mpvPipe = pipe;
            process.EnableRaisingEvents = true;
            process.Exited += (_, _) =>
            {
                if (!closing && !IsDisposed)
                {
                    try { BeginInvoke((Action)(() => PlayerExited(process))); }
                    catch (InvalidOperationException) { }
                }
            };
            if (process.HasExited)
            {
                PlayerExited(process);
                return;
            }
            status.Visible = false;
        }
        catch
        {
            ShowLibrary();
            throw;
        }
        finally
        {
            library.Enabled = true;
        }
    }

    private void PlayerExited(Process process)
    {
        if (!ReferenceEquals(process, mpv)) return;
        mpv = null;
        mpvPipe = null;
        process.Dispose();
        ShowLibrary();
    }

    private async Task ReturnToLibraryAsync()
    {
        await StopPlayerAsync();
        ShowLibrary();
    }

    private async Task StopPlayerAsync()
    {
        Process? process = mpv;
        string? pipeName = mpvPipe;
        mpv = null;
        mpvPipe = null;
        if (process is null) return;
        using (process)
        {
            if (process.HasExited) return;
            if (pipeName is not null && pipeName.StartsWith("dsh-movie-mpv-", StringComparison.Ordinal))
            {
                try
                {
                    using var pipeDeadline = new CancellationTokenSource(TimeSpan.FromMilliseconds(1500));
                    using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.Out, PipeOptions.Asynchronous);
                    await pipe.ConnectAsync(pipeDeadline.Token);
                    await pipe.WriteAsync(Encoding.UTF8.GetBytes("{\"command\":[\"quit\"]}\n"), pipeDeadline.Token);
                    await pipe.FlushAsync(pipeDeadline.Token);
                    using var exitDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    await process.WaitForExitAsync(exitDeadline.Token);
                    return;
                }
                catch (IOException) { }
                catch (OperationCanceledException) { }
            }
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                await process.WaitForExitAsync(timeout.Token);
            }
        }
    }

    private void SaveConfig(string content)
    {
        if (!ready || closing || task is not null) return;
        using var picker = new SaveFileDialog
        {
            Title = "导出配置备份",
            Filter = "DSH 影视配置 (*.dshconfig)|*.dshconfig",
            FileName = "DSH-影视配置.dshconfig",
            DefaultExt = "dshconfig",
        };
        try
        {
            using var parsed = JsonDocument.Parse(content);
            if (parsed.RootElement.GetProperty("format").GetString() != "dsh-config")
                throw new InvalidDataException("配置备份格式无效。");
            if (picker.ShowDialog(this) != DialogResult.OK) return;
            string temporary = picker.FileName + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temporary, content);
                File.Move(temporary, picker.FileName, overwrite: true);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
            MessageBox.Show(this, "配置备份已保存。", "导出配置", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception error)
        {
            MessageBox.Show(this, error.Message, "导出配置失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private Task OpenListManagementAsync()
    {
        using Process? browserProcess = Process.Start(new ProcessStartInfo(host.OpenListManagementUri().AbsoluteUri)
            { UseShellExecute = true });
        return Task.CompletedTask;
    }

    private Task CopyPasswordAsync()
    {
        Clipboard.SetText(host.ManagedListPassword());
        MessageBox.Show(this, "本机 OpenList 管理账号为 admin，密码已复制到剪贴板。", "网盘管理",
            MessageBoxButtons.OK, MessageBoxIcon.Information);
        return Task.CompletedTask;
    }

    private void SelectCloudProfiles()
    {
        if (!ready || task is not null || mpv is not null || closing) return;
        using var picker = new OpenFileDialog
        {
            Title = "选择换机包 3-凭据 目录中的网盘配置",
            Filter = "网盘配置 (openlist-mounts.json)|openlist-mounts.json|JSON 文件 (*.json)|*.json",
            CheckFileExists = true,
        };
        if (picker.ShowDialog(this) != DialogResult.OK) return;
        if (MessageBox.Show(this, "把备份里的网盘授权导入这个客户端的本机 OpenList？", "导入网盘配置",
            MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
        string source = picker.FileName;
        StartTask(async () =>
        {
            string message = await host.ImportCloudProfilesAsync(source, lifetime.Token);
            if (!closing)
            {
                browser.CoreWebView2.PostWebMessageAsString("cloud-profiles-updated");
                MessageBox.Show(this, message, "导入网盘配置", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        });
    }

    private async Task CheckForUpdateAsync(bool manual)
    {
        if (!ready || closing || checkingUpdates || task is not null || mpv is not null) return;
        checkingUpdates = true;
        try
        {
            UpdateResult result = await UpdateClient.CheckAsync(host.Home, InstalledVersion, lifetime.Token);
            if (closing) return;
            if (result.Status == UpdateStatus.ReadyToInstall && result.SetupPath is string setup)
            {
                if (mpv is not null || !ready || task is not null) return;
                if (MessageBox.Show(this, $"版本 {result.Version} 已验证并下载。现在重新启动安装？",
                    "软件升级", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
                var start = new ProcessStartInfo(setup) { UseShellExecute = false, CreateNoWindow = true };
                start.ArgumentList.Add("--silent");
                start.ArgumentList.Add("--wait-pid");
                start.ArgumentList.Add(Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
                start.Environment["DSH_DESKTOP_HOME"] = host.Home;
                using Process installer = Process.Start(start) ?? throw new InvalidOperationException("无法打开升级安装程序。");
                Close();
            }
            else if (manual)
            {
                string message = result.Status == UpdateStatus.NotConfigured
                    ? "当前安装没有配置更新服务器。"
                    : $"当前版本 {InstalledVersion.ToString(3)} 已是最新版。";
                MessageBox.Show(this, message, "检查更新", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }
        catch (OperationCanceledException) when (closing) { }
        catch (Exception error)
        {
            if (manual && !closing)
                MessageBox.Show(this, error.Message, "检查更新失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            checkingUpdates = false;
        }
    }

    private void ShowStatus(string text)
    {
        status.Text = text;
        browser.Visible = false;
        surface.Visible = false;
        status.Visible = true;
        status.BringToFront();
        SetPlaybackHeader(false);
    }

    private void ShowLibrary()
    {
        surface.Visible = false;
        status.Visible = false;
        browser.Visible = true;
        browser.BringToFront();
        SetPlaybackHeader(false);
    }

    private async void ClosingAsync(object? sender, FormClosingEventArgs e)
    {
        if (allowClose) return;
        e.Cancel = true;
        if (closing) return;
        closing = true;
        lifetime.Cancel();
        try
        {
            if (task is Task pending) await pending;
            if (rifeTask is Task preparing) await preparing;
        }
        catch (Exception) { }
        try
        {
            await StopPlayerAsync();
        }
        catch (Exception) { }
        finally
        {
            host.Dispose();
            lifetime.Dispose();
            allowClose = true;
            BeginInvoke((Action)Close);
        }
    }
}
