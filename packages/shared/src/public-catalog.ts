import { catalogScoreKey, type CatalogRatingIndex } from './catalog-rating.ts';

export type PublicTitle = {
  id: string; title: string; kind: string; year: number | null; region: string;
  score: number | null; cover: string; backdrop: string; intro: string;
  epCount: number | null; colTotal: number | null; pop: number | null; genres: string[];
};

export const PUBLIC_CATALOG_URL = 'https://raw.githubusercontent.com/syiirs/dsh-movie-downloads/catalog/';
export const CATALOG_MAX_ROWS = 50_000;
const sources = new Set(['豆瓣', 'TMDB', 'IMDB', 'Bangumi']);
const imageHosts = new Set(['image.tmdb.org', 'lain.bgm.tv', 'img1.doubanio.com', 'img2.doubanio.com', 'img3.doubanio.com', 'img9.doubanio.com']);
const safeText = (value: unknown, limit: number): string =>
  typeof value === 'string' && !/(?:https?:\/\/|file:\/\/|磁力链接|提取码|refresh_token|(?:^|\s)[a-z]:[\\/])/i.test(value)
    ? value.trim().slice(0, limit) : '';

function image(value: unknown): string {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' && imageHosts.has(u.hostname) && !u.port && !u.username && !u.password &&
      !u.search && !u.hash && u.pathname.length <= 400 ? u.href : '';
  } catch { return ''; }
}

function number(value: unknown, limit: number): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= limit ? n : null;
}

export function projectCatalog(rows: unknown, ratingSources: unknown): { items: PublicTitle[]; ratings: CatalogRatingIndex } {
  if (!Array.isArray(rows) || !rows.length || rows.length > CATALOG_MAX_ROWS) throw new Error('全网目录条数无效');
  const originalRatings = ratingSources && typeof ratingSources === 'object' ? ratingSources as Record<string, unknown> : {};
  const ratings: CatalogRatingIndex = Object.create(null);
  const ids = new Set<string>();
  const items = rows.map(raw => {
    if (!raw || typeof raw !== 'object') throw new Error('全网目录条目无效');
    const row = raw as Record<string, unknown>;
    const id = String(row.id ?? '');
    const title = safeText(row.title, 180);
    if (!/^[a-z\d][a-z\d_.:-]{0,79}$/i.test(id) || ids.has(id) || !title) throw new Error('全网目录存在无效或重复片名');
    ids.add(id);
    const backdrop = image(row.backdrop);
    const item: PublicTitle = {
      id, title, kind: safeText(row.kind, 24), year: number(row.year, 2200), region: safeText(row.region, 100),
      score: number(row.score, 10), cover: image(row.cover) || backdrop, backdrop,
      intro: safeText(row.intro, 1400), epCount: number(row.epCount, 100_000), colTotal: number(row.colTotal, 100_000),
      pop: number(row.pop, 1e9), genres: Array.isArray(row.genres) ? row.genres.slice(0, 16).map(x => safeText(x, 32)).filter(Boolean) : [],
    };
    const record = originalRatings[id];
    if (Array.isArray(record) && record[0] === catalogScoreKey(row) && sources.has(record[1])) {
      ratings[id] = [catalogScoreKey(item), record[1]];
    }
    return item;
  });
  return { items, ratings };
}
