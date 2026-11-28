import { catalogScoreKey, type CatalogRatingIndex, type CatalogRatingSource, type MediaRating, type MediaRatings } from '../../../../packages/shared/src/catalog-rating.ts';
import type { Item } from './media';

export interface DetailRating {
  value: number;
  source: 'IMDB' | CatalogRatingSource | null;
}

export function firstMediaRating(item: { ratings?: MediaRatings | null; score?: unknown }): MediaRating | null {
  const rating = item.ratings?.primary ?? item.ratings?.secondary;
  if (rating) return rating;
  const value = Number(item.score);
  return Number.isFinite(value) && value > 0 ? { value, source: null } : null;
}

export function detailRating(detail: Item | null, part: Item | null, catalog?: CatalogRatingIndex): DetailRating {
  if (detail?._src === 'all') {
    const entry = catalog?.[String(detail.id)];
    const source = entry?.[0] === catalogScoreKey(detail) ? entry[1] : null;
    return { value: Number(detail.score) || 0, source };
  }

  const partImdb = Number(part?.imdbScore ?? part?.imdb) || 0;
  if (partImdb > 0) {
    // 分部采集曾把 TMDB 分数同时写入 score 和 imdbScore。
    return { value: partImdb, source: partImdb === Number(part?.score) ? 'TMDB' : 'IMDB' };
  }

  const override = detail?.override;
  const imdb = Number(detail?.imdbScore) || 0;
  if (imdb > 0) {
    const copiedTmdb = override?.metaAt && imdb === Number(override.imdbScore) && imdb === Number(override.score);
    return { value: imdb, source: copiedTmdb ? 'TMDB' : 'IMDB' };
  }

  const fallback = Number(detail?.score) || 0;
  // score 兼容多个历史数据源。只有采集记录能证明来源时才标注 TMDB。
  return { value: fallback, source: fallback > 0 && override?.metaAt && fallback === Number(override.score) ? 'TMDB' : null };
}

export function detailRatingCards(doubanScore: unknown, rating: DetailRating) {
  const douban = Number(doubanScore) || (rating.source === '豆瓣' ? rating.value : 0);
  const hasDouban = Number.isFinite(douban) && douban > 0;
  const hasOther = rating.source !== '豆瓣' && Number.isFinite(rating.value) && rating.value > 0;
  const emptyOther = { value: 0, label: null, caption: '暂无其他评分' };
  const other = hasOther ? {
    value: rating.value,
    label: rating.source || '来源未记录',
    caption: rating.source ? rating.source + ' 评分' : '评分',
  } : emptyOther;

  if (!hasDouban && hasOther && !rating.source) return [other, emptyOther];

  return [
    { value: hasDouban ? douban : 0, label: '豆瓣', caption: hasDouban ? '豆瓣评分' : '豆瓣暂无' },
    other,
  ];
}

export function mediaRatingCards(ratings: MediaRatings) {
  const cards = [ratings.primary, ratings.secondary].flatMap(rating => rating ? [{
    value: rating.value,
    label: rating.source || '来源未记录',
    caption: rating.source ? rating.source + ' 评分' : '评分',
  }] : []);
  if (!cards.length) cards.push({ value: 0, label: '', caption: '暂无评分' });
  if (cards.length < 2) cards.push({ value: 0, label: '', caption: '暂无其他评分' });
  return cards;
}
