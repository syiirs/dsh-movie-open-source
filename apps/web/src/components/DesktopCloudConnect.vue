<script setup lang="ts">
import { ref, watch } from 'vue';
import type { Drive, LibraryProgress } from '../../../../packages/shared/src/desktop-library';
import { api } from '../api/client';

const props = defineProps<{ provider: Drive; mountPath: string; libraryDir: string; state?: LibraryProgress; disabled?: boolean }>();
const emit = defineEmits<{ connected: [provider: Drive] }>();
const mount = ref(props.mountPath);
const library = ref(props.libraryDir);
const newAccount = ref(false);
const clientId = ref('');
const secret = ref('');
const token = ref('');
const cookie = ref('');
const busy = ref(false);
const error = ref('');

watch(() => [props.mountPath, props.libraryDir], ([m, l]) => {
  mount.value = m;
  library.value = l;
});

async function connect() {
  if (busy.value || props.disabled) return;
  busy.value = true;
  error.value = '';
  const credentials: Record<string, string> | undefined = !newAccount.value ? undefined : props.provider === 'baidu'
    ? { client_id: clientId.value, client_secret: secret.value, refresh_token: token.value }
    : { cookie: cookie.value };
  try {
    await api.connectDesktopCloud(props.provider, mount.value.trim(), library.value.trim(), credentials);
    clientId.value = secret.value = token.value = cookie.value = '';
    newAccount.value = false;
    emit('connected', props.provider);
  } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
</script>

<template>
  <form class="desktop-setup-form" @submit.prevent="connect">
    <div class="setgt">{{ provider === 'baidu' ? '百度网盘' : '夸克网盘' }}</div>
    <label class="setlab">挂载路径<input v-model="mount" class="setinput" required maxlength="256" /></label>
    <label class="setlab">影片目录<input v-model="library" class="setinput" required maxlength="256" placeholder="/" /></label>
    <label class="setopt"><input v-model="newAccount" type="checkbox" /> 新增授权</label>
    <template v-if="newAccount && provider === 'baidu'">
      <p class="sethint">填写百度开放平台的应用凭据，以及该应用授权后生成的刷新令牌。</p>
      <label class="setlab">OAuth Client ID<input v-model="clientId" class="setinput" required autocomplete="off" /></label>
      <label class="setlab">OAuth Client Secret<input v-model="secret" class="setinput" type="password" required autocomplete="off" /></label>
      <label class="setlab">刷新令牌<input v-model="token" class="setinput" type="password" required autocomplete="off" /></label>
    </template>
    <template v-if="newAccount && provider === 'quark'">
      <p class="sethint">登录自己的夸克网盘网页版后，在浏览器开发者工具的「网络」中复制网盘请求的 Cookie。</p>
      <label class="setlab">夸克 Cookie<input v-model="cookie" class="setinput" type="password" required autocomplete="off" /></label>
    </template>
    <div class="settools">
      <button type="submit" class="btn solid" :disabled="busy || disabled || state?.phase === 'loading'">
        {{ busy ? '正在验证…' : '连接并同步' }}
      </button>
    </div>
    <p v-if="error" class="setalert" role="alert">{{ error }}</p>
    <p v-else-if="state?.message" class="sethint" role="status">{{ state.message }}</p>
    <p v-else-if="state?.updatedAt" class="sethint">上次同步 {{ state.count }} 条</p>
  </form>
</template>
