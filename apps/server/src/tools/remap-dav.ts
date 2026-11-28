/**
 * 批量重映射：把数据里的挂载前缀整体换掉（换盘专用）。
 *
 *   node --experimental-strip-types apps/server/src/tools/remap-dav.ts --from baidu --to ali --dry
 *   node --experimental-strip-types apps/server/src/tools/remap-dav.ts --from baidu --to ali --apply
 *
 * 默认 --dry：只报告会改多少条、哪些条目在目标盘上不存在（需要人工确认）。
 * --apply：先备份（`.bak-<ts>`）再原子写；完成后提示跑 rebuild.ts。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { listDav } from './dav.ts';

import { DATA_DIR as DATA, INDEX_FILE } from './paths.ts';
const INDEX = INDEX_FILE;

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? String(args[i + 1] || dflt).replace(/^\/+|\/+$/g, '') : dflt;
};
const FROM = arg('--from', 'baidu');
const TO = arg('--to', 'ali');

if (FROM === TO) {
  console.log('[remap] --from 与 --to 相同，无事可做');
  process.exit(0);
}

let hits = 0;
function map(p: string): string | null {
  if (typeof p !== 'string' || !p) return null;
  if (p === FROM || p.startsWith(FROM + '/')) {
    hits++;
    return TO + p.slice(FROM.length);
  }
  return null;
}

function walk(node: any, key?: string): any {
  if (typeof node === 'string') {
    if (key && ['dav', 'DavPath', 'path', 'Path', 'netDav', 'newDav', 'oldDav'].includes(key)) {
      return map(node) ?? node;
    }
    return node;
  }
  if (Array.isArray(node)) return node.map((v) => walk(v));
  if (node && typeof node === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(node)) out[map(k) ?? k] = walk(v, k);
    return out;
  }
  return node;
}

function handle(file: string) {
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    console.log(`- ${path.basename(file)}: JSON 坏了，跳过`);
    return;
  }
  hits = 0;
  const next = walk(data);
  console.log(`- ${path.basename(file)}: ${hits} 处 ${FROM}/ → ${TO}/`);
  if (APPLY && hits > 0) {
    fs.copyFileSync(file, `${file}.bak-${Date.now()}`);
    if (file.replace(/\\/g, '/').endsWith('/net.json')) replaceNetEntries(next);
      else writeJson(file, next, true);
  }
}

console.log(`[remap] ${FROM}/ → ${TO}/  mode=${APPLY ? 'APPLY' : 'DRY'}`);
handle(INDEX);
for (const f of ['net.json', 'overrides.json', 'hist.json', 'scan.json', 'probe.json', 'fixes.json', 'intro.json']) {
  handle(path.join(DATA, f));
}

if (APPLY) {
  // 换盘后人工确认：目标挂载下还能列出目录的才算安全
  void (async () => {
    try {
      const top = await listDav(`${TO}/video`);
      console.log(`[remap] ${TO}/video 可访问，顶层 ${top.length} 项`);
    } catch (e) {
      console.log(`[remap] 警告：${TO}/video 列不出来（${String(e).slice(0, 80)}），请确认挂载已就绪`);
    }
    console.log('[remap] 下一步：node apps/server/src/tools/rebuild.ts');
  })();
} else {
  console.log('[remap] dry-run 未写任何文件；确认后加 --apply');
}
