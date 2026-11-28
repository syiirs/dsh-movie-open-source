import { computed, ref, watch, type Ref } from 'vue';
import { api } from '../api/client.ts';
import { buildPlayUrl } from '@shared';
import type { Item } from '../lib/media';
import { bestVariant, hasVariants as hv, variantsOf } from '../lib/variants.ts';
import { openPlayback, prepareRife, rifeError, rifePercent, rifeReady, rifeState } from '../lib/desktop';

/**
 * 详情页「补帧 + 播放入口」这一簇逻辑。
 *
 * 从 App.vue 抽出来：这块以前和列表/筛选/详情加载混在一个 setup 里，
 * 现在只依赖「当前详情」和「当前分组」两样东西，单独可读、可测。
 */
import { interpolationPreference } from '../lib/playback-preferences';

export interface DetailViewDeps {
  detail: Ref<any>;
  showToast: (msg: string) => void;
  /** 当前选中的分组（季/部），由调用方持有 */
  curGroup: () => any;
  /** 当前选中的画质档位，由调用方持有 */
  qualityLabel: Ref<string | null>;
  /** 是否展示分组（多季/多部 / 单组多集），由调用方持有 */
  hasGroups: () => boolean;
}

export function useDetailView(deps: DetailViewDeps) {
  const { detail, showToast, curGroup, qualityLabel, hasGroups } = deps;

  /* ===== 补帧开关 ===== */
  const interpOn = ref(false);
  const askOpen = ref(false);
  const askMsg = ref('');
  let savingInterp = false;
  let askResolve: ((v: boolean) => void) | null = null;

  function askConfirm(message: string): Promise<boolean> {
    askMsg.value = message;
    askOpen.value = true;
    return new Promise<boolean>((resolve) => {
      askResolve = resolve;
    });
  }
  function askAnswer(v: boolean): void {
    askOpen.value = false;
    const r = askResolve;
    askResolve = null;
    if (r) r(v);
  }
  function interpKey(d: any): string {
    return 'mpv_interp:' + String(d?.dav || d?.id || '');
  }
  function specialInterpKey(d: any, g: any): string {
    return `${interpKey(d)}:special:${encodeURIComponent(g.specialId)}`;
  }
  function variantInterpKey(d: any, g: any, label: string): string {
    const key = g.specialId ? specialInterpKey(d, g) : `${interpKey(d)}:${g.type}:${g.no ?? 0}`;
    return `${key}:${label}`;
  }

  const detailTags = computed<string[]>(() => ((detail.value?.tags || []) as string[]).map((x) => String(x)));
  const interpBlocked = computed(() => currentVariant() ? variantBlocked() : detailTags.value.includes('60fps'));
  const interpIs4K = computed(() => {
    const v = currentVariant();
    const is4K = v ? /4K/i.test(String(v.label || '')) || Number(v.h || 0) >= 2000 : detailTags.value.includes('4K');
    return is4K && !interpBlocked.value;
  });
  const interpTip = computed(() => {
    if (interpBlocked.value) return '该片源已达到 60fps，无需补帧';
    if (rifeState.value === 'downloading') return `正在准备补帧组件 ${rifePercent.value}%`;
    if (!rifeReady.value) return '首次开启时自动下载补帧组件';
    if (interpIs4K.value) return interpOn.value ? '补帧已开启（4K 片源，可能卡顿）' : '4K 片源，开启补帧可能引起卡顿';
    return interpOn.value ? '补帧已开启' : '补帧未开启';
  });

  function currentVariant(): any | null {
    const g: any = curGroup();
    const vs = variantsOf(g);
    if (!vs.length) return null;
    return vs.find((v: any) => v.label === qualityLabel.value) || bestVariant(g);
  }
  function variantBlocked(): boolean {
    const v = currentVariant();
    return !!v && (Number(v.fps || 0) >= 59 || /60fps/i.test(String(v.label || '')));
  }
  function loadInterp(): void {
    const d = detail.value;
    if (!d || d._src === 'all') {
      interpOn.value = false;
      return;
    }
    const g = curGroup();
    const v = currentVariant();
    const label = v?.label;
    const variant = label && hv(g) ? localStorage.getItem(variantInterpKey(d, g, label)) : null;
    const special = g?.specialId ? localStorage.getItem(specialInterpKey(d, g)) : null;
    const oldSpecialVariant = g?.specialId && label ? localStorage.getItem(`${interpKey(d)}:${g.type}:${g.no ?? 0}:${label}`) : null;
    const group = g?.interp === 0 || g?.interp === 1 ? String(g.interp) : null;
    const legacyVariant = label ? localStorage.getItem(interpKey(d) + ':' + label) : null;
    const saved = variant ?? special ?? oldSpecialVariant ?? group ?? legacyVariant ?? localStorage.getItem(interpKey(d));
    const pref = interpolationPreference();
    interpOn.value = rifeReady.value && !interpBlocked.value && (saved != null ? saved === '1' : pref === 'auto' ? !interpIs4K.value : pref === 'on');
  }
  watch(rifeReady, loadInterp);
  function interpNow(): 0 | 1 {
    return interpOn.value && !interpBlocked.value ? 1 : 0;
  }
  async function toggleInterp(): Promise<void> {
    const d = detail.value;
    if (!d || interpBlocked.value || askOpen.value || savingInterp) return;
    const g = curGroup();
    const selectedQuality = qualityLabel.value;
    const stillSelected = () => detail.value === d && curGroup() === g && qualityLabel.value === selectedQuality;
    if (!interpOn.value && interpIs4K.value) {
      const ok = await askConfirm('这是 4K 片源，开启补帧可能引起卡顿（画面更顺滑但更吃 CPU/GPU）。是否继续开启？');
      if (!ok || !stillSelected()) return;
    }
    const next: 0 | 1 = interpOn.value ? 0 : 1;
    if (next && !rifeReady.value) {
      savingInterp = true;
      showToast('正在准备补帧组件，可继续原画播放');
      try {
        if (!(await prepareRife())) { showToast(rifeError.value || '补帧组件下载失败'); return; }
        if (!stillSelected()) return;
      } finally {
        savingInterp = false;
      }
    }
    if (g && hv(g)) {
      const label = currentVariant()?.label;
      if (!label) return;
      localStorage.setItem(variantInterpKey(d, g, label), String(next));
    } else if (g?.specialId) {
      localStorage.setItem(specialInterpKey(d, g), String(next));
    } else if (g && hasGroups()) {
      // 有分组（多季/多部）：只改当前组，并同步库与 overrides
      savingInterp = true;
      try {
        await api.setInterp({ dav: String(d.dav || d.id), type: String(g.type || 'season'), no: Number(g.no ?? 0), interp: next });
        g.interp = next;
      } catch (e: any) {
        showToast('补帧设置保存失败：' + String(e?.message || e));
        return;
      } finally {
        savingInterp = false;
      }
    } else {
      localStorage.setItem(interpKey(d), next ? '1' : '0');
    }
    if (stillSelected()) interpOn.value = next === 1;
  }

  /** 默认补帧：60fps 关（无需）；4K 关（防卡顿）；其余开 */
  function interpDefaultOf(it: any): 0 | 1 {
    if (!rifeReady.value) return 0;
    const tags = ((it?.tags || []) as string[]).map(String);
    if (tags.includes('60fps')) return 0;
    const pref = interpolationPreference();
    if (pref !== 'auto') return pref === 'on' ? 1 : 0;
    if (tags.includes('4K')) return 0;
    return 1;
  }

  /* ===== 播放入口 ===== */
  function play(it: Item, interp: 0 | 1, opts: { season?: number; ep?: number; file?: string } = {}) {
    if (it.scope === 'movie') return playFirst(it, interp);
    const group = curGroup();
    const season = group?.type === 'season' ? Number(group.sea || group.no) || undefined : opts.season;
    const url = buildPlayUrl({ dav: it.dav || it.id, interp, mode: 'season', season, scope: it.scope, start: opts.ep ?? 1, file: opts.file });
    openPlayback(url);
  }

  /** 把 probe 元数据压成一行，用于 chips 的 title 提示 */
  function probeText(f: any): string {
    const p = f && f.probe;
    if (!p) return '';
    if (p.err) return '探测失败：' + p.err;
    const parts: string[] = [];
    if (p.w && p.h) parts.push(p.w + '×' + p.h);
    if (p.fps) parts.push(Math.round(p.fps) + 'fps');
    if (p.hdr) parts.push(p.hdr);
    if (p.vc) parts.push(String(p.vc).toUpperCase());
    if (Array.isArray(p.ac) && p.ac.length) parts.push(p.ac.length + ' 音轨（' + p.ac.join('/') + '）');
    if (p.dur) parts.push(Math.round(p.dur / 60) + ' 分钟');
    if (p.br) parts.push(Math.round(p.br / 1000) + ' Mbps');
    return parts.join(' · ');
  }

  function fileOfEp(g: any, ep: number): any {
    const fs = (g && g.files) || [];
    return fs.find((x: any) => Number(x.ep) === Number(ep)) || fs[0] || null;
  }

  function playFirst(it: any, interp: 0 | 1): void {
    if (it._src === 'all' && it.netDav) {
      const link = it.netLink;
      const season = link?.group?.type === 'season' ? link.season || link.group.no : undefined;
      const file = link?.file;
      openPlayback(buildPlayUrl({ dav: it.netDav, interp, scope: link?.scope,
        mode: file ? undefined : 'season', start: file ? undefined : 1, file, season }));
      return;
    }
    const f = (it.files || [])[0];
    const fp = f && (f.path || f.p);
    if (fp) {
      playFile(it, String(fp), interp);
      return;
    }
    if (it.scope) {
      showToast('此卡片没有可播放的文件');
      return;
    }
    play(it, interp);
  }

  function playFile(it: Item, file: string, interp: 0 | 1): void {
    openPlayback(buildPlayUrl({ dav: it.dav || it.id, interp, file, scope: it.scope }));
  }

  /** 轮播侧栏：只有网盘条目、或「全网但网盘已收录」的条目才能直接播放 */
  function heroCanPlay(it: any): boolean {
    if (!it) return false;
    if (it._src !== 'all') return true;
    return !!(it.netDav || it.dav);
  }

  return {
    interpOn,
    askOpen,
    askMsg,
    askConfirm,
    askAnswer,
    interpKey,
    interpBlocked,
    interpIs4K,
    interpTip,
    currentVariant,
    variantBlocked,
    loadInterp,
    interpNow,
    toggleInterp,
    interpDefaultOf,
    play,
    probeText,
    fileOfEp,
    playFirst,
    playFile,
    heroCanPlay,
  };
}
