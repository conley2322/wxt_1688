// 屏蔽页面 URL：命中后内容脚本不注入任何插件 UI（内置默认 + 设置页自定义）
// 规则写法：域名（cart.1688.com）、域名+路径（www.1688.com/page/x.htm）、通配符（*://*.1688.com/cart*）、# 注释

export const DEFAULT_BLOCKED_URLS = ['cart.1688.com']

function escapeRegExp(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

export function matchBlockedUrl(href, patterns) {
  let u
  try { u = new URL(href) } catch { return false }
  const host = u.hostname.toLowerCase()
  const hostPath = (host + u.pathname).toLowerCase()
  for (const raw of patterns || []) {
    const p = String(raw || '').trim()
    if (!p || p.startsWith('#')) continue
    if (p.includes('*')) {
      const re = new RegExp('^' + p.split('*').map(escapeRegExp).join('.*') + '$', 'i')
      if (re.test(u.href) || re.test(hostPath) || re.test(host)) return true
      continue
    }
    if (p.includes('://')) {
      if (u.href.toLowerCase().startsWith(p.toLowerCase())) return true
      continue
    }
    if (p.includes('/')) {
      if (hostPath.startsWith(p.toLowerCase().replace(/^\/+/, ''))) return true
      continue
    }
    const d = p.toLowerCase()
    if (host === d || host.endsWith('.' + d) || host.startsWith(d + '.')) return true
  }
  return false
}

export async function loadCustomBlockedUrls() {
  try {
    const { blockedUrls } = await browser.storage.local.get('blockedUrls')
    return Array.isArray(blockedUrls) ? blockedUrls : []
  } catch {
    return []
  }
}

export async function isPageBlocked(href = location.href) {
  const custom = await loadCustomBlockedUrls()
  return matchBlockedUrl(href, [...DEFAULT_BLOCKED_URLS, ...custom])
}
