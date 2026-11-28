<script setup lang="ts">
import type { DesktopPage } from '../lib/desktop';

defineProps<{
  page: DesktopPage; net: number | null; all: number | null;
  service: 'online' | 'failed' | 'pending'; diagnosticsOpen: boolean;
}>();
const emit = defineEmits<{ navigate: [page: DesktopPage]; diagnose: [] }>();
const serviceLabels = { online: '服务正常', failed: '服务异常', pending: '服务状态待确认' };

const pages = [
  { key: 'net', label: '网盘片库', icon: 'M3 7h18v12H3z M2 4h20 M9 11h6' },
  { key: 'all', label: '全网资源', icon: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2c5 5 5 15 0 20 M12 2c-5 5-5 15 0 20' },
  { key: 'recent', label: '最近添加', icon: 'M4 12v8h16v-8 M4 12l3-6h10l3 6 M4 12h4l2 3h4l2-3h4 M12 2v8 M9 7l3 3 3-3' },
  { key: 'history', label: '播放历史', icon: 'M3 11a9 9 0 1 1 2.5 7 M3 5v6h6 M12 7v5l3 2' },
] as const;
</script>

<template>
  <aside class="desktop-sidebar">
    <button type="button" class="desktop-brand" title="返回网盘片库" aria-label="DSH 影视，返回网盘片库" @click="emit('navigate', 'net')">
      <span class="desktop-mark" aria-hidden="true">▶</span><span class="desktop-brand-text">DSH 影视</span>
    </button>
    <nav class="desktop-nav" aria-label="片库导航">
      <button v-for="entry in pages" :key="entry.key" type="button" :title="entry.label"
        :aria-label="entry.label" :aria-current="page === entry.key ? 'page' : undefined" @click="emit('navigate', entry.key)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="entry.icon" /></svg>
        <span class="desktop-nav-text">{{ entry.label }}</span>
        <span v-if="entry.key === 'net' && net != null" class="desktop-nav-count" aria-hidden="true">{{ net.toLocaleString('zh-CN') }}</span>
        <span v-if="entry.key === 'all' && all != null" class="desktop-nav-count" aria-hidden="true">{{ all.toLocaleString('zh-CN') }}</span>
      </button>
    </nav>
    <div class="desktop-sidebar-footer desktop-nav">
      <button type="button" class="desktop-service" :class="service" :aria-expanded="diagnosticsOpen"
        :title="serviceLabels[service] + ' · 查看诊断'" :aria-label="serviceLabels[service] + '，查看诊断'" @click="emit('diagnose')">
        <span class="desktop-service-dot" aria-hidden="true"></span>
        <span class="desktop-nav-text">{{ serviceLabels[service] }}</span>
      </button>
      <nav class="desktop-nav desktop-nav-footer" aria-label="客户端管理">
        <button type="button" title="设置" aria-label="设置" :aria-current="page === 'settings' ? 'page' : undefined" @click="emit('navigate', 'settings')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16 M8 4v4 M16 10v4 M10 16v4" /></svg>
          <span class="desktop-nav-text">设置</span>
        </button>
      </nav>
    </div>
  </aside>
</template>
