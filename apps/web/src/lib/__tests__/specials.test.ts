import { describe, expect, it } from 'vitest';
import { specialPlaybackGroups } from '../specials.ts';
import { groupHeadOf, segLabel } from '../group-labels.ts';
import { fileForVariant, qualityKey } from '../variants.ts';

type View = { type: string; eps?: number[] };

describe('详情特别篇的标签和播放文件', () => {
  it('剧集附带的电影和纪录片分别使用完整片名，编码不会被识别成集号', () => {
    const dav = 'baidu/video/绝命毒师5部合集';
    const paths = [
      `${dav}/绝不折中：最终季制作记录（2013）内封简英字幕 1080P/No.Half.Measures.2013.1080p.x265.mkv`,
      `${dav}/续命之徒（2019）内封+外挂字幕 4K HDR/El.Camino-A.Breaking.Bad.Movie.2019.2160p.H.265.mkv`,
    ];
    const views: View[] = specialPlaybackGroups([
      { type: 'season' }, { type: 'special', label: '特别篇', files: paths.map(path => ({ path })) },
    ], false, '绝命毒师', dav);
    expect(views.map(segLabel)).toEqual(['第1季', '绝命毒师：绝不折中：最终季制作记录', '绝命毒师：续命之徒']);
    expect(views.slice(1).map(view => view.eps)).toEqual([[], []]);
    expect(views.slice(1).map(view => fileForVariant(view, undefined, null)?.path)).toEqual(paths);
    expect(groupHeadOf('绝命毒师', views[2])).toBe('绝命毒师：续命之徒');
    expect(qualityKey({ dav }, views[1])).not.toBe(qualityKey({ dav }, views[2]));
  });

  it('分集衍生剧分别排在正剧季之后，同一部电影的两种画质共用标签', () => {
    const dav = 'baidu/video/作品合集';
    const paths = [
      '特别篇/外传（2019） 1080p.mkv', '特别篇/外传（2019） 2160p.mkv',
      '短剧（2020）全2集/02.mkv', '短剧（2020）全2集/01.mkv',
      '另一部短剧（2021）/Other.Show.S01E03.mkv', '另一部短剧（2021）/Other.Show.S01E01.mkv',
    ];
    const views = specialPlaybackGroups([
      { type: 'season' }, { type: 'special', files: paths.map(path => ({ path: `${dav}/${path}` })) },
    ], false, '作品', dav);
    expect(views.map(segLabel)).toEqual(['第1季', '短剧', '另一部短剧', '作品：外传']);
    expect((views[1] as View).eps).toEqual([1, 2]);
    expect((views[2] as View).eps).toEqual([1, 3]);
    expect(fileForVariant(views[2], 3, null)).toMatchObject({ path: `${dav}/${paths[4]}` });
    expect(views[3].files).toHaveLength(2);
  });

  it('电影合集的特别篇分别排在正片之后，每个标签指向自己的文件', () => {
    const dav = 'baidu/video/电影合集';
    const paths = ['特别篇/合集：外传甲（2019）.mkv', '特别篇/合集：外传乙（2020）.mkv'];
    const views = specialPlaybackGroups([
      { type: 'special', files: paths.map(path => ({ path: `${dav}/${path}` })) }, { type: 'part' },
    ], true, '合集', dav);
    expect(views.map(segLabel)).toEqual(['第1部', '合集：外传甲', '合集：外传乙']);
    expect(views.slice(1).map(group => (group.files?.[0] as { path: string }).path)).toEqual(paths.map(path => `${dav}/${path}`));
  });
});
