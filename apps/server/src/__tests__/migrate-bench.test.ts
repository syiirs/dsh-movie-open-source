/**
 * migrate/export 的规模基准与不变量。
 *
 * 背景：docs/TASKS.md 记过「rebuild 22 分钟，migrateFromJson 疑似无事务、逐条 fsync」。
 * 实测这条不成立——import 本来就是一个 BEGIN/COMMIT，且 5 条 insert 语句在循环外 prepare 一次
 * （见下方「prepared 语句数与数据量无关」）。所以这里不为耗时设阈值（CI 机器噪声大、断言会飘），
 * 只断言两件事：
 *   1) 正确性：同样的输入产出同样的行数与字段，重复跑幂等（先清空再插）；
 *   2) 结构不变量：migrate/export 的 prepare 次数是 O(1)，不随条目/文件数增长
 *      ——这是「逐条 prepare」回归会立刻打红的那条线。
 * 耗时只打印不判定，人工对比用。
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDirs: string[] = [];
let dbmod: any = null;

afterEach(() => {
  try {
    dbmod?.getDb?.().close?.();
  } catch {
    /* 已关闭 */
  }
  dbmod = null;
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* 占用时忽略 */
    }
  }
});

interface FixtureStats {
  dir: string;
  titles: number;
  groups: number;
  files: number;
  allItems: number;
  history: number;
  overrides: number;
}

/**
 * 造 n 条网盘条目（2/3 是剧集：3 季 × 每季若干集；1/3 是电影：1 个文件）。
 * groups 里的文件与 files 一一对应，保证 insertNetItem 走「按 groups 拆文件」这条主路径。
 */
function mkFixture(n: number, filesPerSeries: number): FixtureStats {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmig-'));
  tmpDirs.push(dir);
  const net: any[] = [];
  const all: any[] = [];
  const ovr: Record<string, any> = {};
  const probes: Record<string, any> = {};
  let groups = 0;
  let files = 0;
  for (let i = 0; i < n; i++) {
    const isSeries = i % 3 !== 0;
    const dav = `video/${isSeries ? 'S' : 'M'} 测试片${i} (2020)`;
    const nFiles = isSeries ? filesPerSeries : 1;
    const seasons = isSeries ? 3 : 1;
    const perSeason = Math.max(1, Math.ceil(nFiles / seasons));
    const fileRows: any[] = [];
    const groupRows: any[] = [];
    for (let s = 0; s < seasons; s++) {
      const gfiles: any[] = [];
      for (let e = 0; e < perSeason; e++) {
        if (s * perSeason + e >= nFiles) break;
        // 每季文件名唯一：导入器按 basename 建索引，重名会串季（既有行为，夹具避开）
        const name = isSeries ? `S${String(s + 1).padStart(2, '0')}E${String(e + 1).padStart(2, '0')}.mkv` : 'movie.mkv';
        // 电影不能落在「第N季」目录里：导入器有「电影但含季目录 → 判成剧集」的兜底
        const p = isSeries ? `${dav}/第${s + 1}季/${name}` : `${dav}/${name}`;
        const row = { n: name, path: p, ep: e + 1, sea: isSeries ? s + 1 : 50, s: 1.25 };
        fileRows.push(row);
        gfiles.push({ n: name, path: p, ep: e + 1 });
      }
      if (!gfiles.length) continue;
      groupRows.push({
        type: isSeries ? 'season' : 'part',
        no: s + 1,
        sea: isSeries ? s + 1 : 51,
        count: gfiles.length,
        sizeGB: gfiles.length * 1.25,
        guess: false,
        files: gfiles,
      });
      groups += 1;
      // 给每季第一个文件一条 probe，覆盖 files.probe 分支（只影响库内字段，不进 net.json）
      probes[gfiles[0].path] = { width: 1920, height: 1080, fps: 23.976 };
    }
    files += fileRows.length;
    net.push({
      id: dav,
      dav,
      title: `测试片${i}`,
      titleOrig: `Test Movie ${i}`,
      kind: isSeries ? '剧集' : '电影',
      year: 2020,
      region: '美国',
      score: 8.1,
      cover: `covers/${i}.jpg`,
      overview: '简介',
      director: ['导演甲', '导演乙'],
      cast: ['演员1', '演员2'],
      tags: ['4K'],
      genres: ['剧情'],
      seasons: isSeries ? [1, 2, 3] : [],
      sizeGB: fileRows.length * 1.25,
      updatedAt: '2026-01-01 00:00:00',
      groups: groupRows,
      files: fileRows,
    });
    all.push({ id: `all${i}`, title: `全网片${i}`, kind: '电影', year: 2019, genres: ['剧情'] });
    ovr[dav] = { title: `测试片${i}` };
  }
  const hist = net.slice(0, Math.min(200, n)).map((it) => ({
    dav: it.dav, season: 1, ep: 1, pos: 100, dur: 2400, ts: '2026-02-02 00:00:00', file: `${it.dav}/第1季/S01E01.mkv`,
  }));
  const payload: Record<string, any> = {
    'net.json': net,
    'all.json': all,
    'hist.json': hist,
    'overrides.json': ovr,
    'probe.json': probes,
    'intro.json': {},
  };
  for (const [name, value] of Object.entries(payload)) {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(value), 'utf8');
  }
  return { dir, titles: n, groups, files, allItems: all.length, history: hist.length, overrides: Object.keys(ovr).length };
}

/** 每个用例独立模块实例 + 独立库（DSH_DB/DSH_DATA_DIR 必须在 import 前设好）。 */
async function loadDb(dir: string) {
  process.env.DSH_DB = path.join(dir, 'bench.db');
  process.env.DSH_DATA_DIR = dir;
  process.env.DSH_DATA = dir;
  const { vi } = await import('vitest');
  vi.resetModules();
  dbmod = await import('../db/index.ts');
  return dbmod;
}

function closeDb() {
  try {
    dbmod?.getDb?.().close?.();
  } catch {
    /* 已关闭 */
  }
}

/** 统计 fn 期间调用的 db.prepare 次数（import 阶段已 prepare 的不计）。 */
function countPrepares(mod: any, fn: () => void): number {
  const db = mod.getDb();
  const orig = db.prepare.bind(db);
  let n = 0;
  db.prepare = (sql: any) => {
    n += 1;
    return orig(sql);
  };
  try {
    fn();
  } finally {
    db.prepare = orig;
  }
  return n;
}

const ms = (t: number) => Number(t.toFixed(1));

describe('migrateFromJson：规模基准与结构不变量', () => {
  it('2000 条 / 1.6 万文件：行数与字段正确，重复迁移幂等', async () => {
    const fx = mkFixture(2000, 12);
    const m = await loadDb(fx.dir);

    const t0 = performance.now();
    const st = m.migrateFromJson(fx.dir);
    const migrateMs = performance.now() - t0;
    expect(st).toEqual({
      titles: fx.titles,
      groups: fx.groups,
      files: fx.files,
      allItems: fx.allItems,
      history: fx.history,
      overrides: fx.overrides,
    });

    const t1 = performance.now();
    const out = m.exportSnapshots(fx.dir);
    const exportMs = performance.now() - t1;
    expect(out).toMatchObject({ net: fx.titles, all: fx.allItems, hist: fx.history, overrides: fx.overrides });

    // 字段级：导出的 net.json 应与夹具逐条对应（文件路径/集号/分组海数都保真）
    const net = JSON.parse(fs.readFileSync(path.join(fx.dir, 'net.json'), 'utf8'));
    expect(net).toHaveLength(fx.titles);
    const series = net.find((x: any) => x.dav === 'video/S 测试片1 (2020)');
    expect(series.kind).toBe('剧集');
    expect(series.files).toHaveLength(12);
    expect(series.groups).toHaveLength(3);
    expect(series.groups[0].files).toHaveLength(4);
    expect(series.groups.map((g: any) => g.sea)).toEqual([1, 2, 3]);
    const s1e1 = series.files.find((f: any) => f.path === 'video/S 测试片1 (2020)/第1季/S01E01.mkv');
    expect(s1e1).toMatchObject({ n: 'S01E01.mkv', ep: 1, sea: 1, s: 1.25 });
    expect(series.files.map((f: any) => f.path).sort()).toEqual(
      Array.from({ length: 3 }, (_, s) =>
        Array.from({ length: 4 }, (_, e) =>
          `video/S 测试片1 (2020)/第${s + 1}季/S0${s + 1}E0${e + 1}.mkv`),
      ).flat().sort(),
    );
    const movie = net.find((x: any) => x.dav === 'video/M 测试片0 (2020)');
    expect(movie.kind).toBe('电影');
    expect(movie.files).toHaveLength(1);
    expect(movie.groups[0].sea).toBe(51);

    // probe 落库（不进 net.json，但 files.probe 要写）
    const probed = m.getDb().prepare('SELECT COUNT(*) c FROM files WHERE probe IS NOT NULL').get().c;
    expect(Number(probed)).toBe(fx.groups); // 每个分组只给首文件写 probe

    // 幂等：再迁一次（这次读的是刚导出的 net.json），行数与导出内容都不变
    const before = fs.readFileSync(path.join(fx.dir, 'net.json'), 'utf8');
    const st2 = m.migrateFromJson(fx.dir);
    expect(st2).toEqual(st);
    const t2 = performance.now();
    m.exportSnapshots(fx.dir);
    const export2Ms = performance.now() - t2;
    expect(fs.readFileSync(path.join(fx.dir, 'net.json'), 'utf8')).toBe(before);

    // 不设阈值的记录（人工对比用；CI 噪声大，断言耗时会飘）
    console.log(
      `[bench] ${fx.titles} 条 / ${fx.files} 文件：migrate=${ms(migrateMs)}ms export=${ms(exportMs)}ms 再迁=${ms(export2Ms)}ms`,
    );
  }, 120_000);

  it('migrate 的 prepare 次数与数据量无关（200 条 == 2000 条）', async () => {
    const small = mkFixture(200, 12);
    const m1 = await loadDb(small.dir);
    const smallPrepares = countPrepares(m1, () => m1.migrateFromJson(small.dir));
    closeDb();

    const big = mkFixture(2000, 12);
    const m2 = await loadDb(big.dir);
    const bigPrepares = countPrepares(m2, () => m2.migrateFromJson(big.dir));

    expect(bigPrepares).toBe(smallPrepares);
    // 会话内固定开销：5 条 insert + 5 条附带插入 + meta + 6 条 stats COUNT，远低于「每条一次 prepare」
    expect(bigPrepares).toBeLessThanOrEqual(32);
  }, 120_000);

  it('exportSnapshots 的 prepare 次数与条目数无关（200 条 == 2000 条）', async () => {
    const small = mkFixture(200, 12);
    const m1 = await loadDb(small.dir);
    m1.migrateFromJson(small.dir);
    const smallPrepares = countPrepares(m1, () => m1.exportSnapshots(small.dir));
    closeDb();

    const big = mkFixture(2000, 12);
    const m2 = await loadDb(big.dir);
    m2.migrateFromJson(big.dir);
    const bigPrepares = countPrepares(m2, () => m2.exportSnapshots(big.dir));

    // 旧实现是「每条 dav 3 次 prepare」（2000 条 → 6000+），这里是常数条整表查询
    expect(bigPrepares).toBe(smallPrepares);
    expect(bigPrepares).toBeLessThanOrEqual(16);
  }, 120_000);

  it('netItemOf（单条）与 netItemsFromDb（全量）输出一致', async () => {
    const fx = mkFixture(30, 6);
    const m = await loadDb(fx.dir);
    m.migrateFromJson(fx.dir);
    const one = m.netItemOf('video/S 测试片1 (2020)');
    const all = m.netItemsFromDb();
    expect(all).toHaveLength(30);
    expect(all.find((x: any) => x.dav === 'video/S 测试片1 (2020)')).toEqual(one);
    expect(m.netItemOf('video/不存在')).toBeNull();
  }, 60_000);
});
