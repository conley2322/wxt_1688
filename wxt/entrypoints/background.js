// background.js — 数据中枢
// 1. local-api：content script 通过消息读写扩展 origin 的 IndexedDB（全扩展共享一份）
// 2. remote-sync：多人模式同步（推送共享数据 + 拉取他人数据），按设置自动或仅手动
import { handle } from '../utils/localapi.js'
import { syncOnce } from '../utils/remoteClient.js'
import { chatComplete } from '../utils/aiClient.js'
import { refreshAdaptRulesFromRemote } from '../utils/adaptRules.js'
import { isFactoryInfoIncomplete, isBusinessInfoIncomplete } from '../utils/factoryInfo.js'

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
  // 内容脚本解析落库后发 business-info-done，这里关闭标签页并通知发起页弹提示；
  // 供应商已有 business_info 时不再打开；失败/无结果 10 分钟内不重复尝试
  const businessInfoInflight = new Set()
  const businessInfoRequesters = new Map()
  // 工厂名片页：与工商信息同样的隐藏标签页采集流程（真实工厂/专票/设备/代工能力）
  const factoryInfoInflight = new Set()
  const factoryInfoRequesters = new Map()
  // 信息完整性判断：缺字段（如未登录 1688 只拿到公司名称）时再次打开要重新补采，不能因为「有旧数据」就跳过
  const bizComplete = (info) => !isBusinessInfoIncomplete(info)
  const isValidLoginId = (v) => !!v && !/^b2b-/i.test(v) && !/[\u4e00-\u9fa5\s]/.test(v) && v.length <= 60
  const factoryComplete = (info) => !isFactoryInfoIncomplete(info)
  const pageParam = (memberId, loginId) => (isValidLoginId(loginId) ? loginId : (memberId || loginId))
  async function openFactoryInfoTab(memberId, loginId = '', requesterTabId = null) {
    const key = memberId || loginId
    const pageId = pageParam(memberId, loginId)
    if (!key || !pageId || factoryInfoInflight.has(key)) return
    let existingFactory = null
    try {
      const res = await handle('/api/v1/suppliers/by-memberid?memberId=' + encodeURIComponent(key), 'GET')
      existingFactory = res?.data?.factory_info
      if (factoryComplete(existingFactory)) return
    } catch {}
    const { factoryInfoAttempts = {} } = await browser.storage.local.get('factoryInfoAttempts')
    const hasOldFactory = existingFactory && typeof existingFactory === 'object' && Object.keys(existingFactory).length
    // 无记录 60 秒内不重复尝试；残缺记录（未登录 1688 只拿到公司名称）隔 3 分钟重试一次，登录后即可补全
    const retryGap = hasOldFactory ? 3 * 60 * 1000 : 60 * 1000
    if (Date.now() - (factoryInfoAttempts[key] || 0) < retryGap) return
    factoryInfoAttempts[key] = Date.now()
    await browser.storage.local.set({ factoryInfoAttempts }).catch(() => {})
    factoryInfoInflight.add(key)
    if (requesterTabId != null) factoryInfoRequesters.set(key, requesterTabId)
    const url = 'https://sale.1688.com/factory/card.html?memberId=' + encodeURIComponent(pageId)
      + '&_alocsMemberId=' + encodeURIComponent(memberId || '') + '&_alocsLoginId=' + encodeURIComponent(loginId || '')
    try {
      const tab = await browser.tabs.create({ url, active: false })
      setTimeout(() => {
        try { browser.tabs.remove(tab.id).catch(() => {}) } catch {}
        factoryInfoInflight.delete(key)
        factoryInfoRequesters.delete(key)
      }, 25000)
    } catch (e) {
      factoryInfoInflight.delete(key)
      factoryInfoRequesters.delete(key)
      throw e
    }
  }
  async function openBusinessInfoTab(memberId, loginId = '', requesterTabId = null) {
    const key = memberId || loginId
    const pageId = pageParam(memberId, loginId)
    if (!key || !pageId || businessInfoInflight.has(key)) return
    let existingBiz = null
    try {
      const res = await handle('/api/v1/suppliers/by-memberid?memberId=' + encodeURIComponent(key), 'GET')
      existingBiz = res?.data?.business_info
      // 已有完整工商信息：直接通知发起页（提示已存在），不再重复打开隐藏页
      if (bizComplete(existingBiz)) {
        // 详情页只有登录名时，顺手清掉旧版误存成买家 ID 的 memberId
        if (!memberId && loginId && res?.data?.memberId) {
          try {
            await handle('/api/v1/suppliers', 'POST', { name: res.data.name, loginId, memberId: '', clear_member_id: true })
          } catch {}
        }
        if (requesterTabId != null) {
          try {
            browser.tabs.sendMessage(requesterTabId, {
              type: 'business-info-saved',
              cached: true,
              memberId: key,
              info: existingBiz,
              meta: res?.data?.business_info_meta || null,
              name: existingBiz['公司名称'] || res?.data?.name || '',
            }).catch(() => {})
          } catch {}
        }
        return
      }
    } catch {}
    const { businessInfoAttempts = {} } = await browser.storage.local.get('businessInfoAttempts')
    const hasOldBiz = existingBiz && typeof existingBiz === 'object' && Object.keys(existingBiz).length
    // 无记录 60 秒内不重复尝试；残缺记录隔 3 分钟重试一次，登录后即可补全
    const retryGap = hasOldBiz ? 3 * 60 * 1000 : 60 * 1000
    if (Date.now() - (businessInfoAttempts[key] || 0) < retryGap) return
    businessInfoAttempts[key] = Date.now()
    await browser.storage.local.set({ businessInfoAttempts }).catch(() => {})
    businessInfoInflight.add(key)
    if (requesterTabId != null) businessInfoRequesters.set(key, requesterTabId)
    const url = 'https://wp.m.1688.com/page/businessinfor.html?memberId=' + encodeURIComponent(pageId)
      + '&bizCode=winport&_alocsMemberId=' + encodeURIComponent(memberId || '') + '&_alocsLoginId=' + encodeURIComponent(loginId || '')
    try {
      const tab = await browser.tabs.create({ url, active: false })
      // 超时兜底关闭，避免后台标签残留
      setTimeout(() => {
        try { browser.tabs.remove(tab.id).catch(() => {}) } catch {}
        businessInfoInflight.delete(key)
        businessInfoRequesters.delete(key)
      }, 20000)
    } catch (e) {
      businessInfoInflight.delete(key)
      businessInfoRequesters.delete(key)
      throw e
    }
  }

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'local-api') {
      handle(message.path, message.method, message.body).then(resp => {
        // 本地产生了新数据（写操作）→ 约 20 秒后自动同步上传，无需手动点「立即同步」
        if (String(message.method || 'GET').toUpperCase() !== 'GET') schedulePushSync()
        sendResponse(resp)
      })
      return true // 保持异步响应通道
    }
    if (message?.type === 'remote-sync') {
      safeSync(true).then(data => sendResponse({ code: 200, data }))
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
    // 店铺主页/商品详情页发现 memberId / 登录名后，后台开隐藏标签页读取工商主体资质页
    if (message?.type === 'fetch-business-info') {
      openBusinessInfoTab(message.memberId || '', message.loginId || '', sender?.tab?.id ?? null)
        .then(() => sendResponse({ code: 200 }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
    // 店铺主页/商品详情页发现 memberId / 登录名后，后台开隐藏标签页读取工厂名片（真实工厂/专票/设备/代工）
    if (message?.type === 'fetch-factory-info' && (message.memberId || message.loginId)) {
      openFactoryInfoTab(message.memberId || '', message.loginId || '', sender?.tab?.id ?? null)
        .then(() => sendResponse({ code: 200 }))
        .catch(e => sendResponse({ code: 500, message: e.message }))
      return true
    }
    // 工厂名片页解析落库完成：通知发起页弹提示 + 关闭隐藏标签页
    if (message?.type === 'factory-info-done') {
      // 采集完成立即同步上传云端（不等定时同步），其他电脑随后以云端较新档案为准
      safeSync()
      const mid = message.memberId || message.loginId || ''
      if (mid) {
        factoryInfoInflight.delete(mid)
        const requester = factoryInfoRequesters.get(mid)
        factoryInfoRequesters.delete(mid)
        const saved = message.saved || {}
        // 仍是残缺结果且之前也是残缺（未登录反复重试）→ 不重复弹提示
        const suppress = saved.factory_incomplete === true && saved.factory_was_incomplete === true
        if (requester != null && !suppress) {
          handle('/api/v1/suppliers/by-memberid?memberId=' + encodeURIComponent(mid), 'GET')
            .then(r => {
              try {
                browser.tabs.sendMessage(requester, {
                  type: 'factory-info-saved',
                  memberId: mid,
                  info: message.info || {},
                  name: message.name || '',
                  score: r?.data?.factory_score ?? null,
                  level: r?.data?.factory_level || '',
                  incomplete: saved.factory_incomplete === true || !!message.info?._incomplete,
                }).catch(() => {})
              } catch {}
            })
            .catch(() => {})
        }
      }
      if (sender?.tab?.id) {
        try { browser.tabs.remove(sender.tab.id).catch(() => {}) } catch {}
      }
      sendResponse({ code: 200 })
      return
    }
    // 工商信息页解析落库完成：通知发起页弹右上角提示 + 关闭隐藏标签页
    if (message?.type === 'business-info-done') {
      // 采集完成立即同步上传云端（不等定时同步），其他电脑随后以云端较新档案为准
      safeSync()
      const mid = message.memberId || message.loginId || ''
      if (mid) {
        businessInfoInflight.delete(mid)
        const requester = businessInfoRequesters.get(mid)
        businessInfoRequesters.delete(mid)
        if (message.ok && requester != null) {
          try {
            browser.tabs.sendMessage(requester, {
              type: 'business-info-saved',
              memberId: mid,
              info: message.info || {},
              name: message.name || '',
            }).catch(() => {})
          } catch {}
        }
      }
      if (sender?.tab?.id) {
        try { browser.tabs.remove(sender.tab.id).catch(() => {}) } catch {}
      }
      sendResponse({ code: 200 })
      return
    }
    // 旺旺客服页：由 background 请求 1688 工厂页并解析工厂地址（content script 不能跨域）
    if (message?.type === 'fetch-factory-info' && message.url) {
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

  // 写操作触发的自动上传节流：20 秒内最多触发一次同步（不会因频繁计时/浏览反复打同步）
  let pushTimer = null
  function schedulePushSync() {
    if (pushTimer) return
    pushTimer = setTimeout(() => { pushTimer = null; autoSyncIfEnabled() }, 20000)
  }

  // 打开 1688 页面时自动增量同步一次（60 秒节流）：进入页面即可看到同事最新数据，无需手动点同步
  let lastPageSyncAt = 0
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return
    const url = tab?.url || ''
    if (!/^https?:\/\/([a-z0-9-]+\.)*1688\.com\//i.test(url)) return
    const now = Date.now()
    if (now - lastPageSyncAt < 60000) return
    lastPageSyncAt = now
    autoSyncIfEnabled()
  })

  let syncing = false
  async function safeSync(throwOnError = false) {
    if (syncing) return null
    syncing = true
    try {
      return await syncOnce()
    } catch (e) {
      console.warn('[remote-sync]', e.message)
      if (throwOnError) throw e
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
