/**
 * 把另一个网盘挂载下的目录批量纳进片库（新增索引条目，结构交给 scan/enrich 补）。
 *
 *   node --experimental-strip-types apps/server/src/tools/import-mount.ts --mount=quark --path=影视资源 --dry
 *   node --experimental-strip-types apps/server/src/tools/import-mount.ts --mount=quark --path=影视资源 --apply
 *
 * 之后跑：scan-cli → enrich-cli → rebuild.ts（数据才会进库）。
 */
import { listDav } from './dav.ts';
import { addIndexEntry } from '../db/store.ts';
import { cleanTitle } from './play/clean.ts';
import { cloudLibrary } from './mount.ts';

const args = process.argv.slice(2);
const has = (k: string) => args.some((a) => a === `--${k}` || a.startsWith(`--${k}=`));
const val = (k: string, dflt: string) => {
  const hit = args.find((a) => a.startsWith(`--${k}=`));
  if (hit) return hit.slice(k.length + 3);
  const i = args.indexOf(`--${k}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};

const MOUNT = val('mount', 'quark').replace(/^\/+|\/+$/g, '');
const SUB = val('path', MOUNT === 'baidu' || MOUNT === 'quark' ? cloudLibrary(MOUNT) : '影视资源').replace(/^\/+|\/+$/g, '');
const APPLY = has('apply');
const ROOT_DAV = `${MOUNT}/${SUB}`;

const main = async () => {
  console.log(`[import] ${ROOT_DAV}  mode=${APPLY ? 'APPLY' : 'DRY'}`);
  let entries;
  try {
    entries = await listDav(ROOT_DAV);
  } catch (e) {
    console.error(`[import] 列目录失败：${String(e).slice(0, 200)}`);
    process.exit(1);
  }
  const dirs = entries.filter((e) => e.dir);
  const files = entries.filter((e) => !e.dir);
  console.log(`[import] 子目录 ${dirs.length} 个，散文件 ${files.length} 个`);

  if (!dirs.length && files.length) {
    console.log(`[import] 该目录是平铺文件，整目录作为一个条目：${ROOT_DAV}`);
    files.slice(0, 8).forEach((f) => console.log(`  - ${f.name}`));
  }

  const rows = dirs.length
    ? dirs.map((d) => {
        const name = d.name;
        const title = cleanTitle(name) || name;
        return { dav: `${ROOT_DAV}/${name}`, title };
      })
    : files.length
      ? [{ dav: ROOT_DAV, title: cleanTitle(SUB) || SUB }]
      : [];

  if (!APPLY) {
    rows.slice(0, 15).forEach((r) => console.log(`  · ${r.dav}  →  标题「${r.title}」`));
    if (rows.length > 15) console.log(`  … 还有 ${rows.length - 15} 个`);
    console.log('[import] dry-run 未写入；确认后加 --apply');
    return;
  }

  let added = 0;
  let skipped = 0;
  for (const r of rows) {
    const out = addIndexEntry({ dav: r.dav, title: r.title, source: MOUNT });
    if (out.ok && out.added) added++;
    else skipped++;
  }
  console.log(`[import] 新增 ${added} 条，已存在 ${skipped} 条`);
  console.log('[import] 下一步：node apps/server/src/tools/scan-cli.ts');
  console.log('         node apps/server/src/tools/enrich-cli.ts');
  console.log('         node apps/server/src/tools/rebuild.ts');
};

void main();
