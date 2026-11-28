import fs from 'node:fs';
import path from 'node:path';
import { kindOf, yearOf } from '../lib/normalize.ts';
import { event } from '../events.ts';
import * as store from './store.ts';
import { MAX_JSON_BYTES, readJsonSafe, writeAtomic, writeJson } from './atomic.ts';
import { replaceCatalog, updateScannedEntries } from './index.ts';
import type { PublicTitle } from '../../../../packages/shared/src/public-catalog.ts';
import type { CatalogRatingIndex } from '../../../../packages/shared/src/catalog-rating.ts';

/**
 * 声明式写操作（R1：同一次业务写只允许一个入口）。
 *
 * 背景：换片这个业务要做「改索引 / 搬库里的 key / 丢掉旧 net 条目」三件事，
 * 原来散在 refresh.ts 里按顺序手调，任何一处顺序变化或漏调都会让
 * `data/net.json` 与库分叉（2026-11-07 金特务那次就是 net 条目挂着旧文件名/旧体积）。
 * 现在改成：调用方只描述「我要做什么」，由本文件负责顺序、幂等与落盘。
 *
 * 约定：**改 `data/*.json` 的业务写一律在这里加一个 op**，
 * 不要在路由或 CLI 里直接 `writeJson`。
 */

export interface NetEntry {
  dav?: string;
  title?: string;
  kind?: string;
  sizeGB?: number;
  groups?: unknown[];
  files?: unknown[];
  [k: string]: unknown;
}

function netPath(root: string): string {
  return path.join(root, 'net.json');
}

function normDav(s: string): string {
  return String(s || '').trim().replace(/\/+$/, '');
}

/**
 * 声明的写操作。新增一种「改 data/*.json」的业务时，在这里加一个 kind，
 * 由 `applyOps` 统一读改写 + 记账；不要另起一个 writer。
 */
export type DataOp =
  | { kind: 'net-drop'; davs: string[] }
  | { kind: 'net-upsert'; entry: NetEntry }
  | { kind: 'net-replace'; list: NetEntry[] };

export interface OpResult {
  /** 识别出的 op 数（含 no-op） */
  ops: number;
  /** 实际改动的条目数 */
  changed: number;
  /** 删除条数（net-drop 用） */
  dropped: number;
  /** 是否真的落盘 */
  wrote: boolean;
  /** 落盘后的条目数 */
  total: number;
}

function journal(dataRoot: string, entry: Record<string, unknown>): void {
  try {
    const logs = path.join(path.dirname(dataRoot), 'logs');
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n';
    fs.mkdirSync(logs, { recursive: true });
    fs.appendFileSync(path.join(logs, 'writeops.jsonl'), line, 'utf8');
    event('writeops', { ...entry });
  } catch {
    /* 记账失败不影响业务写 */
  }
}

/** 归一一条网盘条目：dav 去尾斜杠、kind 统一成 电影/剧集、year 统一成数字 */
function normEntry(e: NetEntry): NetEntry {
  const out: NetEntry = { ...e, dav: normDav(String(e?.dav ?? '')) };
  // 只归一「已经存在」的字段：不存在就不凭空补默认值（否则 upsert 的形状会和调用方给的不一致）
  if (Object.prototype.hasOwnProperty.call(e || {}, 'kind')) out.kind = kindOf(e.kind, String(e.kind ?? ''));
  if (Object.prototype.hasOwnProperty.call(e || {}, 'year')) out.year = yearOf(e.year) as any;
  return out;
}
function applyTo(list: NetEntry[], op: DataOp): { list: NetEntry[]; changed: number; dropped: number } {
  if (op.kind === 'net-drop') {
    const want = new Set(op.davs.map(normDav).filter(Boolean));
    if (!want.size) return { list, changed: 0, dropped: 0 };
    const kept = list.filter((e) => !want.has(normDav(String(e?.dav ?? ''))));
    return { list: kept, changed: kept.length !== list.length ? list.length - kept.length : 0, dropped: list.length - kept.length };
  }
  if (op.kind === 'net-upsert') {
    const dav = normDav(op.entry?.dav || '');
    if (!dav) return { list, changed: 0, dropped: 0 };
    const next = normEntry({ ...op.entry, dav });
    const i = list.findIndex((e) => normDav(String(e?.dav ?? '')) === dav);
    const out = list.slice();
    if (i >= 0) out[i] = next;
    else out.push(next);
    return { list: out, changed: 1, dropped: 0 };
  }
  const next = op.list.map((e) => normEntry({ ...e, dav: normDav(String(e?.dav ?? '')) }));
  const same = next.length === list.length && JSON.stringify(next) === JSON.stringify(list);
  return { list: next, changed: same ? 0 : next.length, dropped: 0 };
}

/**
 * 执行一批写操作：**一次读、内存里依次应用、一次落盘**（任何一步抛错都不写）。
 * 每次真正落盘都追加一行 `logs/writeops.jsonl`，用于事后对账（R1 观察期用）。
 */
export function applyOps(ops: DataOp[], dataRoot = store.dataDir()): OpResult {
  const file = netPath(dataRoot);
  const before = readJsonSafe<NetEntry[]>(file, []);
  let list = Array.isArray(before) ? before : [];
  const start = JSON.stringify(list);
  let changed = 0;
  let dropped = 0;
  for (const op of ops) {
    const r = applyTo(list, op);
    list = r.list;
    changed += r.changed;
    dropped += r.dropped;
  }
  const after = JSON.stringify(list);
  const wrote = after !== start;
  if (wrote) writeJson(file, list);
  journal(dataRoot, {
    ops: ops.map((o) => (o.kind === 'net-drop' ? { kind: o.kind, davs: o.davs.length } : o.kind === 'net-upsert' ? { kind: o.kind, dav: normDav(o.entry?.dav || '') } : { kind: o.kind, list: o.list.length })),
    wrote,
    changed,
    dropped,
    before: JSON.parse(start).length,
    after: list.length,
  });
  return { ops: ops.length, changed, dropped, wrote, total: list.length };
}


/** 删掉 net.json 里指定 dav 的条目（换片后让 enrich 按扫盘重建结构）。返回删除条数。 */
export function dropNetEntries(davs: string[], root = store.dataDir()): number {
  try {
    return applyOps([{ kind: 'net-drop', davs }], root).dropped;
  } catch {
    return 0;
  }
}

/** 整条替换/新增 net 条目（按 dav 匹配）。用于不经过 enrich 的场景。 */
export function upsertNetEntry(entry: NetEntry, root = store.dataDir()): boolean {
  if (!normDav(entry?.dav || '')) return false;
  return applyOps([{ kind: 'net-upsert', entry }], root).changed > 0;
}

/** 用扫描/合并结果整份替换 net.json（enrich 用；仍是同一个 writer）。 */
export function replaceNetEntries(list: NetEntry[], root = store.dataDir()): OpResult {
  return applyOps([{ kind: 'net-replace', list }], root);
}

function readSnapshot<T>(file: string, empty: T): T {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T : empty;
}

function withSnapshots(files: string[], commit: () => void): void {
  const old = files.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  try { commit(); }
  catch (error) {
    for (const [i, file] of files.entries()) {
      const content = old[i];
      if (content === null) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) {
        writeAtomic(file, content);
      }
    }
    throw error;
  }
}

export function publishCatalogSnapshot(items: PublicTitle[], ratings: CatalogRatingIndex): void {
  const catalog = path.join(store.dataDir(), 'all.json');
  const sources = path.join(store.dataDir(), 'catalog-score-sources.json');
  withSnapshots([catalog, sources], () => replaceCatalog(items, () => {
    writeJson(catalog, items);
    writeJson(sources, ratings);
  }));
}

export function publishScannedFolder(folder: string, incoming: Array<NetEntry & { dav: string }>): void {
  const file = netPath(store.dataDir());
  const indexFile = store.indexPath();
  const old = readSnapshot<NetEntry[]>(file, []);
  const index = readSnapshot<Array<Record<string, unknown>>>(indexFile, []);
  if (!Array.isArray(old) || !Array.isArray(index)) throw new Error('现有片库格式无效，请先恢复备份');
  const inFolder = (dav: unknown) => typeof dav === 'string' && dav.startsWith(folder + '/');
  const oldByPath = new Map(old.map(row => [row.dav, row]));
  const scanned = incoming.map(row => {
    const previous = oldByPath.get(row.dav);
    const entry = {
      ...previous, ...row, title: previous?.title || row.title, kind: previous?.kind || row.kind,
      updatedAt: previous?.updatedAt || row.updatedAt,
    };
    return { ...entry, ...normEntry(entry), dav: row.dav };
  });
  const current = new Set(scanned.map(row => row.dav));
  const removed = old.flatMap(row => inFolder(row.dav) && row.dav && !current.has(row.dav) ? [row.dav] : []);
  const removedPaths = new Set(removed);
  const oldIndex = new Map(index.map(row => [row.DavPath || row.dav, row]));
  const nextIndex = [...index.filter(row => {
    const dav = row.DavPath || row.dav;
    return typeof dav !== 'string' || (!current.has(dav) && !removedPaths.has(dav));
  }), ...scanned.map(row => ({
    ...oldIndex.get(row.dav), DavPath: row.dav, Title: row.title,
    NetdiskName: row.dav.split('/').at(-1), SizeGB: row.sizeGB,
  }))];
  const entries = [...old.filter(row => !inFolder(row.dav)), ...scanned];
  if (Buffer.byteLength(JSON.stringify(entries)) > MAX_JSON_BYTES) throw new Error('同步后的片库过大，请选择更具体的影片目录');
  withSnapshots([file, indexFile], () => updateScannedEntries(scanned, removed, () => {
    replaceNetEntries(entries);
    writeJson(indexFile, nextIndex);
  }));
}

export interface RefreshMoveIn {
  oldDav: string;
  newDav: string;
  sizeGB?: number;
  /** 换片后是否丢掉 net 条目让 enrich 重建（默认 true，与 G2 行为一致） */
  dropNet?: boolean;
}

export interface RefreshMoveOut {
  index: store.IndexMoveOut;
  remap: store.RemapOut;
  droppedNet: number;
}

/**
 * 换片落库的唯一入口：改索引 → 搬库 key（含快照导出）→ 丢旧 net 条目。
 * 顺序固定在这里，调用方不要再自己拼。
 */
export function applyRefreshMove(o: RefreshMoveIn): RefreshMoveOut {
  const oldDav = normDav(o.oldDav);
  const newDav = normDav(o.newDav);
  if (!oldDav || !newDav) throw new Error('oldDav/newDav required');
  const index = store.moveIndexEntry(oldDav, newDav, { sizeGB: o.sizeGB });
  const remap = store.remapDav(oldDav, newDav);
  const droppedNet = o.dropNet === false ? 0 : dropNetEntries([oldDav, newDav]);
  return { index, remap, droppedNet };
}
