import { readFileSync } from 'node:fs';
import { writeJson } from '../apps/server/src/db/atomic.ts';
import { catalogScoreKey } from '../packages/shared/src/catalog-rating.ts';

const [allFile, archiveFile, bangumiFile, tmdbFile, output] = process.argv.slice(2);
if (!allFile || !archiveFile || !bangumiFile || !tmdbFile) {
  throw new Error('Usage: node scripts/catalog-score-sources.mjs <all.json> <archived all.json> <bgm.jsonl> <tmdb.jsonl> [output.json]');
}

function readList(file) {
  const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const items = Array.isArray(data) ? data : data.items;
  if (!Array.isArray(items) || !items.length) throw new Error('Empty catalog: ' + file);
  return items;
}

const providers = new Map();
for (const [source, file, prefix] of [['Bangumi', bangumiFile, 'bgm-'], ['TMDB', tmdbFile, 'tmdb-']]) {
  const rows = readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line.trim()));
  const candidates = rows.filter(row => String(row.id).startsWith(prefix) && row.title && Number(row.score) > 0);
  if (!candidates.length) throw new Error('Empty provider export: ' + file);
  for (const row of candidates) {
    const key = catalogScoreKey(row);
    const matches = providers.get(key) ?? [];
    matches.push({ source, cover: row.cover });
    providers.set(key, matches);
  }
}

const archived = new Map(readList(archiveFile).map(row => [row.id, row]));
const entries = [];
const counts = { 豆瓣: 0, TMDB: 0, Bangumi: 0, unknown: 0 };
for (const row of readList(allFile)) {
  if (!row.id || !row.title || !(Number(row.score) > 0)) continue;
  const key = catalogScoreKey(row);
  const matches = providers.get(key) ?? [];
  const past = archived.get(row.id);
  let source;
  if (past && /^\d+$/.test(String(past.dbid)) && catalogScoreKey(past) === key) {
    // 豆瓣先入库，其他来源只补空分。存在同分的候选时保留为未知。
    if (past.labels?.length && !matches.length) source = '豆瓣';
  } else if (matches.length && matches.every(hit => hit.source === matches[0].source)
             && row.cover && matches.some(hit => hit.cover === row.cover)) {
    source = matches[0].source;
  }
  if (source) {
    entries.push([row.id, [key, source]]);
    counts[source]++;
  } else {
    counts.unknown++;
  }
}

if (output) writeJson(output, Object.fromEntries(entries));
console.log(JSON.stringify(counts));
