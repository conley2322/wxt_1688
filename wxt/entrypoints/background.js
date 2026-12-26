// background.js — 数据中枢
// 1. local-api：content script 通过消息读写扩展 origin 的 IndexedDB（全扩展共享一份）
// 2. remote-sync：多人模式同步（推送共享数据 + 拉取他人数据），按设置自动或仅手动
import { handle } from '../utils/localapi.js'
import { syncOnce } from '../utils/remoteClient.js'
import { chatComplete } from '../utils/aiClient.js'
import { refreshAdaptRulesFromRemote } from '../utils/adaptRules.js'

const ALARM_NAME = 'alocs-sync'
const ADAPT_RULES_ALARM = 'alocs-adapt-rules'
const aiCtrls = new Map()

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

function decodeJsonString(s) {
  try { return JSON.parse('"' + s + '"') } catch { return String(s || '') }
}

// 从 1688 工厂页（www.1688.com/factory/b2b-xxx.html）HTML 提取公司名与工厂地址：
// 工厂页是服务端渲染，正文 JSON 含 factoryDetailedAddress / companyNameCn
function parseFactoryInfo(html) {
  const text = String(html || '')
  const pickJson = (re) => {
    const m = text.match(re)
    return m ? decodeHtmlEntities(decodeJsonString(m[1])).trim() : ''
  }
  let address = pickJson(/"factoryDetailedAddress"\s*:\s*"((?:[^"\\]|\\.)*)"/)
  if (!address) {
    const m = text.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
    if (m) {
      const desc = decodeHtmlEntities(m[1])
      const am = desc.match(/地址([^,，]{4,80})/)
      if (am) address = am[1].trim()
    }
  }
  let name = pickJson(/"companyNameCn"\s*:\s*"((?:[^"\\]|\\.)*)"/)
  if (!name) {
    const t = text.match(/<title>([^<]+)<\/title>/i)
    if (t) name = decodeHtmlEntities(t[1]).split('-')[0].trim()
  }
  return { address, name }
}

async function fetchFactoryInfo(url) {
  if (!/^https?:\/\/([a-z0-9-]+\.)?1688\.com\//i.test(String(url || ''))) {
    throw new Error('非法工厂页地址')
  }
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return parseFactoryInfo(await res.text())
}

export default defineBackground(() => {
  // 工商主体资质页：由 background 开隐藏标签页加载（wp.m.1688.com 页面数据靠 JS 渲染），
  // 内容脚本解析落库后发 business-info-done，这里关闭标签页；同一 memberId 7 天内只查一次
  const businessInfoInflight = new Set()
  async function openBusinessInfoTab(memberId) {
    if (!memberId || !/^b2b-[a-z0-9]+$/i.test(memberId) || businessInfoInflight.has(memberId)) return
    const { businessInfoFetched = {} } = await browser.storage.local.get('businessInfoFetched')
    if (Date.now() - (businessInfoFetched[memberId] || 0) < 7 * 86400000) return
    businessInfoInflight.add(memberId)
    try {
      const tab = await browser.tabs.create({
        url: 'https://wp.m.1688.com/page/businessinfor.html?memberId=' + encodeURIComponent(memberId) + '&bizCode=winport',
        active: false,
      })
      // 超时兜底关闭，避免后台标签残留
      setTimeout(() => {
        try { browser.tabs.remove(tab.id).catch(() => {}) } catch {}
        businessInfoInflight.delete(memberId)
      }, 20000)
    } catch (e) {
      businessInfoInflight.delete(memberId)
      throw e
    }
  }

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'local-api') {
      handle(message.path, message.method, message.body).then(sendResponse)
      return true // 保持异步响应通道
    }
    if (message?.type === 'remote-sync') {
      safeSync().then(data => sendResponse({ code: 200, data }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
    // content script（旺旺客服面板）不能直接跨域调 AI，统一由 background 转发
    if (message?.type === 'ai-chat') {
      const requestId = message.requestId || ''
      const ctrl = new AbortController()
      if (requestId) aiCtrls.set(requestId, ctrl)
      chatComplete({ ...(message.payload || {}), signal: ctrl.signal })
        .then(text => sendResponse({ code: 200, data: text }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
        .finally(() => { if (requestId) aiCtrls.delete(requestId) })
      return true
    }
    if (message?.type === 'ai-abort') {
      aiCtrls.get(message.requestId)?.abort()
      sendResponse({ code: 200 })
      return true
    }
    // 店铺主页发现 memberId 后，后台开隐藏标签页读取工商主体资质页
    if (message?.type === 'fetch-business-info') {
      openBusinessInfoTab(message.memberId)
        .then(() => sendResponse({ code: 200 }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
    // 工商信息页解析落库完成：记录已查时间 + 关闭隐藏标签页
    if (message?.type === 'business-info-done') {
      const mid = message.memberId || ''
      if (mid) {
        businessInfoInflight.delete(mid)
        if (message.ok) {
          browser.storage.local.get('businessInfoFetched').then(({ businessInfoFetched = {} }) => {
            businessInfoFetched[mid] = Date.now()
            return browser.storage.local.set({ businessInfoFetched })
          }).catch(() => {})
        }
      }
      if (sender?.tab?.id) {
        try { browser.tabs.remove(sender.tab.id).catch(() => {}) } catch {}
      }
      sendResponse({ code: 200 })
      return
    }
    // 旺旺客服页：由 background 请求 1688 工厂页并解析工厂地址（content script 不能跨域）
    if (message?.type === 'fetch-factory-info') {
      fetchFactoryInfo(message.url)
        .then(data => sendResponse({ code: 200, data }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
    // 1688 页面打开时通知检查远程适配规则（6 小时内只查一次）
    if (message?.type === 'adapt-rules-refresh') {
      safeRefreshAdaptRules()
        .then(data => sendResponse({ code: 200, data }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
  })

  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM_NAME) safeSync()
    if (a.name === ADAPT_RULES_ALARM) safeRefreshAdaptRules()
  })

  // 按「同步方式 + 间隔」重建定时闹钟
  async function applySchedule() {
    const { syncMode, syncInterval } = await browser.storage.local.get(['syncMode', 'syncInterval'])
    await browser.alarms.clear(ALARM_NAME)
    if (syncMode !== 'manual') {
      browser.alarms.create(ALARM_NAME, { periodInMinutes: syncInterval || 5 })
    }
  }

  // 设置改动时立即生效（不用等 SW 重启）
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.syncMode || changes.syncInterval)) applySchedule()
  })

  // 浏览器启动 / 扩展安装更新：自动模式才同步，手动模式不打扰
  browser.runtime.onStartup.addListener(() => { applySchedule(); autoSyncIfEnabled(); safeRefreshAdaptRules() })
  browser.runtime.onInstalled.addListener(() => { applySchedule(); autoSyncIfEnabled(); safeRefreshAdaptRules() })

  applySchedule()
  autoSyncIfEnabled()
  // 页面适配规则：每 6 小时自动检查一次远程 JSON（throttle 在 refreshAdaptRulesFromRemote 内）
  browser.alarms.get(ADAPT_RULES_ALARM).then(a => {
    if (!a) browser.alarms.create(ADAPT_RULES_ALARM, { periodInMinutes: 360 })
  })
  safeRefreshAdaptRules()

  async function autoSyncIfEnabled() {
    const { syncMode } = await browser.storage.local.get('syncMode')
    if (syncMode === 'manual') return
    safeSync()
  }

  let syncing = false
  async function safeSync() {
    if (syncing) return null
    syncing = true
    try {
      return await syncOnce()
    } catch (e) {
      console.warn('[remote-sync]', e.message)
      return null
    } finally {
      syncing = false
    }
  }

  // 远程规则检查失败静默（网络不通时不打扰用户，继续用本地/内置规则）
  async function safeRefreshAdaptRules() {
    try {
      const r = await refreshAdaptRulesFromRemote()
      if (r && r.updated) console.log('[adapt-rules] 已自动更新规则到版本', r.version)
      return r || null
    } catch (e) {
      console.warn('[adapt-rules] 自动检查失败:', e.message)
      return null
    }
  }
})
