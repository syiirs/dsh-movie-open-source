/**
 * B 阶段：对账一致性测试（可选运行）
 * 依赖 data/_reconcile.json（由 scripts/reconcile.ps1 生成）；文件不存在时自动跳过。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../..');
const DATA = path.join(ROOT, 'data');
const rep = path.join(DATA, '_reconcile.json');
const has = fs.existsSync(rep);

describe.skipIf(!has)('对账一致性', () => {
  const j = has ? JSON.parse(fs.readFileSync(rep, 'utf8')) : {};

  it('对账报告 ok 且计数 > 0', () => {
    expect(j.ok).toBe(true);
    expect(j.outputs.net).toBeGreaterThan(0);
    expect(j.outputs.all).toBeGreaterThan(0);
  });

  it('每个网盘条目都有 dav 且唯一', () => {
    const net = JSON.parse(fs.readFileSync(path.join(DATA, 'net.json'), 'utf8'));
    const ids = net.map((x: any) => String(x.dav || x.id || ''));
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(j.outputs.net);
  });

  it('all.json 条数与报告一致', () => {
    const all = JSON.parse(fs.readFileSync(path.join(DATA, 'all.json'), 'utf8'));
    expect(all.length).toBe(j.outputs.all);
  });

  it('兜底源存在（meta_status / overrides / fixes）', () => {
    for (const f of ['meta_status.json', 'overrides.json', 'fixes.json']) {
      expect(fs.existsSync(path.join(DATA, f)), f).toBe(true);
    }
  });
});
