import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendJsonl,
  readJsonSafe,
  updateJson,
  writeAtomic,
  writeJson,
  writeText,
} from '../db/atomic.ts';

let dir = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('db/atomic', () => {
  it('writeJson 落盘可回读，且不留 tmp', () => {
    const f = path.join(dir, 'a.json');
    writeJson(f, { x: 1, y: '中' });
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ x: 1, y: '中' });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('pretty 用 1 空格缩进（与 data/ 现有文件一致），且自动建目录', () => {
    const f = path.join(dir, 'nested/deep/b.json');
    writeJson(f, { a: 1 }, true);
    expect(fs.readFileSync(f, 'utf8')).toBe('{\n "a": 1\n}');
  });

  it('readJsonSafe 容忍 BOM / 空文件 / 坏 JSON / 文件不存在', () => {
    const f = path.join(dir, 'c.json');
    fs.writeFileSync(f, '\uFEFF{"ok":true}', 'utf8');
    expect(readJsonSafe(f, null)).toEqual({ ok: true });
    fs.writeFileSync(f, '', 'utf8');
    expect(readJsonSafe(f, 'dflt')).toBe('dflt');
    fs.writeFileSync(f, '{oops', 'utf8');
    expect(readJsonSafe(f, 'dflt')).toBe('dflt');
    expect(readJsonSafe(path.join(dir, 'nope.json'), 'dflt')).toBe('dflt');
  });

  it('updateJson：fn 抛错时文件保持原样（不会写半截）', () => {
    const f = path.join(dir, 'd.json');
    writeJson(f, { n: 1 });
    expect(() => updateJson(f, { n: 0 }, () => { throw new Error('boom'); })).toThrow('boom');
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ n: 1 });
    expect(updateJson(f, { n: 0 }, (cur) => ({ n: cur.n + 1 }))).toEqual({ n: 2 });
  });

  it('writeText 把 CRLF 归一成 LF', () => {
    const f = path.join(dir, 'e.jsonl');
    writeText(f, 'a\r\nb\r\n');
    expect(fs.readFileSync(f, 'utf8')).toBe('a\nb\n');
  });

  it('verify 会回读校验：非法 JSON 直接抛（且清掉 tmp）', () => {
    const f = path.join(dir, 'h.json');
    expect(() => writeAtomic(f, 'not json')).toThrow();
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    // 关掉校验就不再 parse
    expect(() => writeAtomic(f, 'not json', false)).not.toThrow();
    expect(fs.readFileSync(f, 'utf8')).toBe('not json');
  });

  it('appendJsonl 追加一行一条', () => {
    const f = path.join(dir, 'ev.jsonl');
    appendJsonl(f, { a: 1 });
    appendJsonl(f, { a: 2 });
    expect(fs.readFileSync(f, 'utf8')).toBe('{"a":1}\n{"a":2}\n');
  });
});

/**
 * 源码守卫：落盘必须走 db/atomic.ts。
 * 新加一个直接 writeFileSync 的文件时这条会红，请改用 writeJson/writeText，
 * 或者把「为什么必须直写」写进下面的白名单注释。
 */
const ALLOWED = new Set([
  'db/atomic.ts', // 原语本身
  'db/index.ts', // 库文件与 _reconcile 诊断产物（二进制/非 JSON 快照）
  'db/store.ts', // 镜像文件（overrides 同步写，已走 writeAbs）
  'db/consistency.ts', // 写 .write-pending.json 标记（一次 create/unlink，不走 JSON 渲染）
  'routes/img.ts', // 二进制封面缓存
  'auth.ts', // 凭据/token 文件
  'tmdb.ts', // TMDB 查询缓存
  'tools/transfer-cli.ts', // TRANSFER_OUT 跨进程通信文件
  'tools/transfer/cand-cache.ts', // 候选缓存（自带 tmp+rename）
  'tools/transfer/cookie.ts', // ego 登录态文件
  'tools/transfer/site.ts', // ego 脚本与截图产物
  'tools/fix-data-cli.ts', // TMDB 查询缓存（逐条 dump）
  'tools/rebuild.ts', // _validate.json 诊断产物
  'tools/intro-cli.ts', // 片头缓存原始探测结果
  'tools/refresh/openlist.ts', // OpenList token 文件
  'tools/refresh/state.ts', // 换片日志追加
  'tools/play/resolve.ts', // 播放缓存
  'tools/play/start.ts', // mpv 启动用的临时文件
]);

describe('源码守卫', () => {
  it('writeFileSync 只出现在白名单文件里', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === '__tests__' || ent.name === 'node_modules') continue;
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) { walk(p); continue; }
        if (!ent.name.endsWith('.ts')) continue;
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (ALLOWED.has(rel)) continue;
        if (fs.readFileSync(p, 'utf8').includes('writeFileSync')) offenders.push(rel);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
