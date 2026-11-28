/**
 * TMDB 剧集/电影状态查询（带内存 + 落盘缓存）。
 * 用于给「全网」卡片补 已完结/更新中 与 共 N 季，以及网盘卡的季分母。
 * 密钥来自 skill 目录的 tmdb_key.txt（或环境变量 TMDB_KEY）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from './settings.ts';
import { dataFile } from './tools/paths.ts';
import { requestTmdb } from './tmdb-transport.ts';

const KEY_FILE = process.env.TMDB_KEY_FILE || (process.env.SKILL_DIR ? path.join(process.env.SKILL_DIR, 'tmdb_key.txt') : dataFile('tmdb_key.txt'));
// 跟随数据目录（DSH_DATA_DIR / DSH_ROOT）：夹具/子 agent 的服务不能把缓存写进仓库的 data/
const CACHE_FILE = dataFile('tvstatus.json');
const TTL = 7 * 24 * 3600_000;
const API = 'https://api.themoviedb.org/3';

export interface TvInfo {
  seasons: number;
  episodes: number;
  status: string; // Ended / Canceled / Returning Series / Released / ...
  year?: number;
  at: number;
  seasonEpisodes?: Record<number, number>;
}

type Cache = Record<string, TvInfo>;
let cache: Cache | null = null;
let dirty = false;
let fileKey: string | null | undefined;
let connection: string | undefined;

function apiKey(): string | null {
  if (fileKey === undefined) {
    try { fileKey = fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { fileKey = null; }
  }
  const key = getSetting('tmdbKey', '') || process.env.TMDB_KEY?.trim() || fileKey || null;
  const nextConnection = JSON.stringify([key, getSetting('tmdbProxy', process.env.https_proxy || process.env.HTTPS_PROXY || '')]);
  if (connection !== nextConnection) {
    connection = nextConnection;
    resetTmdbBreaker();
  }
  return key;
}

export async function testTmdbConnection(): Promise<boolean> {
  const key = apiKey();
  if (!key || !/^[a-f0-9]{32}$/i.test(key)) return false;
  try {
    const result = await requestTmdb(`${API}/configuration?api_key=${key}`, AbortSignal.timeout(timeoutMs()));
    if (result.ok) await result.json();
    return result.ok;
  } catch {
    return false;
  }
}

function load(): Cache {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) as Cache; } catch { cache = {}; }
  return cache;
}

let saveTimer: NodeJS.Timeout | null = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!dirty || !cache) return;
    dirty = false;
    try {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    } catch { /* 缓存写失败不影响查询 */ }
  }, 800);
}

/** 「权力的游戏 第一季」→「权力的游戏」 */
function baseTitle(t: string): string {
  return String(t || '')
    .replace(/[（(][^）)]*[)）]/g, ' ')
    .replace(/\s*(第\s*[0-9零一二三四五六七八九十]+\s*[季部集期]|Season\s*\d+|S\d{1,2})\s*$/i, '')
    .replace(/[\s:：\-—]+$/g, '')
    .trim();
}

/**
 * TMDB 在部分网络下会被墙：单请求 8s 超时会让首屏每张卡片都卡一次（访问日志里见过 8003ms）。
 * 这里做两层防护——失败过的 URL 10 分钟内直接返回 null；连续失败 3 次熔断 5 分钟，期间全部秒回。
 */
const timeoutMs = () => getSetting('tmdbTimeoutMs', Number(process.env.TMDB_TIMEOUT_MS || 2500));
const FAIL_TTL_MS = Number(process.env.TMDB_FAIL_TTL_MS || 10 * 60_000);
const BREAKER_AFTER = 3;
const BREAKER_MS = Number(process.env.TMDB_BREAKER_MS || 5 * 60_000);
const failUntil = new Map<string, number>();
let breakerUntil = 0;
let breakerFails = 0;

export function tmdbHealth() {
  return {
    breaker: Date.now() < breakerUntil,
    breakerUntil: breakerUntil || 0,
    failedUrls: failUntil.size,
    timeoutMs: timeoutMs(),
  };
}

/** 仅供测试：清空熔断与失败缓存 */
export function resetTmdbBreaker() {
  failUntil.clear();
  breakerUntil = 0;
  breakerFails = 0;
}

async function getJson(url: string): Promise<any> {
  const now = Date.now();
  if (now < breakerUntil) return null;
  if (now < (failUntil.get(url) || 0)) return null;
  if (failUntil.size > 500) failUntil.clear(); // 别让 URL 表无限长

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs());
  try {
    const r = await requestTmdb(url, ctl.signal);
    if (!r.ok) {
      failUntil.set(url, now + FAIL_TTL_MS);
      return null;
    }
    breakerFails = 0;
    return await r.json();
  } catch {
    failUntil.set(url, now + FAIL_TTL_MS);
    breakerFails += 1;
    if (breakerFails >= BREAKER_AFTER) {
      breakerUntil = Date.now() + BREAKER_MS;
      breakerFails = 0;
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pick(result: any[], title: string, year?: number): any | null {
  if (!result?.length) return null;
  // 中文片名常有「的」和标点差异（机智医生生活 / 机智的医生生活），归一化时一并抹掉，否则 pick 永远只得 0 分
  const norm = (s: string) =>
    String(s || '')
      .replace(/[\s:：·,，、。.．\-—!！?？'"”‘’()（）\[\]【】]/g, '')
      .replace(/的/g, '')
      .toLowerCase();
  const target = norm(title);
  const scored = result.slice(0, 8).map((r) => {
    const name = norm(r.name || r.title || r.original_name || r.original_title);
    let score = 0;
    if (name === target) score += 100;
    else if (name.includes(target) || target.includes(name)) score += 60;
    const y = Number(String(r.first_air_date || r.release_date || '').slice(0, 4)) || 0;
    if (year && y) score += Math.max(0, 20 - Math.abs(y - year) * 4);
    score += Math.min(10, Number(r.popularity || 0) / 20);
    return { r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].score >= 60 ? scored[0].r : null;
}

/** 允许语言与标点差异，片名中的数字和字词仍必须相同。 */
export function tmdbTitleKey(value: unknown): string {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
}

export interface CollectionFilm {
  id: number;
  title: string;
  originalTitle: string;
  releaseDate: string;
}

async function collectionFilms(cid: number): Promise<CollectionFilm[] | null> {
  const key = apiKey();
  if (!cid || !key || !/^[a-f0-9]{32}$/i.test(key)) return null;
  const j = await getJson(`${API}/collection/${cid}?api_key=${key}&language=zh-CN`);
  if (!Array.isArray(j?.parts)) return null;
  const films = j.parts.filter((p: any) => Number(p?.id) > 0).map((p: any) => ({
    id: Number(p.id), title: String(p.title || ''), originalTitle: String(p.original_title || ''),
    releaseDate: String(p.release_date || '').trim(),
  }));
  return films.length ? films : null;
}

export async function movieCollectionFilms(movieId: number): Promise<CollectionFilm[] | null> {
  const key = apiKey();
  if (!movieId || !key || !/^[a-f0-9]{32}$/i.test(key)) return null;
  const m = await getJson(`${API}/movie/${movieId}?api_key=${key}&language=zh-CN`);
  const cid = Number(m?.belongs_to_collection?.id) || 0;
  if (!cid) return null;
  await new Promise(resolve => setTimeout(resolve, 260));
  return collectionFilms(cid);
}

function releasedCount(films: CollectionFilm[] | null): number | null {
  const today = new Date().toISOString().slice(0, 10);
  const dated = films?.filter(p => p.releaseDate) || [];
  return dated.length ? new Set(dated.filter(p => p.releaseDate <= today).map(p => p.id)).size : null;
}

/** 按电影 id 找它所属的合集，再算「已上映」部数（collections.json 缺这条时兜底） */
export async function collectionReleasedOfMovie(movieId: number): Promise<number | null> {
  return releasedCount(await movieCollectionFilms(movieId));
}

/** 合集全部缺上映日期时返回 null，由调用方沿用之前的总数。 */
export async function collectionReleased(cid: number): Promise<number | null> {
  return releasedCount(await collectionFilms(cid));
}

function tvCacheKey(name: string, year: number | undefined, kind: string): string {
  return `${kind === '电影' ? 'm' : 't'}:${name.toLowerCase()}:${year || ''}`;
}

export function cachedTvInfo(title: string, year?: number, kind = '剧集'): TvInfo | null {
  return load()[tvCacheKey(baseTitle(title), year, kind)] || null;
}

export async function tvInfo(title: string, year?: number, kind = '剧集', season?: number): Promise<TvInfo | null> {
  const c = load();
  const name = baseTitle(title);
  if (!name) return null;
  const ck = tvCacheKey(name, year, kind);
  const hit = c[ck];
  if (hit && Date.now() - hit.at < TTL && (!season || hit.seasonEpisodes)) return hit;

  const key = apiKey();
  if (!key) return hit || null;

  const type = kind === '电影' ? 'movie' : 'tv';
  const search = await getJson(`${API}/search/${type}?api_key=${key}&language=zh-CN&query=${encodeURIComponent(name)}${year && !season ? `&year=${year}` : ''}`);
  if (!search) return hit || null;
  const found = pick(search?.results || [], name, year);
  if (!found) return null;

  const detail = await getJson(`${API}/${type}/${found.id}?api_key=${key}&language=zh-CN`);
  if (!detail) return hit || null;

  const info: TvInfo = {
    seasons: Number(detail.number_of_seasons || 0),
    episodes: Number(detail.number_of_episodes || 0),
    status: String(detail.status || ''),
    year: Number(String(detail.first_air_date || detail.release_date || '').slice(0, 4)) || undefined,
    at: Date.now(),
    seasonEpisodes: Object.fromEntries((Array.isArray(detail.seasons) ? detail.seasons : [])
      .filter((entry: any) => Number(entry?.season_number) > 0 && Number(entry.episode_count) > 0)
      .map((entry: any) => [entry.season_number, Number(entry.episode_count)])),
  };
  c[ck] = info;
  dirty = true;
  save();
  return info;
}

/**
 * B5/B7：一次查回 TMDB id 与主产国 —— region 校正与 collections.json 归属都用它。
 * 失败返回 null（调用方保留原值）。
 */
export async function lookup(title: string, year?: number, kind = '剧集'): Promise<{ id: number; origin: string[] } | null> {
  const key = apiKey();
  const name = baseTitle(title);
  if (!key || !name) return null;
  const type = kind === '电影' ? 'movie' : 'tv';
  const search = await getJson(
    `${API}/search/${type}?api_key=${key}&language=zh-CN&query=${encodeURIComponent(name)}${year ? `&year=${year}` : ''}`,
  );
  const results: any[] = Array.isArray(search?.results) ? search.results : [];
  const sameName = tmdbTitleKey(name);
  const exactMovies = type === 'movie' ? results.filter(r =>
    (!year || Number(String(r.release_date || '').slice(0, 4)) === year) &&
    [r.title, r.original_title].some(value => tmdbTitleKey(value) === sameName)) : [];
  const found = type === 'movie' ? (exactMovies.length === 1 ? exactMovies[0] : null) : pick(results, name, year);
  if (!found) return null;
  // 搜索结果里的 origin_country 常常为空，拉一次详情
  const detail = await getJson(`${API}/${type}/${found.id}?api_key=${key}&language=zh-CN`);
  const list = detail?.origin_country;
  return { id: Number(found.id) || 0, origin: Array.isArray(list) ? list.map(String).filter(Boolean) : [] };
}

/** B5：只要主产国列表。 */
export async function originCountries(title: string, year?: number, kind = '剧集'): Promise<string[] | null> {
  const hit = await lookup(title, year, kind);
  return hit && hit.origin.length ? hit.origin : null;
}

/** 详情页人员表用：主要演员 + 导演，最多 limit 个；拉不到返回 null。 */
export interface Credit {
  name: string;
  role: string;
  /** 头像原图地址（前端再走 /img?u= 代理缓存）；没有头像为空串 */
  profile: string;
}

const IMG_BASE = 'https://image.tmdb.org/t/p/w185';

function profileOf(p: unknown): string {
  const s = String(p || '').trim();
  return s ? IMG_BASE + s : '';
}

export interface CoverHit {
  id: number;
  name: string;
  originalName?: string;
  year?: number;
  cover: string;
  score?: number;
  overview?: string;
  backdrop?: string;
  kind?: string;
}

/** 改名时给候选封面：按标题搜 TMDB，返回多张海报供人选 */
export async function searchCovers(title: string, year?: number, kind = '剧集', limit = 8): Promise<CoverHit[]> {
  const key = apiKey();
  const name = baseTitle(title);
  if (!key || !name) return [];
  const type = kind === '电影' ? 'movie' : 'tv';
  const j = await getJson(
    `${API}/search/${type}?api_key=${key}&language=zh-CN&query=${encodeURIComponent(name)}${year ? `&year=${year}` : ''}`,
  );
  const rs: any[] = Array.isArray(j?.results) ? j.results : [];
  const hits: CoverHit[] = [];
  for (const r of rs) {
    if (!r?.poster_path) continue;
    const nm = String(r.title || r.name || '').trim();
    const kd = type === 'movie' ? '电影' : '剧集';
    if (!nm) continue;
    const y = Number(String(r.release_date || r.first_air_date || '').slice(0, 4)) || undefined;
    hits.push({
      kind: kd as any,
      id: Number(r.id),
      name: nm,
      originalName: String(r.original_title || r.original_name || '').trim(),
      year: y,
      score: Number(r.vote_average) || 0,
      overview: String(r.overview || ''),
      cover: `https://image.tmdb.org/t/p/w342${r.poster_path}`,
      backdrop: r.backdrop_path ? `https://image.tmdb.org/t/p/w780${r.backdrop_path}` : undefined,
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

export async function castOf(
  title: string,
  year?: number,
  kind = '剧集',
  limit = 8,
): Promise<Credit[] | null> {
  const key = apiKey();
  const name = baseTitle(title);
  if (!key || !name) return null;
  const type = kind === '电影' ? 'movie' : 'tv';
  const search = await getJson(
    `${API}/search/${type}?api_key=${key}&language=zh-CN&query=${encodeURIComponent(name)}${year ? `&year=${year}` : ''}`,
  );
  const found = pick(search?.results || [], name, year);
  if (!found) return []; // 搜索通了但没这部片：算「查不到」，上层落负缓存

  // 剧集用 aggregate_credits 才能拿到全剧演员（credits 只给当前季）
  const url =
    type === 'movie'
      ? `${API}/movie/${found.id}/credits?api_key=${key}&language=zh-CN`
      : `${API}/tv/${found.id}/aggregate_credits?api_key=${key}&language=zh-CN`;
  const cr = await getJson(url);
  if (!cr) return null;

  const out: Credit[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(cr.cast) ? cr.cast : []) {
    if (out.length >= limit) break;
    const nm = String(c?.name || '').trim();
    if (!nm || seen.has(nm)) continue;
    seen.add(nm);
    const role = String(
      (Array.isArray(c.roles) && c.roles[0] && c.roles[0].character) || c.character || '',
    )
      .replace(/^\(.*\)$/, '')
      .trim();
    out.push({ name: nm, role, profile: profileOf(c.profile_path) });
  }
  const crew = Array.isArray(cr.crew) ? cr.crew : [];
  const director = crew.find((c: any) => String(c?.job || '') === 'Director');
  if (director && out.length < limit && !seen.has(String(director.name || ''))) {
    out.push({
      name: String(director.name || '').trim(),
      role: '导演',
      profile: profileOf(director.profile_path),
    });
  }
  return out; // 可能为空数组：TMDB 有这部片但没演员/没头像，按「查不到」处理
}

export function cacheStats(): { size: number } {
  return { size: Object.keys(load()).length };
}

export interface MetaDetail { kind: string; score: number; genres: string[]; overview: string; runtime: number; year?: number; episodes?: number; seasons?: number }

/** 按 TMDB id 拉详情，一次拿全元数据（评分/类型/简介/片长/年份） */
export async function detailOf(kind: string, id: number): Promise<MetaDetail | null> {
  const t = kind === '电影' ? 'movie' : 'tv';
  const j = await getJson(`${API}/${t}/${id}?api_key=${apiKey()}&language=zh-CN`);
  if (!j) return null;
  const genres = Array.isArray(j.genres) ? j.genres.map((g: any) => String(g.name)) : [];
  const date = String(j.release_date || j.first_air_date || "");
  const year = date ? Number(date.slice(0, 4)) : undefined;
  return {
    kind: t === 'movie' ? '电影' : '剧集',
    score: Number(j.vote_average) || 0,
    genres,
    overview: String(j.overview || ""),
    runtime: Number(j.runtime) || 0,
    year,
    episodes: Number(j.number_of_episodes) || 0,
    seasons: Number(j.number_of_seasons) || 0,
  };
}
