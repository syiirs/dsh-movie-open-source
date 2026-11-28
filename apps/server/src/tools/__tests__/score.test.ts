/**
 * 选源打分回归（2026-11-07 修 +8 恒不触发 / 合集压过正片 那次事故）。
 *
 * 固定用例来自真实站点搜索「与神同行」的 6 条候选（`/mv/JmKk`，2026-11-07 probe 原文）。
 * 事故现象：`4K+HDR+中字−3(合集)=7` 排第一，真正的 1080P 源只有 1 分；
 * 根因是 titleHit 拿 `video/Y-与神同行系列` 整串去 `includes`，对全库恒假。
 */
import { describe, it, expect } from 'vitest';
import { coreTitle, epsFrom, qualityOf, rankLinks, scoreLink } from '../transfer/score.ts';

it('推广名中的 4K 不影响候选画质和打分', () => {
  const text = '【全12集】【菜鸟炊事兵】【1080P】【韩语中字】【▶️4K精品影视/ˍ▶️】';
  const candidate = scoreLink({ href: 'fixture', text }, '菜鸟炊事兵', 12, '菜鸟炊事兵');
  expect(candidate.d.quality).toBe('1080P');
  expect(candidate.d.parts.some((part) => part.label === '4K')).toBe(false);
  expect(qualityOf('【菜鸟炊事兵】【4K精品影视】')).toBe('未知');
  expect(qualityOf('【画质 1080p+2160p】【4K精品影视】')).toBe('4K');
});

/** 真实候选原文，勿改写：排序断言依赖这些字面量 */
const CANDIDATES = [
  '✅✅————【与神同行罪与罚】【1080p+4K中字】【高清体积更小】【无水印】—————✅',
  '🚩🚩🚩 【马东锡电影 系列合集】【 4K/2160P +1080P】【韩语中字】 【未删减】【无水印】【纯净版】【收藏版】',
  '🚩🚩🚩 【韩国影帝河正宇 系列合集】【 4K/2160P +1080P】【韩语中字】 【未删减】【无水印】【纯净版】【收藏版】',
  '✅✅✅【与神同行：罪与罚 (2017)】【1080p】【中文字幕】【剧情 / 奇幻 / 人性】【纯净无水印】',
  '🅰️🅾️【与神同行 全2部】【BD蓝光原盘REMUX】【总大70G】【内封精修简体特效字幕.顶级收藏版片源.年糕分享】✅',
  '🅰️🅰️🅰️【与神同行 全2部】【BD蓝光原盘REMUX】【无水印】【内封精修简体特效字幕】【70G 终极收藏版】！！',
];

const OLD_NAME = 'video/Y-与神同行系列';
const HIT_KEY = '与神同行';

const links = CANDIDATES.map((text, i) => ({ href: `https://pan.baidu.com/s/1mock${i}`, text }));

function ranked() {
  return rankLinks(links, OLD_NAME, 0, HIT_KEY);
}

describe('coreTitle / epsFrom', () => {
  it('抹掉 dav 目录前缀、序号前缀与系列词', () => {
    expect(coreTitle('video/Y-与神同行系列')).toBe('与神同行');
    expect(coreTitle('video/Oppenheimer (2023)')).toBe('Oppenheimer');
    expect(coreTitle('video/【韩剧】超能路人甲')).toBe('超能路人甲');
    expect(coreTitle('video/与神同行 全2部 REMUX 蓝光原盘')).toBe('与神同行');
  });

  it('集数不只认「集」，也认 全N部 / N部 / N季 / 区间 / S01 / Season', () => {
    expect(epsFrom('【与神同行 全2部】')).toBe(2);
    expect(epsFrom('video/J 机智医生生活 1-2季 内封简中字幕 4K')).toBe(2);
    expect(epsFrom('全12集 已完结')).toBe(12);
    expect(epsFrom('第2季')).toBe(2);
    expect(epsFrom('S01E05')).toBe(1);
    expect(epsFrom('Season 3')).toBe(3);
    expect(epsFrom('与神同行罪与罚')).toBe(0);
  });
});

describe('「与神同行」6 条真实候选', () => {
  it('片名命中 +8 必须触发（事故时对全库恒假）', () => {
    const hit = ranked().filter((x) => x.d.hit);
    // 单部两条 + 全2部两条
    expect(hit).toHaveLength(4);
    expect(hit.every((x) => x.d.core === '与神同行')).toBe(true);
    expect(hit.every((x) => x.d.parts.some((p) => p.label === '片名命中' && p.pts === 8))).toBe(true);
  });

  it('含「系列合集」的两条必须沉到末尾（未命中 + 合集）', () => {
    const r = ranked();
    const tail = r.slice(-2).map((x) => x.text);
    expect(tail[0]).toContain('马东锡电影 系列合集');
    expect(tail[1]).toContain('河正宇 系列合集');
    expect(r.slice(-2).every((x) => x.d.group === 2 && x.d.hit === false)).toBe(true);
  });

  it('真正的 1080P 单部源排在合集之前（事故里是 1 分 vs 7 分）', () => {
    const r = ranked();
    const real = r.findIndex((x) => x.text.includes('与神同行罪与罚】【1080p+4K中字'));
    const collection = r.findIndex((x) => x.text.includes('马东锡电影 系列合集'));
    expect(real).toBeGreaterThanOrEqual(0);
    expect(collection).toBeGreaterThan(real);
    expect(r[0].d.hit).toBe(true);
  });

  it('「全2部」REMUX 两条必须在内且排在合集之前', () => {
    const r = ranked();
    const full = r.map((x, i) => ({ x, i })).filter(({ x }) => x.text.includes('全2部'));
    expect(full).toHaveLength(2);
    expect(full.every(({ x }) => x.d.hit && x.d.eps === 2)).toBe(true);
    const collectionIdx = Math.min(...r.map((x, i) => (x.text.includes('系列合集') ? i : 99)));
    expect(Math.max(...full.map((f) => f.i))).toBeLessThan(collectionIdx);
  });

  it('排序分组单调：所有命中项都排在未命中项之前', () => {
    const r = ranked();
    const groups = r.map((x) => x.d.group);
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
    expect(r.filter((x) => x.d.group === 0)).toHaveLength(4);
  });
});

describe('多部/多季选源（localParts）', () => {
  it('本地 2 部：单部 4K 必须排到「全2部 REMUX」之后，否则删旧目录会丢片', () => {
    const r = rankLinks(links, OLD_NAME, 0, HIT_KEY, 2);
    const full = r.findIndex((x) => x.text.includes('🅰️🅾️【与神同行 全2部】'));
    const single = r.findIndex((x) => x.text.includes('与神同行罪与罚】【1080p+4K中字'));
    expect(full).toBe(0);
    expect(r[full].d.hit).toBe(true);
    expect(single).toBeGreaterThan(full);
    // 单部源被判为「本地多部但候选非全N部」→ group 2，且集数(0) < 组数(2) 扣 8 分
    expect(r[single].d.group).toBe(2);
    expect(r[single].d.parts.some((p) => p.label === '本地多部但候选非全N部')).toBe(true);
    expect(r[single].d.parts.some((p) => p.label === '集数少于本地组数' && p.pts === -8)).toBe(true);
    // 两条「系列合集」仍在最后
    expect(r.slice(-2).every((x) => x.text.includes('系列合集') && !x.d.hit)).toBe(true);
    expect(r.every((x) => x.d.lapParts === 2)).toBe(true);
  });

  it('本地 1 部：行为保持不变，单部 4K 仍排第一', () => {
    const r = rankLinks(links, OLD_NAME, 0, HIT_KEY, 1);
    expect(r[0].text).toContain('与神同行罪与罚】【1080p+4K中字');
    expect(r[0].d.lapParts).toBe(1);
    expect(r[0].d.parts.some((p) => p.label === '本地多部但候选非全N部')).toBe(false);
  });
});
