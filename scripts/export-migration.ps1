# 生成/增量刷新「换机包」：数据快照 + mpv 配置 + 凭据 + 说明
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\export-migration.ps1
#   powershell ... -File .\scripts\export-migration.ps1 -Force      # 忽略“无变化”直接重打
#   powershell ... -File .\scripts\export-migration.ps1 -Quiet      # 给看门狗定时调用
# 产物：默认 D:\Others\AI-Skills\换机包-DSH影视
param(
    [string] $OutDir    = 'D:\Others\AI-Skills\换机包-DSH影视',
    [string] $MovieDir  = 'D:\Others\AI-Skills\dsh-movie',
    [string] $DataDir   = '',
    [string] $MpvConfig = 'D:\Others\AI-Skills\mpv\portable_config',
    [string] $TmdbKey   = (Join-Path $PSScriptRoot '..\data\tmdb_key.txt'),
    [string] $BaiduTok  = 'D:\Others\AI-Skills\openlist\baidu_token.json',
    [string] $ToolsDir  = 'D:\Others\AI-Skills',
    [string] $IndexFile = (Join-Path $PSScriptRoot '..\data\index.json'),
    [switch] $Force,
    [switch] $Quiet
)

$ErrorActionPreference = 'Stop'
function Say($m) { if (-not $Quiet) { Write-Host $m } }

if (-not $DataDir) { $DataDir = Join-Path $MovieDir 'data' }
$dData = Join-Path $OutDir '1-数据'
$dMpv  = Join-Path $OutDir '2-mpv配置'
$dCred = Join-Path $OutDir '3-凭据'
$state = Join-Path $OutDir '.sync-state'

# ---------- 指纹：数据 JSON + db 的最大修改时间 ----------
$dbPath = Join-Path $DataDir 'dsh-movie.db'
if (-not (Test-Path $dbPath)) { throw "找不到数据库：$dbPath" }
$stamps = @()
$stamps += (Get-Item $dbPath).LastWriteTimeUtc.Ticks
Get-ChildItem $DataDir -Filter '*.json' -File -ErrorAction SilentlyContinue | ForEach-Object { $stamps += $_.LastWriteTimeUtc.Ticks }
$git = (Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$git) { $git = Join-Path $ToolsDir 'PortableGit/cmd/git.exe' }
$revision = & $git -C $MovieDir rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[a-f0-9]{40}$') { throw '无法读取项目版本' }
$fp = "installer-v1:${revision}:" + ($stamps | Measure-Object -Maximum).Maximum
foreach ($linked in $IndexFile, (Join-Path $ToolsDir 'openlist/data/data.db'), (Join-Path $ToolsDir 'openlist/data/data.db-wal')) {
    if (Test-Path -LiteralPath $linked) { $fp += ':' + (Get-Item -LiteralPath $linked).LastWriteTimeUtc.Ticks }
}

if (-not $Force -and (Test-Path $state)) {
    $old = (Get-Content $state -Raw -ErrorAction SilentlyContinue).Trim()
    if ($old -eq [string]$fp) { Say '数据无变化，跳过'; exit 0 }
}

Say "== 生成换机包 -> $OutDir =="
foreach ($d in @($OutDir, $dData, $dMpv, $dCred)) {
    if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

# ---------- 1. 数据：走 backup.ps1（VACUUM INTO + 打包），再拷最新 zip ----------
$bk = Join-Path $PSScriptRoot 'backup.ps1'
if (-not (Test-Path $bk)) { throw "缺少 backup.ps1：$bk" }
Say '  快照数据…'
$bkDir = Join-Path $MovieDir 'backups'
$nodeExe = Join-Path $ToolsDir 'node/node.exe'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $bk -DataDir $DataDir -OutDir $bkDir -IndexFile $IndexFile -NodeExe $nodeExe -Quiet
if ($LASTEXITCODE -ne 0) { throw "backup.ps1 失败（$LASTEXITCODE）" }

$newest = Get-ChildItem $bkDir -Filter 'dsh-backup-*.zip' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $newest) { throw "backups 里没有 dsh-backup-*.zip" }

$dataTarget = Join-Path $dData $newest.Name
Copy-Item -LiteralPath $newest.FullName -Destination $dataTarget -Force
Say ("  数据 " + $newest.Name + "  " + [math]::Round($newest.Length / 1MB, 1) + " MB")

# ---------- 快照校验：数据包里的 dsh-movie.db 必须 >= 1 MB ----------
Add-Type -AssemblyName System.IO.Compression.FileSystem
$za = [IO.Compression.ZipFile]::OpenRead($dataTarget)
$dbEntry = $za.Entries | Where-Object { $_.Name -eq 'dsh-movie.db' } | Select-Object -First 1
$dbLen = if ($dbEntry) { $dbEntry.Length } else { 0 }
$za.Dispose()
if ($dbLen -lt 1MB) { throw ("快照内 db 异常（" + [math]::Round($dbLen/1KB,1) + " KB）：" + $dataTarget) }
Say ("  快照校验通过：db " + [math]::Round($dbLen/1MB,2) + " MB")

# ---------- 2. mpv 配置：镜像同步，排除 cache ----------
if (Test-Path $MpvConfig) {
    Say '  同步 mpv 配置…'
    $rc = robocopy $MpvConfig (Join-Path $dMpv 'portable_config') /MIR /XJ /XD cache /NFL /NDL /NJH /NJS /NP /R:1 /W:1
    if ($LASTEXITCODE -ge 8) { throw "robocopy 失败（$LASTEXITCODE）" }
} else {
    Say '  [跳过] mpv 配置目录不存在'
}

# ---------- 3. 凭据 ----------
$credCount = 0
if (Test-Path $TmdbKey)  { Copy-Item $TmdbKey  (Join-Path $dCred 'tmdb_key.txt')     -Force; $credCount++ }
if (Test-Path $BaiduTok) { Copy-Item $BaiduTok (Join-Path $dCred 'baidu_token.json') -Force; $credCount++ }
Say "  凭据 $credCount 个"

. (Join-Path $PSScriptRoot 'migration/pack.ps1')
Write-MigrationAssets -Package $OutDir -Repo $MovieDir -Data $DataDir -Tools $ToolsDir -NodeExe $nodeExe -DataZip $dataTarget
Get-ChildItem -LiteralPath $dData -File | Where-Object {
    $_.Name -ne $newest.Name -and $_.Name -match '^dsh-(backup|migration)-\d{8}-\d{6}\.zip$'
} | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }

# ---------- 4. 统计 + 说明 ----------
$files = Get-ChildItem $OutDir -Recurse -File -ErrorAction SilentlyContinue
$totalMB = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1MB, 1)
$now = Get-Date -Format 'yyyy-MM-dd HH:mm'
$stamp = $newest.Name -replace '^dsh-backup-', '' -replace '\.zip$', ''

$readme = @"
# DSH 影视换机包

生成时间：$now · 文件数：$($files.Count) · 总大小：$totalMB MB
数据快照：``$($newest.Name)``
代码版本：``$revision``

双击 ``Install.cmd``，确认安装目录（默认 ``D:\Others\AI-Skills``）。安装器会自动准备网站和播放器，最后配置百度与夸克。遇到问题时，按提示处理后重试，也可以关闭安装器，稍后重新运行继续。

安装文件在 ``4-安装``，包含离线源码和便携工具。若 GitHub 静默拉取失败，可按向导提示登录 GitHub 重试或使用随包源码。安装网站依赖需要联网。

## 百度和夸克

- **使用当前配置**会读取 ``3-凭据\openlist-mounts.json`` 的挂载资料并验证两个网盘。授权失效时可单独重填该网盘。
- **新建配置**需填写网盘连接信息和入库目录，表单下方有官方获取说明。
- ``3-凭据`` 含网盘授权，只在自己的设备间传递换机包。

两边都通过验证后，用安装目录下的 ``启动影视站.lnk`` 打开网站。当前用户登录 Windows 后会自动启动本机服务。数据来自本次备份，封面与缩略图缓存会在新机上重新生成。
"@
[IO.File]::WriteAllText((Join-Path $OutDir '换机包说明.md'), $readme, (New-Object System.Text.UTF8Encoding($true)))

[IO.File]::WriteAllText($state, $fp, (New-Object System.Text.UTF8Encoding($false)))

Say ("完成：$($files.Count) 个文件，$totalMB MB  ->  $OutDir")
exit 0
