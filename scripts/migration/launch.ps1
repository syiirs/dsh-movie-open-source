param([ValidateSet('Site','Play','OpenList','Launch','Background')][string]$Action = 'Site', [string]$Uri)
$ErrorActionPreference = 'Stop'
$runtime = $PSScriptRoot
$base = Split-Path -Parent (Split-Path -Parent $runtime)
$repo = Join-Path $base 'dsh-movie'
$env:DSH_ROOT = $repo
$env:DSH_DATA_DIR = Join-Path $repo 'data'
$env:DSH_DB = Join-Path $env:DSH_DATA_DIR 'dsh-movie.db'
$env:DSH_INDEX = Join-Path $env:DSH_DATA_DIR 'index.json'
$env:DSH_NODE = Join-Path $runtime 'node/node.exe'
$env:DSH_OPENLIST = Join-Path $runtime 'openlist'
$env:COVERS_DIR = $env:DSH_OPENLIST
$env:BAIDU_SKILL_DIR = Join-Path $runtime 'local-config'
$env:SKILL_DIR = $env:BAIDU_SKILL_DIR
$env:TMDB_KEY_FILE = Join-Path $env:SKILL_DIR 'tmdb_key.txt'
$env:DSH_LOG_DIR = Join-Path $repo 'logs'
$settings = (Get-Content -LiteralPath (Join-Path $env:DSH_DATA_DIR 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json).values
$env:HOST = '127.0.0.1'
$env:PORT = [string]$settings.serverPort
if ($Action -in @('Launch','Background')) {
    foreach ($service in @(@('OpenList',$settings.openlistPort), @('Site',$settings.serverPort))) {
        if (!(Get-NetTCPConnection -State Listen -LocalPort $service[1] -ErrorAction SilentlyContinue)) {
            Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -WorkingDirectory $base -ArgumentList @(
                '-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"'),'-Action',$service[0])
        }
    }
    if ($Action -eq 'Launch') {
        Start-Sleep -Seconds 2
        Start-Process -FilePath "http://127.0.0.1:$($settings.serverPort)/"
    }
    exit 0
}
if ($Action -eq 'OpenList') {
    Set-Location -LiteralPath $env:DSH_OPENLIST
    & (Join-Path $env:DSH_OPENLIST 'openlist.exe') server --data (Join-Path $env:DSH_OPENLIST 'data')
    exit $LASTEXITCODE
}
Set-Location -LiteralPath $repo
if ($Action -eq 'Play') {
    if ($Uri -notmatch '^mpvplay://') { throw '无效的播放链接' }
    & $env:DSH_NODE --experimental-strip-types --no-warnings 'apps/server/src/tools/play-cli.ts' $Uri
} else {
    & $env:DSH_NODE --experimental-strip-types --no-warnings 'apps/server/src/index.ts'
}
exit $LASTEXITCODE
