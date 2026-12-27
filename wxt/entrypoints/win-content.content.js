// entrypoints/win-content.content.js — 单机版：无需登录，直接注入协作浮窗
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus, { ElNotification } from 'element-plus'
import 'element-plus/dist/index.css'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import router from '../entrypoints/win/router.js'
import App from '../entrypoints/win/App.vue'
import { isPageBlocked } from '../utils/blockedUrls.js'

// 净化链接：去掉 query/hash，并在页面右侧注入"复制干净链接"悬浮按钮
async function setupCleanUrl() {
  // 进入即清理
  if (location.search || location.hash) {
    history.replaceState(null, '', location.pathname)
  }

  const mount = () => {
    if (document.getElementById('__alocs_copy_link_btn')) return
    const btn = document.createElement('div')
    btn.id = '__alocs_copy_link_btn'
    btn.title = '复制干净链接'
    btn.style.cssText = [
      'position:fixed', 'right:16px', 'top:50%', 'transform:translateY(-50%)',
      'width:40px', 'height:40px', 'border-radius:50%', 'background:#ff6a00',
      'box-shadow:0 2px 10px rgba(0,0,0,.2)', 'display:flex', 'align-items:center',
      'justify-content:center', 'cursor:pointer', 'z-index:2147483646',
      'transition:background .2s',
    ].join(';')
    btn.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>' +
      '<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>' +
      '</svg>'
    btn.onmouseenter = () => { btn.style.background = '#e55f00' }
    btn.onmouseleave = () => { btn.style.background = '#ff6a00' }
    btn.onclick = async () => {
      const url = location.origin + location.pathname
      try {
        await navigator.clipboard.writeText(url)
      } catch {
        const ta = document.createElement('textarea')
        ta.value = url
        ta.style.cssText = 'position:fixed;opacity:0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
      }
      showToast('链接已复制')
    }
    document.body.appendChild(btn)
  }

  if (document.body) mount()
  else document.addEventListener('DOMContentLoaded', mount, { once: true })
}

// 详情页内嵌数据里同时有 b2b memberId 和卖家登录名（sellerLoginId）：
// 工商主体资质页/工厂名片页的 memberId 参数实际要用登录名（如 yingqi3387），
// 只有拿不到登录名时才退回 b2b memberId
function isValidLoginId(v) {
  return !!v && !/^b2b-/i.test(v) && !/[\u4e00-\u9fa5\s]/.test(v) && v.length <= 60
}
async function extractSellerIds() {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    try {
      const html = document.documentElement.innerHTML
      const pick = (re) => (html.match(re) || [])[1] || ''
      // 只从卖家字段取 b2b memberId；页面里通用的 "memberId":"b2b-..." 可能是当前登录买家，不能当卖家 ID
      const memberId = pick(/"sellerMemberId"\s*:\s*"(b2b-[a-z0-9]+)"/i)
        || pick(/"frontSellerMemberId"\s*:\s*"(b2b-[a-z0-9]+)"/i)
        || pick(/"sellerModel"\s*:\s*\{[^}]*"memberId"\s*:\s*"(b2b-[a-z0-9]+)"/i)
      // 登录名候选：sellerMemberId（部分卖家这里是登录名）→ frontSellerMemberId → sellerLoginId
      const loginCandidates = [
        pick(/"sellerMemberId"\s*:\s*"([^"]+)"/i),
        pick(/"frontSellerMemberId"\s*:\s*"([^"]+)"/i),
        pick(/"sellerLoginId"\s*:\s*"([^"]+)"/i),
      ]
      const loginId = loginCandidates.find(isValidLoginId) || ''
      if (memberId || loginId) return { memberId, loginId }
    } catch {}
    await new Promise(r => setTimeout(r, 400))
  }
  return { memberId: '', loginId: '' }
}
function setupBusinessInfoFetch() {
  extractSellerIds().then(({ memberId, loginId }) => {
    if (!memberId && !loginId) return
    try { browser.runtime.sendMessage({ type: 'fetch-business-info', memberId, loginId }).catch(() => {}) } catch {}
    try { browser.runtime.sendMessage({ type: 'fetch-factory-info', memberId, loginId }).catch(() => {}) } catch {}
  })
  try {
    browser.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'sync-summary') {
        const parts = []
        if (msg.up) parts.push('上传云端：' + msg.up)
        if (msg.down) parts.push('云端加载：' + msg.down)
        if (!parts.length) return
        ElNotification({
          title: 'ALOCS 1688',
          message: parts.join('｜'),
          type: 'info',
          duration: 3000,
          position: 'top-right',
          offset: 12,
        })
        return
      }
      if (msg?.type === 'business-info-saved') {
        const info = msg.info || {}
        const name = info['公司名称'] || msg.name || ''
        const credit = info['统一社会信用代码'] || ''
        // 已存在时说明「谁在什么时候已获取」，避免看起来像又采集了一次
        let prefix = '已获取工商信息'
        if (msg.cached) {
          const m = msg.meta || {}
          const by = m.collected_by?.name || ''
          const ts = Number(m.collected_at) || 0
          const at = ts ? (() => { const d = new Date(ts); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}` })() : ''
          prefix = by && at ? `工商信息已存在（${by} 于 ${at} 已获取）` : '工商信息已存在（之前已获取）'
        }
        ElNotification({
          title: 'ALOCS 1688',
          message: `${prefix}：${name}${credit ? '\n统一社会信用代码：' + credit : ''}`,
          type: 'success',
          duration: msg.cached ? 6000 : 4500,
          position: 'top-right',
          offset: 12,
        })
        try { window.dispatchEvent(new CustomEvent('alocs-supplier-updated')) } catch {}
        return
      }
      if (msg?.type === 'factory-info-saved') {
        const info = msg.info || {}
        const name = info['公司名称'] || msg.name || ''
        const incomplete = !!msg.incomplete
        const score = msg.score != null ? `真实工厂可信度 ${msg.score} 分（${msg.level || '—'}）` : ''
        const vat = info['增值税发票'] ? `增值税发票：${info['增值税发票']}` : ''
        ElNotification({
          title: 'ALOCS 1688',
          message: incomplete
            ? `未登录 1688，仅识别到公司名称：${name}\n登录后再次访问会自动补全工商/工厂信息`
            : `已获取工厂名片：${name}${score ? '\n' + score : ''}${vat ? '\n' + vat : ''}`,
          type: incomplete ? 'info' : 'success',
          duration: 5000,
          position: 'top-right',
          offset: 12,
        })
        try { window.dispatchEvent(new CustomEvent('alocs-supplier-updated')) } catch {}
      }
    })
  } catch {}
}

function showToast(text) {
  const el = document.createElement('div')
  el.textContent = text
  el.style.cssText = [
    'position:fixed', 'right:66px', 'top:50%', 'transform:translateY(-50%)',
    'background:rgba(0,0,0,.75)', 'color:#fff', 'font-size:12px',
    'padding:6px 12px', 'border-radius:6px', 'z-index:2147483647',
    'pointer-events:none',
  ].join(';')
  document.body.appendChild(el)
  setTimeout(() => el.remove(), 1500)
}

export default defineContentScript({
  matches: ['*://detail.1688.com/offer/*'],
  async main(ctx) {
    try {
      if (await isPageBlocked()) {
        console.log('[win] 页面命中屏蔽规则，跳过注入:', location.href)
        return
      }
    } catch (e) {
      console.warn('[win] 读取屏蔽 URL 设置失败:', e)
    }
    try {
      const stored = await browser.storage.local.get('appSettings')
      if (stored.appSettings?.enableCleanUrl !== false) {
        await setupCleanUrl()
      }
    } catch (e) {
      console.warn('[win-content] 净化链接设置读取失败', e)
    }

    const ui = createIntegratedUi(ctx, {
      position: 'inline',
      anchor: 'body',
      onMount: (container) => {
        const app = createApp(App)
        app.use(createPinia())
        app.use(router)
        app.use(ElementPlus, { locale: zhCn })
        app.mount(container)
        return app
      },
      onRemove: (app) => {
        app.unmount()
      },
    })
    ui.mount()
    setupBusinessInfoFetch()
  },
})
