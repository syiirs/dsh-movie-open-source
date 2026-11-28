# 需要“以管理员身份运行”：放行局域网端口 + 登记开机自启（计划任务）
# 用法：右键本文件 -> 使用 PowerShell 运行（或在管理员 PowerShell 里执行）
$ErrorActionPreference = 'Stop'

$watchdog = 'D:\Others\AI-Skills\dsh-movie\scripts\watchdog.ps1'
$movieDir = 'D:\Others\AI-Skills\dsh-movie'
$node = 'D:\Others\AI-Skills\node\node.exe'

function Assert-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Host '需要管理员权限：请右键“以管理员身份运行 PowerShell”，再执行本脚本。' -ForegroundColor Yellow
        exit 1
    }
}
Assert-Admin

Write-Host '== 1/2 放行局域网 5288 端口（防火墙） ==' -ForegroundColor Cyan
netsh advfirewall firewall delete rule name="DSH影视 5288" | Out-Null
netsh advfirewall firewall add rule name="DSH影视 5288" dir=in action=allow protocol=TCP localport=5288 profile=private | Out-Host

Write-Host '== 2/2 登记“DSH影视服务”开机任务（看门狗常驻） ==' -ForegroundColor Cyan
$cmdWatch = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watchdog`""
schtasks /Create /F /TN 'DSH影视服务' /TR $cmdWatch /SC ONLOGON /RL LIMITED | Out-Host
schtasks /Run /TN 'DSH影视服务' | Out-Host

Write-Host ''
Write-Host '完成。验证：' -ForegroundColor Green
Write-Host '  schtasks /Query /TN "DSH影视服务" /V /FO LIST | findstr /i "任务名 状态 下次运行"'
Write-Host '  Invoke-RestMethod http://127.0.0.1:5288/api/health | ConvertTo-Json -Depth 3'
Write-Host ''
Write-Host "（服务目录：$movieDir；node：$node）"
