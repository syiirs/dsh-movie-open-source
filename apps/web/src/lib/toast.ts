import { ref } from 'vue';

/**
 * 全局轻提示。做成模块级单例（不是 composable），
 * 因为播放、改名、片头、评论等各处都要能直接 `showToast(...)`，
 * 而这些模块之间不该互相 import。
 */
export const toast = ref('');

let timer: ReturnType<typeof setTimeout> | null = null;

export const TOAST_MS = 4200;

export function showToast(msg: string): void {
  toast.value = msg;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    toast.value = '';
  }, TOAST_MS);
}
