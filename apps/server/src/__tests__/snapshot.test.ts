/**
 * B 批：库是唯一事实来源，data/*.json 是导出快照。
 * 这里验证 bootstrap 之后能把库原样导出成 net/hist/overrides/intro 快照。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dbmod: any;
let dir = '';
const tmpDirs: string[] = [];

afterEach(() => {
  try { dbmod?.getDb?.().close?.(); } catch { /* 已关闭 */ }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 占用时忽略 */ }
  }
});

function mkfix() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshsnap-'));
  tmpDirs.push(dir);
  const net = [
    {
      id: 'video/M 测试电影', dav: 'video/M 测试电影', title: '测试电影', year: 2020, kind: '电影',
      score: 8.1, cast: ['甲', '乙'], tags: ['4K'], genres: ['剧情'], sizeGB: 12.5, updatedAt: '2026-01-01 00:00:00',
      groups: [{ type: 'part', no: 1, sea: 51, count: 1, sizeGB: 12.5, files: [{ n: 'a.mkv', path: 'video/M 测试电影/a.mkv', s: 12.5 }] }],
      files: [{ n: 'a.mkv', path: 'video/M 测试电影/a.mkv', s: 12.5 }],
    },
    {
      id: 'video/S 测试剧集', dav: 'video/S 测试剧集', title: '测试剧集', year: 2021, kind: '剧集', status: '完结',
      groups: [{
        type: 'season', no: 1, sea: 1, count: 2, guess: false,
        files: [{ n: '01.mkv', path: 'video/S 测试剧集/01.mkv', ep: 1 }, { n: '02.mkv', path: 'video/S 测试剧集/02.mkv', ep: 2 }],
      }],
      files: [{ n: '01.mkv', path: 'video/S 测试剧集/01.mkv', ep: 1, sea: 1 }, { n: '02.mkv', path: 'video/S 测试剧集/02.mkv', ep: 2, sea: 1 }],
    },
  ];
  const all = [{ id: 'a1', title: '测试电影', kind: '电影', year: 2020, score: 8.1, genres: ['剧情'] }];
  const hist = [{ dav: 'video/S 测试剧集', season: 1, ep: 2, pos: 120, dur: 2400, ts: '2026-02-02 00:00:00', file: 'video/S 测试剧集/02.mkv' }];
  const ovr = { 'video/M 测试电影': { title: '测试电影', parts: { 'part:1': { interp: 1 } } } };
  const intro = { 'video/S 测试剧集': { start: 10, intro: 80 } };
  for (const [n, v] of Object.entries({ 'net.json': net, 'all.json': all, 'hist.json': hist, 'overrides.json': ovr, 'intro.json': intro })) {
    fs.writeFileSync(path.join(dir, n), JSON.stringify(v), 'utf8');
  }
}

const rd = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

describe('B：导出快照', () => {
  beforeEach(async () => {
    mkfix();
    process.env.DSH_DB = path.join(dir, 'test.db');
    process.env.DSH_DATA = dir;
    process.env.SKILL_DIR = path.join(dir, 'skill');
    const { vi } = await import('vitest');
    vi.resetModules();
    dbmod = await import('../db/index.ts');
  });

  it('bootstrap 后 meta 标记库为准', () => {
    dbmod.migrateFromJson(dir);
    const meta = dbmod.metaAll();
    expect(meta.authoritative).toBe('db');
    expect(meta.schema_version).toBe('2');
    expect(Number(meta.snapshot_version || 0)).toBe(0);
  });

  it('导出的 net.json 与库里一致（含 groups/files/ep）', () => {
    dbmod.migrateFromJson(dir);
    const out = dbmod.exportSnapshots(dir);
    expect(out).toMatchObject({ net: 2, hist: 1, overrides: 1, intro: 1 });

    const net = rd('net.json');
    expect(net.map((x: any) => x.dav).sort()).toEqual(['video/M 测试电影', 'video/S 测试剧集']);

    const series = net.find((x: any) => x.dav === 'video/S 测试剧集');
    expect(series.kind).toBe('剧集');
    expect(series.status).toBe('完结');
    expect(series.groups.length).toBe(1);
    expect(series.groups[0].files.map((f: any) => f.ep)).toEqual([1, 2]);
    expect(series.files.length).toBe(2);

    const movie = net.find((x: any) => x.dav === 'video/M 测试电影');
    expect(movie.cast).toEqual(['甲', '乙']);
    expect(movie.tags).toEqual(['4K']);
    expect(movie.sizeGB).toBe(12.5);

    expect(rd('hist.json')[0].ep).toBe(2);
    expect(rd('overrides.json')['video/M 测试电影'].parts['part:1'].interp).toBe(1);
    expect(rd('intro.json')['video/S 测试剧集'].start).toBe(10);
  });

  it('导出两次内容稳定（幂等）', () => {
    dbmod.migrateFromJson(dir);
    dbmod.exportSnapshots(dir);
    const a = fs.readFileSync(path.join(dir, 'net.json'), 'utf8');
    dbmod.exportSnapshots(dir);
    const b = fs.readFileSync(path.join(dir, 'net.json'), 'utf8');
    expect(b).toBe(a);
  });
});
