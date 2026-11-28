# 安装自检：一条命令查 8 项（只读，不修改任何数据）
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-install.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-install.ps1 -Port 5288 -SkipPlay
param(
    [int]$Port = 5288,
    [string]$MpvExe = '',
    [switch]$SkipPlay
)
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$script:pass = 0
$script:fail = 0
$script:warn = 0

function R {
    param(
        [string]$Name,
        [bool]$Ok,
        [string]$Detail = '',
        [switch]$Soft
    )
    if ($Ok) {
        Write-Host ("PASS  {0,-26} {1}" -f $Name, $Detail) -ForegroundColor Green
        $script:pass++
    } elseif ($Soft) {
        Write-Host ("WARN  {0,-26} {1}" -f $Name, $Detail) -ForegroundColor Yellow
        $script:warn++
    } else {
        Write-Host ("FAIL  {0,-26} {1}" -f $Name, $Detail) -ForegroundColor Red
        $script:fail++
    }
}

Write-Host '== DSH 影视 安装自检 ==' -ForegroundColor Cyan
Write-Host "root = $root"
Write-Host ''

# 1. Node 版本
$nodePath = ''
$nodeVer = ''
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $nodePath = $cmd.Source; $nodeVer = (& node -v) }
$nodeOk = $false
if ($nodeVer -match '^v(\d+)\.(\d+)') {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    if ($maj -gt 22) { $nodeOk = $true }
    elseif ($maj -eq 22 -and $min -ge 5) { $nodeOk = $true }
}
R -Name '1. Node >= 22.5' -Ok $nodeOk -Detail "$nodeVer  $nodePath"

# 2. npm 依赖
$nm = Join-Path $root 'node_modules'
$hasVite = Test-Path (Join-Path $nm 'vite')
$nmDetail = '先跑 npm install'
if (Test-Path $nm) { $nmDetail = 'node_modules 存在' }
R -Name '2. npm 依赖已装' -Ok $hasVite -Detail $nmDetail

# 3. 数据库
$data = $env:DSH_DATA
if (-not $data) { $data = Join-Path $root 'data' }
$db = $env:DSH_DB
if (-not $db) { $db = Join-Path $data 'dsh-movie.db' }
R -Name '3. 数据库存在' -Ok (Test-Path $db) -Detail $db

# 4. 前端产物
$dist = Join-Path $root 'apps\web\dist\index.html'
if (Test-Path $dist) {
    $kb = [math]::Round((Get-Item $dist).Length / 1KB, 1)
    R -Name '4. 前端产物存在' -Ok $true -Detail "$kb KB"
} else {
    R -Name '4. 前端产物存在' -Ok $false -Detail '跑 scripts\build.ps1'
}

# 5. 服务健康
$base = "http://127.0.0.1:$Port"
$health = $null
try { $health = Invoke-RestMethod -Uri "$base/api/health" -TimeoutSec 5 } catch { }
$okHealth = $false
$healthDetail = "连不上 $base"
if ($null -ne $health -and $health.ok -eq $true) {
    $okHealth = $true
    $healthDetail = "v$($health.version)  titles=$($health.counts.titles)  all=$($health.counts.allItems)"
}
R -Name '5. /api/health' -Ok $okHealth -Detail $healthDetail
if ($okHealth) {
    $titles = [int]$health.counts.titles
    R -Name '5b. 库里有片' -Ok ($titles -ge 1) -Detail "titles=$titles"
}

# 6. 首页
$pageStatus = 0
$pageKb = 0
try {
    $page = Invoke-WebRequest -Uri "$base/" -TimeoutSec 5 -UseBasicParsing
    $pageStatus = [int]$page.StatusCode
    $pageKb = [math]::Round($page.RawContentLength / 1KB, 0)
} catch { }
R -Name '6. 首页可访问' -Ok ($pageStatus -eq 200) -Detail "$pageStatus  $pageKb KB"

# 7. mpv 播放链路（B 级）
if ($SkipPlay) {
    Write-Host ("SKIP  {0,-26} {1}" -f '7. mpv 播放链路', '-SkipPlay') -ForegroundColor DarkGray
} else {
    $mpv = $MpvExe
    if (-not $mpv) {
        $cands = @(
            'D:\Others\AI-Skills\mpv\mpv.exe',
            'C:\Program Files\mpv\mpv.exe',
            (Join-Path $env:LOCALAPPDATA 'mpv\mpv.exe')
        )
        foreach ($c in $cands) {
            if (Test-Path $c) { $mpv = $c; break }
        }
    }
    $mpvOk = $false
    if ($mpv -and (Test-Path $mpv)) { $mpvOk = $true }
    R -Name '7a. mpv 可执行' -Ok $mpvOk -Detail $mpv -Soft

    $cmdVal = $null
    try {
        $p = Get-ItemProperty -Path 'HKCU:\Software\Classes\mpvplay\shell\open\command' -ErrorAction Stop
        $cmdVal = $p.'(default)'
    } catch { }
    R -Name '7b. mpvplay:// 已注册' -Ok ($null -ne $cmdVal) -Detail $cmdVal -Soft

    if ($mpvOk) {
        $cfg = $env:MPV_CONFIG_DIR
        if (-not $cfg) { $cfg = Join-Path (Split-Path $mpv) 'portable_config' }
        $lua = Join-Path $cfg 'scripts\dsh-progress.lua'
        R -Name '7c. 进度 lua 存在' -Ok (Test-Path $lua) -Detail $lua -Soft
    }
}

# 8. WebDAV（B 级）
if ($SkipPlay) {
    Write-Host ("SKIP  {0,-26} {1}" -f '8. WebDAV', '-SkipPlay') -ForegroundColor DarkGray
} else {
    $dav = $env:DAV_ROOT
    if (-not $dav) { $dav = 'http://127.0.0.1:5244/dav/baidu/' }
    $davCode = 0
    try {
        $r = Invoke-WebRequest -Uri $dav -Method Options -TimeoutSec 5 -UseBasicParsing
        $davCode = [int]$r.StatusCode
    } catch { }
    $davOk = ($davCode -eq 200) -or ($davCode -eq 207)
    R -Name '8. WebDAV 可访问' -Ok $davOk -Detail "$dav  -> $davCode" -Soft
}

Write-Host ''
$total = $script:pass + $script:fail
Write-Host ("{0} PASSED / {1} FAILED / {2} WARN   (共 {3} 项)" -f $script:pass, $script:fail, $script:warn, $total) -ForegroundColor Cyan
if ($script:fail -gt 0) {
    Write-Host '按 DSH影视安装.md §9 排查 FAIL 项。' -ForegroundColor Yellow
    exit 1
}
Write-Host 'A 级自检通过。' -ForegroundColor Green
exit 0
