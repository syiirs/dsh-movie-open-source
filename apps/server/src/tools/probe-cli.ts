/**
 * P1：ffprobe 入库（远程 WebDAV 探测）
 * 用法：node --experimental-strip-types --no-warnings apps/server/src/tools/probe-cli.ts [--limit N] [--conc K] [--all]
 * 产物：data/probe.json  { "<相对路径>": { w,h,fps,vc,ac[],dur,br,hdr,at } | { err } }
 * 断点续跑：已探测成功的路径直接跳过。
 */
import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import path from 'node:path';
import { getDb, DATA_DIR } from '../db/index.ts';
import { probeOne, type Probe } from './probe-one.ts';

const OUT = path.join(DATA_DIR, 'probe.json');

const args = process.argv.slice(2);
const num = (k: string, d: number) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : d;
};
const LIMIT = num('--limit', 0);
const CONC = Math.max(1, num('--conc', 3));
const ALL = args.includes('--all');
/** B4：只探测某一条网盘条目（refresh 成功后的新片）；支持 --dav=X 与 --dav X 两种写法 */
const ONLY_DAV = (() => {
  const eq = args.find((a) => a.startsWith('--dav='));
  if (eq) return eq.slice('--dav='.length);
  const i = args.indexOf('--dav');
  return i >= 0 ? String(args[i + 1] || '') : '';
})();

const load = (): Record<string, Probe> => {
  try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return {}; }
};
const save = (m: Record<string, Probe>) => writeJson(OUT, m);

async function main() {
  const db = getDb();
  const rows = (ONLY_DAV
    ? db.prepare("SELECT DISTINCT p FROM files WHERE dav = ? AND p IS NOT NULL AND p <> ''").all(ONLY_DAV)
    : db.prepare("SELECT DISTINCT p FROM files WHERE p IS NOT NULL AND p <> ''").all()) as any[];
  const allPaths = rows.map((r) => String(r.p));
  const done = load();
  let todo = allPaths.filter((p) => !done[p]?.w);
  if (!ALL) todo = allPaths.filter((p) => !done[p]);
  if (LIMIT > 0) todo = todo.slice(0, LIMIT);
  console.log(`[probe]${ONLY_DAV ? ' dav=' + ONLY_DAV : ''} total=${allPaths.length} done=${allPaths.length - todo.length} todo=${todo.length} conc=${CONC}`);
  let i = 0; let ok = 0; let fail = 0;
  const t0 = Date.now();
  async function worker() {
    for (;;) {
      const idx = i++;
      if (idx >= todo.length) return;
      const p = todo[idx];
      const r = await probeOne(p);
      done[p] = r;
      if (r.w) ok++; else fail++;
      if ((ok + fail) % 10 === 0) {
        save(done);
        const sec = ((Date.now() - t0) / 1000).toFixed(0);
        console.log(`[probe] ${ok + fail}/${todo.length} ok=${ok} fail=${fail} ${sec}s`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  save(done);
  console.log(`[probe] DONE ok=${ok} fail=${fail} saved=${OUT}`);
}

main().catch((e) => { console.error('[probe] FATAL', e); process.exit(1); });
