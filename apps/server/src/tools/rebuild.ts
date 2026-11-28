/**
 * A3 数据重建：scan → enrich → validate → 导入/导出 → 报告
 * 用法：node --experimental-strip-types --no-warnings apps/server/src/tools/rebuild.ts [--skip-scan]
 *
 * 数据口径：`data/*.json`（index/overrides/fixes/meta_status/tvstatus）是**权威层**，
 * `dsh-movie.db` 是**派生库**。这个脚本负责「从 JSON + 网盘原始扫描重建派生库」这一件事：
 * scan 扫盘 → enrich 合并权威 JSON → validate → migrateFromJson（全量导入库）
 * → exportSnapshots（把库导出成快照），保证 JSON 与库同构。
 * 不要手工改库（下次 rebuild 会覆盖）；改数据走 /api（先写库、再自动回写快照），或改 JSON 后重跑本脚本。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR, ROOT } from './paths.ts';
const NODE = process.execPath;
// 数据目录与 tools/paths.ts 同口径：DSH_DATA_DIR / DSH_DATA 可覆盖，不设时仍是 ROOT/data。
const DATA = DATA_DIR;
const T0 = Date.now();

/** 分阶段耗时：22 分钟到底花在扫盘/合并/写库哪一段，看日志这一行就能定位。 */
const phases: Record<string, number> = {};
function phase<T>(name: string, fn: () => T): T {
  const t = Date.now();
  try {
    return fn();
  } finally {
    phases[name] = Date.now() - t;
  }
}

function run(script: string, args: string[] = []): void {
  const name = script.replace(/\.ts$/, '');
  const r = phase(name, () =>
    spawnSync(NODE, ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools', script), ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: 'inherit',
    }),
  );
  if (r.status !== 0) throw new Error(`${script} failed (${r.status})`);
}

function readJson<T>(f: string): T {
  return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')) as T;
}

type NetItem = { dav: string; title?: string; kind?: string; files?: unknown[]; movies?: unknown[]; specials?: unknown[] };

function validate(): { ok: boolean; errors: string[]; warnings: string[] } {
  const raw = readJson<NetItem[] | Record<string, NetItem>>('net.json');
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const errors: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let files = 0;
  for (const it of items) {
    if (!it.dav) errors.push('条目缺 dav');
    if (seen.has(it.dav)) errors.push(`dav 重复：${it.dav}`);
    seen.add(it.dav);
    if (!it.title) warnings.push(`缺片名：${it.dav}`);
    const n = (it.files?.length || 0) + (it.movies?.length || 0) + (it.specials?.length || 0);
    files += n;
    if (n === 0) errors.push(`没有文件：${it.dav}`);
  }
  if (!items.length) errors.push('net.json 为空');
  return { ok: errors.length === 0, errors, warnings };
}

const skipScan = process.argv.includes('--skip-scan');
if (!skipScan) run('scan-cli.ts');
run('enrich-cli.ts');

const v = phase('validate', validate);
const report: Record<string, any> = {
  at: new Date().toISOString(),
  ms: 0,
  ok: v.ok,
  errors: v.errors.slice(0, 50),
  warnings: v.warnings.slice(0, 50),
};
fs.writeFileSync(path.join(DATA, '_validate.json'), JSON.stringify(report, null, 2), 'utf8');
for (const e of v.errors.slice(0, 10)) console.error(`  ✗ ${e}`);
for (const w of v.warnings.slice(0, 10)) console.warn(`  ⚠ ${w}`);
if (!v.ok) {
  console.error(`[rebuild] 校验失败 ${v.errors.length} 项，未写库`);
  process.exit(1);
}

const { exportSnapshots, isEmptyDb, migrateFromJson, stats } = await import('../db/index.ts');
const boot = phase('is-empty', isEmptyDb);
const migrated = phase('migrate', () => migrateFromJson());
const exported = phase('export', () => exportSnapshots());
report.ms = Date.now() - T0;
report['mode'] = boot ? 'bootstrap' : 'reimport';
report['migrate'] = migrated as unknown as Record<string, unknown>;
report['export'] = exported as unknown as Record<string, unknown>;
report['stats'] = stats();
report['phases'] = phases;
fs.writeFileSync(path.join(DATA, '_validate.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(`[rebuild] OK ${JSON.stringify(exported)} 用时 ${((Date.now() - T0) / 1000).toFixed(1)}s`);
// 分阶段耗时（毫秒），用来判断慢在哪：scan 是网盘 WebDAV 往返，migrate/export 是本地 SQLite。
const breakdown = Object.entries(phases)
  .sort((a, b) => b[1] - a[1])
  .map(([k, v]) => `${k}=${(v / 1000).toFixed(1)}s`)
  .join(' ');
console.log(`[rebuild] 阶段 ${breakdown}`);
