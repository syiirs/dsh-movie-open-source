/**
 * 换片画质闸门（G4）：标题不可信——`【4K/1080】` 这种候选实际可能只有 1080p；
 * 而且**一个目录里可以混两种画质**（前几集 4K、后几集 1080），只探一个文件会漏。
 *
 * 这里按「目录 → 分辨率分布」算：旧目录用 `data/probe.json` 的全量真值，新目录抽样后
 * 若发现混合则升级为全量。判定口径是「高画质集数不许变少」，不是「平均分辨率」。
 * 是否放行由调用方（refresh）决定，`allowDowngrade` 不在本模块里。
 */

export interface ProbePoint {
  path: string;
  /** 实测高度，0 = 探测失败 */
  h: number;
  /** kbps，0 = 未知 */
  br: number;
}

export interface DirStats {
  /** 有真值的文件数 */
  n: number;
  /** 其中达到 PREMIUM_H 的集数（4K/1728p/1440p 都算） */
  hi: number;
  maxH: number;
  minH: number;
  /** 探测到的分辨率是否不止一种 */
  mixed: boolean;
  /** true = 这只是抽样（n 少于目录实际文件数），比较时改用占比 */
  sampled: boolean;
  files: ProbePoint[];
}

export interface QualityVerdict {
  /** 是否拦下（true = 不要删旧目录） */
  block: boolean;
  /** 旧/新目录最高实测高度（0 = 未知，兼容单值调用） */
  oldH: number;
  newH: number;
  oldBr: number;
  newBr: number;
  /** 旧/新目录的高画质集数与有真值集数 */
  oldHi: number;
  newHi: number;
  oldN: number;
  newN: number;
  /** 给人看的结论 */
  reason: string;
  /** 不拦但值得提醒 */
  warn?: string;
}

/** 达到这个高度算「高画质」（1728p 的 4K 片源、2160p、1440p 都在内） */
export const PREMIUM_H = 1400;

/** 同分辨率下码率低于旧源这个比例才提示（编码器不同，不能直接比） */
const BR_WARN_RATIO = 0.6;

/** 新目录最多全量探多少个文件（超过就只信抽样） */
export const MAX_PROBE = 24;

export function statsFrom(points: ProbePoint[], sampled = false): DirStats {
  const ok = points.filter((p) => p.h > 0);
  const hs = ok.map((p) => p.h);
  return {
    n: ok.length,
    hi: ok.filter((p) => p.h >= PREMIUM_H).length,
    maxH: hs.length ? Math.max(...hs) : 0,
    minH: hs.length ? Math.min(...hs) : 0,
    mixed: new Set(hs).size > 1,
    sampled,
    files: points,
  };
}

function warnText(oldBr: number, newBr: number, newS: DirStats): string | undefined {
  const parts: string[] = [];
  if (newS.mixed) parts.push(`新目录混合画质：≥${PREMIUM_H}p 只有 ${newS.hi}/${newS.n} 集`);
  if (oldBr > 0 && newBr > 0 && newBr < oldBr * BR_WARN_RATIO) {
    parts.push(`码率明显偏低 ${oldBr}k → ${newBr}k，画质可能下降`);
  }
  return parts.length ? parts.join('；') : undefined;
}

/**
 * 按分布判定（推荐入口）。
 * @param oldS 旧目录全量真值（`data/probe.json`）
 * @param newS 新目录抽样/全量真值
 */
export function judgeDist(oldS: DirStats, newS: DirStats, oldBr = 0, newBr = 0): QualityVerdict {
  const base: QualityVerdict = {
    block: false,
    oldH: oldS.maxH,
    newH: newS.maxH,
    oldBr,
    newBr,
    oldHi: oldS.hi,
    newHi: newS.hi,
    oldN: oldS.n,
    newN: newS.n,
    reason: '',
  };
  if (oldS.n <= 0) return { ...base, reason: '旧源没有 probe 真值，跳过闸门' };
  if (newS.n <= 0) return { ...base, reason: '新源探测失败，跳过闸门' };

  // 旧目录有高画质集：只允许高画质集数（或占比）变多或持平
  if (oldS.hi > 0) {
    if (newS.hi === 0) {
      return {
        ...base,
        block: true,
        reason: `高画质集数归零：旧 ${oldS.hi}/${oldS.n} 集 ≥${PREMIUM_H}p，新最高只有 ${newS.maxH}p`,
      };
    }
    const oldRatio = oldS.hi / oldS.n;
    const newRatio = newS.hi / newS.n;
    if (newS.sampled || oldS.sampled) {
      // 有一边是抽样：只能比占比（留 5% 抽样误差）
      if (newRatio + 0.05 < oldRatio) {
        return {
          ...base,
          block: true,
          reason: `高画质占比下降：${oldS.hi}/${oldS.n} → ${newS.hi}/${newS.n}${newS.sampled ? '（新目录抽样）' : ''}`,
        };
      }
    } else if (newS.hi < oldS.hi) {
      return {
        ...base,
        block: true,
        reason: `高画质集数下降：${oldS.hi}/${oldS.n} → ${newS.hi}/${newS.n}`,
      };
    }
  } else if (newS.maxH < oldS.maxH) {
    // 旧目录本来就都是 1080p：退回单值比较
    return { ...base, block: true, reason: `分辨率下降 ${oldS.maxH}p → ${newS.maxH}p` };
  }

  const warn = warnText(oldBr, newBr, newS);
  return {
    ...base,
    reason: `画质不降（旧 ${oldS.maxH}p ${oldS.hi}/${oldS.n} 集 → 新 ${newS.maxH}p ${newS.hi}/${newS.n} 集）`,
    ...(warn ? { warn } : {}),
  };
}

/**
 * 单值判定（兼容旧调用/单文件场景）：分辨率只许升不许降。
 * @param oldH 旧目录实测高度（probe.json）
 * @param newH 新目录首集实测高度
 */
export function judgeQuality(oldH: number, newH: number, oldBr = 0, newBr = 0): QualityVerdict {
  const base: QualityVerdict = {
    block: false,
    oldH,
    newH,
    oldBr,
    newBr,
    oldHi: oldH >= PREMIUM_H ? 1 : 0,
    newHi: newH >= PREMIUM_H ? 1 : 0,
    oldN: oldH > 0 ? 1 : 0,
    newN: newH > 0 ? 1 : 0,
    reason: '',
  };
  if (oldH <= 0 || newH <= 0) {
    return { ...base, reason: oldH <= 0 ? '旧源没有 probe 真值，跳过闸门' : '新源探测失败，跳过闸门' };
  }
  if (newH < oldH) return { ...base, block: true, reason: `分辨率下降 ${oldH}p → ${newH}p` };
  if (oldBr > 0 && newBr > 0 && newH <= oldH * 1.05 && newBr < oldBr * BR_WARN_RATIO) {
    return {
      ...base,
      reason: `分辨率未降（${oldH}p → ${newH}p）`,
      warn: `码率明显偏低 ${oldBr}k → ${newBr}k，画质可能下降`,
    };
  }
  return { ...base, reason: `画质不降（${oldH}p → ${newH}p）` };
}
