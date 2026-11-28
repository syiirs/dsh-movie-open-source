<script setup lang="ts">
import { isDesktop, postDesktop, prepareRife, rifeError, rifePercent, rifeState, usesOptionalRife } from '../lib/desktop';
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client.ts';
import { showToast } from '../lib/toast.ts';
import CloudSettingsFields from './CloudSettingsFields.vue';
import DesktopCloudConnect from './DesktopCloudConnect.vue';
import DesktopConfigBackup from './DesktopConfigBackup.vue';
import DesktopCompanion from './DesktopCompanion.vue';
import type { DesktopPreferences, Drive, LibraryStatus } from '../../../../packages/shared/src/desktop-library';
import { interpolationPreference, preferredHeight, type DefaultInterpolation } from '../lib/playback-preferences';
import {
  MOUNT_CHOICES,
  MOUNT_KEYS,
  MOUNT_META,
  mountLocked,
  normalizeMounts,
  parseMountList,
  type MountMode,
} from '../composables/useMounts.ts';

/**
 * 设置页：所有可改项都在服务端 FIELDS 白名单里（apps/server/src/settings.ts），
 * 这里只负责渲染 + 收集改动，校验、备份、审计都在服务端做。
 */
const props = defineProps<{ theme: 'dark' | 'light'; connect?: boolean; libraryStatus?: LibraryStatus }>();
type CloudProvider = 'baidu' | 'quark';
const emit = defineEmits<{
  close: []; mountSaved: []; themeChange: [value: 'dark' | 'light']; cloudStatus: [provider: CloudProvider, message: string];
  cloudConnected: [provider: Drive]; configRestored: [];
}>();
const cloudProviders = ['baidu', 'quark'] as const;

interface FieldView {
  key: string;
  group: string;
  label: string;
  hint?: string;
  type: 'string' | 'number' | 'bool';
  secret?: boolean;
  min?: number;
  max?: number;
  def: string | number | boolean;
  effect: 'instant' | 'restart';
  value: string | number | boolean;
  set: boolean;
  source?: string;
  choices?: Array<{ value: string; label: string }>;
}

const loading = ref(true);
const saving = ref(false);
/** 首屏读取失败：整块换成错误提示（没有表单可救） */
const err = ref('');
/** 保存失败：只顶一条横幅，表单和用户填的值都留着，改完能直接重试 */
const saveErr = ref('');
const fields = ref<FieldView[]>([]);
const groups = ref<string[]>([]);
const readOnly = ref<Array<{ key: string; label: string; value: string }>>([]);
const updatedAt = ref('');
const updatedBy = ref('');
const draft = ref<Record<string, string | number | boolean>>({});
const realSecrets = ref<Record<string, string>>({});
const showSecret = ref<Record<string, boolean>>({});
const cloudVersion = ref(0);
const interp = ref(interpolationPreference());
const height = ref(preferredHeight());
const externalServices = [{ key: 'tmdb', label: 'TMDB' }, { key: 'ollama', label: 'Ollama' }, { key: 'openlist', label: 'OpenList' }] as const;
const connectionResult = ref<Record<string, string>>({});
const activeTest = ref('');
const knownGroups = ['外部服务', '网盘', '百度网盘', '夸克网盘', '换片与获取', '缓存与媒体', '服务运行'];
const desktopOptionalFields = new Set([
  'tmdbKey', 'tmdbProxy', 'ollamaEnabled', 'ollamaUrl', 'ollamaModel',
  'openlistUrl', 'openlistUser', 'openlistPass',
  'baiduMountPath', 'baiduLibraryDir', 'baiduTransferCookie', 'quarkMountPath', 'quarkLibraryDir',
  'transferTarget', 'pansouUrl', 'pansouToken', 'allowDowngrade',
]);

const byGroup = computed(() =>
  [...new Set([...knownGroups, ...groups.value])].filter(g => groups.value.includes(g))
    .map((g) => ({
      name: g,
      items: fields.value.filter((f) => f.group === g && (!isDesktop || desktopOptionalFields.has(f.key))),
    }))
    .filter((g) => g.items.length),
);
const dirtyKeys = computed(() => {
  const out: string[] = [];
  for (const [k, v] of Object.entries(draft.value)) {
    const f = fields.value.find((x) => x.key === k);
    if (!f) continue;
    if (String(v) !== String(f.value)) out.push(k);
  }
  return out;
});

function val(f: FieldView): string | number | boolean {
  const d = draft.value[f.key];
  return d === undefined ? f.value : d;
}
function setVal(f: FieldView, v: string | number | boolean): void {
  draft.value = { ...draft.value, [f.key]: v };
  // 用户开始改值就撤掉上一次保存失败的横幅，避免改好了提示还挂着
  if (saveErr.value) saveErr.value = '';
}
function shownValue(f: FieldView): string {
  const v = val(f);
  if (f.secret && !showSecret.value[f.key]) return String(v || '');
  const real = realSecrets.value[f.key];
  if (f.secret && real && v === f.value) return real;
  return String(v ?? '');
}
function onInput(f: FieldView, e: Event): void {
  const el = e.target as HTMLInputElement;
  if (f.type === 'bool') setVal(f, el.checked);
  else if (f.type === 'number') setVal(f, el.value === '' ? '' : Number(el.value));
  else setVal(f, el.value);
}
async function reveal(f: FieldView): Promise<void> {
  if (!f.secret) return;
  if (showSecret.value[f.key]) {
    showSecret.value = { ...showSecret.value, [f.key]: false };
    return;
  }
  try {
    const r: any = await api.settings(true, f.key);
    const row = (r.fields || []).find((x: FieldView) => x.key === f.key);
    realSecrets.value = { ...realSecrets.value, [f.key]: String(row?.value ?? '') };
    showSecret.value = { ...showSecret.value, [f.key]: true };
  } catch (e) {
    showToast('取原文失败：' + String((e as Error)?.message || e).slice(0, 60));
  }
}
async function load(): Promise<void> {
  loading.value = true;
  err.value = '';
  saveErr.value = '';
  try {
    const r: any = await api.settings(false);
    fields.value = r.fields || [];
    groups.value = r.groups || [];
    readOnly.value = r.readOnly || [];
    updatedAt.value = r.updatedAt || '';
    updatedBy.value = r.updatedBy || '';
    draft.value = {};
    realSecrets.value = {};
    showSecret.value = {};
    connectionResult.value = {};
    cloudVersion.value++;
  } catch (e) {
    err.value = String((e as Error)?.message || e).slice(0, 160);
  } finally {
    loading.value = false;
  }
}
async function save(): Promise<void> {
  const keys = dirtyKeys.value;
  if (!keys.length) {
    showToast('没有改动');
    return;
  }
  const patch: Record<string, unknown> = {};
  for (const k of keys) patch[k] = draft.value[k];
  saving.value = true;
  err.value = '';
  saveErr.value = '';
  try {
    const r: any = await api.patchSettings(patch);
    fields.value = r.fields || fields.value;
    updatedAt.value = r.updatedAt || updatedAt.value;
    updatedBy.value = r.updatedBy || updatedBy.value;
    draft.value = {};
    realSecrets.value = {};
    showSecret.value = {};
    if (keys.some(affectsConnection)) {
      cloudVersion.value++;
      connectionResult.value = {};
      const shared = keys.some(key => /^(openlist|dav)/.test(key));
      for (const provider of ['baidu', 'quark'] as const) {
        if (shared || keys.some(key => key.startsWith(provider))) emit('cloudStatus', provider, '连接已更新，待测试');
      }
    }
    if (keys.some((key) => isMountField(key) || affectsConnection(key))) emit('mountSaved');
    showToast(r.note ? String(r.note) : isDesktop ? '设置已保存' : `已保存 ${keys.length} 项`);
  } catch (e) {
    // 校验失败（如「画质探测并发 不能大于 16」）只有这一项非法：保留表单让用户改，不要整页清空
    saveErr.value = String((e as Error)?.message || e).slice(0, 200);
  } finally {
    saving.value = false;
  }
}
function resetAll(): void {
  const next: Record<string, string | number | boolean> = {};
  for (const f of fields.value) if (!f.secret && f.source !== '启动配置') next[f.key] = f.def;
  draft.value = next;
}

function discardDraft(): void {
  draft.value = {};
  saveErr.value = '';
}

const MOUNT_FIELD_KEYS = ['mountMode', 'mountList'];
function affectsConnection(key: string): boolean {
  return /^(openlist|dav|baidu|quark)/.test(key);
}
const connectionDirty = computed(() => dirtyKeys.value.some(affectsConnection));

async function testExternal(service: 'tmdb' | 'ollama' | 'openlist') {
  activeTest.value = service;
  try {
    const result = await api.testSettingsConnection(service);
    connectionResult.value[service] = result.message;
  } catch (error) {
    connectionResult.value[service] = String((error as Error).message || error);
  } finally {
    activeTest.value = '';
  }
}

function setInterp(value: DefaultInterpolation) {
  interp.value = value;
  localStorage.setItem('dshv2_interp_default', value);
}
function setHeight(value: number) {
  height.value = value;
  localStorage.setItem('dshv2_preferred_height', String(value));
}

function restorePreferences(prefs: DesktopPreferences) {
  emit('themeChange', prefs.theme);
  setInterp(prefs.interpolation);
  setHeight(prefs.height);
  void load();
  emit('configRestored');
}

function providerPath(provider: Drive, field: 'MountPath' | 'LibraryDir'): string {
  return String(fields.value.find(f => f.key === provider + field)?.value ?? (field === 'MountPath'
    ? '/' + provider : provider === 'baidu' ? '/video' : '/影视资源'));
}

function connected(provider: Drive) {
  void load();
  emit('cloudConnected', provider);
}

/** 网盘组用单选 + 复选渲染（与导航菜单同一套联动规则），其余字段仍走通用输入框 */
function isMountField(key: string): boolean {
  return MOUNT_FIELD_KEYS.includes(key);
}
function visibleItems(items: FieldView[]): FieldView[] {
  return items.filter((f) => !isMountField(f.key));
}
const mountModeField = computed(() => fields.value.find((f) => f.key === 'mountMode'));
const mountListField = computed(() => fields.value.find((f) => f.key === 'mountList'));
/** 两个字段的当前值都从 draft 派生，保存仍然只走 PATCH /api/settings */
const mountState = computed(() => {
  const mode = mountModeField.value ? val(mountModeField.value) : 'multi';
  const list = mountListField.value ? parseMountList(val(mountListField.value)) : [];
  return normalizeMounts(mode, list);
});
const mountMode = computed<MountMode>(() => mountState.value.mode);
const mountList = computed<string[]>(() => mountState.value.list);
const mountGrayed = computed(() => mountLocked(mountMode.value));
const desktopMountChoice = computed<MountMode>(() => {
  if (mountList.value.length > 1) return 'multi';
  return mountList.value.includes('quark') ? 'quark' : 'baidu';
});

function pickMountMode(m: MountMode, list = mountList.value): void {
  const n = normalizeMounts(m, list);
  if (mountModeField.value) setVal(mountModeField.value, n.mode);
  if (mountListField.value) setVal(mountListField.value, n.list.join(','));
}
function toggleMountKey(key: string): void {
  if (mountGrayed.value || !mountListField.value) return;
  const has = mountList.value.includes(key);
  const next = MOUNT_KEYS.filter((k) => (k === key ? !has : mountList.value.includes(k)));
  if (!next.length) return; // 多网盘模式至少留一个，和导航菜单的保存校验一致
  setVal(mountListField.value, next.join(','));
}

onMounted(load);
</script>

<template>
  <div class="setback" @click.self="emit('close')">
    <div class="setpage">
      <div class="seth">
        <div class="sett">
          <span class="settitle">{{ isDesktop ? '设置' : '参数设置' }}</span>
          <span v-if="!isDesktop && updatedAt" class="setmeta">上次修改 {{ updatedAt }}<template v-if="updatedBy"> · {{ updatedBy }}</template></span>
        </div>
        <button class="setx" title="关闭" @click="emit('close')">✕</button>
      </div>

      <div v-if="loading" class="setempty">读取中…</div>
      <div v-else-if="err" class="setempty seterr">
        <span>{{ err }}</span>
        <button v-if="isDesktop" type="button" class="btn ghost" @click="load">重试</button>
      </div>

      <div v-else class="setbody">
        <div v-if="saveErr" class="setalert" role="alert">{{ saveErr }}</div>

        <section v-if="isDesktop" class="setgroup desktop-settings-tools" aria-labelledby="desktop-settings-label">
          <div id="desktop-settings-label" class="setgt">客户端管理</div>
          <DesktopConfigBackup :preferences="{ theme: props.theme, interpolation: interp, height }"
            :disabled="saving || !!dirtyKeys.length" @restored="restorePreferences" />
          <DesktopCompanion />
          <div class="setrow">
            <div class="setlab"><span class="setname">网盘账号</span><span class="sethint">连接百度网盘或夸克网盘</span></div>
            <div class="desktop-settings-actions">
              <button type="button" class="btn ghost" @click="postDesktop('open-cloud')">管理网盘</button>
              <button type="button" class="btn ghost" @click="postDesktop('import-cloud')">导入网盘配置</button>
              <button type="button" class="btn ghost" @click="postDesktop('copy-cloud-password')">复制管理密码</button>
            </div>
          </div>
          <details class="desktop-settings-extra desktop-connection" :open="props.connect || undefined">
            <summary>连接网盘并选择影片目录</summary>
            <div class="desktop-cloud-grid">
              <DesktopCloudConnect v-for="provider in cloudProviders" :key="provider" :provider="provider"
                :mount-path="providerPath(provider, 'MountPath')" :library-dir="providerPath(provider, 'LibraryDir')"
                :state="props.libraryStatus?.[provider]" :disabled="saving || connectionDirty" @connected="connected" />
            </div>
          </details>
          <div v-if="mountModeField && mountListField" class="setrow">
            <div class="setlab">
              <label class="setname" for="desktop-mount-choice">网盘片库显示</label>
            </div>
            <div class="setin">
              <select id="desktop-mount-choice" class="setinput" :value="desktopMountChoice"
                @change="pickMountMode(($event.target as HTMLSelectElement).value as MountMode, [...MOUNT_KEYS])">
                <option value="multi">百度和夸克</option>
                <option value="baidu">只显示百度</option>
                <option value="quark">只显示夸克</option>
              </select>
            </div>
          </div>
          <div class="setrow">
            <div class="setlab"><span class="setname">软件更新</span></div>
            <button type="button" class="btn ghost" @click="postDesktop('check-updates')">检查更新</button>
          </div>
          <div v-if="usesOptionalRife" class="setrow">
            <div class="setlab">
              <span class="setname">补帧组件</span>
              <span class="sethint" role="status">{{ rifeState === 'ready' ? '可用' : rifeState === 'downloading' ? `正在准备 ${rifePercent}%` : rifeError || '启用补帧时自动下载' }}</span>
            </div>
            <button v-if="rifeState !== 'ready'" type="button" class="btn ghost" :disabled="rifeState === 'downloading'" @click="prepareRife()">
              {{ rifeState === 'downloading' ? '正在准备' : rifeState === 'failed' ? '重试下载' : '下载补帧组件' }}
            </button>
          </div>
        </section>

        <section class="setgroup">
          <div class="setgt">外观与播放</div>
          <div class="setrow">
            <label class="setlab" for="pref-theme">主题</label>
            <div class="setin"><select id="pref-theme" class="setinput" :value="props.theme"
              @change="emit('themeChange', ($event.target as HTMLSelectElement).value as 'dark' | 'light')">
              <option value="dark">夜间</option><option value="light">白天</option>
            </select></div>
          </div>
          <div class="setrow">
            <label class="setlab" for="pref-interp">默认补帧</label>
            <div class="setin"><select id="pref-interp" class="setinput" :value="interp"
              @change="setInterp(($event.target as HTMLSelectElement).value as DefaultInterpolation)">
              <option value="auto">自动</option><option value="on">开启</option><option value="off">关闭</option>
            </select></div>
          </div>
          <div class="setrow">
            <label class="setlab" for="pref-quality">分组首选画质</label>
            <div class="setin"><select id="pref-quality" class="setinput" :value="height"
              @change="setHeight(Number(($event.target as HTMLSelectElement).value))">
              <option value="0">自动选最佳</option><option value="2160">4K</option><option value="1080">1080P</option><option value="720">720P</option>
            </select></div>
          </div>
          <p class="sethint">外观与播放偏好保存在{{ isDesktop ? '当前客户端' : '当前浏览器' }}，已选过的影片画质优先。</p>
        </section>

        <component :is="isDesktop ? 'details' : 'div'" :class="{ 'desktop-settings-extra': isDesktop }">
          <summary v-if="isDesktop">网盘连接与附加服务</summary>
        <section v-for="g in byGroup" :key="g.name" class="setgroup">
          <div class="setgt">{{ g.name === '外部服务' ? 'API 与连接' : g.name === '服务运行' ? '高级 · 服务运行' : g.name }}</div>
          <div v-for="f in visibleItems(g.items)" :key="f.key" class="setrow">
            <div class="setlab">
              <label class="setname" :for="'setting-' + f.key">
                {{ f.label }}
                <em v-if="f.source === '启动配置'" class="settag">启动配置覆盖</em>
                <em v-else-if="f.effect === 'restart'" class="settag">重启生效</em>
                <em v-else-if="!isDesktop" class="settag instant">即时</em>
              </label>
              <span v-if="f.hint" class="sethint">{{ f.hint }}</span>
            </div>
            <div class="setin">
              <label v-if="f.type === 'bool'" class="setswitch">
                <input :id="'setting-' + f.key" type="checkbox" :checked="!!val(f)" @change="onInput(f, $event)" />
                <span>{{ val(f) ? '开' : '关' }}</span>
              </label>
              <select v-else-if="f.choices" :id="'setting-' + f.key" class="setinput" :value="val(f)"
                :disabled="f.source === '启动配置'" @change="setVal(f, ($event.target as HTMLSelectElement).value)">
                <option v-for="choice in f.choices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
              </select>
              <template v-else>
                <input
                  :id="'setting-' + f.key"
                  class="setinput"
                  :type="f.secret && !showSecret[f.key] ? 'password' : f.type === 'number' ? 'number' : 'text'"
                  :min="f.min"
                  :max="f.max"
                  :value="shownValue(f)"
                  :disabled="f.source === '启动配置'"
                  :autocomplete="f.secret ? 'new-password' : 'off'"
                  :placeholder="String(f.def ?? '')"
                  @input="onInput(f, $event)"
                />
                <button v-if="f.secret" class="seteye" @click="reveal(f)">
                  {{ showSecret[f.key] ? '隐藏' : '显示' }}
                </button>
              </template>
            </div>
          </div>
          <template v-if="g.items.some((f) => isMountField(f.key))">
            <div class="setrow">
              <div class="setlab">
                <span class="setname">网盘切换 <em class="settag instant">即时</em></span>
                <span class="sethint">多网盘：按勾选显示；单盘：只显示该盘</span>
              </div>
              <div class="setin">
                <label v-for="m in MOUNT_CHOICES" :key="m.key" class="setopt">
                  <input
                    type="radio"
                    name="setMountMode"
                    :value="m.key"
                    :checked="mountMode === m.key"
                    @change="pickMountMode(m.key)"
                  />
                  <span>{{ m.label }}</span>
                </label>
              </div>
            </div>
            <div class="setrow">
              <div class="setlab">
                <span class="setname">启用的网盘</span>
                <span class="sethint">多网盘模式下可自由勾选；单盘模式跟随上面的选择</span>
              </div>
              <div class="setin">
                <label v-for="k in MOUNT_KEYS" :key="k" class="setopt">
                  <input
                    type="checkbox"
                    :checked="mountList.includes(k)"
                    :disabled="mountGrayed"
                    @change="toggleMountKey(k)"
                  />
                  <span>{{ MOUNT_META[k].label }}</span>
                </label>
              </div>
            </div>
          </template>
          <div v-if="g.name === '外部服务'" class="settools">
            <template v-for="service in externalServices" :key="service.key">
              <button class="btn ghost" :disabled="!!activeTest || !!dirtyKeys.length"
                @click="testExternal(service.key)">测试 {{ service.label }}</button>
              <span v-if="connectionResult[service.key]" class="sethint" role="status">{{ connectionResult[service.key] }}</span>
            </template>
          </div>
          <CloudSettingsFields v-if="g.name === '百度网盘' || g.name === '夸克网盘'"
            :provider="g.name === '百度网盘' ? 'baidu' : 'quark'"
            :version="cloudVersion" :connection-dirty="connectionDirty || saving"
            @changed="emit('mountSaved')" @tested="(provider, message) => emit('cloudStatus', provider, message)" />
        </section>
        </component>

        <section v-if="!isDesktop" class="setgroup">
          <div class="setgt">运行信息</div>
          <div v-for="r in readOnly" :key="r.key" class="setrow">
            <div class="setlab"><span class="setname">{{ r.label }}</span></div>
            <div class="setin"><code class="setcode">{{ r.value }}</code></div>
          </div>
        </section>
      </div>

      <div v-if="!isDesktop || dirtyKeys.length" class="setf">
        <span v-if="!isDesktop" class="sethint">保存会先备份旧 settings.json（最多留 10 份），并在 logs/events.jsonl 记一条 settings.patch</span>
        <div class="setacts">
          <button v-if="isDesktop" class="btn ghost" :disabled="saving" @click="discardDraft">放弃更改</button>
          <template v-else>
            <button class="btn ghost" @click="resetAll">恢复常规默认</button>
            <button class="btn ghost" @click="load">重新读取</button>
          </template>
          <button class="btn solid" :disabled="saving || !dirtyKeys.length" @click="save">
            {{ saving ? '保存中…' : !isDesktop && dirtyKeys.length ? `保存 ${dirtyKeys.length} 项` : '保存' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
