# B2 前置：把旧版数据（index.json / netfiles.json / overrides.json / history.json / DSH影视.html）
# 对账成 data/*.json，供新版服务读取；同时打印差异报告。B1 阶段只做占位。
param(
  [string]$Src = 'D:\Others\AI-Skills\openlist',
  [string]$Dst = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Dst) { $Dst = Join-Path (Split-Path -Parent $PSScriptRoot) 'data' }
New-Item -ItemType Directory -Force -Path $Dst | Out-Null

$report = [ordered]@{
  at      = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  src     = $Src
  dst     = $Dst
  inputs  = @{}
  outputs = @{}
  ok      = $false
  notes   = @()
}

function Try-ReadJson([string]$path) {
  try {
    if (-not (Test-Path $path)) { return $null }
    return [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
  } catch { return $null }
}

foreach ($f in 'index.json','netfiles.json','overrides.json','history.json','meta_status.json','tvstatus.json','collections.json') {
  $p = Join-Path $Src $f
  $report.inputs[$f] = [bool](Test-Path $p)
}

# 旧版页面里内嵌的 __DATA__（net/all/hist）是唯一权威快照
$html = Join-Path $Src 'DSH影视.html'
if (Test-Path $html) {
  $raw = [IO.File]::ReadAllText($html, [Text.Encoding]::UTF8)
  $m = [regex]::Match($raw, 'const\s+DATA\s*=\s*')
  if ($m.Success) {
    $i = $m.Index + $m.Length
    $depth = 0; $inStr = $false; $esc = $false; $end = -1
    for ($x = $i; $x -lt $raw.Length; $x++) {
      $c = $raw[$x]
      if ($inStr) {
        if ($esc) { $esc = $false }
        elseif ($c -eq '\') { $esc = $true }
        elseif ($c -eq '"') { $inStr = $false }
        continue
      }
      if ($c -eq '"') { $inStr = $true; continue }
      if ($c -eq '{') { $depth++ }
      elseif ($c -eq '}') { $depth--; if ($depth -eq 0) { $end = $x + 1; break } }
    }
    if ($end -gt $i) {
      $json = $raw.Substring($i, $end - $i)
      $obj = $json | ConvertFrom-Json
      $net = @($obj.net); $all = @($obj.all); $hist = @($obj.hist)
      [IO.File]::WriteAllText((Join-Path $Dst 'net.json'), (ConvertTo-Json @($net) -Depth 8), (New-Object Text.UTF8Encoding $false))
      [IO.File]::WriteAllText((Join-Path $Dst 'all.json'), (ConvertTo-Json @($all) -Depth 8), (New-Object Text.UTF8Encoding $false))
      [IO.File]::WriteAllText((Join-Path $Dst 'hist.json'), (ConvertTo-Json @($hist) -Depth 8), (New-Object Text.UTF8Encoding $false))
      $report.outputs['net'] = $net.Count
      $report.outputs['all'] = $all.Count
      $report.outputs['hist'] = $hist.Count
      $report.ok = ($net.Count -gt 0)
      $report.notes += "从 DSH影视.html 提取 __DATA__（net=$($net.Count) all=$($all.Count) hist=$($hist.Count)）"
    } else {
      $report.notes += '未能定位 __DATA__ 结尾（花括号不配对）'
    }
  } else {
    $report.notes += 'DSH影视.html 里没有 const DATA'
  }
} else {
  # DSH影视.html 已删除：沿用 data 目录里上一次的快照，保证 build 闸门可过
  $report.notes += "找不到 $html"
  foreach ($n in 'net','all','hist') {
    $dp = Join-Path $Dst "$n.json"
    if (Test-Path $dp) {
      $arr = (Get-Content $dp -Raw -Encoding UTF8 | ConvertFrom-Json)
      $cnt = if ($arr -is [Array]) { $arr.Length } elseif ($null -eq $arr) { 0 } else { 1 }
      $report.outputs[$n] = $cnt
      $report.notes += "沿用已有 $n.json（$cnt 条）"
    }
  }
  if ($report.outputs['net'] -gt 0) { $report.ok = $true }
}

# C 阶段：把 meta_status / fixes 也带过去，迁移时兜底 status/ep_total/kind
$skillDir = Join-Path $PSScriptRoot '..\data'
# overrides.json 不在此列：自 A 批起 data\overrides.json 是唯一事实来源，
# 技能目录那份只是它由 db/store.ts 写出的镜像，反向抄回来会让镜像变成上游。
foreach ($f in 'meta_status.json','fixes.json') {
  $p = Join-Path $Src $f
  if (-not (Test-Path $p)) { $p = Join-Path $skillDir $f }
  if (-not (Test-Path $p)) { continue }
  $o = Try-ReadJson $p
  if ($null -eq $o) { $report.notes += "解析失败：$f"; continue }
  [IO.File]::WriteAllText((Join-Path $Dst $f), (ConvertTo-Json $o -Depth 10), (New-Object Text.UTF8Encoding $false))
  $report.outputs[$f] = ($o.PSObject.Properties.Name.Count)
}

[IO.File]::WriteAllText((Join-Path $Dst '_reconcile.json'), (ConvertTo-Json $report -Depth 6), (New-Object Text.UTF8Encoding $false))
Write-Host ("对账完成: net={0} all={1} hist={2}" -f $report.outputs['net'], $report.outputs['all'], $report.outputs['hist'])
