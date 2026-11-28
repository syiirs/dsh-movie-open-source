import path from 'node:path';
import { getSetting } from './settings.ts';
import { createFileCache, type CacheStore } from './lib/cache.ts';
import { dataDir } from './db/store.ts';
import { castOf, type Credit } from './tmdb.ts';

/**
 * 人员表缓存（data/credits.json），落盘与 ttlMs() 逻辑统一走 lib/cache.ts。
 *
 * 详情页只在「取到人员表且头像能显示」时才展示，所以这里必须能区分三种结果：
 *   有数据 → items.length > 0
 *   确定查不到（TMDB 没有该片/没有演员）→ items = []，ttlMs() 内不再重试（负缓存）
 *   查询失败（网络/熔断）→ 不落盘，下次还能再试
 */

function ttlMs(): number {
  return Number(getSetting('castTtlDays', 7)) * 86_400_000;
}
function maxItems(): number {
  return Number(getSetting('castMax', 12));
}

function keyOf(dav: string, title: string, year?: number, kind?: string): string {
  const d = String(dav || '').trim();
  if (d && kind === '电影') return JSON.stringify([d, title, year || 0, kind]);
  if (d) return d;
  return `${String(title || '').trim()}|${year || ''}|${kind || ''}`;
}

function normalize(items: unknown): Credit[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((it) => ({
      name: String((it as Credit)?.name || '').trim(),
      role: String((it as Credit)?.role || '').trim(),
      profile: String((it as Credit)?.profile || '').trim(),
    }))
    .filter((it) => it.name)
    .slice(0, maxItems());
}

const cache = createFileCache<Credit[]>({
  file: () => path.join(dataDir(), 'credits.json'),
  ttlMs: ttlMs(),
  normalize,
});

/** 原始缓存（保留给诊断/CLI 用） */
export function readCastCache(): CacheStore<Credit[]> {
  return cache.read();
}

export interface CastOut {
  items: Credit[];
  cached: boolean;
  /** 取数失败（网络/熔断/TMDB 不可达），与「查不到人」区分开 */
  failed: boolean;
}

/** 读缓存；过期或不存在则现查一次并落盘。 */
export async function castFor(
  dav: string,
  title: string,
  year?: number,
  kind?: string,
  fetchCast: typeof castOf = castOf,
): Promise<CastOut> {
  const name = String(title || '').trim();
  if (!name) return { items: [], cached: false, failed: false };
  const k = keyOf(dav, name, year, kind);
  const hit = cache.get(k);
  if (hit) return { items: hit, cached: true, failed: false };

  const items = await fetchCast(name, year, kind, maxItems());
  if (items === null) {
    // 失败不落盘：网络恢复后还能再试
    return { items: [], cached: false, failed: true };
  }
  cache.set(k, normalize(items));
  return { items: normalize(items), cached: false, failed: false };
}

/** 批量预热用：只读不写。 */
export function getCached(dav: string, title: string, year?: number, kind?: string): Credit[] | null {
  return cache.get(keyOf(dav, title, year, kind));
}

export function castStats(): { titles: number; withItems: number } {
  const store = readCastCache();
  const all = Object.values(store);
  return {
    titles: all.length,
    withItems: all.filter((e) => normalize(e.v).length > 0).length,
  };
}
