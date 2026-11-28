import { computed, ref } from 'vue';
import { authApi } from '../api/client';

export interface AuthUser {
  id: string;
  username: string;
  nickname?: string;
  avatar?: string;
  settings?: Record<string, unknown>;
}

const TOKEN_KEY = 'dsh_token';
const token = ref<string>(localStorage.getItem(TOKEN_KEY) || '');
const user = ref<AuthUser | null>(null);
const busy = ref(false);
const err = ref('');

/** 网盘 → 圆点颜色（固定绑定，不开放自定义） */
export const MOUNT_META: Record<string, { label: string; color: string }> = {
  baidu: { label: '百度网盘', color: '#2f7bff' },
  quark: { label: '夸克网盘', color: '#8b5cf6' },
};

function setToken(t: string) {
  token.value = t || '';
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export function useAuth() {
  const mounts = computed<string[]>(() => {
    const v = (user.value?.settings as any)?.mounts;
    return Array.isArray(v) ? v.filter((x: any) => MOUNT_META[String(x)]) : ['baidu'];
  });

  const dots = computed(() =>
    mounts.value.map((m) => ({ key: m, color: MOUNT_META[m].color, label: MOUNT_META[m].label })),
  );

  async function load() {
    if (!token.value) return;
    try {
      const r = await authApi.me();
      user.value = r.user;
    } catch {
      setToken('');
      user.value = null;
    }
  }

  async function login(username: string, password: string) {
    busy.value = true;
    err.value = '';
    try {
      const r = await authApi.login({ username, password });
      setToken(r.token);
      user.value = r.user;
      return true;
    } catch (e: any) {
      err.value = String(e?.message || e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function register(username: string, password: string, nickname?: string) {
    busy.value = true;
    err.value = '';
    try {
      const r = await authApi.register({ username, password, nickname });
      setToken(r.token);
      user.value = r.user;
      return true;
    } catch (e: any) {
      err.value = String(e?.message || e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function logout() {
    try {
      if (token.value) await authApi.logout();
    } catch {
      /* 忽略 */
    }
    setToken('');
    user.value = null;
  }

  /** 网盘偏好：随账号保存 */
  async function saveMountPrefs(mountMode: string, list: string[]) {
    const settings = { ...(user.value?.settings || {}), mountMode, mounts: list };
    user.value = { ...(user.value as AuthUser), settings };
    if (!token.value) return;
    try {
      const r = await authApi.patchMe({ settings: { mountMode, mounts: list } });
      user.value = r.user;
    } catch (e) {
      err.value = String((e as any)?.message || e);
    }
  }

  return { token, user, busy, err, mounts, dots, load, login, register, logout, saveMountPrefs };
}
