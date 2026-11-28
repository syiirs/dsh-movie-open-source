import { describe, expect, it } from 'vitest';
import { formLabel } from '../cards.ts';

const mk = (kind: string, genres: string[]) => ({ kind, genres } as any);

describe('formLabel', () => {
  it('Kids 优先于 Animation', () => {
    expect(formLabel(mk('剧集', ['Animation', 'Kids']))).toBe('少儿动画');
  });
  it('动画剧集是动漫', () => {
    expect(formLabel(mk('剧集', ['动画', '奇幻']))).toBe('动漫');
  });
  it('独立动画电影和动画电影合集都显示电影', () => {
    expect(formLabel(mk('电影', ['动画']))).toBe('电影');
    expect(formLabel({ ...mk('电影', ['Animation', 'Kids']), groups: [{ type: 'part' }, { type: 'part' }] })).toBe('电影');
  });
  it('剧集与电影共存时，从混合目录拆出的动画电影仍显示剧场版', () => {
    expect(formLabel({ ...mk('电影', ['动画']), scope: 'movie' })).toBe('剧场版');
  });
  it('真人剧是电视剧', () => {
    expect(formLabel(mk('剧集', ['剧情', '犯罪']))).toBe('电视剧');
  });
  it('真人电影是电影', () => {
    expect(formLabel(mk('电影', ['动作']))).toBe('电影');
  });
  it('纪录片按大类分纪录片/纪录电影', () => {
    expect(formLabel(mk('剧集', ['纪录片']))).toBe('纪录片');
    expect(formLabel(mk('电影', ['Documentary']))).toBe('纪录电影');
  });
  it('无 genres 回退大类', () => {
    expect(formLabel(mk('剧集', []))).toBe('电视剧');
  });
});
