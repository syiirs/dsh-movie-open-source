import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR, INDEX_FILE } from './paths.ts';
import { canonicalForItem, stripName } from '../lib/canonical.ts';

const read = (f: string): any => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const apply = process.argv.includes('--apply');
const onlyDav = (process.argv.find((a) => a.startsWith('--dav=')) || '').slice(6);

const indexRaw = read(INDEX_FILE);
const index: any[] = Array.isArray(indexRaw) ? indexRaw : indexRaw.items || [];
const net: any[] = read(path.join(DATA_DIR, 'net.json'));
const byDav = new Map<string, any>(net.map((it: any) => [String(it.dav), it] as [string, any]));

let changed = 0;
for (const e of index) {
  const dav = String(e.DavPath || '');
  if (onlyDav && !dav.startsWith(onlyDav)) continue;
  const it = byDav.get(dav);
  const cur = String(e.Title || '');
  const raw = it ? String(it.title || cur) : cur;
  const next = stripName(raw) === raw && !process.argv.includes('--force') ? cur : canonicalForItem(raw);
  if (!next || next === cur) continue;
  if (apply) {
    const aliases: string[] = Array.isArray(e.Aliases) ? e.Aliases : [];
    if (cur && !aliases.includes(cur)) aliases.push(cur);
    e.Aliases = aliases;
    e.Title = next;
    const at = new Date().toISOString();
    e.Updated = e.Source === 'fetch' ? at : at.slice(0, 19).replace('T', ' ');
    if (it) it.title = next;
  }
  console.log(`${apply ? '[set]' : '[dry]'} ${cur} → ${next}`);
  changed++;
}

if (apply) {
  writeJson(INDEX_FILE, index, true);
  replaceNetEntries(net);
  console.log(`[canonical] 已更新 ${changed} 条；接着跑 rebuild.ts`);
} else {
  console.log(`[canonical] dry：${changed} 条将改名（加 --apply 才写）`);
}
