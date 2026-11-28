<script setup lang="ts">
import { ref, watch } from 'vue';
import { updateDownload } from '../lib/desktop';

const dialog = ref<HTMLDialogElement | null>(null);
watch([dialog, updateDownload], ([element, download]) => {
  if (!element) return;
  if (download && !element.open) element.showModal();
  if (!download && element.open) element.close();
});
</script>

<template>
  <dialog ref="dialog" class="desktop-update" aria-labelledby="update-title" @cancel.prevent>
    <template v-if="updateDownload">
      <h2 id="update-title">正在更新至 {{ updateDownload.version }}</h2>
      <div class="desktop-update-status">
        <span>{{ updateDownload.percent === 100 ? '正在校验安装包' : '正在下载安装包' }}</span>
        <span>{{ updateDownload.percent }}%</span>
      </div>
      <progress max="100" :value="updateDownload.percent" aria-label="更新下载进度" />
    </template>
  </dialog>
</template>
