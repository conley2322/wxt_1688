// 内置版本更新公告（远程 JSON 热更新）
// 数据在同目录 builtin-updates.json：既内置进插件，也是 GitHub 远程更新源。
// 后台「更新日志」展示时合并：远程/内置公告 + 本地手动发布的记录。
import updatesJson from './builtin-updates.json'

export const DEFAULT_BUILTIN_UPDATES = Array.isArray(updatesJson) ? updatesJson : []

export const DEFAULT_BUILTIN_UPDATES_URL =
  'https://raw.githubusercontent.com/conley2322/wxt_1688/standalone-local/wxt/utils/builtin-updates.json'

const STORAGE_KEY = 'builtinUpdatesRemoteV2'
const CHECK_KEY = 'builtinUpdatesCheckedAtV2'
const CHECK_INTERVAL = 6 * 60 * 60 * 1000 // 6 小时节流
const FETCH_TIMEOUT = 3000

function normalizeUpdates(input) {
  if (!Array.isArray(input)) throw new Error('更新日志必须是 JSON 数组')
  const list = input
    .filter(u => u && typeof u === 'object' && typeof u.version === 'string' && u.version.trim())
    .map(u => ({
      id: typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `remote-${u.version.trim()}`,
      version: u.version.trim(),
      title: String(u.title || '').trim(),
      content: String(u.content || ''),
      status: u.status === 'draft' ? 'draft' : 'published',
      created_by: String(u.created_by || 'Conley'),
      created_at: u.created_at || new Date().toISOString(),
      updated_at: u.updated_at || u.created_at || new Date().toISOString(),
    }))
  if (!list.length) throw new Error('更新日志 JSON 中没有有效记录')
  return list
}

export async function fetchBuiltinUpdates(url = DEFAULT_BUILTIN_UPDATES_URL) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT)
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return normalizeUpdates(JSON.parse(await res.text()))
  } finally {
    clearTimeout(timer)
  }
}

// 当前生效的内置公告：优先用远程缓存，没有则内置默认
export async function loadBuiltinUpdates() {
  try {
    const stored = await browser.storage.local.get(STORAGE_KEY)
    if (Array.isArray(stored[STORAGE_KEY]) && stored[STORAGE_KEY].length) return stored[STORAGE_KEY]
  } catch (e) {
    console.warn('[builtinUpdates] 读取远程缓存失败:', e)
  }
  return DEFAULT_BUILTIN_UPDATES
}

// 检查远程更新（6 小时节流；失败抛错由调用方决定是否静默）
export async function refreshBuiltinUpdatesFromRemote({ force = false } = {}) {
  const stored = await browser.storage.local.get([CHECK_KEY, STORAGE_KEY])
  const now = Date.now()
  if (!force && stored[CHECK_KEY] && now - stored[CHECK_KEY] < CHECK_INTERVAL) {
    return { updated: false, skipped: true }
  }
  try {
    const remote = await fetchBuiltinUpdates()
    // 两边都归一化后比较，避免默认数据缺 updated_at 导致误判为「远程有变化」而写入缓存
    const curList = Array.isArray(stored[STORAGE_KEY]) && stored[STORAGE_KEY].length
      ? stored[STORAGE_KEY]
      : DEFAULT_BUILTIN_UPDATES
    const cur = normalizeUpdates(curList)
    const def = normalizeUpdates(DEFAULT_BUILTIN_UPDATES)
    const changed = JSON.stringify(cur) !== JSON.stringify(remote)
    if (changed) {
      // 远程与内置默认一致时清掉缓存，避免无意义覆盖
      if (JSON.stringify(remote) === JSON.stringify(def)) {
        await browser.storage.local.remove(STORAGE_KEY)
      } else {
        await browser.storage.local.set({ [STORAGE_KEY]: remote })
      }
    }
    await browser.storage.local.set({ [CHECK_KEY]: now })
    return { updated: changed, count: remote.length }
  } catch (e) {
    // 失败不写 checkedAt，下次打开更新日志会重试
    throw e
  }
}
