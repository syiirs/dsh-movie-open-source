/**
 * SQLite 派生库：连接/建表在 core.ts，只读查询在 queries.ts。
 * 本文件只留**写路径**（迁移、删除、元信息、快照导出），并 re-export 两者，
 * 这样 routes/ 与 tools/ 里既有的 from '../db/index.ts' 引用都不用改。
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb, DATA_DIR, DB_PATH, ROOT, resetNetIndex, netDavFor, aliasesOf } from './core.ts';
import { stats } from './queries.ts';
import { epOf as epFromName } from '../tools/group.ts';

export { ROOT, DATA_DIR, DB_PATH, SCHEMA, getDb, normKey, aliasesOf, resetNetIndex, netDavFor, netLinkFor } from './core.ts';
export { queryList, queryDetail, queryAllDetail, searchAll, stats, variantLabelOf, netRecommendations } from './queries.ts';
export type { ListQuery } from './queries.ts';

/**
 * B2：delete all_items rows that upstream no longer has (merge-all --prune)。
 * 按 id 删，id 缺失时回退 title+year；有实际删除时自动 exportSnapshots()。返回删掉的书名。
 */
export function pruneAllItems(list: Array<{ id?: string; title?: string; year?: string | number }>): string[] {
  const db = getDb();
  const byId = db.prepare('DELETE FROM all_items WHERE id = ?');
  const byTitle = db.prepare("DELETE FROM all_items WHERE title = ? AND CAST(COALESCE(year,'') AS TEXT) = ?");
  const gone: string[] = [];
  db.exec('BEGIN');
  try {
    for (const it of list) {
      let n = 0;
      if (it.id) n = Number(byId.run(String(it.id)).changes) || 0;
      if (!n && it.title) n = Number(byTitle.run(String(it.title), String(it.year ?? '')).changes) || 0;
      if (n) gone.push(String(it.title ?? it.id));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  resetNetIndex();
  if (gone.length) exportSnapshots();
  return gone;
}

/**
 * B4：把 data/probe.json 里某条目的 ffprobe 结果写回 files.probe。
 * probe-cli 只产 JSON，这里立刻落库，免得等下一次 rebuild 才有画质真值。
 */
export function applyProbes(dav: string): number {
  const db = getDb();
  let probes: Record<string, any> = {};
  try {
    probes = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'probe.json'), 'utf8'));
  } catch {
    return 0;
  }
  const rows = db.prepare('SELECT fid, p FROM files WHERE dav = ?').all(dav) as any[];
  const upd = db.prepare('UPDATE files SET probe = ? WHERE fid = ?');
  let n = 0;
  for (const r of rows) {
    const pr = r.p ? probes[String(r.p)] : null;
    if (!pr) continue;
    upd.run(JSON.stringify(pr), r.fid);
    n++;
  }
  if (n) resetNetIndex();
  return n;
}


// —— 单条迁移与全量迁移共用的逐条插入逻辑 ——
const asText = (v: any) => (Array.isArray(v) ? v.filter(Boolean).join(' / ') : v == null ? null : String(v));
const gJson = (g: any) => JSON.stringify(Array.isArray(g) ? g : (g ? [String(g)] : []));

// 这两条判定全量/单条迁移都要用，提到模块级
const seasonDirRe = /(第\s*[0-9零一二三四五六七八九十]+\s*季)|(season\s*\d+)|(S\d{2}\b)/i;
const hasSeasonDirs = (files: any[]) => files.some((f) => seasonDirRe.test(String(f?.path || f?.p || '')));
const distinctEps = (files: any[]) => new Set(files.map((f) => f?.ep).filter((x) => x != null)).size;

export interface MigSources { meta: any; ovr: any; fixes: any; probes: any; intros: any }
interface MigCtx extends MigSources { insT: any; insG: any; insF: any; insA: any; insFts: any }

function makeCtx(db: any, src: MigSources): MigCtx {
  return {
    ...src,
    insT: db.prepare(`INSERT OR REPLACE INTO titles
      (dav,id,title,title_orig,kind,year,region,score,cover,backdrop,overview,runtime,director,cast,lang,released,votes,imdb,imdb_score,imdb_votes,tags,genres,status,tv_status,ep_total,total_seasons,movie_count,col_total,pop,broken,size_gb,updated_at,intro_start,intro_end,total_units,netdisk,dbid,seasons,ep_count,intro)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insG: db.prepare('INSERT INTO groups (dav,type,no,sea,label,year,cover,cnt,size_gb,guess,interp) VALUES (?,?,?,?,?,?,?,?,?,?,?)'),
    insF: db.prepare('INSERT INTO files (dav,n,s,ep,sea,p,probe) VALUES (?,?,?,?,?,?,?)'),
    insA: db.prepare('INSERT OR IGNORE INTO aliases (dav,alias,src) VALUES (?,?,?)'),
    insFts: db.prepare('INSERT INTO search_fts (dav,txt) VALUES (?,?)'),
  };
}

/** 把一条网盘条目写入 titles/groups/files/aliases/search_fts。 */
export function insertNetItem(ctx: MigCtx, it: any) {
      const dav = String(it.dav || it.id || '');
      if (!dav) return;
      const m = (ctx.meta as any)[dav] || {};
      const ov = (ctx.ovr as any)[dav] || {};
      const fx = (ctx.fixes as any)[dav] || {};
      const filesArr = (it.files || []) as any[];
      const ovKind = String(ov.kind || '').toLowerCase();
      let kind = fx.kind || (ovKind === 'series' ? '剧集' : ovKind === 'movies' || ovKind === 'movie' ? '电影' : it.kind) || null;
      if (!fx.kind && !ovKind && !kind && filesArr.length && hasSeasonDirs(filesArr)) kind = '剧集';
      if (!fx.kind && !ovKind && kind === '电影' && hasSeasonDirs(filesArr)) kind = '剧集';
      const status = fx.status || it.status || m.status || null;
      const isSeries = /剧集|动漫|综艺/.test(String(kind || ''));
      const epTotal = fx.epTotal ?? (Number(it.epTotal) > 0
        ? Number(it.epTotal)
        : (isSeries ? (Math.max(Number(m.eps) || 0, distinctEps(filesArr)) || null) : null));
      const totalSeasons = fx.totalSeasons ?? (it.totalSeasons ?? (Number(m.tseasons) > 0 ? Number(m.tseasons) : null));
      ctx.insT.run(
        dav, it.id != null && String(it.id) !== dav ? String(it.id) : null,
        it.title ?? '', it.titleOrig ?? it.title_orig ?? null, kind,
        it.year ? Number(it.year) : null, it.region ?? null, it.score != null ? Number(it.score) : null,
        it.cover ?? null, it.backdrop ?? null, it.overview ?? null,
        it.runtime != null ? Number(it.runtime) : null, asText(it.director), asText(it.cast),
        it.lang ?? null, it.released ?? null, it.votes != null ? Number(it.votes) : null,
        it.imdb ?? null, it.imdbScore != null ? Number(it.imdbScore) : null,
        it.imdbVotes != null ? Number(it.imdbVotes) : null,
        JSON.stringify(Array.isArray(it.tags) ? it.tags : []), gJson(it.genres), status,
        it.tvStatus ?? null, epTotal,
        totalSeasons,
        it.movieCount != null ? Number(it.movieCount) : null, it.colTotal != null ? Number(it.colTotal) : null,
        it.pop != null ? Number(it.pop) : null, it.broken ?? null,
        it.sizeGB != null ? Number(it.sizeGB) : null, it.updatedAt ?? it.updated ?? null,
        (ctx.intros as any)[dav]?.start != null ? Number((ctx.intros as any)[dav].start) : null,
        (ctx.intros as any)[dav]?.intro != null ? Number((ctx.intros as any)[dav].intro) : null,
        Number(ov?.total) > 0 ? Number(ov.total) : null,
        it.netdisk ?? null,
        it.dbid != null && String(it.dbid) !== '' ? String(it.dbid) : null,
        gJson(it.seasons ?? []),
        it.epCount != null ? Number(it.epCount) : null,
        it.intro ?? null,
      );
      for (const g of (it.groups || []) as any[]) {
        ctx.insG.run(dav, g.type ?? null, g.no ?? null, g.sea ?? null, g.label ?? null,
          g.year != null ? Number(g.year) : null, g.cover ?? null,
          g.count != null ? Number(g.count) : null, g.sizeGB != null ? Number(g.sizeGB) : null, g.guess ? 1 : 0,
          g.interp != null ? Number(g.interp) : ((ov?.parts || {})[`${g.type}:${g.no}`]?.interp ?? null));
      }
      // 按 groups 拆文件：剧集用 group.sea、电影「部」用 50+no；集号缺失时从文件名解析
      type FRec = { n: string | null; s: number | null; ep: number | null; sea: number | null; p: string | null };
      const frecs: FRec[] = [];
      const base = (x: string) => String(x).split(/[\\/]/).pop() || String(x);
      const epOf = (file: string): number | null => {
        const n = epFromName(base(file));
        return n > 0 && n < 1000 ? n : null;
      };
      // 分组通常存相对路径。只有旧数据只存文件名且在整包中唯一时，才可用文件名补全。
      const relative = (value: string) => {
        const normalized = value.replace(/\\/g, '/').replace(/^\/+/, '');
        return normalized.startsWith(dav + '/') ? normalized.slice(dav.length + 1) : normalized;
      };
      const fileMeta = new Map<string, any>();
      const fileNames = new Map<string, any>();
      for (const f of (it.files || []) as any[]) {
        const fp = typeof f === 'string' ? f : String(f?.path ?? f?.p ?? '');
        if (!fp) continue;
        const meta = typeof f === 'object' ? f : { path: fp };
        const name = base(fp);
        fileMeta.set(relative(fp), meta);
        fileNames.set(name, fileNames.has(name) ? null : meta);
      }
      for (const g of (it.groups || []) as any[]) {
        const isSeason = String(g.type || 'season') === 'season';
        const sea = isSeason ? Number(g.sea ?? 0) : 50 + Number(g.no ?? 1);
        for (const f of (g.files || []) as any[]) {
          const raw0 = typeof f === 'string' ? f : String(f?.path ?? f?.n ?? '');
          if (!raw0) continue;
          const name = base(raw0);
          const key = relative(raw0);
          const meta = fileMeta.get(key) ?? (!key.includes('/') ? fileNames.get(name) : null);
          const raw = meta?.path || meta?.p || raw0;
          const epv: number | null =
            meta?.ep != null && Number(meta.ep) > 0
              ? Number(meta.ep)
              : typeof f === 'object' && f?.ep != null && Number(f.ep) > 0
                ? Number(f.ep)
                : epOf(name);
          frecs.push({
            n: name,
            s: meta?.s != null ? Number(meta.s) : (typeof f === 'object' && f?.s != null ? Number(f.s) : null),
            ep: isSeason && epv != null && epv > 0 ? epv : null,
            sea,
            p: raw,
          });
        }
      }
      const groupFileCount = (it.groups || []).reduce(
        (s: number, g: any) => s + (Array.isArray(g?.files) ? g.files.length : 0),
        0,
      );
      const fileCount = Array.isArray(it.files) ? it.files.length : 0;
      if (groupFileCount !== fileCount) frecs.length = 0;
      if (!frecs.length) {
        for (const f of (it.files || []) as any[]) {
          const fp = typeof f === 'string' ? f : String(f?.path ?? f?.p ?? '');
          frecs.push({
            n: typeof f === 'string' ? (fp.split(/[\\/]/).pop() || fp) : String(f?.n ?? fp) || null,
            s: typeof f === 'object' && f?.s != null ? Number(f.s) : null,
            ep: Number(typeof f === 'object' ? f?.sea : 0) >= 50 ? null : (typeof f === 'object' && f?.ep != null && Number(f.ep) > 0 ? Number(f.ep) : epOf(fp)),
            sea: typeof f === 'object' && f?.sea != null ? Number(f.sea) : null,
            p: fp || null,
          });
        }
      }
      for (const f of frecs) {
        const pr = f.p ? (ctx.probes as any)[f.p] : null;
        ctx.insF.run(dav, f.n, f.s, f.ep, f.sea, f.p, pr ? JSON.stringify(pr) : null);
      }
      const ovAliases = Array.isArray((ctx.ovr as any)[dav]?.aliases)
        ? ((ctx.ovr as any)[dav].aliases as any[]).map(String).filter(Boolean)
        : [];
      const als = [...new Set([...aliasesOf(String(it.title || ''), String(it.titleOrig || it.title_orig || '')), ...ovAliases])];
      for (const a of als) ctx.insA.run(dav, a, 'title');
      ctx.insFts.run(dav, [it.title, ...als].filter(Boolean).join(' '));
}
function insertCatalogItems(db: ReturnType<typeof getDb>, items: Array<any>) {
  const insert = db.prepare(`INSERT OR REPLACE INTO all_items (id,title,kind,year,region,score,cover,backdrop,intro,ep_count,col_total,pop,genres) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const index = db.prepare('INSERT INTO search_fts_all (item_id,txt) VALUES (?,?)');
  for (const it of items) {
    const id = String(it.id || '');
    if (!id) continue;
    insert.run(id, it.title ?? '', it.kind ?? null, it.year ? Number(it.year) : null, it.region ?? null,
      it.score != null ? Number(it.score) : null, it.cover ?? null, it.backdrop ?? null, it.intro ?? null,
      it.epCount != null ? Number(it.epCount) : null, it.colTotal != null ? Number(it.colTotal) : null,
      it.pop != null ? Number(it.pop) : null, JSON.stringify(Array.isArray(it.genres) ? it.genres : []));
    index.run(id, String(it.title || ''));
  }
}

export function replaceCatalog(items: Array<any>, persist: () => void): void {
  const db = getDb();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM all_items; DELETE FROM search_fts_all');
    insertCatalogItems(db, items);
    persist();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  resetNetIndex();
}

/** Update only scanned entries, without writing playback history or overrides. */
export function updateScannedEntries(items: Array<{ dav: string }>, removed: string[], persist: () => void): void {
  const db = getDb();
  const sources = readMigSources(DATA_DIR);
  const ctx = makeCtx(db, sources);
  const remove = ['titles', 'groups', 'files', 'aliases', 'search_fts']
    .map(table => db.prepare(`DELETE FROM ${table} WHERE dav = ?`));
  db.exec('BEGIN');
  try {
    for (const dav of [...removed, ...items.map(item => item.dav)]) {
      for (const statement of remove) statement.run(dav);
    }
    for (const item of items) insertNetItem(ctx, item);
    persist();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  resetNetIndex();
}

/** 从 data/*.json 全量导入（幂等：先清空再插，单事务）。 */
export function migrateFromJson(dataDir = DATA_DIR) {
  const db = getDb();
  const read = (f: string) => {
    const abs = path.join(dataDir, f);
    if (!fs.existsSync(abs)) return null;
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  };
  const net = read('net.json') || [];
  const all = read('all.json') || [];
  const hist = read('hist.json') || {};
  // C 阶段兜底源：meta_status（status/ep_total/tseasons）、overrides（kind/parts）、fixes（人工修正）
  const meta = read('meta_status.json') || {};
  const ovr = read('overrides.json') || {};
  const fixes = read('fixes.json') || {};
  const probes = read('probe.json') || {};
  const intros = read('intro.json') || {};

  // 元信息语句与数据插入共用一个事务；不放进循环，全程只 prepare 一次。
  const insMeta = db.prepare('INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');

  db.exec('BEGIN');
  try {
    for (const t of ['titles', 'groups', 'files', 'all_items', 'aliases', 'history', 'overrides', 'search_fts', 'search_fts_all']) {
      db.exec(`DELETE FROM ${t}`);
    }
    const ctx = makeCtx(db, { meta, ovr, fixes, probes, intros });
    for (const it of net as any[]) insertNetItem(ctx, it);

    insertCatalogItems(db, all);

    const insH = db.prepare('INSERT OR REPLACE INTO history (dav,season,ep,pos,dur,ts,file) VALUES (?,?,?,?,?,?,?)');
    const histEntries: Array<[string, any]> = Array.isArray(hist)
      ? (hist as any[]).map((h) => [String(h?.dav ?? h?.id ?? ''), h] as [string, any])
      : Object.entries(hist as Record<string, any>);
    for (const [dav, h] of histEntries) {
      if (!dav) continue;
      insH.run(dav, h?.season ?? null, h?.ep ?? null, h?.pos != null ? Number(h.pos) : null,
        h?.dur != null ? Number(h.dur) : null, h?.ts ?? null, h?.file ?? null);
    }

    // overrides 表：queryDetail 仍从这里读，必须跟着 JSON 一起填
    const insOv = db.prepare('INSERT OR REPLACE INTO overrides (dav,json) VALUES (?,?)');
    for (const [dav, v] of Object.entries(ovr as Record<string, any>)) {
      if (!dav) continue;
      insOv.run(dav, JSON.stringify(v));
    }

    // 元数据补全：overrides 里的 kind/score/overview 直接写进 titles（查询层无需合并）
    const updOvr = db.prepare('UPDATE titles SET kind=COALESCE(?, kind), score=COALESCE(?, score), overview=COALESCE(?, overview) WHERE dav=?');
    for (const [dav, v] of Object.entries(ovr as Record<string, any>)) {
      if (!dav || !v) continue;
      const sc = v.score != null ? Number(v.score) : (v.imdbScore != null ? Number(v.imdbScore) : null);
      const kk = v.kind === '电影' || v.kind === '剧集' ? v.kind : null;
      updOvr.run(kk, Number.isFinite(sc as number) ? sc : null, v.overview ? String(v.overview) : null, dav);
    }

    // 记录 bootstrap 元信息：以后 rebuild 看到 titles 非空就以库为准，不再从 JSON 覆盖。
    // 放进同一事务：数据与「库为准」标记一起生效/一起回滚，也省掉提交后再开 3 次隐式事务。
    insMeta.run('schema_version', String(SNAPSHOT_VERSION));
    insMeta.run('authoritative', 'db');
    insMeta.run('bootstrapped_at', new Date().toISOString());

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  resetNetIndex();
  return stats();
}

function readDataJson(dataDir: string, f: string) {
  const abs = path.join(dataDir, f);
  if (!fs.existsSync(abs)) return null;
  try { return JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { return null; }
}

/** 单条迁移用到的 5 个 JSON 源。 */
function readMigSources(dataDir: string): MigSources {
  return {
    meta: readDataJson(dataDir, 'meta_status.json') || {},
    ovr: readDataJson(dataDir, 'overrides.json') || {},
    fixes: readDataJson(dataDir, 'fixes.json') || {},
    probes: readDataJson(dataDir, 'probe.json') || {},
    intros: readDataJson(dataDir, 'intro.json') || {},
  };
}

/**
 * 只重算一条 dav（写 JSON 之后的增量同步）。
 * net.json 里没有这条时不动它的片库数据（避免把库里已有的行删没了），
 * 但 history 始终按 hist.json 对齐。
 */
export function migrateDavFromJson(dav: string, dataDir = DATA_DIR) {
  const db = getDb();
  const d = String(dav || '').trim();
  if (!d) throw new Error('dav required');
  const net = (readDataJson(dataDir, 'net.json') || []) as any[];
  const it = (Array.isArray(net) ? net : []).find((x) => String(x?.dav ?? x?.id ?? '') === d);
  const hist = readDataJson(dataDir, 'hist.json') || {};

  db.exec('BEGIN');
  try {
    if (it) {
      const sources = readMigSources(dataDir);
      for (const t of ['titles', 'groups', 'files', 'aliases', 'search_fts']) {
        db.prepare(`DELETE FROM ${t} WHERE dav = ?`).run(d);
      }
      insertNetItem(makeCtx(db, sources), it);
      if (Object.hasOwn(sources.ovr, d)) {
        db.prepare('INSERT OR REPLACE INTO overrides (dav,json) VALUES (?,?)').run(d, JSON.stringify(sources.ovr[d]));
      } else {
        db.prepare('DELETE FROM overrides WHERE dav = ?').run(d);
      }
    }
    const entries: Array<[string, any]> = Array.isArray(hist)
      ? (hist as any[]).map((h) => [String(h?.dav ?? h?.id ?? ''), h] as [string, any])
      : Object.entries(hist as Record<string, any>);
    const hit = entries.find(([k]) => k === d);
    db.prepare('DELETE FROM history WHERE dav = ?').run(d);
    if (hit) {
      const h = hit[1];
      db.prepare('INSERT OR REPLACE INTO history (dav,season,ep,pos,dur,ts,file) VALUES (?,?,?,?,?,?,?)')
        .run(d, h?.season ?? null, h?.ep ?? null, h?.pos != null ? Number(h.pos) : null,
          h?.dur != null ? Number(h.dur) : null, h?.ts ?? null, h?.file ?? null);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  resetNetIndex();
  return it ? db.prepare('SELECT * FROM titles WHERE dav = ?').get(d) : null;
}

/** 删掉一条 dav 在库里的全部派生行（目录已被删除/改名后调用）。 */
export function removeDav(dav: string): number {
  const db = getDb();
  const d = String(dav || '').trim();
  if (!d) throw new Error('dav required');
  db.exec('BEGIN');
  try {
    for (const t of ['titles', 'groups', 'files', 'aliases', 'search_fts']) {
      db.prepare(`DELETE FROM ${t} WHERE dav = ?`).run(d);
    }
    db.prepare('DELETE FROM history WHERE dav = ?').run(d);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  resetNetIndex();
  return 1;
}

/** 最近播放：history 表 + titles 标题。 */export function recentHistory(limit = 12) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT h.dav, h.season, h.ep, h.pos, h.dur, h.ts, h.file, t.title, t.cover, t.kind, t.year
    FROM history h LEFT JOIN titles t ON t.dav = h.dav
    ORDER BY h.ts DESC LIMIT ?
  `).all(limit) as any[];
  return rows.map((r) => ({
    dav: r.dav, title: r.title || r.dav, cover: r.cover, kind: r.kind, year: r.year,
    season: r.season ?? 0, ep: r.ep ?? 0, pos: r.pos ?? 0, dur: r.dur ?? 0, ts: r.ts, file: r.file || '',
  }));
}

// ————————————————————————————————————————————————
// B 批：库是唯一事实来源，data/*.json 降级为「快照」（由库导出，供人工 diff / 旧工具读取）
// ————————————————————————————————————————————————

export const SNAPSHOT_VERSION = 2;

export function getMeta(k: string): string | null {
  const db = getDb();
  const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k);
  return r ? String(r.v) : null;
}

export function setMeta(k: string, v: string): void {
  getDb().prepare('INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
}

export function metaAll(): Record<string, string> {
  const db = getDb();
  const out: Record<string, string> = {};
  for (const r of db.prepare('SELECT k,v FROM meta').all() as any[]) out[String(r.k)] = String(r.v);
  return out;
}

/** 库是否已有数据（bootstrap 判定）。 */
export function isEmptyDb(): boolean {
  const db = getDb();
  return Number(db.prepare('SELECT COUNT(*) c FROM titles').get()?.c || 0) === 0;
}

const parseJson = (s: any, dflt: any) => {
  if (s == null) return dflt;
  try { return JSON.parse(String(s)); } catch { return dflt; }
};

/** 库里 director/cast 是 `A / B` 文本，导出时还原成数组。 */
const splitText = (s: any) => (s == null || s === '' ? undefined : String(s).split(' / ').filter(Boolean));

/**
 * 从库里把一条网盘片还原成 net.json 的条目形状（titles 行 + 该 dav 的 groups/files 行）。
 * 抽成纯函数，单条(netItemOf)与全量(netItemsFromDb)共用，导出结果逐字段一致。
 */
function netItemFromRows(t: any, gs: any[], fs_: any[]) {
  // files 按 sea 预分桶：原来每个 group 都 filter 一遍全表，组多时是 O(组数×文件数)
  const bySea = new Map<number, any[]>();
  for (const f of fs_) {
    const k = Number(f.sea);
    const bucket = bySea.get(k);
    if (bucket) bucket.push(f);
    else bySea.set(k, [f]);
  }
  const groups = gs.map((g) => {
    const isSeason = String(g.type || 'season') === 'season';
    const sea = isSeason ? Number(g.sea ?? 0) : 50 + Number(g.no ?? 1);
    // 与原 filter(Number(f.sea) === sea) 对齐：sea 为 NaN 时永不相等
    const mine = Number.isNaN(sea) ? [] : (bySea.get(sea) || []);
    return {
      type: g.type, no: g.no, sea: g.sea, label: g.label, year: g.year, cover: g.cover,
      count: g.cnt, sizeGB: g.size_gb, guess: g.guess ? true : undefined,
      interp: g.interp == null ? undefined : Number(g.interp),
      files: mine.map((f) => ({ n: f.n, path: f.p, ep: f.ep, s: f.s })),
    };
  });
  const files = fs_.map((f) => ({ n: f.n, path: f.p, ep: f.ep, sea: f.sea, s: f.s }));
  return {
    id: t.id || t.dav, dav: t.dav, title: t.title, titleOrig: t.title_orig ?? undefined,
    kind: t.kind, year: t.year, region: t.region, score: t.score, cover: t.cover,
    backdrop: t.backdrop, overview: t.overview, runtime: t.runtime,
    director: splitText(t.director), cast: splitText(t.cast), lang: t.lang, released: t.released,
    imdb: t.imdb, imdbScore: t.imdb_score, imdbVotes: t.imdb_votes,
    tags: parseJson(t.tags, []), genres: parseJson(t.genres, []),
    seasons: parseJson(t.seasons, []), netdisk: t.netdisk ?? undefined,
    dbid: t.dbid ?? undefined, epCount: t.ep_count ?? undefined, intro: t.intro ?? undefined,
    status: t.status, tvStatus: t.tv_status, epTotal: t.ep_total, totalSeasons: t.total_seasons,
    movieCount: t.movie_count, colTotal: t.col_total, pop: t.pop, broken: t.broken ?? undefined,
    sizeGB: t.size_gb, updatedAt: t.updated_at, groups, files,
  };
}

/** 从库里把一条网盘片还原成 net.json 的条目形状。 */
export function netItemOf(dav: string) {
  const db = getDb();
  const t = db.prepare('SELECT * FROM titles WHERE dav = ?').get(dav);
  if (!t) return null;
  const gs = db.prepare('SELECT * FROM groups WHERE dav = ? ORDER BY gid').all(dav) as any[];
  const fs_ = db.prepare('SELECT * FROM files WHERE dav = ? ORDER BY fid').all(dav) as any[];
  return netItemFromRows(t, gs, fs_);
}

/**
 * 全量导出：原来「每条 dav 三次 prepare+query + 每组 filter 一遍」，条目数一多就是 3N 次
 * prepare。这里改成 3 条整表查询 + 内存分组，prepare 数与条目数无关（O(1)），输出完全一致。
 */
export function netItemsFromDb() {
  const db = getDb();
  const titles = db.prepare('SELECT * FROM titles ORDER BY rowid').all() as any[];
  const bucket = new Map<string, { gs: any[]; fs: any[] }>();
  for (const t of titles) bucket.set(String(t.dav), { gs: [], fs: [] });
  for (const g of db.prepare('SELECT * FROM groups ORDER BY gid').all() as any[]) {
    bucket.get(String(g.dav))?.gs.push(g);
  }
  for (const f of db.prepare('SELECT * FROM files ORDER BY fid').all() as any[]) {
    bucket.get(String(f.dav))?.fs.push(f);
  }
  return titles.map((t) => {
    const b = bucket.get(String(t.dav))!;
    return netItemFromRows(t, b.gs, b.fs);
  });
}

function writeJsonAtomic(file: string, value: any): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const text = JSON.stringify(value, null, 1);
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    JSON.parse(fs.readFileSync(tmp, 'utf8'));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 已 rename */ }
    throw e;
  }
}

/**
 * 把库导出成 data/*.json 快照。
 *
 * 这些文件不再是人写入口：写入一律走库，这里只负责「把库的样子落成 JSON」，
 * 便于 git diff / 人工核对 / 旧脚本（enrich、mpvplay、resolve）读取。
 * 返回每个文件的条目数。
 */
export function exportSnapshots(dataDir = DATA_DIR): Record<string, number> {
  const db = getDb();
  const at = new Date().toISOString();

  const net = netItemsFromDb();
  writeJsonAtomic(path.join(dataDir, 'net.json'), net);

  const all = (db.prepare('SELECT * FROM all_items ORDER BY rowid').all() as any[]).map((r) => ({
    id: r.id, title: r.title, kind: r.kind, year: r.year, region: r.region, score: r.score,
    cover: r.cover, backdrop: r.backdrop, intro: r.intro, epCount: r.ep_count,
    colTotal: r.col_total, pop: r.pop, genres: parseJson(r.genres, []),
    regionRaw: r.region_raw ?? undefined,
  }));
  writeJsonAtomic(path.join(dataDir, 'all.json'), all);

  const hist = (db.prepare('SELECT * FROM history ORDER BY ts DESC').all() as any[]).map((r) => ({
    dav: r.dav, season: r.season ?? 0, ep: r.ep ?? 0, pos: r.pos ?? 0,
    dur: r.dur ?? 0, ts: r.ts, file: r.file || '',
  }));
  writeJsonAtomic(path.join(dataDir, 'hist.json'), hist);

  const intro: Record<string, any> = {};
  for (const r of db.prepare('SELECT dav,intro_start,intro_end,updated_at FROM titles WHERE intro_start IS NOT NULL').all() as any[]) {
    intro[String(r.dav)] = {
      start: Number(r.intro_start),
      intro: r.intro_end == null ? null : Number(r.intro_end),
      src: 'db',
      at: r.updated_at || undefined,
    };
  }
  writeJsonAtomic(path.join(dataDir, 'intro.json'), intro);

  const ovr: Record<string, any> = {};
  for (const r of db.prepare('SELECT dav,json FROM overrides ORDER BY dav').all() as any[]) {
    ovr[String(r.dav)] = parseJson(r.json, {});
  }
  writeJsonAtomic(path.join(dataDir, 'overrides.json'), ovr);

  setMeta('snapshot_version', String(SNAPSHOT_VERSION));
  setMeta('exported_at', at);
  return {
    net: net.length, all: all.length, hist: hist.length,
    intro: Object.keys(intro).length, overrides: Object.keys(ovr).length,
  };
}
