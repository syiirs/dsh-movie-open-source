/**
 * 子 agent 用的快速自检闸门（不含 reconcile / migrate / rebuild）。
 *
 *   node scripts/check.mjs             # typecheck → vitest → build:web
 *   node scripts/check.mjs --skip-web  # 只跑 typecheck + vitest（更快）
 *
 * 完整五道闸门仍然只有主干跑：powershell -File scripts/build.ps1
 * 这里跳过 gate 2/3/4 里依赖真实 data\ 的部分——worktree 里没有真实数据。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const NODE =
  process.env.DSH_NODE ||
  (fs.existsSync('D:\\Others\\AI-Skills\\node\\node.exe') ? 'D:\\Others\\AI-Skills\\node\\node.exe' : process.execPath);
const skipWeb = process.argv.includes('--skip-web');

const steps = [
  { name: 'typecheck: shared', cmd: [NODE, 'node_modules/typescript/bin/tsc', '-p', 'packages/shared/tsconfig.json', '--noEmit'] },
  { name: 'typecheck: server', cmd: [NODE, 'node_modules/typescript/bin/tsc', '-p', 'apps/server/tsconfig.json', '--noEmit'] },
  { name: 'typecheck: web', cmd: [NODE, 'node_modules/vue-tsc/bin/vue-tsc.js', '-p', 'apps/web/tsconfig.json', '--noEmit'] },
  { name: 'vitest', cmd: [NODE, 'node_modules/vitest/vitest.mjs', 'run'] },
];
if (!skipWeb) {
  steps.push({ name: 'build:web', cmd: [NODE, path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build'], cwd: path.join(ROOT, 'apps/web') });
}

const t0 = Date.now();
for (const s of steps) {
  process.stdout.write(`== ${s.name} … `);
  const r = spawnSync(s.cmd[0], s.cmd.slice(1), { cwd: s.cwd || ROOT, stdio: 'pipe', encoding: 'utf8' });
  const ok = r.status === 0;
  console.log(ok ? 'OK' : 'FAIL');
  if (!ok) {
    const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-40).join('\n');
    console.error(`\n[${s.name}] 退出码 ${r.status}\n${tail}\n`);
    console.error('修好后重跑：node scripts/check.mjs');
    process.exit(1);
  }
}
console.log(`\n全部通过（${((Date.now() - t0) / 1000).toFixed(1)}s）。合并前请由统筹方在主干跑 scripts\\build.ps1 五道闸门。`);
