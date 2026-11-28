/**
 * scope 详情回归：同一个混合目录，?scope=tv 与 ?scope=movie 要返回各自的标题/类型/年份。
 *
 * 关键点：
 * - 分部标题/年份在 data/parts-meta.json（不落 groups 表），queryDetail 必须自己合并；
 * - 没有分部元数据时，电影标题回退到组的 title/label，年份回退到组的 year，再回退整包 year；
 * - scope=tv 保持整包标题，类型固定「剧集」。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAV = 'video/M 混合目录 剧集+剧场版';
const DAV_NO_META = 'video/N 混合目录 无分部元数据';

const NET = [
  {
    id: DAV,
    dav: DAV,
    title: '混合目录',
    kind: '剧集',
    year: 2021,
    region: '日本',
    score: 8,
    files: [
      { n: 'S01E01.mkv', ep: 1, sea: 1, s: 1, path: `${DAV}/S01E01.mkv` },
      { n: '剧场版.mkv', ep: 0, sea: 0, s: 2, path: `${DAV}/剧场版.mkv` },
    ],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 1, sizeGB: 1, files: ['S01E01.mkv'] },
      { type: 'part', no: 1, label: '剧场版', count: 1, sizeGB: 2, files: ['剧场版.mkv'] },
    ],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    id: DAV_NO_META,
    dav: DAV_NO_META,
    title: '无分部元数据合集',
    kind: '剧集',
    year: 2019,
    region: '美国',
    score: 7,
    files: [],
    groups: [
      { type: 'season', no: 0, sea: 1, count: 0, files: [] },
      { type: 'part', no: 2, label: '剧场版·无元数据', year: 2020, count: 0, files: [] },
    ],
    updatedAt: '2026-11-06 09:00:00',
  },
];

const PARTS_META = {
  [`${DAV}#part#1`]: { title: '剧场版：最终章', year: 2024 },
};

const tmpDirs: string[] = [];
let dbmod: any;
let dir = '';

function writeFixture() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-scope-detail-'));
  tmpDirs.push(dir);
  const files: Record<string, any> = {
    'net.json': NET,
    'all.json': [],
    'hist.json': [],
    'intro.json': {},
    'meta_status.json': {},
    'overrides.json': {},
    'fixes.json': {},
    'parts-meta.json': PARTS_META,
  };
  for (const [n, v] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, n), JSON.stringify(v), 'utf8');
  }
}

beforeEach(async () => {
  writeFixture();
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
});

afterEach(() => {
  try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 仍被占用 */ }
  }
});

describe('queryDetail 按 scope 取值', () => {
  it('movie：标题取分部 meta.title，类型电影，年份优先 meta.year', () => {
    const it = dbmod.queryDetail(DAV, 'movie');
    expect(it.title).toBe('剧场版：最终章');
    expect(it.kind).toBe('电影');
    expect(it.year).toBe(2024);
    expect(it.scope).toBe('movie');
    expect(it.groups).toHaveLength(1);
    expect(it.groups[0]).toMatchObject({ type: 'part', no: 1 });
    expect(it.groups[0].meta).toMatchObject({ title: '剧场版：最终章', year: 2024 });
    expect(it.files.map((f: any) => f.n)).toEqual(['剧场版.mkv']);
  });

  it('tv：标题保持整包，类型剧集，只留剧集/特别篇组', () => {
    const it = dbmod.queryDetail(DAV, 'tv');
    expect(it.title).toBe('混合目录');
    expect(it.kind).toBe('剧集');
    expect(it.year).toBe(2021);
    expect(it.scope).toBe('tv');
    expect(it.groups).toHaveLength(1);
    expect(it.groups[0].type).toBe('season');
    expect(it.files.map((f: any) => f.n)).toEqual(['S01E01.mkv']);
  });

  it('movie 无 meta：标题回退 label，年份回退组 year', () => {
    const it = dbmod.queryDetail(DAV_NO_META, 'movie');
    expect(it.title).toBe('剧场版·无元数据');
    expect(it.kind).toBe('电影');
    expect(it.year).toBe(2020);
  });

  it('不带 scope 时行为不变', () => {
    const it = dbmod.queryDetail(DAV);
    expect(it.title).toBe('混合目录');
    expect(it.kind).toBe('剧集');
    expect(it.year).toBe(2021);
    expect(it.scope).toBeUndefined();
    expect(it.groups).toHaveLength(2);
    expect(it.files).toHaveLength(2);
  });

  it('单条同步将当前覆盖资料写入派生库，只更新指定条目', () => {
    const current = { kind: '电影', metaTitle: '新资料', score: 8.4 };
    fs.writeFileSync(path.join(dir, 'overrides.json'), JSON.stringify({ [DAV]: current, [DAV_NO_META]: { score: 2 } }));
    dbmod.migrateDavFromJson(DAV, dir);
    expect(dbmod.queryDetail(DAV).override).toEqual(current);
    expect(dbmod.queryDetail(DAV_NO_META).override).toBeNull();
    fs.writeFileSync(path.join(dir, 'overrides.json'), '{}');
    dbmod.migrateDavFromJson(DAV, dir);
    expect(dbmod.queryDetail(DAV).override).toBeNull();
  });

  it('两季同名文件按完整路径归组，全网指定季只关联有文件的季', () => {
    const dav = 'baidu/video/测试剧集';
    const paths = ['第1季/01.mkv', '第2季/01.mkv'];
    const files = paths.map((file, i) => ({ n: '01.mkv', ep: 1, sea: i + 1, s: 1, path: `${dav}/${file}` }));
    const groups = paths.map((file, i) => ({ type: 'season', no: i + 1, sea: i + 1, count: 1, files: [file] }));
    fs.writeFileSync(path.join(dir, 'net.json'), JSON.stringify([...NET, { dav, title: '测试剧集', year: 2020, kind: '剧集', files, groups }]));
    dbmod.migrateDavFromJson(dav, dir);
    const item = dbmod.queryDetail(dav);
    expect(item.groups.map((group: any) => group.files[0].path)).toEqual(files.map(file => file.path));
    expect(item.inventory).toEqual({ episodes: 2, specials: 0, files: 2, units: 2 });
    expect(dbmod.netLinkFor({ title: '测试剧集 第二季', year: 2022, kind: '剧集' })).toMatchObject({ dav, group: { type: 'season', no: 2 } });
    expect(dbmod.netLinkFor({ title: '测试剧集 第三季', year: 2023, kind: '剧集' })).toBeNull();
  });
});
