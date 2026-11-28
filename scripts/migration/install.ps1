param([ValidateRange(1024,65535)][int]$SitePort = 5288, [ValidateRange(1024,65535)][int]$OpenListPort = 5244)
$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object Text.UTF8Encoding $false
. (Join-Path $PSScriptRoot 'dialogs.ps1')
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Write-SetupJson([string]$File, $Value) {
    $temp = $File + '.' + $PID + '.tmp'
    [IO.File]::WriteAllText($temp, ($Value | ConvertTo-Json -Depth 24), (New-Object Text.UTF8Encoding $false))
    if (Test-Path -LiteralPath $File) { [IO.File]::Replace($temp, $File, [NullString]::Value) } else { [IO.File]::Move($temp, $File) }
}

function Complete-Step([string]$Key) {
    $state.Done = @($state.Done) + $Key
    Write-SetupJson $statePath $state
}

function Invoke-Step([string]$Key, [string]$Title, [string]$Help, [scriptblock]$Action) {
    if ($Key -in $state.Done) { return }
    while ($true) {
        try {
            Write-Host "== $Title =="
            & $Action
            Complete-Step $Key
            return
        } catch {
            $message = "$($_.Exception.Message)`n$Help"
            $reply = Show-MigrationForm $Title @() $message @(@{Label='处理后重试';Value='retry'},@{Label='稍后继续';Value='cancel'})
            if ($reply.Choice -ne 'retry') { throw '安装已暂停，再次运行 Install.cmd 可以继续。' }
        }
    }
}

function Expand-SetupArchive([string]$Archive, [string]$Destination, [string]$Hash) {
    if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $Hash) { throw '换机包文件校验失败，请重新拷贝完整换机包' }
    $prefix = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        foreach ($entry in $zip.Entries) {
            $target = [IO.Path]::GetFullPath((Join-Path $Destination $entry.FullName))
            if (!$target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw '压缩包包含不安全路径' }
        }
    } finally { $zip.Dispose() }
    Expand-Archive -LiteralPath $Archive -DestinationPath $Destination
}

function Find-SetupGit {
    $cmd = Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    $paths = @((Join-Path $base 'PortableGit/cmd/git.exe'),(Join-Path $env:LOCALAPPDATA 'Programs/Git/cmd/git.exe'),
        (Join-Path $env:ProgramFiles 'Git/cmd/git.exe'))
    $paths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}

function Get-SetupCode {
    if (Test-Path -LiteralPath $repo) {
        if (Test-Path -LiteralPath (Join-Path $repo '.dsh-migration-source')) {
            if ((Get-Content -LiteralPath (Join-Path $repo '.dsh-migration-source') -Raw).Trim() -eq $manifest.revision) { return }
        }
        throw 'dsh-movie 目录已存在，请换个安装目录或先移走现有目录'
    }
    $mode = 'silent'
    while ($true) {
        $attempt = Join-Path $control ('source-' + [guid]::NewGuid().ToString('N'))
        if ($mode -eq 'archive') {
            Expand-SetupArchive (Join-Path $PSScriptRoot 'source.zip') $attempt $manifest.sourceHash
        } else {
            $git = Find-SetupGit
            $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
            if (!$git -and $winget -and $mode -eq 'silent') {
                & $winget.Source install --id Git.Git --exact --silent --scope user --source winget --disable-interactivity --accept-source-agreements --accept-package-agreements | Out-Host
                $git = Find-SetupGit
            }
            if ($git) {
                $env:GIT_TERMINAL_PROMPT = if ($mode -eq 'silent') { '0' } else { '1' }
                $env:GCM_INTERACTIVE = if ($mode -eq 'silent') { 'Never' } else { 'Auto' }
                try {
                    & $git -c http.lowSpeedLimit=100 -c http.lowSpeedTime=20 clone --no-checkout $manifest.repository $attempt
                    if ($LASTEXITCODE -eq 0) { & $git -C $attempt checkout --detach $manifest.revision }
                } finally {
                    Remove-Item Env:GIT_TERMINAL_PROMPT,Env:GCM_INTERACTIVE -ErrorAction SilentlyContinue
                }
            }
        }
        if (Test-Path -LiteralPath (Join-Path $attempt 'apps/server/src/index.ts') -PathType Leaf) {
            [IO.File]::WriteAllText((Join-Path $attempt '.dsh-migration-source'),$manifest.revision)
            $source = Get-Item -LiteralPath $attempt
            if (($source.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $source.Parent.FullName -ne $control -or
                (Split-Path -Parent $repo) -ne $base -or (Test-Path -LiteralPath $repo)) { throw '代码安装路径发生变化' }
            Move-Item -LiteralPath $attempt -Destination $repo
            return
        }
        $extra = if ($git) { '请确认网络和私有仓库访问权限。登录会由 Git 处理。' } else { 'Git 不可用。可先安装 Git 后重试。' }
        $prompt = Show-MigrationForm 'GitHub 拉取未完成' @() "$extra 也可直接使用随包、同一版本的源码。" @(
            @{Label='使用随包源码';Value='archive'},@{Label='登录并重试';Value='login'},@{Label='稍后继续';Value='cancel'})
        if ($prompt.Choice -notin @('archive','login')) { throw '代码安装未完成' }
        $mode = $prompt.Choice
    }
}

function Test-LocalPort([int]$Port) {
    return $null -ne (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1)
}

function Start-InstallService([string]$Action) {
    $entry = Join-Path $runtime 'launch.ps1'
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -WorkingDirectory $base -ArgumentList @(
        '-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $entry + '"'),'-Action',$Action)
}

function Wait-InstallHealth([string]$Url, [scriptblock]$Confirm) {
    for ($i = 0; $i -lt 20; $i++) {
        $result = $null
        try { $result = Invoke-RestMethod -Uri $Url -TimeoutSec 2 } catch {}
        if ($result -and (& $Confirm $result)) { return }
        Start-Sleep -Milliseconds 400
    }
    throw '本机服务没有通过健康检查，请核对端口和启动状态'
}

function Write-SetupShortcut($Shell, [string]$File, [string]$Action) {
    $entry = Join-Path $runtime 'launch.ps1'
    $shortcut = $Shell.CreateShortcut($File)
    $shortcut.TargetPath = (Get-Command powershell.exe).Source
    $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $entry + '" -Action ' + $Action
    $shortcut.WorkingDirectory = $base
    $shortcut.Save()
}

function Start-MovieSite {
    if (!(Test-LocalPort $SitePort)) { Start-InstallService 'Site' }
    Wait-InstallHealth "$site/api/health" {
        param($response)
        $response.ok -and ($response.counts.titles -gt 0) -and
            ([IO.Path]::GetFullPath([string]$response.db) -ieq (Join-Path $data 'dsh-movie.db'))
    }
}

function Start-MigrationOpenList {
    if (!(Test-LocalPort $OpenListPort)) { Start-InstallService 'OpenList' }
    Wait-InstallHealth "http://127.0.0.1:$OpenListPort/api/public/settings" { param($response) $response.code -eq 200 }
    $values = (Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json).values
    $login = Invoke-RestMethod "http://127.0.0.1:$OpenListPort/api/auth/login" -Method Post -ContentType 'application/json' -TimeoutSec 10 -Body (
        @{username=$values.openlistUser;password=$values.openlistPass} | ConvertTo-Json -Compress)
    if ($login.code -ne 200 -or !$login.data.token) { throw '目标端口上的 OpenList 与安装配置不一致，请关闭占用端口的服务后重试' }
}

function Install-MigrationCloud([string]$Provider) {
    $key = "cloud-$Provider"
    if ($key -in $state.Done) { return }
    $helper = Join-Path $PSScriptRoot 'cloud.mjs'
    $mode = $state.CloudMode
    $message = ''
    $fields = @{}
    while ($true) {
        if ($mode -eq 'new') {
            $reply = Show-CloudFields $Provider $message $fields
            if ($reply.Choice -ne 'save') { exit 1 }
            $fields = $reply.Values
        }
        $originalPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            if ($mode -eq 'current') {
                $result = & $node --no-warnings $helper apply $Provider current $profiles $settingsPath 2>&1
            } else {
                $result = ($fields | ConvertTo-Json -Compress) | & $node --no-warnings $helper apply $Provider new $profiles $settingsPath 2>&1
            }
            $exitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $originalPreference
        }
        if ($exitCode -eq 0) { Complete-Step $key; return }
        $message = [string]($result | Select-Object -Last 1)
        if ($mode -eq 'current') {
            $action = Show-MigrationForm "恢复 $Provider 未通过" @() $message @(
                @{Label='重试当前配置';Value='retry'},@{Label='手动输入配置';Value='new'},@{Label='稍后继续';Value='cancel'})
            if ($action.Choice -eq 'new') { $mode = 'new' }
            elseif ($action.Choice -ne 'retry') { exit 1 }
        }
    }
}

try {
    $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne 1 -or $manifest.repository -ne 'https://github.com/syiirs/dsh-movie.git' -or
        $manifest.revision -notmatch '^[0-9a-f]{40}$' -or $manifest.dataFile -notmatch '^dsh-(?:backup|migration)-[0-9-]+\.zip$') {
        throw '换机包清单无效'
    }
    $package = Split-Path -Parent $PSScriptRoot
    $defaultBase = 'D:\Others\AI-Skills'
    do {
        $reply = Show-MigrationForm '部署目录' @(@{Key='path';Label='安装到';Value=$defaultBase}) '代码和便携工具会放在此目录下。' @(
            @{Label='开始部署';Value='install'},@{Label='取消';Value='cancel'})
        if ($reply.Choice -ne 'install') { exit 1 }
        $defaultBase = $reply.Values.path
        if ($defaultBase -match '^[A-Za-z]:\\' -and (Test-Path -LiteralPath ([IO.Path]::GetPathRoot($defaultBase)))) { break }
        [void][Windows.Forms.MessageBox]::Show('请输入新电脑上存在的盘符和完整目录。','部署目录')
    } while ($true)
    $base = [IO.Path]::GetFullPath($defaultBase)
    New-Item -ItemType Directory -Path $base -Force | Out-Null
    $base = (Get-Item -LiteralPath $base).FullName
    $repo = Join-Path $base 'dsh-movie'
    $control = Join-Path $base '.dsh-migration'
    $runtime = Join-Path $control 'runtime'
    $data = Join-Path $repo 'data'
    foreach ($directory in $base,$repo,$control,$runtime,$data) {
        if ((Test-Path -LiteralPath $directory) -and ((Get-Item -LiteralPath $directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "安装目录不能是目录联接：$directory"
        }
    }
    $statePath = Join-Path $control 'state.json'
    $settingsPath = Join-Path $data 'settings.json'
    $site = "http://127.0.0.1:$SitePort"
    $node = Join-Path $runtime 'node/node.exe'
    $profiles = Join-Path $package '3-凭据/openlist-mounts.json'
    if (Test-Path -LiteralPath $statePath) {
        $state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($state.Source -ne $manifest.revision -or $state.DataHash -ne $manifest.dataHash) { throw '此目录已有另一份换机任务，请选择新的安装目录' }
        $SitePort = $state.SitePort
        $OpenListPort = $state.OpenListPort
        $site = "http://127.0.0.1:$SitePort"
    } else {
        if (Test-Path -LiteralPath $control) { throw '安装状态目录已被占用' }
        New-Item -ItemType Directory -Path $control | Out-Null
        $state = [ordered]@{Source=$manifest.revision; DataHash=$manifest.dataHash; Done=@(); CloudMode=''; SitePort=$SitePort; OpenListPort=$OpenListPort}
        Write-SetupJson $statePath $state
    }
    Invoke-Step 'source' '获取代码' '可在 GitHub 登录后重试，也可使用随包源码。' { Get-SetupCode }
    Invoke-Step 'tools' '准备便携工具' '如工具缺失，将正确版本补进安装目录的 .dsh-migration\runtime 再重试。' {
        New-Item -ItemType Directory -Path $runtime -Force | Out-Null
        $tools = Join-Path $PSScriptRoot 'runtime'
        & robocopy $tools $runtime /E /XJ /XO /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
        if ($LASTEXITCODE -ge 8) { throw '便携工具复制失败' }
        foreach ($required in 'node/node.exe','node/npm.cmd','openlist/openlist.exe','mpv/mpv.exe','ffmpeg/ffprobe.exe') {
            if (!(Test-Path -LiteralPath (Join-Path $runtime $required) -PathType Leaf)) { throw "缺少 $required" }
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'launch.ps1') -Destination (Join-Path $runtime 'launch.ps1') -Force
        $mpv = Join-Path $runtime 'mpv/portable_config'
        New-Item -ItemType Directory -Path $mpv -Force | Out-Null
        & robocopy (Join-Path $package '2-mpv配置/portable_config') $mpv /E /XJ /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
        if ($LASTEXITCODE -ge 8) { throw '播放器配置复制失败' }
        $local = Join-Path $runtime 'local-config'
        New-Item -ItemType Directory -Path $local -Force | Out-Null
        $key = Join-Path $package '3-凭据/tmdb_key.txt'
        if (Test-Path -LiteralPath $key) { Copy-Item -LiteralPath $key -Destination $local -Force }
    }
    Invoke-Step 'data' '恢复片库' '请核对数据 ZIP 与换机包清单。' {
        $scratch = Join-Path $control ('data-' + [guid]::NewGuid().ToString('N'))
        Expand-SetupArchive (Join-Path $package ('1-数据/'+$manifest.dataFile)) $scratch $manifest.dataHash
        foreach ($file in 'index.json','dsh-movie.db','net.json','all.json') {
            if (!(Test-Path -LiteralPath (Join-Path $scratch $file) -PathType Leaf)) { throw "数据包缺少 $file" }
        }
        if (Get-ChildItem -LiteralPath $scratch -Directory) { throw '数据包不应包含嵌套目录' }
        New-Item -ItemType Directory -Path $data -Force | Out-Null
        $stagedFiles = @(Get-ChildItem -LiteralPath $scratch -File)
        foreach ($file in $stagedFiles) {
            Copy-Item -LiteralPath $file.FullName -Destination $data -Force
        }
        foreach ($file in $stagedFiles) { Remove-Item -LiteralPath $file.FullName -Force }
        [IO.Directory]::Delete($scratch)
    }
    Invoke-Step 'build' '构建网站' '请检查 npm 网络连接及 node_modules 的权限，处理后重试。' {
        $path = Join-Path $repo 'node_modules'
        if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '请使用新机自己的 node_modules，不能在共享联接上安装' }
        $env:Path = (Split-Path -Parent $node) + ';' + $env:Path
        Push-Location -LiteralPath $repo
        try {
            & (Join-Path $runtime 'node/npm.cmd') install --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw '安装项目依赖失败' }
            Set-Location -LiteralPath (Join-Path $repo 'apps/web')
            & $node (Join-Path $repo 'node_modules/vite/bin/vite.js') build
            if ($LASTEXITCODE -ne 0) { throw '构建网站失败' }
        } finally { Pop-Location }
    }
    Invoke-Step 'settings' '配置本机环境' '请核对 OpenList 端口和本机目录权限后重试。' {
        if (!(Test-Path -LiteralPath $settingsPath)) {
            $values = [ordered]@{ nodePath=$node; openlistUser='admin'; openlistPass=([guid]::NewGuid().ToString('N'))
                openlistPort=$OpenListPort; serverPort=$SitePort; serverHost='127.0.0.1'
                mpvExe=(Join-Path $runtime 'mpv/mpv.exe'); mpvConfigDir=(Join-Path $runtime 'mpv/portable_config')
                ffprobePath=(Join-Path $runtime 'ffmpeg/ffprobe.exe') }
            Write-SetupJson $settingsPath @{ values=$values }
        }
        if (Test-LocalPort $OpenListPort) { throw 'OpenList 端口已被占用，请先关闭占用程序' }
        $settings = (Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json).values
        $open = Join-Path $runtime 'openlist'
        $openData = Join-Path $open 'data'
        $previousPassword = $env:OPENLIST_ADMIN_PASSWORD
        Push-Location -LiteralPath $open
        try {
            # 新版 OpenList 首次运行时用此变量创建管理员。
            $env:OPENLIST_ADMIN_PASSWORD = [string]$settings.openlistPass
            & (Join-Path $open 'openlist.exe') admin set $settings.openlistPass --data $openData | Out-Null
        } finally {
            $env:OPENLIST_ADMIN_PASSWORD = $previousPassword
            Pop-Location
        }
        if ($LASTEXITCODE -ne 0) { throw '无法初始化本机 OpenList' }
        $configPath = Join-Path $openData 'config.json'
        $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $config.scheme.address = '127.0.0.1'
        $config.scheme.http_port = $OpenListPort
        Write-SetupJson $configPath $config
    }
    Invoke-Step 'protocol' '注册播放与启动入口' '请确认当前 Windows 用户有权限写入启动注册。' {
        $entry = Join-Path $runtime 'launch.ps1'
        $command = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $entry + '" -Action Play -Uri "%1"'
        $protocol = 'HKCU:\Software\Classes\mpvplay'
        $existing = Get-Item -Path "$protocol\shell\open\command" -ErrorAction SilentlyContinue
        if ($existing -and $existing.GetValue('') -and $existing.GetValue('') -ne $command) {
            throw 'mpvplay:// 已由其他程序注册，请先由当前用户解除冲突'
        }
        New-Item -Path "$protocol\shell\open\command" -Force | Out-Null
        Set-Item -Path $protocol -Value 'URL: DSH Movie'
        New-ItemProperty -Path $protocol -Name 'URL Protocol' -Value '' -Force | Out-Null
        Set-Item -Path "$protocol\shell\open\command" -Value $command
        $shell = New-Object -ComObject WScript.Shell
        Write-SetupShortcut $shell (Join-Path $base '启动影视站.lnk') 'Launch'
        $startup = [Environment]::GetFolderPath('Startup')
        Write-SetupShortcut $shell (Join-Path $startup "DSH Movie $SitePort.lnk") 'Background'
    }
    Invoke-Step 'site' '启动网站' '请核对本机网站端口，再重试。' { Start-MovieSite }
    Invoke-Step 'openlist' '启动 OpenList' '请先关闭占用默认端口的程序，再重试。' { Start-MigrationOpenList }
    if (!$state.CloudMode) {
        $mode = Show-MigrationForm '恢复百度和夸克' @() '使用当前配置会自动恢复旧机的授权。授权无效时，只需补填失败的网盘。' @(
            @{Label='使用当前配置';Value='current'},@{Label='新建配置';Value='new'},@{Label='稍后继续';Value='cancel'})
        if ($mode.Choice -notin @('current','new')) { exit 1 }
        $state.CloudMode = $mode.Choice
        Write-SetupJson $statePath $state
    }
    Invoke-Step 'cloud' '连接百度和夸克' '可再次运行安装器继续连接。' {
        Start-MigrationOpenList
        Install-MigrationCloud 'baidu'
        Install-MigrationCloud 'quark'
    }
    Start-MovieSite
    [void][Windows.Forms.MessageBox]::Show("百度和夸克均已验证。网站地址 $site",'部署完成')
} catch {
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'安装暂停')
    exit 1
}
