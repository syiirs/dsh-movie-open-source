# requires -Version 5.1
# 迁移 data/*.json -> SQLite（data/dsh-movie.db），幂等，全量重建
$ErrorActionPreference = 'Stop'
$env:Path = 'D:\Others\AI-Skills\node;' + $env:Path

$root = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $root 'apps\server\src\db\migrate-cli.ts'

Write-Host '--- migrate ---' -ForegroundColor Cyan
& node --experimental-strip-types --no-warnings $cli
if ($LASTEXITCODE -ne 0) { throw "migrate failed: $LASTEXITCODE" }
