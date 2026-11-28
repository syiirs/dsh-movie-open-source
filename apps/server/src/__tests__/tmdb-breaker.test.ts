/**
 * TMDB 熔断回归：TMDB 被墙时，首屏不该为每张卡片等满超时。
 * 失败过的 URL 直接秒回 null；连续 3 次网络失败后整体熔断，期间所有查询 0 请求。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../tmdb-transport.ts', () => ({
  requestTmdb: (url: string, signal: AbortSignal) => fetch(url, { signal }),
}));

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return { default: { ...real, readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
    if (String(args[0]).endsWith('tvstatus.json')) {
      return JSON.stringify({ 't:缓存过的剧:2023': { seasons: 2, episodes: 16, status: 'Returning Series', at: 1 } });
    }
    return real.readFileSync(...args);
  } } };
});

process.env.TMDB_KEY = 'test-key';
process.env.TMDB_TIMEOUT_MS = '50';
process.env.TMDB_FAIL_TTL_MS = '60000';
process.env.TMDB_BREAKER_MS = '60000';

const { tvInfo, tmdbHealth, resetTmdbBreaker } = await import('../tmdb.ts');

const ctx = vi.hoisted(() => ({ calls: 0 }));

beforeEach(() => {
  resetTmdbBreaker();
  ctx.calls = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFail() {
  vi.stubGlobal('fetch', async () => {
    ctx.calls += 1;
    throw new Error('blocked');
  });
}

describe('TMDB 熔断', () => {
  it('接口无法更新时返回上一次成功取得的集数与状态', async () => {
    stubFail();
    expect(await tvInfo('缓存过的剧', 2023)).toMatchObject({ episodes: 16, status: 'Returning Series' });
  });
  it('同一个失败的片名第二次不再发请求', async () => {
    stubFail();
    expect(await tvInfo('某部被墙的剧', 2020)).toBeNull();
    const first = ctx.calls;
    expect(first).toBe(1);
    expect(await tvInfo('某部被墙的剧', 2020)).toBeNull();
    expect(ctx.calls).toBe(first);
  });

  it('连续 3 个不同片名失败后熔断，之后 0 请求', async () => {
    stubFail();
    await tvInfo('甲剧', 2021);
    await tvInfo('乙剧', 2021);
    await tvInfo('丙剧', 2021);
    expect(tmdbHealth().breaker).toBe(true);
    const before = ctx.calls;
    expect(await tvInfo('丁剧', 2021)).toBeNull();
    expect(ctx.calls).toBe(before);
  });

  it('reset 之后恢复请求', async () => {
    stubFail();
    await tvInfo('甲剧', 2021);
    await tvInfo('乙剧', 2021);
    await tvInfo('丙剧', 2021);
    resetTmdbBreaker();
    expect(tmdbHealth().breaker).toBe(false);
    const before = ctx.calls;
    await tvInfo('戊剧', 2021);
    expect(ctx.calls).toBe(before + 1);
  });

  it('成功响应会清空连续失败计数', async () => {
    stubFail();
    await tvInfo('己剧', 2021);
    await tvInfo('庚剧', 2021);
    vi.stubGlobal('fetch', async () => {
      ctx.calls += 1;
      return { ok: true, json: async () => ({ results: [] }) } as any;
    });
    await tvInfo('辛剧', 2021);
    stubFail();
    await tvInfo('壬剧', 2021);
    await tvInfo('癸剧', 2021);
    expect(tmdbHealth().breaker).toBe(false);
  });
});
