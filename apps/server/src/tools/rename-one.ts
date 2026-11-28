import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR, INDEX_FILE } from './paths.ts';

// 单条定点修正：canonicalTitle 规则对这条没生效（诊断未完成），先把名字改对
const FIX: Array<[string, string]> = [['肖申克的救赎 英三语 硬', '肖申克的救赎']];

const read = (f: string): any => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const idxRaw = read(INDEX_FILE);
const index: any[] = Array.isArray(idxRaw) ? idxRaw : idxRaw.items || [];
const net: any[] = read(path.join(DATA_DIR, 'net.json'));
let n = 0;
for (const [from, to] of FIX) {
  for (const e of index) {
    if (String(e.Title) === from) {
      const al: string[] = Array.isArray(e.Aliases) ? e.Aliases : [];
      if (!al.includes(from)) al.push(from);
      e.Aliases = al;
      e.Title = to;
      e.Updated = new Date().toISOString().slice(0, 19).replace('T', ' ');
      n++;
    }
  }
  for (const it of net) if (String(it.title) === from) it.title = to;
}
writeJson(INDEX_FILE, index, true);
replaceNetEntries(net);
console.log('fixed titles:', n);
