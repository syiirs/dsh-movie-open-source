/**
 * 领域值规范化（统一 #3）。
 *
 * 同一概念在数据里出现过多种写法，已经害过我们：
 *   - kind: `电影` / `剧集`（中文）与 `movie` / `tv`（TMDB 原始）
 *   - year: 数字 2018 与字符串 "2018"（enrich 把 net.json 全写成字符串，
 *     重建后与 index.json 不一致）
 * 所有「写进 data/*.json 或库」的入口都必须先过这里，读侧不再各写兼容。
 */

const MOVIE = new Set(['movie', 'movies', 'film', '电影']);
const TV = new Set(['tv', 'series', 'show', '剧集', '电视剧', '剧']);

/** 统一成 `电影` | `剧集`；无法判断时回退 fallback */
export function kindOf(v: unknown, fallback = '剧集'): string {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return fallback;
  if (MOVIE.has(s)) return '电影';
  if (TV.has(s)) return '剧集';
  return fallback;
}

/** 统一成年份数字；非法/缺失返回 null（不要写空串或 NaN） */
export function yearOf(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const m = String(v).match(/(19|20)\d{2}/);
  if (!m) return null;
  const n = Number(m[0]);
  return n >= 1900 && n <= 2100 ? n : null;
}

/** 体积统一为 GB 数字（保留两位），用于 index/net 对齐 */
export function sizeGBOf(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}
