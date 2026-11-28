<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '../api/client.ts';
import { isDesktop } from '../lib/desktop';

type Value = string | number | boolean;
interface Field { key: string; label: string; type?: 'bool' | 'number'; secret?: boolean; value: Value; set?: boolean; choices?: string[]; min?: number; max?: number }
interface Drive { revision: string; driver: string; mount: string; active: boolean; fields: Field[] }
const props = defineProps<{ provider: 'baidu' | 'quark'; version: number; connectionDirty: boolean }>();
const emit = defineEmits<{ changed: []; tested: [provider: 'baidu' | 'quark', message: string] }>();
const drive = ref<Drive | null>(null);
const busy = ref(false);
const message = ref('');
const failed = ref(false);
const draft = ref<Record<string, Value>>({});
const changes = computed(() => Object.fromEntries(Object.entries(draft.value).filter(([key, value]) => {
  const field = drive.value?.fields.find(f => f.key === key);
  return field && value !== field.value && (!field.secret || value !== '');
})));

watch(() => props.version, () => {
  drive.value = null;
  draft.value = {};
  message.value = '';
});

async function run(action: () => Promise<void>) {
  busy.value = true;
  failed.value = false;
  message.value = '';
  try { await action(); } catch (error) {
    failed.value = true;
    message.value = String((error as Error).message || error);
  } finally { busy.value = false; }
}

function load() {
  return run(async () => {
    drive.value = await api.cloudSettings(props.provider);
    draft.value = {};
  });
}

function test() {
  return run(async () => {
    try {
      const r = await api.testSettingsConnection(props.provider);
      message.value = r.message;
      emit('tested', props.provider, '连接正常');
    } catch (error) {
      emit('tested', props.provider, '连接测试失败');
      throw error;
    }
  });
}

function save() {
  return run(async () => {
    if (!drive.value) return;
    drive.value = await api.patchCloudSettings(props.provider, drive.value.revision, changes.value);
    draft.value = {};
    message.value = '授权已保存并验证。更换账号或根目录后可重新导入索引。';
    emit('changed');
    emit('tested', props.provider, '授权已验证');
  });
}
</script>

<template>
  <div class="setcloud">
    <div class="settools">
      <button class="btn ghost" :disabled="busy || connectionDirty" @click="load">{{ isDesktop ? '编辑授权' : '读取 OpenList 驱动' }}</button>
      <button class="btn ghost" :disabled="busy || connectionDirty" @click="test">测试连接</button>
      <a v-if="!isDesktop" class="btn ghost" href="/openlist/@manage/storages" target="_blank" rel="noopener noreferrer">管理 OpenList 存储</a>
    </div>
    <p v-if="connectionDirty" class="sethint">先保存本页连接参数，再读取或测试。</p>
    <p v-if="message" :class="{ setalert: failed }" role="status">{{ message }}</p>
    <template v-if="drive">
      <p class="sethint">{{ drive.driver }} · {{ drive.mount }} · {{ drive.active ? '驱动运行中' : '请检查驱动状态' }}</p>
      <div v-for="field in drive.fields" :key="field.key" class="setrow">
        <label class="setlab" :for="provider + '-' + field.key">{{ field.label }}</label>
        <div class="setin">
          <input v-if="field.type === 'bool'" :id="provider + '-' + field.key" type="checkbox"
            :disabled="busy || connectionDirty" :checked="Boolean(draft[field.key] ?? field.value)"
            @change="draft[field.key] = ($event.target as HTMLInputElement).checked" />
          <select v-else-if="field.choices" :id="provider + '-' + field.key" class="setinput"
            :disabled="busy || connectionDirty" :value="draft[field.key] ?? field.value"
            @change="draft[field.key] = ($event.target as HTMLSelectElement).value">
            <option v-for="value in field.choices" :key="value" :value="value">{{ value }}</option>
          </select>
          <input v-else :id="provider + '-' + field.key" class="setinput" :type="field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'"
            :disabled="busy || connectionDirty" :value="draft[field.key] ?? field.value" autocomplete="off"
            :min="field.min" :max="field.max"
            :placeholder="field.secret && field.set ? '已设置，输入新值以替换' : ''"
            @input="draft[field.key] = field.type === 'number' ? ($event.target as HTMLInputElement).valueAsNumber : ($event.target as HTMLInputElement).value" />
        </div>
      </div>
      <div class="settools">
        <button class="btn solid" :disabled="busy || connectionDirty || !Object.keys(changes).length" @click="save">保存并验证驱动授权</button>
      </div>
    </template>
  </div>
</template>
