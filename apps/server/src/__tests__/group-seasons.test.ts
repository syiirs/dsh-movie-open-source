import { describe, expect, it } from 'vitest';
import { groupFiles } from '../tools/group.ts';

const DAV = 'baidu/video/M 魔道祖师 1-3季+Q';

function f(sea: number, ep: number, dirName: string, name = `${String(ep).padStart(2, '0')}.mp4`) {
  return { p: `${DAV}/${dirName}/${name}`, n: name, s: 0.5, ep, sea };
}

describe('groupFiles：分季 + 无季号文件不丢', () => {
  const files = [
    // 第一季 2 集
    f(1, 1, '01 第一季（2018）全15集 内嵌', '01.mp4'),
    f(1, 2, '01 第一季（2018）全15集 内嵌', '02.mp4'),
    // 第二季 2 集
    f(2, 1, '02 第二季（2019）全8集 内嵌', '01.mp4'),
    f(2, 2, '02 第二季（2019）全8集 内嵌', '02.mp4'),
    // 第三季 2 集
    f(3, 1, '03 第三季（2021）全12集 内嵌', '01.mp4'),
    f(3, 2, '03 第三季（2021）全12集 内嵌', '02.mp4'),
    // Q 版（无季号）
    f(0, 1, '魔道祖师Q（2020）全30集 内嵌', '01.mp4'),
    f(0, 2, '魔道祖师Q（2020）全30集 内嵌', '02.mp4'),
  ];

  it('三季各自成组，sea=0 的整组进特别篇', () => {
    const gs = groupFiles(DAV, files, '剧集');
    const seasons = gs.filter((g) => g.type === 'season');
    const special = gs.filter((g) => g.type === 'special');
    expect(seasons.map((g) => g.no).sort()).toEqual([1, 2, 3]);
    expect(seasons.map((g) => g.count)).toEqual([2, 2, 2]);
    expect(special.length).toBe(1);
    expect(special[0].count).toBe(2);
    expect(gs.reduce((n, g) => n + g.count, 0)).toBe(files.length); // 一个文件都不许丢
  });

  it('同一路径重复出现只保留一条（去重）', () => {
    const dup = [...files, files[0], files[1]];
    const gs = groupFiles(DAV, dup, '剧集');
    expect(gs.reduce((n, g) => n + g.count, 0)).toBe(files.length);
  });
});
