param(
    [string]$Version = '1.2.0',
    [string]$OutDir = 'D:\Others\AI-Skills\DSH影视 Windows客户端',
    [string]$ToolsDir = 'D:\Others\AI-Skills',
    [string]$Dotnet = 'dotnet.exe',
    [string]$ElectronDir = '',
    [string]$BuildDir = 'D:\Others\AI-Skills\_cache\dsh-desktop-build',
    [string]$KeyFile = '',
    [string]$ComponentBaseUrl = '',
    [string]$UpdateManifestUrl = '',
    [string]$GitHubReleaseRepo = ''
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw '版本需要使用 1.0.0 格式' }
$updatePackageBase = '-'
if ($GitHubReleaseRepo) {
    if ($GitHubReleaseRepo -notmatch '^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$' -or $ComponentBaseUrl -or $UpdateManifestUrl) {
        throw 'GitHub 发布使用 owner/repo 格式，并由仓库参数统一生成组件和更新地址'
    }
    $releaseRoot = "https://github.com/$GitHubReleaseRepo/releases"
    $ComponentBaseUrl = "$releaseRoot/download/v$Version/"
    $UpdateManifestUrl = "$releaseRoot/latest/download/updates.json"
    $updatePackageBase = $ComponentBaseUrl
}
$repo = Split-Path -Parent $PSScriptRoot
$node = Join-Path $ToolsDir 'node/node.exe'
$signer = Join-Path $PSScriptRoot 'desktop-sign-update.mjs'
$nugetPackages = Join-Path $BuildDir 'packages'
if (!$ElectronDir) { $ElectronDir = Join-Path $ToolsDir '_cache/dsh-electron/45.5.0/runtime' }
if (!$KeyFile) {
    $KeyFile = Join-Path $ToolsDir 'DSH影视签名/updates-private.pem'
    $oldKey = Join-Path $env:LOCALAPPDATA 'DSH Movie Signing/updates-private.pem'
    if (!(Test-Path -LiteralPath $KeyFile) -and (Test-Path -LiteralPath $oldKey)) { $KeyFile = $oldKey }
}
$stage = Join-Path $BuildDir ('windows-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
$runtime = Join-Path $stage 'core'
$rife = Join-Path $stage 'rife'
$site = Join-Path $payload 'site'
$mpv = Join-Path $ToolsDir 'mpv/portable_config'
New-Item -ItemType Directory -Force -Path $payload,$runtime,$rife,$site,$OutDir | Out-Null

function Copy-BundleTree([string]$Source, [string]$Target, [string[]]$Extra = @()) {
    if (!(Test-Path -LiteralPath $Source -PathType Container)) { throw "缺少运行目录 $Source" }
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
    & robocopy $Source $Target /E /XJ /NFL /NDL /NJH /NJS /NP /R:1 /W:1 @Extra | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制失败 $Source" }
}

function Copy-BundleFile([string]$Source, [string]$Target) {
    if (!(Test-Path -LiteralPath $Source -PathType Leaf)) { throw "缺少运行文件 $Source" }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Target) | Out-Null
    Copy-Item -LiteralPath $Source -Destination $Target
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
function Add-ZipTree($Archive, [string]$Source, [string]$Prefix = '') {
    $resolved = (Resolve-Path -LiteralPath $Source).ProviderPath.TrimEnd('\')
    foreach ($file in Get-ChildItem -LiteralPath $resolved -File -Recurse | Sort-Object FullName) {
        $relative = $file.FullName.Substring($resolved.Length + 1).Replace('\', '/')
        $entry = $Archive.CreateEntry($Prefix + $relative, [IO.Compression.CompressionLevel]::Fastest)
        # Stable timestamps allow an unchanged component to be reused across releases.
        $entry.LastWriteTime = [DateTimeOffset]::Parse('2000-01-01T00:00:00+00:00')
        $output = $entry.Open()
        try {
            $sourceStream = $file.OpenRead()
            try { $sourceStream.CopyTo($output) } finally { $sourceStream.Dispose() }
        } finally { $output.Dispose() }
    }
}

function Write-Zip([string]$File, [string]$Source, [string]$BundledCore = '') {
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Create)
    try {
        Add-ZipTree $archive $Source
        if ($BundledCore) { Add-ZipTree $archive $BundledCore 'runtime/' }
    } finally { $archive.Dispose() }
}

Write-Host '构建和集成桌面客户端'
Push-Location -LiteralPath (Join-Path $repo 'apps/web')
try {
    & $node (Join-Path $repo 'node_modules/vite/bin/vite.js') build
    if ($LASTEXITCODE -ne 0) { throw '网页构建失败' }
} finally { Pop-Location }

Copy-BundleTree $ElectronDir $payload
Rename-Item -LiteralPath (Join-Path $payload 'electron.exe') -NewName 'DshMovie.exe'
Copy-BundleTree (Join-Path $repo 'apps/electron') (Join-Path $payload 'resources/app') @('/XD','__tests__')
$setup = Join-Path $stage 'setup'
& $Dotnet publish (Join-Path $repo 'apps/desktop/installer/DshMovie.Setup.csproj') -c Release -r win-x64 --self-contained true "-p:RestorePackagesPath=$nugetPackages" -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -o $setup
if ($LASTEXITCODE -ne 0) { throw '安装器构建失败' }

Copy-BundleTree (Join-Path $repo 'apps/server/src') (Join-Path $site 'apps/server/src') @('/XD','__tests__')
Copy-BundleTree (Join-Path $repo 'packages/shared/src') (Join-Path $site 'packages/shared/src') @('/XD','__tests__')
foreach ($file in 'package.json','apps/server/package.json','packages/shared/package.json','apps/web/dist/index.html','scripts/migration/cloud.mjs') {
    Copy-BundleFile (Join-Path $repo $file) (Join-Path $site $file)
}

Write-Host '准备核心播放组件和可选补帧组件'
$binaries = [ordered]@{
    'node/node.exe' = $node
    'openlist/openlist.exe' = Join-Path $ToolsDir 'openlist/openlist.exe'
    'mpv/mpv.exe' = Join-Path $ToolsDir 'mpv/mpv.exe'
    'mpv/d3dcompiler_43.dll' = Join-Path $ToolsDir 'mpv/d3dcompiler_43.dll'
    'ffmpeg/ffmpeg.exe' = Join-Path $ToolsDir 'ffmpeg/bin/ffmpeg.exe'
    'ffmpeg/ffprobe.exe' = Join-Path $ToolsDir 'ffmpeg/bin/ffprobe.exe'
}
foreach ($name in $binaries.Keys) { Copy-BundleFile $binaries[$name] (Join-Path $runtime $name) }
Copy-BundleFile (Join-Path $ToolsDir 'node/LICENSE') (Join-Path $runtime 'node/LICENSE')
Copy-BundleFile (Join-Path $ToolsDir 'ffmpeg/LICENSE.txt') (Join-Path $runtime 'ffmpeg/LICENSE.txt')
Copy-BundleFile (Join-Path $repo 'docs/DESKTOP-THIRD-PARTY.md') (Join-Path $payload 'THIRD-PARTY-NOTICES.md')
$portable = Join-Path $payload 'runtime/mpv/portable_config'
foreach ($dir in 'fonts','shaders','scripts/menu','scripts/uosc_danmaku') {
    Copy-BundleTree (Join-Path $mpv $dir) (Join-Path $portable $dir) @('/XD','__pycache__','cache')
}
foreach ($file in 'mpv.conf','input.conf','scripts/modernz.lua','scripts/dsh-progress.lua','scripts/ep-title.lua','scripts/remember.lua','scripts/skip-intro.lua','scripts/thumbz.lua','script-opts/modernz.conf','script-opts/modernz-locale.json','script-opts/menu_style.conf','vs/rife.vpy') {
    Copy-BundleFile (Join-Path $mpv $file) (Join-Path $portable $file)
}
# 发行包携带脚本默认配置，用户的 Cookie、观看历史和本地字幕路径由私人配置导入。
$pythonSource = Join-Path $ToolsDir 'python312'
$python = Join-Path $rife 'python312'
foreach ($file in 'python.exe','python3.dll','python312.dll','vcruntime140.dll','vcruntime140_1.dll','LICENSE.txt') {
    Copy-BundleFile (Join-Path $pythonSource $file) (Join-Path $python $file)
}
Copy-BundleTree (Join-Path $pythonSource 'DLLs') (Join-Path $python 'DLLs')
Copy-BundleTree (Join-Path $pythonSource 'Lib') (Join-Path $python 'Lib') @('/XD','site-packages','__pycache__','test','tests')
$vsSource = Join-Path $ToolsDir 'vs-venv/Lib/site-packages'
$vsTarget = Join-Path $python 'Lib/site-packages'
$model = 'vapoursynth/plugins/models/rife/rife_v4.6.onnx'
Copy-BundleTree $vsSource $vsTarget @('/XD','__pycache__','test','tests','pip','pip-25.0.1.dist-info',(Join-Path $vsSource 'vapoursynth/plugins/models'))
Copy-BundleFile (Join-Path $vsSource $model) (Join-Path $vsTarget $model)
foreach ($essential in $model,'vapoursynth/plugins/vsort/DirectML.dll') {
    if (!(Test-Path -LiteralPath (Join-Path $vsTarget $essential) -PathType Leaf)) { throw "关键补帧资源缺失 $essential" }
}

$encoding = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path $portable 'script-opts/uosc_danmaku.conf'), "autoload_local_danmaku=yes`r`n", $encoding)
$seed = Join-Path $payload 'seed'
New-Item -ItemType Directory -Path $seed | Out-Null
foreach ($file in 'index.json','net.json','all.json','hist.json') {
    [IO.File]::WriteAllText((Join-Path $seed $file), '[]', $encoding)
}
[IO.File]::WriteAllText((Join-Path $seed 'overrides.json'), '{}', $encoding)
[IO.File]::WriteAllText((Join-Path $payload 'version.txt'), $Version, $encoding)
& $node $signer key $KeyFile (Join-Path $payload 'updates-public.pem')
if ($LASTEXITCODE -ne 0) { throw '准备升级验证公钥失败' }

$rifeZip = Join-Path $stage 'DSH-Movie-RIFE-win-x64.zip'
Write-Zip $rifeZip $rife
$componentUrl = if ($ComponentBaseUrl) { $ComponentBaseUrl } else { '-' }
& $node $signer components $KeyFile (Join-Path $payload 'components.json') $rifeZip $componentUrl
if ($LASTEXITCODE -ne 0) { throw '签名运行组件清单失败' }
if ($UpdateManifestUrl) {
    $uri = $null
    if (![Uri]::TryCreate($UpdateManifestUrl, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Fragment) {
        throw '更新清单地址必须是 HTTPS URL'
    }
    [IO.File]::WriteAllText((Join-Path $payload 'update-url.txt'), $UpdateManifestUrl, $encoding)
}

Write-Host '生成自解压安装包和签名升级清单'
$zip = Join-Path $stage 'payload.zip'
Write-Zip $zip $payload $runtime
$compiled = Join-Path $setup 'DshMovie.Setup.exe'
$stagedInstaller = Join-Path $stage "DSH-Movie-Setup-$Version-win-x64.exe"
$target = [IO.File]::Open($stagedInstaller, [IO.FileMode]::CreateNew)
try {
    foreach ($inputPath in $compiled,$zip) {
        $stream = [IO.File]::OpenRead($inputPath)
        try { $stream.CopyTo($target) } finally { $stream.Dispose() }
    }
    $magic = [Text.Encoding]::ASCII.GetBytes('DSHAPP01')
    $size = [BitConverter]::GetBytes([long](Get-Item -LiteralPath $zip).Length)
    $target.Write($magic,0,$magic.Length)
    $target.Write($size,0,$size.Length)
} finally { $target.Dispose() }

$stagedFeed = Join-Path $stage 'updates.json'
& $node $signer feed $KeyFile $stagedInstaller $Version $stagedFeed $updatePackageBase
if ($LASTEXITCODE -ne 0) { throw '生成签名升级清单失败' }
Copy-Item -LiteralPath $rifeZip -Destination $OutDir -Force
Copy-Item -LiteralPath $stagedInstaller -Destination $OutDir -Force
Write-Host ('安装包 ' + (Join-Path $OutDir (Split-Path -Leaf $stagedInstaller)))
Copy-Item -LiteralPath $stagedFeed -Destination (Join-Path $OutDir 'updates.json') -Force
