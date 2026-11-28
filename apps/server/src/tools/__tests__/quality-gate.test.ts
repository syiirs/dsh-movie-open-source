/**
 * G4 画质闸门回归：2026-11-07 换《金特务》时，标题写「4K/1080」的候选实际是 1080p，
 * 旧目录 3840x1728 hevc 13.8Mbps 被换成 1920x1080 h264 5.2Mbps（64.26 GB → 24.18 GB）。
 * 闸门口径：新源实测高度低于旧源实测高度就拦；没有真值不拦。
 */
import { describe, it, expect } from 'vitest';
import { judgeDist, judgeQuality, statsFrom, type DirStats } from '../transfer/quality-gate.ts';

/** 造一个目录统计：hs 是每集实测高度 */
const dir = (hs: number[], br = 5000, sampled = false): DirStats =>
  statsFrom(hs.map((h, i) => ({ path: `e${i}.mkv`, h, br })), sampled);

describe('judgeQuality：分辨率只许升不许降', () => {
  it('4K → 1080p：拦下（金特务事故）', () => {
    const v = judgeQuality(1728, 1080, 13822, 5216);
    expect(v.block).toBe(true);
    expect(v.reason).toContain('1728p → 1080p');
  });

  it('2160 → 1080：拦下', () => {
    expect(judgeQuality(2160, 1080).block).toBe(true);
  });

  it('1080 → 2160：放行', () => {
    const v = judgeQuality(1080, 2160, 5000, 13000);
    expect(v.block).toBe(false);
    expect(v.reason).toContain('1080p → 2160p');
  });

  it('1080 → 1080：放行', () => {
    expect(judgeQuality(1080, 1080, 5000, 5000).block).toBe(false);
  });

  it('同分辨率但码率腰斩：放行但要 warn', () => {
    const v = judgeQuality(1080, 1080, 5000, 2000);
    expect(v.block).toBe(false);
    expect(v.warn).toContain('码率明显偏低');
  });

  it('旧源没有 probe 真值：不拦', () => {
    const v = judgeQuality(0, 1080);
    expect(v.block).toBe(false);
    expect(v.reason).toContain('跳过闸门');
  });

  it('新源探测失败（h=0）：不拦', () => {
    const v = judgeQuality(2160, 0);
    expect(v.block).toBe(false);
    expect(v.reason).toContain('跳过闸门');
  });
});

describe('judgeDist：一个目录里混两种画质', () => {
  it('旧 4K 10/10，新全 1080p：拦下', () => {
    const v = judgeDist(dir([1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728]), dir([1080, 1080, 1080, 1080, 1080, 1080, 1080, 1080, 1080, 1080]));
    expect(v.block).toBe(true);
    expect(v.reason).toContain('高画质集数归零');
    expect(v.oldHi).toBe(10);
    expect(v.newHi).toBe(0);
  });

  it('旧混合 4K 4/10，新混合 4K 4/10：放行但要 warn', () => {
    const v = judgeDist(dir([2160, 2160, 2160, 2160, 1080, 1080, 1080, 1080, 1080, 1080]), dir([2160, 2160, 2160, 2160, 1080, 1080, 1080, 1080, 1080, 1080]));
    expect(v.block).toBe(false);
    expect(v.warn).toContain('混合画质');
    expect(v.warn).toContain('4/10');
  });

  it('旧混合 4K 4/10，新只有 4K 2/10：拦下', () => {
    const v = judgeDist(dir([2160, 2160, 2160, 2160, 1080, 1080, 1080, 1080, 1080, 1080]), dir([2160, 2160, 1080, 1080, 1080, 1080, 1080, 1080, 1080, 1080]));
    expect(v.block).toBe(true);
    expect(v.reason).toContain('高画质集数下降');
    expect(v.reason).toContain('4/10 → 2/10');
  });

  it('旧 4K 2/2，新 4K 3/3：放行且不 warn', () => {
    const v = judgeDist(dir([1728, 1728]), dir([1728, 1728, 1728]));
    expect(v.block).toBe(false);
    expect(v.warn).toBeUndefined();
  });

  it('旧全 1080p，新全 1080p：放行（退回单值比较）', () => {
    expect(judgeDist(dir([1080, 1080]), dir([1080, 1080])).block).toBe(false);
  });

  it('旧全 1080p，新全 720p：拦下', () => {
    const v = judgeDist(dir([1080, 1080]), dir([720, 720]));
    expect(v.block).toBe(true);
    expect(v.reason).toContain('1080p → 720p');
  });

  it('statsFrom：空与混合识别', () => {    expect(statsFrom([]).n).toBe(0);
    expect(statsFrom([{ path: 'a', h: 0, br: 0 }]).n).toBe(0);
    const s = statsFrom([
      { path: 'a', h: 2160, br: 9000 },
      { path: 'b', h: 1080, br: 4000 },
    ]);
    expect(s.n).toBe(2);
    expect(s.hi).toBe(1);
    expect(s.maxH).toBe(2160);
    expect(s.minH).toBe(1080);
    expect(s.mixed).toBe(true);
  });
});

describe('judgeDist：新目录只能抽样时改比占比', () => {
  it('旧 4K 10/10，新抽样 3 点全是 1080p：拦下', () => {
    const v = judgeDist(dir([1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728]), dir([1080, 1080, 1080], 5000, true));
    expect(v.block).toBe(true);
  });

  it('旧 4K 10/10，新抽样 3 点全是 4K：放行（占比 1.0）', () => {
    const v = judgeDist(dir([1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728, 1728]), dir([1728, 1728, 1728], 5000, true));
    expect(v.block).toBe(false);
  });

  it('旧混合 4/10（0.4），新抽样 2/3（0.67）：放行', () => {
    const v = judgeDist(dir([2160, 2160, 2160, 2160, 1080, 1080, 1080, 1080, 1080, 1080]), dir([2160, 2160, 1080], 5000, true));
    expect(v.block).toBe(false);
  });
});
