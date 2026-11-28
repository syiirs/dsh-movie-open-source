import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtureDir = fileURLToPath(new URL('../fixtures/', import.meta.url));
const dataDir = path.join(fixtureDir, 'data');
const timestamp = '2026-01-01T00:00:00Z';
const movie = '电影';
const series = '剧集';

const examples = [
  { key: 'harbour', title: '星港来信', kind: movie, groups: [['part', 1, '星港来信', ['harbour.mp4']]] },
  { key: 'rain', title: '雨城往事', kind: series, groups: [['season', 1, '第1季', ['S01E01.mp4','S01E02.mp4']], ['season', 2, '第2季', ['S02E01.mp4']]] },
  { key: 'map', title: '雾岛地图', kind: movie, groups: [['part', 1, '雾岛地图', ['map-1.mp4']], ['part', 2, '雾岛地图2', ['map-2.mp4']], ['special', 1, '雾岛地图前传', ['map-special.mp4']]] },
  { key: 'garden', title: '午夜花园', kind: series, groups: [['season', 1, '第1季', ['S01E01.mp4']], ['special', 1, '午夜花园番外', ['special.mp4']]] },
  { key: 'morning', title: '远山清晨', kind: movie, quark: true, groups: [['part', 1, '远山清晨', ['morning.mp4']]] },
  { key: 'mixed', folder: '【夹具】混合目录 剧集+剧场版', title: '【夹具】混合目录', kind: series, groups: [['season', 1, '第1季', ['S01E01.mp4','S01E02.mp4']], ['part', 1, '【夹具】剧场版', ['fixture-movie.mp4']]] },
];

const net = examples.map(({ key, folder, title, kind, quark, groups: input }) => {
  const dav = (quark ? 'quark/影片/' : 'baidu/video/') + (folder || title);
  const groups = input.map(([type, no, name, names]) => {
    const files = names.map((n, i) => {
      const filePath = dav + '/' + n;
      const ep = type === 'season' ? i + 1 : 0;
      return { n, path: filePath, p: filePath, s: 1.25, ep, sea: type === 'season' ? no : 0 };
    });
    return {
      type, no, label: name, title: name, count: files.length, files,
      meta: { title: name, kind: type === 'season' ? series : movie, year: 2024 },
    };
  });
  const files = groups.flatMap(group => group.files);
  return {
    id: key, dav, title, kind, year: 2024, score: 7.5, region: '示例',
    overview: '此影片、文件路径和播放信息均为测试夹具。',
    genres: ['剧情'], files, groups, sizeGB: files.length * 1.25, updatedAt: timestamp,
  };
});

const index = net.map(row => ({
  Title: row.title, Key: row.title, DavPath: row.dav, NetdiskName: row.dav.split('/').at(-1),
  SizeGB: row.sizeGB, Source: 'fixture', Updated: timestamp,
}));
const all = [...net.map(row => ({
  id: 'catalog-' + row.id, title: row.title, kind: row.kind, year: row.year,
  region: row.region, score: row.score, genres: row.genres, intro: row.overview,
})), { id: 'catalog-only', title: '仅目录示例', kind: movie, year: 2024, score: 8, genres: ['剧情'] }];
const scan = {
  at: timestamp, ms: 0,
  items: net.map(row => ({
    dav: row.dav, title: row.title, files: row.files,
    scannedAt: timestamp, groups: row.groups.map(group => ({ ...group, files: group.files.map(file => file.path) })),
  })),
};
const data = {
  net, all, scan, hist: [], overrides: {}, 'parts-meta': {}, probe: {}, intro: {},
  meta_status: {}, tvstatus: {}, fixes: [], cand: {}, credits: {}, 'tmdb-lookup': {},
  _validate: {}, settings: { updatedAt: '', updatedBy: 'fixture', values: {} },
};

function write(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}
fs.mkdirSync(dataDir, { recursive: true });
for (const [name, value] of Object.entries(data)) write(path.join(dataDir, name + '.json'), value);
write(path.join(fixtureDir, 'index.json'), index);
console.log('Wrote ' + net.length + ' synthetic library items.');
