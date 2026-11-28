/**
 * 统一写入口。
 *
 * 数据口径（2026-11 起）：`data/*.json` 是**权威层**，SQLite 是**派生库**，
 * `npm run data:rebuild` 可从 JSON 全量重建（见 tools/rebuild.ts）。
 * 所以写操作一律：校验 → 单事务写库 → 导出快照（同步，保证文件与库不打架）。
 *
 * - 事务：写库失败整体回滚，不留半条数据；
 * - 互斥：临界区全同步（Node 单线程天然互斥），再用重入断言兜一层；
 * - 崩溃护栏：写前落 `.write-pending.json`，快照导出后清除，启动时据此自愈（consistency.ts）；
 * - 写后校验：从库里读回关键字段比对，不一致直接抛；
 * - 空值不落盘：title/dav 之类必填项在写之前就抛错；
 * - 快照导出失败只记日志，不回滚已经写好的库（库先落，下次启动一致性检查会补）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_DIR, aliasesOf, exportSnapshots, getDb, resetNetIndex,
} from './index.ts';
import { clearMark, markWrite } from './consistency.ts';
import { writeJson } from './atomic.ts';

/** 数据目录：跑测试用 DSH_DATA 指到临时目录，子 agent 用 DSH_DATA_DIR 指到夹具。每次调用重新解析。 */
export function dataDir(): string {
  return process.env.DSH_DATA_DIR || process.env.DSH_DATA || DATA_DIR;
}

function fileOf(name: string): string {
  return path.join(dataDir(), name);
}

function readJson(name: string, dflt: any): any {
  const f = fileOf(name);
  if (!fs.existsSync(f)) return dflt;
  const txt = fs.readFileSync(f, 'utf8');
  if (!txt.trim()) return dflt;
  return JSON.parse(txt);
}

// —— 互斥 ——
let inCritical = false;
function critical<T>(fn: () => T): T {
  if (inCritical) throw new Error('store: 写操作不可重入（另一个写还没结束）');
  inCritical = true;
  // 崩溃护栏：写库前落标记，快照导出成功后由 runExport 清掉；启动时见 consistency.ts
  markWrite(dataDir(), 'store');
  try {
    return fn();
  } finally {
    inCritical = false;
  }
}

// —— 单条迁移的调度（B 批后改为「导出快照」，不再从 JSON 回灌库）——
const timers = new Map<string, any>();

/** 把库导出成 JSON 快照；失败只记日志（库才是权威，不回滚）。 */
function runExport(): void {
  try {
    exportSnapshots(dataDir());
    // overrides 例外：技能目录那份要保持逐字节一致，导出后补一次镜像
    try {
      const text = fs.readFileSync(overridesPath(), 'utf8');
      mirrorOverrides(text);
    } catch { /* 文件还没生成时忽略 */ }
    clearMark(dataDir());
  } catch (e: any) {
    console.error('[store] export', String(e?.message || e));
  }
}

/** 立即导出快照（写操作本身已经同步导出，这里主要是清定时器）。 */
export function flush(dav: string): void {
  const d = String(dav || '').trim();
  if (!d) return;
  const h = timers.get(d);
  if (h) { clearTimeout(h); timers.delete(d); }
  runExport();
}

/** 待导出快照的 dav（调试/测试用）。 */
export function pending(): string[] {
  return [...timers.keys()];
}

/** 把排队的导出全部走完（测试/退出前用）。 */
export async function flushAll(): Promise<void> {
  for (const d of pending()) {
    const h = timers.get(d);
    if (h) { clearTimeout(h); timers.delete(d); }
  }
  runExport();
}

const nowIso = () => new Date().toISOString();

/** 校验：写完之后从盘上读回来，关键字段必须对得上。 */
function assertField(name: string, check: (v: any) => boolean, what: string): void {
  const v = readJson(name, null);
  if (!v || !check(v)) throw new Error(`store: 写后校验失败 ${name} ${what}`);
}

/** 重建一条 dav 的别名与 FTS 文本（标题变了之后必须跟着重建）。 */
function rebuildTitleIndex(db: any, dav: string, title: string, titleOrig: any, extraAliases: any[]): string[] {
  db.prepare('DELETE FROM aliases WHERE dav = ?').run(dav);
  const als = [...new Set([
    ...aliasesOf(String(title || ''), titleOrig == null ? '' : String(titleOrig)),
    ...(Array.isArray(extraAliases) ? extraAliases.map(String).filter(Boolean) : []),
  ])];
  const ins = db.prepare('INSERT OR IGNORE INTO aliases (dav,alias,src) VALUES (?,?,?)');
  for (const a of als) ins.run(dav, a, 'title');
  db.prepare('DELETE FROM search_fts WHERE dav = ?').run(dav);
  db.prepare('INSERT INTO search_fts (dav,txt) VALUES (?,?)').run(dav, [title, ...als].filter(Boolean).join(' '));
  return als;
}

export interface RenameOut { dav: string; title: string; old: string }

/**
 * 改名：titles.title 直接改库；overrides.title 是 enrich 的最高优先级，必须同步，
 * 否则下次重建会被改回旧名。旧名进 overrides.aliases，改名后仍可搜到。
 */
export function renameTitle(dav: string, title: string, titleOrig?: string, cover?: string): RenameOut {
  const d = String(dav || '').trim();
  const t = String(title || '').trim();
  if (!d) throw new Error('dav required');
  if (!t) throw new Error('title required');
  return critical(() => {
    const db = getDb();
    const row: any = db.prepare('SELECT title,title_orig FROM titles WHERE dav = ?').get(d);
    if (!row) throw new Error('title not found: ' + d);
    const old = String(row.title ?? '');
    const orig = titleOrig !== undefined ? String(titleOrig || '').trim() : null;
    if (titleOrig !== undefined && !orig) throw new Error('titleOrig empty');

    db.exec('BEGIN');
    let aliases: string[] = [];
    try {
      db.prepare('UPDATE titles SET title = ?, title_orig = COALESCE(?, title_orig), updated_at = ? WHERE dav = ?')
        .run(t, orig, nowIso(), d);
      const ov: any = db.prepare('SELECT json FROM overrides WHERE dav = ?').get(d);
      const obj: any = ov ? (JSON.parse(ov.json) || {}) : {};
      obj.title = t;
      const cov = String(cover || '').trim();
      if (cov) {
        obj.cover = cov;
        db.prepare('UPDATE titles SET cover = ? WHERE dav = ?').run(cov, d);
      }
      if (old && old !== t) {
        const list: string[] = Array.isArray(obj.aliases) ? obj.aliases.map(String) : [];
        if (!list.includes(old)) list.push(old);
        obj.aliases = list;
      }
      db.prepare('INSERT INTO overrides (dav,json) VALUES (?,?) ON CONFLICT(dav) DO UPDATE SET json = excluded.json')
        .run(d, JSON.stringify(obj));
      aliases = rebuildTitleIndex(db, d, t, orig ?? row.title_orig, obj.aliases || []);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    runExport();
    assertField('net.json', (v) => (v as any[]).some((x) => String(x?.dav ?? '') === d && x?.title === t), 'title');
    return { dav: d, title: t, old, aliases } as RenameOut & { aliases: string[] };
  });
}

export interface IntroOut { dav: string; start: number; end: number }

/** 片头区间：直接写 titles.intro_start/intro_end。 */
export function setIntro(dav: string, start: number, end: number): IntroOut {
  const d = String(dav || '').trim();
  if (!d) throw new Error('dav required');
  const s = Number(start);
  const e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) throw new Error('start/end must be numbers');
  if (s < 0 || e < 0) throw new Error('start/end must be >= 0');
  return critical(() => {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM titles WHERE dav = ?').get(d)) throw new Error('title not found: ' + d);
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE titles SET intro_start = ?, intro_end = ?, updated_at = ? WHERE dav = ?').run(s, e, nowIso(), d);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    runExport();
    assertField('intro.json', (v) => Number(v?.[d]?.start) === s && Number(v?.[d]?.intro) === e, 'start/intro');
    return { dav: d, start: s, end: e };
  });
}

export interface InterpOut { ok: true; dav: string; type: string; no: number; sea: number; interp: 0 | 1 }

/** 补帧偏好：groups.interp 是读路径用的值，overrides.parts 留历史（at/来源）。 */
export function setGroupInterp(dav: string, type: string, no: number, interp: 0 | 1): InterpOut {
  const d = String(dav || '').trim();
  if (!d) throw new Error('dav required');
  const ty = String(type || '').trim();
  if (!ty) throw new Error('type required');
  const n = Number(no ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new Error('no must be a number >= 0');
  const val: 0 | 1 = Number(interp) === 1 ? 1 : 0;
  const sea = ty === 'season' ? n : 50 + n;
  const key = `${ty}:${n}`;
  return critical(() => {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM titles WHERE dav = ?').get(d)) throw new Error('title not found: ' + d);
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE groups SET interp = ? WHERE dav = ? AND type = ? AND no = ?').run(val, d, ty, n);
      const ov: any = db.prepare('SELECT json FROM overrides WHERE dav = ?').get(d);
      const obj: any = ov ? (JSON.parse(ov.json) || {}) : {};
      obj.parts = (obj.parts && typeof obj.parts === 'object') ? obj.parts : {};
      obj.parts[key] = { ...(obj.parts[key] || {}), interp: val, at: nowIso() };
      db.prepare('INSERT INTO overrides (dav,json) VALUES (?,?) ON CONFLICT(dav) DO UPDATE SET json = excluded.json')
        .run(d, JSON.stringify(obj));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    runExport();
    assertField('overrides.json', (v) => Number(v?.[d]?.parts?.[key]?.interp) === val, key);
    return { ok: true as const, dav: d, type: ty, no: n, sea, interp: val };
  });
}

export interface ProgressInput {
  dav: string;
  season?: number;
  ep?: number;
  pos?: number;
  dur?: number;
  ts?: string | number;
  file?: string;
}

export interface ProgressRec {
  dav: string; season: number; ep: number; pos: number; dur: number; ts: string; file: string;
}

/** 播放进度：history 表，同一 dav 只保留最新一条。 */
export function writeProgress(p: ProgressInput): ProgressRec {
  const d = String(p?.dav || '').trim();
  if (!d) throw new Error('dav required');
  const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  // ts 统一存成字符串：SQLite 的 TEXT 列遇到数字会写成 "1762400000000.0"，快照里就带小数点
  const ts = p.ts == null || p.ts === '' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : String(p.ts);
  const rec: ProgressRec = {
    dav: d,
    season: num(p.season ?? 0),
    ep: num(p.ep ?? 0),
    pos: num(p.pos ?? 0),
    dur: num(p.dur ?? 0),
    ts,
    file: String(p.file ?? ''),
  };
  return critical(() => {
    const db = getDb();
    db.prepare(`INSERT INTO history (dav,season,ep,pos,dur,ts,file) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(dav) DO UPDATE SET season=excluded.season, ep=excluded.ep, pos=excluded.pos,
        dur=excluded.dur, ts=excluded.ts, file=excluded.file`)
      .run(d, rec.season, rec.ep, rec.pos, rec.dur, rec.ts, rec.file);
    runExport();
    assertField('hist.json', (v) => {
      const hit = (v as any[]).find((x) => String(x?.dav ?? '') === d);
      return !!hit && Number(hit.pos) === rec.pos && String(hit.ts) === String(rec.ts);
    }, 'pos/ts');
    return rec;
  });
}

// ————————————————————————————————————————————————
// D 批：目录改名（refresh 的「新目录就位 → 删旧 → 改索引 → 迁 key」）
// 索引 index.json 与旧版 overrides 在技能目录（不在 data/），同样必须走这里写。
// ————————————————————————————————————————————————

/** 技能目录（index.json 与 overrides 镜像的落点）。函数式解析，便于测试切换。 */
export function skillDir(): string {
  return process.env.SKILL_DIR || dataDir();
}

/** 片单索引文件（标题 → DavPath 的唯一事实来源）。 */
export function indexPath(): string {
  return process.env.DSH_INDEX || path.join(skillDir(), 'index.json');
}

/**
 * overrides 的镜像落点。
 *
 * `data/overrides.json` 是**唯一事实来源**，这里只是给技能目录里的旧工具
 * （`openlist/_tools/meta_status.mjs` 等）留的只读副本；同步方向永远是
 * data → 技能目录，任何写操作都不允许只写这一份。
 */
export function skillOverridesPath(): string {
  return path.join(skillDir(), 'overrides.json');
}

/** 数据目录里的 overrides（唯一事实来源）。 */
export function overridesPath(): string {
  return fileOf('overrides.json');
}

/** 把 overrides 的文本原样镜像到技能目录（字节一致，便于 diff）。 */
function mirrorOverrides(text: string): void {
  const f = skillOverridesPath();
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.mirror.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, f);
  } catch (e: any) {
    // 镜像失败不影响主数据；下次写会重新同步
    console.error('[store] mirror overrides', String(e?.message || e));
  }
}

/** 旧版 PS 侧的播放历史（openlist/history.json），存在才跟着迁 key。 */
function legacyHistPath(): string {
  return process.env.DSH_LEGACY_HIST || 'D:/Others/AI-Skills/openlist/history.json';
}

function readAbs(file: string, dflt: any): any {
  if (!fs.existsSync(file)) return dflt;
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!txt.trim()) return dflt;
  try {
    return JSON.parse(txt);
  } catch {
    return dflt;
  }
}

/** 绝对路径版原子写：tmp → 自校验 → rename → 复读校验。 */
function writeAbs(file: string, value: any): void {
  // 落盘细节（tmp / rename / 回读校验）统一在 db/atomic.ts
  writeJson(file, value, true);
  // 绝对路径写有时也落在 data/overrides.json 上（remapDav 的 key 搬家），同样要镜像
  if (path.resolve(file) === path.resolve(overridesPath())) mirrorOverrides(JSON.stringify(value, null, 1));
}

export interface IndexEntry {
  DavPath?: string;
  Title?: string;
  NetdiskName?: string;
  Updated?: string;
  SizeGB?: number;
  [k: string]: any;
}

/** 只读：片单索引（找不到文件返回空数组）。 */
export function readIndex(): IndexEntry[] {
  const v = readAbs(indexPath(), []);
  return Array.isArray(v) ? v : [];
}

export interface AddIndexOut {
  ok: boolean;
  added: boolean;
  dav: string;
  title: string;
  err?: string;
}

/**
 * 新增一条索引（「获取资源」把新片转存进网盘后用）。
 *
 * 幂等：DavPath 已存在或同名条目已存在时只更新 SizeGB/Updated，不重复追加。
 * 索引是权威层（在技能目录），这里和 moveIndexEntry 一样直接改它。
 */
export function addIndexEntry(input: {
  dav: string;
  title: string;
  sizeGB?: number;
  source?: string;
}): AddIndexOut {
  const dav = String(input.dav || '').trim();
  const title = String(input.title || '').trim();
  if (!dav || !title) return { ok: false, added: false, dav, title, err: '缺 dav 或 title' };
  const list = readIndex();
  const hit = list.find((e) => String(e.DavPath || '') === dav) || list.find((e) => String(e.Title || '') === title);
  const sizeGB = Number(input.sizeGB || 0);
  if (hit) {
    hit.DavPath = dav;
    if (sizeGB > 0) hit.SizeGB = Number(sizeGB.toFixed(2));
    if (input.source === 'fetch') hit.Source = 'fetch';
    hit.Updated = input.source === 'fetch' ? new Date().toISOString() : stamp();
    writeAbs(indexPath(), list);
    return { ok: true, added: false, dav, title };
  }
  list.push({
    DavPath: dav,
    Title: title,
    NetdiskName: dav.split('/').pop() || title,
    SizeGB: sizeGB > 0 ? Number(sizeGB.toFixed(2)) : 0,
    Source: input.source || 'fetch',
    Updated: input.source === 'fetch' ? new Date().toISOString() : stamp(),
  });
  writeAbs(indexPath(), list);
  return { ok: true, added: true, dav, title };
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export interface IndexMoveOut { ok: true; old: string; new: string; title: string }

/**
 * 索引改名：DavPath 换到新目录，保持标题不变（不新增条目）。
 * SizeGB 只在传了正数时覆盖（旧值保留），与旧 PS 行为一致。
 */
export function moveIndexEntry(
  oldDav: string,
  newDav: string,
  patch: { netdiskName?: string; sizeGB?: number; title?: string } = {},
): IndexMoveOut {
  const o = String(oldDav || '').trim();
  const n = String(newDav || '').trim();
  if (!o || !n) throw new Error('dav required');
  if (o === n) throw new Error('index: 新旧 dav 相同');
  return critical(() => {
    const list = readIndex();
    if (!list.length) throw new Error('index: 索引为空或不存在 ' + indexPath());
    const hit = list.find((e) => String(e?.DavPath ?? '') === o);
    if (!hit) throw new Error('index: 找不到 ' + o);
    const title = String(hit.Title ?? '');
    if (patch.title) hit.Title = patch.title;
    hit.DavPath = n;
    hit.NetdiskName = patch.netdiskName ?? n.replace(/^video\//, '');
    hit.Updated = stamp();
    if (Number(patch.sizeGB) > 0) hit.SizeGB = Number(patch.sizeGB);

    const before = fs.readFileSync(indexPath(), 'utf8');
    writeAbs(indexPath(), list);
    try {
      const back = readIndex().find((e) => String(e?.DavPath ?? '') === n);
      if (!back) throw new Error('store: 写后校验失败 index.json DavPath');
    } catch (e) {
      writeAbs(indexPath(), JSON.parse(before.replace(/^\uFEFF/, '')));
      throw e;
    }
    // overrides 的 key 搬家由 remapDav 在库里做（这里只管索引这一份外部文件）
    return { ok: true as const, old: o, new: n, title };
  });
}

export interface RemapOut { ok: true; old: string; new: string; files: string[]; missing: string[] }

/**
 * 目录换了以后，把库里以 dav 为 key 的记录整体搬到新 key，再导出快照：
 * titles / groups / files（p 换前缀）/ aliases / search_fts / history（file 换前缀）/ overrides；
 * 外加旧版 openlist/history.json（存在才动）。
 *
 * 全程一个事务，失败回滚，保证「失败保持原状」。
 */
export function remapDav(oldDav: string, newDav: string): RemapOut {
  const o = String(oldDav || '').trim();
  const n = String(newDav || '').trim();
  if (!o || !n) throw new Error('dav required');
  if (o === n) throw new Error('remap: 新旧 dav 相同');

  const prefixOld = o.replace(/\/+$/, '') + '/';
  const prefixNew = n.replace(/\/+$/, '') + '/';

  return critical(() => {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM titles WHERE dav = ?').get(o)) throw new Error('remap: 找不到 ' + o);

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE titles SET dav = ?, updated_at = ? WHERE dav = ?').run(n, nowIso(), o);
      db.prepare('UPDATE groups SET dav = ? WHERE dav = ?').run(n, o);
      db.prepare('UPDATE files SET dav = ? WHERE dav = ?').run(n, o);
      db.prepare('UPDATE files SET p = replace(p, ?, ?) WHERE dav = ?').run(prefixOld, prefixNew, n);
      db.prepare('UPDATE aliases SET dav = ? WHERE dav = ?').run(n, o);
      db.prepare('UPDATE search_fts SET dav = ? WHERE dav = ?').run(n, o);
      db.prepare("UPDATE history SET dav = ?, file = replace(file, ?, ?) WHERE dav = ?").run(n, prefixOld, prefixNew, o);
      db.prepare('UPDATE overrides SET dav = ? WHERE dav = ?').run(n, o);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    resetNetIndex();

    // 旧版 openlist/history.json：外部文件，尽力搬 key（失败不影响主流程）
    const legFile = legacyHistPath();
    try {
      if (fs.existsSync(legFile)) {
        const leg = readAbs(legFile, null);
        if (leg && typeof leg === 'object' && leg[o]) {
          const v = leg[o];
          if (v && typeof v === 'object') v.dav = n;
          delete leg[o];
          leg[n] = v;
          const sorted: Record<string, any> = {};
          for (const k of Object.keys(leg)) sorted[k] = leg[k];
          writeAbs(legFile, sorted);
        }
      }
    } catch (e: any) {
      console.error('[store] legacy history', String(e?.message || e));
    }

    runExport();

    // 以导出的快照为准回报搬了哪些
    const files: string[] = [];
    const missing: string[] = [];
    const mark = (name: string, ok: boolean) => { (ok ? files : missing).push(name); };
    try {
      const net = readJson('net.json', []);
      mark('net.json', Array.isArray(net) && net.some((x: any) => String(x?.dav ?? '') === n));
    } catch { missing.push('net.json'); }
    try {
      const ovr = readJson('overrides.json', {}) || {};
      mark('overrides.json', !!(ovr && typeof ovr === 'object' && ovr[n]));
    } catch { missing.push('overrides.json'); }
    try {
      const hist = readJson('hist.json', []);
      mark('hist.json', Array.isArray(hist) && hist.some((x: any) => String(x?.dav ?? '') === n));
    } catch { missing.push('hist.json'); }
    try {
      const intro = readJson('intro.json', {}) || {};
      mark('intro.json', !!(intro && typeof intro === 'object' && intro[n]));
    } catch { missing.push('intro.json'); }

    return { ok: true as const, old: o, new: n, files, missing };
  });
}
