/**
 * 文件缓存统一实现（统一 #4）。
 *
 * 以前 `credits.json`、`cand.json`、`tmdb-lookup.json`、`probe.json` 各写一套
 * 「读 JSON → 看时间戳 → 过期重取 → 落盘」，TTL 语义、负缓存、失败处理各不相同。
 * 这里只保留一个实现：按 key 存 `{at, v}`，TTL 可固定也可按需计算。
 *
 * 约定：
 *   - 读失败/**坏 JSON** 一律当空，不抛；
 *   - 写失败静默（缓存坏了不影响业务）；
 *   - `get()` 过期返回 null，`getStale()` 不看过期（可用于「取不到时退回旧值」）。
 */
import { readJsonSafe, writeJson } from '../db/atomic.ts';

export interface CacheSlot<T> {
  at: number;
  v: T;
}

export type CacheStore<T> = Record<string, CacheSlot<T>>;

export interface FileCacheOptions<T> {
  /** 文件路径（每次调用都会重新求值，便于测试切目录） */
  file: () => string;
  /** 固定 TTL，或按 key 计算的动态 TTL */
  ttlMs: number | (() => number);
  /** 落盘前归一（可选） */
  normalize?: (v: unknown) => T;
}

export interface FileCache<T> {
  read: () => CacheStore<T>;
  get: (key: string) => T | null;
  getStale: (key: string) => T | null;
  set: (key: string, v: T) => void;
  setEmpty: (key: string) => void;
  del: (key: string) => boolean;
  write: (store: CacheStore<T>) => void;
  stats: () => { entries: number; fresh: number };
}

export function createFileCache<T>(opts: FileCacheOptions<T>): FileCache<T> {
  const ttl = () => (typeof opts.ttlMs === 'function' ? opts.ttlMs() : opts.ttlMs);
  const norm = (v: unknown): T => (opts.normalize ? opts.normalize(v) : (v as T));

  const read = (): CacheStore<T> => {
    const raw = readJsonSafe<Record<string, unknown>>(opts.file(), {});
    const out: CacheStore<T> = {};
    for (const [k, slot] of Object.entries(raw || {})) {
      const s = slot as { at?: number; v?: unknown; items?: unknown };
      const at = Number(s?.at || 0);
      // 兼容老格式（credits.json 历史上是 {at, items}）
      const val = 'v' in (s || {}) ? s.v : (s as { items?: unknown })?.items;
      out[k] = { at, v: norm(val) };
    }
    return out;
  };

  const write = (store: CacheStore<T>) => {
    try {
      writeJson(opts.file(), store);
    } catch {
      /* 缓存写失败不影响业务 */
    }
  };

  const fresh = (slot: CacheSlot<T> | undefined) => !!slot && Date.now() - Number(slot.at || 0) < ttl();

  return {
    read,
    write,
    get(key) {
      const slot = read()[key];
      return fresh(slot) ? slot!.v : null;
    },
    getStale(key) {
      const slot = read()[key];
      return slot ? slot.v : null;
    },
    set(key, v) {
      const store = read();
      store[key] = { at: Date.now(), v };
      write(store);
    },
    setEmpty(key) {
      const store = read();
      store[key] = { at: Date.now(), v: norm([]) };
      write(store);
    },
    del(key) {
      const store = read();
      if (!(key in store)) return false;
      delete store[key];
      write(store);
      return true;
    },
    stats() {
      const store = read();
      const all = Object.values(store);
      return { entries: all.length, fresh: all.filter((s) => fresh(s)).length };
    },
  };
}
