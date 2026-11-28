/**
 * mapLimit 回归：换片画质闸门靠它把「串行探 10 集 32s」压到「并发 6 路 4s」，
 * 但并发上限必须真的生效——探太多会把 OpenList/WebDAV 打满，探失效反而更慢。
 */
import { describe, expect, it } from 'vitest';
import { mapLimit } from '../probe-one.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mapLimit：有上限的并发', () => {
  it('并发不超过 limit，且能跑满', async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);
    const out = await mapLimit(items, 3, async (i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await sleep(5);
      inFlight--;
      return i * 2;
    });
    expect(peak).toBe(3);
    expect(out).toEqual(items.map((i) => i * 2));
  });

  it('结果顺序与输入一致（不是完成顺序）', async () => {
    const items = [30, 5, 20, 1];
    const out = await mapLimit(items, 4, async (ms) => {
      await sleep(ms);
      return ms;
    });
    expect(out).toEqual([30, 5, 20, 1]);
  });

  it('limit 大于条目数时全部并发', async () => {
    let inFlight = 0;
    let peak = 0;
    await mapLimit([1, 2, 3], 10, async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await sleep(5);
      inFlight--;
    });
    expect(peak).toBe(3);
  });

  it('limit=1 等同串行', async () => {
    const order: number[] = [];
    await mapLimit([1, 2, 3], 1, async (i) => {
      order.push(i);
      await sleep(2);
    });
    expect(order).toEqual([1, 2, 3]);
  });

  it('空数组返回空，函数抛错时整体 reject', async () => {
    expect(await mapLimit([], 3, async () => 1)).toEqual([]);
    await expect(
      mapLimit([1, 2, 3], 2, async (i) => {
        if (i === 2) throw new Error('boom');
        return i;
      }),
    ).rejects.toThrow('boom');
  });
});
