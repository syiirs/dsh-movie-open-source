/**
 * 列表轻量投影：卡片只需要「第一集路径」，其余（每集 probe、分组内全部文件）留给详情接口。
 * 这里锁住字段裁剪，避免以后有人把整条 item 又塞回列表（一页就会回到 500 KB）。
 */
import { describe, expect, it } from 'vitest';
import { lightItem } from '../list.ts';

const item = {
  dav: 'video/某剧',
  title: '某剧',
  files: [
    { n: 'a.mkv', ep: 1, s: 2.4, path: 'video/某剧/a.mkv', probe: { w: 3840, h: 1728, br: 13800 } },
    { n: 'b.mkv', ep: 2, s: 2.4, path: 'video/某剧/b.mkv', probe: { w: 3840, h: 1728, br: 13800 } },
  ],
  groups: [
    {
      type: 'season', no: 1, count: 2, sizeGB: 4.8,
      files: [{ n: 'a.mkv', path: 'video/某剧/a.mkv', probe: { w: 3840 } }],
      variants: [{ label: '4K', count: 2 }],
    },
  ],
};

describe('lightItem', () => {
  it('顶层 files 只留第一条的 n/ep/s/path（够 playFirst 用），去掉 probe', () => {
    const out = lightItem(item) as any;
    expect(out.files).toHaveLength(1);
    expect(Object.keys(out.files[0]).sort()).toEqual(['ep', 'n', 'path', 's']);
    expect(out.files[0].path).toBe('video/某剧/a.mkv');
  });

  it('分组内 files 整个去掉，但保留 count/variants 等卡片要用的字段', () => {
    const out = lightItem(item) as any;
    expect(out.groups[0].files).toBeUndefined();
    expect(out.groups[0].count).toBe(2);
    expect(out.groups[0].variants).toHaveLength(1);
  });

  it('其余字段原样保留（不带 files/groups 的条目也不炸）', () => {
    const out = lightItem({ dav: 'd', title: 't' }) as any;
    expect(out.dav).toBe('d');
    expect(out.files).toEqual([]);
    expect(out.groups).toEqual([]);
  });
});
