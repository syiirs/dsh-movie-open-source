/** mpvplay:// 协议参数构造（唯一真源，避免各处手拼字符串）。 */

export type PlayScope = 'tv' | 'movie';

export function groupInScope(type: string, scope: PlayScope): boolean {
  const tv = type === 'season' || type === 'special';
  return scope === 'tv' ? tv : !tv;
}

export interface PlayArgs {
  dav: string;
  interp?: 0 | 1;
  mode?: 'season' | 'epi';
  season?: number;
  start?: number;
  ep?: number;
  resume?: boolean;
  scope?: PlayScope;
  t?: number;
  file?: string;
}

const enc = (v: string) => encodeURIComponent(v);

export function buildPlayUrl(a: PlayArgs): string {
  const q: string[] = [];
  q.push(`interp=${a.interp ?? 0}`);
  if (a.mode) q.push(`mode=${a.mode}`);
  if (a.season) q.push(`season=${a.season}`);
  if (a.start) q.push(`start=${a.start}`);
  if (a.ep) q.push(`ep=${a.ep}`);
  if (a.resume) q.push('resume=1');
  if (a.scope) q.push(`scope=${a.scope}`);
  if (a.t && a.t > 3) q.push(`t=${Math.floor(a.t)}`);
  if (a.file) q.push(`file=${enc(a.file)}`);
  q.push(`dav=${enc(a.dav)}`);
  return `mpvplay://play?${q.join('&')}`;
}

export function buildKindUrl(dav: string, kind: 'series' | 'movies'): string {
  return `mpvplay://kind?kind=${kind}&dav=${enc(dav)}`;
}

export function buildFetchUrl(p: { title: string; year?: string; kind?: string; score?: string | number }): string {
  const q = [`title=${enc(p.title)}`];
  if (p.year) q.push(`year=${enc(p.year)}`);
  if (p.kind) q.push(`kind=${enc(p.kind)}`);
  if (p.score !== undefined && p.score !== '') q.push(`score=${enc(String(p.score))}`);
  return `mpvplay://fetch?${q.join('&')}`;
}

export type PlaybackProvider = {
  kind: 'local-mpv';
  buildUrl: (a: PlayArgs) => string;
};

export const localMpv: PlaybackProvider = { kind: 'local-mpv', buildUrl: buildPlayUrl };
