/**
 * 库初始化 / 快照导出。
 *
 * B 批起 SQLite 是唯一事实来源：
 * - 空库（首次部署 / 换机）：从 data/*.json 引导导入（bootstrap）；
 * - 已有数据：只把库导出成 data/*.json 快照，保证 JSON 与库一致。
 */
import { DB_PATH, exportSnapshots, getDb, isEmptyDb, migrateFromJson, stats } from './index.ts';

const t0 = Date.now();
try {
  const bootstrapOnly = process.argv.includes('--bootstrap-only');
  const boot = bootstrapOnly
    ? !getDb().prepare(`SELECT 1 AS found
        WHERE EXISTS (SELECT 1 FROM titles) OR EXISTS (SELECT 1 FROM all_items)
           OR EXISTS (SELECT 1 FROM history) OR EXISTS (SELECT 1 FROM overrides)`).get()
    : isEmptyDb();
  const out: Record<string, unknown> = boot
    ? { mode: 'bootstrap', ...migrateFromJson() }
    : bootstrapOnly ? { mode: 'unchanged' } : { mode: 'export', ...exportSnapshots() };
  console.log(JSON.stringify({ ok: true, db: DB_PATH, ms: Date.now() - t0, ...out, ...stats() }));
} catch (e: any) {
  console.error(JSON.stringify({ ok: false, error: String(e?.message || e) }));
  process.exit(1);
}
