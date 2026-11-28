/**
 * 自然语言找片（P3）：纯规则解析，无需大模型即可用；检测到本机 Ollama 时自动升级。
 * 例：「90 年代香港警匪片」「高分科幻电影，不要恐怖」「想看点轻松的日剧」
 */

import { getSetting } from './settings.ts';

export type NlFilters = {
  q?: string;
  kind?: string;
  genre?: string;
  region?: string;
  yearFrom?: number;
  yearTo?: number;
  scoreMin?: number;
  sort?: 'score' | 'year' | 'size' | 'pop' | 'title' | 'recent';
  excludeGenres?: string[];
};

const KINDS: Array<[RegExp, string]> = [
  [/纪录片?/, '纪录片'],
  [/综艺/, '综艺'],
  [/动漫|番剧|动画片/, '动漫'],
  [/电视剧|剧集|美剧|日剧|韩剧|港剧|国产剧/, '剧集'],
  [/电影|影片|片子|大片/, '电影'],
];

const GENRES: Array<[RegExp, string]> = [
  [/悬疑|烧脑|推理|反转/, '悬疑'],
  [/警匪|犯罪|黑帮|罪案/, '犯罪'],
  [/动作|打斗|枪战|武侠动作/, '动作'],
  [/喜剧|搞笑|轻松|幽默|下饭/, '喜剧'],
  [/爱情|恋爱|romance/i, '爱情'],
  [/科幻|太空|未来/, '科幻'],
  [/恐怖|惊悚|吓人/, '恐怖'],
  [/战争|军事/, '战争'],
  [/历史/, '历史'],
  [/武侠|江湖/, '武侠'],
  [/奇幻|魔法/, '奇幻'],
  [/冒险|探险/, '冒险'],
  [/灾难/, '灾难'],
  [/家庭|亲情/, '家庭'],
  [/传记|真人真事/, '传记'],
  [/音乐|歌舞/, '音乐'],
  [/运动|体育/, '运动'],
  [/西部/, '西部'],
  [/真人秀/, '真人秀'],
];

const REGIONS: Array<[RegExp, string]> = [
  [/香港|港片|港剧|港产/, '香港'],
  [/台湾|台剧|台片/, '台湾'],
  [/大陆|国产|内地|华语/, '大陆'],
  [/好莱坞|美剧|美片/, '美国'],
  [/日本|日剧|日影|日式/, '日本'],
  [/韩国|韩剧|韩影/, '韩国'],
  [/英国|英剧/, '英国'],
  [/法国|法式/, '法国'],
  [/德国/, '德国'],
  [/印度|宝莱坞/, '印度'],
  [/泰国/, '泰国'],
  [/西班牙/, '西班牙'],
  [/俄罗斯/, '俄罗斯'],
  [/加拿大/, '加拿大'],
  [/澳大利亚/, '澳大利亚'],
];

function decade(text: string): { from?: number; to?: number } {
  const now = new Date().getFullYear();
  // 90年代 / 九十年代 / 1990s
  const zh: Record<string, number> = { 五: 50, 六: 60, 七: 70, 八: 80, 九: 90 };
  const m1 = text.match(/([五六七八九])\s*十\s*年代/);
  if (m1) { const d = zh[m1[1]]; return { from: 1900 + d, to: 1900 + d + 9 }; }
  const m2 = text.match(/(19|20)?\s*([0-9]{2})\s*(?:年代|'?s\b)/);
  if (m2) {
    const two = Number(m2[2]);
    const base = m2[1] ? Number(m2[1] + m2[2]) : 1900 + two;
    const y = base >= 1900 && base <= 2100 ? base : 1900 + two;
    return { from: y, to: y + 9 };
  }
  if (/两千年代|00\s*年代|千禧年/.test(text)) return { from: 2000, to: 2009 };
  if (/近十年|最近十年|这十年/.test(text)) return { from: now - 10, to: now };
  if (/近五年|这几年|最近几年/.test(text)) return { from: now - 5, to: now };
  if (/新片|最新|今年|刚上映/.test(text)) return { from: now - 1, to: now + 2 };
  if (/老片|经典老|早年|老电影/.test(text)) return { to: 1999 };
  if (/经典/.test(text)) return { to: 2005 };
  return {};
}

export function parseNl(input: string): { filters: NlFilters; explain: string[] } {
  const raw = String(input || '').trim();
  const explain: string[] = [];
  const f: NlFilters = {};
  let text = raw;
  const exclusions: string[] = [];

  const STOPS = /我|想|看|找|要|点|一部|两部|几部|推荐|一下|一些|有|什么|没有|请问|给我|建议|讲|关于|片子|年以后|之后|以来|以前|之前|年后|影片|电视剧|动漫|综艺|纪录片|高分|高评|口碑|评分|最好|不错|好看|轻松|随便|适合|的|吗|呢|吧|啊|了|，|,|。|！|!|？|\?|、|~|～|剧|片/g;

  // 1) 年代（先解析，避免数字被当成关键词）
  const dec = decade(raw);
  if (dec.from || dec.to) {
    if (dec.from) f.yearFrom = dec.from;
    if (dec.to) f.yearTo = dec.to;
    explain.push('年代：' + [dec.from ?? '不限', dec.to ?? '不限'].join('–'));
    text = text.replace(/(19|20)?[0-9]{2}\s*(年代|s\b|年)/g, ' ').replace(/[五六七八九]\s*十\s*年代/g, ' ');
  }
  // 1b) 2020 年以后 / 2015 年以前
  const mAfter = raw.match(/(19|20)\d{2}\s*年?\s*(以后|之后|起|以来|后)/);
  if (mAfter) { const y = Number(mAfter[0].match(/(19|20)\d{2}/)![0]); f.yearFrom = y; explain.push('年代：≥ ' + y); }
  const mBefore = raw.match(/(19|20)\d{2}\s*年?\s*(以前|之前|前)/);
  if (mBefore) { const y = Number(mBefore[0].match(/(19|20)\d{2}/)![0]); f.yearTo = y; explain.push('年代：≤ ' + y); }

  // 2) 排除项（"不要恐怖"）
  for (const [re, g] of GENRES) {
    const m = text.match(re);
    if (!m) continue;
    const idx = m.index ?? 0;
    const before = text.slice(Math.max(0, idx - 8), idx);
    if (/不要|别|除了|排除|不想要|不想看/.test(before)) {
      exclusions.push(g);
      explain.push('排除：' + g);
      text = text.slice(0, idx) + ' ' + text.slice(idx + m[0].length);
    }
  }

  // 3) 地区（在类型之前，避免"日剧"被类型吃掉）
  for (const [re, r] of REGIONS) {
    if (re.test(text)) { f.region = r; explain.push('地区：' + r); text = text.replace(re, ' '); break; }
  }

  // 4) 类型
  for (const [re, kind] of KINDS) {
    if (re.test(text)) { f.kind = kind; explain.push('类型：' + kind); text = text.replace(re, ' '); break; }
  }

  // 5) 题材（取第一个命中的）
  for (const [re, g] of GENRES) {
    if (exclusions.includes(g)) continue;
    if (re.test(text)) { f.genre = g; explain.push('题材：' + g); text = text.replace(re, ' '); break; }
  }

  // 6) 评分 / 排序
  if (/神作|必看|满分/.test(raw)) { f.scoreMin = 8.5; explain.push('评分 ≥ 8.5'); }
  else if (/高分|口碑好|评分高|豆瓣高|评价高/.test(raw)) { f.scoreMin = 8; explain.push('评分 ≥ 8'); }
  if (/最新|新一点|近年的|刚出/.test(raw)) { f.sort = 'year'; explain.push('排序：最新'); }
  else if (/最热|热门|最火|火一点/.test(raw)) { f.sort = 'pop'; explain.push('排序：热度'); }
  else if (/评分最高|最好|排前面|口碑最好/.test(raw)) { f.sort = 'score'; explain.push('排序：评分'); }

  // 7) 剩余文本当关键词
  const kw = text.replace(STOPS, ' ').replace(/[^\u4e00-\u9fa5A-Za-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (kw.length >= 2) { f.q = kw; explain.push('关键词：' + kw); }
  if (exclusions.length) f.excludeGenres = exclusions;
  if (!explain.length) explain.push('没识别到条件，按原句搜片名');
  // 没有剩余关键词就不加 q（避免把整句当片名去 LIKE）
  return { filters: f, explain };
}

const ollamaBase = () => getSetting('ollamaUrl', 'http://127.0.0.1:11434').replace(/\/+$/, '');

export async function ollamaModels(): Promise<string[]> {
  const res = await fetch(ollamaBase() + '/api/tags', { signal: AbortSignal.timeout(2000), redirect: 'error' });
  if (!res.ok) throw new Error('Ollama 未响应');
  const body = await res.json() as { models?: Array<{ name: string }> };
  return (body.models || []).map(m => m.name).filter(n => typeof n === 'string');
}

/** 可选：本机 Ollama 在场时用模型把中文句子转成同结构 JSON；失败回落到规则解析。 */
export async function parseNlWithLlm(input: string): Promise<{ filters: NlFilters; explain: string[]; used: 'rules' | 'ollama' }> {
  const rule = parseNl(input);
  if (!getSetting<boolean>('ollamaEnabled', true)) return { ...rule, used: 'rules' };
  try {
    const model = getSetting('ollamaModel', '') || (await ollamaModels()).find(n => /qwen|llama|mistral|deepseek/i.test(n));
    if (!model) return { ...rule, used: 'rules' };
    const prompt = `把用户的找片需求转成 JSON，只输出 JSON，字段：q(关键词),kind(电影|剧集|动漫|纪录片|综艺),genre,region,yearFrom,yearTo,scoreMin,sort(score|year|pop)。需求：${input}`;
    const r = await fetch(ollamaBase() + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, format: 'json' }),
      signal: AbortSignal.timeout(getSetting('ollamaTimeoutMs', 8000)),
    });
    if (!r.ok) return { ...rule, used: 'rules' };
    const data: any = await r.json();
    const parsed = JSON.parse(String(data?.response || '{}'));
    const merged: NlFilters = { ...rule.filters };
    for (const k of ['q', 'kind', 'genre', 'region', 'yearFrom', 'yearTo', 'scoreMin', 'sort'] as const) {
      const v = (parsed as any)[k];
      if (v !== undefined && v !== null && v !== '') (merged as any)[k] = v;
    }
    return { filters: merged, explain: rule.explain.concat(['模型：' + model]), used: 'ollama' };
  } catch {
    return { ...rule, used: 'rules' };
  }
}
