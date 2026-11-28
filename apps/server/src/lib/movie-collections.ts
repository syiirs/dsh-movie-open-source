import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { readJsonSafe, updateJson } from '../db/atomic.ts';
import { dataFile } from '../tools/paths.ts';
import { mergePartMetas } from './part-meta.ts';
import { parseName } from './canonical.ts';
import { movieCollectionFilms, type CollectionFilm } from '../tmdb.ts';

type Snapshot = { checkedAt: number; films: CollectionFilm[] };
type Snapshots = Record<string, Snapshot>;
type Lookup = Record<string, { id?: number }>;
const snapshotFile = dataFile('movie-collections.json');
const lookupFile = dataFile('tmdb-lookup.json');
const refreshAfter = 7 * 24 * 3600_000;
const retryAfter = 10 * 60_000;

let snapshots = { mtime: -1, data: {} as Snapshots };
let lookup = { mtime: -1, data: {} as Lookup };
const nextAttempt = new Map<number, number>();
let hydrate: Promise<void> = Promise.resolve();

function reload<T>(file: string, cached: { mtime: number; data: T }, fallback: T) {
  try {
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    return mtime === cached.mtime ? cached : { mtime, data: readJsonSafe(file, fallback) || fallback };
  } catch {
    return cached;
  }
}

/** 留存全部有日期的成员，读取时才按上映日判断，避免跨日后继续显示旧分母。 */
export async function refreshMovieCollection(movieId: number): Promise<boolean> {
  const films = await movieCollectionFilms(movieId);
  if (!films?.some(film => film.releaseDate)) return false;
  updateJson<Snapshots>(snapshotFile, {}, prev => ({ ...prev, [movieId]: { checkedAt: Date.now(), films } }));
  return true;
}

function queueRefresh(movieId: number, snapshot?: Snapshot) {
  const now = Date.now();
  if ((snapshot && now - snapshot.checkedAt < refreshAfter) || (nextAttempt.get(movieId) || 0) > now) return;
  nextAttempt.set(movieId, Number.POSITIVE_INFINITY);
  hydrate = hydrate.then(async () => {
    try {
      await refreshMovieCollection(movieId);
    } catch { /* TMDB 或缓存写入失败沿用已有资料 */ }
    finally {
      nextAttempt.set(movieId, Date.now() + retryAfter);
      await delay(260);
    }
  });
}

const titleKey = (title: unknown) => String(title || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]/gu, '');
const yearOf = (film: CollectionFilm) => Number(film.releaseDate.slice(0, 4));

export function movieFileTitle(file: any) {
  const name = typeof file === 'string' ? file : file?.n || file?.path || file?.p || '';
  const stem = String(name).split(/[\\/]/).pop() || '';
  return parseName(stem.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^\d{1,2}[ ._-]+/, ''));
}

function matchFilm(films: CollectionFilm[], title: unknown, year: unknown): number | undefined {
  const key = titleKey(title);
  if (!key) return;
  const matches = films.filter(film => (!Number(year) || yearOf(film) === Number(year)) &&
    (titleKey(film.title) === key || titleKey(film.originalTitle) === key));
  if (matches.length === 1) return matches[0].id;
}

export function coveredFilms(films: CollectionFilm[], item: any): Set<number> {
  const covered = new Set<number>();
  for (const group of item.groups || []) {
    if (group.type === 'season' || !group.files?.length) continue;
    const groupId = matchFilm(films, group.meta?.title, group.meta?.year)
      ?? matchFilm(films, group.label, group.year);
    if (groupId) covered.add(groupId);
  }
  // 一个特别篇分组可能有多部作品，同一部的多个画质文件只计一个 TMDB 成员。
  for (const file of item.files || []) {
    const parsed = movieFileTitle(file);
    const id = matchFilm(films, parsed.name, parsed.year);
    if (id) covered.add(id);
  }
  return covered;
}

export function publishedMovieCollection(item: any): CollectionFilm[] | null {
  if (item.kind !== '电影') return null;
  snapshots = reload(snapshotFile, snapshots, {});
  lookup = reload(lookupFile, lookup, {});
  const movieId = item.scope ? 0 : Number(lookup.data[item.dav]?.id) || 0;
  let snapshot: Snapshot | undefined = snapshots.data[movieId];
  if (!snapshot) {
    const head = item.groups?.find((g: any) => g.type === 'part')?.meta;
    snapshot = Object.values(snapshots.data).find(entry =>
      movieId ? entry.films.some(film => film.id === movieId)
        : matchFilm(entry.films, head?.title || item.title, head?.year || item.year));
  }
  if (movieId && (snapshot || Number(item.colTotal) > 1)) queueRefresh(movieId, snapshot);
  const today = new Date().toISOString().slice(0, 10);
  const released = snapshot?.films.filter(film => film.releaseDate && film.releaseDate <= today);
  return released?.length ? [...new Map(released.map(film => [film.id, film])).values()] : null;
}

export function movieCollectionInventory(item: any): { have: number; total: number } | null {
  if (item.kind !== '电影') return null;
  // 无需给所有电影加载分部资料，有合集记录时才参与收录核对。
  const films = publishedMovieCollection(item);
  if (!films) return null;
  const have = coveredFilms(films, mergePartMetas(item)).size;
  // 老查找缓存有错绑记录；有本地视频却全都对不上合集成员时，不能沿用该合集分母。
  return { have, total: !have && item.files?.length ? 0 : films.length };
}
