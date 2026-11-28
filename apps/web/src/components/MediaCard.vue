<script setup lang="ts">
import { computed } from 'vue';
import { formatRating, posterBadges } from '@shared';
import { thumbUrl, qualityTags, epInfo, isLocalHost, type Item } from '../lib/media';
import { firstMediaRating } from '../lib/rating.ts';

const props = withDefaults(defineProps<{ item: Item; index?: number; variant?: 'grid' | 'recent' }>(), {
  variant: 'grid',
});
const emit = defineEmits<{ open: [Item]; play: [Item]; fetch: [Item] }>();

const isLocal = isLocalHost;
/** 顶部的「最近添加」行不显示「全网」角标，保持和资源库区分 */
const showAllBadge = computed(() => props.variant === 'grid');
const episodeBadge = computed(() => epInfo(props.item));
const rating = computed(() => firstMediaRating(props.item));
const scoreText = computed(() => formatRating(rating.value?.value));
const scoreTitle = computed(() => scoreText.value ? `${rating.value?.source || '来源未记录'} ${scoreText.value}` : undefined);
const delayStyle = computed(() => (props.variant === 'grid' ? { '--i': (props.index ?? 0) % 14 } : undefined));
</script>

<template>
  <article
    class="card"
    :style="delayStyle"
    role="button"
    tabindex="0"
    :aria-label="'查看详情：' + item.title"
    @click="emit('open', item)"
    @keydown.enter.prevent="emit('open', item)"
  >
    <div class="poster">
      <img
        v-if="thumbUrl(item)"
        :src="thumbUrl(item)"
        :alt="item.title"
        loading="lazy"
        @error="($event.target as HTMLImageElement).style.display = 'none'"
      />
      <span class="ph"></span>
      <span class="score" :title="scoreTitle">{{ scoreText || '暂无评分' }}</span>
      <span v-if="item.pop" class="pop">🔥 {{ item.pop }}</span>
      <span class="qtags"><i v-for="t in qualityTags(item)" :key="t">{{ t }}</i></span>
      <span v-if="item._src === 'all' && item.netDav" class="ownbadge">已收录</span>
      <span v-if="showAllBadge && item._src === 'all'" class="tagall">全网</span>
      <div class="pills">
        <span v-for="p in posterBadges(item)" :key="p.text" class="pill" :class="p.kind">{{ p.text }}</span>
      </div>
      <div v-if="item._src !== 'all' && isLocal" class="cacts">
        <button class="ib" title="播放（补帧按该片默认/记忆自动选择）" @click.stop="emit('play', item)">▶</button>
      </div>
      <div v-else-if="item._src === 'all' && item.netDav && isLocal" class="cacts">
        <button class="ib" title="播放（补帧按该片默认/记忆自动选择）" @click.stop="emit('play', item)">▶</button>
      </div>
      <button
        v-else-if="item._src === 'all' && isLocal"
        class="cacts one"
        title="站点搜索并转存到网盘"
        @click.stop="emit('fetch', item)"
      >
        ＋ 获取资源
      </button>
      <button
        v-else-if="item._src !== 'all'"
        class="cacts one off"
        title="局域网内仅可浏览，播放请在主机上发起"
      >
        仅浏览
      </button>
    </div>
    <div class="t">{{ item.title }}</div>
    <div class="m">
      <span>{{ [item.year, item.region, (item.genres || [])[0]].filter(Boolean).join(' · ') || '—' }}</span>
      <em v-if="episodeBadge" class="ep" :class="episodeBadge.tone">{{ episodeBadge.text }}</em>
    </div>
  </article>
</template>
