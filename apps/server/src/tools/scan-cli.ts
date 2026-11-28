/**
 * A1: 扫盘 —— 读取 index.json 的片单，沿 WebDAV 递归扫 /video，产出结构化的文件清单与分组。
 *
 * 用法：
 *   node --experimental-strip-types --no-warnings apps/server/src/tools/scan-cli.ts
 *   ... --out data/scan.json --conc 8
 *   ... --verify            # 与 data/net.json 逐字段比对（A1 验收）
 */

import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import path from 'node:path';
import { listDav, pool, type DavEntry } from './dav.ts';
import { groupFiles, isVideo, epOf, seaOf, type NetFile, type PartGroup } from './group.ts';
import { DATA_DIR, INDEX_FILE } from './paths.ts';

const GIB = 1024 ** 3;

/** 剧场版 / 特别篇 判定（与 gen3.ps1 一致） */
const MV_PAT = /剧场版|劇場版|电影版|電影版|总集篇|總集篇|The\s*Movie/i;
const SP_PAT = /(^|[^a-z])SP\s*\d+|(^|[^a-z])OVA|(^|[^a-z])OAD|特别篇|特別篇|番外篇|番外|NCOP|NCED|^PV|[《【\[]?PV[》】\]]?\d*$/i;

interface Args {
  out: string;
  conc: number;
  verify: boolean;
  limit: number;
  /** --one <dav>：只扫一个目录，输出视频数与体积（替代 refresh-film.ps1 的 CountVideos） */
  one: string;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { out: path.join(DATA_DIR, 'scan.json'), conc: 8, verify: false, limit: 0, one: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--out' && v) (a.out = v), i++;
    else if (k === '--conc' && v) (a.conc = Number(v) || 8), i++;
    else if (k === '--limit' && v) (a.limit = Number(v) || 0), i++;
    else if (k === '--one' && v) (a.one = v), i++;
    else if (k === '--verify') a.verify = true;
  }
  return a;
}

function readIndex(): { dav: string; title: string }[] {
  const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8').replace(/^\uFEFF/, '')) as any[];
  return raw
    .map((e) => ({ dav: String(e.DavPath || e.dav || '').replace(/\/+$/, ''), title: String(e.Title || '') }))
    .filter((e) => e.dav);
}

async function walk(rel: string, depth: number): Promise<DavEntry[]> {
  const entries = await listDav(rel);
  if (!entries.length) return [];
  const vids = entries.filter((e) => !e.dir && isVideo(e.name));
  if (vids.length) return vids;
  if (depth <= 0) return [];
  const out: DavEntry[] = [];
  for (const d of entries.filter((e) => e.dir)) {
    out.push(...(await walk(d.path, depth - 1)));
  }
  return out;
}

/**
 * --one 模式：把一个目录（含子目录）里的视频全数一遍。
 * 对应旧 refresh-film.ps1 的 CountVideos（递归 ≤3 层、不管上层有没有视频都继续下钻）。
 */
async function countAll(rel: string, depth: number): Promise<{ files: DavEntry[]; sizeGB: number }> {
  const entries = await listDav(rel);
  const files: DavEntry[] = [];
  let bytes = 0;
  for (const e of entries) {
    if (e.dir) {
      if (depth > 0) {
        const sub = await countAll(e.path, depth - 1);
        files.push(...sub.files);
        bytes += sub.sizeGB * GIB;
      }
    } else if (isVideo(e.name)) {
      files.push(e);
      bytes += e.size || 0;
    }
  }
  return { files, sizeGB: bytes / GIB };
}

/** 文件名 → 大小 GB */
function gb(bytes: number): number {
  return Math.round((bytes / GIB) * 100) / 100;
}

interface ScannedItem {
  dav: string;
  title: string;
  files: NetFile[];
  movies: NetFile[];
  specials: NetFile[];
  groups: PartGroup[];
  scannedAt: string;
}

function toRaw(dav: string, entries: DavEntry[]): NetFile[] {
  return entries.map((e) => {
    const p = e.path.startsWith(dav + '/') ? e.path : `${dav}/${e.name}`;
    return { n: e.name, s: gb(e.size), ep: epOf(e.name), p, sea: seaOf(p) };
  });
}

/** gen3 的补救：ep<=0 时取文件名开头的数字 */
function fixEp(f: NetFile): NetFile {
  if (f.ep > 0) return f;
  const m = f.n.match(/^\s*(\d{1,3})/);
  return m ? { ...f, ep: Number(m[1]) } : f;
}

/** netfiles2 的排序：sea(0 视为 99) → ep(-1 视为 9999) → 文件名 */
function sortRawLikeNetfiles(files: NetFile[]): NetFile[] {
  const key1 = (f: NetFile) => (f.sea > 0 ? f.sea : 99);
  const key2 = (f: NetFile) => (f.ep >= 0 ? f.ep : 9999);
  return [...files].sort((a, b) => {
    if (key1(a) !== key1(b)) return key1(a) - key1(b);
    if (key2(a) !== key2(b)) return key2(a) - key2(b);
    return a.n.localeCompare(b.n, 'zh');
  });
}

/** gen3 的最终排序：ep → 文件名（稳定，保持上一步顺序） */
function sortByEp(files: NetFile[]): NetFile[] {
  return files
    .map((f, i) => ({ f, i }))
    .sort((a, b) => {
      if (a.f.ep !== b.f.ep) return a.f.ep - b.f.ep;
      const c = a.f.n.localeCompare(b.f.n, 'zh');
      return c !== 0 ? c : a.i - b.i;
    })
    .map((x) => x.f);
}

function buildItem(dav: string, entries: DavEntry[], title: string, kind: string): ScannedItem {
  const raw = toRaw(dav, entries);
  const groups = groupFiles(dav, raw, kind);

  // gen3 的 forceSeason：单季条目且标题里带「第N季」时，把 no 补成 N
  if (groups.length === 1 && groups[0].type === 'season' && groups[0].no <= 0) {
    const m = title.match(/第\s*([一二三四五六七八九十0-9]+)\s*季/);
    if (m) {
      const cn: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      const v = cn[m[1]] ?? Number(m[1]);
      if (!Number.isNaN(v) && v > 0) {
        groups[0].no = v;
        groups[0].label = `第${v}季`;
      }
    }
  }

  let fixed = sortByEp(sortRawLikeNetfiles(raw).map(fixEp));
  const movies: NetFile[] = fixed.filter((f) => MV_PAT.test(f.n));
  const specials: NetFile[] = fixed.filter((f) => !MV_PAT.test(f.n) && SP_PAT.test(f.n));
  let moviesOut = movies;
  if (movies.length || specials.length) {
    const rest = fixed.filter((f) => !MV_PAT.test(f.n) && !SP_PAT.test(f.n));
    if (rest.length) fixed = rest;
    else {
      // 全是剧场版：退回把它们当正片（与 gen3 一致），注意要复制，别把两个数组指到同一份
      fixed = [...movies];
      moviesOut = [];
    }
  }
  return { dav, title, files: fixed, movies: moviesOut, specials, groups, scannedAt: new Date().toISOString() };
}

/** 顺序不敏感比较：按路径排序后逐项比对（顺序差异单独统计，不算失败） */
function eqFiles(a: NetFile[], b: any[], label: string): string[] {
  const diffs: string[] = [];
  if (a.length !== b.length) diffs.push(`${label} 数量 ${a.length} != ${b.length}`);
  const xa = [...a].sort((p, q) => p.p.localeCompare(q.p));
  const yb = [...b].sort((p, q) => String(p.path ?? p.p).localeCompare(String(q.path ?? q.p)));
  const n = Math.min(xa.length, yb.length);
  for (let i = 0; i < n; i++) {
    const x = xa[i] as any;
    const y = yb[i] || {};
    const yp = String(y.path ?? y.p);
    if (x.p !== yp) {
      diffs.push(`${label}[${i}].p: ${JSON.stringify(x.p)} != ${JSON.stringify(yp)}`);
      continue;
    }
    for (const k of ['n', 's', 'ep', 'sea'] as const) {
      if (x[k] !== y[k]) diffs.push(`${label}(${x.n}).${k}: ${JSON.stringify(x[k])} != ${JSON.stringify(y[k])}`);
    }
  }
  return diffs;
}

/** 分组比较：以「文件集合」为键（组号由顺序决定），路径做 dav 前缀归一化，sizeGB 容差 0.2 */
function eqGroups(a: PartGroup[], b: any[], dav?: string): string[] {
  const diffs: string[] = [];
  if (a.length !== b.length) diffs.push(`groups 数量 ${a.length} != ${b.length}`);
  const norm = (p: string): string => {
    let s = String(p || '');
    if (dav) s = s.replace(new RegExp(`^${dav.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '');
    return s.replace(/^video\//, '');
  };
  const key = (g: any) => [...((g.files || []) as string[]).map(norm)].sort().join('|');
  const mb = new Map<string, any>();
  for (const g of b) mb.set(key(g), g);
  for (const x of a) {
    const y = mb.get(key(x));
    if (!y) {
      diffs.push(`找不到内容相同的组（${x.type}:${x.no}，${(x.files || []).length} 个文件）`);
      continue;
    }
    if (x.count !== y.count) diffs.push(`group(${x.type}:${x.no}).count: ${x.count} != ${y.count}`);
    if (Math.abs(Number(x.sizeGB) - Number(y.sizeGB)) > 0.2)
      diffs.push(`group(${x.type}:${x.no}).sizeGB: ${x.sizeGB} != ${y.sizeGB}`);
  }
  return diffs;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // --one <dav>：只数一个目录（含子目录）的视频数与体积，JSON 输出给 refresh-film.ps1 用
  if (args.one) {
    const t0 = Date.now();
    const dav = args.one.replace(/^\/+|\/+$/g, '');
    const r = await countAll(dav, 3);
    console.log(
      JSON.stringify({
        ok: true,
        dav,
        count: r.files.length,
        sizeGB: Math.round(r.sizeGB * 100) / 100,
        files: r.files.map(f => f.name),
        ...(process.argv.includes('--with-paths') ? { videos: toRaw(dav, r.files) } : {}),
        ms: Date.now() - t0,
      }),
    );
    return;
  }

  const idx = readIndex();
  const list = args.limit > 0 ? idx.slice(0, args.limit) : idx;
  const t0 = Date.now();
  let done = 0;

  // kind 目前来自上一次 net.json（A2 会改由元数据决定），用于让分组规则走对分支
  const kindMap = new Map<string, string>();
  const netForKind = path.join(DATA_DIR, 'net.json');
  if (fs.existsSync(netForKind)) {
    const rawNet = JSON.parse(fs.readFileSync(netForKind, 'utf8')) as any;
    const arr: any[] = Array.isArray(rawNet) ? rawNet : Object.values(rawNet);
    for (const it of arr) {
      const d = String(it?.dav || '').replace(/\/+$/, '');
      if (d) kindMap.set(d, String(it.kind || ''));
    }
  }

  const scanned = await pool(list, args.conc, async (e): Promise<ScannedItem> => {
    const entries = await walk(e.dav, 3);
    done++;
    if (done % 10 === 0) console.error(`[scan] ${done}/${list.length}`);
    return buildItem(e.dav, entries, e.title, kindMap.get(e.dav) || '');
  });

  // 并发扫完后，对空目录串行补扫一次（网盘偶发 429/超时会导致个别目录返回空）
  for (let i = 0; i < scanned.length; i++) {
    if (scanned[i].files.length) continue;
    await new Promise((r) => setTimeout(r, 400));
    const entries = await walk(scanned[i].dav, 3);
    if (entries.length) {
      scanned[i] = buildItem(scanned[i].dav, entries, scanned[i].title, kindMap.get(scanned[i].dav) || '');
      console.error(`[scan] 补扫成功: ${scanned[i].dav} (${scanned[i].files.length} 文件)`);
    }
  }

  const ms = Date.now() - t0;
  const filesTotal = scanned.reduce((acc, s) => acc + s.files.length, 0);
  const empty = scanned.filter((s) => s.files.length === 0);

  writeJson(args.out, { at: new Date().toISOString(), ms, items: scanned });
  console.log(
    `[scan] ${scanned.length} 部 / ${filesTotal} 文件 / 空 ${empty.length} / 用时 ${(ms / 1000).toFixed(1)}s → ${args.out}`,
  );
  if (empty.length) console.log(`[scan] 空目录: ${empty.map((e) => e.dav).join(' | ')}`);

  if (!args.verify) return;
  const netPath = path.join(DATA_DIR, 'net.json');
  if (!fs.existsSync(netPath)) {
    console.log('[verify] 缺少 data/net.json，跳过');
    return;
  }
  const rawNet = JSON.parse(fs.readFileSync(netPath, 'utf8')) as any;
  const netArr: any[] = Array.isArray(rawNet) ? rawNet : Object.values(rawNet);
  const net = new Map<string, any>();
  for (const it of netArr) {
    const d = String(it?.dav || '').replace(/\/+$/, '');
    if (d) net.set(d, it);
  }
  let bad = 0;
  for (const s of scanned) {
    const ref = net.get(s.dav);
    if (!ref) {
      console.log(`[verify] ${s.dav}: net.json 中不存在`);
      bad++;
      continue;
    }
    const diffs = [
      ...eqFiles(s.files, ref.files || [], 'files'),
      ...eqFiles(s.movies, ref.movies || [], 'movies'),
      ...eqFiles(s.specials, ref.specials || [], 'specials'),
      ...eqGroups(s.groups, ref.groups || [], s.dav),
    ];
    if (diffs.length) {
      bad++;
      console.log(`[verify] ${s.dav}`);
      for (const d of diffs.slice(0, 8)) console.log(`    ${d}`);
    }
  }
  console.log(`[verify] 比对 ${scanned.length} 部，有差异 ${bad} 部`);
  process.exitCode = bad ? 1 : 0;
}

await main();
