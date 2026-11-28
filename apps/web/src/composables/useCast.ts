import { ref, watch, type Ref } from 'vue';
import { api, type CastItem } from '../api/client';

/**
 * 详情页人员表。只在打开详情时拉一次（服务端有 7 天缓存）。
 * 取不到（没匹配到 TMDB / 网络失败）就保持空数组，模板据此不渲染。
 */
export function useCast(detail: Ref<any>) {
  const cast = ref<CastItem[]>([]);
  const castLoading = ref(false);
  let seq = 0;

  watch(
    detail,
    async (d) => {
      const my = ++seq;
      cast.value = [];
      const title = String(d?.title || '').trim();
      if (!title) {
        castLoading.value = false;
        return;
      }
      castLoading.value = true;
      try {
        const r = await api.cast({
          dav: String(d?.dav || ''),
          title,
          year: Number(d?.year) || undefined,
          kind: String(d?.kind || '') || undefined,
        });
        if (my !== seq) return;
        cast.value = (r.items || []).filter((x) => x && x.name);
      } catch {
        if (my === seq) cast.value = [];
      } finally {
        if (my === seq) castLoading.value = false;
      }
    },
    { immediate: true },
  );

  return { cast, castLoading };
}
