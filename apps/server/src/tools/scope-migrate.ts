import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import { DATA_DIR } from './paths.ts';

const D = DATA_DIR;
const read = (n: string): any => JSON.parse(fs.readFileSync(D + '/' + n, 'utf8').replace(/^\uFEFF/, ''));

/** 键规范化：dav -> dav#scope（无 scope 时原样返回） */
export function scopeKey(dav: string, scope?: string): string {
  return scope ? dav + '#' + scope : dav;
}
export function parseScopeKey(key: string): { dav: string; scope: string } {
  const i = String(key).lastIndexOf('#');
  if (i < 0) return { dav: key, scope: '' };
  const scope = String(key).slice(i + 1);
  if (scope !== 'tv' && scope !== 'movie') return { dav: key, scope: '' };
  return { dav: String(key).slice(0, i), scope };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');

  const net = read('net.json');
  const ov = read('overrides.json');

  const mixed = [];
  for (const it of net) {
    const gs = Array.isArray(it.groups) ? it.groups : [];
    const hasSeason = gs.some((g: any) => g && g.type === 'season');
    const hasPart = gs.some((g: any) => g && g.type !== 'season' && g.type !== 'special');
    if (hasSeason && hasPart) mixed.push(it.dav);
  }

  console.log(`net 条目 ${net.length}，混合目录 ${mixed.length}`);
  for (const d of mixed) console.log('  MIXED', d);

  const ovKeys = Object.keys(ov);
  const withHash = ovKeys.filter((k) => parseScopeKey(k).scope).length;
  console.log(`overrides 键 ${ovKeys.length}，已带 scope 后缀 ${withHash}`);

  if (!mixed.length) {
    console.log('无需迁移：当前没有混合目录（键保持现状即可）');
  } else if (!apply) {
    console.log('dry-run：加 --apply 才会写文件（会先备份 .bak-<ts>）');
  } else {
    const stamp = Date.now();
    fs.copyFileSync(D + '/net.json', `${D}/net.json.bak-${stamp}`);
    fs.copyFileSync(D + '/overrides.json', `${D}/overrides.json.bak-${stamp}`);
    for (const d of mixed) {
      const o = ov[d];
      if (o) {
        delete ov[d];
        ov[scopeKey(d, 'tv')] = o;
        ov[scopeKey(d, 'movie')] = { ...o };
      }
    }
    writeJson(D + '/overrides.json', ov, true);
    console.log(`已迁移 ${mixed.length} 条 overrides 键（net.json 结构无需改动，拆分在查询层完成）`);
  }
}

if (import.meta.main) main();
