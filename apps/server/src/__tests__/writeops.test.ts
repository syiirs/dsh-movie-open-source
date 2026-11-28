import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyOps, dropNetEntries, replaceNetEntries, upsertNetEntry, type NetEntry } from '../db/writeops.ts';

let dir = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writeops-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function seed(list: NetEntry[]): void {
  fs.writeFileSync(path.join(dir, 'net.json'), JSON.stringify(list), 'utf8');
}
function read(): NetEntry[] {
  return JSON.parse(fs.readFileSync(path.join(dir, 'net.json'), 'utf8'));
}

describe('db/writeops · net.json', () => {
  it('dropNetEntries 按 dav 删除（忽略尾斜杠），返回条数，其他条目原样保留', () => {
    seed([
      { dav: 'video/A', files: [1] },
      { dav: 'video/B/', files: [2] },
      { dav: 'video/C', files: [3] },
    ]);
    const n = dropNetEntries(['video/A', 'video/B', 'video/ZZZ'], dir);
    expect(n).toBe(2);
    expect(read().map((e) => e.dav)).toEqual(['video/C']);
  });

  it('dropNetEntries 对没有命中的 dav 不写文件（返回 0）', () => {
    seed([{ dav: 'video/A' }]);
    const before = fs.statSync(path.join(dir, 'net.json')).mtimeMs;
    expect(dropNetEntries(['video/NOPE'], dir)).toBe(0);
    expect(fs.statSync(path.join(dir, 'net.json')).mtimeMs).toBe(before);
  });

  it('net.json 不存在 / 坏 JSON 时返回 0 且不抛', () => {
    expect(dropNetEntries(['video/A'], dir)).toBe(0);
    fs.writeFileSync(path.join(dir, 'net.json'), '{broken', 'utf8');
    expect(dropNetEntries(['video/A'], dir)).toBe(0);
  });

  it('upsertNetEntry 按 dav 覆盖 else 追加，并把 dav 归一化', () => {
    seed([{ dav: 'video/A', sizeGB: 1 }]);
    expect(upsertNetEntry({ dav: 'video/A/', sizeGB: 9 }, dir)).toBe(true);
    expect(read()).toEqual([{ dav: 'video/A', sizeGB: 9 }]);
    upsertNetEntry({ dav: 'video/D', sizeGB: 2 }, dir);
    expect(read().map((e) => e.dav)).toEqual(['video/A', 'video/D']);
    expect(upsertNetEntry({ dav: '  ' } as NetEntry, dir)).toBe(false);
  });

  it('applyOps 一次读、内存里按顺序应用、一次落盘（drop 后再 upsert 生效）', () => {
    seed([{ dav: 'video/A' }, { dav: 'video/B' }]);
    const r = applyOps(
      [
        { kind: 'net-drop', davs: ['video/A'] },
        { kind: 'net-upsert', entry: { dav: 'video/C', sizeGB: 3 } },
      ],
      dir,
    );
    expect(r.wrote).toBe(true);
    expect(r.dropped).toBe(1);
    expect(r.total).toBe(2);
    expect(read().map((e) => e.dav)).toEqual(['video/B', 'video/C']);
  });

  it('applyOps 内容没变时不写文件，但照样记账', () => {
    seed([{ dav: 'video/A' }]);
    const before = fs.statSync(path.join(dir, 'net.json')).mtimeMs;
    const r = applyOps([{ kind: 'net-replace', list: [{ dav: 'video/A' }] }], dir);
    expect(r.wrote).toBe(false);
    expect(fs.statSync(path.join(dir, 'net.json')).mtimeMs).toBe(before);
    const log = path.join(path.dirname(dir), 'logs', 'writeops.jsonl');
    expect(fs.existsSync(log)).toBe(true);
  });

  it('replaceNetEntries 整份替换并归一条目 dav，日志记录前后条数', () => {
    seed([{ dav: 'video/A' }, { dav: 'video/B' }, { dav: 'video/C' }]);
    const r = replaceNetEntries([{ dav: 'video/X/' }, { dav: 'video/Y' }], dir);
    expect(r.wrote).toBe(true);
    expect(read().map((e) => e.dav)).toEqual(['video/X', 'video/Y']);
    const line = fs
      .readFileSync(path.join(path.dirname(dir), 'logs', 'writeops.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .pop() as string;
    const rec = JSON.parse(line);
    expect(rec.before).toBe(3);
    expect(rec.after).toBe(2);
    expect(rec.wrote).toBe(true);
  });
});

/**
 * 源码守卫：`moveIndexEntry` / `remapDav` 只能由 db/writeops.ts 调用。 * 换片要改索引和库 key，散着调就会漏掉 net 条目的处理（2026-11-07 那次事故）。
 */
describe('源码守卫 · 写入口', () => {
  it('moveIndexEntry / remapDav 只有 writeops 用', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const allowed = new Set(['db/store.ts', 'db/writeops.ts']);
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === '__tests__' || ent.name === 'node_modules') continue;
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) { walk(p); continue; }
        if (!ent.name.endsWith('.ts')) continue;
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (allowed.has(rel)) continue;
        const src = fs.readFileSync(p, 'utf8');
        if (/\.(moveIndexEntry|remapDav)\s*\(/.test(src)) offenders.push(rel);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });

  it('net.json 只能由 writeops 落盘', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === '__tests__' || ent.name === 'node_modules') continue;
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) { walk(p); continue; }
        if (!ent.name.endsWith('.ts')) continue;
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (rel === 'db/writeops.ts') continue;
        const src = fs.readFileSync(p, 'utf8');
        // 读 net.json 随便，写不行：writeJson / writeAtomic / writeFileSync 的实参里出现 net.json
        if (/(writeJson|writeAtomic|writeFileSync)\s*\([^)]*net\.json/.test(src)) offenders.push(rel);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
