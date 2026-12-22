// 1688 列表页 DOM 适配规则（可热更新，不必重装插件）
// 规则数据在同目录 adapt-rules.json：既内置进插件，也作为 GitHub 远程更新源（改完推仓库，插件自动拉取）。
// 字段：
//   renderConfigs     卡片挂载规则：{ key, parent, child, mountSelf?, mountIntoCell? }
//   genericSelectors  常规规则全失效时的兜底扫描选择器
//   supplierSelectors 供应商名提取选择器（取 title 或文本）
//   offerIdAttrs      直接存放商品 ID 的属性名
import rulesJson from './adapt-rules.json'

export const DEFAULT_ADAPT_RULES = rulesJson

// 远程规则地址：指向本仓库 standalone-local 分支的 raw 文件；可在设置页改
export const DEFAULT_ADAPT_RULES_URL =
  'https://raw.githubusercontent.com/conley2322/wxt_1688/standalone-local/wxt/utils/adapt-rules.json'

const CHECK_INTERVAL = 6 * 60 * 60 * 1000 // 自动检查最短间隔：6 小时

function clone(obj) {
  return JSON.parse(JSON.stringify(obj))
}

function pickStrings(val) {
  if (!Array.isArray(val)) return null
  const out = val.filter(x => typeof x === 'string' && x.trim()).map(s => s.trim())
  return out.length ? out : null
}

// 校验并补全规则：非法/缺失字段回退默认值；完全无法解析时抛错供界面提示
export function normalizeAdaptRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('规则必须是 JSON 对象')
  }
  const out = clone(DEFAULT_ADAPT_RULES)
  if (typeof input.version === 'string' && input.version.trim()) out.version = input.version.trim()
  if (Array.isArray(input.renderConfigs)) {
    const cfgs = input.renderConfigs
      .filter(c => c && typeof c === 'object'
        && typeof c.parent === 'string' && c.parent.trim()
        && typeof c.child === 'string' && c.child.trim())
      .map(c => ({
        key: typeof c.key === 'string' && c.key.trim() ? c.key.trim() : 'search',
        parent: c.parent.trim(),
        child: c.child.trim(),
        ...(c.mountSelf ? { mountSelf: true } : {}),
        ...(c.mountIntoCell ? { mountIntoCell: true } : {}),
      }))
    if (!cfgs.length) throw new Error('renderConfigs 至少需要一条有效的 { parent, child } 规则')
    out.renderConfigs = cfgs
  }
  const gs = pickStrings(input.genericSelectors)
  if (gs) out.genericSelectors = gs
  const ss = pickStrings(input.supplierSelectors)
  if (ss) out.supplierSelectors = ss
  const oa = pickStrings(input.offerIdAttrs)
  if (oa) out.offerIdAttrs = oa
  return out
}

// content script / 设置页统一读取：storage 里有自定义规则就用自定义，否则内置默认
export async function loadAdaptRules() {
  try {
    const { adaptRules } = await browser.storage.local.get('adaptRules')
    if (adaptRules) return normalizeAdaptRules(adaptRules)
  } catch (e) {
    console.warn('[adaptRules] 读取自定义规则失败，回退内置规则:', e)
  }
  return clone(DEFAULT_ADAPT_RULES)
}

// 拉取并校验远程规则文件
export async function fetchAdaptRules(url) {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return normalizeAdaptRules(JSON.parse(await res.text()))
}

// 自动检查远程规则并应用：6 小时内不重复请求（force 可强制）。
// 成功返回 { updated, skipped?, version }；失败会写入 adaptRulesCheckError 并抛出。
export async function refreshAdaptRulesFromRemote({ force = false } = {}) {
  const stored = await browser.storage.local.get(['adaptRulesUrl', 'adaptRules', 'adaptRulesCheckedAt', 'adaptRulesCheckError'])
  const url = (stored.adaptRulesUrl || DEFAULT_ADAPT_RULES_URL).trim() || DEFAULT_ADAPT_RULES_URL
  const now = Date.now()
  // 成功检查间隔 6 小时；上次失败则 30 分钟后重试
  const interval = stored.adaptRulesCheckError ? 30 * 60 * 1000 : CHECK_INTERVAL
  if (!force && stored.adaptRulesCheckedAt && now - stored.adaptRulesCheckedAt < interval) {
    return { updated: false, skipped: true }
  }
  try {
    const remote = await fetchAdaptRules(url)
    const cur = stored.adaptRules ? normalizeAdaptRules(stored.adaptRules) : DEFAULT_ADAPT_RULES
    const changed = JSON.stringify(cur) !== JSON.stringify(remote)
    if (changed) {
      // 远程与内置默认一致时清掉自定义覆盖，避免状态一直显示「自定义」
      if (JSON.stringify(remote) === JSON.stringify(DEFAULT_ADAPT_RULES)) {
        await browser.storage.local.remove('adaptRules')
      } else {
        await browser.storage.local.set({ adaptRules: remote })
      }
    }
    await browser.storage.local.set({ adaptRulesCheckedAt: now, adaptRulesCheckError: '' })
    return { updated: changed, version: remote.version }
  } catch (e) {
    await browser.storage.local.set({ adaptRulesCheckedAt: now, adaptRulesCheckError: e.message || String(e) })
    throw e
  }
}
