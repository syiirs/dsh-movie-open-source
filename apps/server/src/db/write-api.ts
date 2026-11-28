import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getDb, normKey } from './index.ts';
import * as store from './store.ts';
import { ROOT, dataFile } from '../tools/paths.ts';

/**
 * B4 写操作：进度、改名、评论。
 * A 阶段起：四个写接口统一走 store（data/*.json 是事实来源），落盘后立即单条 migrate 回库，
 * 返回值形状保持不变（前端依赖）。
 */

export type { ProgressInput } from './store.ts';

/** 播放进度回写：history 以 dav 为主键，后写覆盖先写。 */
export function writeProgress(p: store.ProgressInput) {
  const rec = store.writeProgress(p);
  store.flush(rec.dav);
  const row = getDb()
    .prepare('SELECT dav, season, ep, pos, dur, ts, file FROM history WHERE dav = ?')
    .get(rec.dav) as any;
  return row;
}

/** 改名：改 titles.title，并把新名登记到 aliases（旧名保留，便于继续命中）。 */
export function renameTitle(dav: string, title: string, titleOrig?: string, cover?: string) {
  const out = store.renameTitle(dav, title, titleOrig, cover);
  store.flush(out.dav);
  const row = getDb().prepare('SELECT dav, title FROM titles WHERE dav = ?').get(out.dav) as any;
  if (!row) throw new Error('title not found: ' + out.dav);
  return { dav: out.dav, title: String(row.title ?? ''), old: out.old };
}

export interface CommentInput {
  title: string;
  text: string;
  user?: string;
  score?: number;
}

/** 本地评论：按标题分组，倒序取。 */
export function listComments(title: string, limit = 50) {
  const db = getDb();
  const key = normKey(title);
  const rows = db.prepare(
    'SELECT id, title, text, user, score, ts FROM comments WHERE tkey = ? ORDER BY id DESC LIMIT ?',
  ).all(key, limit) as any[];
  return rows;
}

export function addComment(c: CommentInput) {
  const db = getDb();
  const title = String(c?.title || '').trim();
  const text = String(c?.text || '').trim();
  if (!title) throw new Error('title required');
  if (!text) throw new Error('text required');
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const info = db.prepare(
    'INSERT INTO comments (tkey, title, text, user, score, ts) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(normKey(title), title, text, c.user || '我', Number(c.score ?? 0) || 0, ts);
  return db.prepare('SELECT id, title, text, user, score, ts FROM comments WHERE id = ?').get(Number(info.lastInsertRowid)) as any;
}

/** 设置片头区间：写 data/intro.json（src:'manual' 覆盖自动检测），再同步该条到库 */
export function setIntro(dav: string, start: number, end: number) {
  const rec = store.setIntro(dav, start, end);
  store.flush(rec.dav);
  return getDb().prepare('SELECT dav, title, intro_start, intro_end FROM titles WHERE dav = ?').get(rec.dav);
}

/** 设置某一季/某一部的补帧偏好（0/1）；分组号用 type:no 作为键 */
export function setGroupInterp(dav: string, type: string, no: number, interp: 0 | 1) {
  const out = store.setGroupInterp(dav, type, no, interp);
  store.flush(out.dav);
  return out;
}

/** 自动检测片头：spawn intro-cli.ts --dav=…，完成后把结果写库 */
export function detectIntro(dav: string): Promise<any> {
  return new Promise((resolve) => {
    const script = path.join(ROOT, 'apps', 'server', 'src', 'tools', 'intro-cli.ts');
    const args = ['--experimental-strip-types', '--no-warnings', script, '--dav=' + dav];
    const p = spawn(process.execPath, args, { cwd: ROOT, windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 900_000);
    p.stdout.on('data', (c) => { out += String(c); });
    p.stderr.on('data', (c) => { out += String(c); });
    p.on('close', () => {
      clearTimeout(timer);
      let res: any = { ok: false, error: 'no result', log: out.slice(-800) };
      try {
        const file = dataFile('intro.json');
        const dbj = JSON.parse(fs.readFileSync(file, 'utf8'));
        const hit = dbj[dav];
        if (hit) {
          const db = getDb();
          db.prepare('UPDATE titles SET intro_start = ?, intro_end = ? WHERE dav = ?')
            .run(Number(hit.start) || 0, Number(hit.intro) || 0, dav);
          res = { ok: true, start: Number(hit.start) || 0, end: Number(hit.intro) || 0, reason: hit.reason || null, log: out.slice(-800) };
        }
      } catch (e: any) { res.error = String(e?.message || e); }
      resolve(res);
    });
  });
}
