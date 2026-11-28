/** 当前部/季的「体积 · 文件数」文案（详情页标题下用） */
export interface StatFile {
  s?: number | string | null;
}
export interface StatGroup {
  files?: StatFile[] | null;
  eps?: unknown[] | null;
  /** 组内文件总数（files 可能只带抽查样本或缺失，如特别篇） */
  count?: number | string | null;
  /** 组体积（GB），files 无 s 或为空时兜底 */
  sizeGB?: number | string | null;
}

export function currentStat(g: StatGroup | null | undefined, kind?: string): string {
  if (!g) return '';
  const files = Array.isArray(g.files) ? g.files : [];
  const eps = Array.isArray(g.eps) ? g.eps : [];
  let gb = 0;
  let has = false;
  for (const f of files) {
    const s = Number(f?.s);
    if (Number.isFinite(s) && s > 0) {
      gb += s;
      has = true;
    }
  }
  const episodes = kind === '电影' ? 0 : new Set(eps).size;
  const n = episodes || files.length;
  const unit = kind === '电影' ? ' 个文件' : eps.length ? ' 集' : ' 个文件';
  const groupSize = Number(g.sizeGB) || 0;
  const fmt = (v: number) => (v >= 1024 ? `${(v / 1024).toFixed(2)} TB` : `${v.toFixed(1)} GB`);
  if (!n) {
    // 0 个明细文件（特别篇/空季）：退回组统计，避免标题下整行消失
    const count = Number(g.count) || 0;
    if (!count && !groupSize) return '';
    const size = groupSize > 0 ? fmt(groupSize) : '';
    return [size, count ? `${count}${unit}` : ''].filter(Boolean).join(' · ');
  }
  const size = has ? fmt(gb) : groupSize > 0 ? fmt(groupSize) : '';
  const count = episodes && files.length > episodes ? `${n}${unit} · ${files.length} 个文件` : `${n}${unit}`;
  return [size, count].filter(Boolean).join(' · ');
}
