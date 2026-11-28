/**
 * A 阶段：统一写入口测试。
 * 每个用例一个临时 data 目录 + 临时库，验证「JSON 落盘」与「migrate 回库」两条路一致，
 * 以及防抖调度（500ms 后的单条迁移）确实只重算该 dav。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDirs: string[] = [];
let dbmod: any;
let store: any;
let wmod: any;
let dir = '';

const MOVIE = 'video/M 测试电影';
const SERIES = 'video/S 测试剧集';

const NET = [
  {
    id: MOVIE, dav: MOVIE, title: '测试电影', kind: '电影', year: 2020, region: '美国', score: 8.1,
    sizeGB: 1, files: [{ n: 'a.mkv', ep: 0, sea: 0, s: 1, path: `${MOVIE}/a.mkv` }],
    groups: [{ type: 'part', no: 1, sea: 50, count: 1, sizeGB: 1, files: ['a.mkv'] }],
    updatedAt: '2026-11-06 10:00:00',
  },
  {
    id: SERIES, dav: SERIES, title: '测试剧集', kind: '剧集', year: 2021, region: '韩国', score: 9,
    epTotal: 2, files: [
      { n: '01.mkv', ep: 1, sea: 1, s: 1, path: `${SERIES}/01.mkv` },
      { n: '02.mkv', ep: 2, sea: 1, s: 1, path: `${SERIES}/02.mkv` },
    ],
    groups: [{ type: 'season', no: 1, sea: 1, count: 2, sizeGB: 2, files: ['01.mkv', '02.mkv'] }],
    updatedAt: '2026-11-06 09:00:00',
  },
];

function readData(name: string): any {
  return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
}

function writeFixture() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-store-'));
  tmpDirs.push(dir);
  const files: Record<string, any> = {
    'net.json': NET,
    'all.json': [],
    'hist.json': [],
    'intro.json': {},
    'meta_status.json': { [SERIES]: { id: '', eps: 2, tseasons: 1, status: '完结', year: '2021' } },
    'overrides.json': { [MOVIE]: { title: '测试电影', cover: 'covers/x.jpg', kind: 'movies' } },
    'fixes.json': {},
    'probe.json': {},
  };
  for (const [n, v] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, n), JSON.stringify(v), 'utf8');
  }
}

beforeEach(async () => {
  writeFixture();
  process.env.DSH_DB = path.join(dir, 'test.db');
  process.env.DSH_DATA = dir;
  // 技能目录单独一个子目录：overrides 镜像写这里，别和 data 副本撞路径，也别碰真实技能目录
  process.env.SKILL_DIR = path.join(dir, 'skill');
  const { vi } = await import('vitest');
  vi.resetModules();
  dbmod = await import('../db/index.ts');
  store = await import('../db/store.ts');
  wmod = await import('../db/write-api.ts');
  dbmod.migrateFromJson(dir);
});

afterEach(async () => {
  try { await store?.flushAll?.(); } catch { /* ignore */ }
  try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 仍被占用 */ }
  }
});

describe('改名 renameTitle', () => {
  it('JSON 与库同时改，overrides.title 同步，旧名仍可搜', () => {
    const res = wmod.renameTitle(MOVIE, '改名后电影');
    expect(res.title).toBe('改名后电影');
    expect(res.old).toBe('测试电影');

    // JSON：net.json 的 title + overrides.title 都改了
    const net = readData('net.json');
    expect(net.find((x: any) => x.dav === MOVIE).title).toBe('改名后电影');
    const ovr = readData('overrides.json');
    expect(ovr[MOVIE].title).toBe('改名后电影');
    expect(ovr[MOVIE].aliases).toContain('测试电影');

    // 库：titles.title 与该 dav 一致
    const d = dbmod.queryDetail(MOVIE);
    expect(d.title).toBe('改名后电影');
    // 旧名进别名，搜索还能命中
    expect(dbmod.queryList({ tab: 'net', q: '测试电影', page: 1, size: 10 }).total).toBe(1);
  });

  it('空标题不落盘', () => {
    const before = fs.readFileSync(path.join(dir, 'net.json'), 'utf8');
    expect(() => wmod.renameTitle(MOVIE, '   ')).toThrow(/title required/);
    expect(fs.readFileSync(path.join(dir, 'net.json'), 'utf8')).toBe(before);
  });

  it('不存在的 dav 直接抛，不改任何文件', () => {
    const before = fs.readFileSync(path.join(dir, 'net.json'), 'utf8');
    expect(() => wmod.renameTitle('video/没有这条', '随便')).toThrow(/title not found/);
    expect(fs.readFileSync(path.join(dir, 'net.json'), 'utf8')).toBe(before);
  });
});

describe('片头 setIntro', () => {
  it('写 intro.json 并迁移 intro_start/intro_end', () => {
    wmod.setIntro(SERIES, 12, 96);
    const intro = readData('intro.json');
    expect(intro[SERIES].start).toBe(12);
    expect(intro[SERIES].intro).toBe(96);
    expect(intro[SERIES].src).toBe('db');

    const d = dbmod.queryDetail(SERIES);
    expect(d.introStart).toBe(12);
    expect(d.introEnd).toBe(96);
  });

  it('非法值不落盘', () => {
    const before = fs.readFileSync(path.join(dir, 'intro.json'), 'utf8');
    expect(() => wmod.setIntro(SERIES, Number.NaN, 10)).toThrow();
    expect(fs.readFileSync(path.join(dir, 'intro.json'), 'utf8')).toBe(before);
  });
});

describe('补帧 setGroupInterp', () => {
  it('写 overrides.parts 并迁移 groups.interp', () => {
    const out = wmod.setGroupInterp(SERIES, 'season', 1, 1);
    expect(out).toMatchObject({ ok: true, dav: SERIES, type: 'season', no: 1, sea: 1, interp: 1 });

    const ovr = readData('overrides.json');
    expect(ovr[SERIES].parts['season:1'].interp).toBe(1);

    const d = dbmod.queryDetail(SERIES);
    expect(d.groups[0].interp).toBe(1);
  });

  it('电影「部」的 sea 映射是 50+no', () => {
    const out = wmod.setGroupInterp(MOVIE, 'part', 2, 0);
    expect(out.sea).toBe(52);
    const ovr = readData('overrides.json');
    expect(ovr[MOVIE].parts['part:2'].interp).toBe(0);
  });
});

describe('A：overrides 单一来源 + 镜像一致', () => {
  const mirrorPath = () => path.join(dir, 'skill', 'overrides.json');

  it('setGroupInterp 后 data 与技能目录镜像内容一致（逐字节）', () => {
    wmod.setGroupInterp(SERIES, 'season', 1, 1);
    const dataText = fs.readFileSync(path.join(dir, 'overrides.json'), 'utf8');
    const mirrorText = fs.readFileSync(mirrorPath(), 'utf8');
    expect(mirrorText).toBe(dataText);
    expect(JSON.parse(mirrorText)[SERIES].parts['season:1'].interp).toBe(1);
  });

  it('renameTitle 同步 overrides.title 后两边仍一致', () => {
    wmod.renameTitle(MOVIE, '改名后电影');
    const dataText = fs.readFileSync(path.join(dir, 'overrides.json'), 'utf8');
    expect(fs.readFileSync(mirrorPath(), 'utf8')).toBe(dataText);
    const ovr = JSON.parse(dataText);
    expect(ovr[MOVIE].title).toBe('改名后电影');
    expect(ovr[MOVIE].aliases).toContain('测试电影');
  });

  it('镜像落后时，下一次写会整体覆盖回一致（data 是源）', () => {
    wmod.setGroupInterp(SERIES, 'season', 1, 1);
    fs.writeFileSync(mirrorPath(), '{"脏数据":true}', 'utf8');
    wmod.setGroupInterp(SERIES, 'season', 2, 0);
    const dataObj = JSON.parse(fs.readFileSync(path.join(dir, 'overrides.json'), 'utf8'));
    const mirrorObj = JSON.parse(fs.readFileSync(mirrorPath(), 'utf8'));
    expect(mirrorObj).toEqual(dataObj);
    expect(mirrorObj['脏数据']).toBeUndefined();
  });
});

describe('进度 writeProgress', () => {
  it('写 hist.json 并迁移 history，同一 dav 覆盖不重复', () => {
    wmod.writeProgress({ dav: SERIES, season: 1, ep: 2, pos: 42.5, dur: 2400, ts: '2026-11-07 01:00:00', file: '02.mkv' });
    const hist = readData('hist.json');
    expect(hist.filter((x: any) => x.dav === SERIES).length).toBe(1);
    expect(hist.find((x: any) => x.dav === SERIES).pos).toBe(42.5);

    let d = dbmod.queryDetail(SERIES);
    expect(d.history.pos).toBe(42.5);
    expect(d.history.ep).toBe(2);

    wmod.writeProgress({ dav: SERIES, season: 1, ep: 2, pos: 99, dur: 2400, ts: '2026-11-07 01:05:00', file: '02.mkv' });
    const hist2 = readData('hist.json');
    expect(hist2.filter((x: any) => x.dav === SERIES).length).toBe(1);
    expect(hist2.find((x: any) => x.dav === SERIES).pos).toBe(99);
    d = dbmod.queryDetail(SERIES);
    expect(d.history.pos).toBe(99);
    expect(dbmod.recentHistory(5)[0].dav).toBe(SERIES);
  });

  it('缺 dav 抛错', () => {
    expect(() => wmod.writeProgress({ dav: '  ', pos: 1 })).toThrow(/dav required/);
  });
});

describe('D 批：目录改名（索引 + key 迁移）', () => {
  const NEW = 'video/M 测试电影 4K';

  it('moveIndexEntry：改 DavPath、保留标题、写 Updated', async () => {
    // 隔离一份 index.json，别碰真实技能目录
    const idxFile = path.join(dir, 'index.json');
    fs.writeFileSync(idxFile, JSON.stringify([
      { DavPath: MOVIE, Title: '测试电影', NetdiskName: 'M 测试电影', SizeGB: 1 },
      { DavPath: SERIES, Title: '测试剧集', NetdiskName: 'S 测试剧集', SizeGB: 2 },
    ]), 'utf8');
    process.env.DSH_INDEX = idxFile;
    try {
      const r = store.moveIndexEntry(MOVIE, NEW, { sizeGB: 3.5 });
      expect(r.ok).toBe(true);
      const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
      const hit = idx.find((e: any) => e.DavPath === NEW);
      expect(hit.Title).toBe('测试电影');
      expect(hit.NetdiskName).toBe('M 测试电影 4K');
      expect(hit.SizeGB).toBe(3.5);
      expect(String(hit.Updated)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(idx.some((e: any) => e.DavPath === MOVIE)).toBe(false);
      // 不存在的 dav 直接抛，不写
      expect(() => store.moveIndexEntry('video/不存在', 'video/x')).toThrow();
    } finally {
      delete process.env.DSH_INDEX;
    }
  });

  it('remapDav：net/overrides/hist/intro 的 key 一起搬，库里旧 dav 消失', async () => {
    store.setIntro(MOVIE, 5, 30);
    store.writeProgress({ dav: MOVIE, season: 0, ep: 0, pos: 9, dur: 100, ts: '2026-11-07 02:00:00', file: `${MOVIE}/a.mkv` });
    await store.flushAll();

    const rm = store.remapDav(MOVIE, NEW);
    expect(rm.ok).toBe(true);
    expect(rm.files).toEqual(expect.arrayContaining(['net.json', 'overrides.json', 'hist.json', 'intro.json']));

    const net = readData('net.json');
    const it = net.find((x: any) => x.dav === NEW);
    expect(it).toBeTruthy();
    expect(it.files[0].path).toBe(`${NEW}/a.mkv`);
    expect(net.some((x: any) => x.dav === MOVIE)).toBe(false);

    const ovr = readData('overrides.json');
    expect(ovr[NEW]).toBeTruthy();
    expect(ovr[MOVIE]).toBeFalsy();

    const hist = readData('hist.json');
    expect(hist.some((h: any) => h.dav === NEW)).toBe(true);
    expect(hist.some((h: any) => h.dav === MOVIE)).toBe(false);

    const intro = readData('intro.json');
    expect(intro[NEW]).toBeTruthy();
    expect(intro[MOVIE]).toBeFalsy();

    // 库里：旧 dav 的行删掉，新 dav 的行在
    expect(dbmod.queryDetail(MOVIE)).toBeFalsy();
    expect(dbmod.queryDetail(NEW).title).toBe('测试电影');
  });
});

describe('B 批：库是唯一事实来源（写完立刻可查）', () => {
  it('store 写完直接落库，不依赖 rebuild', () => {
    store.writeProgress({ dav: MOVIE, season: 0, ep: 0, pos: 7, dur: 100, ts: '2026-11-07 02:00:00', file: 'a.mkv' });
    // 库立刻可查（不再等防抖）
    expect(dbmod.queryDetail(MOVIE).history.pos).toBe(7);
    expect(store.pending().length).toBe(0);
    // 快照也立刻同步
    expect(readData('hist.json').find((x: any) => x.dav === MOVIE).pos).toBe(7);
  });

  it('只动该 dav，别的条目不受影响', async () => {
    const before = dbmod.queryDetail(SERIES);
    store.setIntro(MOVIE, 5, 30);
    await store.flushAll();
    const after = dbmod.queryDetail(SERIES);
    expect(after.history).toEqual(before.history);
    expect(after.title).toBe(before.title);
    expect(dbmod.queryDetail(MOVIE).introStart).toBe(5);
  });
});
