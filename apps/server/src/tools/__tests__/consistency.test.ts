/**
 * 一致性护栏回归：库是派生层，启动时若发现「写了一半」或「库与 JSON 计数不符」，
 * 必须能从 JSON 自动重建。这里只测判定与标记，重建本身交给 rebuild.ts（五道闸门已覆盖）。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MARK_NAME, clearMark, detectDrift, markPath, markWrite,
} from '../../db/consistency.ts';

let dir = '';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-consist-'));
});

afterAll(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

beforeEach(() => {
  for (const f of [MARK_NAME, 'net.json', 'all.json']) {
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {}
  }
});

const writeNet = (n: number) => fs.writeFileSync(path.join(dir, 'net.json'), JSON.stringify(Array.from({ length: n }, (_, i) => ({ dav: `d${i}` }))), 'utf8');
const writeAll = (n: number) => fs.writeFileSync(path.join(dir, 'all.json'), JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i }))), 'utf8');

describe('detectDrift：库与 JSON 是否分叉', () => {
  it('计数一致 → 不分叉', () => {
    writeNet(70);
    writeAll(14983);
    const r = detectDrift(dir, { titles: 70, allItems: 14983 });
    expect(r.drift).toBe(false);
    expect(r.files).toEqual({ net: 70, all: 14983 });
  });

  it('titles 少一条 → 分叉，原因里带两个数', () => {
    writeNet(70);
    writeAll(14983);
    const r = detectDrift(dir, { titles: 69, allItems: 14983 });
    expect(r.drift).toBe(true);
    expect(r.why).toContain('70');
    expect(r.why).toContain('69');
  });

  it('all_items 对不上也要发现', () => {
    writeNet(70);
    writeAll(14983);
    const r = detectDrift(dir, { titles: 70, allItems: 14980 });
    expect(r.drift).toBe(true);
    expect(r.why).toContain('all.json');
  });

  it('残留写标记 → 分叉（上次写到一半）', () => {
    writeNet(70);
    writeAll(14983);
    markWrite(dir, 'store', 'video/某片');
    expect(fs.existsSync(markPath(dir))).toBe(true);
    const r = detectDrift(dir, { titles: 70, allItems: 14983 });
    expect(r.drift).toBe(true);
    expect(r.why).toContain('store');
  });

  it('clearMark 之后恢复一致', () => {
    writeNet(70);
    writeAll(14983);
    markWrite(dir, 'store');
    clearMark(dir);
    expect(detectDrift(dir, { titles: 70, allItems: 14983 }).drift).toBe(false);
  });

  it('JSON 缺失时按「不分叉」处理，避免空库触发误重建', () => {
    const r = detectDrift(dir, { titles: 70, allItems: 14983 });
    expect(r.drift).toBe(false);
    expect(r.files).toEqual({ net: null, all: null });
  });
});
