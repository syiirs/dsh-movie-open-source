import { onUnmounted, ref } from 'vue';
import type { LibrarySource, LibraryStatus } from '../../../../packages/shared/src/desktop-library';
import { api } from '../api/client';
import { isDesktop } from '../lib/desktop';

const sources = ['all', 'baidu', 'quark'] as const;

export function useDesktopLibrary(onUpdated: () => void) {
  const status = ref<LibraryStatus>({ all: { phase: 'idle' }, baidu: { phase: 'idle' }, quark: { phase: 'idle' } });
  const networkError = ref('');
  let timer: number | undefined;
  let version = 0;
  let stopped = false;

  function observe(next: LibraryStatus): void {
    window.clearTimeout(timer);
    const changed = sources.some(key => next[key].updatedAt && next[key].updatedAt !== status.value[key].updatedAt);
    status.value = next;
    if (changed) onUpdated();
    if (sources.some(key => next[key].phase === 'loading')) timer = window.setTimeout(poll, 1200);
  }

  async function poll(): Promise<void> {
    if (!isDesktop || stopped) return;
    const request = ++version;
    try {
      const result = await api.desktopLibrary();
      if (stopped || request !== version) return;
      networkError.value = '';
      observe(result);
    } catch {
      if (stopped || request !== version) return;
      networkError.value = '暂时无法读取同步状态';
      if (sources.some(key => status.value[key].phase === 'loading')) timer = window.setTimeout(poll, 3000);
    }
  }

  async function sync(targets: LibrarySource[]): Promise<void> {
    if (!isDesktop || stopped) return;
    window.clearTimeout(timer);
    const request = ++version;
    try {
      const result = await api.syncDesktopLibrary(targets);
      if (stopped || request !== version) return;
      networkError.value = '';
      observe(result);
    } catch (error) {
      if (stopped || request !== version) return;
      networkError.value = String((error as Error).message || '启动同步失败');
      if (sources.some(key => status.value[key].phase === 'loading')) timer = window.setTimeout(poll, 3000);
    }
  }

  onUnmounted(() => {
    stopped = true;
    window.clearTimeout(timer);
  });
  return { status, networkError, poll, sync };
}
