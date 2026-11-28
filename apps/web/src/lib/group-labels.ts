/**
 * 分组/季部的纯展示逻辑（规则见 docs/RULES.md 第 4 节）（统一：这些规则以前只写在 App.vue 里，抽屉拿不到、也没法测）。
 */

const CN_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

export function cnNum(n: number): string {
  const v = Math.max(1, Math.floor(n));
  if (v <= 10) return CN_NUM[v];
  if (v < 20) return '十' + CN_NUM[v - 10];
  const t = Math.floor(v / 10);
  const r = v % 10;
  return CN_NUM[t] + '十' + (r ? CN_NUM[r] : '');
}

/** 切换条上的短标签：部/季一律阿拉伯数字（第1部、第1季）；特别篇单列 */
export function segLabel(g: any): string {
  if (!g) return '';
  if (g.type === 'special') return groupLabel(g);
  const no = Number(g.no) || 1;
  return '第' + no + (g.type === 'season' ? '季' : '部');
}

export function groupLabel(g: any): string {
  if (!g) return '';
  if (g.type === 'special') return String(g.specialTitle || g.meta?.title || '').trim() || '特别篇';
  return g.label || ('第' + (g.no || 1) + (g.type === 'season' ? '季' : '部'));
}

/** 合集/系列名去掉「系列四部合集、全集、打包」这类后缀，得到可当片名用的部分 */
export function cleanPackTitle(s: string): string {
  return String(s || '')
    .replace(/[（(][^)）]*[)）]\s*$/g, '')
    .replace(/[\s·・]*(系列)?(全)?[一二三四五六七八九十0-9]+\s*部合集?\s*$/u, '')
    .replace(/[\s·・]*(系列)?(合集|全集|合辑|打包)\s*$/u, '')
    .replace(/[\s·・]*系列\s*$/u, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 季卡标题：剧集 → 片名 + 季名（片名自带季号时先剥掉）；部 → 片名 · 第N部 */
export function groupHeadOf(title: string, g: any): string {
  if (g?.specialTitle) return g.specialTitle;
  // 合集里每一部补过元数据时，直接用该部自己的片名（不要拼「· 第N部」）
  if (g && g.meta && g.meta.title) {
    const mt = String(g.meta.title).trim();
    // 季组：即使拿到了片名也要拼「· 第N季」，除非片名本身已带季号
    if (g.type === 'season') {
      if (/第\s*[0-9一二三四五六七八九十]+\s*季|S\d{1,2}/i.test(mt)) return mt;
      return mt + ' · 第' + (Number(g.no) || 1) + '季';
    }
    return mt;
  }
  const base = groupLabel(g);
  const t = String(title || '').trim();
  if (g && g.type !== 'season') {
    const t2 = cleanPackTitle(t);
    if (!t2) return base;
    return t2 + ' · ' + segLabel(g);
  }
  if (!t) return base;
  const clean = t
    .replace(/[\s·・]*第\s*[一二三四五六七八九十0-9]+\s*季\s*$/u, '')
    .replace(/[\s·・]*Season\s*\d+\s*$/i, '')
    .replace(/[\s·・]*S\d{1,2}\s*$/i, '')
    .trim();
  if (!clean) return base;
  // 多季时下面拼「· 第2季」（单季由调用方直接返回片名）
  return clean + ' · 第' + (Number(g && g.no) || 1) + '季';
}
