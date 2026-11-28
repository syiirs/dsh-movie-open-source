<script setup lang="ts">
import { ref } from 'vue';
import type { DesktopPreferences } from '../../../../packages/shared/src/desktop-library';
import { api } from '../api/client';
import { saveDesktopConfig } from '../lib/desktop';

const props = defineProps<{ preferences: DesktopPreferences; disabled?: boolean }>();
const emit = defineEmits<{ restored: [preferences: DesktopPreferences] }>();
const mode = ref<'export' | 'import' | null>(null);
const encrypted = ref(false);
const password = ref('');
const document = ref<unknown>();
const fileName = ref('');
const busy = ref(false);
const error = ref('');
const notice = ref('');

function open(next: 'export' | 'import' | null) {
  mode.value = next;
  encrypted.value = false;
  password.value = '';
  document.value = undefined;
  fileName.value = '';
  error.value = '';
  notice.value = '';
}

async function choose(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  document.value = undefined;
  fileName.value = '';
  error.value = '';
  password.value = '';
  if (!file) return;
  try {
    if (file.size > 600 * 1024) throw new Error('备份文件过大');
    const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (parsed?.format !== 'dsh-config' || parsed.version !== 1) throw new Error('请选择 DSH 影视配置备份');
    document.value = parsed;
    fileName.value = file.name;
    encrypted.value = parsed.encrypted === true;
  } catch (e) {
    error.value = e instanceof SyntaxError ? '备份文件无法读取' : (e as Error).message;
  }
}

async function submit() {
  if (!mode.value || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (mode.value === 'export') {
      saveDesktopConfig(await api.exportDesktopConfig(props.preferences, encrypted.value, password.value));
      open(null);
    } else {
      const result = await api.importDesktopConfig(document.value, password.value);
      emit('restored', result.preferences);
      open(null);
      notice.value = result.warnings.length ? result.warnings.join(' ') : '已恢复配置';
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
    password.value = '';
  }
}
</script>

<template>
  <div class="setrow">
    <div class="setlab"><span class="setname">配置备份</span><span class="sethint">迁移网盘设置、外观和播放偏好</span></div>
    <div class="desktop-settings-actions">
      <button type="button" class="btn ghost" :disabled="disabled || busy" @click="open('import')">导入配置</button>
      <button type="button" class="btn ghost" :disabled="disabled || busy" @click="open('export')">导出配置</button>
    </div>
  </div>
  <form v-if="mode" class="desktop-setup-form" @submit.prevent="submit">
    <label v-if="mode === 'export'" class="setopt">
      <input v-model="encrypted" type="checkbox" :disabled="busy" /> 加密备份，包含网盘授权和服务密钥
    </label>
    <label v-else class="setlab">
      选择配置文件
      <input type="file" accept=".dshconfig" :disabled="busy" @change="choose" />
    </label>
    <label v-if="encrypted" class="setlab">
      {{ mode === 'export' ? '设置备份密码' : '输入备份密码' }}
      <input v-model="password" type="password" class="setinput" required minlength="8" maxlength="128" autocomplete="off" />
    </label>
    <p v-if="mode === 'import' && fileName" class="sethint">导入会更新这台设备的对应配置。</p>
    <p v-if="error" class="setalert" role="alert">{{ error }}</p>
    <div class="settools">
      <button type="submit" class="btn solid" :disabled="busy || (mode === 'import' && !document)">
        {{ busy ? '处理中…' : mode === 'export' ? '保存备份' : '确认导入' }}
      </button>
      <button type="button" class="btn ghost" :disabled="busy" @click="open(null)">取消</button>
    </div>
  </form>
  <p v-if="notice" class="sethint" role="status">{{ notice }}</p>
</template>
