import fs from 'node:fs';
import path from 'node:path';
import { castFor, castStats } from '../cast.ts';

/**
 * 人员表预热：把 data/net.json 里的片名逐条查 TMDB 并写入 data/credits.json。
 *
 *   node --experimental-strip-types apps/server/src/tools/cast-cli.ts [--force] [--limit N]
 *
 * --force 忽略已有缓存（7 天 TTL 内默认跳过）；--limit 只跑前 N 条，便于小步验证。
 */

import { DATA_DIR as DATA } from './paths.ts';

interface NetEntry {
  dav?: string;
  title?: string;
  year?: number | string;
  kind?: string;
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const limitArg = args.indexOf('--limit');
const limit = limitArg >= 0 ? Number(args[limitArg + 1]) || 0 : 0;

const net: NetEntry[] = JSON.parse(fs.readFileSync(path.join(DATA, 'net.json'), 'utf8'));
const list = limit > 0 ? net.slice(0, limit) : net;

let done = 0;
let withItems = 0;
let failed = 0;
let skipped = 0;
const t0 = Date.now();

for (const it of list) {
  const title = String(it.title || '').trim();
  const dav = String(it.dav || '');
  if (!title) continue;
  const year = Number(it.year) || undefined;
  const kind = it.kind === '电影' ? '电影' : '剧集';

  if (!force) {
    const { getCached } = await import('../cast.ts');
    if (getCached(dav, title, year, kind)) {
      skipped += 1;
      continue;
    }
  }

  const out = await castFor(dav, title, year, kind);
  done += 1;
  if (out.failed) failed += 1;
  else if (out.items.length) withItems += 1;
  console.log(
    `${out.failed ? 'ERR ' : out.items.length ? 'OK  ' : 'MISS'} ${title} (${year || '-'}) -> ${out.items.length} 人`,
  );
}

const stats = castStats();
console.log(
  `[cast] 处理 ${done} 条（命中 ${withItems}，查不到 ${done - withItems - failed}，失败 ${failed}，跳过 ${skipped}），缓存 ${stats.titles} 条 / 有人员 ${stats.withItems} 条，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
);
