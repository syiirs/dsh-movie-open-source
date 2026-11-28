import type { ComputedRef, Ref } from 'vue';
import type { CastItem } from '../api/client';

/**
 * 详情抽屉的契约：App.vue 组装、DetailDrawer.vue 消费。
 *
 * 约定（改动前必读）：
 * 1. 这里放的是 **ref / computed / 函数本身**，不是它们解开的当前值。
 *    `<script setup>` 的 setupState 是 proxyRefs，所以子组件解构后仍然拿到同一批 ref，
 *    `v-model`、`detail = null`、`activeGroup = gi` 这类赋值依旧生效。
 * 2. 模板 ref（gsegRef / chipsRef）也走这里：赋值写进同一个 ref 对象，App 的测量函数仍能读到子组件 DOM。
 * 3. 新增字段两边一起加：DrawerCtx（本文件）→ App.vue 的 drawerCtx → DetailDrawer.vue 的解构。
 *    少一处 tsc 会当场报错，这是这份接口存在的唯一目的。
 */

/** 抽屉里用到的动作/纯函数统一签名：参数与返回值随具体函数而定。 */
type Fn = (...args: any[]) => any;
/** ref 与 computed 在实际使用上等价，这里不强制区分。 */
type R<T> = Ref<T> | ComputedRef<T>;

export interface DrawerCtx {
  // —— 数据与开关 ——
  detail: R<any>;
  cast: R<CastItem[]>;
  isLocal: boolean;
  refreshing: R<boolean>;
  detecting: R<boolean>;
  interpOn: R<boolean>;
  interpBlocked: R<boolean>;
  interpTip: R<string>;
  comments: R<any[]>;
  commentText: R<string>;
  preview: R<any>;
  introEdit: R<boolean>;
  introStart: R<number | null>;
  introEnd: R<number | null>;
  editing: R<boolean>;
  editTitle: R<string>;
  askOpen: R<boolean>;
  askMsg: R<string>;

  // —— 分组 / 画质 / 补帧 ——
  activeGroup: R<number>;
  groupList: R<any[]>;
  curGroup: R<any>;
  hasGroups: R<boolean>;
  qualityLabel: R<string | null>;
  chipsOpen: R<boolean>;
  chipsOverflow: R<boolean>;
  indStyle: R<{ transform: string; width: string }>;
  recList: R<any[]>;
  gsegRef: R<HTMLElement | null>;
  chipsRef: R<HTMLElement | null>;

  // —— 纯函数 ——
  detailBg: Fn;
  coverUrl: Fn;
  thumbUrl: Fn;
  castText: Fn;
  fmtScore: Fn;
  fmtTime: Fn;
  qLabel: Fn;
  probeText: Fn;
  segLabel: Fn;
  segLabelX: (g: any) => string;
  groupHead: Fn;
  groupCover: Fn;
  groupYear: Fn;
  hasManyEps: Fn;
  variantsOf: Fn;
  hasVariants: Fn;
  fileForVariant: Fn;

  // —— 动作 ——
  play: Fn;
  playFile: Fn;
  playGroup: Fn;
  playVariantEp: Fn;
  openDetail: Fn;
  goFetch: Fn;
  interpNow: Fn;
  toggleInterp: Fn;
  startRename: Fn;
  saveRename: Fn;
  coverCands: Ref<Array<{ id: number; name: string; year?: number; cover: string }>>;
  coverPick: Ref<string>;
  coverBusy: Ref<boolean>;
  matchCover: Fn;
  doRefresh: Fn;
  runRefresh: Fn;
  detectIntro: Fn;
  openIntroEdit: Fn;
  saveIntro: Fn;
  pickQuality: Fn;
  postComment: Fn;
  askAnswer: Fn;
  /** 合集当前这一部的标题/海报/背景（没有分片元数据时回退整包） */
  heroTitle: ComputedRef<string>;
  heroCover: ComputedRef<string>;
  heroBg: ComputedRef<Record<string, string>>;
  /** 合集当前这一部的元数据本体（parts-meta 的合并结果，可能为 null） */
  curMeta: ComputedRef<any>;
  /** 当前这一部的简介/类型/双评分：有分片元数据用分片，缺值回退整包（回退口径与改造前一致） */
  curGenres: ComputedRef<string[]>;
  curOverview: ComputedRef<string>;
  ratingCards: ComputedRef<ReturnType<typeof import('./rating.ts').mediaRatingCards> | ReturnType<typeof import('./rating.ts').detailRatingCards>>;
  /** 来源：网盘中文名 + 完整路径 + 当前文件名（随分组/画质切换） */
  srcLabel: ComputedRef<string>;
  srcPath: ComputedRef<string>;
  curFileName: ComputedRef<string>;
}
