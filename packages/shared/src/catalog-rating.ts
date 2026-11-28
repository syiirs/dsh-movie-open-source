export type CatalogRatingSource = '豆瓣' | 'TMDB' | 'Bangumi';

export type CatalogRatingIndex = Record<string, [key: string, source: CatalogRatingSource]>;

export interface MediaRating {
  value: number;
  source: CatalogRatingSource | 'IMDB' | null;
}

export interface MediaRatings {
  primary: MediaRating | null;
  secondary: MediaRating | null;
}

export function catalogScoreKey(item: { title?: unknown; year?: unknown; score?: unknown }): string {
  const title = String(item.title ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  return JSON.stringify([title, Number(item.year) || 0, Number(item.score) || 0]);
}
