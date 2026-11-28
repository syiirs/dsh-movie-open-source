<script setup lang="ts">
import { computed } from 'vue';
import { KINDS, GENRES, REGIONS, SORTS, type Filters } from '../lib/filters';

const model = defineModel<Filters>({ required: true });
const emit = defineEmits<{ close: []; clear: [] }>();

const f = computed(() => model.value);
function pick<K extends keyof Filters>(key: K, val: Filters[K]): void {
  model.value = { ...model.value, [key]: model.value[key] === val ? undefined : val };
}
</script>

<template>
  <section class="filters">
    <div class="row"><span class="k">类型</span>
      <button class="chip" :class="{ on: !f.kind }" @click="model = { ...model, kind: undefined }">全部</button>
      <button v-for="k in KINDS" :key="k" class="chip" :class="{ on: f.kind === k }" @click="pick('kind', k)">{{ k }}</button>
    </div>
    <div class="row"><span class="k">标签</span>
      <button class="chip" :class="{ on: !f.genre }" @click="model = { ...model, genre: undefined }">全部</button>
      <button v-for="g in GENRES" :key="g" class="chip" :class="{ on: f.genre === g }" @click="pick('genre', g)">{{ g }}</button>
    </div>
    <div class="row"><span class="k">地区</span>
      <button class="chip" :class="{ on: !f.region }" @click="model = { ...model, region: undefined }">全部</button>
      <button v-for="r in REGIONS" :key="r" class="chip" :class="{ on: f.region === r }" @click="pick('region', r)">{{ r }}</button>
    </div>
    <div class="row"><span class="k">评分</span>
      <button class="chip" :class="{ on: !f.scoreMin }" @click="model = { ...model, scoreMin: undefined }">全部</button>
      <button v-for="s in [9, 8, 7, 6]" :key="s" class="chip" :class="{ on: f.scoreMin === s }" @click="pick('scoreMin', s)">≥{{ s }}</button>
    </div>
    <div class="row"><span class="k">排序</span>
      <button v-for="s in SORTS" :key="s.v" class="chip" :class="{ on: f.sort === s.v }" @click="model = { ...model, sort: s.v }">{{ s.t }}</button>
    </div>
    <div class="row end">
      <button class="chip" @click="emit('clear')">重置</button>
      <button class="btn solid" @click="emit('close')">收起</button>
    </div>
  </section>
</template>
