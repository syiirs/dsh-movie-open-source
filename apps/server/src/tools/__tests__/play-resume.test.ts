import { describe, expect, it, vi } from 'vitest';
import { resolvePlay } from '../play/resolve.ts';
import { buildPlayUrl } from '../../../../../packages/shared/src/protocol.ts';

vi.mock('node:fs', () => ({
  default: {
    readFileSync: (file: string) => {
      if (!file.endsWith('net.json')) throw new Error('no fixture data');
      return JSON.stringify([{
        dav: 'baidu/video/混合',
        groups: [
          { type: 'season', files: [{ path: 'baidu/video/混合/S01E01.mkv' }] },
          { type: 'special', files: ['OVA.mkv'] },
          { type: 'part', files: ['剧场版/剧场版.mkv'] },
        ],
      }]);
    },
    readdirSync: () => [],
    writeFileSync: () => {},
  },
}));
vi.mock('../dav.ts', () => {
  const dir = (parent: string, name: string) => ({ path: parent + '/' + name, name, dir: true, size: 0 });
  const file = (parent: string, name: string) => ({ path: parent + '/' + name, name, dir: false, size: 1 });
  const show = 'baidu/video/剧';
  const movies = 'baidu/video/合集';
  const mixed = 'baidu/video/混合';
  const entries = new Map([
    [show, [dir(show, 'S01'), dir(show, 'S02')]],
    [show + '/S01', [file(show + '/S01', 'S01E08.mkv')]],
    [show + '/S02', ['S02E03.mkv', 'S02E08.mkv', 'S02E10.mkv'].map((name) => file(show + '/S02', name))],
    [movies, [file(movies, '第一部.mkv'), dir(movies, '第二部')]],
    [movies + '/第二部', [file(movies + '/第二部', '第二部.mkv')]],
    [mixed, [file(mixed, 'S01E01.mkv'), file(mixed, 'OVA.mkv'), dir(mixed, '剧场版')]],
    [mixed + '/剧场版', [file(mixed + '/剧场版', '剧场版.mkv')]],
  ]);
  return {
    listDav: async (p: string) => entries.get(p) || [],
    davUrl: (p: string) => 'http://fixture/dav/' + p,
  };
});

describe('历史续播', () => {
  it('播放链接保留历史文件、季集和进度', () => {
    const uri = new URL(buildPlayUrl({ dav: 'baidu/video/剧', file: 'S02/S02E08.mkv', resume: true, season: 2, ep: 8, t: 125 }));
    expect(Object.fromEntries(uri.searchParams)).toMatchObject({ resume: '1', file: 'S02/S02E08.mkv', season: '2', ep: '8', t: '125' });
  });

  it.each([
    'baidu/video/剧/S02/S02E08.mkv',
    'video/剧/S02/S02E08.mkv',
    'baidu/video/剧/video/剧/S02/S02E08.mkv',
    'S02/S02E08.mkv',
    '',
  ])('续播 %s 时用实际文件下标，且下一集不套用旧进度', async (file) => {
    const dav = 'baidu/video/剧';
    const result = await resolvePlay({ dav, resume: true, season: 2, ep: 8, t: 125, file });
    const target = dav + '/S02/S02E08.mkv';
    const url = 'http://fixture/dav/' + target;
    const args = result.args as string[];
    expect(result).toMatchObject({ ok: true, url, eps: [3, 8, 10], watch: { ep: 8, season: 2 } });
    expect(args).toContain('--playlist-start=1');
    expect(args.slice(args.indexOf(url) - 2, args.indexOf(url) + 2)).toEqual(['--{', '--start=125', url, '--}']);
    expect(args.filter((arg) => arg.startsWith('--start='))).toEqual(['--start=125']);
  });

  it('合集可以续播子目录的第二部，即使根目录已有视频', async () => {
    const dav = 'baidu/video/合集';
    const file = dav + '/第二部/第二部.mkv';
    const result = await resolvePlay({ dav, resume: true, file, t: 90 });
    expect(result).toMatchObject({ ok: true, paths: [file] });
    expect(result.args).toContain('--start=90');
  });

  it('历史文件不存在或季集匹配有歧义时返回失败', async () => {
    const dav = 'baidu/video/剧';
    expect(await resolvePlay({ dav, resume: true, file: 'S02/已移除.mkv' })).toMatchObject({ ok: false, code: 4 });
    expect(await resolvePlay({ dav, resume: true, ep: 8 })).toMatchObject({ ok: false, code: 4 });
  });

  it.each(['S02/S02E08.mkv', 'S02E08.mkv'])('详情页点击第 8 集（%s）保留本季并按真实下标起播', async (file) => {
    const dav = 'baidu/video/剧';
    const result = await resolvePlay({ dav, mode: 'season', ep: 8, file });
    expect(result).toMatchObject({
      ok: true,
      url: 'http://fixture/dav/' + dav + '/S02/S02E08.mkv',
      paths: ['S02E03.mkv', 'S02E08.mkv', 'S02E10.mkv'].map((name) => dav + '/S02/' + name),
      eps: [3, 8, 10],
      watch: { season: 2, ep: 8 },
    });
    expect(result.args).toContain('--playlist-start=1');
  });

  it('点集文件已移除则拒绝起播，按文件单播仍只包含一个文件', async () => {
    const dav = 'baidu/video/剧';
    expect(await resolvePlay({ dav, mode: 'season', ep: 8, file: 'S02/已移除.mkv' }))
      .toMatchObject({ ok: false, code: 4 });
    expect(await resolvePlay({ dav, file: 'S02/S02E08.mkv' }))
      .toMatchObject({ ok: true, paths: [dav + '/S02/S02E08.mkv'] });
  });

  it('混合目录的剧集连播排除剧场版，电影播放也不能选到剧集', async () => {
    const dav = 'baidu/video/混合';
    const tv = await resolvePlay({ dav, scope: 'tv', mode: 'season', start: 1 });
    expect(tv).toMatchObject({ ok: true, paths: [dav + '/S01E01.mkv', dav + '/OVA.mkv'] });
    const movie = await resolvePlay({ dav, scope: 'movie', file: dav + '/剧场版/剧场版.mkv' });
    expect(movie).toMatchObject({ ok: true, paths: [dav + '/剧场版/剧场版.mkv'] });
    expect(await resolvePlay({ dav, scope: 'movie', file: 'S01E01.mkv' })).toMatchObject({ ok: false, code: 4 });
  });
});
