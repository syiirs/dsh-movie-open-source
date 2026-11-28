# DSH 影视 —— 换机一键部署 / 修复
# 用法（普通 PowerShell 即可，不需要管理员）：
#   .\scripts\bootstrap.ps1                 # 检查依赖 + 装 npm 依赖 + 构建
#   .\scripts\bootstrap.ps1 -DataZip D:\dsh-data-20261106.zip   # 先把数据包解压进 data/
#   .\scripts\bootstrap.ps1 -Start          # 构建完成后直接起服务
#   .\scripts\bootstrap.ps1 -Register       # 注册开机自启（写启动文件夹的 vbs）
# 需要管理员的两件事（脚本只提示，不代做）：防火墙放行 5288、计划任务。
param(
    [string]$DataZip,
    [string]$NodeExe = 'D:\Others\AI-Skills\node\node.exe',
    [string]$NpmCmd  = 'D:\Others\AI-Skills\node\npm.cmd',
    [string]$Port    = '5288',
    [switch]$Start,
    [switch]$Register,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$data = Join-Path $root 'data'

function Step($n, $t) { Write-Host "`n== $n $t ==" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "   OK   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "   注意 $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "   缺失 $m" -ForegroundColor Red }

Step '1/6' '检查运行时'
if (Test-Path $NodeExe) { Ok "node $(& $NodeExe -v)" } else { Bad "node：$NodeExe（改 -NodeExe 指向你的 node.exe）"; exit 1 }
$ffmpeg = 'D:\Others\AI-Skills\ffmpeg\bin\ffmpeg.exe'
if (Test-Path $ffmpeg) { Ok 'ffmpeg' } else { Warn 'ffmpeg 缺失（片头检测/探针不可用，播放不受影响）' }
$mpv = 'D:\Others\AI-Skills\mpv\mpv.exe'
if (Test-Path $mpv) { Ok 'mpv' } else { Warn 'mpv 缺失（无法播放，只能浏览）' }
$ol = 'D:\Others\AI-Skills\openlist\openlist.exe'
if (Test-Path $ol) { Ok 'openlist' } else { Warn 'OpenList 缺失（无法播放网盘文件）' }
$py = 'D:\Others\AI-Skills\python312\python.exe'
if (Test-Path $py) { Ok 'python（可选：生成缩略图）' } else { Warn 'python 缺失（缩略图不生成，用封面原图）' }

Step '2/6' '数据目录'
if (-not (Test-Path $data)) { New-Item -ItemType Directory -Path $data | Out-Null }
if ($DataZip) {
    if (-not (Test-Path $DataZip)) { Bad "数据包不存在：$DataZip"; exit 1 }
    Write-Host "   解压 $DataZip -> $data"
    Expand-Archive -Path $DataZip -DestinationPath $data -Force
    Ok '数据包已解压'
} elseif (Test-Path (Join-Path $data 'dsh-movie.db')) {
    Ok '已存在 data\dsh-movie.db'
} else {
    Warn '没有数据库也没有 -DataZip：构建后会得到空库（需要源 json 才能迁移）'
}

Step '3/6' 'npm 依赖'
$nm = Join-Path $root 'node_modules'
if (Test-Path $nm) {
    Ok 'node_modules 已存在（要重装请先删掉）'
} else {
    if (-not (Test-Path $NpmCmd)) { Bad "npm 不存在：$NpmCmd"; exit 1 }
    Push-Location $root
    try { & $NpmCmd install --no-audit --no-fund } finally { Pop-Location }
    $esb = Join-Path $nm 'esbuild\install.js'
    if (Test-Path $esb) { & $NodeExe $esb | Out-Null; Ok 'esbuild 二进制已补装' }
    Ok 'npm install 完成'
}

Step '4/6' '构建（对账 → 迁移 → 测试 → 打包）'
if ($SkipBuild) { Warn '已跳过（-SkipBuild）' } else {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\build.ps1')
    if ($LASTEXITCODE -ne 0) { Bad '构建失败，请看上面的报错'; exit 1 }
    Ok '构建通过'
}

Step '5/6' '起服务'
$env:PORT = $Port
$env:HOST = '0.0.0.0'
$svcArgs = @('--experimental-strip-types','--no-warnings','apps\server\src\index.ts')
if ($Start) {
    Start-Process -FilePath $NodeExe -ArgumentList $svcArgs -WorkingDirectory $root -WindowStyle Hidden
    Start-Sleep -Seconds 2
    try {
        $h = Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 5
        Ok ("服务已启动：version " + $h.version + "，titles " + $h.counts.titles + " / allItems " + $h.counts.allItems)
    } catch { Bad "启动后 health 不通：$_" }
} else {
    Write-Host "   手动启动：`$env:PORT=$Port; & `"$NodeExe`" $($svcArgs -join ' ')"
}

Step '6/6' '开机自启'
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$vbs = Join-Path $startup 'DSH影视服务.vbs'
if (-not $Register) {
    Write-Host "   加 -Register 可写入：$vbs"
} else {
    $watch = Join-Path $root 'scripts\watchdog.ps1'
    $line = 'Set sh = CreateObject("WScript.Shell")'
    $line2 = 'sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""' + $watch + '""", 0, False'
    [IO.File]::WriteAllText($vbs, ($line + "`r`n" + $line2 + "`r`n"), [Text.Encoding]::Unicode)
    Ok "已写入 $vbs（下次登录自动拉起看门狗）"
}

Write-Host "`n下一步（需要人工/管理员）：" -ForegroundColor Cyan
Write-Host '  1) 百度网盘授权：OpenList 的 /baidu 存储要重填 client_id/secret/refresh_token'
Write-Host '     （token 失效时需重新走 OAuth，凭据在 skills\baidu-watch\config.json 与 openlist\baidu_token.json）'
Write-Host '  2) 管理员运行：scripts\install-admin.ps1 —— 放行 5288 防火墙 + 登记计划任务'
Write-Host '  3) 手机访问：http://<本机局域网IP>:5288/（只读浏览，播放要在本机）'
Write-Host '  4) 缩略图（可选）：python tools\make_thumbs.py'
