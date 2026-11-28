param(
  [int]    $Port     = 5288,
  [string] $MovieDir = 'D:\Others\AI-Skills\dsh-movie',
  [string] $NodeExe  = 'D:\Others\AI-Skills\node\node.exe',
  [int]    $IntervalSec = 30,
  [switch] $Once,
  [switch] $Quiet,
  [string] $BackupAt = '03:10',
  [int]    $AlertAfter = 3,
  [int]    $SyncMin   = 10,
  [string] $SyncDir   = 'D:\Others\AI-Skills\换机包-DSH影视',
  [string] $MpvConfig = 'D:\Others\AI-Skills\mpv\portable_config'
)

# 常驻看门狗：/api/health 不通就拉起服务，然后每 N 秒复查一次。
# 服务化（登录即启 + 开机即启）：scripts\install-task.ps1
# 手工注册等价命令：
#   schtasks /create /tn "DSH影视服务" /tr "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File D:\Others\AI-Skills\dsh-movie\scripts\watchdog.ps1" /sc onlogon /rl highest /f

$ErrorActionPreference = 'Stop'

# 单实例：登录触发 + 开机触发同时命中时不跑两个看门狗（同端口会互相打架）
$mutex = New-Object System.Threading.Mutex($false, ('Globaldsh-movie-watchdog-' + $Port))
$owned = $false
try { $owned = $mutex.WaitOne(0, $false) } catch { $owned = $false }
if (-not $owned) { Write-Host ("看门狗已在运行（端口 $Port），本实例退出"); exit 0 }

$LogDir    = Join-Path $MovieDir 'logs'
$WLog      = Join-Path $LogDir 'watchdog.log'
$AlertFile = Join-Path $LogDir 'ALERT.txt'
$WLogMax   = 2MB

function Say($m) { if (-not $Quiet) { Write-Host ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) } }

# F2：事件日志（logs/watchdog.log，超过 2 MB 轮转一次 .1）
function Log($level, $m) {
  Say $m
  try {
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    $f = Get-Item $WLog -ErrorAction SilentlyContinue
    if ($f -and $f.Length -gt $WLogMax) {
      $old = $WLog + '.1'
      if (Test-Path $old) { Remove-Item $old -Force }
      Move-Item $WLog $old -Force
    }
    $line = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz') + "`t" + $level + "`t" + $m
    Add-Content -Path $WLog -Value $line -Encoding utf8
  } catch { }
}

# F2：连续失败达阈值才写 ALERT.txt（恢复后自动清掉），避免抖一下就报警
function Set-Alert($reason) {
  try {
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    $msg = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + " 服务连续 $AlertAfter 次不可用：" + $reason
    [IO.File]::WriteAllText($AlertFile, $msg, (New-Object System.Text.UTF8Encoding($false)))
    Log 'ALERT' $msg
  } catch { }
}
function Clear-Alert {
  try {
    if (Test-Path $AlertFile) {
      Remove-Item $AlertFile -Force
      Log 'INFO' '服务恢复，已清除 ALERT'
    }
  } catch { }
}

function Maybe-Backup {
  # 每天 $BackupAt 之后跑一次备份（用 marker 文件避免重复）
  try {
    $today = (Get-Date).ToString('yyyy-MM-dd')
    $marker = Join-Path $env:TEMP ("dsh-backup-" + $today + ".done")
    if (Test-Path $marker) { return }
    $now = Get-Date
    $hh, $mm = $BackupAt.Split(':')
    $target = Get-Date -Hour ([int]$hh) -Minute ([int]$mm) -Second 0
    if ($now -lt $target) { return }
    $bk = Join-Path $PSScriptRoot 'backup.ps1'
    if (Test-Path $bk) {
      Log 'INFO' '到点备份 → 运行 backup.ps1'
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $bk -Quiet
      if ($LASTEXITCODE -eq 0 -or $?) { [IO.File]::WriteAllText($marker, $today) }
    }
  } catch { Log 'WARN' ('备份失败：' + $_.Exception.Message) }
}

function Test-Health {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$Port/api/health"
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

# 定时刷新「换机包」（数据快照 + mpv 配置 + 凭据），默认每 $SyncMin 分钟一次；
# 数据无变化时脚本自身会秒退（按 data/*.json 与 db 的 mtime 指纹判断）。
$script:lastSync = Get-Date
function Maybe-Sync {
  if ($SyncMin -le 0) { return }
  try {
    if (((Get-Date) - $script:lastSync).TotalMinutes -lt $SyncMin) { return }
    $script:lastSync = Get-Date
    $ex = Join-Path $PSScriptRoot 'export-migration.ps1'
    if (-not (Test-Path $ex)) { return }
    $syncArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $ex, '-Quiet',
              '-OutDir', $SyncDir, '-MovieDir', $MovieDir, '-MpvConfig', $MpvConfig)
    & powershell.exe @syncArgs | Out-Null
    if ($LASTEXITCODE -eq 0) { Log 'INFO' "换机包已刷新 -> $SyncDir" }
    else { Log 'WARN' "换机包刷新失败（$LASTEXITCODE）" }
  } catch { Log 'WARN' ('换机包刷新异常：' + $_.Exception.Message) }
}

function Start-Server {
  $env:PORT = [string]$Port
  $env:HOST = '0.0.0.0'
  Start-Process -FilePath $NodeExe `
    -ArgumentList @('--experimental-strip-types', '--no-warnings', 'apps\server\src\index.ts') `
    -WorkingDirectory $MovieDir -WindowStyle Hidden
  Log 'INFO' "已拉起服务（PORT=$Port HOST=0.0.0.0）"
}

Log 'INFO' "看门狗启动：端口 $Port，检查间隔 ${IntervalSec}s，PID $PID"
$fails = 0
while ($true) {
  if (Test-Health) {
    if ($fails -gt 0) { Clear-Alert }
    $fails = 0
  } else {
    $fails++
    Log 'WARN' "health 不通（连续 $fails 次）→ 尝试启动"
    try { Start-Server } catch { Log 'ERROR' ("启动失败：" + $_.Exception.Message) }
    Start-Sleep -Seconds 6
    if (Test-Health) {
      Log 'INFO' '服务已就绪'
      Clear-Alert
      $fails = 0
    } else {
      Log 'WARN' '启动后仍不可用，稍后重试'
      if ($fails -ge $AlertAfter) { Set-Alert "端口 $Port 连续 $fails 次拉起失败" }
    }
  }
  Maybe-Backup
  Maybe-Sync
  if ($Once) { break }
  Start-Sleep -Seconds $IntervalSec
}
