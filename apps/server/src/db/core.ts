/**
 * SQLite 连接与「网盘条目索引」（R4 第三刀：从 db/index.ts 抽出）。
 *
 * 只放读基础设施：建库/建表、键归一化、别名生成、网盘索引，以及
 * 「全网条目是否已在网盘」的判定。写路径（迁移、快照导出、prune、probe 回写）
 * 留在 db/index.ts，只读查询在 db/queries.ts。
 *
 * 依赖方向：core ← queries ← index（无环）。
 */
import { createRequire } from 'node:module';
import { epOf as epFromName } from '../tools/group.ts';
import { cleanTitle } from '../tools/play/clean.ts';
import { loadPartMetas, partKey } from '../lib/part-meta.ts';
import { matchesMediaKind } from '../../../../packages/shared/src/cards.ts';
import { namedSeason, type MediaGroup } from '../../../../packages/shared/src/media.ts';
import type { PlayScope } from '../../../../packages/shared/src/protocol.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as any;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../../../..');
// 同时决定「读哪个目录的 data/*.json」和「写到哪儿」，两条路必须同一个目录。
// DSH_DATA_DIR 是 tools/paths.ts 的正式名字；DSH_DATA 是历史别名，保留兼容（测试在用）。
export const DATA_DIR = process.env.DSH_DATA_DIR || process.env.DSH_DATA || path.join(ROOT, 'data');
export const DB_PATH = process.env.DSH_DB || path.join(DATA_DIR, 'dsh-movie.db');

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS titles (
  dav TEXT PRIMARY KEY, title TEXT, title_orig TEXT, kind TEXT, year INTEGER,
  region TEXT, score REAL, cover TEXT, backdrop TEXT, overview TEXT, runtime INTEGER,
  director TEXT, cast TEXT, lang TEXT, released TEXT, votes INTEGER, imdb TEXT,
  imdb_score REAL, imdb_votes INTEGER, tags TEXT, genres TEXT, status TEXT,
  tv_status TEXT, ep_total INTEGER, total_seasons INTEGER, movie_count INTEGER,
  col_total INTEGER, pop INTEGER, broken TEXT, size_gb REAL, updated_at TEXT,
  netdisk TEXT, dbid TEXT, seasons TEXT, ep_count INTEGER, intro TEXT,
  total_units INTEGER
);
CREATE TABLE IF NOT EXISTS groups (
  gid INTEGER PRIMARY KEY AUTOINCREMENT, dav TEXT NOT NULL, type TEXT, no INTEGER,
  sea INTEGER, label TEXT, year INTEGER, cover TEXT, cnt INTEGER, size_gb REAL, guess INTEGER, interp INTEGER
);
CREATE INDEX IF NOT EXISTS idx_groups_dav ON groups(dav);
CREATE TABLE IF NOT EXISTS files (
  fid INTEGER PRIMARY KEY AUTOINCREMENT, dav TEXT NOT NULL, n TEXT, s REAL,
  ep INTEGER, sea INTEGER, p TEXT
);
CREATE INDEX IF NOT EXISTS idx_files_dav ON files(dav);
CREATE TABLE IF NOT EXISTS all_items (
  id TEXT PRIMARY KEY, title TEXT, kind TEXT, year INTEGER, region TEXT, score REAL,
  cover TEXT, backdrop TEXT, intro TEXT, ep_count INTEGER, col_total INTEGER, pop INTEGER, genres TEXT
);
CREATE TABLE IF NOT EXISTS aliases (
  dav TEXT NOT NULL, alias TEXT NOT NULL, src TEXT, PRIMARY KEY (dav, alias)
);
CREATE INDEX IF NOT EXISTS idx_alias ON aliases(alias);
CREATE TABLE IF NOT EXISTS history (
  dav TEXT PRIMARY KEY, season INTEGER, ep INTEGER, pos REAL, dur REAL, ts TEXT, file TEXT
);
CREATE TABLE IF NOT EXISTS overrides ( dav TEXT PRIMARY KEY, json TEXT );
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tkey TEXT NOT NULL, title TEXT NOT NULL,
  text TEXT NOT NULL, user TEXT, score REAL, ts TEXT
);
CREATE INDEX IF NOT EXISTS idx_comments ON comments(tkey);

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(dav UNINDEXED, txt, tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts_all USING fts5(item_id UNINDEXED, txt, tokenize='trigram');

-- B 批：库自身的元信息（是否已 bootstrap、schema 版本、上次导出时间）
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX IF NOT EXISTS idx_history_ts ON history(ts);
CREATE INDEX IF NOT EXISTS idx_titles_kind ON titles(kind);
`;

let _db: any = null;

export function getDb() {
  if (_db) return _db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  try { db.exec('ALTER TABLE files ADD COLUMN probe TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE all_items ADD COLUMN genres TEXT'); } catch { /* 已存在 */ }
  // B6：region 归一前的原文（便于回溯，出口只展示 region）
  try { db.exec('ALTER TABLE all_items ADD COLUMN region_raw TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE titles ADD COLUMN region_raw TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE titles ADD COLUMN intro_start REAL'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE titles ADD COLUMN intro_end REAL'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE titles ADD COLUMN total_units INTEGER'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE titles ADD COLUMN id TEXT'); } catch { /* 已存在 */ }
  for (const col of ['netdisk TEXT', 'dbid TEXT', 'seasons TEXT', 'ep_count INTEGER', 'intro TEXT']) {
    try { db.exec(`ALTER TABLE titles ADD COLUMN ${col}`); } catch { /* 已存在 */ }
  }
  try { db.exec('ALTER TABLE groups ADD COLUMN interp INTEGER'); } catch { /* 已存在 */ }
  db.function('media_matches_kind', { deterministic: true }, (kind: string | null, genres: string | null, filter: string) => {
    let labels: unknown[] = [];
    try { labels = JSON.parse(genres || '[]'); } catch { /* 历史条目可能没有标签 */ }
    return matchesMediaKind({ kind, genres: labels }, filter) ? 1 : 0;
  });
  _db = db;
  return db;
}

export function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·:：,，.。\-_/\\()（）\[\]【】"'“”‘’!！?？+&＆]/g, '');
}

/** 由标题生成别名：原名、去括号年份。 */
export function aliasesOf(title: string, titleOrig?: string): string[] {
  const out = new Set<string>();
  const push = (v?: string) => {
    const t = String(v || '').trim();
    if (t) { out.add(t); out.add(normKey(t)); }
    const noYear = t.replace(/[（(]?\s*(19|20)\d{2}\s*[)）]?/g, '').trim();
    if (noYear && noYear !== t) { out.add(noYear); out.add(normKey(noYear)); }
  };
  push(title);
  push(titleOrig);
  return [...out].filter(Boolean);
}


const normKeyCache = new Map<string, string>();
function normTitle(t: unknown): string {
  const raw = String(t ?? '');
  const hit = normKeyCache.get(raw);
  if (hit !== undefined) return hit;
  const v = raw
    .replace(/[（(]\s*(19|20)\d{2}\s*[)）]/g, '')
    .replace(/(第\s*\d+\s*[季部集期])|(season\s*\d+)|(\bS\d{2}\b)/gi, '')
    .replace(/[\s·・:：,，.。!！?？'"“”‘’\-—–_/\\]+/g, '')
    .toLowerCase();
  normKeyCache.set(raw, v);
  return v;
}

interface LocalGroup { type: string; no: number; sea: number; year?: number; file?: string }
interface NetRef { dav: string; year?: number; kind?: string; groups: LocalGroup[] }
export interface NetLink { dav: string; scope?: PlayScope; group?: MediaGroup; file?: string; season?: number }
let netIdx: { byYear: Map<string, NetRef[]>; byName: Map<string, NetRef[]>; byAlias: Map<string, NetRef[]>; byPart: Map<string, NetLink[]> } | null = null;
let netIndexVersion = -1;

/**
 * 一个片名能对出的多个检索键：原始归一 + `cleanTitle()` 洗掉画质/语言/集数噪音后的归一。
 * 网盘目录名普遍带「4K 60帧 内封简中字幕」这类尾巴，靠第二键才能对上全网页目录。
 */
function nameKeys(raw: unknown): string[] {
  const out = new Set<string>();
  const a = normTitle(raw);
  if (a) out.add(a);
  try {
    const c = normTitle(cleanTitle(String(raw ?? '')));
    if (c) out.add(c);
  } catch {
    /* cleanTitle 失败就只用原始键 */
  }
  return [...out];
}

function indexPush(m: Map<string, NetRef[]>, k: string, ref: NetRef) {
  if (!k) return;
  const list = m.get(k);
  if (list) list.push(ref);
  else m.set(k, [ref]);
}

/** 网盘索引。进程内写操作主动清缓存，CLI 等外部写入通过 SQLite 的数据版本感知。 */
function netIndex() {
  const db = getDb();
  const version = Number(db.prepare('PRAGMA data_version').get()?.data_version);
  if (netIdx && netIndexVersion === version) return netIdx;
  const byYear = new Map<string, NetRef[]>();
  const byName = new Map<string, NetRef[]>();
  const refs = new Map<string, NetRef>();
  const byPart = new Map<string, NetLink[]>();
  for (const r of db.prepare('SELECT dav,title,year,kind FROM titles').all() as any[]) {
    const ref: NetRef = { dav: String(r.dav), year: Number(r.year) || undefined, kind: r.kind, groups: [] };
    refs.set(ref.dav, ref);
    const y = String(r.year ?? '');
    for (const n of nameKeys(r.title)) {
      indexPush(byYear, n + '|' + y, ref);
      indexPush(byName, n, ref);
    }
  }
  // B1：别名（旧名 / 译名 / 无季号写法）→ 网盘条目；改名后仍能匹配全网页条目
  const byAlias = new Map<string, NetRef[]>();
  for (const a of db.prepare('SELECT alias, dav FROM aliases').all() as any[]) {
    const ref = refs.get(a.dav);
    if (ref) for (const n of nameKeys(a.alias)) indexPush(byAlias, n, ref);
  }
  const metas = loadPartMetas();
  for (const g of db.prepare(`SELECT g.*, (SELECT p FROM files f WHERE f.dav = g.dav AND f.sea = CASE
    WHEN g.type = 'season' THEN coalesce(g.sea, 0) ELSE 50 + coalesce(g.no, 1) END ORDER BY f.fid LIMIT 1) AS file
    FROM groups g ORDER BY g.gid`).all() as any[]) {
    const ref = refs.get(g.dav);
    if (!ref || !g.file) continue;
    const meta = metas[partKey(g.dav, g)];
    ref.groups.push({ type: g.type, no: Number(g.no || g.sea || 1), sea: Number(g.sea || g.no || 1), year: Number(meta?.year || g.year) || undefined, file: g.file });
  }
  for (const ref of refs.values()) {
    for (const group of ref.groups) {
      if (group.type !== 'part') continue;
      const meta = metas[partKey(ref.dav, group)];
      if (!meta?.title || !meta.year) continue;
      const key = `${normTitle(meta.title)}|${meta.year}`;
      const links = byPart.get(key) || [];
      links.push(toNetLink(ref, group));
      byPart.set(key, links);
    }
  }
  netIdx = { byYear, byName, byAlias, byPart };
  netIndexVersion = version;
  return netIdx;
}
export function resetNetIndex() { netIdx = null; }

/**
 * 全网页条目是否已在网盘。依次尝试：
 * 1) 片名 + 年份全等；2) 片名 + 年份 ±1（跨年上映/首播）；3) 片名唯一命中；
 * 4) 别名命中（改名/别名/去季号/洗掉画质噪音后仍能对上；有年份时优先 ±2 年内的，其次任意年）。
 */
function toNetLink(ref: NetRef, group?: LocalGroup): NetLink {
  const mixed = ref.groups.some(g => g.type === 'season') && ref.groups.some(g => g.type === 'part');
  const scope = mixed ? (group?.type === 'part' || ref.kind === '电影' ? 'movie' : 'tv') : undefined;
  if (group?.type === 'part' || group?.type === 'season') {
    return { dav: ref.dav, scope, group: { type: group.type, no: group.no },
      file: group.type === 'part' ? group.file : undefined, season: group.type === 'season' ? group.sea : undefined };
  }
  return { dav: ref.dav, scope };
}

export function netLinkFor(it: { title: string; year?: number | string | null; kind?: string }): NetLink | null {
  const keys = nameKeys(it.title);
  if (!keys.length) return null;
  const { byYear, byName, byAlias, byPart } = netIndex();
  const y = Number(it.year) || 0;
  const type = it.kind ? (it.kind === '电影' ? '电影' : '剧集') : '';
  const season = type === '剧集' ? namedSeason(it.title) : null;
  const sameType = (refs: NetRef[] = []) => refs.filter(ref => !type || matchesMediaKind(ref, type));
  const compatibleYear = (ref: NetRef) => !type || !y || !ref.year || Math.abs(ref.year - y) <= 1;
  const pick = (refs: NetRef[]) => {
    const unique = [...new Map(refs.map(ref => [ref.dav, ref])).values()];
    if (unique.length !== 1) return null;
    const ref = unique[0];
    return toNetLink(ref, type === '电影' ? ref.groups.find(group => group.type === 'part') : undefined);
  };
  if (season) {
    const seasonRefs = [...(byName.get(normTitle(season.title)) || []), ...(byAlias.get(normTitle(season.title)) || []), ...(byName.get(keys[0]) || [])];
    const candidates = new Map<string, NetLink>();
    for (const ref of sameType(seasonRefs)) {
      const group = ref.groups.find(g => g.type === 'season' && g.no === season.no);
      if (!group || (y && ref.year && y < ref.year) || (y && group.year && Math.abs(group.year - y) > 1)) continue;
      candidates.set(ref.dav, toNetLink(ref, group));
    }
    return candidates.size === 1 ? [...candidates.values()][0] : null;
  }
  for (const n of keys) {
    const exact = pick(sameType(byYear.get(n + '|' + String(it.year ?? ''))));
    if (exact) return exact;
  }
  const parts = type === '电影' && y ? byPart.get(`${keys[0]}|${y}`) : undefined;
  if (parts?.length === 1) return parts[0];
  if (y) {
    for (const dy of [-1, 1]) {
      for (const n of keys) {
        const near = pick(sameType(byYear.get(n + '|' + String(y + dy))));
        if (near) return near;
      }
    }
  }
  // 无年份兜底只认原始键：清洗键会把「变形金刚：赛博坦之战」洗成「变形金刚」，跨系列会误配
  const same = pick(sameType(byName.get(keys[0])).filter(compatibleYear));
  if (same) return same;
  // 别名同样只认原始键（清洗键跨系列会误配，见上）
  const als = sameType(byAlias.get(keys[0])).filter(compatibleYear);
  if (als && als.length) {
    const near = y ? als.filter((r) => r.year && Math.abs(r.year - y) <= 2) : [];
    const pool = near.length ? near : als;
    return pick(pool);
  }
  return null;
}

export function netDavFor(it: Parameters<typeof netLinkFor>[0]): string | null {
  return netLinkFor(it)?.dav ?? null;
}
