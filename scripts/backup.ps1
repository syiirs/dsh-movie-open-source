param(
  [string]$DataDir   = 'D:\Others\AI-Skills\dsh-movie\data',
  [string]$OutDir    = 'D:\Others\AI-Skills\dsh-movie\backups',
  [int]   $Keep      = 14,
  [string] $IndexFile = (Join-Path $PSScriptRoot '..\data\index.json'),
  [string] $NodeExe   = 'D:\Others\AI-Skills\node\node.exe',
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
function Say($m) { if (-not $Quiet) { Write-Host $m } }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dbPath = Join-Path $DataDir 'dsh-movie.db'
if (-not (Test-Path $dbPath)) { throw "找不到数据库：$dbPath" }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$tmpDb = Join-Path $env:TEMP "dsh-snap-$stamp.db"
$snapOk = $false
# 用 node:sqlite 的 VACUUM INTO 生成一致性快照（不需要停服务）
# 源库完整性护栏：源 db 小于 1 MB 视为异常，直接中止（防止误删/空库打包）
$srcDb = Join-Path $DataDir 'dsh-movie.db'
if (-not (Test-Path $srcDb)) { throw "源库不存在：$srcDb" }
$srcSize = (Get-Item $srcDb).Length
if ($srcSize -lt 1MB) { throw ("源库异常（" + [math]::Round($srcSize/1KB,1) + " KB），已中止备份") }

$snapJs = @"
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
for (const p of process.argv.slice(3)) { try { fs.unlinkSync(p); } catch {} }
const db = new DatabaseSync(process.argv[2]);
db.exec("VACUUM INTO '" + process.argv[3].replace(/\\/g, '/') + "'");
db.close();
"@
$snapFile = Join-Path $env:TEMP "dsh-snap-$stamp.cjs"
[IO.File]::WriteAllText($snapFile, $snapJs, (New-Object Text.UTF8Encoding $false))
# 用 node 直接执行（VACUUM INTO 目标不能存在）
$node = $NodeExe
& $node $snapFile $dbPath $tmpDb 2>$null
if (Test-Path $tmpDb) { $snapOk = $true; Say ("快照: " + [math]::Round((Get-Item $tmpDb).Length / 1MB, 1) + ' MB') }
else { Say 'VACUUM INTO 失败，退回直接复制'; Copy-Item $dbPath $tmpDb -Force; $snapOk = $true }

# 打包：快照库 + 数据 json + 探测/字幕元数据（不含 thumbs、covers，体积太大）
$zip = Join-Path $OutDir "dsh-backup-$stamp.zip"
$stage = Join-Path $env:TEMP "dsh-stage-$stamp"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item $tmpDb (Join-Path $stage 'dsh-movie.db') -Force
foreach ($f in @('net.json', 'all.json', 'hist.json', '_reconcile.json', 'probe.json', 'intro.json', 'fixes.json', 'meta_status.json', 'tvstatus.json', 'overrides.json',
    'parts-meta.json', 'tmdb-lookup.json', 'movie-collections.json', 'catalog-score-sources.json', 'credits.json')) {
  $src = Join-Path $DataDir $f
  if (Test-Path $src) { Copy-Item $src (Join-Path $stage $f) -Force }
}
# 索引不在 data\ 而在技能目录：它是片名 → dav 的权威映射，丢了只能手搓
$idx = $IndexFile
if (-not (Test-Path $idx)) { throw "找不到索引：$idx（这是权威数据，缺了不备份）" }
Copy-Item $idx (Join-Path $stage 'index.json') -Force
Say ("索引: " + ((Get-Content $idx -Raw -Encoding UTF8 | ConvertFrom-Json).Count) + " 条")
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal -Force

# 备份后校验：包能不能打开、库是否完整、权威文件是否都在（体积对不代表内容对）
$chk = @"
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const zipless = process.argv[2];
const db = new DatabaseSync(zipless);
const ic = db.prepare('PRAGMA integrity_check').get();
const n = db.prepare('SELECT COUNT(*) c FROM titles').get().c;
db.close();
const files = ['index.json','net.json','all.json','overrides.json'].filter(f => fs.existsSync(require('path').join(process.argv[3], f)));
console.log(JSON.stringify({ integrity: ic.integrity_check, titles: n, files }));
"@
$chkFile = Join-Path $env:TEMP "dsh-chk-$stamp.cjs"
[IO.File]::WriteAllText($chkFile, $chk, (New-Object Text.UTF8Encoding $false))
$chkOut = & $node $chkFile (Join-Path $stage 'dsh-movie.db') $stage 2>$null
Remove-Item $chkFile -Force -ErrorAction SilentlyContinue
$info = $null
try { $info = $chkOut | ConvertFrom-Json } catch {}
if (-not $info -or $info.integrity -ne 'ok' -or [int]$info.titles -le 0 -or $info.files.Count -lt 4) {
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $tmpDb -Force -ErrorAction SilentlyContinue
  throw ("备份校验失败（" + ($chkOut -join ' ') + "），已丢弃本次 zip，保留上一份")
}
Say ("校验: integrity=" + $info.integrity + " titles=" + $info.titles + " files=" + ($info.files -join ','))

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $tmpDb, $snapFile -Force -ErrorAction SilentlyContinue
Say ("备份: " + $zip + "  (" + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB)')

# 轮转
$old = Get-ChildItem $OutDir -Filter 'dsh-backup-*.zip' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
foreach ($o in $old) { Remove-Item $o.FullName -Force; Say ("清理旧备份: " + $o.Name) }
Say ("保留最近 " + [math]::Min($Keep, (Get-ChildItem $OutDir -Filter 'dsh-backup-*.zip').Count) + " 份")
