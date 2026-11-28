import { epBadge } from '@shared';

export type Item = Record<string, any>;

/**
 * 主机基址：列表/封面的静态资源都从这个前缀取。
 * http(s) 下与页面同源（静态资源由同一个服务进程提供，端口可配置）；
 * 只有 file:// 打开的单文件构建没有同源后端，才回落到默认端口。
 */
export const HOST_BASE = typeof location !== 'undefined' && location.protocol.startsWith('http')
  ? location.origin
  : 'http://127.0.0.1:5288';

/** 是否从主机本地访问：mpvplay:// 协议与 mpv 仅在主机可用，局域网访问时隐藏播放按钮 */
export const isLocalHost = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname);

/** 远程图片走本地按需缓存代理：首次抓取落盘，之后 immutable */
export function imgProxy(url: string): string {
  return '/img?u=' + encodeURIComponent(url);
}

/** 详情/大图用原图 */
export function coverUrl(it: Item): string {
  const c = String(it?.cover || '');
  if (!c) return '';
  if (/^https?:/i.test(c)) return imgProxy(c);
  return HOST_BASE + '/' + c.replace(/^\/+/, '');
}

/** 卡片用 480 缩略图（WebP），没有就用原图 */
export function thumbUrl(it: any): string {
  const t = String(it?.thumb || '');
  if (t) return HOST_BASE + '/' + t.replace(/^\/+/, '');
  return coverUrl(it);
}

/** 首屏图片预热：空闲时把前 N 张拉进浏览器缓存，滚动时不再逐张等待 */
export function prefetchThumbs(list: any[], limit = 48) {
  if (!Array.isArray(list) || !list.length) return;
  const urls = list.slice(0, limit).map((it) => thumbUrl(it)).filter(Boolean as any);
  const run = () => {
    for (const u of urls) {
      const img = new Image();
      img.decoding = 'async';
      img.src = u;
    }
  };
  const ric = (window as any).requestIdleCallback;
  if (typeof ric === 'function') ric(run, { timeout: 1500 });
  else setTimeout(run, 300);
}

/** 画质角标：只保留 4K / HDR / 60fps，固定顺序 */
export function qualityTags(it: Item): string[] {
  const tags = Array.isArray(it.tags) ? it.tags.map(String) : [];
  return ['4K', 'HDR', '60fps'].filter((t) => tags.includes(t));
}

/** 集数角标（第 N 集 / 共 N 集） */
export function epInfo(it: Item) {
  return epBadge(it);
}

/** 主演字段历史上既可能是字符串也可能是对象数组，统一成可读文本 */
export function castText(v: any): string {
  const one = (x: any): string => {
    if (typeof x === 'string') return x === '[object Object]' ? '' : x;
    const name = x?.name || x?.text || '';
    return String(name);
  };
  if (!v) return '';
  if (Array.isArray(v)) return v.map(one).filter(Boolean).join(' / ');
  const only = one(v);
  return only === '[object Object]' ? '' : only;
}
