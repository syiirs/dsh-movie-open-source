import { computed, ref } from 'vue'
import { api, type TvStatusInfo } from '../api/client'
import { prefetchThumbs, type Item } from '../lib/media'
import { type Filters } from '../lib/filters'
import { isSeries, seriesStatusFields } from '@shared'

/**
 * 列表域：页签 / 分页 / 搜索词 / 筛选 / 数据加载 / TMDB 时序补全。
 *
 * 只负责「拿到列表并补齐卡片所需字段」，不含任何模板与滚动交互——
 * 首屏轮播（hero/recent）、页签滑块、搜索防抖的时机仍留在 App.vue，
 * 因为它们和 DOM 测量、键盘焦点绑在一起。
 */
export function useList() {
  const tab = ref<'net' | 'all'>('net')
  const items = ref<Item[]>([])
  const total = ref(0)
  const page = ref(1)
  const size = 28
  const ms = ref<number | null>(null)
  const q = ref('')
  const qInput = ref('')
  const filters = ref<Filters>({ sort: 'score' })
  const loading = ref(false)
  const err = ref('')

  const tvCache = new Map<string, Promise<TvStatusInfo>>()
  let requestId = 0
  const tvKey = (it: Item) => JSON.stringify([it.kind, it.title, it.year])

  function needsTv(it: Item): boolean {
    return it.scope !== 'movie' && isSeries(it) && Date.now() - (Number(it.tvSnapshotAt) || 0) > 7 * 86_400_000
  }

  function applyTv(it: Item, info: TvStatusInfo) {
    if (!info) return
    const fields = seriesStatusFields({ title: String(it.title) }, info)
    Object.assign(it, fields, { publishedEpisodes: fields.publishedEpisodes ?? it.publishedEpisodes,
      totalUnits: fields.totalSeasons || (fields.totalSeasons === null && !fields.tvStatus ? null : it.totalUnits) })
  }

  /** 网盘剧集优先使用 API 集数和状态，多个卡片共用同一次请求。 */
  async function decorateTv(list: Item[]) {
    const todo = list.filter((it) => it.title && (tvCache.has(tvKey(it)) || needsTv(it)))
    if (!todo.length) return
    let i = 0
    const worker = async () => {
      while (i < todo.length) {
        const it = todo[i++]
        const key = tvKey(it)
        let result = tvCache.get(key)
        if (!result) {
          result = api.tvStatus(it.title, it.year, it.kind).then((r) => r.info).catch(() => null)
          tvCache.set(key, result)
        }
        const info = await result
        if (!info && tvCache.get(key) === result) tvCache.delete(key)
        applyTv(it, info)
      }
    }
    await Promise.all(Array.from({ length: Math.min(5, todo.length) }, worker))
  }

  async function load() {
    const id = ++requestId
    const source = tab.value
    const term = q.value.trim()
    loading.value = true
    err.value = ''
    try {
      if (term) {
        const r = await api.search(term, 50, filters.value)
        if (id !== requestId) return
        ms.value = r.ms
        items.value = [...r.net.map((x) => ({ ...x, _src: 'net' })), ...r.all.map((x) => ({ ...x, _src: 'all' }))]
        total.value = items.value.length
      } else {
        const r = await api.list({ tab: source, page: page.value, size, ...filters.value })
        if (id !== requestId) return
        items.value = r.items.map((x) => ({ ...x, _src: source }))
        total.value = r.total
        ms.value = (r as any).ms ?? null
      }
      void decorateTv(items.value)
      prefetchThumbs(items.value, 48)
    } catch (e: any) {
      if (id === requestId) err.value = String(e?.message || e)
    } finally {
      if (id === requestId) loading.value = false
    }
  }

  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / size)))

  const hasFilter = computed(() => {
    const f = filters.value
    return !!(f.kind || f.genre || f.region || f.yearFrom || f.yearTo || f.scoreMin)
  })

  /** 只重置筛选，不动搜索词与页签 */
  function clearFilters() {
    filters.value = { sort: 'score' }
  }

  return {
    tab, items, total, page, size, ms, q, qInput, filters, loading, err,
    needsTv, applyTv, decorateTv, load, totalPages, hasFilter, clearFilters,
  }
}
