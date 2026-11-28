/**
 * 换片事故回放（离线，不碰网盘）：把 2026-11-07 金特务那两次事故固化成用例。
 *
 * 事故一：`【4K/1080】` 双标候选被排序排到第一，实际只有 1080p → 换片把 4K 换成了 1080p。
 *   结论不是「排序错了」，而是**标题排序永远分不清真假 4K**，必须由画质闸门兜底。
 * 事故二：一个目录里混两种画质（前几集 4K、后面 1080），只探一个文件会漏。
 */
import { describe, expect, it } from 'vitest';
import { rankLinks } from '../transfer/score.ts';
import { PREMIUM_H, judgeDist, statsFrom, type ProbePoint } from '../transfer/quality-gate.ts';

const OLD_DAV = 'video/金特务：本色回归（2026）【4K】【韩语.中字】【10集已完结】';
const HIT = '金特务：本色回归';

/** 当时站点的真实候选原文（节选，按站点顺序） */
const LINKS = [
  { href: 'h1', text: '✅✅✅ 金特务：本色回归 (2026) 【10集完】 4K.高码版 内封精修官译简中【64.2G】' },
  { href: 'h2', text: '✨✨✨ 金特务：本色回归（2026）【韩语.中字】【10集已完结】【4K/1080】【无水印收藏】' },
  { href: 'h3', text: '[4K+1080p高码][韩英双语字幕] 金特务：本色回归 (2026) 全10集' },
  { href: 'h4', text: '［4K 高码率+1080P 高码率］［6.1G/集］金特务：本色回归 全10集 完结' },
  { href: 'h5', text: '🚀 金特务：本色回归(2026)【4K】韩语.中字【可投屏】【10集已完结】' },
  { href: 'h6', text: '金特务：本色回归 (2026) 【1080P】【韩语中字】【10集完结】' },
];

describe('回放：金特务 4K → 1080p 降级事故', () => {
  it('排序会相信标题：所有带 4K 字样的候选都排在纯 1080P 之前（这就是事故的来源）', () => {
    const ranked = rankLinks(LINKS, OLD_DAV, 10, HIT);
    const idx1080 = ranked.findIndex((r) => r.text.includes('1080P') && !/4K|2160/i.test(r.text));
    expect(idx1080).toBeGreaterThan(0);
    expect(ranked.slice(idx1080 + 1).every((r) => !/4K|2160/i.test(r.text))).toBe(true);
  });

  it('真值兜底：新目录 10/10 集只有 1080p，闸门必须拦下（旧目录 10/10 集 1728p）', () => {
    const mk = (h: number, n = 10): ProbePoint[] => Array.from({ length: n }, (_, i) => ({ path: `p${i}`, h, br: 5000 }));
    const oldS = statsFrom(mk(1728));
    const newS = statsFrom(mk(1080));
    const v = judgeDist(oldS, newS, 13800, 5200);
    expect(v.block).toBe(true);
    expect(v.reason).toContain('高画质集数归零');
  });

  it('同分辨率换片放行（4K 高码版 → 4K 高码版）', () => {
    const mk = (h: number, n = 10): ProbePoint[] => Array.from({ length: n }, (_, i) => ({ path: `p${i}`, h, br: 13800 }));
    const v = judgeDist(statsFrom(mk(1728)), statsFrom(mk(1728)), 13800, 13900);
    expect(v.block).toBe(false);
  });
});

describe('回放：混合画质目录（前 4 集 4K、其余 1080p）', () => {
  const mixedPoints = (hi: number, n = 10): ProbePoint[] =>
    Array.from({ length: n }, (_, i) => ({ path: `p${i}`, h: i < hi ? 2160 : 1080, br: i < hi ? 9000 : 5000 }));

  it('高画质集数变少要被拦（4/10 → 2/10）', () => {
    const v = judgeDist(statsFrom(mixedPoints(4)), statsFrom(mixedPoints(2)), 0, 0);
    expect(v.block).toBe(true);
    expect(v.reason).toContain('高画质集数下降');
  });

  it('高画质集数持平则放行，但保留混合画质的提示', () => {
    const v = judgeDist(statsFrom(mixedPoints(4)), statsFrom(mixedPoints(4)), 0, 0);
    expect(v.block).toBe(false);
    expect(v.warn).toContain('混合画质');
  });

  it('抽样判定比占比：抽样 3 点全高画质 vs 旧 4/10，放行', () => {
    const sampled = statsFrom([{ path: 'a', h: 2160, br: 9000 }, { path: 'b', h: 2160, br: 9000 }], true);
    const v = judgeDist(statsFrom(mixedPoints(4)), sampled, 0, 0);
    expect(v.block).toBe(false);
    expect(PREMIUM_H).toBe(1400);
  });
});
