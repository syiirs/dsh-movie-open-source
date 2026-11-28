param(
  [string] $MovieDir = 'D:\Others\AI-Skills\dsh-movie',
  [string] $OpenList = 'D:\Others\AI-Skills\openlist',
  [int]    $SubsDays = 14,
  [int]    $LogMaxMB = 5,
  [switch] $DryRun
)

# E7：清理可再生成的东西，不动任何数据/库/快照。
#   1) %TEMP%\mpvsubs 里超过 $SubsDays 天的字幕缓存
#   2) %TEMP%\mpvplay-watch.txt / .json（上一场播放的上下文，起播会重写）
#   3) mpvplay.log 超过 $LogMaxMB 就转成 mpvplay.log.1（A3 的轮转兜底）
#   4) 上面日志的 .1 备份，超过 30 天再删
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\clean.ps1
#   powershell ... -File scripts\clean.ps1 -DryRun     # 只报不改

$ErrorActionPreference = 'Stop'
$now = Get-Date
$freed = 0L
$gone = 0
$report = New-Object System.Collections.Generic.List[string]

function Kill-File([string] $Path, [string] $Reason) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer) { return }
  $size = [int64]$item.Length
  if ($DryRun) {
    $report.Add(("[dry] {0,10:N0} B  {1}  ({2})" -f $size, $Path, $Reason))
  } else {
    try {
      Remove-Item -LiteralPath $Path -Force
      $report.Add(("      {0,10:N0} B  {1}  ({2})" -f $size, $Path, $Reason))
    } catch {
      $report.Add(("[skip] {0}  ({1})" -f $Path, $_.Exception.Message))
      return
    }
  }
  $script:freed += $size
  $script:gone++
}

# 1) 字幕缓存
$subs = Join-Path $env:TEMP 'mpvsubs'
if (Test-Path -LiteralPath $subs) {
  $cut = $now.AddDays(-$SubsDays)
  Get-ChildItem -LiteralPath $subs -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cut } |
    ForEach-Object { Kill-File $_.FullName ("字幕缓存 >{0} 天" -f $SubsDays) }
}

# 2) 上一场播放上下文
foreach ($n in @('mpvplay-watch.txt', 'mpvplay-watch.json')) {
  $p = Join-Path $env:TEMP $n
  if (Test-Path -LiteralPath $p) {
    $ageDays = ($now - (Get-Item -LiteralPath $p -Force).LastWriteTime).TotalDays
    if ($ageDays -gt 2) { Kill-File $p ("播放上下文 {0:N1} 天前" -f $ageDays) }
  }
}

# 3) 主日志轮转
$log = Join-Path $OpenList 'mpvplay.log'
if (Test-Path -LiteralPath $log) {
  $sizeMB = (Get-Item -LiteralPath $log -Force).Length / 1MB
  if ($sizeMB -gt $LogMaxMB) {
    $bak = "$log.1"
    if (Test-Path -LiteralPath $bak) { Kill-File $bak '旧日志备份（轮转前先清）' }
    if ($DryRun) {
      $report.Add(("[dry] 轮转 {0}（{1:N1} MB -> .1）" -f $log, $sizeMB))
    } else {
      Move-Item -LiteralPath $log -Destination $bak -Force
      $report.Add(("      轮转 {0}（{1:N1} MB -> .1）" -f $log, $sizeMB))
    }
  }
}

# 4) 日志备份超过 30 天
$logBak = "$log.1"
if (Test-Path -LiteralPath $logBak) {
  $ageDays = ($now - (Get-Item -LiteralPath $logBak -Force).LastWriteTime).TotalDays
  if ($ageDays -gt 30) { Kill-File $logBak ("日志备份 {0:N0} 天前" -f $ageDays) }
}

$report | ForEach-Object { Write-Host $_ }
$verb = if ($DryRun) { '可释放' } else { '已释放' }
Write-Host ("clean: {0} {1:N2} MB，处理 {2} 个文件{3}" -f $verb, ($freed / 1MB), $gone, $(if ($DryRun) { '（dry-run，未改动）' } else { '' }))
