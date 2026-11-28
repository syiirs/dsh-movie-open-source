import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localParts, dropNetEntries, oldStatsOf, VIDEO_EXT_RE } from '../refresh/state.ts';

function mkRoot(net: any, probe: any = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-state-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/net.json'), JSON.stringify(net), 'utf8');
  fs.writeFileSync(path.join(root, 'data/probe.json'), JSON.stringify(probe), 'utf8');
  return root;
}

describe('refresh/state', () => {
  it('localParts：按 dav 读 net.json 的组数，找不到/坏文件都退回 1', () => {
    const root = mkRoot([
      { dav: 'video/A', groups: [{ type: 'part', no: 1 }, { type: 'part', no: 2 }] },
      { dav: 'video/B', groups: [{ type: 'season', sea: 1 }] },
    ]);
    expect(localParts('video/A', root)).toBe(2);
    expect(localParts('video/B', root)).toBe(1);
    expect(localParts('video/nope', root)).toBe(1);

    fs.writeFileSync(path.join(root, 'data/net.json'), '{bad json', 'utf8');
    expect(localParts('video/A', root)).toBe(1);
  });

  it('localParts：容忍 BOM 与 {items:[]} 包装', () => {
    const root = mkRoot({ items: [{ dav: 'video/A', groups: [{}, {}, {}] }] });
    fs.writeFileSync(path.join(root, 'data/net.json'), '\uFEFF' + JSON.stringify({ items: [{ dav: 'video/A', groups: [{}, {}, {}] }] }), 'utf8');
    expect(localParts('video/A', root)).toBe(3);
  });

  it('dropNetEntries：删掉指定 dav（含尾部斜杠差异），返回删除条数', () => {
    const root = mkRoot([
      { dav: 'video/A', groups: [] },
      { dav: 'video/B/', groups: [] },
      { dav: 'video/C', groups: [] },
    ]);
    expect(dropNetEntries(['video/A', 'video/B'], root)).toBe(2);
    const left = JSON.parse(fs.readFileSync(path.join(root, 'data/net.json'), 'utf8'));
    expect(left.map((e: any) => e.dav)).toEqual(['video/C']);
    expect(dropNetEntries(['video/zzz'], root)).toBe(0);
    expect(dropNetEntries([], root)).toBe(0);
  });

  it('oldStatsOf：把 probe.json 里该 dav 前缀下的真值汇成分布', () => {
    const root = mkRoot([], {
      'video/A/e01.mkv': { h: 1728, br: 13800 },
      'video/A/e02.mkv': { h: 1728, br: 13900 },
      'video/A/e03.mkv': { h: 1080, br: 5200 },
      'video/A/e04.mkv': { h: 0, br: 0 },
      'video/AB/e01.mkv': { h: 2160, br: 20000 },
    });
    const s = oldStatsOf('video/A', root);
    expect(s.n).toBe(3);
    expect(s.maxH).toBe(1728);
    expect(s.hi).toBe(2);
    expect(s.mixed).toBe(true);
    expect(s.sampled).toBe(false);
  });

  it('oldStatsOf：没有真值时返回空分布（调用方据此跳过闸门）', () => {
    const root = mkRoot([]);
    const s = oldStatsOf('video/none', root);
    expect(s.n).toBe(0);
    expect(s.hi).toBe(0);
  });

  it('VIDEO_EXT_RE 只认视频扩展名', () => {
    expect(VIDEO_EXT_RE.test('a.mkv')).toBe(true);
    expect(VIDEO_EXT_RE.test('a.nfo')).toBe(false);
    expect(VIDEO_EXT_RE.test('a.mp4')).toBe(true);
  });
});
