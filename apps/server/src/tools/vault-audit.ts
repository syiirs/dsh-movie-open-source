/**
 * 对账 CLI：把 index / net / overrides 三处漂移打出来。
 *
 *   node --experimental-strip-types apps/server/src/tools/vault-audit.ts [--strict]
 *
 * `--strict` 有漂移就退出码 1（给 CI/定时任务用）。
 */
import { auditVault } from '../vault.ts';

const d = auditVault();
const p = (k: string, n: number) => `  ${k}: ${n}`;
console.log('[vault] 三处来源');
console.log(p('index.json', d.counts.index));
console.log(p('net.json', d.counts.net));
console.log(p('overrides.json', d.counts.overrides));
console.log(p('合并后条目', d.counts.merged));

const sections: Array<[string, unknown[]]> = [
  ['索引有、扫盘没有（missingNet）', d.missingNet],
  ['扫盘有、索引没有（extraNet）', d.extraNet],
  ['overrides 指向已不存在的 dav', d.orphanOverrides],
  ['index 与 net 的体积不一致', d.sizeMismatch],
  ['net 缺 kind/year', d.missingFields],
];
const total = sections.reduce((n, [, v]) => n + v.length, 0);
for (const [name, list] of sections) {
  if (!list.length) continue;
  console.log(`[drift] ${name}：${list.length}`);
  for (const x of list.slice(0, 8)) console.log('   ', JSON.stringify(x));
  if (list.length > 8) console.log(`    …还有 ${list.length - 8} 条`);
}
console.log(total ? `[vault] 漂移 ${total} 项` : '[vault] 一致 ✓');
if (process.argv.includes('--strict') && total) process.exit(1);
