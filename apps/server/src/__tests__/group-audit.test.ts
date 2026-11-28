import { describe, expect, it } from 'vitest';
import { actualOf, conflictOf, parseDeclared } from '../tools/group-audit.ts';

describe('parseDeclared：目录名只读声明', () => {
  it('1-3季 解析成三季', () => {
    expect(parseDeclared('M 魔道祖师 1-3季 内嵌 4K').seasons).toEqual([1, 2, 3]);
  });
  it('+Q 识别为特别篇', () => {
    const d = parseDeclared('M 魔道祖师 1-3季+Q 内嵌+无字幕 4K+1080P');
    expect(d.special).toBe(true);
    expect(d.seasons).toEqual([1, 2, 3]);
  });
  it('全2季 展开', () => {
    expect(parseDeclared('超能路人甲 全2季').seasons).toEqual([1, 2]);
  });
  it('第1季 第2季 分别出现', () => {
    expect(parseDeclared('某剧 第1季 第2季').seasons).toEqual([1, 2]);
  });
  it('无季号声明为空', () => {
    expect(parseDeclared('肖申克的救赎').seasons).toEqual([]);
    expect(parseDeclared('肖申克的救赎').special).toBe(false);
  });
  it('Q版 关键词命中', () => {
    expect(parseDeclared('魔道祖师Q版').special).toBe(true);
  });
});

describe('conflictOf：冲突判定（文件为准）', () => {
  it('声明多季但只有一个季组 → 冲突', () => {
    const out = conflictOf(
      { seasons: [1, 2, 3], special: false },
      { seasonGroups: 1, partGroups: 0, specialGroups: 0, files: 30 },
    );
    expect(out.length).toBe(1);
    expect(out[0]).toContain('1-3 季');
  });
  it('声明特别篇但文件没有 → 冲突', () => {
    const out = conflictOf(
      { seasons: [], special: true },
      { seasonGroups: 0, partGroups: 0, specialGroups: 0, files: 8 },
    );
    expect(out[0]).toContain('Q版');
  });
  it('声明与实际一致 → 无冲突', () => {
    const out = conflictOf(
      { seasons: [1, 2], special: true },
      { seasonGroups: 2, partGroups: 0, specialGroups: 1, files: 24 },
    );
    expect(out).toEqual([]);
  });
  it('单季声明不当作冲突', () => {
    expect(conflictOf({ seasons: [1], special: false }, { seasonGroups: 0, partGroups: 1, specialGroups: 0, files: 10 })).toEqual([]);
  });
});

describe('actualOf：以文件分组为准', () => {
  it('统计季组/部组/特别组/文件数', () => {
    const it = {
      groups: [
        { type: 'season', files: [{ n: 'S01E01.mkv' }, { n: 'S01E02.mkv' }] },
        { type: 'part', files: [{ n: 'a.mkv' }] },
        { type: 'special', files: [{ n: 'OVA.mkv' }] },
      ],
    };
    expect(actualOf(it)).toEqual({ seasonGroups: 1, partGroups: 1, specialGroups: 1, files: 4 });
  });
});

// seasonless 组（Q版/番外）在 groupFiles 里必须并入 special，不能被丢弃
