/**
 * 画质档位（variants）的纯逻辑。
 * 从 App.vue 抽出来：这些只跟分组数据 + 当前选中的画质 label 有关，没有任何副作用。
 */

export function variantsOf(g: any): any[] {
  return Array.isArray(g?.variants) ? g.variants : [];
}

/** 按 分辨率 → HDR → 帧率 → 码率 排序，取最佳 */
export function bestVariant(g: any): any | null {
  const vs = variantsOf(g);
  if (!vs.length) return null;
  const score = (v: any) => [Number(v.h || 0), v.hdr ? 1 : 0, Number(v.fps || 0), Number(v.br || 0)];
  return vs
    .slice()
    .sort((a: any, b: any) => {
      const x = score(a);
      const y = score(b);
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
      return 0;
    })[0];
}

export function hasVariants(g: any): boolean {
  return variantsOf(g).length > 1;
}

/** 画质档位的本地持久化键：按 片 + 组 区分 */
export function qualityKey(d: any, g: any): string {
  return 'mpv_quality:' + String(d?.dav || d?.id || '') + ':' + String(g?.type || 'season') + ':' + (g?.specialId || Number(g?.no ?? 0));
}

/** 当前分组里属于所选画质档位的文件；没选或没命中原样返回 */
export function filesOfVariant(g: any, label: string | null): any[] {
  const all = Array.isArray(g?.files) ? g.files : [];
  if (!label) return all;
  const hit = all.filter((f: any) => f.vk === label);
  return hit.length ? hit : all;
}

export function fileForVariant(g: any, ep: number | undefined, label: string | null): any | null {
  if (ep == null) return filesOfVariant(g, label)[0] || null;
  const files = Array.isArray(g?.files) ? g.files : [];
  return files.find((f: any) => (!label || f.vk === label) && episodeOfFile(f) === Number(ep)) || null;
}

/** 兼容旧分组只保存文件名，没有单独记录集号的情况。 */
export function episodeOfFile(file: any): number {
  const ep = Number(file?.ep);
  if (ep > 0) return ep;
  const name = typeof file === 'string' ? file : String(file?.n || file?.path || '');
  const base = name.split('/').pop() || name;
  const match = base.match(/^\s*(\d{1,3})/) || base.match(/[^0-9](\d{1,3})\s*\.[a-z0-9]{2,4}$/i);
  return match ? Number(match[1]) : 0;
}
