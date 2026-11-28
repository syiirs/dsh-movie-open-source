/**
 * parts-meta 纯逻辑回归：只补空值、不覆盖已有、合并写不丢老键。
 *
 * 这些规则来自踩过的坑：
 * - 早期 meta-parts 只写 title/cover/year，切到「第 N 部」时简介/评分/类型还是整包的；
 * - 早期把 TMDB 分写成 imdb（没有 imdbScore），前端读 imdbScore 读到空；
 * - 写 parts-meta.json 时整份覆盖过一次，其它条目的分部元数据全被清空（RULES §10）。
 */
import { describe, it, expect } from 'vitest';
import {
  applyPartPatch,
  mergePartStore,
  missingPartFields,
  normalizePartMeta,
  partFieldEmpty,
  PART_FILL_FIELDS,
  type PartMeta,
} from '../lib/part-meta.ts';

/** 现存真实数据的样子（fixtures/data/parts-meta.json 里速度与激情第 1/2 部） */
const legacyPart = (): PartMeta => ({
  title: '速度与激情2',
  cover: 'https://image.tmdb.org/t/p/w342/x.jpg',
  backdrop: 'https://image.tmdb.org/t/p/w780/y.jpg',
  year: 2003,
  score: 6.527,
  imdb: 6.527,
  overview: '迈阿密狡猾的商人卡特……',
  at: '2026-11-01T00:00:00.000Z',
});

describe('normalizePartMeta：兼容历史字段', () => {
  it('只有 imdb 时补出 imdbScore（同值），并报告改动字段', () => {
    const m = legacyPart();
    const changed = normalizePartMeta(m);
    expect(changed).toContain('imdbScore');
    expect(m.imdbScore).toBe(6.527);
    expect(m.imdb).toBe(6.527); // 老字段保留，旧前端/旧数据都还能读
  });

  it('已有 imdbScore 时不改、不报改动', () => {
    const m: PartMeta = { title: 'x', imdb: 5, imdbScore: 7 };
    expect(normalizePartMeta(m)).toEqual([]);
    expect(m.imdbScore).toBe(7);
  });

  it('genres 不是数组时收敛成数组', () => {
    const m: any = { title: 'x', genres: '动作' };
    expect(normalizePartMeta(m)).toContain('genres');
    expect(m.genres).toEqual(['动作']);
  });

  it('null/undefined 不炸', () => {
    expect(normalizePartMeta(null)).toEqual([]);
    expect(normalizePartMeta(undefined)).toEqual([]);
  });
});

describe('missingPartFields：判断还缺什么（决定要不要联网）', () => {
  it('老数据补齐 imdbScore 后只缺 genres', () => {
    const m = legacyPart();
    normalizePartMeta(m);
    expect(missingPartFields(m)).toEqual(['genres']);
  });

  it('全新条目五个字段全缺', () => {
    expect(missingPartFields({ title: 'x' })).toEqual([...PART_FILL_FIELDS]);
  });

  it('字段齐全时返回空数组（不联网）', () => {
    const m: PartMeta = {
      title: 'x', cover: 'c', overview: 'o', score: 7, imdbScore: 7, genres: ['动作'],
    };
    expect(missingPartFields(m)).toEqual([]);
  });

  it('空串/空数组/0 都算缺', () => {
    expect(partFieldEmpty('overview', { overview: '   ' })).toBe(true);
    expect(partFieldEmpty('genres', { genres: [] })).toBe(true);
    expect(partFieldEmpty('score', { score: 0 })).toBe(true);
    expect(partFieldEmpty('cover', {})).toBe(true);
  });
});

describe('applyPartPatch：只补空值，不覆盖已有', () => {
  it('老数据只补 genres 与缺失简介，不动已有 title/cover/year/score/overview', () => {
    const m = legacyPart();
    normalizePartMeta(m);
    const before = JSON.parse(JSON.stringify(m));
    const changed = applyPartPatch(m, {
      cover: 'https://image.tmdb.org/t/p/w342/NEW.jpg',
      score: 9.9,
      imdbScore: 9.9,
      overview: '全新的简介',
      genres: ['动作', '犯罪'],
    });
    expect(changed).toEqual(['genres']); // 只有 genres 真的写了
    expect(m.genres).toEqual(['动作', '犯罪']);
    expect(m.title).toBe(before.title);
    expect(m.cover).toBe(before.cover);       // 已有封面绝不覆盖（RULES §4）
    expect(m.score).toBe(before.score);
    expect(m.overview).toBe(before.overview);
    expect(m.imdbScore).toBe(6.527);          // 已有 imdbScore 也不覆盖
  });

  it('空 patch 什么也不写：空值不会冲掉好数据', () => {
    const m = legacyPart();
    const changed = applyPartPatch(m, { cover: '', overview: '  ', genres: [], score: 0, imdbScore: 0 });
    expect(changed).toEqual([]);
    expect(m.cover).toBeTruthy();
    expect(m.overview).toBeTruthy();
  });

  it('全新条目把五个字段一次补齐，并同步 imdb', () => {
    const m: PartMeta = { title: '新片' };
    const changed = applyPartPatch(m, {
      cover: 'c1', backdrop: 'b1', overview: '简介', score: 7.5, imdbScore: 7.5, genres: ['剧情'],
    });
    expect(changed.sort()).toEqual(['backdrop', 'cover', 'genres', 'imdbScore', 'overview', 'score']);
    expect(m).toMatchObject({ cover: 'c1', backdrop: 'b1', overview: '简介', score: 7.5, imdbScore: 7.5 });
    expect(m.imdb).toBe(7.5);
  });

  it('--force 才刷新已有值', () => {
    const m = legacyPart();
    normalizePartMeta(m);
    const changed = applyPartPatch(m, { overview: '新简介', score: 8.8, imdbScore: 8.8 }, { force: true });
    expect(changed).toEqual(['overview', 'score', 'imdbScore']);
    expect(m.overview).toBe('新简介');
    expect(m.score).toBe(8.8);
    expect(m.imdb).toBe(8.8);
  });

  it('--force 下 patch 里没有的字段仍保留旧值（不会把数据擦成空）', () => {
    const m = legacyPart();
    normalizePartMeta(m);
    applyPartPatch(m, { genres: ['动作'] }, { force: true });
    expect(m.cover).toBeTruthy();
    expect(m.overview).toBeTruthy();
    expect(m.score).toBe(6.527);
  });
});

describe('mergePartStore：读旧 + 合并写，不整份覆盖', () => {
  it('没在这次处理范围内的老键原样保留', () => {
    const prev = { 'davA#part#1': { title: 'A1', score: 6 } };
    const merged = mergePartStore(prev, [{ key: 'davB#part#1', meta: { title: 'B1' } }]);
    expect(merged['davA#part#1']).toEqual({ title: 'A1', score: 6 });
    expect(merged['davB#part#1']).toEqual({ title: 'B1' });
  });

  it('同一个键按字段合并：新值覆盖、老值保留、空值不盖', () => {
    const prev = { 'k#1': { title: 'T', cover: 'old', overview: '老简介', year: 2001 } };
    const merged = mergePartStore(prev, [
      { key: 'k#1', meta: { title: 'T', cover: 'new', overview: '', genres: ['动作'], year: 0 } },
    ]);
    expect(merged['k#1']).toMatchObject({
      title: 'T', cover: 'new', overview: '老简介', genres: ['动作'], year: 2001,
    });
  });

  it('空数组合集不会冲掉老类型', () => {
    const merged = mergePartStore({ k: { genres: ['剧情'] } }, [{ key: 'k', meta: { genres: [] } }]);
    expect(merged.k.genres).toEqual(['剧情']);
  });

  it('空 key / 空 meta 跳过，prev 为 null 时也能用', () => {
    expect(mergePartStore(null, [{ key: '', meta: { title: 'x' } }, { key: 'k', meta: null }])).toEqual({});
    expect(mergePartStore(undefined, [])).toEqual({});
  });
});
