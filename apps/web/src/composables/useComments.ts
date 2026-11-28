import { ref, type Ref } from 'vue';
import { api } from '../api/client.ts';
import type { Toast } from './useIntro.ts';

/** 豆瓣/猫眼短评：只读展示 + 发表一句。 */
export function useComments(opts: { detail: Ref<any>; showToast: Toast }) {
  const { detail, showToast } = opts;

  const comments = ref<any[]>([]);
  const commentText = ref('');

  async function loadComments(): Promise<void> {
    const it = detail.value;
    comments.value = [];
    if (!it) return;
    try {
      const r = await api.comments(String(it.title || ''));
      if (detail.value === it) comments.value = r.items || [];
    } catch {
      if (detail.value === it) comments.value = [];
    }
  }

  async function postComment(): Promise<void> {
    const it = detail.value;
    const text = commentText.value.trim();
    if (!it || !text) return;
    try {
      const r = await api.comment({ title: String(it.title || ''), text });
      if (detail.value !== it) return;
      if (r.ok !== false) {
        commentText.value = '';
        await loadComments();
        showToast('已发表');
      } else {
        showToast('发表失败');
      }
    } catch (e: any) {
      showToast('发表失败：' + String(e?.message || e));
    }
  }

  return { comments, commentText, loadComments, postComment };
}
