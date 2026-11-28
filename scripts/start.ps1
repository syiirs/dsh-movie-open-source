# 生产启动：缺产物先构建，然后 node 直接跑 TS（Node 26 类型剥离）
param([int]$Port, [switch]$NoBuild)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dataDir = if ($env:DSH_DATA_DIR) { $env:DSH_DATA_DIR } elseif ($env:DSH_DATA) { $env:DSH_DATA } else { Join-Path $root 'data' }
$values = $null
try { $values = (Get-Content -LiteralPath (Join-Path $dataDir 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json).values } catch {}
$node = if ($env:DSH_NODE) { $env:DSH_NODE } elseif ($values.nodePath) { [string]$values.nodePath } else { 'D:\Others\AI-Skills\node\node.exe' }
$dist = Join-Path $root 'apps/web/dist/index.html'

if (-not (Test-Path $dist) -and -not $NoBuild) {
  Write-Host 'dist 不存在，先构建…' -ForegroundColor Yellow
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts/build.ps1')
}

if ($PSBoundParameters.ContainsKey('Port')) { $env:PORT = "$Port" }
$effectivePort = if ($env:PORT) { $env:PORT } elseif ($values.serverPort) { $values.serverPort } else { 5288 }
Write-Host "http://127.0.0.1:$effectivePort/" -ForegroundColor Green
& $node '--experimental-strip-types' 'apps/server/src/index.ts'
