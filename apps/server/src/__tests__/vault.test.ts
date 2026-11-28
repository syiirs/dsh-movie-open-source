import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditVault, buildVault } from '../vault.ts';

function fixture(files: { index: any; net: any; ovr?: any }): { root: string; index: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const index = path.join(root, 'index.json');
  fs.writeFileSync(index, JSON.stringify(files.index), 'utf8');
  fs.writeFileSync(path.join(root, 'data/net.json'), JSON.stringify(files.net), 'utf8');
  fs.writeFileSync(path.join(root, 'data/overrides.json'), JSON.stringify(files.ovr || {}), 'utf8');
  return { root, index };
}

describe('vault: buildVault 合并三处来源', () => {
  it('index 提供标题/体积，overrides 补元数据，net 补分组与文件', () => {
    const { root, index } = fixture({
      index: [{ DavPath: 'baidu/video/A', Title: 'A片', SizeGB: 10 }],
      net: [{ dav: 'baidu/video/A', kind: 'movie', year: '2018', groups: [{ no: 1 }], files: [{ n: 'a.mkv' }] }],
      ovr: { 'baidu/video/A': { cover: 'c.jpg', score: 8.1, genres: ['剧情'], overview: '简介' } },
    });
    const { titles } = buildVault({ root, index });
    expect(titles).toHaveLength(1);
    const t = titles[0];
    expect(t.title).toBe('A片');
    expect(t.kind).toBe('电影');
    expect(t.year).toBe(2018);
    expect(t.sizeGB).toBe(10);
    expect(t.cover).toBe('c.jpg');
    expect(t.score).toBe(8.1);
    expect(t.groups).toHaveLength(1);
  });

  it('net 有 index 没有的条目不偷偷合并', () => {
    const { root, index } = fixture({
      index: [{ DavPath: 'baidu/video/A', Title: 'A片' }],
      net: [{ dav: 'baidu/video/A' }, { dav: 'baidu/video/B' }],
    });
    expect(buildVault({ root, index }).titles).toHaveLength(1);
  });
});

describe('vault: auditVault 报出漂移', () => {
  it('体积不一致、孤儿 override、缺字段都能被抓到', () => {
    const { root, index } = fixture({
      index: [{ DavPath: 'baidu/video/A', Title: 'A片', SizeGB: 10 }],
      net: [{ dav: 'baidu/video/A', sizeGB: 3 }],
      ovr: { 'baidu/video/GONE': { cover: 'x.jpg' } },
    });
    const d = auditVault({ root, index });
    expect(d.sizeMismatch).toHaveLength(1);
    expect(d.orphanOverrides).toEqual(['baidu/video/GONE']);
    expect(d.missingFields[0].fields).toEqual(['kind', 'year']);
  });

  it('完全一致时漂移为 0', () => {
    const { root, index } = fixture({
      index: [{ DavPath: 'baidu/video/A', Title: 'A片', SizeGB: 10 }],
      net: [{ dav: 'baidu/video/A', sizeGB: 10, kind: '剧集', year: 2020 }],
    });
    const d = auditVault({ root, index });
    const total = d.missingNet.length + d.extraNet.length + d.orphanOverrides.length + d.sizeMismatch.length + d.missingFields.length;
    expect(total).toBe(0);
  });
});
