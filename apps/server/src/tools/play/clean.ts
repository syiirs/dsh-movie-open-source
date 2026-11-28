/**
 * 片名清洗：1:1 移植 skills/baidu-watch/cleantitle.ps1 的 Clean-Title
 * （mpvplay.ps1 / gen3.ps1 都用它，改这里等于改全部入口）
 */

const CN_NUM: Record<string, string> = {
  '1': '一',
  '2': '二',
  '3': '三',
  '4': '四',
  '5': '五',
  '6': '六',
  '7': '七',
  '8': '八',
  '9': '九',
  '10': '十',
};

const NOISE = [
  '2160p', '1080p', '720p', '480p', '4k', '8k', 'uhd', 'hdr', 'hdr10', 'dolby', 'vision',
  'bluray', 'blu-ray', 'web-dl', 'webrip', 'hdtv', 'remux', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc',
  'aac', 'ac3', 'dts', 'ddp', 'truehd', 'atmos', 'flac', '10bit', '8bit',
  '60fps', '120fps', '60帧', '120帧', '高帧率', 'hfr',
  '中英双字', '中英字幕', '中文字幕', '内封字幕', '外挂字幕', '内嵌字幕', '内封多国字幕', '多国字幕', '多语言', '简繁字幕', '简繁', '双语字幕', '特效字幕', '字幕',
  '国语', '粤语', '英语', '日语', '韩语', '中字', '英字', '双语', '无字', '无水印',
  '蓝光原盘', '蓝光', '原盘', '完整版', '加长版', '未删减', '已完结', '完结', '全剧终', '全集打包', '内封', '外挂', '内嵌', '外挂字幕', '内封字幕', '国语版', '粤语版', '修复版', '重制版', '高清', '精修', '简体', '繁中', '简中', '多音轨', '精校', '简繁', '中英双字', '双语字幕',
  '\\d+(\\.\\d+)?\\s*GB', '\\d+(\\.\\d+)?\\s*MB', '\\d+(\\.\\d+)?\\s*G\\b', '\\d+(\\.\\d+)?\\s*M\\b',
];

const NOISE_ONLY = ['内封', '外挂', '字幕', '中字', '双语', '国语', '粤语', '原盘', '蓝光', '高清', '完整版', '加长版'];

/**
 * .NET 的 \b 把汉字/假名/韩文也算 \w，JS 的 \b 只认 ASCII。
 * 用同定义的字类替代，保证 "女人们S01" 这种紧贴汉字的写法结果一致。
 */
const W = String.raw`[\p{L}\p{Mn}\p{Nd}\p{Pc}]`;
const wb = (inner: string): string => `(?<!${W})${inner}(?!${W})`;

function replaceAll(s: string, re: RegExp, rep: (m: RegExpMatchArray) => string): string {
  return s.replace(re, (...args) => rep(args as unknown as RegExpMatchArray));
}

export function cleanTitle(raw: string): string {
  if (!raw) return '';
  let s = String(raw);

  // 括号、分隔符 -> 空格
  s = s.replace(/[（）：]/g, '：');
  s = s.replace(/[（）()]/g, ' ');
  s = s.replace(/【|】|\[|\]/g, ' ');
  s = s.replace(/^[A-Za-z]\s+/, '');
  s = s.replace(/^[A-Za-z]{1,3}[\s\-_–—]+(?=[\u4e00-\u9fff])/, '');
  s = s.replace(/[_~·．。@！!？?]/g, ' ');
  // 区间季（1-4季）整体去掉
  s = s.replace(/\d+\s*[-–~]\s*\d+\s*季/g, ' ');
  s = s.replace(/全\s*\d+\s*部/g, ' ');
  s = s.replace(/全\s*\d+\s*集/g, ' ');
  s = s.replace(/\d+\s*部\s*合集/g, ' ');
  // 季/集结构
  s = s.replace(new RegExp(wb(String.raw`S(\d{1,2})[ ._-]?E(\d{1,3})`) , 'giu'), ' 第$1季第$2集 ');
  s = s.replace(new RegExp(wb(String.raw`S(\d{1,2})`), 'giu'), ' 第$1季 ');
  s = s.replace(new RegExp(wb(String.raw`Season[ ._-]?(\d{1,2})`), 'giu'), ' 第$1季 ');
  s = s.replace(/第\s*([0-9一二三四五六七八九十]+)\s*季/g, ' 第$1季 ');
  s = s.replace(/第\s*([0-9一二三四五六七八九十]+)\s*部/g, ' 第$1部 ');
  s = s.replace(/(上部|下部|前篇|后篇|终章|剧场版|特别篇|完结篇)/g, ' $1 ');

  // 只保留第一段主体
  if (/[+、|/]/.test(s)) s = s.split(/[+、|/]/)[0];

  // 技术/语言/来源/体积噪音
  for (const n of NOISE) {
    s = s.replace(new RegExp(`(?<![A-Za-z])${n}(?![A-Za-z])`, 'gi'), ' ');
  }

  // 年份、全N集
  s = s.replace(/(?<!\d)(19|20)\d{2}(?!\d)(?=(特别版|版|重映|重制|纪念))/g, '§Y');
  s = s.replace(/(?<=^|[\s\-–—_|/：,，])(19|20)\d{2}(?=$|[\s\-–—_|/：,，])/g, ' ');
  s = s.replace(/§Y/g, '');
  s = s.replace(/全\s*\d+\s*集/gi, ' ');

  // 英文原名（>=4 字符的拉丁片段整段砍）
  s = s.replace(/[A-Za-z][A-Za-z0-9'’&:.\-]*(?:\s+[A-Za-z0-9'’&:.\-]+)*/g, (v) => (v.trim().length >= 4 ? ' ' : v));

  s = s.replace(/[\uac00-\ud7af]+/g, ' ');
  s = s.replace(/[\u3040-\u30ff]+/g, ' ');

  // 冒号后的副标题：中文 2-12 字才留
  const m2 = s.match(/^(.*?)\s*[：:—–]\s*(.+)$/);
  if (m2) {
    const left = m2[1].trim();
    const right = m2[2].trim();
    const isCjk = /^[\u4e00-\u9fff0-9 ]+$/.test(right);
    const len = right.replace(/\s/g, '').length;
    s = isCjk && len >= 2 && len <= 12 ? `${left}：${right}` : left;
  }

  // 季号数字 -> 中文；去重
  s = s.replace(/第\s*(\d{1,2})\s*季/g, (mm, d: string) => {
    const k = d.replace(/^0+/, '') || '0';
    return CN_NUM[k] ? ` 第${CN_NUM[k]}季 ` : mm;
  });
  s = s.replace(/第\s*(\d{1,2})\s*部/g, (mm, d: string) => {
    const k = d.replace(/^0+/, '') || '0';
    return CN_NUM[k] ? ` 第${CN_NUM[k]}部 ` : mm;
  });
  const seen = new Set<string>();
  s = s.replace(/第[一二三四五六七八九十]+季/g, (mm) => {
    if (seen.has(mm)) return '';
    seen.add(mm);
    return ` ${mm}`;
  });

  // 泰文/高棉文 等
  s = s.replace(/[\u0e00-\u0eff\u1780-\u17ff]+/g, ' ');
  // 夹在汉字中间的 1-3 个 ASCII 字母（S/nv/mi 这类）
  s = s.replace(/(?<=[\u4e00-\u9fff])[A-Za-z]{1,3}(?=[\u4e00-\u9fff])/g, '');
  // 去掉 # & 与实体残留
  s = s.replace(/[#&]/g, ' ');

  // 收尾
  s = s.replace(/\s*：\s*/g, '：');
  s = s.replace(/\s*,\s*/g, '，');
  s = s.replace(/\s*，\s*/g, '，');
  s = s.replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '');
  s = s.replace(/([\u4e00-\u9fff])(第[一二三四五六七八九十]+[季部])/g, '$1 $2');
  s = s.replace(/([\u4e00-\u9fff])(第\d)/g, '$1 $2');
  s = s.replace(/([\u4e00-\u9fff])((?:上|下)部|前篇|后篇|终章)/g, '$1 $2');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/^[\s\-–—_|/：,，、]+/, '').replace(/[\s\-–—_|/：,，、]+$/, '');
  s = s.trim();

  if (!s || NOISE_ONLY.includes(s) || s.length < 2) {
    let fb = raw.replace(/^[A-Za-z]\s+/, '').replace(/[@_~]/g, ' ');
    fb = fb.replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '');
    fb = fb.replace(/\s+/g, ' ').trim();
    return fb;
  }
  return s;
}

export { replaceAll };
