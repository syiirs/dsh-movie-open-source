/**
 * Vault：把「一部片」的权威记录定义在**一处**（统一 #5，第一步）。
 *
 * 以前同一部片的字段散在三个文件里，谁也不管谁：
 *   index.json   → Title / DavPath / SizeGB（技能目录，转存与改名写）
 *   net.json     → kind / year / groups / files（scan、enrich、writeops 写）
 *   overrides.json → cover / score / genres / overview（meta-match、改名、片头写）
 * 于是出现过：index 的 SizeGB 与 net 的 sizeGB 不一致、net 缺 kind、overrides 指向已删除的 dav。
 *
 * 这一步先做「定义 + 对账」，不动写路径：给出合并后的规范结构 `VaultTitle`
 * 与 `auditVault()`，让漂移可被一条命令看见；下一步才把写入口收进来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { kindOf, sizeGBOf, yearOf } from './lib/normalize.ts';
import { DATA_DIR, INDEX_FILE, dataDirOf } from './tools/paths.ts';

export interface VaultTitle {
  dav: string;
  title: string;
  titleOrig?: string;
  sizeGB: number;
  kind: string;
  year: number | null;
  cover?: string;
  score?: number;
  genres?: string[];
  overview?: string;
  runtime?: number;
  groups?: unknown[];
  files?: unknown[];
}

export interface VaultPaths {
  root: string;
  /** index.json（默认技能目录） */
  index: string;
  /** 数据目录（默认 paths.ts 解析出的 DATA_DIR；留空则退回 `<root>/data`，单测在用） */
  dataDir?: string;
}

export interface VaultDrift {
  /** index 有、net 没有（片库里有条目但扫盘没看到） */
  missingNet: string[];
  /** net 有、index 没有（扫到目录但索引没登记） */
  extraNet: string[];
  /** overrides 指向不存在的 dav（改名/删除后的残留） */
  orphanOverrides: string[];
  /** index 与 net 的 sizeGB 不一致（|差| > 0.5GB 才算） */
  sizeMismatch: { dav: string; index: number; net: number }[];
  /** net 缺 kind/year */
  missingFields: { dav: string; fields: string[] }[];
  counts: { index: number; net: number; overrides: number; merged: number };
}

function readJson<T>(file: string, dflt: T): T {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const v = JSON.parse(raw);
    return (v as T) ?? dflt;
  } catch {
    return dflt;
  }
}

export function vaultPaths(root = process.env.DSH_ROOT || 'D:/Others/AI-Skills/dsh-movie'): VaultPaths {
  return {
    root,
    index: INDEX_FILE,
    dataDir: DATA_DIR,
  };
}

/** 按 dav 合并三处来源；dav 以 index 为准，net/overrides 只做补全。 */
export function buildVault(p: VaultPaths = vaultPaths()): { titles: VaultTitle[]; counts: VaultDrift['counts']; raw: { index: any[]; net: any[]; ovr: Record<string, any> } } {
  const idxRaw = readJson<any>(p.index, []);
  const index: any[] = Array.isArray(idxRaw) ? idxRaw : (idxRaw?.items ?? []);
  const dir = p.dataDir ?? dataDirOf(p.root);
  const net: any[] = readJson<any[]>(path.join(dir, 'net.json'), []);
  const ovr: Record<string, any> = readJson<Record<string, any>>(path.join(dir, 'overrides.json'), {});

  const byDav = new Map<string, VaultTitle>();
  for (const it of index) {
    const dav = String(it?.DavPath || it?.dav || '').trim().replace(/\/+$/, '');
    if (!dav) continue;
    const o = ovr[dav] || {};
    byDav.set(dav, {
      dav,
      title: String(it?.Title || it?.title || o.metaTitle || ''),
      titleOrig: it?.NetdiskName || undefined,
      sizeGB: sizeGBOf(it?.SizeGB ?? it?.sizeGB),
      // 留空表示「三处都没写」，由 net 补；最后统一兜底成「剧集」
      kind: o.kind || it?.Kind ? kindOf(o.kind || it?.Kind) : '',
      year: yearOf(o.year ?? it?.Year),
      cover: o.cover || undefined,
      score: Number(o.score) > 0 ? Number(o.score) : undefined,
      genres: Array.isArray(o.genres) && o.genres.length ? o.genres : undefined,
      overview: o.overview || undefined,
      runtime: Number(o.runtime) || undefined,
    });
  }
  for (const n of net) {
    const dav = String(n?.dav || '').trim().replace(/\/+$/, '');
    if (!dav) continue;
    const cur = byDav.get(dav);
    if (!cur) continue; // net 里有、index 没有 → 由 audit 报告，不偷偷新建
    cur.groups = n.groups;
    cur.files = n.files;
    if (!cur.sizeGB) cur.sizeGB = sizeGBOf(n.sizeGB);
    // 优先级：overrides > index > net
    if (!cur.kind && n?.kind) cur.kind = kindOf(n.kind);
    if (!cur.year) cur.year = yearOf(n?.year);
  }
  for (const t of byDav.values()) if (!t.kind) t.kind = '剧集';
  return {
    titles: [...byDav.values()],
    counts: { index: index.length, net: net.length, overrides: Object.keys(ovr).length, merged: byDav.size },
    raw: { index, net, ovr },
  };
}

/** 对账：返回所有漂移项（空数组 = 三处一致）。 */
export function auditVault(p: VaultPaths = vaultPaths()): VaultDrift {
  const { titles, counts, raw } = buildVault(p);
  const idxDavs = new Set<string>();
  for (const it of raw.index) {
    const d = String(it?.DavPath || it?.dav || '').trim().replace(/\/+$/, '');
    if (d) idxDavs.add(d);
  }
  const netDavs = new Set<string>();
  for (const n of raw.net) {
    const d = String(n?.dav || '').trim().replace(/\/+$/, '');
    if (d) netDavs.add(d);
  }
  const missingNet = [...idxDavs].filter((d) => !netDavs.has(d));
  const extraNet = [...netDavs].filter((d) => !idxDavs.has(d));
  const orphanOverrides = Object.keys(raw.ovr).filter((d) => !idxDavs.has(d.replace(/\/+$/, '')));

  const sizeMismatch: VaultDrift['sizeMismatch'] = [];
  const missingFields: VaultDrift['missingFields'] = [];
  for (const n of raw.net) {
    const dav = String(n?.dav || '').trim().replace(/\/+$/, '');
    const it = raw.index.find((x) => String(x?.DavPath || x?.dav || '').trim().replace(/\/+$/, '') === dav);
    if (!it) continue;
    const a = sizeGBOf(it?.SizeGB ?? it?.sizeGB);
    const b = sizeGBOf(n?.sizeGB);
    if (a > 0 && b > 0 && Math.abs(a - b) > 0.5) sizeMismatch.push({ dav, index: a, net: b });
    const miss: string[] = [];
    if (!n?.kind) miss.push('kind');
    if (!n?.year) miss.push('year');
    if (miss.length) missingFields.push({ dav, fields: miss });
  }
  return { missingNet, extraNet, orphanOverrides, sizeMismatch, missingFields, counts };
}

export const __test = { readJson, vaultPaths };
