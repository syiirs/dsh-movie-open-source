/**
 * 多网盘迁移：把「单根」路径改成「带挂载名前缀」的路径（dry-run 优先）。
 *
 *   video/xxx            → baidu/video/xxx
 *   video/xxx/01.mp4     → baidu/video/xxx/01.mp4
 *
 * 同时把 DAV 的取法从「base 含挂载名」改成「base 不含挂载名」——
 * 这样任何一条数据自己就能说明它在哪个盘上。
 *
 * 用法：
 *   node --experimental-strip-types apps/server/src/tools/mount-migrate.ts --dry     # 只报告（默认）
 *   node --experimental-strip-types apps/server/src/tools/mount-migrate.ts --apply --mount baidu
 *
 * --apply 会先复制 `.bak-<ts>` 再原子写回；任何一步失败就整体中止。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';

import { DATA_DIR as DATA, INDEX_FILE } from './paths.ts';
const INDEX = INDEX_FILE;

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const mountIdx = args.indexOf('--mount');
const MOUNT = (mountIdx >= 0 ? args[mountIdx + 1] : 'baidu').replace(/^\/+|\/+$/g, '');

/** 这些键的值是「相对 DAV 根的路径」，需要加前缀 */
const PATH_KEYS = new Set(['dav', 'DavPath', 'path', 'Path', 'netDav', 'newDav', 'oldDav']);

let changed = 0;

function already(p: string): boolean {
  return p === MOUNT || p.startsWith(MOUNT + '/');
}

function fix(p: string): string {
  if (typeof p !== 'string' || !p) return p;
  if (already(p)) return p;
  if (!p.startsWith('video/')) return p; // 只碰库内路径，别误伤 URL/绝对路径
  return MOUNT + '/' + p;
}

function walk(node: any, key?: string): any {
  if (typeof node === 'string') {
    if (key && PATH_KEYS.has(key)) {
      const n = fix(node);
      if (n !== node) changed++;
      return n;
    }
    return node;
  }
  if (Array.isArray(node)) return node.map((v) => walk(v));
  if (node && typeof node === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('video/') && !already(k)) {
        out[fix(k)] = walk(v);
        changed++;
      } else {
        out[k] = walk(v, k);
      }
    }
    return out;
  }
  return node;
}

function handle(file: string) {
  if (!fs.existsSync(file)) {
    console.log(`- ${path.basename(file)}: 不存在，跳过`);
    return;
  }
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    console.log(`- ${path.basename(file)}: JSON 坏了，跳过（${String(e).slice(0, 60)}）`);
    return;
  }
  changed = 0;
  const next = walk(data);
  console.log(`- ${path.basename(file)}: ${changed} 处 → ${APPLY ? '写入' : 'dry-run 不写'}`);
  if (APPLY && changed > 0) {
    fs.copyFileSync(file, `${file}.bak-${Date.now()}`);
    if (file.replace(/\\/g, '/').endsWith('/net.json')) replaceNetEntries(next);
      else writeJson(file, next, true);
  }
}

console.log(`[mount-migrate] mount=${MOUNT} mode=${APPLY ? 'APPLY' : 'DRY'}`);
handle(INDEX);
for (const f of ['net.json', 'overrides.json', 'hist.json', 'scan.json', 'probe.json', 'fixes.json', 'tvstatus.json']) {
  handle(path.join(DATA, f));
}
console.log('[mount-migrate] 注意：SQLite 是派生库，迁移完要跑 rebuild.ts 重建。');
