/**
 * A2: 元数据合并 —— 以 A1 的扫盘结果为准计算结构，再把索引/overrides/fixes/元数据缓存/TMDB/probe 合并进来，
 * 产出与旧 gen3 完全同 schema 的 data/net.json（供 migrate 使用）以及 data/titles.jsonl（可读快照）。
 *
 * 用法：
 *   node --experimental-strip-types --no-warnings apps/server/src/tools/enrich-cli.ts
 *   ... --verify   # 与现有 net.json 比较，报告字段变化
 */

import fs from 'node:fs';
import path from 'node:path';
import type { PartGroup } from './group.ts';
import { writeText } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR as D, INDEX_FILE } from './paths.ts';

// 数据目录只从 paths.ts 取（DSH_DATA_DIR / DSH_DATA / DSH_ROOT 可覆盖），不自己拼 cwd
function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T;
  } catch {
    return fallback;
  }
}

interface ScannedFile {
  n: string;
  s: number;
  ep: number;
  p: string;
  sea: number;
}
interface ScannedItem {
  dav: string;
  title: string;
  files: ScannedFile[];
  movies: ScannedFile[];
  specials: ScannedFile[];
  groups: PartGroup[];
}
interface NetItem {
  [k: string]: any;
}

const tagOrder = ['4K', 'HDR', '60fps'];

function probeTags(dav: string, files: { n: string; p: string }[], probe: Record<string, any>): string[] {
  const tags = new Set<string>();
  for (const f of files) {
    const keys = [f.p, f.n, `${dav}/${f.n}`];
    let hit: any = null;
    for (const k of keys) {
      if (probe[k]) {
        hit = probe[k];
        break;
      }
    }
    if (!hit || hit.err) continue;
    if (Number(hit.w) >= 3800) tags.add('4K');
    if (hit.hdr) tags.add('HDR');
    if (Number(hit.fps) >= 59) tags.add('60fps');
  }
  return tagOrder.filter((t) => tags.has(t));
}

function statusFromTv(st: string | undefined): string {
  const s = String(st || '');
  if (/Ended|Canceled/i.test(s)) return '已完结';
  if (/Returning|Production|Planned|Rumored|Pilot/i.test(s)) return '更新中';
  return '';
}

function baseName(title: string): string {
  return title
    .replace(/[（(]\s*((19|20)\d{2})\s*[)）]/g, '')
    .replace(/第\s*[0-9一二三四五六七八九十]+\s*季/g, '')
    .replace(/Season\s*\d+/gi, '')
    .replace(/\bS\d{1,2}\b/g, '')
    .trim();
}

async function main(): Promise<void> {
  const verifyOnly = process.argv.includes('--verify');
  const scan = readJson<{ items: ScannedItem[] }>(path.join(D, 'scan.json'), { items: [] });
  if (!scan.items.length) {
    console.error('[enrich] 缺少 data/scan.json，请先跑 npm run data:scan');
    process.exitCode = 1;
    return;
  }
  const prevRaw = readJson<any>(path.join(D, 'net.json'), []);
  const prevArr: NetItem[] = Array.isArray(prevRaw) ? prevRaw : Object.values(prevRaw);
  const prev = new Map<string, NetItem>();
  for (const it of prevArr) prev.set(String(it.dav || '').replace(/\/+$/, ''), it);

  const indexRaw = readJson<any[]>(INDEX_FILE, []);
  const index = new Map<string, any>();
  for (const e of indexRaw) index.set(String(e.DavPath || '').replace(/\/+$/, ''), e);

  const overrides = readJson<Record<string, any>>(path.join(D, 'overrides.json'), {});
  const fixes = readJson<Record<string, any>>(path.join(D, 'fixes.json'), {});
  const meta = readJson<Record<string, any>>(path.join(D, 'meta_status.json'), {});
  const probe = readJson<Record<string, any>>(path.join(D, 'probe.json'), {});
  const tv = readJson<Record<string, any>>(path.join(D, 'tvstatus.json'), {});
  const coll = readJson<Record<string, any>>(path.join(D, 'collections.json'), {});

  const out: NetItem[] = [];
  const report = { total: 0, changed: 0, fields: {} as Record<string, number> };
  const warnings: string[] = [];

  for (const s of scan.items) {
    const old = prev.get(s.dav) || {};
    const idx = index.get(s.dav) || {};
    const ov = overrides[s.dav] || {};
    const fx = fixes[s.dav] || {};
    const m = meta[s.dav] || {};

    const files = s.files.map((f) => ({ n: f.n, s: f.s, ep: f.ep, path: f.p, sea: f.sea }));
    const sizeGB = Math.round(files.reduce((a, f) => a + f.s, 0) * 10) / 10;

    const title = String(ov.title || old.title || idx.Title || s.title || '').trim();
    const kindOver = ov.kind === 'series' || ov.kind === '剧集' ? '剧集'
      : ov.kind === 'movies' || ov.kind === 'movie' || ov.kind === '电影' ? '电影' : '';
    const kind = String(fx.kind || kindOver || old.kind || '');
    const tvKey = baseName(title).toLowerCase();
    const tvRec = tv[tvKey] || tv[title.toLowerCase()] || null;

    const epTotal = (() => {
      const fromFix = Number(fx.epTotal);
      const fromMeta = Number(m.eps) || 0;
      const fromTv = Number(tvRec?.episodes) || 0;
      const isSeries = /剧集|动漫|综艺/.test(kind);
      const v = fromFix || (isSeries ? fromMeta || fromTv : 0) || Number(old.epTotal) || 0;
      return v > 0 ? v : null;
    })();

    const tseasons = Number(m.tseasons) || Number(tvRec?.seasons) || Number(old.tseasons) || 0;
    const status =
      String(fx.status || '') ||
      statusFromTv(tvRec?.status) ||
      String(old.status || '') ||
      String(m.status || '');

    const prefix = s.dav + '/';
    const oldGroups = new Map<string, any>();
    for (const g of Array.isArray(old.groups) ? old.groups : []) oldGroups.set(`${g.type}:${g.no}`, g);

    const groups = s.groups.map((g) => {
      const pk = `${g.type}:${g.no}`;
      const pv = (ov.parts || {})[pk] || {};
      const og = oldGroups.get(pk) || {};
      return {
        type: g.type,
        no: g.no,
        sea: g.sea,
        label: String(pv.title || og.label || g.label || ''),
        title: String(pv.title || og.title || g.title || ''),
        year: String(pv.year || og.year || g.year || ''),
        cover: String(pv.cover || og.cover || g.cover || ''),
        count: g.count,
        sizeGB: g.sizeGB,
        // 与旧数据一致：组内文件用相对 dav 的路径
        files: g.files.map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f)),
        ...(g.guess ? { guess: true } : {}),
      };
    });

    const tags = probeTags(s.dav, files.map((f) => ({ n: f.n, p: f.path })), probe);
    const mergedTags = Array.from(new Set([...(Array.isArray(old.tags) ? old.tags : []), ...tags].filter(Boolean)));
    const orderedTags = tagOrder.filter((t) => mergedTags.includes(t));

    // 结构以扫盘为准，但只有在「文件集合完全一致」时才覆盖旧结构（顺序差异不动，避免无意义 diff）
    const oldPaths = [
      ...(Array.isArray(old.files) ? old.files : []),
      ...(Array.isArray(old.movies) ? old.movies : []),
      ...(Array.isArray(old.specials) ? old.specials : []),
    ]
      .map((f: any) => String(f.path ?? f.p ?? ''))
      .sort();
    const newPaths = [...files.map((f) => f.path), ...s.movies.map((f) => f.p), ...s.specials.map((f) => f.p)].sort();
    const structOk = oldPaths.length === newPaths.length && oldPaths.every((p, i) => p === newPaths[i]);
    if (!structOk) warnings.push(`${s.dav} 文件集合不一致（旧 ${oldPaths.length} / 新 ${newPaths.length}），保留旧结构`);

    const item: NetItem = { ...old, dav: s.dav };
    const setIf = (k: string, v: any, force = false): void => {
      const meaningful = v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
      if (force || meaningful || k in old) item[k] = v;
    };

    setIf('id', old.id ?? s.dav, true);
    setIf('title', title, true);
    // 新获取的条目用索引里的入库时间排序，旧条目保留已有时间。
    if (idx.Source === 'fetch') {
      const updated = Date.parse(String(idx.Updated || '').replace(' ', 'T'));
      if (Number.isFinite(updated)) setIf('updatedAt', new Date(updated).toISOString());
    }
    setIf('year', String(ov.year || old.year || ''));
    setIf('region', String(ov.region || old.region || ''));
    setIf('kind', kind);
    setIf('genres', Array.isArray(ov.genres) ? ov.genres : old.genres);
    setIf('sizeGB', Number(old.sizeGB) > 0 ? old.sizeGB : sizeGB, true);
    setIf('tags', orderedTags.length ? orderedTags : old.tags);
    setIf('cover', String(ov.cover || old.cover || ''));
    if (kind === '电影' && kindOver === '电影' && old.kind !== '电影' && ov.metaAt) {
      for (const key of ['backdrop', 'overview', 'runtime', 'score', 'imdbScore'] as const) {
        if (ov[key] !== undefined) setIf(key, ov[key]);
      }
    }
    // 结构以旧数据为准（A1 已逐一验证扫盘结果与旧结构一致）；
    // 仅对全新条目（旧数据里没有）才写入扫盘结构，避免个别归一化差异导致文件丢失。
    if (oldPaths.length === 0) {
      item.files = files;
      item.movies = s.movies.map((f) => ({ n: f.n, s: f.s, ep: f.ep, path: f.p, sea: f.sea }));
      item.specials = s.specials.map((f) => ({ n: f.n, s: f.s, ep: f.ep, path: f.p, sea: f.sea }));
      item.groups = groups;
      item.epCount = files.length;
    }
    {
      // 口径（用户 2026-11-09）：所有集数加一起 —— 主线 + 特别篇(Q版/OVA) 全部计入
      let epFinal: number | null = epTotal;
      if (/剧集|动漫|综艺/.test(kind) && Array.isArray(groups) && groups.length) {
        const seen = new Set<string>();
        let n = 0;
        for (const g of groups as any[]) {
          for (const fl of (g && g.files) || []) {
            const p2 = typeof fl === 'string' ? fl : String((fl && (fl.p || fl.path)) || '');
            if (p2 && !seen.has(p2)) { seen.add(p2); n++; }
          }
        }
        if (n > 0) epFinal = n;
      }
      if (epFinal != null) setIf('epTotal', epFinal);
    }
    if (status) setIf('status', status);
    if (tseasons) setIf('tseasons', tseasons);
    const totalOv = Number(ov.total) || 0;
    if (totalOv) setIf('total', totalOv);
    if (tvRec?.status) setIf('tvStatus', tvRec.status);
    if (!item.colTotal) {
      const c = coll[`movie:${old.tmdbId || ''}`] || coll[`movie:${old.dbid || ''}`];
      if (c && Number(c.total) > 0) item.colTotal = Number(c.total);
    }
    report.total++;
    const diffs: string[] = [];
    for (const k of Object.keys(item)) {
      if (JSON.stringify(item[k]) !== JSON.stringify(old[k])) diffs.push(k);
    }
    if (diffs.length) {
      report.changed++;
      for (const k of diffs) report.fields[k] = (report.fields[k] || 0) + 1;
    }
    out.push(item);
  }

  if (verifyOnly) {
    console.log(`[enrich] 比对 ${report.total} 部，有变化 ${report.changed} 部`);
    const top = Object.entries(report.fields).sort((a, b) => b[1] - a[1]);
    for (const [k, c] of top.slice(0, 15)) console.log(`    ${k}: ${c} 部`);
    return;
  }

  replaceNetEntries(out, D);
  const lines = out.map((x) => JSON.stringify(x)).join('\n');
  writeText(path.join(D, 'titles.jsonl'), `${lines}\n`);
  console.log(`[enrich] 写入 net.json / titles.jsonl：${out.length} 部，文件 ${out.reduce((a, x) => a + x.files.length, 0)}`);
  const top = Object.entries(report.fields).sort((a, b) => b[1] - a[1]);
  if (top.length) {
    console.log(`[enrich] 与上次相比变化 ${report.changed} 部：`);
    for (const [k, c] of top.slice(0, 10)) console.log(`    ${k}: ${c} 部`);
  }
}

await main();
