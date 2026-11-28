/**
 * B1/B2：网盘匹配（别名 / 年份容差 / 清洗键）与库内 prune。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDirs: string[] = [];
let dbmod: any;
let dir = '';

const MOVIE = 'video/M 深海（2023）4K 60帧';
const RENAMED = 'video/R 原名电影';
const FRANCHISE = 'video/B 变形金刚';

const NET = [
  {
    id: MOVIE, dav: MOVIE, title: '深海', kind: '电影', year: 2023, region: '中国', score: 7.3,
    sizeGB: 3, files: [{ n: 'a.mkv', ep: 0, sea: 0, s: 3, path: `${MOVIE}/a.mkv` }],
    groups: [{ type: 'part', no: 1, sea: 50, count: 1, sizeGB: 3, files: ['a.mkv'] }],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    // 改名后的片子：库里叫新名，旧名留在 aliases
    id: RENAMED, dav: RENAMED, title: '现在的名字', kind: '剧集', year: 2020, region: '美国', score: 8,
    epTotal: 1, files: [{ n: '01.mkv', ep: 1, sea: 1, s: 1, path: `${RENAMED}/01.mkv` }],
    groups: [{ type: 'season', no: 1, sea: 1, count: 1, sizeGB: 1, files: ['01.mkv'] }],
    updatedAt: '2026-11-06 09:00:00',
  },
  {
    id: FRANCHISE, dav: FRANCHISE, title: '变形金刚', kind: '电影', year: 2007, region: '美国', score: 8.3,
    sizeGB: 5, files: [{ n: 'b.mkv', ep: 0, sea: 0, s: 5, path: `${FRANCHISE}/b.mkv` }],
    groups: [{ type: 'part', no: 1, sea: 50, count: 1, sizeGB: 5, files: ['b.mkv'] }],
    updatedAt: '2026-11-06 08:00:00',
  },
];

const ALL = [
  { id: 'a1', title: '深海', kind: '电影', year: '2023', region: '中国', score: 7.3, genres: [] },
  { id: 'a2', title: '现在的名字', kind: '剧集', year: '2020', region: '美国', score: 8, genres: [] },
  { id: 'a3', title: '变形金刚：赛博坦之战：围城', kind: '剧集', year: '2024', region: '美国', score: 8, genres: [] },
  { id: 'a4', title: '没上架的片', kind: '电影', year: '2019', region: '日本', score: 7, genres: [] },
];

function writeFixture() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-match-'));
  tmpDirs.push(dir);
  const files: Record<string, any> = {
    'net.json': NET,
    'all.json': ALL,
    'hist.json': [],
    'intro.json': {},
    'meta_status.json': {},
    'overrides.json': {
      [RENAMED]: { title: '现在的名字', aliases: ['旧名字'] },
    },
    'fixes.json': {},
    'probe.json': {},
  };
  for (const [n, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), JSON.stringify(v), 'utf8');
}

beforeEach(async () => {
  writeFixture();
  process.env.DSH_DB = path.join(dir, 'test.db');
  process.env.DSH_DATA = dir;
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

describe('netDavFor 匹配', () => {
  it('片名 + 年份全等', () => {
    expect(dbmod.netDavFor({ title: '深海', year: 2023 })).toBe(MOVIE);
  });

  it('年份差 1 年也能命中', () => {
    expect(dbmod.netDavFor({ title: '深海', year: 2022 })).toBe(MOVIE);
    expect(dbmod.netDavFor({ title: '深海', year: 2024 })).toBe(MOVIE);
    // 差 2 年不再走容差，只能靠无年份兜底（片名唯一）
    expect(dbmod.netDavFor({ title: '深海', year: 2025 })).toBe(MOVIE);
  });

  it('目录名带画质噪音也能对上（清洗键 + 年份）', () => {
    expect(dbmod.netDavFor({ title: '深海（2023）4K 60帧', year: 2023 })).toBe(MOVIE);
  });

  it('改名后旧名仍能命中（别名）', () => {
    expect(dbmod.netDavFor({ title: '旧名字', year: 2020 })).toBe(RENAMED);
  });

  it('清洗键不跨系列误配', () => {
    // 「变形金刚：赛博坦之战：围城」清洗后会变成「变形金刚」，绝不能配到 2007 那部
    expect(dbmod.netDavFor({ title: '变形金刚：赛博坦之战：围城', year: 2024 })).toBe(null);
  });

  it('网盘没有的片子返回 null', () => {
    expect(dbmod.netDavFor({ title: '没上架的片', year: 2019 })).toBe(null);
  });
});

describe('pruneAllItems 库内删除', () => {
  it('按 id 删库并导出快照', () => {
    const before = dbmod.queryList({ tab: 'all', page: 1, size: 10 }).total;
    expect(before).toBe(4);

    const gone = dbmod.pruneAllItems([{ id: 'a4', title: '没上架的片', year: '2019' }]);
    expect(gone).toEqual(['没上架的片']);
    expect(dbmod.queryList({ tab: 'all', page: 1, size: 10 }).total).toBe(3);

    const snap = JSON.parse(fs.readFileSync(path.join(dir, 'all.json'), 'utf8'));
    expect(snap.length).toBe(3);
    expect(snap.some((x: any) => x.title === '没上架的片')).toBe(false);
  });

  it('没有 id 时回退 title+year', () => {
    const gone = dbmod.pruneAllItems([{ title: '没上架的片', year: '2019' }]);
    expect(gone).toEqual(['没上架的片']);
    expect(dbmod.queryList({ tab: 'all', page: 1, size: 10 }).total).toBe(3);
  });

  it('库里没有的条目不动任何数据', () => {
    const gone = dbmod.pruneAllItems([{ id: 'zzz', title: '根本不存在', year: '1999' }]);
    expect(gone).toEqual([]);
    expect(dbmod.queryList({ tab: 'all', page: 1, size: 10 }).total).toBe(4);
  });
});
