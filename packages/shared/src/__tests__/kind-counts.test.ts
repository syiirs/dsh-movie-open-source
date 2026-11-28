import { describe, expect, it } from 'vitest';
import { kindCounts, groupKind } from '../cards.ts';

const movieGroup: any = { type: 'part', no: 1, count: 1, files: [{ n: 'A.2020.1080p.mkv', path: 'a' }] };
const epGroup = (no: number, count = 8): any => ({
  type: 'season', no, count,
  files: Array.from({ length: count }, (_, i) => ({ n: `Show.S0${no}E0${i + 1}.mkv`, ep: i + 1, path: 'x' })),
});
const specialGroup: any = { type: 'special', no: 0, count: 1, files: [{ n: 'A.Special.mkv' }] };

describe('kindCounts', () => {
  it('纯电影合集按部', () => {
    expect(kindCounts({ groups: [movieGroup, { ...movieGroup, no: 2 }] } as any)).toMatchObject({ movies: 2, seasons: 0, mixed: false });
  });
  it('纯剧集按季', () => {
    expect(kindCounts({ groups: [epGroup(1), epGroup(2)] } as any)).toMatchObject({ movies: 0, seasons: 2, mixed: false });
  });
  it('special 不参与计数', () => {
    expect(kindCounts({ groups: [movieGroup, specialGroup] } as any)).toMatchObject({ movies: 1, seasons: 0, specials: 1 });
  });
  it('混合目录分开计数', () => {
    expect(kindCounts({ groups: [movieGroup, epGroup(1)] } as any)).toMatchObject({ movies: 1, seasons: 1, mixed: true });
  });
  it('groupKind 看文件名里的集号', () => {
    expect(groupKind(movieGroup)).toBe('电影');
    expect(groupKind(epGroup(1, 2))).toBe('剧集');
  });
});
