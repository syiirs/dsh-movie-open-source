import { describe, expect, it } from 'vitest';
import { coveredFilms } from '../lib/movie-collections.ts';

describe('电影合集成员核对', () => {
  it('独立标签下的外传计入，重复版本和合集之外的纪录片各不增加收录', () => {
    const films = [
      { id: 1, title: '电影', originalTitle: 'A Movie', releaseDate: '2001-01-01' },
      { id: 2, title: '电影：外传', originalTitle: 'A Movie: Spin Off', releaseDate: '2002-01-01' },
    ];
    const item = {
      groups: [{ type: 'part', meta: { title: '电影', year: 2001 }, files: [{}] }],
      files: ['01 电影：外传（2002）4K.mkv', '电影：外传（2002）1080P.mp4', '幕后纪录片（2002）.mkv'],
    };
    expect([...coveredFilms(films, item)]).toEqual([1, 2]);
    expect([...coveredFilms(films, { ...item, files: ['电影：外传（2022）4K.mkv'] })]).toEqual([1]);
  });
});
