# 构建 + 五道闸门（gate 1 typecheck → gate 2 reconcile → gate 3 migrate → gate 4 vitest → gate 5 vite build）
# -SkipReconcile 会一并跳过 gate 2/3/4（只留 typecheck + 打包）
param([switch]$SkipReconcile)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# node 解析顺序：$env:DSH_NODE → 本机固定路径 → PATH（CI / 别的机器也能跑）
$node = if ($env:DSH_NODE) { $env:DSH_NODE }
        elseif (Test-Path 'D:\Others\AI-Skills\node\node.exe') { 'D:\Others\AI-Skills\node\node.exe' }
        else { (Get-Command node -ErrorAction Stop).Source }

Push-Location $root
try {
  Write-Host '== gate 1: typecheck ==' -ForegroundColor Cyan
  & $node 'node_modules/typescript/bin/tsc' -p packages/shared/tsconfig.json --noEmit
  if ($LASTEXITCODE -ne 0) { throw 'shared typecheck failed' }
  & $node 'node_modules/typescript/bin/tsc' -p apps/server/tsconfig.json --noEmit
  if ($LASTEXITCODE -ne 0) { throw 'server typecheck failed' }
  & $node 'node_modules/vue-tsc/bin/vue-tsc.js' -p apps/web/tsconfig.json --noEmit
  if ($LASTEXITCODE -ne 0) { throw 'web typecheck failed' }

  if (-not $SkipReconcile) {
    Write-Host '== gate 2: reconcile ==' -ForegroundColor Cyan
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts/reconcile.ps1')

    Write-Host '== gate 3: migrate (json -> sqlite) ==' -ForegroundColor Cyan
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts/migrate.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'migrate failed' }

    Write-Host '== gate 4: vitest (db/search/rename/reconcile) ==' -ForegroundColor Cyan
    & $node (Join-Path $root 'node_modules/vitest/vitest.mjs') run
    if ($LASTEXITCODE -ne 0) { throw 'vitest failed' }
  }

  Write-Host '== gate 5: build singlefile ==' -ForegroundColor Cyan
  Push-Location (Join-Path $root 'apps/web')
  try {
    & $node (Join-Path $root 'node_modules/vite/bin/vite.js') build
    if ($LASTEXITCODE -ne 0) { throw 'vite build failed' }
  } finally { Pop-Location }

  $out = Join-Path $root 'apps/web/dist/index.html'
  $kb = [math]::Round((Get-Item $out).Length / 1KB, 1)
  Write-Host "OK  $out  ($kb KB)" -ForegroundColor Green
} finally { Pop-Location }
