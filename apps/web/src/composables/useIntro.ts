import { ref, type Ref } from 'vue';
import { api } from '../api/client.ts';

export type Toast = (msg: string) => void;

/** 秒 → `m:ss`，片头编辑与检测结果都用它。 */
export function fmtTime(s: unknown): string {
  const v = Number(s || 0);
  if (!v) return '0:00';
  const m = Math.floor(v / 60);
  const sec = Math.floor(v % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * 片头（跳过 OP）检测与手工设置。
 * 依赖外部的 `detail`（当前详情）与 `showToast`，其余自持。
 */
export function useIntro(opts: { detail: Ref<any>; showToast: Toast }) {
  const { detail, showToast } = opts;

  const detecting = ref(false);
  const introEdit = ref(false);
  const introStart = ref<number | null>(null);
  const introEnd = ref<number | null>(null);

  async function detectIntro(): Promise<void> {
    const it = detail.value;
    if (!it || detecting.value) return;
    detecting.value = true;
    showToast('正在抽取同组多集音频找共同片头…（约 30–120 秒）');
    try {
      const r = await api.introDetect(String(it.dav || it.id));
      if (r.ok && r.end > r.start) {
        it.introStart = r.start;
        it.introEnd = r.end;
        showToast(`已识别片头：${fmtTime(r.start)}–${fmtTime(r.end)}，起播自动跳过`);
      } else {
        showToast('没检测到固定片头：' + (r.reason || r.stage || '未找到共同片段'));
      }
    } catch (e: any) {
      showToast('检测失败：' + String(e?.message || e));
    } finally {
      detecting.value = false;
    }
  }

  function openIntroEdit(): void {
    const it: any = detail.value;
    introStart.value = Number(it?.introStart || 0);
    introEnd.value = Number(it?.introEnd || 0);
    introEdit.value = true;
  }

  async function saveIntro(): Promise<void> {
    const it: any = detail.value;
    if (!it) return;
    const s = Number(introStart.value || 0);
    const e = Number(introEnd.value || 0);
    if (!(e > s)) {
      showToast('片头结束时间要大于开始时间');
      return;
    }
    try {
      await api.setIntro(String(it.dav || it.id), s, e);
      it.introStart = s;
      it.introEnd = e;
      introEdit.value = false;
      showToast(`片头已设为 ${fmtTime(s)}–${fmtTime(e)}`);
    } catch (err: any) {
      showToast('保存失败：' + String(err?.message || err));
    }
  }

  return { detecting, introEdit, introStart, introEnd, detectIntro, openIntroEdit, saveIntro };
}
