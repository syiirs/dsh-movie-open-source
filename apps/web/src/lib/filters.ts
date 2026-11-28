import type { ListParams } from '../api/client';

export type Filters = {
  kind?: string;
  genre?: string;
  region?: string;
  yearFrom?: number;
  yearTo?: number;
  scoreMin?: number;
  sort?: NonNullable<ListParams['sort']>;
};

export const KINDS = ['电影', '剧集', '动漫', '综艺', '纪录片'];
export const GENRES = ['剧情', '喜剧', '动作', '爱情', '科幻', '动画', '悬疑', '惊悚', '恐怖', '犯罪', '奇幻', '冒险', '战争', '历史', '家庭', '纪录', '武侠', '古装', '灾难', '运动'];
export const REGIONS = ['大陆', '香港', '台湾', '美国', '英国', '日本', '韩国', '法国', '德国', '印度', '泰国', '西班牙', '意大利', '加拿大', '澳大利亚', '俄罗斯'];
export const SORTS: Array<{ v: NonNullable<ListParams['sort']>; t: string }> = [
  { v: 'score', t: '评分' }, { v: 'year', t: '年份' }, { v: 'size', t: '体积' }, { v: 'pop', t: '热度' }, { v: 'title', t: '名称' },
];
