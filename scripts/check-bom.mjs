/**
 * 检查所有 .ps1 是否带 UTF-8 BOM。
 *
 * 为什么需要：PowerShell 5.1 读无 BOM 的 UTF-8 会按 ANSI（GBK）解码，中文变乱码，
 * 甚至报 `UnexpectedToken` —— 2026-11-07 的 backup.ps1 事故就是这么来的。
 * 用法：node scripts/check-bom.mjs   （退出码 1 = 有文件不合格）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.git', 'dist', 'backups', '.univer']);

/** @returns {string[]} */
function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') && ent.name !== '.github') continue;
    if (SKIP.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else if (ent.name.toLowerCase().endsWith('.ps1')) out.push(p);
  }
  return out;
}

const bad = [];
for (const file of walk(ROOT)) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(3);
  fs.readSync(fd, buf, 0, 3, 0);
  fs.closeSync(fd);
  const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  if (!hasBom) bad.push(path.relative(ROOT, file).replace(/\\/g, '/'));
}

if (bad.length) {
  console.error(`[check-bom] ${bad.length} 个 .ps1 缺少 UTF-8 BOM（PowerShell 5.1 会把中文读成乱码）：`);
  for (const f of bad) console.error('  - ' + f);
  console.error('[check-bom] 修复：把文件按 UTF-8 带 BOM 重写（[IO.File]::WriteAllText($p,$t,(New-Object Text.UTF8Encoding $true))）');
  process.exit(1);
}
console.log('[check-bom] OK：所有 .ps1 均带 UTF-8 BOM');
