<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { companionDesktop } from '../lib/desktop';

type Settings = Awaited<ReturnType<NonNullable<typeof companionDesktop>>>;
const state = ref<Settings>();
const ip = ref('');
const busy = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval>;

async function ask(action = 'info', value?: string) {
  if (!companionDesktop || busy.value) return;
  const silent = action === 'info';
  busy.value = !silent;
  if (!silent) error.value = '';
  try {
    const current = await companionDesktop(action, value);
    state.value = current;
    if (!ip.value || !current.interfaces.some(row => row.address === ip.value)) {
      ip.value = current.interfaces[0]?.address || '';
    }
  } catch (e) {
    if (!silent) error.value = ((e as Error).message || '').replace(/^Error invoking remote method[^:]*: /u, '');
  } finally { busy.value = false; }
}
onMounted(() => {
  void ask();
  timer = setInterval(() => { if (state.value?.address) void ask(); }, 3000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <details v-if="companionDesktop" class="desktop-settings-extra">
    <summary>手机遥控与播放</summary>
    <div class="setrow">
      <div class="setlab">
        <label class="setname" for="companion-ip">局域网网卡</label>
        <span class="sethint">手机和电脑连接同一个局域网</span>
      </div>
      <div class="desktop-settings-actions">
        <select v-if="state?.interfaces.length" id="companion-ip" v-model="ip" class="setinput" :disabled="!!state?.address || busy">
          <option v-for="nic in state?.interfaces" :key="nic.address" :value="nic.address">{{ nic.name }} · {{ nic.address }}</option>
        </select>
        <button v-if="!state?.address" class="btn solid" :disabled="!ip || busy" @click="ask('start', ip)">开启连接</button>
        <button v-else class="btn ghost" :disabled="busy" @click="ask('stop')">关闭连接</button>
      </div>
    </div>
    <div v-if="state?.address" class="setrow">
      <div class="setlab">
        <span class="setname">电脑地址</span>
        <code class="setcode">{{ state.address }}</code>
      </div>
      <div class="setlab">
        <span class="setname">配对码</span>
        <code v-if="state.pair" class="setcode">{{ state.pair.code }}</code>
        <span v-else class="sethint">生成后在手机上输入</span>
      </div>
      <button class="btn ghost" :disabled="busy" @click="ask('code')">生成配对码</button>
    </div>
    <div v-for="device in state?.devices" :key="device.id" class="setrow">
      <span class="setname">{{ device.name }}</span>
      <button class="btn ghost" :disabled="busy" @click="ask('revoke', device.id)">解除配对</button>
    </div>
    <p v-if="error" class="setalert" role="alert">{{ error }}</p>
  </details>
</template>
