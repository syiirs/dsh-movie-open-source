// B5/B6/B7 数据清洗（库为源：改库 → exportSnapshots()，不碰 data/*.json）
//
// 用法：
//   node --experimental-strip-types --no-warnings fix-data-cli.ts --what=region --dry
//   node ... --what=region          # all_items.region 归一（主产地单值 + region_raw 保留原文）
//   node ... --what=genres          # all_items/titles.genres 白名单 + 去重 + 最多 3 个
//   node ... --what=region-tmdb     # 70 部网盘片按 TMDB origin_country 校正 region（70 次请求）
//   node ... --what=col-total       # 按 collections.json 补 titles.col_total
//   node ... --what=all             # 依次跑前四项
//
// 所有清洗都先 --dry：报「将改多少条 / 前 20 条样例」。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';
import { DB_PATH, exportSnapshots, getDb } from '../db/index.ts';
import { collectionReleased, collectionReleasedOfMovie, lookup, resetTmdbBreaker } from '../tmdb.ts';

const argv = process.argv.slice(2);
const getArg = (name: string, dflt = '') => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return dflt;
  const i = hit.indexOf('=');
  return i < 0 ? '1' : hit.slice(i + 1);
};
const DRY = argv.includes('--dry') || getArg('dry') === '1';
const WHAT = getArg('what', 'all');
const COLLECTIONS = process.env.DSH_COLLECTIONS || path.join(DATA_DIR, 'catalog-source', 'collections.json');

const SAMPLE = 20;

/** 国家/地区别名 → 规范名。只收「确实是产地」的词。 */
const COUNTRY_ALIAS: Record<string, string> = {
  大陆: '中国大陆', 中国大陆: '中国大陆', 中国: '中国大陆', china: '中国大陆', mainlandchina: '中国大陆',
  香港: '香港', 中国香港: '香港', hongkong: '香港',
  台湾: '台湾', 中国台湾: '台湾', taiwan: '台湾',
  美国: '美国', usa: '美国', us: '美国', unitedstates: '美国', america: '美国',
  英国: '英国', uk: '英国', unitedkingdom: '英国', england: '英国',
  日本: '日本', japan: '日本', 韩国: '韩国', southkorea: '韩国', korea: '韩国',
  法国: '法国', france: '法国', 德国: '德国', germany: '德国', 意大利: '意大利', italy: '意大利',
  西班牙: '西班牙', spain: '西班牙', 葡萄牙: '葡萄牙', portugal: '葡萄牙',
  俄罗斯: '俄罗斯', russia: '俄罗斯', 苏联: '俄罗斯', 乌克兰: '乌克兰', ukraine: '乌克兰',
  白俄罗斯: '白俄罗斯', 波兰: '波兰', poland: '波兰', 捷克: '捷克', czechia: '捷克',
  斯洛伐克: '斯洛伐克', 匈牙利: '匈牙利', hungary: '匈牙利', 罗马尼亚: '罗马尼亚',
  保加利亚: '保加利亚', 塞尔维亚: '塞尔维亚', 克罗地亚: '克罗地亚', 斯洛文尼亚: '斯洛文尼亚',
  希腊: '希腊', greece: '希腊', 土耳其: '土耳其', turkey: '土耳其',
  瑞典: '瑞典', sweden: '瑞典', 挪威: '挪威', norway: '挪威', 丹麦: '丹麦', denmark: '丹麦',
  芬兰: '芬兰', finland: '芬兰', 冰岛: '冰岛', iceland: '冰岛',
  荷兰: '荷兰', netherlands: '荷兰', 比利时: '比利时', belgium: '比利时',
  瑞士: '瑞士', switzerland: '瑞士', 奥地利: '奥地利', austria: '奥地利',
  爱尔兰: '爱尔兰', ireland: '爱尔兰', 卢森堡: '卢森堡', 马耳他: '马耳他',
  加拿大: '加拿大', canada: '加拿大', 墨西哥: '墨西哥', mexico: '墨西哥',
  巴西: '巴西', brazil: '巴西', 阿根廷: '阿根廷', argentina: '阿根廷', 智利: '智利',
  哥伦比亚: '哥伦比亚', 秘鲁: '秘鲁', 乌拉圭: '乌拉圭', 委内瑞拉: '委内瑞拉', 古巴: '古巴',
  澳大利亚: '澳大利亚', australia: '澳大利亚', 新西兰: '新西兰', newzealand: '新西兰',
  印度: '印度', india: '印度', 巴基斯坦: '巴基斯坦', 孟加拉国: '孟加拉国', 斯里兰卡: '斯里兰卡',
  尼泊尔: '尼泊尔', 泰国: '泰国', thailand: '泰国', 越南: '越南', 新加坡: '新加坡',
  singapore: '新加坡', 马来西亚: '马来西亚', 印度尼西亚: '印度尼西亚', 菲律宾: '菲律宾',
  philippines: '菲律宾', 蒙古: '蒙古', 哈萨克斯坦: '哈萨克斯坦', 格鲁吉亚: '格鲁吉亚',
  亚美尼亚: '亚美尼亚', 阿塞拜疆: '阿塞拜疆',
  伊朗: '伊朗', 伊拉克: '伊拉克', 以色列: '以色列', israel: '以色列', 黎巴嫩: '黎巴嫩',
  叙利亚: '叙利亚', 约旦: '约旦', 沙特阿拉伯: '沙特阿拉伯', 阿联酋: '阿联酋', 卡塔尔: '卡塔尔',
  埃及: '埃及', egypt: '埃及', 摩洛哥: '摩洛哥', 突尼斯: '突尼斯', 阿尔及利亚: '阿尔及利亚',
  南非: '南非', southafrica: '南非', 尼日利亚: '尼日利亚', 肯尼亚: '肯尼亚', 埃塞俄比亚: '埃塞俄比亚',
};

/** 常见非产地占位词：出现即判定该段不是产地（防止「犯罪」「热门」被当成国家）。 */
const NOT_COUNTRY = new Set([
  '热门', '最新', '豆瓣高分', '冷门佳片', '华语', '欧美', '日韩', '港台', '国产', '内地',
  '短片', '纪录片', '纪录', '真人秀', '剧场版', 'OVA', 'TV', '电影', '电视剧',
]);

/** 标准类型白名单（豆瓣/IMDB 的题材词，其余都是标签、演员、制作组）。 */
const GENRE_WHITELIST = new Set([
  '剧情', '喜剧', '动作', '爱情', '科幻', '动画', '悬疑', '惊悚', '恐怖', '犯罪',
  '同性', '音乐', '歌舞', '传记', '历史', '战争', '西部', '奇幻', '冒险', '灾难',
  '武侠', '家庭', '运动', '儿童', '纪录片', '短片', '真人秀', '情色', '黑色电影', '古装',
]);

const GENRE_ALIAS: Record<string, string> = {
  纪录: '纪录片', 搞笑: '喜剧', 恋爱: '爱情', 动作冒险: '冒险', 犯罪片: '犯罪', 恐怖片: '恐怖',
  音乐剧: '歌舞', 动画片: '动画', 科幻片: '科幻', 战争片: '战争', 爱情片: '爱情',
};

function normToken(s: string): string {
  return String(s || '').replace(/[\s·・]+/g, '').replace(/[（）()【】\[\]]/g, '').toLowerCase();
}

/** 一段产地文本 → 规范国家名（取第一个能识别的）；识别不出返回 ''。 */
export function pickCountry(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  const parts = text
    .split(/[\/、,，|；;]/)
    .flatMap((s) => s.split(/\s+/))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of parts) {
    const k = normToken(p);
    if (NOT_COUNTRY.has(p) || NOT_COUNTRY.has(k)) continue;
    const hit = COUNTRY_ALIAS[p] || COUNTRY_ALIAS[k];
    if (hit) return hit;
  }
  return '';
}

/** genres（JSON 数组 / 分隔串）→ 白名单 + 去重 + 最多 3 个。 */
export function cleanGenres(raw: unknown): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else {
    const s = String(raw ?? '').trim();
    if (!s) return [];
    try {
      const parsed = JSON.parse(s);
      arr = Array.isArray(parsed) ? parsed : [s];
    } catch {
      arr = s.split(/[\/,，、|]/);
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of arr) {
    const t = String(g ?? '').trim();
    if (!t) continue;
    const canon = GENRE_WHITELIST.has(t) ? t : GENRE_ALIAS[t] || '';
    if (!canon) continue;
    if (seen.has(canon)) continue;
    seen.add(canon);
    out.push(canon);
    if (out.length >= 3) break;
  }
  return out;
}

function parseArr(s: unknown): string[] {
  try {
    const v = JSON.parse(String(s ?? '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

const db = getDb();
let changed = 0;
const samples: string[] = [];

function note(msg: string) {
  changed++;
  if (samples.length < SAMPLE) samples.push(msg);
}

function report(what: string, total: number) {
  console.log(`[${what}] rows=${total} change=${changed}${DRY ? ' (dry)' : ''}`);
  for (const s of samples) console.log('  ' + s);
  changed = 0;
  samples.length = 0;
}

/** B6：all_items.region → 主产地单值；原文进 region_raw。 */
function fixRegion() {
  const rows = db.prepare('SELECT id, title, region, region_raw FROM all_items').all() as any[];
  const upd = db.prepare('UPDATE all_items SET region = ?, region_raw = ? WHERE id = ?');
  db.exec('BEGIN');
  for (const r of rows) {
    const raw = String(r.region_raw ?? r.region ?? '').trim();
    const cur = String(r.region ?? '').trim();
    const next = pickCountry(raw);
    if (next === cur) {
      // region 本来就干净：只补一列原文，不算改动
      if (!DRY && r.region_raw == null && raw) upd.run(cur || null, raw, r.id);
      continue;
    }
    note(`${r.title}  ${JSON.stringify(r.region)} -> ${JSON.stringify(next)}`);
    if (!DRY) upd.run(next || null, raw || null, r.id);
  }
  if (!DRY) db.exec('COMMIT');
  else db.exec('ROLLBACK');
  report('region', rows.length);
}

/** B6：genres 归一（all_items + titles）。 */
function fixGenres() {
  const a = db.prepare('SELECT id, title, genres FROM all_items').all() as any[];
  const tu = db.prepare('UPDATE all_items SET genres = ? WHERE id = ?');
  const t = db.prepare('SELECT dav, title, genres FROM titles').all() as any[];
  const tt = db.prepare('UPDATE titles SET genres = ? WHERE dav = ?');
  db.exec('BEGIN');
  for (const r of a) {
    const before = parseArr(r.genres);
    const after = cleanGenres(before.length ? before : r.genres);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    note(`[all] ${r.title}  [${before.join('/')}] -> [${after.join('/')}]`);
    if (!DRY) tu.run(JSON.stringify(after), r.id);
  }
  for (const r of t) {
    const before = parseArr(r.genres);
    const after = cleanGenres(before.length ? before : r.genres);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    note(`[net] ${r.title}  [${before.join('/')}] -> [${after.join('/')}]`);
    if (!DRY) tt.run(JSON.stringify(after), r.dav);
  }
  if (!DRY) db.exec('COMMIT');
  else db.exec('ROLLBACK');
  report('genres', a.length + t.length);
}

/** TMDB 解析结果缓存（dav → {id, origin}），避免 region 与 col-total 两轮重复请求。 */
const LOOKUP_CACHE = path.join(path.dirname(DB_PATH), 'tmdb-lookup.json');

function loadLookup(): Record<string, { id: number; origin: string[] }> {
  try {
    return JSON.parse(fs.readFileSync(LOOKUP_CACHE, 'utf8'));
  } catch {
    return {};
  }
}

function saveLookup(cache: Record<string, { id: number; origin: string[] }>) {
  try {
    fs.writeFileSync(LOOKUP_CACHE, JSON.stringify(cache, null, 0));
  } catch {
    /* 缓存写失败不影响结果 */
  }
}

async function tmdbOf(r: any, cache: Record<string, { id: number; origin: string[] }>) {
  const key = String(r.dav || r.title || '');
  if (cache[key]) return cache[key];
  const hit = await lookup(String(r.title || ''), Number(r.year) || undefined, String(r.kind || '剧集'));
  if (hit) cache[key] = hit;
  return hit;
}

/** B5：70 部网盘片按 TMDB origin_country 校正 region；补不到的保留原值并列出。 */
async function fixRegionTmdb() {
  const rows = db.prepare('SELECT dav, title, title_orig, year, kind, region, region_raw FROM titles').all() as any[];
  const upd = db.prepare('UPDATE titles SET region = ?, region_raw = ? WHERE dav = ?');
  const misses: string[] = [];
  const cache = loadLookup();
  db.exec('BEGIN');
  for (const r of rows) {
    const hit = await tmdbOf(r, cache).catch(() => null);
    const list = hit?.origin ?? [];
    const raw = String(r.region_raw ?? r.region ?? '').trim();
    if (!list.length) {
      misses.push(`${r.title}（${r.year || '?'}）`);
      continue;
    }
    const next = list.map(pickCountry).filter(Boolean).slice(0, 2).join(' / ') || String(r.region ?? '');
    const cur = String(r.region ?? '').trim();
    if (next === cur) {
      if (!DRY && r.region_raw == null && raw) upd.run(cur || null, raw, r.dav);
      continue;
    }
    note(`${r.title}  ${JSON.stringify(r.region)} -> ${JSON.stringify(next)}（TMDB ${list.join(',')}）`);
    if (!DRY) upd.run(next, raw || null, r.dav);
  }
  if (!DRY) db.exec('COMMIT');
  else db.exec('ROLLBACK');
  if (!DRY) saveLookup(cache);
  report('region-tmdb', rows.length);
  if (misses.length) console.log(`[region-tmdb] TMDB 没查到 ${misses.length} 部，保留原值：\n  ` + misses.join('、'));
}

/** B7：按 collections.json 的 movie[id].total 补 titles.col_total；已有非零且不一致不覆盖。 */
async function fixColTotal() {
  let col: any = {};
  try {
    col = JSON.parse(fs.readFileSync(COLLECTIONS, 'utf8')).movie || {};
  } catch (e: any) {
    console.log('[col-total] 读不到 collections.json: ' + String(e?.message || e));
    return;
  }
  const only = String(process.env.DSH_ONLY || '').trim();
  const allRows = db.prepare('SELECT dav, id, title, kind, year, col_total FROM titles').all() as any[];
  const rows = only ? allRows.filter((r: any) => String(r.dav || '').includes(only) || String(r.title || '').includes(only)) : allRows;
  resetTmdbBreaker();
  const sleep = (ms: number) => new Promise((r2) => setTimeout(r2, ms));
  let relOk = 0, relNull = 0;
  let releasedUsed = false;
  const upd = db.prepare('UPDATE titles SET col_total = ? WHERE dav = ?');
  const conflicts: string[] = [];
  const cache = loadLookup();
  db.exec('BEGIN');
  for (const r of rows) {
    // 集合归属只能用 TMDB id（titles.id 是本地序号，不是 TMDB id）
    let tmdbId = Number(cache[String(r.dav)]?.id) || 0;
    if (!tmdbId && String(r.kind || '') === '电影') {
      const hit = await tmdbOf(r, cache);
      tmdbId = Number(hit?.id) || 0;
    }
    if (!tmdbId) continue;
    let c = col[String(tmdbId)];
    if (!c) {
      // 本地 collections 缺条目：按电影 id 反查 belongs_to_collection，再算已上映
      const rel3 = await collectionReleasedOfMovie(tmdbId);
      await sleep(260);
      if (rel3 != null) {
        const cur3 = Number(r.col_total) || 0;
        note(`${r.title}  ${cur3} -> ${rel3}（TMDB 合集·已上映）`);
        if (!DRY) upd.run(rel3, r.dav);
        changed++;
        relOk++;
        continue;
      }
      continue;
    }
    let total = Number(c.total) || 0;
    // 只算已上映：无 release_date 视为未上映；若整个合集都没日期则保留原 total
    if (!c || !c.cid) {
      const rel2 = await collectionReleasedOfMovie(tmdbId);
      await sleep(260);
      if (rel2 != null) { total = rel2; releasedUsed = true; }
      else if (!c) { continue; }
    }
    if (c && c.cid) {
      const relTotal = await collectionReleased(Number(c.cid));
      await sleep(260);
      if (relTotal == null) { relNull++; console.log(`[col-total] 未取到已上映数（可能熔断/无日期）: ${r.title}`); }
      else relOk++;
      if (relTotal != null) { total = relTotal; releasedUsed = true; }
    }
    const cur = Number(r.col_total) || 0;
    if (!total) continue;
    if (!releasedUsed && cur && cur !== total) {
      conflicts.push(`${r.title}（现 ${cur}，集合 ${total}「${c.name}」tmdb=${tmdbId}）`);
      continue;
    }
    if (cur === total) continue;
    note(`${r.title}  ${cur} -> ${total}「${c.name}」`);
    if (!DRY) upd.run(total, r.dav);
  }
  if (!DRY) db.exec('COMMIT');
  else db.exec('ROLLBACK');
  if (!DRY) saveLookup(cache);
  report('col-total', rows.length);
  if (conflicts.length) console.log(`[col-total] 冲突 ${conflicts.length} 条（不覆盖）：\n  ` + conflicts.join('\n  '));
}

async function main() {
  const t0 = Date.now();
  if (WHAT === 'region' || WHAT === 'all') fixRegion();
  if (WHAT === 'genres' || WHAT === 'all') fixGenres();
  if (WHAT === 'region-tmdb' || WHAT === 'all') await fixRegionTmdb();
  if (WHAT === 'col-total' || WHAT === 'all') await fixColTotal();
  if (!DRY) {
    const ex = exportSnapshots();
    console.log('exportSnapshots ->', JSON.stringify(ex));
  }
  console.log(`done in ${Date.now() - t0} ms${DRY ? ' (dry-run，未写库)' : ''}`);
}

main().catch((e) => {
  console.error('failed:', e);
  process.exit(1);
});
