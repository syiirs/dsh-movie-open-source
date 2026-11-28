import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 人员表缓存的三种结果必须分清楚，详情页的「取不到就不显示」全靠它：
 *   有数据 → items 非空
 *   确实没有 → items=[] 且落负缓存（TTL 内不再打 TMDB）
 *   取数失败 → failed=true 且不落盘（网络恢复后还能再试）
 */

let dir = '';
let castFor: typeof import('../cast.ts').castFor;
let readCastCache: typeof import('../cast.ts').readCastCache;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-'));
  process.env.DSH_DATA = dir;
  vi.resetModules();
  const mod = await import('../cast.ts');
  castFor = mod.castFor;
  readCastCache = mod.readCastCache;
});

afterEach(() => {
  delete process.env.DSH_DATA;
  fs.rmSync(dir, { recursive: true, force: true });
});

const person = (name: string) => ({ name, role: '主演', profile: `https://image.tmdb.org/t/p/w185/${name}.jpg` });

describe('castFor', () => {
  it('取到人就返回并落盘', async () => {
    const out = await castFor('video/A', '某片', 2020, '电影', async () => [person('张三'), person('李四')]);
    expect(out.failed).toBe(false);
    expect(out.cached).toBe(false);
    expect(out.items.map((x) => x.name)).toEqual(['张三', '李四']);
    expect(Object.keys(readCastCache())).toHaveLength(1);
  });

  it('第二次走缓存，不再调用取数', async () => {
    const fetchCast = vi.fn(async () => [person('张三')]);
    await castFor('video/A', '某片', 2020, '电影', fetchCast);
    const out = await castFor('video/A', '某片', 2020, '电影', fetchCast);
    expect(fetchCast).toHaveBeenCalledTimes(1);
    expect(out.cached).toBe(true);
    expect(out.items).toHaveLength(1);
  });

  it('网盘条目改成电影后不沿用同目录的剧集演员', async () => {
    await castFor('video/A', '某片', 2022, '剧集', async () => [person('剧集演员')]);
    const result = await castFor('video/A', '某片', 2016, '电影', async () => [person('电影演员')]);
    expect(result.items.map(item => item.name)).toEqual(['电影演员']);
    expect(result.cached).toBe(false);
  });

  it('查不到人时落负缓存（空数组也算结果）', async () => {
    const fetchCast = vi.fn(async () => []);
    const first = await castFor('video/B', '查无此片', undefined, '剧集', fetchCast);
    expect(first.items).toEqual([]);
    expect(first.failed).toBe(false);
    const second = await castFor('video/B', '查无此片', undefined, '剧集', fetchCast);
    expect(fetchCast).toHaveBeenCalledTimes(1);
    expect(second.cached).toBe(true);
  });

  it('取数失败不落盘，下次还能再试', async () => {
    const bad = vi.fn(async () => null);
    const first = await castFor('video/C', '网络挂了', undefined, '剧集', bad);
    expect(first.failed).toBe(true);
    expect(readCastCache()).toEqual({});
    const good = vi.fn(async () => [person('王五')]);
    const second = await castFor('video/C', '网络挂了', undefined, '剧集', good);
    expect(second.items.map((x) => x.name)).toEqual(['王五']);
  });

  it('没有片名直接返回空，不打网络', async () => {
    const fetchCast = vi.fn(async () => [person('x')]);
    const out = await castFor('video/D', '   ', undefined, '剧集', fetchCast);
    expect(out.items).toEqual([]);
    expect(fetchCast).not.toHaveBeenCalled();
  });

  it('过滤没有名字的条目并截到 12 个', async () => {
    const many = Array.from({ length: 20 }, (_, i) => person(`演员${i}`));
    const out = await castFor('video/E', '很多人', undefined, '剧集', async () => [
      { name: '', role: 'x', profile: 'y' },
      ...many,
    ]);
    expect(out.items).toHaveLength(12);
    expect(out.items[0].name).toBe('演员0');
  });

  it('头像地址原样保留（前端再走 /img 代理）', async () => {
    const out = await castFor('video/F', '头像', undefined, '电影', async () => [
      { name: '甲', role: '导演', profile: 'https://image.tmdb.org/t/p/w185/a.jpg' },
      { name: '乙', role: '主演', profile: '' },
    ]);
    expect(out.items[0].profile).toContain('image.tmdb.org');
    expect(out.items[1].profile).toBe('');
  });
});
