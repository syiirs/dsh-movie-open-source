import { describe, expect, it } from 'vitest';
import { collectionComplete, epBadge, epText, mediaInventory, posterBadges } from './cards.ts';

describe('详情页收录状态', () => {
  it('与电影卡片使用同一部数，缺收录或缺分母时保留补全入口', () => {
    const item = { kind: '电影', colTotal: 11, inventory: { files: 11, episodes: 0, specials: 1, units: 11 } };
    expect(collectionComplete(item)).toBe(true);
    expect(posterBadges(item).map(badge => badge.text)).toContain('全 11 部');
    expect(collectionComplete({ ...item, inventory: { ...item.inventory, units: 10 } })).toBe(false);
    expect(collectionComplete({ ...item, colTotal: undefined })).toBe(false);
  });

  it('剧集至少要有明确的集数分母，并确认季数和集数都收齐', () => {
    const item = { kind: '剧集', publishedEpisodes: 24, totalSeasons: 2,
      inventory: { episodes: 24, units: 2, specials: 4, files: 30 } };
    expect(collectionComplete(item)).toBe(true);
    expect(collectionComplete({ ...item, inventory: { ...item.inventory, units: 1 } })).toBe(false);
    expect(collectionComplete({ ...item, publishedEpisodes: 25 })).toBe(false);
    expect(collectionComplete({ ...item, publishedEpisodes: null })).toBe(false);
  });
});

const g = (n: number, type = 'season') =>
  Array.from({ length: n }, (_, i) => ({ type, count: 8, season: i + 1 }));

describe('epText 网盘六分支', () => {
  it('用服务端主线收录数，缺少 API 分母时不回退本地旧分母', () => {
    const groups = [{ type: 'season', eps: [1], files: [{ ep: 1 }, { ep: 1 }] }, { type: 'special', files: ['番外.mkv'] }];
    const inventory = mediaInventory({ kind: '剧集', groups });
    expect(inventory).toEqual({ episodes: 1, specials: 1, files: 3, units: 1 });
    expect(epText({ kind: '剧集', inventory, epTotal: 20, publishedEpisodes: null })).toBe('1 集');
    expect(epText({ kind: '剧集', inventory, publishedEpisodes: 1, tvStatus: 'Ended' })).toBe('全1集');
  });
  it('电影不给集数', () => {
    expect(epText({ kind: '电影', epTotal: 1, epCount: 1 })).toBe('');
  });

  it('已完结 · 收全', () => {
    expect(epText({ kind: '剧集', status: '完结', epTotal: 20, groups: [{ type: 'season', count: 20 }] })).toBe('全20集');
  });

  it('已完结 · 未收全', () => {
    expect(epText({ kind: '剧集', status: '完结', epTotal: 40, groups: g(2) })).toBe('16/40 集');
  });

  it('已完结 · 无总数', () => {
    expect(epText({ kind: '剧集', status: '完结', groups: g(2) })).toBe('16 集');
  });

  it('更新中 · 收全', () => {
    expect(epText({ kind: '剧集', status: '更新中', epTotal: 16, groups: g(2) })).toBe('更新至16集');
  });

  it('更新中 · 未收全', () => {
    expect(epText({ kind: '剧集', status: '更新中', epTotal: 40, groups: g(2) })).toBe('16/40 集');
  });

  it('更新中 · 无总数', () => {
    expect(epText({ kind: '剧集', status: '更新中', groups: g(1) })).toBe('8 集');
  });

  it('集数超过 API 总数时仍显示实际比例', () => {
    expect(epText({ kind: '剧集', tvStatus: 'Ended', epTotal: 8, epCount: 9 })).toBe('9/8 集');
    expect(epText({ kind: '剧集', tvStatus: 'Returning Series', epTotal: 8, epCount: 9 })).toBe('9/8 集');
  });

  it('同季不同画质只算一次，每季重复集号、特别篇分别计数', () => {
    const groups = [
      { type: 'season', count: 3, files: [{ ep: 1 }, { ep: 1 }, { n: 'S01E02-1080p.mkv' }] },
      { type: 'season', count: 3, files: [{ ep: 1 }, { n: 'S02E01-4K.mkv' }, { ep: 2 }] },
      { type: 'special', count: 1, files: [{ n: '特别篇.mkv' }] },
      { type: 'part', count: 1, files: [{ n: '剧场版.mkv' }] },
    ];
    expect(epText({ kind: '剧集', tvStatus: 'Ended', epTotal: 5, groups })).toBe('全5集');
    expect(epText({ kind: '剧集', tvStatus: 'Returning Series', epTotal: 5, groups })).toBe('更新至5集');
  });

  it('API 未给出明确更新状态时，集数相同也不显示完结或更新中', () => {
    expect(epBadge({ kind: '剧集', tvStatus: 'Planned', epTotal: 8, epCount: 8 }))
      .toEqual({ text: '8/8 集', tone: 'none' });
  });
});

describe('epText 全网', () => {
  it('剧集给全 xx 集', () => {
    expect(epText({ _src: 'all', kind: '剧集', epTotal: 20 })).toBe('全20集');
  });
  it('电影/动漫不给', () => {
    expect(epText({ _src: 'all', kind: '电影', epTotal: 1 })).toBe('');
  });
});

describe('posterBadges 网盘四分', () => {
  it('电影单部只有类型', () => {
    expect(posterBadges({ kind: '电影', colTotal: 1 }).map((b) => b.text)).toEqual(['电影']);
  });

  it('已完结 · 未收全 → 共 3/4 季', () => {
    const b = posterBadges({ kind: '剧集', status: '完结', totalUnits: 4, groups: g(3) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结', '3/4 季']);
  });

  it('已完结 · 收全 → 全 4 季', () => {
    const b = posterBadges({ kind: '剧集', status: '完结', totalUnits: 4, groups: g(4) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结', '全 4 季']);
  });

  it('更新中 · 未收全 → 3/4 季', () => {
    const b = posterBadges({ kind: '剧集', status: '更新中', totalUnits: 4, groups: g(3) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '更新中', '3/4 季']);
  });

  it('更新中 · 收全 → 全 4 季（与状态无关）', () => {
    const b = posterBadges({ kind: '剧集', status: '更新中', totalUnits: 4, groups: g(4) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '更新中', '全 4 季']);
  });

  it('两季均有资源但仍缺集时，季角标和集数各显示比例', () => {
    const item = { kind: '剧集', tvStatus: 'Returning Series', totalSeasons: 2, publishedEpisodes: 16,
      inventory: { episodes: 12, specials: 0, files: 12, units: 2 } };
    expect(posterBadges(item).at(-1)).toEqual({ text: '2/2 季', kind: 'part' });
    expect(epBadge(item)?.text).toBe('12/16 集');
  });

  it('单季不显示收集角标', () => {
    const b = posterBadges({ kind: '剧集', status: '完结', totalUnits: 1, groups: g(1) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结']);
  });

  it('电影 series 走 部 单位（不显示完结状态）', () => {
    const b = posterBadges({ kind: '电影', status: '完结', totalUnits: 10, groups: g(3, 'part') });
    expect(b.map((x) => x.text)).toEqual(['电影', '3/10 部']);
  });

  it('剧场版尾标保留', () => {
    const b = posterBadges({ kind: '剧集', status: '完结', movies: [1, 2] });
    expect(b.map((x) => x.text)).toContain('+剧场版2');
  });
});

describe('posterBadges 全网', () => {
  it('剧集：类型 + 已完结 + 共 4 季', () => {
    const b = posterBadges({ _src: 'all', kind: '剧集', tvStatus: 'Ended', totalSeasons: 4 });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结', '全 4 季']);
  });

  it('电影：类型 + 共 12 部', () => {
    const b = posterBadges({ _src: 'all', kind: '电影', colTotal: 12 });
    expect(b.map((x) => x.text)).toEqual(['电影', '全 12 部']);
  });

  it('更新中', () => {
    const b = posterBadges({ _src: 'all', kind: '剧集', tvStatus: 'Returning Series', totalSeasons: 2 });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '更新中', '全 2 季']);
  });

  it('无总季部则只有类型+状态', () => {
    const b = posterBadges({ _src: 'all', kind: '电影' });
    expect(b.map((x) => x.text)).toEqual(['电影']);
  });
});

describe('修正：动漫按剧集/电影分型 + 无分母时按集数判全', () => {
  it('动漫连载（有分组）→ 季', () => {
    const b = posterBadges({ kind: '动漫', status: '更新中', totalUnits: 3, groups: g(2) });
    expect(b.map((x) => x.text)).toEqual(['动漫', '更新中', '2/3 季']);
  });

  it('动漫剧场版（part 分组）→ 部', () => {
    const b = posterBadges({ kind: '动漫', status: '完结', totalUnits: 5, groups: g(2, 'part') });
    expect(b.map((x) => x.text)).toEqual(['动漫', '已完结', '2/5 部']);
  });

  it('无分母 → 不显示收集角标（不给半成品）', () => {
    const b = posterBadges({ kind: '剧集', status: '完结', epTotal: 24, groups: [{ type: 'season', count: 12 }, { type: 'season', count: 12 }] });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结']);
  });

  it('无分母 → 不显示（未收全同）', () => {
    const b = posterBadges({ kind: '剧集', tvStatus: 'Ended', epTotal: 40, groups: g(4) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '已完结']);
  });

  it('更新中、无分母 → 不显示', () => {
    const b = posterBadges({ kind: '剧集', status: '更新中', groups: g(4) });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '更新中']);
  });

  it('全网动漫给 全 xx 集', () => {
    expect(epText({ _src: 'all', kind: '动漫', epTotal: 200 })).toBe('全200集');
  });
});
describe('TMDB 状态映射', () => {
  it('电影 Released 不出状态角标', () => {
    const b = posterBadges({ _src: 'all', kind: '电影', tvStatus: 'Released' });
    expect(b.map((x) => x.text)).toEqual(['电影']);
  });
  it('Returning Series → 更新中', () => {
    const b = posterBadges({ _src: 'all', kind: '剧集', tvStatus: 'Returning Series', totalSeasons: 4 });
    expect(b.map((x) => x.text)).toEqual(['电视剧', '更新中', '全 4 季']);
  });
});

describe('epBadge 集数 + 颜色 tone（2026-11-06 定稿）', () => {
  const g = (n: number) => Array.from({ length: n }, () => ({ type: 'season', count: 10 }));

  it('已完结 · 收全 → 全xx集 / done', () => {
    expect(epBadge({ kind: '剧集', status: '完结', epTotal: 20, groups: [{ type: 'season', count: 20 }] }))
      .toEqual({ text: '全20集', tone: 'done' });
  });

  it('已完结 · 未全 → xx/xx 集 / done', () => {
    expect(epBadge({ kind: '剧集', status: '完结', epTotal: 40, groups: g(2) }))
      .toEqual({ text: '20/40 集', tone: 'done' });
  });

  it('更新中 · 收全 → 更新至xx集 / run', () => {
    expect(epBadge({ kind: '剧集', status: '更新中', epTotal: 20, groups: [{ type: 'season', count: 20 }] }))
      .toEqual({ text: '更新至20集', tone: 'run' });
  });

  it('更新中 · 未全 → xx/xx 集 / run', () => {
    expect(epBadge({ kind: '剧集', status: '更新中', epTotal: 40, groups: g(2) }))
      .toEqual({ text: '20/40 集', tone: 'run' });
  });

  it('待上映 · 有总集数 → xx集 / soon（不得出现 xx/xx）', () => {
    const b = epBadge({ _src: 'all', kind: '剧集', status: '待上映', epTotal: 16 });
    expect(b).toEqual({ text: '16集', tone: 'soon' });
    expect(b!.text).not.toContain('/');
  });

  it('待上映 · 无总集数 → 不写', () => {
    expect(epBadge({ _src: 'all', kind: '剧集', status: '待上映' })).toBeNull();
  });

  it('电影一律不写', () => {
    expect(epBadge({ kind: '电影', epTotal: 1, epCount: 1 })).toBeNull();
    expect(epBadge({ _src: 'all', kind: '电影', status: '待上映', epTotal: 1 })).toBeNull();
  });

  it('全网更新中 → 更新至xx集 / run', () => {
    expect(epBadge({ _src: 'all', kind: '剧集', tvStatus: 'Returning Series', epTotal: 154 }))
      .toEqual({ text: '更新至154集', tone: 'run' });
  });
});
