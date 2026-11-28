import { describe, it, expect } from 'vitest';
import { cleanPackTitle, cnNum, groupHeadOf, groupLabel, segLabel } from '../group-labels.ts';

describe('group-labels', () => {
  it('中文序号：1..10、11..19、20 以上', () => {
    expect(cnNum(1)).toBe('一');
    expect(cnNum(10)).toBe('十');
    expect(cnNum(13)).toBe('十三');
    expect(cnNum(21)).toBe('二十一');
    expect(cnNum(0)).toBe('一');
  });

  it('切换条标签：部/季', () => {
    expect(segLabel({ type: 'part', no: 2 })).toBe('第2部');
    expect(segLabel({ type: 'season', no: 3 })).toBe('第3季');
    expect(segLabel({ type: 'season', no: 3, label: '第三季' })).toBe('第3季');
    expect(segLabel(null)).toBe('');
  });

  it('组标签优先用 label', () => {
    expect(groupLabel({ type: 'season', no: 2, label: '第二季' })).toBe('第二季');
    expect(groupLabel({ type: 'part', no: 2 })).toBe('第2部');
  });

  it('合集名去后缀', () => {
    expect(cleanPackTitle('疾速追杀系列四部合集')).toBe('疾速追杀');
    expect(cleanPackTitle('某片（2019）')).toBe('某片');
    expect(cleanPackTitle('  多余   空格  ')).toBe('多余 空格');
  });

  it('季卡/部卡标题', () => {
    expect(groupHeadOf('某剧 第二季', { type: 'season', no: 2, label: '第二季' })).toBe('某剧 · 第2季');
    expect(groupHeadOf('某剧 第二季', { type: 'season', no: 2 })).toBe('某剧 · 第2季');
    expect(groupHeadOf('疾速追杀系列四部合集', { type: 'part', no: 1 })).toBe('疾速追杀 · 第1部');
    expect(groupHeadOf('', { type: 'season', no: 2 })).toBe('第2季');
  expect(segLabel({ type: 'special', no: 0 })).toBe('特别篇');
  });
});
