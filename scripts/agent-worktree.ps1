# 给子 agent 开一个隔离工作树：独立分支 + 独立端口 + 夹具数据
# 用法：
#   powershell -File scripts\agent-worktree.ps1 -Name fe-theme
#   powershell -File scripts\agent-worktree.ps1 -Name api-validate -Port 5307
#   powershell -File scripts\agent-worktree.ps1 -Name fe-theme -Remove
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [int]$Port = 0,
  [string]$Dir = '',
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$wt = if ($Dir) { $Dir } else { Join-Path (Split-Path -Parent $repo) "dsh-movie-$Name" }
$branch = "agent/$Name"

if ($Remove) {
  git -C $repo worktree remove --force $wt 2>$null
  git -C $repo branch -D $branch 2>$null
  Write-Host "已移除工作树 $wt（分支 $branch 一并删除）" -ForegroundColor Yellow
  exit 0
}

if (Test-Path $wt) { throw "目录已存在：$wt（换 -Name，或先 -Remove）" }
if ((git -C $repo branch --list $branch)) { throw "分支已存在：$branch" }

git -C $repo worktree add $wt -b $branch | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'git worktree add 失败' }

# 端口：没指定就按名字散列到 5301..5340
if ($Port -le 0) {
  $sum = 0
  foreach ($ch in $Name.ToCharArray()) { $sum = ($sum * 31 + [int]$ch) % 40 }
  $Port = 5301 + $sum
}

$node = if ($env:DSH_NODE) { $env:DSH_NODE } elseif (Test-Path 'D:\Others\AI-Skills\node\node.exe') { 'D:\Others\AI-Skills\node\node.exe' } else { 'node' }

Write-Host ''
Write-Host "  工作树   $wt" -ForegroundColor Green
Write-Host "  分支     $branch" -ForegroundColor Green
Write-Host "  端口     $Port" -ForegroundColor Green
Write-Host ''
Write-Host '  进入后这样起服务（夹具数据，不碰 5288）：' -ForegroundColor Cyan
Write-Host "    cd `"$wt`""
Write-Host "    powershell -File scripts\dev-serve.ps1 -Port $Port"
Write-Host ''
Write-Host '  提交纪律：只提交到上面的分支；合入由统筹方在主干 rebase 完成。' -ForegroundColor Cyan
Write-Host "  改完自检：`"$node`" scripts\check.mjs  （typecheck + vitest + build:web）" -ForegroundColor Cyan
