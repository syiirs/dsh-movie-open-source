/** 猫眼热门评论：search 找 movieId → review/v2/comments.json 取 10 条。内存缓存 3 天。 */
const TTL = 3 * 24 * 3600_000;
const FAIL_TTL = 10 * 60_000; // 失败（限流/超时）只记 10 分钟：省掉重复的 6 秒等待
const cache = new Map<string, { at: number; items: any[]; ttl?: number }>();

export interface CommentOut {
  user: string;
  text: string;
  score: number;
  ts: string;
  src: 'maoyan' | 'local';
}

function fmt(raw: number): string {
  // 猫眼 time 有时是秒、有时是毫秒字符串，统一归一化
  const n = Number(raw) || 0;
  const ms = n > 1e11 ? n : n * 1000;
  const d = new Date(ms);
  const y = d.getFullYear();
  // 猫眼偶发返回不可靠的时间值（未来年份/1970），这类直接不显示
  if (!Number.isFinite(ms) || y < 2000 || y > new Date().getFullYear()) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function getJson(url: string, timeoutMs = 6000): Promise<any> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://m.maoyan.com/' }, signal: ac.signal });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const txt = await r.text();
    return JSON.parse(txt);
  } finally {
    clearTimeout(t);
  }
}

/** 网盘标题 → 猫眼可搜片名：剥发布组方括号、年份、季/部/集、画质与音频标记、点号分隔 */
function cleanTitle(raw: string): string {
  let s = String(raw || '');
  // 剥开头的发布组方括号：[GM-Team][FGT]…（只剥不含中文的片段，避免吃掉【合集】这类）
  s = s.replace(/^\s*(?:[\[【]([^\]】]{0,24})[\]】]\s*)+/g, (m) => (/[\u4e00-\u9fa5]/.test(m) ? m : ' '));
  s = s.replace(/[\(（\[【]\s*(19|20)\d{2}\s*[\)）\]】]/g, ' ');
  // 其余不含中文的方括号片段（[GM-Team] [FGT] [AVC] [1080p] …）一律当噪音
  s = s.replace(/[\[【]([^\]】]{0,24})[\]】]/g, (m, g: string) => (/[\u4e00-\u9fa5]/.test(g) ? m : ' '));
  s = s.replace(/第\s*[0-9一二三四五六七八九十]+\s*[季部集期]/g, ' ');
  s = s.replace(/\bseason\s*\d+\b/ig, ' ');
  s = s.replace(/\bS\d{1,2}(E\d{1,3})?\b/ig, ' ');
  s = s.replace(/全\s*\d+\s*[集部季]/g, ' ');
  s = s.replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|dolby\s*vision|dv|60fps|hevc|h\.?26[45]|x26[45]|aac|ac3|eac3|dts|atmos|ddp\d?|web-?dl|bluray|bdrip|remux)\b/ig, ' ');
  s = s.replace(/[._]/g, ' ');
  s = s.replace(/[·・:：,，、|\/\\-]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

async function movieIdSafe(title: string): Promise<string | null> {
  const c = cleanTitle(title);
  const tries = Array.from(new Set([c, c.split(' ').slice(0, 3).join(' '), String(title || '').trim()].filter(Boolean)));
  for (const kw of tries) {
    const id = await movieIdOnce(kw);
    if (id) return id;
  }
  return null;
}

async function movieIdOnce(title: string): Promise<string | null> {
  const j = await getJson(`https://m.maoyan.com/ajax/search?kw=${encodeURIComponent(title)}&cityId=1&stype=-1`);
  const list = j?.movies?.list || j?.movie?.list || [];
  for (const m of list) {
    const nm = String(m.nm || '');
    if (nm && (nm.includes(title) || title.includes(nm))) return String(m.id);
  }
  return list[0] ? String(list[0].id) : null;
}

export async function remoteComments(title: string): Promise<CommentOut[]> {
  const key = String(title || '').trim();
  if (!key) return [];
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.ttl ?? TTL)) return hit.items;

  try {
    const id = await movieIdSafe(key);
    if (!id) return [];
    const j = await getJson(
      `https://m.maoyan.com/review/v2/comments.json?movieId=${id}&userId=-1&offset=0&limit=10&ts=0&type=3`,
    );
    const cmts = j?.data?.comments || j?.cmts || [];
    const items: CommentOut[] = cmts.slice(0, 10).map((c: any) => ({
      user: String(c.nickName || c.nick || c.userName || '猫眼用户'),
      text: String(c.content || '').replace(/\s+/g, ' ').trim(),
      score: Number(c.score) || 0,
      ts: '',
      src: 'maoyan' as const,
    })).filter((c: CommentOut) => c.text);
    cache.set(key, { at: Date.now(), items });
    return items;
  } catch {
    // 失败也记住一小会儿：猫眼被限流/超时时，重复打开详情页不该每次都等 6 秒
    cache.set(key, { at: Date.now(), items: [], ttl: FAIL_TTL });
    return [];
  }
}
