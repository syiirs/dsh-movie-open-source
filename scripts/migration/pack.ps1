function Write-MigrationAssets {
    param([string]$Package, [string]$Repo, [string]$Data, [string]$Tools, [string]$NodeExe, [string]$DataZip)
    $components = Join-Path $Package '4-安装'
    $runtime = Join-Path $components 'runtime'
    New-Item -ItemType Directory -Path $runtime -Force | Out-Null
    $git = (Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (!$git) { $git = Join-Path $Tools 'PortableGit/cmd/git.exe' }
    $revision = & $git -C $Repo rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[a-f0-9]{40}$') { throw '无法读取换机包的代码版本' }
    $sources = Join-Path $components 'source.zip'
    & $git -C $Repo archive --format=zip "--output=$sources" $revision
    if ($LASTEXITCODE -ne 0) { throw '无法生成仓库源码快照' }

    $nodeRoot = Split-Path -Parent $NodeExe
    $pieces = [ordered]@{
        'node/node.exe' = $NodeExe
        'node/npm.cmd' = Join-Path $nodeRoot 'npm.cmd'
        'node/node_modules/npm' = Join-Path $nodeRoot 'node_modules/npm'
        'node/LICENSE' = Join-Path $nodeRoot 'LICENSE'
        'mpv/mpv.exe' = Join-Path $Tools 'mpv/mpv.exe'
        'mpv/d3dcompiler_43.dll' = Join-Path $Tools 'mpv/d3dcompiler_43.dll'
        'openlist/openlist.exe' = Join-Path $Tools 'openlist/openlist.exe'
        'ffmpeg/ffmpeg.exe' = Join-Path $Tools 'ffmpeg/bin/ffmpeg.exe'
        'ffmpeg/ffprobe.exe' = Join-Path $Tools 'ffmpeg/bin/ffprobe.exe'
        'ffmpeg/LICENSE.txt' = Join-Path $Tools 'ffmpeg/LICENSE.txt'
    }
    foreach ($required in 'node/node.exe','node/npm.cmd','node/node_modules/npm','mpv/mpv.exe','openlist/openlist.exe','ffmpeg/ffmpeg.exe','ffmpeg/ffprobe.exe') {
        if (!(Test-Path -LiteralPath $pieces[$required])) { throw "生成换机包需要便携工具：$required" }
    }
    foreach ($name in $pieces.Keys) {
        $source = $pieces[$name]
        if (!(Test-Path -LiteralPath $source)) { continue }
        $destination = Join-Path $runtime $name
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        if ((Get-Item -LiteralPath $source).PSIsContainer) {
            New-Item -ItemType Directory -Path $destination -Force | Out-Null
            & robocopy $source $destination /E /XJ /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "便携工具复制失败：$name" }
        } else {
            $incoming = Get-Item -LiteralPath $source
            $previous = Get-Item -LiteralPath $destination -ErrorAction SilentlyContinue
            if (!$previous -or $previous.Length -ne $incoming.Length -or $previous.LastWriteTimeUtc -ne $incoming.LastWriteTimeUtc) {
                Copy-Item -LiteralPath $source -Destination $destination -Force
            }
        }
    }
    $migration = Join-Path $Repo 'scripts/migration'
    foreach ($file in 'install.ps1','dialogs.ps1','launch.ps1','cloud.mjs') {
        Copy-Item -LiteralPath (Join-Path $migration $file) -Destination (Join-Path $components $file) -Force
    }
    Copy-Item -LiteralPath (Join-Path $migration 'Install.cmd') -Destination (Join-Path $Package 'Install.cmd') -Force
    $profiles = Join-Path $Package '3-凭据/openlist-mounts.json'
    & $NodeExe --no-warnings (Join-Path $migration 'cloud.mjs') capture (Join-Path $Tools 'openlist/data') $Data $profiles | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法导出当前百度和夸克配置' }
    $manifest = [ordered]@{
        version = 1
        repository = 'https://github.com/syiirs/dsh-movie.git'
        revision = $revision
        sourceHash = (Get-FileHash -LiteralPath $sources -Algorithm SHA256).Hash
        dataFile = (Split-Path -Leaf $DataZip)
        dataHash = (Get-FileHash -LiteralPath $DataZip -Algorithm SHA256).Hash
    }
    [IO.File]::WriteAllText((Join-Path $components 'manifest.json'), ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
}
