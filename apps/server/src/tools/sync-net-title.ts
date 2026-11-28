import fs from 'node:fs';
import path from 'node:path';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR, INDEX_FILE } from './paths.ts';

// rebuild 是从 net.json 建的库，只改 index.json 会被旧标题回灌 —— 两边同步
const read = (f: string): any[] => {
  const raw = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  return Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : [];
};

const index = read(INDEX_FILE);
const net = read(path.join(DATA_DIR, 'net.json'));
const byDav = new Map<string, any>(net.map((it: any) => [String(it.dav), it] as [string, any]));
let n = 0;
for (const e of index) {
  const it = byDav.get(String(e.DavPath || ''));
  if (!it) continue;
  if (it.title !== e.Title) {
    it.title = e.Title;
    n++;
  }
}
replaceNetEntries(net);
console.log('net titles synced:', n);
