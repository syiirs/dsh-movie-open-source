import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchCovers, detailOf } from '../../tmdb.ts';
import { fillMeta, findExactMovie, singleMovieFileIdentity } from '../fill-meta.ts';

vi.mock('../../tmdb.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../../tmdb.ts')>(),
  searchCovers: vi.fn(),
  detailOf: vi.fn(),
}));

afterEach(() => vi.resetAllMocks());

describe('电影元数据身份', () => {
  it('从单文件取片名和年份，忽略发布规格', () => {
    expect(singleMovieFileIdentity([{ n: 'Warfare.2025.2160p.WEB-DL.AAC.SDR.H265.中英字幕.mp4' }]))
      .toEqual({ title: 'Warfare', year: 2025 });
  });

  it('原名与年份都吻合才采用候选，不取热度首条', async () => {
    const correct = { id: 3, name: '战·争', originalName: 'Warfare', year: 2025, cover: 'correct', kind: '电影' };
    vi.mocked(searchCovers).mockResolvedValue([
      { id: 1, name: '反潜战', originalName: 'Anti-Submarine Warfare', year: 2025, cover: 'documentary' },
      { id: 2, name: '同名电影', originalName: 'Warfare', year: 1997, cover: 'old' },
      correct,
    ]);
    expect(await findExactMovie('Warfare', 2025)).toEqual(correct);
    expect(await findExactMovie('Warfare', 2024)).toBeNull();
    expect(await findExactMovie('Warfare')).toBeNull();
  });

  it('不给电影匹配错年份或不同类型的详情', async () => {
    vi.mocked(searchCovers).mockResolvedValue([{ id: 2, name: 'Warfare', year: 1997, cover: 'old' }]);
    expect(await fillMeta({ title: 'Warfare', year: 2025, kind: '电影' })).toBeNull();
    expect(searchCovers).toHaveBeenCalledWith('Warfare', 2025, '电影', 12);
    expect(detailOf).not.toHaveBeenCalled();
  });

  it('换到正确影片时，缺失的字段不会由旧影片补回来', async () => {
    vi.mocked(detailOf).mockResolvedValue(null);
    const hit = { id: 3, name: '战·争', originalName: 'Warfare', year: 2025, cover: 'correct', kind: '电影' };
    const cur = { year: 1997, metaTitle: '反潜战', overview: '旧简介', backdrop: '旧背景', score: 8, epTotal: 2 };
    const result = await fillMeta({ title: 'Warfare', year: 2025, kind: '电影', hit, cur });
    expect(result?.patch).toMatchObject({ year: 2025, cover: 'correct', overview: '', backdrop: '', score: 0, epTotal: 0 });
  });
});
