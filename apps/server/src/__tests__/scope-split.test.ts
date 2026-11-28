/**
 * 混合目录拆分（RULES §5）：splitScopes 纯函数 + 列表分页口径。
 *
 * 两条链路必须一致：
 * - 详情接口按 scope 拆分（scope-detail.test.ts）；
 * - 列表分页的单位也必须是拆分后的 scope 条目，否则 total 比实际条目少、跨页会重复。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitScopes } from '../db/queries.ts';

const tvGroup = { type: 'season', no: 1, eps: [1, 2, 3] };
const mvGroup = { type: 'part', no: 1, files: [{ n: 'a.mkv', s: 2 }], meta: { title: '鬼灭之刃 无限列车', year: 2020 } };
const spGroup = { type: 'special', no: 0, files: [{ n: 'ova.mkv', s: 1 }] };

const item = {
  dav: 'baidu/video/鬼灭之刃',
  title: '鬼灭之刃',
  kind: '剧集',
  year: 2019,
  groups: [tvGroup, mvGroup, spGroup],
};

describe('splitScopes', () => {
  it('混合目录拆成 tv / movie 两条，dav 保持基础值', () => {
    const out = splitScopes(item as any);
    expect(out).toHaveLength(2);
    expect(out.map((x: any) => x.scope)).toEqual(['tv', 'movie']);
    expect(out.every((x: any) => x.dav === item.dav)).toBe(true);
  });

  it('tv 条目只留 season/special，movie 条目只留非 season', () => {
    const [tv, mv] = splitScopes(item as any) as any[];
    expect(tv.groups.map((g: any) => g.type)).toEqual(['season', 'special']);
    expect(mv.groups.map((g: any) => g.type)).toEqual(['part']);
  });

  it('movie 条目标题取该组 meta.title，类型电影，年份取 meta.year', () => {
    const [, mv] = splitScopes(item as any) as any[];
    expect(mv.title).toBe('鬼灭之刃 无限列车');
    expect(mv.kind).toBe('电影');
    expect(mv.year).toBe(2020);
  });

  it('movie 条目没有 meta 时回退组的 title/label，再回退整包标题', () => {
    const byLabel = { ...item, groups: [tvGroup, { type: 'part', no: 1, label: '剧场版·最终章', year: 2018 }] };
    const [, mv] = splitScopes(byLabel as any) as any[];
    expect(mv.title).toBe('剧场版·最终章');
    expect(mv.kind).toBe('电影');
    expect(mv.year).toBe(2018);

    const noName = { ...item, groups: [tvGroup, { type: 'part', no: 1 }] };
    const [, mv2] = splitScopes(noName as any) as any[];
    expect(mv2.title).toBe('鬼灭之刃');
    expect(mv2.kind).toBe('电影');
    // 组也没有年份、meta 也没有时，保留整包年份
    expect(mv2.year).toBe(2019);
  });

  it('tv 卡保持本体 title/kind/year', () => {
    const [tv] = splitScopes(item as any) as any[];
    expect(tv.title).toBe('鬼灭之刃');
    expect(tv.kind).toBe('剧集');
    expect(tv.year).toBe(2019);
  });

  it('纯剧集不拆', () => {
    const pure = { ...item, groups: [tvGroup, spGroup] };
    expect(splitScopes(pure as any)).toHaveLength(1);
  });

  it('纯电影（无 season 组）不拆', () => {
    const pure = { ...item, groups: [mvGroup] };
    expect(splitScopes(pure as any)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 列表分页：total = 拆分后条目数；逐页拼接不重不漏
// ---------------------------------------------------------------------------

const MIXED_META_DAV = 'video/M 混合目录 有元数据';
const MIXED_NOMETA_DAV = 'video/N 混合目录 无元数据';

const MIXED_NET = [
  {
    id: 'video/A 纯电影',
    dav: 'video/A 纯电影',
    title: '纯电影',
    kind: '电影',
    year: 1994,
    score: 9.5,
    files: [{ n: '01.mp4', ep: 1, sea: 0, s: 30, path: 'video/A 纯电影/01.mp4' }],
    groups: [],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    id: MIXED_META_DAV,
    dav: MIXED_META_DAV,
    title: '混合目录',
    kind: '剧集',
    year: 2021,
    score: 9,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: `${MIXED_META_DAV}/S01E01.mkv` },
      { n: '剧场版.mkv', ep: 0, sea: 0, s: 2, path: `${MIXED_META_DAV}/剧场版.mkv` },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: '剧场版', year: 2020, count: 1, sizeGB: 2, files: ['剧场版.mkv'] },
    ],
    updatedAt: '2026-11-06 09:00:00',
  },
  {
    id: MIXED_NOMETA_DAV,
    dav: MIXED_NOMETA_DAV,
    title: '无元数据合集',
    kind: '剧集',
    year: 2019,
    score: 8,
    files: [{ n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: `${MIXED_NOMETA_DAV}/S01E01.mkv` }],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: '剧场版·无元数据', year: 2018, count: 0, files: [] },
    ],
    updatedAt: '2026-11-06 08:00:00',
  },
  {
    id: 'video/B 纯剧集',
    dav: 'video/B 纯剧集',
    title: '纯剧集',
    kind: '剧集',
    year: 2005,
    score: 7,
    files: [{ n: 'E01.mkv', ep: 1, sea: 0, s: 4, path: 'video/B 纯剧集/E01.mkv' }],
    groups: [{ type: 'season', no: 0, sea: 0, count: 1, sizeGB: 4, files: ['E01.mkv'] }],
    updatedAt: '2026-11-06 07:00:00',
  },
];

const PURE_NET = [
  {
    id: 'video/A 纯电影',
    dav: 'video/A 纯电影',
    title: '纯电影',
    kind: '电影',
    year: 1994,
    score: 9.5,
    files: [{ n: '01.mp4', ep: 1, sea: 0, s: 30, path: 'video/A 纯电影/01.mp4' }],
    groups: [],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    id: 'video/B 纯剧集',
    dav: 'video/B 纯剧集',
    title: '纯剧集',
    kind: '剧集',
    year: 2005,
    score: 7,
    files: [{ n: 'E01.mkv', ep: 1, sea: 0, s: 4, path: 'video/B 纯剧集/E01.mkv' }],
    groups: [{ type: 'season', no: 0, sea: 0, count: 1, sizeGB: 4, files: ['E01.mkv'] }],
    updatedAt: '2026-11-06 07:00:00',
  },
];

const PARTS_META = {
  [`${MIXED_META_DAV}#part#1`]: { title: '剧场版：最终章', year: 2024 },
};

const tmpDirs: string[] = [];
let dbmod: any;

async function seed(net: any[], partsMeta: Record<string, any> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-scope-split-'));
  tmpDirs.push(dir);
  const files: Record<string, any> = {
    'net.json': net,
    'all.json': [],
    'hist.json': [],
    'intro.json': {},
    'meta_status.json': {},
    'overrides.json': {},
    'fixes.json': {},
    'parts-meta.json': partsMeta,
  };
  for (const [n, v] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, n), JSON.stringify(v), 'utf8');
  }
  process.env.DSH_ROOT = dir;
  process.env.DSH_DB = path.join(dir, 'test.db');
  process.env.DSH_DATA = dir;
  // part-meta / paths.ts 只认 DSH_DATA_DIR，不设就会去读真实 data/parts-meta.json
  process.env.DSH_DATA_DIR = dir;
  process.env.SKILL_DIR = path.join(dir, 'skill');
  const { vi } = await import('vitest');
  vi.resetModules();
  dbmod = await import('../db/index.ts');
  dbmod.migrateFromJson(dir);
  return dir;
}

/** 分页遍历时用来做集合比较的键：同一 dav 的 tv/movie 是两条，必须带 scope。 */
const entryKey = (x: any) => `${x.id}#${x.scope || ''}`;

beforeEach(async () => {
  await seed(MIXED_NET, PARTS_META);
});

afterEach(() => {
  try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 仍被占用 */ }
  }
});

describe('queryList 分页按拆分后的 scope 条目', () => {
  it('搜索拆分后的剧场版标题，并保留整包名搜索', () => {
    const exact = dbmod.searchAll('剧场版：最终章', 1);
    expect(exact.net).toMatchObject([{ dav: MIXED_META_DAV, scope: 'movie', title: '剧场版：最终章' }]);
    const base = dbmod.searchAll('混合目录', 20).net.filter((it: any) => it.dav === MIXED_META_DAV);
    expect(base.map((it: any) => it.scope)).toEqual(['tv', 'movie']);
  });

  it('total 等于拆分后条目数（原始 4 行 → 6 条）', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200 });
    expect(r.total).toBe(6);
    expect(r.items).toHaveLength(6);
  });

  it('分类筛选先拆分再计数，电影页只能拿到电影卡', () => {
    const first = dbmod.queryList({ tab: 'net', kind: '电影', page: 1, size: 2 });
    const second = dbmod.queryList({ tab: 'net', kind: '电影', page: 2, size: 2 });
    const movies = [...first.items, ...second.items];
    expect(first.total).toBe(movies.length);
    expect(second.total).toBe(first.total);
    expect(movies.every((item: any) => item.kind === '电影')).toBe(true);
    expect(movies.find((item: any) => item.dav === MIXED_META_DAV)?.scope).toBe('movie');
    const tv = dbmod.queryList({ tab: 'net', kind: '剧集', page: 1, size: 200 });
    expect(tv.items.every((item: any) => item.kind === '剧集')).toBe(true);
    expect(tv.items.find((item: any) => item.dav === MIXED_META_DAV)?.scope).toBe('tv');
  });

  it('size=2 逐页拼接：不重不漏，且每页条目数 = min(size, total-offset)', () => {
    const full = dbmod.queryList({ tab: 'net', page: 1, size: 200 });
    const fullKeys = new Set(full.items.map(entryKey));
    const paged: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const r = dbmod.queryList({ tab: 'net', page, size: 2 });
      expect(r.total).toBe(6); // 每页 total 恒定
      const want = Math.max(0, Math.min(2, 6 - (page - 1) * 2));
      expect(r.items).toHaveLength(want);
      paged.push(...r.items.map(entryKey));
    }
    expect(paged).toHaveLength(6);
    expect(new Set(paged)).toEqual(fullKeys);
    expect(paged).toHaveLength(new Set(paged).size); // 无重复
  });

  it('列表里的 movie 卡：title 取 meta.title、kind=电影、year 取 meta.year', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200 });
    const mv = r.items.find((x: any) => x.dav === MIXED_META_DAV && x.scope === 'movie');
    expect(mv).toBeTruthy();
    expect(mv.title).toBe('剧场版：最终章');
    expect(mv.kind).toBe('电影');
    expect(mv.year).toBe(2024);
  });

  it('没有分部 meta 时 movie 卡回退组 title/label 与组 year', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200 });
    const mv = r.items.find((x: any) => x.dav === MIXED_NOMETA_DAV && x.scope === 'movie');
    expect(mv).toBeTruthy();
    expect(mv.title).toBe('剧场版·无元数据');
    expect(mv.kind).toBe('电影');
    expect(mv.year).toBe(2018);
  });

  it('tv 卡保持本体 title/kind/year', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200 });
    const tv = r.items.find((x: any) => x.dav === MIXED_META_DAV && x.scope === 'tv');
    expect(tv).toBeTruthy();
    expect(tv.title).toBe('混合目录');
    expect(tv.kind).toBe('剧集');
    expect(tv.year).toBe(2021);
  });

  it('纯剧集/纯电影（无混合目录）仍走原 SQL 分页，total/items 不变', async () => {
    try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
    await seed(PURE_NET);
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 1 });
    expect(r.total).toBe(2);
    expect(r.items).toHaveLength(1);
    expect(r.items.every((x: any) => !x.scope)).toBe(true);
    const all = dbmod.queryList({ tab: 'net', page: 1, size: 10 });
    expect(all.total).toBe(2);
    expect(all.items.map((x: any) => x.title).sort()).toEqual(['纯剧集', '纯电影']);
  });
});

// ---------------------------------------------------------------------------
// sort=title：混合目录按拆分后的展示标题排序（整包标题 ≠ 卡片标题）
// ---------------------------------------------------------------------------

/** 每个包：整包标题 s1..s4 与剧场版标题故意错位；s3/s4 的剧场版同名，用来验稳定性 */
const SORT_NET = [
  {
    id: 'video/s1', dav: 'video/s1', title: 'AAA', kind: '剧集', year: 2021, score: 9,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: 'video/s1/S01E01.mkv' },
      { n: 'mv.mkv', ep: 0, sea: 0, s: 2, path: 'video/s1/mv.mkv' },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: 'mv', year: 2020, count: 1, sizeGB: 2, files: ['mv.mkv'] },
    ],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    id: 'video/s2', dav: 'video/s2', title: 'MMM', kind: '剧集', year: 2020, score: 8,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: 'video/s2/S01E01.mkv' },
      { n: 'mv.mkv', ep: 0, sea: 0, s: 2, path: 'video/s2/mv.mkv' },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: 'mv', year: 2019, count: 1, sizeGB: 2, files: ['mv.mkv'] },
    ],
    updatedAt: '2026-11-06 09:00:00',
  },
  {
    id: 'video/s3', dav: 'video/s3', title: 'P3', kind: '剧集', year: 2019, score: 7,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: 'video/s3/S01E01.mkv' },
      { n: 'mv.mkv', ep: 0, sea: 0, s: 2, path: 'video/s3/mv.mkv' },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: 'mv', year: 2018, count: 1, sizeGB: 2, files: ['mv.mkv'] },
    ],
    updatedAt: '2026-11-06 08:00:00',
  },
  {
    id: 'video/s4', dav: 'video/s4', title: 'P4', kind: '剧集', year: 2018, score: 6,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: 'video/s4/S01E01.mkv' },
      { n: 'mv.mkv', ep: 0, sea: 0, s: 2, path: 'video/s4/mv.mkv' },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: 'mv', year: 2017, count: 1, sizeGB: 2, files: ['mv.mkv'] },
    ],
    updatedAt: '2026-11-06 07:00:00',
  },
];

const SORT_PARTS_META = {
  'video/s1#part#1': { title: 'ZZZ', year: 2020 },
  'video/s2#part#1': { title: 'BBB', year: 2019 },
  'video/s3#part#1': { title: 'DUP', year: 2018 },
  'video/s4#part#1': { title: 'DUP', year: 2017 },
};

describe('queryList sort=title 按拆分后的展示标题排序', () => {
  it('混合目录 movie 卡按拆分后标题落位，不再跟着整包标题走', async () => {
    try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
    await seed(SORT_NET, SORT_PARTS_META);
    // 整包标题顺序 AAA→MMM→P3→P4；拆分后剧场版标题 ZZZ/BBB/DUP/DUP 若仍按整包排，
    // ZZZ 会紧跟 AAA、BBB 会紧跟 MMM。按展示标题排则是 AAA, BBB, DUP, DUP, MMM, P3, P4, ZZZ。
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200, sort: 'title' });
    expect(r.total).toBe(8);
    expect(r.items.map((x: any) => x.title)).toEqual(['AAA', 'BBB', 'DUP', 'DUP', 'MMM', 'P3', 'P4', 'ZZZ']);
    // BBB 是 s2 的剧场版卡，必须排在自己的 tv 卡（MMM）前面，而不是挨着 MMM 之后
    const bbb = r.items.find((x: any) => x.title === 'BBB');
    expect(bbb).toMatchObject({ dav: 'video/s2', scope: 'movie', kind: '电影' });
  });

  it('相同标题保持 SQL 原始顺序（稳定）', async () => {
    try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
    await seed(SORT_NET, SORT_PARTS_META);
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200, sort: 'title' });
    const dups = r.items.filter((x: any) => x.title === 'DUP');
    expect(dups.map((x: any) => x.dav)).toEqual(['video/s3', 'video/s4']);
  });

  it('按卡片自己的评分排序，缺少分部评分的电影卡排在有评分的卡之后', async () => {
    try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
    await seed(SORT_NET, SORT_PARTS_META);
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 200, sort: 'score' });
    expect(r.items.map((x: any) => `${x.dav}#${x.scope}`)).toEqual([
      'video/s1#tv', 'video/s2#tv', 'video/s3#tv', 'video/s4#tv',
      'video/s1#movie', 'video/s2#movie', 'video/s3#movie', 'video/s4#movie',
    ]);
  });
});
