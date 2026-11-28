/** 边界层：把 PowerShell 生成的松散 JSON 收敛成模型类型。 */
import type { AllItem, Group, HistItem, NetItem, Snapshot } from './models.ts';

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strArr = (v: unknown): string[] => arr(v).map(x => String(x)).filter(Boolean);

export function parseGenres(v: unknown): string[] {
  if (Array.isArray(v)) return strArr(v);
  if (typeof v === 'string' && v.trim()) return v.split(/[\/、,，]/).map(s => s.trim()).filter(Boolean);
  if (v && typeof v === 'object') return Object.keys(v).filter(k => !['Count', 'IsFixedSize', 'Value'].includes(k));
  return [];
}

export function parseGroup(raw: any): Group {
  return {
    type: raw?.type === 'part' ? 'part' : 'season',
    no: num(raw?.no) ?? 0,
    sea: num(raw?.sea),
    label: str(raw?.label) ?? '',
    year: str(raw?.year),
    cover: str(raw?.cover),
    count: num(raw?.count) ?? 0,
    sizeGB: num(raw?.sizeGB),
    files: strArr(raw?.files),
    guess: raw?.guess === true,
  };
}

export function parseNetItem(raw: any): NetItem {
  return {
    id: raw?.id ?? raw?.dav ?? '',
    title: str(raw?.title) ?? '',
    dav: str(raw?.dav) ?? '',
    kind: str(raw?.kind),
    score: raw?.score ?? undefined,
    year: str(raw?.year),
    region: str(raw?.region),
    genres: parseGenres(raw?.genres),
    tags: strArr(raw?.tags),
    cover: str(raw?.cover),
    backdrop: str(raw?.backdrop),
    overview: str(raw?.overview),
    runtime: num(raw?.runtime),
    director: str(raw?.director),
    cast: strArr(raw?.cast),
    lang: str(raw?.lang),
    released: str(raw?.released),
    votes: num(raw?.votes),
    imdb: str(raw?.imdb),
    imdbScore: num(raw?.imdbScore),
    imdbVotes: num(raw?.imdbVotes),
    groups: arr(raw?.groups).map(parseGroup),
    files: arr(raw?.files).map((f: any) => ({
      n: str(f?.n) ?? '',
      s: num(f?.s),
      ep: num(f?.ep),
      sea: num(f?.sea),
      path: str(f?.path),
    })),
    movieCount: num(raw?.movieCount),
    status: str(raw?.status),
    tvStatus: str(raw?.tvStatus),
    epTotal: num(raw?.epTotal),
    totalSeasons: num(raw?.totalSeasons),
    pop: num(raw?.pop),
    broken: str(raw?.broken),
    sizeGB: num(raw?.sizeGB),
    _src: 'net',
  };
}

export function parseAllItem(raw: any): AllItem {
  return {
    id: String(raw?.id ?? raw?.title ?? ''),
    title: str(raw?.title) ?? '',
    kind: str(raw?.kind) ?? '电影',
    score: raw?.score ?? undefined,
    year: str(raw?.year),
    region: str(raw?.region),
    genres: parseGenres(raw?.genres),
    cover: str(raw?.cover),
    backdrop: str(raw?.backdrop),
    intro: str(raw?.intro),
    epCount: num(raw?.epCount),
    colTotal: num(raw?.colTotal),
    pop: num(raw?.pop),
    _src: 'all',
  };
}

export function parseHist(raw: any): HistItem {
  return {
    dav: str(raw?.dav) ?? str(raw?.key) ?? '',
    season: num(raw?.season),
    ep: num(raw?.ep),
    pos: num(raw?.pos),
    dur: num(raw?.dur),
    ts: str(raw?.ts),
    file: str(raw?.file),
  };
}

export function parseSnapshot(raw: any): Snapshot {
  return {
    net: arr(raw?.net).map(parseNetItem),
    all: arr(raw?.all).map(parseAllItem),
    hist: arr(raw?.hist).map(parseHist),
    generatedAt: str(raw?.generatedAt) ?? new Date().toISOString(),
  };
}
