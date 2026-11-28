import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addIndexEntry } from '../db/store.ts';

let dir = '';
let idx = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-fetch-'));
  idx = path.join(dir, 'index.json');
  process.env.DSH_INDEX = idx;
  fs.writeFileSync(idx, JSON.stringify([{ Title: '旧片', DavPath: 'video/旧片', SizeGB: 1 }], null, 1), 'utf8');
});

afterEach(() => {
  delete process.env.DSH_INDEX;
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (): any[] => JSON.parse(fs.readFileSync(idx, 'utf8'));

describe('addIndexEntry（「获取资源」落索引）', () => {
  it('新片追加一条，带上 Source=fetch 与体积', () => {
    const r = addIndexEntry({ dav: 'video/新片 (2026)', title: '新片', sizeGB: 12.5 });
    expect(r.ok).toBe(true);
    expect(r.added).toBe(true);
    const list = read();
    expect(list).toHaveLength(2);
    const row = list.find((x) => x.DavPath === 'video/新片 (2026)');
    expect(row.Title).toBe('新片');
    expect(row.NetdiskName).toBe('新片 (2026)');
    expect(row.SizeGB).toBe(12.5);
    expect(row.Source).toBe('fetch');
    expect(String(row.Updated || '')).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  it('同片名再来一次是更新，不是重复', () => {
    addIndexEntry({ dav: 'video/新片 (2026)', title: '新片', sizeGB: 12.5 });
    const r = addIndexEntry({ dav: 'video/新片', title: '新片', sizeGB: 20 });
    expect(r.added).toBe(false);
    const list = read();
    expect(list).toHaveLength(2);
    const row = list.find((x) => x.Title === '新片');
    expect(row.DavPath).toBe('video/新片');
    expect(row.SizeGB).toBe(20);
  });

  it('缺 dav 或 title 直接拒绝，且不动文件', () => {
    const before = fs.readFileSync(idx, 'utf8');
    expect(addIndexEntry({ dav: '', title: 'x' }).ok).toBe(false);
    expect(addIndexEntry({ dav: 'video/x', title: '' }).ok).toBe(false);
    expect(fs.readFileSync(idx, 'utf8')).toBe(before);
  });

  it('索引文件坏掉时按空表处理，不抛', () => {
    fs.writeFileSync(idx, '{oops', 'utf8');
    const r = addIndexEntry({ dav: 'video/新片', title: '新片' });
    expect(r.ok).toBe(true);
    expect(read()).toHaveLength(1);
  });
});
