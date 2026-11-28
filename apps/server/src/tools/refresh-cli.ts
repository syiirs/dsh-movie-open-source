/**
 * D 批 CLI：一键补全。
 *
 *   REFRESH_REQ='{"dav":"video/与神同行 全2部 …"}' node --experimental-strip-types apps/server/src/tools/refresh-cli.ts
 *   node … refresh-cli.ts "video/xxx" --dry-run
 *
 * 输出单行 JSON（{ok, stage, dav, newDav, files, sizeGB, err}），补全失败 exit 1。
 * 完整日志在 `openlist/refresh.log`。
 */
import path from 'node:path';
import { refresh } from './refresh.ts';
import { initEvents } from '../events.ts';
import { LOG_DIR } from './paths.ts';

initEvents(LOG_DIR);

function parseArgs(argv: string[]): { dav: string; dryRun: boolean; probe: boolean } {
  let dav = '';
  let dryRun = false;
  let probe = false;
  for (const a of argv) {
    if (a === '--dry-run' || a === '--dryrun') dryRun = true;
    else if (a === '--probe') probe = true;
    else if (!a.startsWith('--') && !dav) dav = a;
  }
  return { dav, dryRun, probe };
}

async function main(): Promise<void> {
  let req: { dav?: string; dryRun?: boolean; probe?: boolean; url?: string; pwd?: string } = {};
  const raw = process.env.REFRESH_REQ;
  if (raw) {
    try {
      req = JSON.parse(raw);
    } catch {
      console.log(JSON.stringify({ ok: false, stage: 'args', dav: '', err: 'REFRESH_REQ 不是合法 JSON' }));
      process.exitCode = 1;
      return;
    }
  } else {
    const a = parseArgs(process.argv.slice(2));
    req = { dav: a.dav, dryRun: a.dryRun, probe: a.probe };
  }
  const out = await refresh({
    dav: String(req.dav || ''),
    dryRun: !!req.dryRun,
    probe: !!req.probe,
    url: req.url ? String(req.url) : undefined,
    pwd: req.pwd ? String(req.pwd) : undefined,
  });
  console.log(JSON.stringify(out));
  process.exitCode = out.ok ? 0 : 1;
}

await main();
