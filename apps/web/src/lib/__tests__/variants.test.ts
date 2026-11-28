import { describe, it, expect } from 'vitest';
import { bestVariant, fileForVariant, filesOfVariant, hasVariants, qualityKey, variantsOf } from '../variants.ts';

const G = {
  type: 'season',
  no: 1,
  variants: [
    { label: '1080P', h: 1080, br: 5000, fps: 24, hdr: '' },
    { label: '4K HDR', h: 2160, br: 20000, fps: 24, hdr: 'HDR10' },
    { label: '4K 60fps', h: 2160, br: 18000, fps: 60, hdr: '' },
  ],
  files: [
    { n: 'e01-1080.mkv', ep: 1, vk: '1080P' },
    { n: 'e01-4k.mkv', ep: 1, vk: '4K HDR' },
    { n: 'e02-1080.mkv', ep: 2, vk: '1080P' },
  ],
};

describe('variants', () => {
  it('按 分辨率→HDR→帧率→码率 选最佳', () => {
    expect(bestVariant(G)?.label).toBe('4K HDR');
    expect(bestVariant({})).toBe(null);
  });

  it('多档位才算有 variants', () => {
    expect(hasVariants(G)).toBe(true);
    expect(hasVariants({ variants: [{ label: 'A' }] })).toBe(false);
    expect(variantsOf({})).toEqual([]);
  });

  it('按画质档位筛文件，筛空则回退全量', () => {
    expect(filesOfVariant(G, '4K HDR').map((f) => f.n)).toEqual(['e01-4k.mkv']);
    expect(filesOfVariant(G, null).length).toBe(3);
    expect(filesOfVariant(G, '不存在').length).toBe(3);
  });

  it('指定集号时只播放所选集和画质', () => {
    expect(fileForVariant(G, 2, '1080P')?.n).toBe('e02-1080.mkv');
    expect(fileForVariant(G, 2, '4K HDR')).toBeNull();
    expect(fileForVariant(G, 2, '4K 60fps')).toBeNull();
    expect(fileForVariant(G, 9, '1080P')).toBeNull();
    expect(fileForVariant(G, undefined, '4K HDR')?.n).toBe('e01-4k.mkv');
  });

  it('旧分组没有集号字段时按文件名匹配', () => {
    const group = { files: ['S02/01.mkv', 'S02/02.mkv'] };
    expect(fileForVariant(group, 2, null)).toBe('S02/02.mkv');
  });

  it('画质键按片+组区分', () => {
    expect(qualityKey({ dav: 'baidu/video/x' }, G)).toBe('mpv_quality:baidu/video/x:season:1');
  });
});
