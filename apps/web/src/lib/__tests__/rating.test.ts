import { describe, expect, it } from 'vitest';
import { catalogScoreKey, type CatalogRatingIndex } from '../../../../../packages/shared/src/catalog-rating.ts';
import { detailRating, detailRatingCards, firstMediaRating, mediaRatingCards } from '../rating.ts';

describe('卡片首个可用评分', () => {
  it('主评分缺失时，展示详情的第一项真实评分', () => {
    const ratings = { primary: null, secondary: { value: 8.6, source: 'IMDB' as const } };
    const rating = firstMediaRating({ score: 0, ratings });
    expect(rating).toEqual(ratings.secondary);
    expect(mediaRatingCards(ratings)[0]).toMatchObject({ value: rating?.value, label: rating?.source });
  });

  it('保留主评分和旧数据的有效分数，无评分则返回空', () => {
    const primary = { value: 8.8, source: 'TMDB' as const };
    expect(firstMediaRating({ ratings: { primary, secondary: { value: 8.6, source: 'IMDB' } } })).toEqual(primary);
    expect(firstMediaRating({ score: 7.2 })).toEqual({ value: 7.2, source: null });
    expect(firstMediaRating({ score: 0, ratings: { primary: null, secondary: null } })).toBeNull();
  });
});

describe('详情评分来源', () => {
  it('优先显示已有 IMDB 分数，旧 TMDB 覆盖值不同也不会改标 IMDB 分数', () => {
    const detail = { imdbScore: 9.3, score: 8.735, override: { metaAt: '2026-11-08', imdbScore: 8.735, score: 8.735 } };
    expect(detailRating(detail, null)).toEqual({ value: 9.3, source: 'IMDB' });
  });

  it('分部的两个评分字段来自同一个 TMDB 分数时标为 TMDB', () => {
    expect(detailRating({ imdbScore: 9.3 }, { imdbScore: 6.527, score: 6.527 }))
      .toEqual({ value: 6.527, source: 'TMDB' });
  });

  it('普通历史分数来源不明确时保留分数，不加网站名', () => {
    expect(detailRating({ score: 8.6 }, null)).toEqual({ value: 8.6, source: null });
  });

  it('仅在全网条目的片名、年份和分数都与来源记录一致时标注平台', () => {
    const item = { id: 'a4', _src: 'all', title: '大明王朝1566', year: 2007, score: 9.8 };
    const catalog: CatalogRatingIndex = { a4: [catalogScoreKey(item), '豆瓣'] };
    expect(detailRating(item, null, catalog)).toEqual({ value: 9.8, source: '豆瓣' });
    expect(detailRating({ ...item, score: 9.1 }, null, catalog)).toEqual({ value: 9.1, source: null });
    expect(detailRating({ ...item, title: '不同片名' }, null, catalog)).toEqual({ value: 9.8, source: null });
  });
});

describe('详情双评分卡', () => {
  it('通用分数单独占第一格，第二格表示暂无其他评分', () => {
    expect(detailRatingCards(undefined, { value: 9.8, source: null })).toEqual([
      { value: 9.8, label: '来源未记录', caption: '评分' },
      { value: 0, label: null, caption: '暂无其他评分' },
    ]);
  });

  it('已确认的全网豆瓣评分放在豆瓣卡，同一个分数只显示一次', () => {
    expect(detailRatingCards(null, { value: 9.8, source: '豆瓣' })).toEqual([
      { value: 9.8, label: '豆瓣', caption: '豆瓣评分' },
      { value: 0, label: null, caption: '暂无其他评分' },
    ]);
  });

  it('只有明确的第二评分时保留来源和豆瓣空态', () => {
    expect(detailRatingCards(undefined, { value: 7, source: 'TMDB' })).toEqual([
      { value: 0, label: '豆瓣', caption: '豆瓣暂无' },
      { value: 7, label: 'TMDB', caption: 'TMDB 评分' },
    ]);
  });

  it('两项评分齐全时分别显示，第二项缺失时仍保留空态', () => {
    expect(detailRatingCards(9.7, { value: 9.3, source: 'IMDB' })).toEqual([
      { value: 9.7, label: '豆瓣', caption: '豆瓣评分' },
      { value: 9.3, label: 'IMDB', caption: 'IMDB 评分' },
    ]);
    expect(detailRatingCards(9.7, { value: 0, source: null })[1])
      .toEqual({ value: 0, label: null, caption: '暂无其他评分' });
  });
});
