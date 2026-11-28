import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../tools/paths.ts';
import { readJsonSafe } from '../db/atomic.ts';
import { catalogScoreKey, type CatalogRatingIndex, type MediaRating, type MediaRatings } from '../../../../packages/shared/src/catalog-rating.ts';

const catalogPath = path.join(DATA_DIR, 'all.json');
const sourcesPath = path.join(DATA_DIR, 'catalog-score-sources.json');
const stamp = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs || 0;
const identity = (it: { title?: unknown; year?: unknown; kind?: unknown }) => JSON.stringify([
  String(it.title || '').normalize('NFKC').trim().replace(/\s+/g, ' '), Number(it.year) || 0,
  it.kind === '电影' ? '电影' : '剧集',
]);
let cache: { key: string; sources: CatalogRatingIndex; byIdentity: Map<string, MediaRating[]> } | undefined;

function load() {
  const key = `${stamp(catalogPath)}:${stamp(sourcesPath)}`;
  if (cache?.key === key) return cache;
  const sources = readJsonSafe<CatalogRatingIndex>(sourcesPath, {});
  let rows: any[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8').replace(/^\uFEFF/, ''));
    rows = Array.isArray(raw) ? raw : [];
  } catch { /* 目录尚未生成 */ }
  const byIdentity = new Map<string, MediaRating[]>();
  for (const row of rows) {
    if (!row?.year || !(Number(row.score) > 0)) continue;
    const source = sources[String(row.id)];
    if (!source || source[0] !== catalogScoreKey(row)) continue;
    const id = identity(row);
    const scores = byIdentity.get(id) || [];
    scores.push({ value: Number(row.score), source: source[1] });
    byIdentity.set(id, scores);
  }
  cache = { key, sources, byIdentity };
  return cache;
}

function verifiedCatalogRatings(it: { title?: unknown; year?: unknown; kind?: unknown }): MediaRating[] {
  if (!Number(it.year)) return [];
  const found = load().byIdentity.get(identity(it)) || [];
  return found.filter(rating => found.every(other => other.source !== rating.source || other.value === rating.value));
}

export function catalogRatings(it: { id?: unknown; title?: unknown; year?: unknown; score?: unknown }): MediaRatings {
  const record = load().sources[String(it.id)];
  const value = Number(it.score) || 0;
  return { primary: value > 0 ? { value, source: record?.[0] === catalogScoreKey(it) ? record[1] : null } : null, secondary: null };
}

/** 主评分始终对应列表排序用的 score，附加评分需要同一作品及明确来源。 */
export function libraryRatings(it: any, override?: any, part?: boolean): MediaRatings {
  const sources = verifiedCatalogRatings(it);
  const value = Number(it.score) || 0;
  const imdb = Number(it.imdbScore || it.imdb) || 0;
  const fromTmdb = value > 0 && (part ? !!it.at && value === imdb : !!override?.metaAt && value === Number(override.score) && value === Number(override.imdbScore));
  const fromImdb = imdb > 0 && typeof it.imdb === 'string' && /^tt\d+$/.test(it.imdb) && !fromTmdb;
  if (fromImdb) sources.push({ value: imdb, source: 'IMDB' });
  const source = fromTmdb ? 'TMDB' : sources.find(score => score.value === value)?.source || null;
  const primary: MediaRating | null = value > 0 ? { value, source } : null;
  const alternatives = sources.filter(rating => rating.source !== primary?.source && (primary?.source || Number(rating.value.toFixed(1)) !== Number(primary?.value.toFixed(1))));
  const secondary = alternatives.find(rating => rating.source === '豆瓣') || alternatives.find(rating => rating.source === 'IMDB') || alternatives[0] || null;
  return { primary, secondary };
}
