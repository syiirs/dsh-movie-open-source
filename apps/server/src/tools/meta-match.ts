/**
 * 批量补元数据 CLI（只负责 IO，取值一律走 fill-meta.ts）。
 *
 *   node --experimental-strip-types apps/server/src/tools/meta-match.ts [--all | --dav=前缀] [--force] [--apply]
 *
 * 默认 dry-run；--force 连已有封面的条目也重新匹配（用于修评分/题材/简介这类后加的字段）。
 * 写 data/overrides.json，随后需要跑 rebuild.ts 才会进库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { fillMeta, findExactMovie, numberedMovieParts, releaseYearFromPart, singleMovieFileIdentity, titleVariants } from './fill-meta.ts';

import { DATA_DIR as DATA, INDEX_FILE } from './paths.ts';
const INDEX = INDEX_FILE;
const ARGS = process.argv.slice(2);
const APPLY = ARGS.includes('--apply');
const ALL = ARGS.includes('--all');
const FORCE = ARGS.includes('--force');
const PREFIX = (ARGS.find((a) => a.startsWith('--dav=')) || '').slice(6);
/** 只补「字段不全」的条目（已有 genres/overview 的跳过）——避免整库重刷触发 TMDB 熔断 */
const MISSING = ARGS.includes('--missing');
/** 每条之间的间隔（毫秒），默认 250；TMDB 连续失败会熔断 5 分钟 */
const SLEEP = Number((ARGS.find((a) => a.startsWith('--sleep=')) || '').slice(8)) || 250;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const readJsonFile = (f: string, d: any = null) => {
  const p = path.isAbsolute(f) ? f : path.join(DATA, f);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) : d;
};

const idxRaw = readJsonFile(INDEX, []);
const idx: any[] = Array.isArray(idxRaw) ? idxRaw : idxRaw.items || [];
const ovr: Record<string, any> = readJsonFile('overrides.json', {}) || {};
const net: any[] = readJsonFile('net.json', []) || [];

const targets = idx.filter((it) => {
  const dav = String(it.DavPath || '');
  if (!dav) return false;
  if (PREFIX) return dav.startsWith(PREFIX);
  return ALL;
});
if (!targets.length) {
  console.log('[meta] 没有要处理的目标（--all 或 --dav=前缀）');
  process.exit(0);
}

let ok = 0;
let changed = 0;
const report: string[] = [];
for (const it of targets) {
  const dav = String(it.DavPath || '');
  const cur = ovr[dav] || {};
  if (!FORCE && cur.cover && String(cur.cover).trim()) continue;
  if (MISSING) {
    const hasGenres = Array.isArray(cur.genres) && cur.genres.length > 0;
    const hasOv = !!(cur.overview && String(cur.overview).trim());
    const hasScore = Number(cur.score) > 0;
    if (hasGenres && hasOv && hasScore) continue;
  }
  const title = String(it.Title || '').trim();
  if (!title) continue;
  const item = net.find(n => n.dav === dav);
  const first = numberedMovieParts(item?.groups).find(group => Number(group.no) === 1);
  const netKind = item?.kind as string | undefined;
  const kind = netKind || String(it.Kind || '') || '剧集';
  const source = kind === '电影' ? singleMovieFileIdentity(item?.files) : null;
  const input = {
    title: source?.title || title,
    year: source?.year || Number(it.Year) || undefined,
    kind,
    cur,
  };
  let res = null;
  if (first) {
    const year = releaseYearFromPart(first) || input.year;
    for (const name of titleVariants(title)) {
      const hit = await findExactMovie(name, year);
      if (!hit) continue;
      // 修正异类匹配时不沿用短剧的概况和集数。
      res = await fillMeta({ title: name, year, kind: '电影', hit, cur: netKind === '电影' ? cur : undefined });
      if (res) break;
    }
    if (res) res.patch = { ...cur, ...res.patch };
  } else {
    res = await fillMeta(input);
  }
  if (!res && !first) {
    await sleep(3000);
    res = await fillMeta(input);
  }
  await sleep(SLEEP);
  if (!res) {
    report.push(`  [miss] ${title}：TMDB 未命中`);
    continue;
  }
  ok++;
  report.push(`  [ok] ${title} → ${res.hit.name} (${res.hit.year || '?'})`);
  if (APPLY) {
    ovr[dav] = res.patch;
    changed++;
  }
}

for (const line of report) console.log(line);
console.log(`[meta] ${ok} 命中 / ${targets.length} 目标${APPLY ? `，已写 ${changed} 条` : '（dry-run）'}`);
if (APPLY && changed) {
  writeJson(path.join(DATA, 'overrides.json'), ovr, true);
  console.log('[meta] 已写 overrides.json；下一步跑 rebuild.ts');
}
