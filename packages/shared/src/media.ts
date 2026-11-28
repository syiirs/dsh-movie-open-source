export type MediaGroup = { type: 'season' | 'part'; no: number };

/** 只拆标题末尾明确标明的季号，续集数字（如《疯狂动物城2》）仍是作品名。 */
export function namedSeason(title: string): { title: string; no: number } | null {
  const match = title.trim().match(/^(.*?)\s*(?:第\s*([0-9一二三四五六七八九十]+)\s*季|(?:Season\s*|\bS)(\d{1,2}))$/i);
  if (!match || !match[1].trim()) return null;
  const token = match[2] || match[3];
  const digits = '零一二三四五六七八九';
  const chinese = (value: string) => Math.max(0, digits.indexOf(value));
  const [tens, ones] = token.split('十');
  const no = /^\d+$/.test(token) ? Number(token) : token.includes('十') ? ((chinese(tens) || 1) * 10 + chinese(ones)) : chinese(token);
  return no > 0 ? { title: match[1].trim(), no } : null;
}

export function formatRating(value: unknown): string {
  const score = Number(value);
  return Number.isFinite(score) && score > 0 ? score.toFixed(1) : '';
}

export interface SeriesStatus {
  status: string;
  episodes: number;
  seasons: number;
  at?: number;
  seasonEpisodes?: Record<number, number>;
}

export function seriesStatusFields(item: { title: string }, info: SeriesStatus) {
  const season = namedSeason(item.title);
  const publishedEpisodes = season ? info.seasonEpisodes?.[season.no] || null : info.episodes || null;
  const tvStatus = season && !/Ended|Canceled/i.test(info.status) ? '' : info.status;
  return { publishedEpisodes, tvStatus, totalSeasons: season ? null : info.seasons || null, tvSnapshotAt: info.at || null };
}
