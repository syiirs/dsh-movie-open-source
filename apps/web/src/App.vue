<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { api } from './api/client';
import { buildPlayUrl, formatRating as fmtScore, kindCounts, groupKind, type CatalogRatingIndex } from '@shared';
import { coverUrl, thumbUrl, HOST_BASE, castText, isLocalHost, type Item } from './lib/media';
import { detailRating, detailRatingCards, mediaRatingCards } from './lib/rating.ts';
import { preferredHeight } from './lib/playback-preferences';
import MediaCard from './components/MediaCard.vue';
import FilterPanel from './components/FilterPanel.vue';
import { MOUNT_CHOICES, MOUNT_META, useMounts } from './composables/useMounts';
import DetailDrawer from './components/DetailDrawer.vue'
import FetchPanel from './components/FetchPanel.vue'
import SettingsPage from './components/SettingsPage.vue'
import DesktopSidebar from './components/DesktopSidebar.vue'
import DesktopUpdate from './components/DesktopUpdate.vue'
import { isDesktop, onCloudProfilesUpdated, openPlayback, postDesktop, type DesktopPage } from './lib/desktop';
import { useDesktopLibrary } from './composables/useDesktopLibrary';
import type { Drive, LibrarySource } from '../../../packages/shared/src/desktop-library';
import './styles/app.css';
import './styles/desktop.css';
import { toast, showToast } from './lib/toast.ts';
import { fmtTime, useIntro } from './composables/useIntro.ts';
import { qLabel, useRefresh } from './composables/useRefresh.ts';
import { useComments } from './composables/useComments.ts';
import { useFetchTask } from './composables/useFetchTask.ts';
import { useCast } from './composables/useCast.ts';
import { useList } from './composables/useList.ts';
import type { DrawerCtx } from './lib/drawer-ctx.ts';
import { cleanPackTitle, groupHeadOf, groupLabel, segLabel } from './lib/group-labels.ts';
import { specialPlaybackGroups } from './lib/specials.ts';
import { bestVariant, episodeOfFile, fileForVariant as fileForVariantOf, filesOfVariant as filesOfVariantOf, hasVariants, qualityKey, variantsOf } from './lib/variants.ts';
import { useDetailView } from './composables/useDetailView.ts';

type Health = { ok: boolean; version: string; uptimeSec: number; counts: Record<string, number | null>; lan?: string[] };

const health = ref<Health | null>(null);
/** 是否从主机本地访问：mpvplay:// 协议与 mpv 仅在主机可用，局域网访问时隐藏播放按钮 */
const isLocal = isLocalHost;
/** 离线状态：断网时仍可浏览上一次的列表与已缓存的封面 */
const offline = ref(!navigator.onLine);
window.addEventListener('online', () => {
  offline.value = false;
  load().catch(() => {});
});
window.addEventListener('offline', () => {
  offline.value = true;
});
function requireOnline(): boolean {
  if (offline.value) {
    showToast('离线状态：该操作需要连接主机');
    return false;
  }
  return true;
}

// F3：health 面板（点状态点打开）
const showDiag = ref(false);
const diag = ref<any>(null);
const diagErr = ref('');
async function openDiag() {
  showDiag.value = !showDiag.value;
  if (!showDiag.value) return;
  diagErr.value = '';
  try {
    diag.value = await api.diag();
  } catch (e: any) {
    diagErr.value = String(e?.message || e);
  }
}

/* ===== 列表域：状态、加载、TMDB 时序补全都拆到 useList ===== */
const {
  tab, items, total, page, size, ms, q, qInput, filters, loading, err,
  decorateTv, load, totalPages, hasFilter, clearFilters,
} = useList();
watch(qInput, () => { if (nlActive.value) { nlActive.value = false; nlExplain.value = []; } });

const showFilters = ref(false);

const theme = ref<'dark' | 'light'>('dark');

const detail = ref<Item | null>(null);

const hist = ref<Item[]>([]);
const showHist = ref(false);
const historyBusy = ref(false);
const historyError = ref('');
const searchField = ref<HTMLInputElement | null>(null);

const hero = ref<Item[]>([]);
const recent = ref<Item[]>([]);
const heroIdx = ref(0);
const showHero = computed(() => !q.value.trim() && !hasFilter.value && page.value === 1);

/* ===== 详情域：拆到 composables，App.vue 只做装配 ===== */
const { comments, commentText, loadComments, postComment } = useComments({ detail, showToast });

/* ===== 「获取资源」任务面板：搜索 → 确认 → 转存，可缩小挂后台 ===== */
const fetchTask = useFetchTask({ showToast, onAcquired: syncAcquiredResource });

/* ===== 设置页（只本机可写，服务端强制校验） ===== */
/**
 * 整屏视图只有一个当前值：详情抽屉、筛选、历史这些是叠在 home 之上的浮层，
 * 各自独立开关；只有「设置 / 网盘」是整屏切换，用这个枚举表示，避免每加一屏就多一个 showXxx。
 */
type View = 'home' | 'settings' | 'recent' | 'history';
const view = ref<View>('home');
const connectRequested = ref(false);
const desktopPage = computed<DesktopPage>(() => view.value === 'home' ? tab.value : view.value);
const { status: resourceStatus, networkError: resourceError, poll: pollResources, sync: syncResources } = useDesktopLibrary(() => {
  void load();
  void loadExtras();
  void loadCounts();
});
const resourceSources = computed<LibrarySource[]>(() => tab.value === 'all' ? ['all'] : mountList.value.filter((key): key is Drive => key === 'baidu' || key === 'quark'));
const resourceBusy = computed(() => resourceSources.value.some(key => resourceStatus.value[key].phase === 'loading'));
const resourceLabel = computed(() => tab.value === 'net' ? '网盘片库' : '全网资源');

function refreshResources() {
  if (!resourceBusy.value && resourceSources.value.length) void syncResources(resourceSources.value);
}

function openDesktopDiag() {
  if (view.value !== 'home') {
    desktopNavigate(tab.value);
    showDiag.value = false;
  }
  const opening = !showDiag.value;
  void openDiag();
  if (opening) void nextTick(() => document.getElementById('service-diagnostics')?.scrollIntoView({ block: 'nearest' }));
}

function openCloudSetup() {
  desktopNavigate('settings');
  connectRequested.value = true;
}

function resourceStatusText(key: LibrarySource): string {
  const state = resourceStatus.value[key];
  const previous = state.updatedAt ? `上次加载 ${new Date(state.updatedAt).toLocaleString('zh-CN')} · ${state.count} 条` : '';
  return [state.message, state.phase === 'loading' ? '' : previous].filter(Boolean).join(' · ');
}

function onCloudConnected() {
  void syncMountSettings();
  void pollResources();
}

function onConfigRestored() {
  void syncMountSettings();
  void syncResources(['baidu', 'quark']);
}

function desktopNavigate(destination: DesktopPage) {
  connectRequested.value = false;
  showFilters.value = false;
  showHist.value = false;
  mountOpen.value = false;
  if (destination === 'net' || destination === 'all') {
    if (q.value || qInput.value || nlActive.value) {
      window.clearTimeout(timer);
      q.value = qInput.value = '';
      nlActive.value = false;
      nlExplain.value = [];
      if (tab.value === destination && page.value === 1) void load();
    }
    view.value = 'home';
    tab.value = destination;
    page.value = 1;
  } else {
    view.value = destination;
    if (destination === 'history') void loadHistory();
  }
  window.scrollTo(0, 0);
}
const { refreshing, preview, doRefresh, runRefresh } = useRefresh({ detail, showToast, requireOnline });
const { detecting, introEdit, introStart, introEnd, detectIntro, openIntroEdit, saveIntro } = useIntro({ detail, showToast });

let extrasRequest = 0;
async function loadExtras() {
  const request = ++extrasRequest;
  const t = tab.value;
  try {
    const [h, r] = await Promise.all([
      api.list({ tab: t, sort: 'pop', size: 5, page: 1 }),
      api.list({ tab: 'net', sort: 'recent', size: 7, page: 1 }),
    ]);
    if (request !== extrasRequest || t !== tab.value) return;
    hero.value = (h.items || []).slice(0, 3).map((x) => ({ ...x, _src: t }));
  // 轮播只保留右侧卡片这三部，大图与侧栏一一对应
    recent.value = (r.items || []).map((x) => ({ ...x, _src: 'net' }));
    if (heroIdx.value >= hero.value.length) heroIdx.value = 0;
    void decorateTv([...hero.value, ...recent.value]);
  } catch { /* 首屏推荐失败不影响主列表 */ }
}

/** 页签角标：网盘数量要跟「当前启用的网盘」走，不能直接用 health 的全局条数 */
const counts = ref<{ net: number | null; all: number | null }>({ net: null, all: null });
async function loadCounts(): Promise<void> {
  try {
    const [n, a] = await Promise.all([
      api.list({ tab: 'net', page: 1, size: 1 }),
      api.list({ tab: 'all', page: 1, size: 1 }),
    ]);
    counts.value = { net: n.total ?? null, all: a.total ?? null };
  } catch { /* 计数失败就退回 health 的全局值 */ }
}

function syncAcquiredResource(dav: string, source: Item | null): void {
  void loadExtras();
  void loadCounts();
  if (!nlActive.value) void load();
  else if (dav && source?.id != null) {
    items.value = items.value.map(it => it._src === 'all' && it.id === source.id ? { ...it, netDav: dav } : it);
  }
  const opened = detail.value;
  if (dav && opened?._src === 'all' && source?.id != null && opened.id === source.id) {
    void openDetail({ ...opened, netDav: dav });
  }
}

const heroItem = computed<Item | null>(() => hero.value[heroIdx.value] || null);
/** 侧栏三卡固定取前 3，不随 heroIdx 变化（否则悬停会让卡片被换掉→反复 mouseenter→闪动） */
const heroSide = computed<Item[]>(() => hero.value.slice(0, 3));
let heroTimer: any = null;
function startHeroTimer() {
  clearInterval(heroTimer);
  heroTimer = setInterval(() => {
    if (!showHero.value || hero.value.length < 2) return;
    heroIdx.value = (heroIdx.value + 1) % hero.value.length;
  }, 7000);
}
function setHero(i: number) {
  heroIdx.value = i;
  startHeroTimer();
}
/** 悬停侧卡只切图，不重启计时器（避免 7s 轮播插队造成跳闪） */
function hoverHero(i: number) {
  if (i >= 0 && i !== heroIdx.value) heroIdx.value = i;
}
function pauseHero() {
  clearInterval(heroTimer);
  heroTimer = null;
}
function resumeHero() {
  if (!heroTimer) startHeroTimer();
}

/** 卡片角标与集数文案：规格全部来自旧站 template3.html（实现见 packages/shared/src/cards.ts） */

/** 详情页整页背景：优先 backdrop，退回封面；局域网/离线时也可能为空 */
function detailBg(it: any): Record<string, string> {
  const u = it?.backdrop || it?.cover || '';
  const url = /^https?:/i.test(u) ? u : u ? HOST_BASE + '/' + String(u).replace(/^\/+/, '') : '';
  return url ? { backgroundImage: `url("${url}")` } : {};
}

/** 打开详情时锁住列表滚动（整页详情自身可滚） */
watch(detail, (d) => {
  document.body.style.overflow = d ? 'hidden' : '';
});

const recList = computed<Item[]>(() => detail.value?.recs || []);

/** 一次性清理：旧版卡片 ⚡ 写入的 mvpoint 记忆全部作废，统一改由详情页控制 */
function migrateInterpMemory(): void {
  try {
    if (localStorage.getItem('interp_schema') === '2') return;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('mpv_interp:')) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
    localStorage.setItem('interp_schema', '2');
    if (keys.length) console.info('[interp] 已清理旧补帧记忆', keys.length, '条');
  } catch {
    /* 忽略隐私模式下的异常 */
  }
}

const segRef = ref<HTMLElement | null>(null);
const segInd = ref<{ x: number; w: number }>({ x: 0, w: 0 });
const segIndStyle = computed(() => ({ transform: `translateX(${segInd.value.x}px)`, width: `${segInd.value.w}px` }));

/** 把滑块摆到当前选中页签上（宽度/位置都随文字变化） */
function placeSeg(tryNo = 0): void {
  const seg = segRef.value as HTMLElement | null;
  const btn = seg ? (seg.querySelector('.segbtn.on') as HTMLElement | null) : null;
  if (!seg || !btn || !btn.offsetWidth) {
    if (tryNo < 12) setTimeout(() => placeSeg(tryNo + 1), 60);
    return;
  }
  const a = btn.getBoundingClientRect();
  const b = seg.getBoundingClientRect();
  segInd.value = { x: a.left - b.left, w: a.width };
}

watch(tab, () => nextTick(() => placeSeg()));
watch(total, () => nextTick(() => placeSeg()));
onMounted(() => nextTick(() => placeSeg()));
onMounted(() => {
  const onR = () => nextTick(() => placeSeg());
  window.addEventListener('resize', onR);
  onUnmounted(() => window.removeEventListener('resize', onR));
});
onUnmounted(() => { /* 无需清理 */ });

async function boot() {
  try { health.value = await api.health(); } catch (e: any) { err.value = String(e?.message || e); }
  await load();
  void decorateTv(items.value);
  await loadExtras();
  void loadCounts();
  if (isDesktop) {
    if (health.value?.counts.allItems === 0) void syncResources(['all']);
    else void pollResources();
    onCloudProfilesUpdated(onConfigRestored);
  }
  startHeroTimer();
}

/** D7：Esc 逐层收起（改名/片头编辑 → 详情 → 筛选面板 → 历史下拉），键盘用户不用去找关闭按钮 */
function onKeydown(ev: KeyboardEvent): void {
  if (isDesktop && ev.ctrlKey && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'k') {
    if (editing.value || introEdit.value || askOpen.value || detail.value) return;
    ev.preventDefault();
    view.value = 'home';
    void nextTick(() => searchField.value?.focus());
    return;
  }
  if (ev.key !== 'Escape') return;
  if (view.value === 'settings') { view.value = 'home'; return; }
  if (mountOpen.value) {
    mountOpen.value = false;
    mountButton.value?.focus();
    return;
  }
  if (showDiag.value) { showDiag.value = false; return; }
  // 抽屉里的浮层先关：改名 → 片头编辑 → 4K 补帧确认，最后才关整个详情
  if (editing.value) { editing.value = false; return; }
  if (introEdit.value) { introEdit.value = false; return; }
  if (askOpen.value) { askAnswer(false); return; }
  if (detail.value) { detail.value = null; return; }
  if (view.value !== 'home') { view.value = 'home'; return; }
  if (showFilters.value) { showFilters.value = false; return; }
  if (showHist.value) { showHist.value = false; }
}

onMounted(() => {
  migrateInterpMemory();
  lastScrollY = window.scrollY || 0;
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
document.addEventListener('scroll', onScroll, { passive: true, capture: true });
  window.addEventListener('keydown', onKeydown);
  const t = localStorage.getItem('dshv2_theme');
  if (t === 'light' || t === 'dark') theme.value = t;
  applyTheme();
  boot();
});

let timer: number | undefined;
watch(qInput, (v) => {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    q.value = v;
    page.value = 1;
    load();
  }, 220);
});

watch([tab, page], () => { load(); loadExtras(); });
watch(filters, () => { page.value = 1; load(); }, { deep: true });



/** 空结果时的一键复位：筛选与搜索词一起清掉 */
function resetAll(): void {
  clearFilters();
  qInput.value = '';
  q.value = '';
  nlActive.value = false;
  nlExplain.value = [];
  page.value = 1;
  load();
}

/** 翻页：toTop=true 时平滑回到顶部（下一页/首页/尾页/跳转），上一页保持位置 */
function goPage(p: number, toTop = false) {
  const next = Math.min(Math.max(1, p), totalPages.value);
  if (next === page.value) { if (toTop) scrollTopSmooth(); return; }
  page.value = next;
  if (toTop) scrollTopSmooth();
}

function scrollTopSmooth() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** 页码跳转输入框 */
const jumpInput = ref('');
function doJump() {
  const n = Number(jumpInput.value);
  if (!Number.isFinite(n) || n < 1) { jumpInput.value = ''; return; }
  goPage(Math.trunc(n), true);
  jumpInput.value = '';
}

/** 返回顶部按钮：向上滚动且离开顶部一段距离才显示 */
const showTop = ref(false);
let lastScrollY = 0;
let scrollRaf = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0;
    const y = window.scrollY || 0;
    const dy = y - lastScrollY;
    lastScrollY = y;
    if (y <= 4) { showTop.value = false; return; }
    if (dy < -2) showTop.value = y > 600;      // 向上滚：够远才显示
    else if (dy > 2) showTop.value = false;    // 向下滚：立即隐藏
  });
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', theme.value);
  localStorage.setItem('dshv2_theme', theme.value);
  postDesktop(theme.value === 'light' ? 'theme-light' : 'theme-dark');
}
function toggleTheme() {
  setTheme(theme.value === 'dark' ? 'light' : 'dark');
}
function setTheme(value: 'dark' | 'light') {
  theme.value = value;
  applyTheme();
}

async function openDetail(it: Item) {
  detail.value = { ...it, __loading: true };
  const placeholder = detail.value;
  try {
    if (it._src === 'all' && !it.netDav) {
      const r = await api.allItem(String(it.id));
      if (detail.value !== placeholder) return;
      detail.value = { ...r.item, _src: 'all' };
    } else {
      const r = await api.detail(it.netDav || it.dav || it.id, it.netLink?.scope || it.scope);
      if (detail.value !== placeholder) return;
      detail.value = { ...r.item, _src: 'net', initialGroup: it.netLink?.group };
    }
    commentText.value = '';
    void loadComments();
  } catch (e: any) {
    if (detail.value !== placeholder) return;
    detail.value = null;
    showToast('详情载入失败：' + String(e?.message || e));
  }
}

/** 卡片/轮播「播放」：优先用记忆，其次用默认规则 */
function playCard(it: any): void {
  const dav = String(it?.dav || it?.netDav || it?.id || '');
  const saved = dav ? localStorage.getItem('mpv_interp:' + dav) : null;
  const interp: 0 | 1 = saved === '1' ? 1 : saved === '0' ? 0 : interpDefaultOf(it);
  playFirst(it, interp);
}

function goFetch(it: any) {
  if (!requireOnline()) return;
  void fetchTask.start(it);
}

/* ===== B4 写操作：改名 / 一键补全 / 评论 ===== */
const editing = ref(false);
const editTitle = ref('');
const coverCands = ref<any[]>([]);
const coverPick = ref('');
const coverBusy = ref(false);
async function matchCover() {
  const it = detail.value;
  if (!it) return;
  const t = editTitle.value.trim();
  if (!t) { showToast('先输入片名'); return; }
  coverBusy.value = true;
  try {
    const r = await api.covers({ title: t, year: (it as any).year, kind: (it as any).kind });
    coverCands.value = r.items || [];
    if (!coverCands.value.length) showToast('没找到匹配封面');
    else coverPick.value = coverCands.value[0].cover;
  } catch (e: any) { showToast('匹配封面失败：' + String(e?.message || e)); }
  finally { coverBusy.value = false; }
}
function startRename() {
  if (!detail.value) return;
  editing.value = true;
  editTitle.value = String(detail.value.title || '');
  coverCands.value = [];
  coverPick.value = '';
}
async function saveRename() {
  const it = detail.value;
  if (!it) return;
  const t = editTitle.value.trim();
  if (!t) { showToast('片名不能为空'); return; }
  try {
    const pick = (coverCands.value || []).find((c: any) => c.cover === coverPick.value);
    const cg: any = curGroup.value || null;
    const r = await api.rename({ dav: String(it.dav || it.id), title: t, cover: coverPick.value || undefined, part: Number(cg?.no) || 0, partType: String(cg?.type || 'part'), meta: pick ? { kind: pick.kind, score: pick.score, overview: pick.overview, genres: pick.genres, backdrop: pick.backdrop, title: pick.name } : undefined });
    if (r.ok !== false) {
      it.title = t;
      if (coverPick.value) (it as any).cover = coverPick.value;
      coverCands.value = [];
      editing.value = false;
      showToast('已改名：' + t);
      await load();
    } else showToast('改名失败：' + (r.error || 'unknown'));
  } catch (e: any) { showToast('改名失败：' + String(e?.message || e)); }
}

const nlBusy = ref(false);
const nlExplain = ref<string[]>([]);
const nlUsed = ref('');
const nlMs = ref(0);
const nlActive = ref(false);
async function runNl() {
  // 注意别把局部变量命名成 q：会和列表搜索词 ref 重名，赋值静默失效
  const text = String(qInput.value || '').trim();
  if (!text) { showToast('先输入一句话，例如：90 年代香港警匪片'); return; }
  // 这句话是给语义检索的，别再触发一次关键词搜索（会打 400 或把语义结果冲掉）
  window.clearTimeout(timer);
  nlBusy.value = true;
  try {
    const r: any = await api.nlSearch(text);
    const net = (r.net || []).map((x: any) => ({ ...x, _src: 'net' }));
    const all = (r.all || []).map((x: any) => ({ ...x, _src: 'all' }));
    items.value = net.concat(all);
    err.value = '';      // 清掉之前关键词搜索残留的错误，否则语义结果会被「加载失败」覆盖
    loading.value = false;
    q.value = '';        // 标题栏按「语义结果」展示，不再显示 关键词「…」
    nlExplain.value = r.explain || [];
    nlUsed.value = r.used || 'rules';
    nlMs.value = r.ms || 0;
    nlActive.value = true;
    page.value = 1;
  } catch (e: any) { showToast('语义检索失败：' + String(e?.message || e)); }
  finally { nlBusy.value = false; }
}
function clearNl() {
  nlActive.value = false;
  nlExplain.value = [];
  qInput.value = '';
  load();
}

function detailGroups(it: Item): any[] {
  const g = it?.groups;
  if (Array.isArray(g) && g.length) return g;
  return [];
}

/** 多集/多部才有「整季连播」的意义。 */
function hasManyEps(it: Item | null): boolean {
  if (!it || it.kind === '电影') return false;
  const gs = detailGroups(it);
  if (gs.length > 1) return true;
  const g = gs[0];
  if (!g) return false;
  const eps = Array.isArray(g.eps) ? g.eps.length : 0;
  const files = Array.isArray(g.files) ? g.files.length : Number(g.count) || 0;
  return eps > 1 || files > 1;
}

const activeGroup = ref(0);
const chipsOpen = ref(false);
const chipsOverflow = ref(false);
const chipsRef = ref<HTMLElement | null>(null);

const groupList = computed<any[]>(() => {
  const d = detail.value;
  if (!d || d._src === 'all') return [];
  const groups = specialPlaybackGroups(detailGroups(d), d.kind === '电影', String(d.title || ''), String(d.dav || ''));
  return groups.length > 1 ? groups : groups.filter(g => showGroups(d, g));
});
const hasGroups = computed(() => groupList.value.length > 0);
/** 组内只有文件路径时，用文件名回退出集号（01.mp4 → 1）；已有 eps 的组不动 */
function epsFallbackOfGroup(g: any): number[] {
  const files = Array.isArray(g?.files) ? g.files : [];
  if (files.length < 2) return [];
  const out: number[] = [];
  for (const f of files) {
    const n = episodeOfFile(f);
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

const curGroup = computed<any | null>(() => {
  const g = groupList.value[activeGroup.value];
  if (!g) return null;
  if (g.type === 'special') return g;
  const eps = Array.isArray(g.eps) ? g.eps : [];
  if (eps.length) return g;
  const guess = epsFallbackOfGroup(g);
  return guess.length ? { ...g, eps: guess } : g;
});

/** 混合目录（同一文件夹里既有电影又有剧集）时给切换条加「影·/剧·」前缀 */
const mixedKinds = computed(() => {
  const kc: any = kindCounts({ groups: groupList.value } as any);
  return !!(kc && kc.mixed);
});
function segLabelX(g: any): string {
  const base = segLabel(g);
  if (!mixedKinds.value || g?.type === 'special') return base;
  return (groupKind(g) === '电影' ? '影·' : '剧·') + base;
}

function groupHead(g: any): string {
  // 只有一组（单部电影 / 单季剧）时不要拼「· 第N部」
  if (groupList.value.length <= 1) return heroTitle.value || String(detail.value?.title || '');
  return groupHeadOf(String(detail.value?.title || ''), g);
}
function groupCover(g: any): string {
  // 合集里每一部匹配到的海报优先（meta.cover 由 parts-meta 合并进来）
  const c = String((g && g.meta && g.meta.cover) || g?.cover || '');
  if (c) return /^https?:/i.test(c) ? c : HOST_BASE + '/' + c.replace(/^\/+/, '');
  return detail.value ? coverUrl(detail.value) : '';
}
function groupYear(g: any): string {
  if (g && g.meta && g.meta.year) return String(g.meta.year);
  const m = String((g && (g.label || g.title)) || '').match(/(19|20)\d{2}/);
  return m ? m[0] : '';
}
watch(detail, (d) => {
  askAnswer(false);
  const target = d?.initialGroup;
  activeGroup.value = target ? Math.max(0, groupList.value.findIndex(group => group.type === target.type && Number(group.no || group.sea || 1) === target.no)) : 0;
  loadQuality();
  loadInterp();
  chipsOpen.value = false;
  chipsOverflow.value = false;
  void measureChips();
});
watch([activeGroup, hasGroups], () => {
  loadQuality();
  loadInterp();
  chipsOpen.value = false;
  void measureChips();
  void placeIndicator();
});

const gsegRef = ref<HTMLElement | null>(null);
const indStyle = ref<{ transform: string; width: string }>({ transform: 'translateX(0px)', width: '0px' });

function retryIndicator(tryNo: number): void {
  if (tryNo < 10) setTimeout(() => void placeIndicator(tryNo + 1), 60);
}

async function placeIndicator(tryNo = 0): Promise<void> {
  await nextTick();
  const box = gsegRef.value;
  if (!box) return retryIndicator(tryNo);
  const btns = box.querySelectorAll<HTMLElement>('.gsw');
  const b = btns[activeGroup.value];
  if (!b || !b.offsetWidth) return retryIndicator(tryNo);
  indStyle.value = { transform: `translateX(${b.offsetLeft}px)`, width: `${b.offsetWidth}px` };
}

function playGroup(g: any, interp: 0 | 1): void {
  const d = detail.value;
  if (!d) return;
  const f = fileForVariantOf(g, undefined, qualityLabel.value || bestVariant(g)?.label || null);
  const name = f?.path || f?.n || '';
  if (!name) {
    showToast('找不到可播放的文件');
    return;
  }
  playFile(d, name, interp);
}

const qualityLabel = ref<string | null>(null);
function loadQuality(): void {
  const d = detail.value; const g: any = curGroup.value;
  if (!d || !g) { qualityLabel.value = null; return; }
  const saved = localStorage.getItem(qualityKey(d, g));
  const vs = variantsOf(g);
  const height = preferredHeight();
  const preferred = height ? vs.filter(v => Number(v.h) === height) : [];
  qualityLabel.value = saved && vs.some((v: any) => v.label === saved) ? saved :
    (bestVariant(preferred.length ? { variants: preferred } : g)?.label ?? null);
}
function pickQuality(label: string): void {
  const d = detail.value; const g: any = curGroup.value;
  if (!d || !g) return;
  qualityLabel.value = label;
  localStorage.setItem(qualityKey(d, g), label);
  loadInterp();
}
function playVariantEp(g: any, ep: number): void {
  const d = detail.value;
  if (!d) return;
  const f = fileForVariant(g, ep);
  const name = typeof f === 'string' ? f : f?.path || f?.n || '';
  if (!name) {
    showToast(qualityLabel.value && hasVariants(g) ? '当前画质没有这一集，请切换画质' : '这一集没有可用文件');
    return;
  }
  if (g.type !== 'season' || d.scope === 'movie') {
    playFile(d, name, interpNow());
    return;
  }
  openPlayback(buildPlayUrl({
    dav: d.dav || d.id,
    interp: interpNow(),
    mode: 'season',
    season: Number(g.sea || g.no) || undefined,
    file: name,
    ep,
    scope: d.scope,
  }));
}
function filesOfVariant(g: any): any[] {
  return filesOfVariantOf(g, qualityLabel.value);
}
function fileForVariant(g: any, ep?: number): any | null {
  return fileForVariantOf(g, ep, qualityLabel.value);
}


async function measureChips(): Promise<void> {
  await nextTick();
  const el = chipsRef.value;
  if (!el) {
    chipsOverflow.value = false;
    return;
  }
  // flex-wrap 容器被 max-height 裁剪时 scrollHeight 不增长，改按行偏移量数行数
  const kids = el.querySelectorAll<HTMLElement>('.epchip');
  if (!kids.length) {
    chipsOverflow.value = false;
    return;
  }
  const tops = new Set<number>();
  kids.forEach((k) => tops.add(k.offsetTop));
  chipsOverflow.value = tops.size > 2;
  void placeIndicator();
}

function showGroups(it: Item | null, g: any): boolean {
  if (!it || !g) return false;
  // 多组（多季/多部）一律显示；只有单组时才按「单文件」隐藏
  if (detailGroups(it).length > 1) return true;
  const isMovie = String(it.kind || '').includes('电影');
  const files = Array.isArray(g.files) ? g.files.length : Number(g.count) || 0;
  const eps = Array.isArray(g.eps) ? g.eps.length : 0;
  if (isMovie && files <= 1 && eps <= 1) return false;
  return true;
}

let closeFiltersT: any = null;
let closeHistT: any = null;
/** 筛选：鼠标移入即展开，移出 240ms 后收起（在面板内移动不会关闭） */
let hoverFilterAt = 0;
function hoverOpenFilters() {
  window.clearTimeout(closeFiltersT);
  showFilters.value = true;
  hoverFilterAt = Date.now();
}
/** 悬停已经打开时，紧接着的点击应保持打开（否则「移过去再点」会反而收起） */
function toggleFilters() {
  if (Date.now() - hoverFilterAt < 500) { showFilters.value = true; return; }
  showFilters.value = !showFilters.value;
}
function hoverCloseFilters() {
  window.clearTimeout(closeFiltersT);
  closeFiltersT = window.setTimeout(() => { showFilters.value = false; }, 240);
}
function hoverOpenHist() {
  window.clearTimeout(closeHistT);
  if (!showHist.value) void toggleHist();
  else showHist.value = true;
}
function hoverCloseHist() {
  window.clearTimeout(closeHistT);
  closeHistT = window.setTimeout(() => { showHist.value = false; }, 240);
}

async function toggleHist() {
  showHist.value = !showHist.value;
  if (showHist.value) await loadHistory();
}

async function loadHistory() {
  if (historyBusy.value) return;
  historyBusy.value = true;
  historyError.value = '';
  try {
    hist.value = (await api.history(12)).items;
  } catch (e: any) {
    historyError.value = String(e?.message || e);
    if (!isDesktop) err.value = historyError.value;
  } finally {
    historyBusy.value = false;
  }
}

function histPercent(h: Item): number {
  const d = Number(h.dur) || 0;
  const p = Number(h.pos) || 0;
  if (!d) return 0;
  return Math.min(100, Math.round((p / d) * 100));
}

function resume(h: Item) {
  openPlayback(buildPlayUrl({
    dav: h.dav,
    resume: true,
    season: Number(h.season) > 0 ? Number(h.season) : undefined,
    ep: Number(h.ep) || undefined,
    t: Number(h.pos) || undefined,
    file: h.file || undefined,
  }));
}

/** 补帧 + 播放入口这一簇在 composables/useDetailView.ts；这里只做装配与解构，模板用法不变。 */
const dv = useDetailView({ detail, showToast, curGroup: () => groupList.value[activeGroup.value] || null, qualityLabel, hasGroups: () => hasGroups.value });
const {
  interpOn, askOpen, askMsg, askAnswer, interpBlocked, interpIs4K, interpTip,
  loadInterp, interpNow, toggleInterp, interpDefaultOf,
  play, probeText, fileOfEp, playFirst, playFile, heroCanPlay,
} = dv;
/**
 * 详情抽屉的上下文。注意：这里放的是 **ref 与函数本身**，不是解开的快照——
 * DetailDrawer 里解构后拿到的仍是同一批 ref，所以 v-model / 赋值都照常生效。
 */
const castTarget = computed(() => {
  const d = detail.value;
  const part = curGroup.value?.type === 'part' ? curGroup.value.meta : null;
  return d?.kind === '电影' && part?.title && part?.year ? { ...d, title: part.title, year: part.year } : d;
});
const { cast } = useCast(castTarget);

/* ===== 合集：当前这一部的元数据 + 来源信息 ===== */
const MOUNT_LABEL: Record<string, string> = {
  baidu: '百度网盘',
  quark: '夸克网盘',
  ali: '阿里云盘',
  '115': '115 网盘',
  archive: '归档',
};
function mountLabelOf(d: any): string {
  const seg = String((d && (d.dav || d.netDav)) || '').split('/')[0] || '';
  return MOUNT_LABEL[seg] || (seg ? seg : '网盘');
}
const srcLabel = computed(() => (detail.value ? mountLabelOf(detail.value) : ''));
const srcPath = computed(() => String((detail.value && (detail.value.dav || detail.value.netDav)) || ''));
const curMeta = computed<any>(() => (curGroup.value && (curGroup.value as any).meta) || null);
/**
 * 当前这一部的简介/类型/评分（随「第N部 / 第N季」切换）。
 * 优先取该部自己的 parts-meta；缺值回退整包，回退口径与改造前**逐字等价**：
 *   简介 detail.overview || detail.intro；类型 detail.genres；
 *   评分使用服务端已核对来源的记录。
 */
const curGenres = computed<string[]>(() => {
  const m = curMeta.value;
  const own = m && Array.isArray(m.genres) ? m.genres.map((x: any) => String(x == null ? '' : x).trim()).filter(Boolean) : [];
  if (own.length) return own;
  const d: any = detail.value;
  return Array.isArray(d && d.genres) ? d.genres : [];
});
const curOverview = computed<string>(() => {
  const m = curMeta.value;
  const own = m ? String(m.overview || '').trim() : '';
  if (own) return own;
  const d: any = detail.value;
  return String((d && (d.overview || d.intro)) || '');
});
declare const __CATALOG_RATING_INDEX__: CatalogRatingIndex;

const ratingCards = computed(() => {
  const ratings = curMeta.value?.ratings ?? detail.value?.ratings;
  if (ratings) return mediaRatingCards(ratings);
  return detailRatingCards(null, detailRating(detail.value, curMeta.value, __CATALOG_RATING_INDEX__));
});
/** 大标题优先用当前部的正式片名。 */
const heroTitle = computed(() => {
  if (curGroup.value?.specialTitle) return String(curGroup.value.specialTitle);
  const m = String(curMeta.value?.title || '').trim();
  if (m) return m;
  const title = String(detail.value?.title || '');
  return curGroup.value?.type === 'special' && title ? `${title} · 特别篇` : title;
});
/** 大封面 / 背景：跟着分组实时切 */
const heroCover = computed(() => {
  const m = curMeta.value;
  if (m && m.cover) return coverUrl({ cover: m.cover } as any);
  const g: any = curGroup.value;
  const gc = g ? groupCover(g) : '';
  if (gc) return gc;
  return detail.value ? coverUrl(detail.value) : '';
});
const heroBg = computed(() => {
  const m = curMeta.value;
  if (m && m.backdrop) return detailBg({ backdrop: m.backdrop });
  const g: any = curGroup.value;
  const gc = g ? groupCover(g) : '';
  if (gc) return detailBg({ backdrop: gc });
  return detailBg(detail.value);
});
/** 底部：当前这一部正在播/选中的那个文件名 */
const curFileName = computed(() => {
  const g: any = curGroup.value;
  const f: any = g ? fileForVariant(g) : detail.value?.files?.[0];
  return String((f && (f.n || f.path)) || '');
});

const drawerCtx: DrawerCtx = {
  detail, cast, isLocal, refreshing, detecting, interpOn, interpBlocked, interpTip,
  comments, commentText, preview, introEdit, introStart, introEnd, editing, editTitle,
  askOpen, askMsg, activeGroup, groupList, curGroup, hasGroups, qualityLabel,
  chipsOpen, chipsOverflow, indStyle, recList, gsegRef, chipsRef,
  detailBg, coverUrl, thumbUrl, castText, fmtScore, fmtTime, qLabel, probeText,
  segLabel, segLabelX, groupHead, groupCover, groupYear, hasManyEps, variantsOf, hasVariants, fileForVariant,
  play, playFile, playGroup, playVariantEp, openDetail, goFetch, interpNow, toggleInterp,
  startRename, saveRename, coverCands, coverPick, coverBusy, matchCover, doRefresh, runRefresh, detectIntro, openIntroEdit, saveIntro,
  pickQuality, postComment, askAnswer,
  heroTitle, heroCover, heroBg, srcLabel, srcPath, curFileName,
  curMeta, curGenres, curOverview, ratingCards,
}

const {
  mode: mountMode,
  list: mountList,
  dots: mountDots,
  load: loadMounts,
  setMode: setMountMode,
  toggle: toggleMount,
  save: saveMounts,
} = useMounts();
const mountOpen = ref(false);
const mountButton = ref<HTMLButtonElement | null>(null);

/** 切换网盘后：先存偏好，成功再重拉列表/推荐/角标（服务端按 mountMode 过滤 net 列表）。
 *  seq 防串台：连点几次时只让最后一次的请求链落到状态里，避免先发的慢请求把后发的结果盖回去。 */
let mountSeq = 0;
async function applyMount(): Promise<void> {
  const my = ++mountSeq;
  const r = await saveMounts();
  if (my !== mountSeq) return;
  if (!r.ok) {
    showToast('网盘偏好保存失败：' + (r.error || '未知错误'));
    void loadMounts(); // 回滚成服务端现在存的偏好，别让界面显示一个没存上的状态
    return;
  }
  refreshMountView();
}
function refreshMountView(): void {
  if (page.value === 1) {
    void load();
    void loadExtras();
  } else {
    page.value = 1;
  }
  void loadCounts();
}
async function syncMountSettings(): Promise<void> {
  await loadMounts();
  refreshMountView();
}
const cloudStatus = ref<Record<'baidu' | 'quark', string>>({ baidu: '', quark: '' });
function setCloudStatus(provider: 'baidu' | 'quark', message: string): void {
  cloudStatus.value[provider] = message;
  if (isDesktop && (message === '连接正常' || message === '授权已验证')) void syncResources([provider]);
}
function toggleMountMenu(event: MouseEvent): void {
  mountOpen.value = event.detail === 0 ? !mountOpen.value : true;
}
function closeMountOnBlur(event: FocusEvent): void {
  const next = event.relatedTarget;
  if (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next)) mountOpen.value = false;
}
function pickMount(k: string): void {
  setMountMode(k as any);
  void applyMount();
}
function onMountToggle(k: string): void {
  toggleMount(k);
  void applyMount();
}
void loadMounts();
</script>

<template>
  <div class="shell" :class="{ 'desktop-shell': isDesktop }">
    <DesktopSidebar v-if="isDesktop" :page="desktopPage" :net="counts.net ?? health?.counts.titles ?? null"
      :all="counts.all ?? health?.counts.allItems ?? null" :inert="!!detail"
      :service="err ? 'failed' : health?.ok ? 'online' : 'pending'" :diagnostics-open="showDiag"
      @navigate="desktopNavigate" @diagnose="openDesktopDiag" />
    <header v-show="!isDesktop || view === 'home'" class="bar">
      <div class="left">
        <button v-if="!isDesktop" class="btn ghost" :class="{ on: showFilters || hasFilter }" @mouseenter="hoverOpenFilters" @mouseleave="hoverCloseFilters" @click="toggleFilters">
          <i class="ic">≡</i>筛选
        </button>

        <div v-if="!isDesktop" class="seg" ref="segRef">
          <span class="segind" :style="segIndStyle" aria-hidden="true"></span>
          <button class="segbtn" :class="{ on: tab === 'net' }" @click="tab = 'net'; page = 1">
            网盘资源 <b>{{ counts.net ?? health?.counts.titles ?? '—' }}</b>
          </button>
          <button class="segbtn" :class="{ on: tab === 'all' }" @click="tab = 'all'; page = 1">
            全网资源 <b>{{ counts.all ?? health?.counts.allItems ?? '—' }}</b>
          </button>
        </div>
        <template v-else>
          <span class="desktop-context">{{ resourceLabel }}</span>
          <button type="button" class="desktop-refresh" :class="{ spinning: resourceBusy }"
            :disabled="resourceBusy || !resourceSources.length" :aria-label="'刷新' + resourceLabel"
            :title="resourceBusy ? '正在刷新' + resourceLabel : '刷新' + resourceLabel" @click="refreshResources">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5m5 0a8 8 0 0 0-14-5M4 17v-5h5m-5 0a8 8 0 0 0 14 5" /></svg>
          </button>
        </template>
      </div>

      <div class="center">
        <label class="desktop-search-field" v-if="isDesktop">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 15.5l5 5m-3.5-9a6 6 0 1 1-12 0 6 6 0 0 1 12 0z"/></svg>
          <input ref="searchField" v-model="qInput" class="search" aria-label="搜索片名或网盘名" placeholder="搜索片名或网盘名" />
          <kbd aria-hidden="true">Ctrl K</kbd>
        </label>
        <input v-else v-model="qInput" class="search" placeholder="搜索片名 / 网盘名…（或点 ✨ 用一句话找片）" />
        <button class="btn ghost nlbtn" :disabled="nlBusy" :title="'用一句话找片，例如：90 年代香港警匪片'" aria-label="用一句话找片" @click="runNl">
          {{ nlBusy ? '…' : isDesktop ? '✦' : '✨' }}
        </button>
      </div>

      <div class="right">
        <button v-if="isDesktop" class="btn ghost" :class="{ on: showFilters || hasFilter }" :aria-expanded="showFilters" @click="showFilters = !showFilters">筛选</button>
        <button v-if="!isDesktop" class="btn ghost" @click="toggleTheme"><i class="ic">◐</i>{{ theme === 'dark' ? '夜间' : '白天' }}</button>
        <button v-if="!isDesktop" class="btn ghost" :class="{ on: view === 'settings' }" title="参数" @click="view = view === 'settings' ? 'home' : 'settings'"><i class="ic">⚙</i>参数</button>
        <button v-if="!isDesktop" class="btn ghost" :class="{ on: showHist }" @mouseenter="hoverOpenHist" @mouseleave="hoverCloseHist" @click="toggleHist"><i class="ic">◷</i>历史</button>
        <div class="mdbox" @mouseenter="mountOpen = true" @mouseleave="mountOpen = false" @focusout="closeMountOnBlur">
          <button ref="mountButton" class="btn ghost" :class="{ on: mountOpen }" :aria-expanded="mountOpen" aria-controls="mount-options" @click="toggleMountMenu"><i class="ic">☁</i>网盘</button>
          <span class="dots">
            <i v-for="d in mountDots" :key="d.key" class="dot" :style="{ background: d.color }" :title="d.label"></i>
          </span>
          <div v-if="mountOpen" id="mount-options" class="mmenu">
            <div class="mmhead">网盘切换</div>
            <button v-for="m in MOUNT_CHOICES" :key="m.key" class="mitem" :class="{ on: mountMode === m.key }" @click="pickMount(m.key)">
              {{ m.label }}
            </button>
            <div class="mmsplit"></div>
            <label v-for="k in ['baidu', 'quark'] as const" :key="k" class="mcheck">
              <input type="checkbox" :checked="mountList.includes(k)" :disabled="mountMode !== 'multi'" @change="onMountToggle(k)" />
              {{ MOUNT_META[k].label }}
              <small v-if="cloudStatus[k]" class="dim">{{ cloudStatus[k] }}</small>
            </label>
          </div>
        </div>
        <div v-if="showHist" class="hist" @mouseenter="hoverOpenHist" @mouseleave="hoverCloseHist">
          <div class="histhead">最近播放</div>
          <div v-if="!hist.length" class="histempty">还没有播放记录</div>
          <button v-for="h in hist" :key="h.dav + (h.season || 0) + h.ep" class="hrow" @click="resume(h)">
            <img v-if="thumbUrl(h)" :src="thumbUrl(h)" alt="" />
            <span class="ht">
              <b>{{ h.title }}</b>
              <i>{{ h.ep ? (h.season ? '第' + h.season + '季 ' : '') + '第' + h.ep + '集' : '' }} · {{ histPercent(h) }}%</i>
            </span>
          </button>
        </div>
      </div>
    </header>

    <FilterPanel v-if="showFilters" v-model="filters"
      @mouseenter="!isDesktop && hoverOpenFilters()" @mouseleave="!isDesktop && hoverCloseFilters()"
      @close="showFilters = false" @clear="clearFilters" />

    <main v-show="!isDesktop || view === 'home'" class="main">
      <div v-if="isDesktop && (resourceError || resourceSources.some(resourceStatusText))" class="desktop-sync-status" role="status" aria-live="polite">
        <span v-if="resourceError">{{ resourceError }}</span>
        <template v-for="source in resourceSources" :key="source">
          <span v-if="resourceStatusText(source)">
            <b>{{ source === 'all' ? '全网目录' : MOUNT_META[source].label }} </b>{{ resourceStatusText(source) }}
          </span>
        </template>
      </div>
      <section v-if="!isDesktop || q || nlActive || loading || err || offline" class="status" role="status" aria-live="polite">
        <button v-if="!isDesktop" class="dot" :class="{ ok: health?.ok && !err, bad: !!err }" title="服务状态（点击看诊断）" aria-label="服务状态与诊断" @click="openDiag"></button>
        <template v-if="err">
          <b class="errtext">加载失败：{{ err }}</b>
          <button class="btn ghost retry" @click="load()">重试</button>
        </template>
        <template v-else-if="loading && !items.length">加载中…</template>
        <template v-else-if="loading">
          <b v-if="nlActive || q">{{ nlActive ? '语义结果' : '搜索结果' }} · 共 {{ total }} 条</b>
          <span class="dim">· 刷新中…</span>
        </template>
        <template v-else>
          <b v-if="nlActive || q">{{ nlActive ? '语义结果' : '搜索结果' }} · 共 {{ total }} 条</b>
          <span v-if="ms != null && !nlActive" class="dim">{{ nlActive || q ? '（' + ms + ' ms）' : '' }}</span>
          <span v-if="q && !nlActive" class="dim">· 关键词「{{ q }}」</span>
          <span v-if="offline" class="lanchip off" title="离线：显示的是上一次缓存的列表">离线</span>
          <span v-if="!isLocal" class="lanchip" title="mpv 播放只能在主机上发起；局域网内仅可浏览">局域网浏览模式</span>
          <span v-else-if="!isDesktop && health?.lan && health.lan.length" class="lanchip" :title="health.lan.join('\n')">局域网 {{ health.lan[0].replace('http://', '') }}</span>
        </template>
      </section>

      <section v-if="showDiag" id="service-diagnostics" class="diag">
        <div class="dhead"><b>服务诊断</b><button class="btn ghost" @click="showDiag = false">关闭</button></div>
        <p v-if="diagErr" class="errtext">读取失败：{{ diagErr }}</p>
        <template v-else-if="diag">
          <p v-if="diag.alert" class="errtext">看门狗告警：{{ diag.alert }}</p>
          <div class="drow"><span class="k">库文件</span><span class="v">{{ diag.db }}</span></div>
          <div class="drow"><span class="k">库大小</span><span class="v">{{ diag.dbSizeMB }} MB</span></div>
          <div class="drow"><span class="k">计数</span><span class="v">{{ diag.counts ? Object.entries(diag.counts).map(([k, v]) => k + ' ' + v).join(' · ') : '—' }}</span></div>
          <div class="drow"><span class="k">运行时长</span><span class="v">{{ Math.round((health?.uptimeSec || 0) / 60) }} 分钟</span></div>
          <div class="drow"><span class="k">错误日志</span><span class="v">{{ diag.logs.errors.length ? '最近 ' + diag.logs.errors.length + ' 行（logs/error.log）' : '无' }}</span></div>
          <pre v-if="diag.logs.access.length" class="dlog"><template v-for="(l, i) in diag.logs.access.slice(-8)" :key="i">{{ l }}<br /></template></pre>
        </template>
        <p v-else class="dim">读取中…</p>
      </section>

      <section v-if="showHero && heroItem" class="hero" @mouseenter="pauseHero" @mouseleave="resumeHero">
        <div class="hbg" :style="{ backgroundImage: (heroItem.backdrop || coverUrl(heroItem)) ? 'url(' + (heroItem.backdrop || coverUrl(heroItem)) + ')' : '' }"></div>
        <div class="hinfo">
          <h1>{{ heroItem.title }}</h1>
          <div class="hmeta">{{ [heroItem.year, heroItem.region, (heroItem.genres || []).slice(0, 3).join(' / ')].filter(Boolean).join(' · ') }}</div>
          <p class="hintro">{{ heroItem.overview }}</p>
          <div v-if="isDesktop" class="hactions">
            <button type="button" class="btn desktop-hero-primary" @click="openDetail(heroItem)">查看详情 <span aria-hidden="true">→</span></button>
            <button v-if="isLocal && heroCanPlay(heroItem)" type="button" class="btn desktop-hero-play" @click="playCard(heroItem)">▶ 播放</button>
          </div>
          <div class="hdots">
            <span v-for="(h, i) in hero" :key="h.id" :class="{ on: i === heroIdx }" @click="setHero(i)"></span>
          </div>
        </div>
        <div class="hside">
          <button v-for="h in heroSide" :key="'h' + h.id + ':' + (h.scope || '')" class="hcard" :class="{ on: h === heroItem }" @mouseenter="hoverHero(hero.indexOf(h))" @click="openDetail(h)">
            <span class="hposter">
              <img v-if="thumbUrl(h)" :src="thumbUrl(h)" alt="" />
              <i v-else></i>
            </span>
            <span class="ht">
              <b>{{ h.title }}</b>
              <i>{{ [h.year, h.kind].filter(Boolean).join(' · ') }}</i>
            </span>
            <span v-if="!isDesktop && isLocal && heroCanPlay(h)" class="hacts">
              <button class="hib" title="播放（补帧按该片默认/记忆自动选择）" @click.stop="playCard(h)">▶</button>
            </span>
            <span v-else-if="!isDesktop && isLocal && h._src === 'all'" class="hacts">
              <button class="hib fetch" title="获取资源" @click.stop="goFetch(h)">＋ 获取资源</button>
            </span>
            </button>
        </div>
      </section>

      <section v-if="nlExplain.length" class="nlbar">
        <span class="nltag">✨ 一句话找片</span>
        <span v-for="(e, i) in nlExplain" :key="i" class="nlchip">{{ e }}</span>
        <span class="dim" v-if="nlUsed">（{{ nlUsed === 'ollama' ? '本地模型' : '规则解析' }} · {{ nlMs }} ms）</span>
        <button class="btn ghost nlclear" @click="clearNl">清除</button>
      </section>

      <section v-if="tab === 'net' && showHero && recent.length" class="recent">
        <div class="rtitle">最近添加 <span class="dim">{{ recent.length }} 部</span></div>
        <div class="rrow">
          <MediaCard v-for="it in recent" :key="'r' + it._src + it.id + ':' + (it.scope || '')" :item="it" variant="recent"
            @open="openDetail" @play="playCard" @fetch="goFetch" />
        </div>
      </section>

      <div v-if="showHero" class="rtitle libtitle">资源库 <span class="dim">{{ total }} 部</span></div>

      <section class="grid">
        <MediaCard v-for="(it, i) in items" :key="it._src + ':' + it.id + ':' + (it.scope || '')" :item="it" :index="i"
          @open="openDetail" @play="playCard" @fetch="goFetch" />
        <template v-if="loading && !items.length">
          <article v-for="n in 12" :key="'sk' + n" class="card sk" aria-hidden="true">
            <div class="poster"><span class="skbar"></span></div>
            <div class="t"><span class="skline w70"></span></div>
            <div class="m"><span class="skline w40"></span></div>
          </article>
        </template>
        <article v-else-if="!items.length && err" class="empty">
          列表没加载出来：{{ err }}<button class="btn ghost" @click="load()">重试</button>
        </article>
        <article v-else-if="isDesktop && !items.length && !q && !hasFilter && !nlActive && page === 1" class="empty desktop-library-empty">
          <h2>{{ resourceBusy ? '正在加载' + resourceLabel : resourceLabel + '暂无资源' }}</h2>
          <p v-if="tab === 'net' && !resourceBusy">首次使用可以连接百度或夸克，并选择影片目录。</p>
          <div class="desktop-empty-actions">
            <button type="button" class="btn solid" :disabled="resourceBusy || !resourceSources.length" @click="refreshResources">
              {{ resourceBusy ? '加载中…' : '加载资源' }}
            </button>
            <template v-if="tab === 'net' && !resourceBusy">
              <button type="button" class="btn ghost" @click="openCloudSetup">连接网盘</button>
              <button type="button" class="btn ghost" @click="desktopNavigate('all')">浏览全网资源</button>
            </template>
          </div>
        </article>
        <article v-else-if="!items.length" class="empty">
          没有符合条件的内容<template v-if="hasFilter || q"> · <button class="btn ghost" @click="resetAll">清空筛选</button></template>
        </article>
      </section>

      <section v-if="!q && totalPages > 1" class="pager">
        <button class="btn ghost" :disabled="page <= 1" @click="goPage(1, true)">« 首页</button>
        <button class="btn ghost" :disabled="page <= 1" @click="goPage(page - 1)">上一页</button>
        <span class="pg">{{ page }} / {{ totalPages }}</span>
        <span class="jump">
          <input v-model="jumpInput" class="jumpin" inputmode="numeric" placeholder="页码" @keyup.enter="doJump" />
          <button class="btn ghost" @click="doJump">跳转</button>
        </span>
        <button class="btn ghost" :disabled="page >= totalPages" @click="goPage(page + 1, true)">下一页</button>
        <button class="btn ghost" :disabled="page >= totalPages" @click="goPage(totalPages, true)">尾页 »</button>
      </section>
    </main>

    <main v-if="isDesktop && view === 'recent'" class="main desktop-activity">
      <div class="desktop-page-heading"><h1>最近添加</h1><span v-if="recent.length">{{ recent.length }} 部</span></div>
      <section class="grid" aria-label="最近添加的资源">
        <MediaCard v-for="it in recent" :key="it.id + ':' + (it.scope || '')" :item="it" @open="openDetail" @play="playCard" @fetch="goFetch" />
        <p v-if="!recent.length" class="empty">片库暂时没有新资源。</p>
      </section>
    </main>

    <main v-if="isDesktop && view === 'history'" class="main desktop-activity">
      <div class="desktop-page-heading"><h1>播放历史</h1></div>
      <p v-if="historyBusy" class="desktop-feed-status" role="status">正在读取播放记录…</p>
      <div v-else-if="historyError" class="empty">读取播放记录失败 <button type="button" class="btn ghost" @click="loadHistory">重试</button></div>
      <p v-else-if="!hist.length" class="empty">还没有播放记录。</p>
      <div v-else class="desktop-history">
        <button v-for="h in hist" :key="h.dav + ':' + (h.season || 0) + ':' + h.ep" type="button" class="desktop-history-item" @click="resume(h)">
          <img v-if="thumbUrl(h)" :src="thumbUrl(h)" alt="" />
          <span class="desktop-history-copy">
            <strong>{{ h.title }}</strong>
            <span>{{ [h.season ? `第 ${h.season} 季` : '', h.ep ? `第 ${h.ep} 集` : '', `${histPercent(h)}%`].filter(Boolean).join(' · ') }}</span>
            <progress :value="histPercent(h)" max="100" aria-label="观看进度"></progress>
          </span>
          <span class="desktop-resume">▶ 继续播放</span>
        </button>
      </div>
    </main>

    <button v-if="showTop && !detail && view === 'home'" class="totop" :class="{ shifted: fetchTask.phase.value !== 'idle' }" title="返回顶部" aria-label="返回顶部" @click="scrollTopSmooth">↑</button>
  <FetchPanel :t="fetchTask" />

    <DetailDrawer :ctx="drawerCtx" />

    <SettingsPage v-if="view === 'settings'" :theme="theme" :connect="connectRequested" :library-status="resourceStatus"
      @close="view = 'home'" @mount-saved="syncMountSettings" @theme-change="setTheme" @cloud-status="setCloudStatus"
      @cloud-connected="onCloudConnected" @config-restored="onConfigRestored" />

    <DesktopUpdate v-if="isDesktop" />
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>
