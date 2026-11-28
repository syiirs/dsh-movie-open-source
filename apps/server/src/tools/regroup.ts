import fs from 'node:fs';
import path from 'node:path';
import { groupFiles } from './group.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR } from './paths.ts';

// 强制按最新分组规则重建 net.json 的 groups（enrich 会沿用旧结构，必须这里覆盖）
const read = (f: string): any => {
  const raw = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  return raw;
};
const scan = read(path.join(DATA_DIR, 'scan.json'));
const items: any[] = Array.isArray(scan) ? scan : scan.items || [];
const net: any[] = read(path.join(DATA_DIR, 'net.json'));
const byDav = new Map<string, any>(net.map((it: any) => [String(it.dav), it] as [string, any]));

let changed = 0;
for (const s of items) {
  const dav = String(s.dav || '');
  const it = byDav.get(dav);
  if (!it) continue;
  const files = (s.files || []).map((f: any) => ({
    n: String(f.n || ''),
    ep: Number(f.ep) || 0,
    sea: Number(f.sea) || 0,
    s: Number(f.s) || 0,
    p: String(f.path || f.p || ''),
  }));
  if (!files.length) continue;
  const kind = String(it.kind || s.kind || '');
  const groups = groupFiles(dav, files, kind);
  const before = JSON.stringify(it.groups || []);
  const after = JSON.stringify(groups);
  if (before !== after) {
    it.groups = groups;
    it.count = groups.reduce((a: number, g: any) => a + (g.files || []).length, 0);
    changed++;
  }
}
replaceNetEntries(net);
console.log('regrouped items:', changed);
