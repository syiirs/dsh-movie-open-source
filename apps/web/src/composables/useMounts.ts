import { computed, ref } from 'vue';
import { api } from '../api/client';

/** 网盘元信息：颜色绑定网盘，圆点用它 */
export const MOUNT_META: Record<string, { label: string; color: string }> = {
  baidu: { label: '百度网盘', color: '#2f7bff' },
  quark: { label: '夸克网盘', color: '#8b5cf6' },
};
export const MOUNT_CHOICES = [
  { key: 'multi', label: '多网盘' },
  { key: 'baidu', label: '百度网盘' },
  { key: 'quark', label: '夸克网盘' },
] as const;

export type MountMode = 'multi' | 'baidu' | 'quark';

export const MOUNT_KEYS = ['baidu', 'quark'] as const;

/** 逗号分隔的 mountList（设置接口里是字符串）→ 合法网盘键数组 */
export function parseMountList(raw: unknown): string[] {
  return String(raw ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((k) => !!MOUNT_META[k]);
}

/**
 * 单选 / 复选联动（导航菜单与设置页共用，别再各写一套状态机）：
 * - 单盘：勾选只留该盘（单盘模式下一个盘就是唯一可见项）；
 * - 多网盘：保留已勾选，空则回落到两个都选。
 */
export function normalizeMounts(mode: unknown, list: string[]): { mode: MountMode; list: string[] } {
  const m: MountMode = mode === 'baidu' || mode === 'quark' ? mode : 'multi';
  if (m !== 'multi') return { mode: m, list: [m] };
  const picked = Array.from(new Set(list.filter((k) => !!MOUNT_META[k])));
  return { mode: m, list: picked.length ? picked : [...MOUNT_KEYS] };
}

/** 单盘模式下网盘复选框置灰（导航菜单与设置页共用） */
export function mountLocked(mode: unknown): boolean {
  return normalizeMounts(mode, []).mode !== 'multi';
}

function readValues(r: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // 设置接口返回的是 { fields: [{ key, value }] }
  if (Array.isArray(r?.fields)) {
    for (const f of r.fields) if (f && f.key) out[String(f.key)] = f.value;
  }
  // 兼容可能的 values/settings 形态
  const src = r?.values || r?.settings?.values || r?.settings;
  if (src && typeof src === 'object') Object.assign(out, src);
  return out;
}

export function useMounts() {
  const mode = ref<MountMode>('multi');
  const list = ref<string[]>(['baidu', 'quark']);
  const busy = ref(false);

  const dots = computed(() =>
    list.value.filter((k) => MOUNT_META[k]).map((k) => ({ key: k, ...MOUNT_META[k] })),
  );

  async function load(): Promise<void> {
    try {
      const v = readValues(await api.settings());
      const n = normalizeMounts(v.mountMode, parseMountList(v.mountList));
      mode.value = n.mode;
      list.value = n.list;
    } catch {
      /* 读不到就用默认 */
    }
  }

  function setMode(m: MountMode): void {
    const n = normalizeMounts(m, list.value);
    mode.value = n.mode;
    list.value = n.list;
  }

  function toggle(key: string): void {
    if (mode.value !== 'multi') return;
    list.value = list.value.includes(key)
      ? list.value.filter((k) => k !== key)
      : [...list.value, key];
  }

  /** 保存偏好：把错误交给调用方（App 里要弹 toast + 回滚），别在 await 链上留未处理的 rejection */
  async function save(): Promise<{ ok: boolean; error?: string }> {
    if (mode.value === 'multi' && !list.value.length) {
      return { ok: false, error: '至少选一个网盘' };
    }
    busy.value = true;
    try {
      await api.patchSettings({ mountMode: String(mode.value), mountList: list.value.join(',') });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message || e).slice(0, 80) };
    } finally {
      busy.value = false;
    }
  }

  return { mode, list, dots, busy, load, setMode, toggle, save };
}
