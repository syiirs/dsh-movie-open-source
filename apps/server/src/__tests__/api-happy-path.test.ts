/**
 * 接口级 happy-path 回归：真起一个夹具服务，用 HTTP 打关键只读接口。
 *
 * 与其他单测的区别：这里不 import 路由、不 mock，只走真实 HTTP 与真实服务进程，
 * 断言状态码 + 响应结构，专门拦住「起得来但接口炸了」这类回归。
 *
 * 隔离措施：
 * - 数据目录 = fs.mkdtemp 的临时目录，只从 fixtures/data 复制 json；
 * - 先用 migrate-cli 在临时目录引导出派生库，再起服务（避免服务启动自愈路径读夹具失败）；
 * - 端口从 5400 起探测空闲，绝不碰 5288；
 * - TMDB/封面/日志/技能目录全部指向临时目录，测试不落任何写操作到仓库。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** apps/server/src/__tests__ → 仓库根 */
const REPO = path.resolve(HERE, '../../../..');
const FIXTURE_DATA = path.join(REPO, 'fixtures', 'data');
const FIXTURE_INDEX = path.join(REPO, 'fixtures', 'index.json');
const SERVER_ENTRY = path.join(REPO, 'apps', 'server', 'src', 'index.ts');
const MIGRATE_ENTRY = path.join(REPO, 'apps', 'server', 'src', 'db', 'migrate-cli.ts');
const NODE = process.execPath;

const MIXED_DAV = 'baidu/video/【夹具】混合目录 剧集+剧场版';

let tmpDir = '';
let serverProc: ChildProcess | null = null;
let base = '';
let serverLog = '';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 从 start 开始找一个 127.0.0.1 可监听的空闲端口。 */
async function pickFreePort(start: number): Promise<number> {
  for (let p = start; p < start + 50; p++) {
    if (await canListen(p)) return p;
  }
  throw new Error(`从 ${start} 起找不到空闲端口`);
}

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.unref();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

/** 夹具服务环境：所有可写路径都指向临时目录。 */
function fixtureEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DSH_DATA_DIR: tmpDir,
    // DSH_DATA 是测试历史别名，一并指过来，避免任何模块回落到仓库 data/
    DSH_DATA: tmpDir,
    DSH_DB: path.join(tmpDir, 'dsh-movie.db'),
    DSH_ROOT: REPO,
    DSH_INDEX: FIXTURE_INDEX,
    DSH_LOG_DIR: path.join(tmpDir, 'logs'),
    THUMBS_DIR: path.join(tmpDir, 'thumbs'),
    COVERS_DIR: path.join(tmpDir, 'covers'),
    SKILL_DIR: path.join(tmpDir, 'skill'),
    // 人员表不要打真网：没有 key 时 cast 路由会快速返回 failed=true，结果依然可断言
    TMDB_KEY: '',
    TMDB_KEY_FILE: path.join(tmpDir, 'no-tmdb-key.txt'),
  };
}

interface JsonRes {
  status: number;
  text: string;
  body: any;
}

async function getJson(p: string): Promise<JsonRes> {
  const r = await fetch(base + p);
  const text = await r.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* 非 JSON 时 body 留 null，断言消息里带原文 */
  }
  return { status: r.status, text, body };
}

/** 断言失败时把状态码 + 响应体带出来，方便定位。 */
function detailOf(r: JsonRes): string {
  return `HTTP ${r.status} body=${r.text.slice(0, 2000)}`;
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-api-happy-'));
  fs.mkdirSync(path.join(tmpDir, 'logs'), { recursive: true });

  // 只复制夹具 json，不把 DSH_DATA_DIR 指向 fixtures 本体
  for (const name of fs.readdirSync(FIXTURE_DATA)) {
    if (!name.endsWith('.json')) continue;
    fs.copyFileSync(path.join(FIXTURE_DATA, name), path.join(tmpDir, name));
  }

  const env = fixtureEnv();

  // 先在临时目录引导派生库：服务启动自愈目前会走 rebuild（读不到夹具 scan.json），
  // 这里用官方 migrate-cli 做同样的 JSON → DB 引导，保证服务起来就能读到 6 条网盘条目。
  const seed = spawnSync(NODE, ['--experimental-strip-types', '--no-warnings', MIGRATE_ENTRY], {
    cwd: REPO,
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (seed.status !== 0) {
    throw new Error(
      `夹具库初始化失败（exit ${seed.status}）：${String(seed.stderr || seed.stdout || '').slice(-2000)}`,
    );
  }

  const port = await pickFreePort(5400);
  base = `http://127.0.0.1:${port}`;
  serverProc = spawn(NODE, ['--experimental-strip-types', SERVER_ENTRY], {
    cwd: REPO,
    env: { ...env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverLog = '';
  serverProc.stdout?.on('data', (c: Buffer) => (serverLog += c.toString()));
  serverProc.stderr?.on('data', (c: Buffer) => (serverLog += c.toString()));

  // 轮询 /api/health 就绪，最多 15s
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (serverProc.exitCode !== null) {
      throw new Error(`夹具服务提前退出（exit ${serverProc.exitCode}）：\n${serverLog.slice(-2000)}`);
    }
    try {
      const r = await getJson('/api/health');
      if (r.status === 200 && r.body?.ok === true) return;
    } catch {
      /* 还没监听，继续等 */
    }
    await sleep(250);
  }
  throw new Error(`夹具服务 15s 内未就绪：\n${serverLog.slice(-2000)}`);
}, 30_000);

afterAll(async () => {
  const proc = serverProc;
  serverProc = null;
  if (proc && proc.exitCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* 已退出 */ }
        resolve();
      }, 5000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try { proc.kill(); } catch { /* 已退出 */ }
    });
  }
  // Windows 上句柄释放可能慢半拍，重试几次再放弃
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(200);
    }
  }
}, 20_000);

describe('接口 happy-path', () => {
  it('GET /api/health：ok 且 titles > 0', async () => {
    const r = await getJson('/api/health');
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(r.body?.counts?.titles, detailOf(r)).toBeGreaterThan(0);
  });

  it('GET /api/list?tab=net：total>=6，首条含 dav/title/kind', async () => {
    const r = await getJson('/api/list?tab=net');
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(r.body?.total, detailOf(r)).toBeGreaterThanOrEqual(6);

    const first = r.body?.items?.[0];
    expect(first, detailOf(r)).toBeTruthy();
    expect(typeof first.dav, detailOf(r)).toBe('string');
    expect(first.dav.length, detailOf(r)).toBeGreaterThan(0);
    expect(typeof first.title, detailOf(r)).toBe('string');
    expect(typeof first.kind, detailOf(r)).toBe('string');
  });

  it('GET /api/list?tab=all：total>=1', async () => {
    const r = await getJson('/api/list?tab=all');
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(r.body?.total, detailOf(r)).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(r.body?.items), detailOf(r)).toBe(true);
  });

  it('GET /api/search?q=星港：net/all 两个字段都在，net 命中星港来信', async () => {
    const r = await getJson('/api/search?q=' + encodeURIComponent('星港'));
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(Array.isArray(r.body?.net), detailOf(r)).toBe(true);
    expect(Array.isArray(r.body?.all), detailOf(r)).toBe(true);
    const titles = (r.body?.net || []).map((it: any) => String(it?.title || ''));
    expect(titles.some((t: string) => t.includes('星港')), detailOf(r)).toBe(true);
  });

  it('GET /api/detail/<混合目录>?scope=movie：标题=【夹具】剧场版、kind=电影', async () => {
    const r = await getJson(`/api/detail/${encodeURIComponent(MIXED_DAV)}?scope=movie`);
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);

    const item = r.body?.item;
    expect(item, detailOf(r)).toBeTruthy();
    expect(item.dav, detailOf(r)).toBe(MIXED_DAV);
    expect(item.title, detailOf(r)).toBe('【夹具】剧场版');
    expect(item.kind, detailOf(r)).toBe('电影');
    expect(item.scope, detailOf(r)).toBe('movie');
    expect(Array.isArray(item.groups), detailOf(r)).toBe(true);
  });

  it('GET /api/list?q=<坏 percent-encoding>：400 + field=q，不能 200 静默吞掉', async () => {
    const r = await getJson('/api/list?tab=net&q=%E0%A4%A');
    expect(r.status, detailOf(r)).toBe(400);
    expect(r.body?.ok, detailOf(r)).toBe(false);
    expect(r.body?.field, detailOf(r)).toBe('q');
  });

  it('GET /api/list?page=超大值：400 + field=page，不能 500（SQLite OFFSET 溢出）', async () => {
    const r = await getJson('/api/list?tab=net&page=999999999999999999999');
    expect(r.status, detailOf(r)).toBe(400);
    expect(r.body?.ok, detailOf(r)).toBe(false);
    expect(r.body?.field, detailOf(r)).toBe('page');
  });

  it('GET /api/cast?title=雨城往事：ok 且结构正确（items 可为空、failed 可为 true）', async () => {
    const r = await getJson('/api/cast?title=' + encodeURIComponent('雨城往事'));
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(Array.isArray(r.body?.items), detailOf(r)).toBe(true);
    expect(typeof r.body?.failed, detailOf(r)).toBe('boolean');
    expect(typeof r.body?.cached, detailOf(r)).toBe('boolean');
    for (const it of r.body?.items || []) {
      expect(typeof it?.name, detailOf(r)).toBe('string');
    }
  });

  it('GET /api/settings：fields 是数组且本机可读（数据目录指向临时目录）', async () => {
    const r = await getJson('/api/settings');
    expect(r.status, detailOf(r)).toBe(200);
    expect(r.body?.ok, detailOf(r)).toBe(true);
    expect(Array.isArray(r.body?.fields), detailOf(r)).toBe(true);
    expect(r.body.fields.length, detailOf(r)).toBeGreaterThan(0);
    for (const f of r.body.fields) {
      expect(typeof f?.key, detailOf(r)).toBe('string');
      expect(f, detailOf(r)).toHaveProperty('value');
    }

    const readOnly = Array.isArray(r.body?.readOnly) ? r.body.readOnly : [];
    const dataDirEntry = readOnly.find((x: any) => x?.key === 'dataDir');
    expect(dataDirEntry, detailOf(r)).toBeTruthy();
    expect(String(dataDirEntry.value).toLowerCase(), detailOf(r)).toBe(tmpDir.toLowerCase());
  });
});
