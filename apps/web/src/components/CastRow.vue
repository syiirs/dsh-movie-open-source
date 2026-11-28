<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { CastItem } from '../api/client';

/**
 * 圆形头像人员表。
 *
 * 展示规则（用户要求）：只有「取到人员表」且「头像真的能显示」才出现，否则整块不渲染。
 * 实现要点：
 *  - 容器先渲染（透明）让图片去加载；累计 MIN_OK 张 onload 成功才淡入；
 *  - HIDE_AFTER 毫秒内没攒够就整块移除，不留空位；
 *  - 不能用 v-if 把图片藏起来（那样永远加载不了，形成死锁）。
 */
const MIN_OK = 3;
const HIDE_AFTER = 4000;
const props = defineProps<{ items: CastItem[] }>();

const loaded = ref(0);
const hidden = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

const shown = computed(() =>
  (props.items || []).filter((p) => p && p.name && p.profile).slice(0, 8),
);
const enough = computed(() => shown.value.length >= MIN_OK);
const visible = computed(() => enough.value && !hidden.value);
const ready = computed(() => loaded.value >= MIN_OK);

function arm(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    if (loaded.value < MIN_OK) hidden.value = true;
  }, HIDE_AFTER);
}

watch(
  () => props.items,
  () => {
    loaded.value = 0;
    hidden.value = false;
    if (enough.value) arm();
  },
  { immediate: true },
);

onUnmounted(() => {
  if (timer) clearTimeout(timer);
});

function proxyOf(u: string): string {
  return '/img?u=' + encodeURIComponent(u);
}

function onLoad(): void {
  loaded.value += 1;
  if (loaded.value >= MIN_OK && timer) {
    clearTimeout(timer);
    timer = null;
  }
}
</script>

<template>
  <div v-if="visible" class="castrow" :class="{ 'castrow-ok': ready }">
    <div class="castrow-h">演员 / 主创</div>
    <div class="castrow-list">
      <div v-for="p in shown" :key="p.name" class="castcard">
        <img
          class="castavatar"
          :src="proxyOf(p.profile)"
          :alt="p.name"
          referrerpolicy="no-referrer"
          @load="onLoad"
        />
        <div class="castname">{{ p.name }}</div>
        <div v-if="p.role" class="castrole">{{ p.role }}</div>
      </div>
    </div>
  </div>
</template>
