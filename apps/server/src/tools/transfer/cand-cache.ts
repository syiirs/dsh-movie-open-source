/**
 * 换片候选缓存：把 `site.ts` 搜到的分享链接落盘，换片先查库、未命中再搜。
 *
 * 目的不是提速（一次搜索才 20 秒），而是**降级路径**：ego 起不来、站点改版、
 * 或者干脆没网时，上一次的候选仍能拿来转存；同时留档「用过的链接」，便于回退和复盘。
 *
 * 文件：`data/cand.json`（`DSH_DATA_DIR` 可覆盖），键是归一化后的搜索词。
 */

import fs from 'node:fs';
import { getSetting } from '../../settings.ts';
import { readJsonSafe, writeJson } from '../../db/atomic.ts';
import path from 'node:path';
import { DATA_DIR } from '../paths.ts';

const DEFAULT_DATA_DIR = DATA_DIR;
/** 默认 14 天；过期条目不再主动使用，但 ego 失败时仍可当兜底 */
const TTL_DAYS_DEFAULT = 14;
const ttlDefault = () => getSetting('candTtlDays', TTL_DAYS_DEFAULT);

export interface CachedLink {
  href: string;
  text: string;
}

export interface CandEntry {
  /** 原始搜索词 */
  title: string;
  /** 落盘时间（ISO） */
  at: string;
  detail?: { h: string; t: string };
  links: CachedLink[];
  /** 最近一次真正转存成功的链接 */
  used?: { href: string; text: string; at: string };
}

export type CandStore = Record<string, CandEntry>;

function dataDir(): string {
  // 每次调用重新解析：测试会在 import 之后再改 DSH_DATA_DIR
  return process.env.DSH_DATA_DIR || process.env.DSH_DATA || DEFAULT_DATA_DIR;
}

export function cacheFile(): string {
  return path.join(dataDir(), 'cand.json');
}

/** 搜索词归一化：忽略空白/标点/大小写，避免「与神同行 」和「与神同行」分成两条 */
export function cacheKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[\s·・_.\-—+|/【】()（）[\]「」『』:：,，]+/g, '');
}

export function readStore(): CandStore {
  // 落盘格式保持 {title, at, links} 不变（换格式要迁移存量候选），只把 IO 收敛到 atomic.ts
  const o = readJsonSafe<CandStore>(cacheFile(), {});
  return o && typeof o === 'object' ? o : {};
}

export function writeStore(store: CandStore): void {
  try {
    writeJson(cacheFile(), store, true);
  } catch {
    /* 缓存写失败不影响换片 */
  }
}

function ageDays(at: string): number {
  const t = Date.parse(at);
  return Number.isFinite(t) ? (Date.now() - t) / 86400000 : Infinity;
}

/** 命中未过期的候选；没有或过期返回 null */
export function getCached(title: string, ttlDays = ttlDefault()): CandEntry | null {
  const e = readStore()[cacheKey(title)];
  if (!e || !Array.isArray(e.links) || !e.links.length) return null;
  return ageDays(e.at) <= ttlDays ? e : null;
}

/** 不看过期时间（ego/站点不可用时的兜底路径） */
export function getStale(title: string): CandEntry | null {
  const e = readStore()[cacheKey(title)];
  return e && Array.isArray(e.links) && e.links.length ? e : null;
}

export function putCached(title: string, links: CachedLink[], detail?: { h: string; t: string }): void {
  const clean = (links || []).filter((l) => l && l.href);
  if (!clean.length) return;
  const store = readStore();
  const key = cacheKey(title);
  const prev = store[key];
  const detailNext = detail || prev?.detail;
  store[key] = {
    title: String(title),
    at: new Date().toISOString(),
    ...(detailNext ? { detail: detailNext } : {}),
    links: clean.map((l) => ({ href: l.href, text: l.text })),
    ...(prev?.used ? { used: prev.used } : {}),
  };
  writeStore(store);
}

/** 记录真正转存成功的那条（回退/复盘用） */
export function markUsed(title: string, href: string, text: string): void {
  const store = readStore();
  const e = store[cacheKey(title)];
  if (!e) return;
  e.used = { href, text: String(text || '').slice(0, 200), at: new Date().toISOString() };
  writeStore(store);
}

/** 缓存里的候选全失效时调用，下次自动重新搜索 */
export function invalidate(title: string): void {
  const store = readStore();
  const key = cacheKey(title);
  if (!(key in store)) return;
  delete store[key];
  writeStore(store);
}

export function cacheStats(): { entries: number; links: number; file: string } {
  const s = readStore();
  const keys = Object.keys(s);
  return {
    entries: keys.length,
    links: keys.reduce((n, k) => n + (s[k].links?.length || 0), 0),
    file: cacheFile(),
  };
}
