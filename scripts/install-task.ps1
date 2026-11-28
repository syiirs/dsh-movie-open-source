<#
  F1：把 watchdog.ps1 服务化。两种模式，按权限自动降级：

  1) 计划任务「DSH影视服务」（登录 + 开机触发，最干净）——需要管理员权限
  2) 启动文件夹快捷方式（登录时启动）——不需要管理员权限，任何账户可用

  用法：
    powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1              # 优先计划任务，没权限自动降级到启动文件夹
    powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1 -Startup     # 直接用启动文件夹
    powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1 -Uninstall   # 两种都清掉
    ... -NoStart                                                                   # 只注册，不立刻拉起 watchdog
#>
param(
  [switch] $Uninstall,
  [switch] $NoStart,
  [switch] $Startup,
  [string] $TaskName = 'DSH影视服务'
)

$ErrorActionPreference = 'Stop'
$root   = Split-Path $PSScriptRoot -Parent
$wd     = Join-Path $PSScriptRoot 'watchdog.ps1'
$psArgs = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $wd + '" -Quiet -MovieDir "' + $root + '"'
$vbs    = Join-Path ([Environment]::GetFolderPath('Startup')) ($TaskName + '.vbs')

if (-not (Test-Path $wd)) { throw "找不到 watchdog.ps1：$wd" }

function Remove-Startup {
  if (Test-Path $vbs) {
    Remove-Item $vbs -Force
    Write-Host "已删除启动项：$vbs"
  } else {
    Write-Host "启动项不存在：$vbs"
  }
}

function Remove-Task {
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($t) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "已删除计划任务：$TaskName"
  } else {
    Write-Host "计划任务不存在：$TaskName"
  }
}

if ($Uninstall) {
  try { Remove-Task } catch { Write-Host ("计划任务删除需要管理员权限？" + $_.Exception.Message) }
  Remove-Startup
  return
}

function Install-Startup {
  # WScript.Shell.Run 的第二参数 0 = 隐藏窗口
  # VBS 字符串里的双引号要写两遍，否则 -File "路径" 会被截断（用单引号拼接，避免 PowerShell 二次转义）
  $esc = ('powershell.exe ' + $psArgs).Replace('"', '""')
  $runLine = 'sh.Run "' + $esc + '", 0, False'
  $lines = @(
    "' DSH 影视服务看门狗（F1）：登录时隐藏启动，health 不通自动拉起，每天 03:10 备份",
    'Set sh = CreateObject("WScript.Shell")',
    $runLine
  )
  $utf16 = New-Object System.Text.UnicodeEncoding($false, $true)
  [IO.File]::WriteAllText($vbs, ($lines -join "`r`n") + "`r`n", $utf16)
  Write-Host "已写入启动项：$vbs"
}

function Install-Task {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $psArgs -WorkingDirectory $root
  $trigLogon = New-ScheduledTaskTrigger -AtLogOn
  $trigBoot  = New-ScheduledTaskTrigger -AtStartup
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
  # 不指定 -Principal：用当前交互用户注册（普通权限即可）
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($trigLogon, $trigBoot) `
    -Settings $settings -Description 'DSH 影视服务看门狗（health 不通自动拉起，每天 03:10 备份）' -Force | Out-Null
  Write-Host "已注册计划任务：$TaskName（登录 + 开机触发）"
}

$mode = 'startup'
if (-not $Startup) {
  try {
    Install-Task
    $mode = 'task'
  } catch {
    Write-Host ("计划任务注册失败（" + $_.Exception.Message.Trim() + "），降级到启动文件夹")
    Install-Startup
  }
} else {
  Install-Startup
}

if (-not $NoStart) {
  if ($mode -eq 'task') {
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds 2
    $i = Get-ScheduledTaskInfo -TaskName $TaskName
    Write-Host ("已启动，LastRunTime=" + $i.LastRunTime + " LastTaskResult=" + $i.LastTaskResult)
  } else {
    Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $vbs + '"') -WindowStyle Hidden
    Start-Sleep -Seconds 2
    $w = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
      Where-Object { $_.CommandLine -like '*watchdog.ps1*' }
    if ($w) { Write-Host ("已启动看门狗，PID " + (($w | ForEach-Object { $_.ProcessId }) -join ',')) }
    else { Write-Host '已触发启动，但没查到 watchdog 进程（可能秒退了），看 logs\watchdog.log' }
  }
}
