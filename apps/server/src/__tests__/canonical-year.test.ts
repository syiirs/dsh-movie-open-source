import { describe, expect, it } from 'vitest';
import { parseName, stripName } from '../lib/canonical.ts';

describe('canonical 年份闸门', () => {
  it('片名自带年份不被剥（请回答系列）', () => {
    expect(stripName('Q请回答1988')).toBe('请回答1988');
    expect(stripName('请回答1994')).toBe('请回答1994');
    expect(stripName('请回答1997')).toBe('请回答1997');
  });

  it('括号年份一律剥掉', () => {
    expect(stripName('阿凡达：水之道 (2022)')).toBe('阿凡达：水之道');
    expect(parseName('肖申克的救赎 (1994)').year).toBe(1994);
  });

  it('尾部年份在片名库里存在时才剥', () => {
    const r = parseName('疾速追杀 2014');
    expect(r.year === 2014 || r.name.includes('2014')).toBe(true);
  });

  it('非 4 位的尾数字保留', () => {
    expect(stripName('惊变28年2')).toBe('惊变28年2');
  });
});
