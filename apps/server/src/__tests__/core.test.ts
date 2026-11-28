/**
 * B 阶段：核心回归测试（DB 层）
 * 每个用例前把 DSH_DB 指到临时文件，动态 import，保证互不影响。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// 每个 mkfix() 建一个临时库目录，用例结束统一删掉，避免 %TEMP% 里堆 dshmovie-*
const tmpDirs: string[] = [];
afterEach(() => {
  // 先关掉 sqlite 句柄，否则 Windows 上 rmSync 会因文件占用失败
  try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭或未初始化 */ }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 仍被占用时留给系统清理 */ }
  }
});

let dbmod: any;
let wmod: any;
let tmpDir = '';

function mkfix() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-'));
  tmpDirs.push(tmpDir);
  const net = [
    {
      id: 'video/A 肖申克的救赎（1994）4K',
      dav: 'video/A 肖申克的救赎（1994）4K',
      title: '肖申克的救赎',
      kind: '电影',
      year: 1994,
      region: '美国',
      score: 9.3,
      cover: 'covers/_db_1291546.jpg',
      tags: ['4K'],
      genres: ['剧情', '犯罪'],
      colTotal: 1,
      pop: 53,
      sizeGB: 32.8,
      files: [{ n: '01.mp4', ep: 1, sea: 0, s: 32.8, path: 'video/A 肖申克的救赎（1994）4K/01.mp4' }],
      groups: [],
      updatedAt: '2026-11-06 10:00:00',
    },
    {
      id: 'video/B 请回答1988',
      dav: 'video/B 请回答1988',
      title: '请回答1988',
      kind: '剧集',
      year: 1988,
      region: '韩国',
      score: 9,
      cover: 'covers/_db_26302614.jpg',
      tags: [],
      genres: ['剧情', '喜剧'],
      epTotal: 20,
      totalSeasons: 1,
      pop: 17,
      sizeGB: 79.6,
      files: [
        { n: 'E01.mkv', ep: 1, sea: 0, s: 4, path: 'video/B 请回答1988/E01.mkv' },
        { n: 'E02.mkv', ep: 2, sea: 0, s: 4, path: 'video/B 请回答1988/E02.mkv' },
      ],
      groups: [{ type: 'season', no: 1, sea: 0, count: 2, sizeGB: 8, eps: [1, 2], files: [] }],
      updatedAt: '2026-11-06 09:00:00',
    },
  ];
  const all = [
    { id: 'a1', title: '肖申克的救赎', kind: '电影', year: 1994, score: 9.3, cover: 'x.jpg', colTotal: 1, pop: 53 },
    { id: 'a2', title: '越狱', kind: '剧集', year: 2005, score: 9.1, cover: 'y.jpg', pop: 30 },
  ];
  const hist = [{ dav: 'video/B 请回答1988', season: 1, ep: 3, pos: 120, dur: 3600, ts: 1762300000000 }];
  const meta = {
    'video/B 请回答1988': { id: '', tseasons: 1, total: 0, eps: 20, year: '1988', status: '完结', v: 3 },
  };
  const ovr = { 'video/A 肖申克的救赎（1994）4K': { title: '肖申克的救赎', kind: 'movies', cover: 'covers/_db_1291546.jpg' } };
  for (const [n, v] of Object.entries({ 'net.json': net, 'all.json': all, 'hist.json': hist, 'meta_status.json': meta, 'overrides.json': ovr })) {
    fs.writeFileSync(path.join(tmpDir, n), JSON.stringify(v), 'utf8');
  }
  return tmpDir;
}

beforeEach(async () => {
  const dir = mkfix();
  process.env.DSH_DB = path.join(dir, 'test.db');
  // 写操作改为「JSON 是事实来源」后，DSH_DATA 也要指到临时目录，否则会写仓库里的 data/
  process.env.DSH_DATA = dir;
  // overrides 会镜像到技能目录，测试必须隔离，否则会覆盖真实的 baidu-watch/overrides.json
  process.env.SKILL_DIR = path.join(dir, 'skill');
  const { vi } = await import('vitest');
  vi.resetModules();
  dbmod = await import('../db/index.ts');
  wmod = await import('../db/write-api.ts');
  dbmod.migrateFromJson(dir);
});

describe('迁移与查询', () => {
  it('迁移后计数正确', () => {
    const s = dbmod.stats();
    expect(s.titles).toBe(2);
    expect(s.allItems).toBe(2);
    expect(s.history).toBe(1);
  });

  it('外部进程修正片名和年份后，全网关联重新读取网盘索引', () => {
    const dav = 'video/A 肖申克的救赎（1994）4K';
    const movie = { title: '修正后的片名', year: 2025, kind: '电影' };
    expect(dbmod.netLinkFor(movie)).toBeNull();
    const writer = new DatabaseSync(path.join(tmpDir, 'test.db'));
    try {
      writer.prepare('UPDATE titles SET title=?, year=? WHERE dav=?').run(movie.title, movie.year, dav);
      expect(dbmod.netLinkFor(movie)).toMatchObject({ dav });
    } finally {
      writer.close();
    }
  });

  it('meta_status 兜底 status/epTotal', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 10 });
    const it = r.items.find((x: any) => x.title === '请回答1988');
    expect(it.status).toBe('完结');
    expect(it.epTotal).toBe(20);
  });

  it('overrides.kind 覆盖成电影', () => {
    const r = dbmod.queryList({ tab: 'net', page: 1, size: 10 });
    const it = r.items.find((x: any) => x.title === '肖申克的救赎');
    expect(it.kind).toBe('电影');
    expect(it.colTotal).toBe(1);
  });

  it('筛选 kind / 排序 / 分页', () => {
    const r1 = dbmod.queryList({ tab: 'net', kind: '剧集', page: 1, size: 10 });
    expect(r1.total).toBe(1);
    expect(r1.items[0].title).toBe('请回答1988');
    const r2 = dbmod.queryList({ tab: 'net', page: 1, size: 1, sort: 'recent' });
    expect(r2.items.length).toBe(1);
    expect(r2.total).toBe(2);
  });

  it('详情带 files/groups/history', () => {
    const d = dbmod.queryDetail('video/B 请回答1988');
    expect(d).toBeTruthy();
    expect(d.files?.length ?? 0).toBe(2);
    expect(d.groups.length).toBe(1);
    expect(d.history.pos).toBe(120);
    expect(d.history.ep).toBe(3);
  });

  it('中文搜索（FTS trigram）与短词回退', () => {
    const a = dbmod.searchAll('肖申克', 5);
    expect(a.net.length + a.all.length).toBeGreaterThan(0);
    expect((a.net[0] || a.all[0]).title).toContain('肖申克');
    const b = dbmod.queryList({ tab: 'net', q: '请回', page: 1, size: 10 });
    expect(b.total).toBe(1);
  });

  it('网盘过滤先于搜索上限，全网搜索不受影响', () => {
    fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({ values: { mountMode: 'baidu' } }));
    const db = dbmod.getDb();
    const a = 'quark/video/测试片-先插入';
    const b = 'baidu/video/测试片-可见';
    const insert = db.prepare('INSERT INTO titles (dav,title,kind) VALUES (?,?,?)');
    const fts = db.prepare('INSERT INTO search_fts(dav,txt) VALUES (?,?)');
    for (const dav of [a, b]) {
      insert.run(dav, dav.split('/').at(-1), '电影');
      fts.run(dav, dav);
    }
    db.prepare('INSERT INTO all_items (id,title) VALUES (?,?)').run('outside', '测试片全网');
    db.prepare('INSERT INTO search_fts_all(item_id,txt) VALUES (?,?)').run('outside', '测试片全网');
    for (const term of ['测试', '测试片']) {
      const result = dbmod.searchAll(term, 1);
      expect(result.net.map((item: any) => item.dav)).toEqual([b]);
      expect(result.all.map((item: any) => item.id)).toEqual(['outside']);
    }
  });
});

describe('写操作', () => {
  it('改名：写 aliases 并重建 FTS', () => {
    const res = wmod.renameTitle('video/A 肖申克的救赎（1994）4K', '肖申克');
    expect(res.title).toBe('肖申克');
    expect(res.old).toBe('肖申克的救赎');
    const d = dbmod.queryDetail('video/A 肖申克的救赎（1994）4K');
    expect(d.title).toBe('肖申克');
    const hit = dbmod.queryList({ tab: 'net', q: '肖申克', page: 1, size: 10 });
    expect(hit.total).toBe(1);
    const oldAlias = dbmod.queryList({ tab: 'net', q: '肖申克的救赎', page: 1, size: 10 });
    expect(oldAlias.total).toBe(1);
  });

  it('进度 upsert 与最近播放', () => {
    wmod.writeProgress({ dav: 'video/A 肖申克的救赎（1994）4K', season: 0, ep: 1, pos: 33, dur: 8000, ts: 1762400000000, file: '01.mp4' });
    const h = dbmod.recentHistory(5);
    expect(h[0].dav).toBe('video/A 肖申克的救赎（1994）4K');
    expect(h[0].pos).toBe(33);
    wmod.writeProgress({ dav: 'video/A 肖申克的救赎（1994）4K', season: 0, ep: 1, pos: 99, dur: 8000, ts: 1762400001000, file: '01.mp4' });
    const h2 = dbmod.recentHistory(5);
    expect(h2.filter((x: any) => x.dav === 'video/A 肖申克的救赎（1994）4K').length).toBe(1);
    expect(h2[0].pos).toBe(99);
  });
});

describe('纯函数', () => {
  it('aliasesOf 去掉年份并做归一化', () => {
    const a = dbmod.aliasesOf('肖申克的救赎（1994）', 'The Shawshank Redemption');
    expect(a).toContain('肖申克的救赎（1994）');
    expect(a).toContain('肖申克的救赎');
    expect(a.some((x: string) => x.includes('shawshank'))).toBe(true);
  });
});

describe('自然语言解析 parseNl', () => {
  it('90 年代香港警匪片', async () => {
    const { parseNl } = await import('../nl.ts');
    const { filters } = parseNl('90 年代香港警匪片');
    expect(filters.yearFrom).toBe(1990);
    expect(filters.yearTo).toBe(1999);
    expect(filters.region).toBe('香港');
    expect(filters.genre).toBe('犯罪');
  });
  it('高分科幻电影，不要恐怖', async () => {
    const { parseNl } = await import('../nl.ts');
    const { filters } = parseNl('高分科幻电影，不要恐怖');
    expect(filters.kind).toBe('电影');
    expect(filters.genre).toBe('科幻');
    expect(filters.scoreMin).toBe(8);
    expect(filters.excludeGenres).toContain('恐怖');
  });
  it('日剧 → 地区日本，且不残留关键词', async () => {
    const { parseNl } = await import('../nl.ts');
    const { filters } = parseNl('想看点轻松的日剧');
    expect(filters.region).toBe('日本');
    expect(filters.q).toBeUndefined();
  });
  it('2020 年以后 → yearFrom', async () => {
    const { parseNl } = await import('../nl.ts');
    const { filters } = parseNl('2020 年以后的大陆悬疑剧');
    expect(filters.yearFrom).toBe(2020);
    expect(filters.region).toBe('大陆');
    expect(filters.genre).toBe('悬疑');
  });
});
