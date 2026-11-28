import { describe, expect, it } from 'vitest';
import { parseScopeKey, scopeKey } from '../tools/scope-migrate.ts';

describe('scopeKey / parseScopeKey', () => {
  it('无 scope 时键不变（兼容旧数据）', () => {
    expect(scopeKey('baidu/video/鬼灭之刃')).toBe('baidu/video/鬼灭之刃');
    expect(parseScopeKey('baidu/video/鬼灭之刃')).toEqual({
      dav: 'baidu/video/鬼灭之刃',
      scope: '',
    });
  });

  it('带 scope 时追加 #tv / #movie', () => {
    expect(scopeKey('baidu/video/鬼灭之刃', 'tv')).toBe('baidu/video/鬼灭之刃#tv');
    expect(parseScopeKey('baidu/video/鬼灭之刃#movie')).toEqual({
      dav: 'baidu/video/鬼灭之刃',
      scope: 'movie',
    });
  });

  it('片名本身含 # 时按最后一个 # 切，且只认 tv/movie', () => {
    expect(parseScopeKey('baidu/video/请回答#1988')).toEqual({
      dav: 'baidu/video/请回答#1988',
      scope: '',
    });
    expect(parseScopeKey('baidu/video/请回答#1988#tv')).toEqual({
      dav: 'baidu/video/请回答#1988',
      scope: 'tv',
    });
  });

  it('往返一致', () => {
    for (const dav of ['baidu/video/a', 'quark/影视资源/《猎杀T34 》']) {
      for (const scope of ['tv', 'movie'] as const) {
        const k = scopeKey(dav, scope);
        expect(parseScopeKey(k)).toEqual({ dav, scope });
      }
    }
  });
});
