/** 数据模型：前后端共用。字段一律 optional 友好，脏数据由 parse 层收敛。 */

export type Kind = '电影' | '剧集' | '动漫' | '综艺' | string;

export interface FileEntry {
  n: string;            // 文件名
  s?: number;           // 大小 GB
  ep?: number;          // 集号
  sea?: number;         // 季号（>50 表示“第N部”的老编码）
  path?: string;        // 相对 dav 的路径
}

export interface Group {
  type: 'part' | 'season';
  no: number;
  sea?: number;
  label: string;
  year?: string;
  cover?: string;
  count: number;
  sizeGB?: number;
  files: string[];
  guess?: boolean;
}

export interface NetItem {
  id: number | string;
  title: string;
  dav: string;
  kind?: Kind;
  score?: string | number;
  year?: string;
  region?: string;
  genres?: string[];
  tags?: string[];
  cover?: string;
  cv?: number;
  backdrop?: string;
  overview?: string;
  runtime?: number;
  director?: string;
  cast?: string[];
  lang?: string;
  released?: string;
  votes?: number;
  imdb?: string;
  imdbScore?: number;
  imdbVotes?: number;
  groups?: Group[];
  files?: FileEntry[];
  movieCount?: number;
  status?: string;
  tvStatus?: string;
  epTotal?: number;
  totalSeasons?: number;
  pop?: number;
  broken?: string;
  sizeGB?: number;
  _src?: 'net';
}

export interface AllItem {
  id: string;
  title: string;
  kind: Kind;
  score?: string | number;
  year?: string;
  region?: string;
  genres?: string[];
  cover?: string;
  backdrop?: string;
  intro?: string;
  epCount?: number;
  colTotal?: number;
  pop?: number;
  _src?: 'all';
}

export interface HistItem {
  dav: string;
  season?: number;
  ep?: number;
  pos?: number;
  dur?: number;
  ts?: string;
  file?: string;
}

export interface GroupMeta {
  label?: string;
  year?: string;
  cover?: string;
}

export interface Override {
  title?: string;
  cover?: string;
  kind?: 'series' | 'movies';
  score?: string;
  year?: string;
  region?: string;
  genres?: string[];
  parts?: Record<string, GroupMeta>;
  total?: number;
  dbid?: string;
  title_orig?: string;
  meta_stale?: boolean;
}

export interface TvStatus {
  ok: boolean;
  seasons?: number;
  eps?: number;
  status?: string;
}

export interface CommentItem {
  user?: string;
  text: string;
  score?: number | string;
  time?: string | number;
  up?: number;
}

export interface RefreshPreview {
  ok: boolean;
  stage?: string;
  err?: string;
  old?: { dir?: string; quality?: string; eps?: number };
  cand?: { link?: string; text?: string; quality?: string; eps?: number };
  top?: Array<{ text?: string; quality?: string; eps?: number; link?: string }>;
}

export interface RefreshResult {
  ok: boolean;
  stage?: string;
  err?: string;
  dav?: string;
  newDav?: string;
  files?: number[] | number;
  sizeGB?: number;
}

export interface TitlesRow {
  dav: string;
  title: string;
  kind?: Kind;
  year?: string;
  region?: string;
  score?: number;
  cover?: string;
  backdrop?: string;
  tags?: string[];
  status?: string;
  epTotal?: number;
  totalSeasons?: number;
  runtime?: number;
  overview?: string;
  updatedAt?: string;
}

export interface Snapshot {
  net: NetItem[];
  all: AllItem[];
  hist: HistItem[];
  generatedAt: string;
}
