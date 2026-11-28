import { describe, expect, it } from 'vitest';
import { kindOf, sizeGBOf, yearOf } from '../lib/normalize.ts';

describe('normalize: kindOf', () => {
  it('TMDB 原始值映射到中文域值', () => {
    expect(kindOf('movie')).toBe('电影');
    expect(kindOf('tv')).toBe('剧集');
    expect(kindOf('电影')).toBe('电影');
    expect(kindOf('剧集')).toBe('剧集');
    expect(kindOf(' SERIES ')).toBe('剧集');
  });
  it('未知值回退 fallback', () => {
    expect(kindOf('纪录片')).toBe('剧集');
    expect(kindOf('', '电影')).toBe('电影');
    expect(kindOf(undefined)).toBe('剧集');
  });
});

describe('normalize: yearOf', () => {
  it('数字与字符串都归一成数字', () => {
    expect(yearOf(2018)).toBe(2018);
    expect(yearOf('2018')).toBe(2018);
    expect(yearOf('2025-03-01')).toBe(2025);
  });
  it('非法值返回 null 而不是 NaN/空串', () => {
    expect(yearOf('')).toBeNull();
    expect(yearOf(null)).toBeNull();
    expect(yearOf('abcd')).toBeNull();
    expect(yearOf(1200)).toBeNull();
  });
});

describe('normalize: sizeGBOf', () => {
  it('保留两位小数，非法值归零', () => {
    expect(sizeGBOf('64.256')).toBe(64.26);
    expect(sizeGBOf(13.9)).toBe(13.9);
    expect(sizeGBOf('x')).toBe(0);
    expect(sizeGBOf(-1)).toBe(0);
  });
});
