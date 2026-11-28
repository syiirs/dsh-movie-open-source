import { describe, expect, it } from 'vitest';
import { epOf, seaOf, getPartName, isVideo, groupFiles, type NetFile } from '../group.ts';

function nf(p: string, size = 1): NetFile {
  const name = p.split('/').pop() as string;
  return { n: name, s: size, ep: epOf(name), p, sea: seaOf(p) };
}

describe('seaOf', () => {
  it('识别阿拉伯数字季', () => {
    expect(seaOf('video/x/第2季/01.mkv')).toBe(2);
    expect(seaOf('video/x/Season 4/01.mkv')).toBe(4);
    expect(seaOf('video/x/S01/01.mkv')).toBe(1);
  });
  it('识别中文季', () => {
    expect(seaOf('video/x/第一季（2019）/01.mkv')).toBe(1);
    expect(seaOf('video/x/第三季/01.mkv')).toBe(3);
  });
  it('部 = 50 + n', () => {
    expect(seaOf('video/x/第3部/01.mkv')).toBe(53);
    expect(seaOf('video/x/第2部/01.mkv')).toBe(52);
  });
  it('无季返回 0', () => {
    expect(seaOf('video/x/01.mkv')).toBe(0);
    expect(seaOf('01.mkv')).toBe(0);
  });
});

describe('epOf', () => {
  it('各种集号写法', () => {
    expect(epOf('S01E02.mkv')).toBe(2);
    expect(epOf('第03集.mp4')).toBe(3);
    expect(epOf('EP04.mp4')).toBe(4);
    expect(epOf('05.mp4')).toBe(5);
    // 下划线分隔的（05_4K.mkv）不在 epOf 里识别，交给 scan 的「文件名开头数字」兜底
    expect(epOf('05_4K.mkv')).toBe(-1);
  });
  it('没有集号返回 -1', () => {
    expect(epOf('肖申克的救赎.mkv')).toBe(-1);
  });
});

describe('isVideo / getPartName', () => {
  it('只认视频扩展名', () => {
    expect(isVideo('a.mkv')).toBe(true);
    expect(isVideo('a.mp4')).toBe(true);
    expect(isVideo('a.srt')).toBe(false);
  });
  it('部名去掉序号/年份/画质词', () => {
    expect(getPartName('速度与激情7 (2015) 4K 60帧')).toBe('速度与激情7');
    expect(getPartName('01 速度与激情1（2001）')).toBe('速度与激情1');
  });
});

describe('groupFiles', () => {
  it('单文件电影按一部归组', () => {
    const file = nf('video/x/Warfare.2025.2160p.WEB-DL.H265.mp4');
    expect(groupFiles('video/x', [file], '电影')).toMatchObject([{ type: 'part', no: 1, files: [file.p] }]);
  });

  it('多季目录 → 每季一组', () => {
    const files = [nf('video/x/第一季/01.mkv'), nf('video/x/第一季/02.mkv'), nf('video/x/第二季/01.mkv')];
    const gs = groupFiles('video/x', files, '剧集');
    expect(gs.map((g) => `${g.type}:${g.no}`)).toEqual(['season:1', 'season:2']);
    expect(gs[0].count).toBe(2);
    expect(gs[1].count).toBe(1);
  });

  it('同一部多集（01..03 同名）→ 单季一组，不拆部', () => {
    const files = [nf('video/x/01.mkv'), nf('video/x/02.mkv'), nf('video/x/03.mkv')];
    const gs = groupFiles('video/x', files, '电影');
    expect(gs).toHaveLength(1);
    expect(gs[0].type).toBe('season');
    expect(gs[0].count).toBe(3);
  });

  it('多部合集（目录）→ 每部一组', () => {
    const files = [
      nf('video/x/速度与激情1 (2001)/a.mkv'),
      nf('video/x/速度与激情2 (2003)/b.mkv'),
    ];
    const gs = groupFiles('video/x', files, '电影');
    expect(gs.map((g) => `${g.type}:${g.no}`)).toEqual(['part:1', 'part:2']);
    expect(gs[0].files).toEqual(['video/x/速度与激情1 (2001)/a.mkv']);
  });

  it('多部合集（文件名前缀）→ 每股一部', () => {
    const files = [nf('video/x/01 速度与激情1（2001）.mkv'), nf('video/x/02 速度与激情2（2003）.mkv')];
    const gs = groupFiles('video/x', files, '电影');
    expect(gs.map((g) => `${g.type}:${g.no}`)).toEqual(['part:1', 'part:2']);
    expect(gs[1].label).toContain('速度与激情2');
  });

  it('剧集类型不会按部拆', () => {
    const files = [nf('video/x/01 甲.mkv'), nf('video/x/02 乙.mkv')];
    const gs = groupFiles('video/x', files, '剧集');
    expect(gs).toHaveLength(1);
    expect(gs[0].type).toBe('season');
  });

  it('sizeGB 只保留一位小数', () => {
    const files = [nf('video/x/01.mkv', 1.23), nf('video/x/02.mkv', 2.34)];
    const gs = groupFiles('video/x', files, '剧集');
    expect(gs[0].sizeGB).toBe(3.6);
  });
});
