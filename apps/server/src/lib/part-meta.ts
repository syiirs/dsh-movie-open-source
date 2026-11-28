/**
 * 合集「每一部」的元数据（旁挂文件 data/parts-meta.json）。
 *
 * 为什么不让它只待在 net.json：net.json 是 rebuild/enrich 的产物，每次重建都会
 * 按扫盘重写 groups，带在组里的自定义字段会被冲掉（实测 4 部全丢）。所以这里
 * 用旁挂文件做权威源，详情接口读取时再合并进 groups。
 *
 * 键：`<dav>#<type>#<no>`，值是 fillMeta 的 patch 子集。
 *
 * 本文件同时放「按部补全」的纯逻辑（不碰网络、不碰磁盘），tools/meta-parts.ts
 * 与详情接口共用，单测直接覆盖：
 * - 只补空值，不覆盖已有；空值（空串/空数组/0）永远不写回，免得把好数据冲掉；
 * - 合并写：老条目的字段、没在这次处理范围内的老键都原样保留，绝不整份覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../tools/paths.ts';
import { readJsonSafe } from '../db/atomic.ts';

export interface PartMeta {
  title?: string;
  cover?: string;
  backdrop?: string;
  year?: number;
  score?: number;
  /** 历史字段（早期 meta-parts 只写 imdb）；前端读 imdbScore || imdb，两种都能用 */
  imdb?: number;
  imdbScore?: number;
  genres?: string[];
  overview?: string;
  at?: string;
}

export type PartPatch = {
  cover?: string;
  backdrop?: string;
  score?: number;
  imdbScore?: number;
  genres?: string[];
  overview?: string;
  metaTitle?: string;
};

/** 一次「按部补全」要看的字段（title/year 不在这里：已有就用已有的） */
export const PART_FILL_FIELDS = ['cover', 'overview', 'score', 'imdbScore', 'genres'] as const;

export type PartFillField = (typeof PART_FILL_FIELDS)[number];

type Store = Record<string, PartMeta>;

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function str(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

function strArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => str(x)).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,，/、|]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

/** 兼容历史数据：补 imdbScore（旧数据只有 imdb）、把非数组的 genres 收敛成数组 */
export function normalizePartMeta(m: PartMeta | null | undefined): string[] {
  const changed: string[] = [];
  if (!m || typeof m !== 'object') return changed;
  if (!num(m.imdbScore) && num(m.imdb)) {
    m.imdbScore = num(m.imdb);
    changed.push('imdbScore');
  }
  if (m.genres != null && !Array.isArray(m.genres)) {
    // 历史上可能有「动作,犯罪」这种字符串形式
    m.genres = strArr(m.genres);
    changed.push('genres');
  }
  return changed;
}

export function partFieldEmpty(field: PartFillField, m: PartMeta | null | undefined): boolean {
  if (!m) return true;
  if (field === 'genres') return strArr(m.genres).length === 0;
  if (field === 'overview') return str(m.overview) === '';
  if (field === 'cover') return str(m.cover) === '';
  return num(m[field]) === 0;
}

/** 还缺哪些字段：空数组 = 这部已经齐了，不用联网 */
export function missingPartFields(m: PartMeta | null | undefined): PartFillField[] {
  return PART_FILL_FIELDS.filter((f) => partFieldEmpty(f, m));
}

/**
 * 把一次 fillMeta 的结果合并进该部的 meta：默认只补空值，force 才刷新已有值。
 * 返回被改动的字段名（空数组 = 没动），调用方据此计 touched / 打日志。
 */
export function applyPartPatch(
  m: PartMeta | null | undefined,
  patch: PartPatch | null | undefined,
  opts: { force?: boolean } = {},
): string[] {
  const changed: string[] = [];
  if (!m || typeof m !== 'object' || !patch || typeof patch !== 'object') return changed;
  const force = !!opts.force;
  const want = (f: PartFillField) => force || partFieldEmpty(f, m);

  const cover = str(patch.cover);
  if (cover && want('cover')) {
    m.cover = cover;
    changed.push('cover');
  }
  const backdrop = str(patch.backdrop);
  if (backdrop && (force || !str(m.backdrop))) {
    m.backdrop = backdrop;
    changed.push('backdrop');
  }
  const overview = str(patch.overview);
  if (overview && want('overview')) {
    m.overview = overview;
    changed.push('overview');
  }
  const score = num(patch.score);
  if (score && want('score')) {
    m.score = score;
    changed.push('score');
  }
  const imdb = num(patch.imdbScore);
  if (imdb && want('imdbScore')) {
    m.imdbScore = imdb;
    if (force || !num(m.imdb)) m.imdb = imdb;
    changed.push('imdbScore');
  }
  const genres = strArr(patch.genres);
  if (genres.length && want('genres')) {
    m.genres = genres;
    changed.push('genres');
  }
  return changed;
}

/**
 * 读旧 + 合并写 parts-meta.json：
 * - prev 里所有老键（哪怕这次没处理到）都保留；
 * - 同一个键按字段合并，空值不盖掉旧值（旧逻辑整份 `side[k] = meta` 会丢字段）。
 */
export function mergePartStore(
  prev: Record<string, PartMeta> | null | undefined,
  entries: Array<{ key: string; meta: PartMeta | null | undefined }>,
): Record<string, PartMeta> {
  const out: Record<string, PartMeta> = { ...(prev && typeof prev === 'object' ? prev : {}) };
  for (const e of entries || []) {
    const key = str(e && e.key);
    const meta = e && e.meta;
    if (!key || !meta || typeof meta !== 'object') continue;
    const old: PartMeta = out[key] && typeof out[key] === 'object' ? out[key] : {};
    const next: PartMeta = { ...old };
    for (const [k, v] of Object.entries(meta)) {
      if (v == null) continue;
      if (typeof v === 'string' && !v.trim()) continue;
      if (Array.isArray(v) && !v.length) continue;
      if (typeof v === 'number' && !(Number.isFinite(v) && v > 0)) continue;
      (next as any)[k] = v;
    }
    out[key] = next;
  }
  return out;
}

let cache: { at: number; data: Store } | null = null;

export function partMetaFile(): string {
  return path.join(DATA_DIR, 'parts-meta.json');
}

export function partKey(dav: string, g: any): string {
  return `${String(dav || '')}#${String(g?.type || 'part')}#${Number(g?.no) || 0}`;
}

export function loadPartMetas(): Store {
  const file = partMetaFile();
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return {};
  }
  if (cache && cache.at === mtime) return cache.data;
  const data = readJsonSafe<Store>(file, {});
  // 读侧归一：历史数据只写 imdb（没有 imdbScore）、genres 偶尔是字符串。
  // 统一成新字段再进缓存，接口层 groups[].meta 的字段就齐了（前端仍 imdbScore || imdb 兼容）。
  for (const k of Object.keys(data)) normalizePartMeta(data[k]);
  cache = { at: mtime, data };
  return data;
}

/** 把该条目每一部的 meta 合并进 groups（不写库，只在响应里补） */
export function mergePartMetas<T extends Record<string, any>>(item: T): T {
  if (!item || !Array.isArray((item as any).groups) || !(item as any).groups.length) return item;
  const all = loadPartMetas();
  const dav = String((item as any).dav || (item as any).netDav || '');
  for (const g of (item as any).groups) {
    const m = all[partKey(dav, g)];
    if (m && m.title) g.meta = m;
  }
  return item;
}

export function resetPartMetaCache(): void {
  cache = null;
}
