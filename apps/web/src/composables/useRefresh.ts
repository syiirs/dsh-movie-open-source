import { ref, watch, type Ref } from 'vue';
import { api } from '../api/client.ts';
import type { Toast } from './useIntro.ts';

/** 画质标签的短写法；探测结果与预览卡片共用。 */
export function qLabel(q: string): string {
  return q === '4K' ? '4K' : q === '1080P' ? '1080P' : q || '—';
}

/**
 * 换片（补全资源）两步走：先 `refresh-preview` 探测候选，人看一眼再 `refresh` 真换。
 * 换片先转存和校验，再切换索引，最后清理旧目录。
 */
export function useRefresh(opts: {
  detail: Ref<any>;
  showToast: Toast;
  requireOnline: () => boolean;
}) {
  const { detail, showToast, requireOnline } = opts;

  const refreshing = ref(false);
  const preview = ref<any>(null);
  let previewOwner: unknown = null;
  watch(detail, () => {
    preview.value = null;
    previewOwner = null;
  }, { flush: 'sync' });

  async function doRefresh(): Promise<void> {
    if (!requireOnline()) return;
    const it = detail.value;
    if (!it || refreshing.value) return;
    refreshing.value = true;
    preview.value = null;
    showToast('正在探测站点资源…（约 30–60 秒）');
    try {
      const r = await api.refreshPreview(String(it.dav || it.id));
      if (detail.value !== it) return;
      if (!r?.cand?.link) {
        showToast('没找到可用资源：' + (r?.err || '候选没有可用链接'));
        return;
      }
      previewOwner = it;
      preview.value = r;
    } catch (e: any) {
      if (detail.value === it) showToast('探测失败：' + String(e?.message || e));
    } finally {
      refreshing.value = false;
    }
  }

  async function runRefresh(): Promise<void> {
    const it = detail.value;
    if (!it || refreshing.value || !requireOnline()) return;
    const link = preview.value?.cand?.link;
    if (previewOwner !== it || typeof link !== 'string' || !link.trim()) {
      showToast('请先预览并确认这部片的候选');
      return;
    }
    refreshing.value = true;
    showToast('正在补全：转存 → 校验 → 更新索引 → 清理旧目录…');
    try {
      const r = await api.refresh(String(it.dav || it.id), link);
      if (r.ok) {
        showToast('补全完成：' + (r.warn || r.newDav || ''));
        preview.value = null;
        setTimeout(() => location.reload(), r.warn ? 3500 : 1200);
      } else {
        showToast('补全失败：' + (r.err || r.stage || '未知'));
      }
    } catch (e: any) {
      showToast('补全失败：' + String(e?.message || e));
    } finally {
      refreshing.value = false;
    }
  }

  return { refreshing, preview, doRefresh, runRefresh };
}
