import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initEvents, event } from '../events.ts';

function readLines(dir: string): any[] {
  const f = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l));
}

describe('events', () => {
  it('事件名不会被 payload 里的 kind 覆盖（jobs 传过作业类型叫 kind）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
    initEvents(dir);
    event('job.start', { id: 'abc', kind: 'refresh', jobKind: 'refresh', label: 'x' });
    const rows = readLines(dir);
    expect(rows.length).toBe(1);
    expect(rows[0].kind).toBe('job.start');
    expect(rows[0].id).toBe('abc');
    expect(rows[0].jobKind).toBe('refresh');
    expect(rows[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('多行追加、payload 字段原样保留', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
    initEvents(dir);
    event('refresh.done', { dav: 'video/a', ms: 12 });
    event('refresh.gate', { block: true, reason: '分辨率下降 2160p → 1080p' });
    const rows = readLines(dir);
    expect(rows.map(r => r.kind)).toEqual(['refresh.done', 'refresh.gate']);
    expect(rows[0].dav).toBe('video/a');
    expect(rows[1].reason).toContain('2160p → 1080p');
  });

  it('未初始化时静默丢弃（日志不能影响主流程）', async () => {
    vi.resetModules();
    const mod = await import('../events.ts');
    expect(() => mod.event('x', { a: 1 })).not.toThrow();
  });
});
