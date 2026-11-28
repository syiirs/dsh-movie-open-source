<script setup lang="ts">
import { computed, ref, watch } from 'vue';

/**
 * 「获取资源」任务面板。
 *
 * 展开态贴在右下角（右边缘对齐内容栏），可以缩小成小条挂在后台；
 * 缩/弹由 useFetchTask 的状态机决定（只有「等你确认」和「任务结束」会自动弹回）。
 */
const props = defineProps<{ t: any }>();

const t = props.t;
const picked = ref(0);

watch(
  () => t.cands.value.length,
  () => {
    picked.value = 0;
  },
);

const hasCands = computed(() => t.cands.value.length > 0);
const canConfirm = computed(() => t.phase.value === 'await_confirm' && hasCands.value);
const progressText = computed(() => {
  const p = t.phase.value;
  if (p === 'previewing' || p === 'transferring') return t.stageText.value + '…';
  if (p === 'await_confirm') return '等你确认';
  if (p === 'done') return '完成';
  if (p === 'failed') return '失败';
  return '';
});

function pick(i: number): void {
  picked.value = i;
}
function onConfirm(): void {
  t.confirm(t.cands.value[picked.value]);
}
</script>

<template>
  <div v-if="t.phase.value !== 'idle'" class="fetchwrap">
    <!-- 展开态 -->
    <div v-if="!t.minimized.value" class="fetchpanel">
      <div class="fph">
        <span class="fptitle">{{ t.title.value }}</span>
        <span class="fpphase" :class="{ ok: t.phase.value === 'done', bad: t.phase.value === 'failed' }">
          {{ progressText }}
        </span>
        <button class="fpicon" title="缩小到右下角" @click="t.minimize()">—</button>
        <button class="fpicon" title="关闭" @click="t.close()">✕</button>
      </div>

      <div v-if="t.busy.value" class="fpbar"><i /></div>

      <div v-if="canConfirm" class="fpcands">
        <div class="fplabel">站点候选（点一行选中）</div>
        <div
          v-for="(c, i) in t.cands.value"
          :key="c.href || i"
          class="fpcand"
          :class="{ on: picked === i }"
          @click="pick(i)"
        >
          <span class="fps">{{ c.s }}</span>
          <span class="fpt">{{ c.text }}</span>
          <span class="fpm">{{ c.quality || '—' }} · {{ c.eps || '—' }} 集</span>
        </div>
      </div>

      <div v-if="t.phase.value === 'done'" class="fpresult">
        <div class="fprow"><span>新目录</span><b>{{ t.result.value?.dav }}</b></div>
        <div class="fprow"><span>体积</span><b>{{ t.result.value?.sizeGB || '—' }} GB</b></div>
        <div class="fprow"><span>索引</span><b>{{ t.result.value?.added ? '已新增' : '已更新' }}</b></div>
        <div v-if="t.result.value?.warning" class="fprow">{{ t.result.value.warning }}</div>
      </div>

      <div v-if="t.phase.value === 'failed' && t.err.value" class="fperr">{{ t.err.value }}</div>

      <div v-if="t.logs.value.length" class="fplogs">
        <div v-for="(l, i) in t.logs.value.slice(0, 6)" :key="i">{{ l }}</div>
      </div>

      <div class="fpacts">
        <button v-if="canConfirm" class="btn solid" @click="onConfirm">确认获取</button>
        <button v-if="t.busy.value || canConfirm" class="btn ghost" @click="t.cancel()">取消</button>
        <button v-if="t.phase.value === 'done' || t.phase.value === 'failed'" class="btn ghost" @click="t.close()">关闭</button>
      </div>
    </div>

    <!-- 缩小态：挂在右下角的小条 -->
    <div v-else class="fetchchip" @click="t.expand()">
      <span class="fcdot" :class="{ live: t.busy.value }" />
      <span class="fpchip-t">{{ t.title.value }}</span>
      <span class="fpchip-p">{{ progressText }}</span>
      <button class="fpicon" title="取消任务" @click.stop="t.cancel()">✕</button>
    </div>
  </div>
</template>
