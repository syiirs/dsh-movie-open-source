# 本地/子 agent 起服务：指定端口 + 夹具数据，绝不碰 5288 与真实 data\
# 用法：
#   powershell -File scripts\dev-serve.ps1 -Port 5301
#   powershell -File scripts\dev-serve.ps1 -Port 5302 -RealData      # 谨慎：读真实 data\
param(
  [int]$Port = 5301,
  [string]$DataDir = '',
  [string]$IndexFile = '',
  [string]$Root = '',
  [switch]$NoBuild,
  [switch]$RealData
)
$ErrorActionPreference = 'Stop'
$repo = if ($Root) { $Root } else { Split-Path -Parent $PSScriptRoot }
$node = if ($env:DSH_NODE) { $env:DSH_NODE } elseif (Test-Path 'D:\Others\AI-Skills\node\node.exe') { 'D:\Others\AI-Skills\node\node.exe' } else { (Get-Command node -ErrorAction Stop).Source }

if ($Port -eq 5288) { throw '5288 是生产端口，子 agent 不得占用；换 5301+ 的端口' }
$busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if ($busy) { throw "端口 $Port 已被占用（PID $($busy[0].OwningProcess)），换个端口" }

if ($RealData) {
  $env:DSH_DATA_DIR = Join-Path $repo 'data'
  $env:DSH_INDEX = (Join-Path $repo 'data/index.json')
  Write-Host '!! 使用真实数据（只读验证可以，禁止在这里做写操作）' -ForegroundColor Yellow
} else {
  $dd = if ($DataDir) { $DataDir } else { Join-Path $repo 'fixtures\data' }
  if (-not (Test-Path (Join-Path $dd 'net.json'))) {
    Write-Host '夹具不存在，先生成…' -ForegroundColor Yellow
    & $node (Join-Path $repo 'scripts\make-fixture.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'make-fixture 失败' }
  }
  $env:DSH_DATA_DIR = $dd
  $env:DSH_INDEX = if ($IndexFile) { $IndexFile } else { Join-Path $repo 'fixtures\index.json' }
}

$env:DSH_ROOT = $repo
$env:DSH_LOG_DIR = Join-Path $repo 'logs-dev'
$env:DSH_DB = Join-Path $env:DSH_DATA_DIR 'dsh-movie.db'
$env:PORT = "$Port"
$env:HOST = '127.0.0.1'
New-Item -ItemType Directory -Force -Path $env:DSH_LOG_DIR | Out-Null

$dist = Join-Path $repo 'apps\web\dist\index.html'
if (-not (Test-Path $dist) -and -not $NoBuild) {
  Write-Host 'dist 不存在，先构建前端…' -ForegroundColor Yellow
  Push-Location (Join-Path $repo 'apps/web')
  try { & $node (Join-Path $repo 'node_modules/vite/bin/vite.js') build } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw 'vite build 失败' }
}

Write-Host ''
Write-Host "  端口     http://127.0.0.1:$Port/" -ForegroundColor Green
Write-Host "  数据     $env:DSH_DATA_DIR"
Write-Host "  索引     $env:DSH_INDEX"
Write-Host "  日志     $env:DSH_LOG_DIR"
Write-Host ''
Set-Location $repo
& $node '--experimental-strip-types' 'apps/server/src/index.ts'
