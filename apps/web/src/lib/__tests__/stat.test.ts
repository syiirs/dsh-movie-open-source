import { describe, expect, it } from 'vitest';
import { currentStat } from '../stat.ts';

describe('currentStat', () => {
  it('单文件电影', () => {
    expect(currentStat({ files: [{ s: 4.2 }] })).toBe('4.2 GB · 1 个文件');
  });

  it('剧集按集数显示', () => {
    expect(currentStat({ files: [{ s: 1.5 }, { s: 1.5 }, { s: 2 }], eps: [1, 2, 3] })).toBe('5.0 GB · 3 集');
  });

  it('同一集的多个画质保留文件数量但不虚增集数', () => {
    expect(currentStat({ files: [{ s: 1 }, { s: 2 }], eps: [1, 1] }, '剧集')).toBe('3.0 GB · 1 集 · 2 个文件');
  });

  it('缺体积时只显示数量', () => {
    expect(currentStat({ files: [{}, {}] })).toBe('2 个文件');
  });

  it('超过 1024GB 换算 TB', () => {
    expect(currentStat({ files: [{ s: 1280.5 }] })).toBe('1.25 TB · 1 个文件');
  });

  it('电影不按集数显示', () => {
    expect(currentStat({ files: [{ s: 13.9 }], eps: [1] }, '电影')).toBe('13.9 GB · 1 个文件');
  });

  it('空组返回空串', () => {
    expect(currentStat({ files: [] })).toBe('');
    expect(currentStat(null)).toBe('');
  });

  it('无明细文件时退回组统计（特别篇/空季）', () => {
    expect(currentStat({ files: [], count: 1, sizeGB: 11.1 }, '电影')).toBe('11.1 GB · 1 个文件');
    expect(currentStat({ files: [], count: 30, sizeGB: 2 })).toBe('2.0 GB · 30 个文件');
  });

  it('明细文件缺体积时退回组体积', () => {
    expect(currentStat({ files: [{}], sizeGB: 37.6 })).toBe('37.6 GB · 1 个文件');
  });

  it('切换不同部时数字跟着变', () => {
    const g1 = { files: [{ s: 4.2 }] };
    const g2 = { files: [{ s: 6.9 }] };
    expect(currentStat(g1)).toBe('4.2 GB · 1 个文件');
    expect(currentStat(g2)).toBe('6.9 GB · 1 个文件');
  });
});
