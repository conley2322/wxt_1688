<!-- win/App.vue - 重构后主布局 -->
<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApiStore } from '@/stores/api/api.js'
import { useDomStore } from '@/stores/dom.js'
import { api as dataApi } from '@/utils/dataClient.js'
import stopLoading from '@/utils/stopLoading.js'
import WinOverview from './components/WinOverview.vue'

const route = useRoute()
const router = useRouter()
const store = useApiStore()
const domStore = useDomStore()
const viewerStats = ref([])
const productDom = ref({})
// 供应商地址：优先详细地址，没有则显示详情页采集的简略地址
const supplierAddress = ref('')
const supplierBriefAddress = ref('')
// 工厂名片信息（真实工厂/专票/认证/代工）与可信度评分
const supplierFactoryInfo = ref(null)
const supplierFactoryScore = ref(null)
const supplierFactoryLevel = ref('')
const supplierFactoryReasons = ref([])
// ── 详情页停留计时（借鉴 time-tracker-4-browser 的机制，MIT）：
//    页面每秒累加、每 5 秒把增量落库（关页/崩溃最多丢 5 秒，不存在关页时一次性总结报）；
//    暂停条件（任一即暂停）：页面不可见、浏览器窗口失焦、鼠标移出页面、
//    用户 3 秒内无鼠标/键盘/滚动操作（挂机不计入停留）；
//    时长并入 (offer_id, viewed_at) 那条流水——每次进入都是一条新流水（进→关=一个闭环），
//    显示上每个周期只有一条时长、无数据不显示 ──
const dwellSeconds = ref(0)
const dwellViewedAt = ref(0)
// 计时状态：true = 正在计时（绿色小圆点提醒），false = 暂停（鼠标移出/挂机/失焦）
const dwellActive = ref(false)
const dwellText = computed(() => {
  const s = dwellSeconds.value
  const m = Math.floor(s / 60)
  return m > 0 ? `${m}分${String(s % 60).padStart(2, '0')}秒` : `${s}秒`
})
let reportedDwell = 0 // 本次页面已上报过的秒数（增量基线：可能多次触发，防重复累加）
function reportDwell() {
  if (!dwellViewedAt.value || !store.currentOfferId) return
  const delta = dwellSeconds.value - reportedDwell
  if (delta <= 0) return
  const baseline = reportedDwell
  reportedDwell = dwellSeconds.value
  try {
    dataApi('/api/v1/view_records/duration', 'POST', {
      offer_id: store.currentOfferId,
      viewed_at: dwellViewedAt.value,
      duration: delta, // 增量：后端累加到流水（本页面会话对应的那条 viewed_at 记录）
    }).then((res) => {
      // SW 冷启动等导致的丢报：回退基线，下个周期把这段补报上
      if (!res || res.code !== 200) reportedDwell = Math.min(reportedDwell, baseline)
    }).catch(() => { reportedDwell = baseline })
  } catch {}
}
// 切走/切回（含最小化）、窗口失焦时先落一次库；关页时 pagehide 再兜底
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') reportDwell()
})
window.addEventListener('blur', reportDwell)
window.addEventListener('pagehide', reportDwell)

// ── 空闲检测：3 秒内无鼠标/键盘/滚动 → 视为离开页面，暂停计时；鼠标移出页面立即停止 ──
const DWELL_IDLE_MS = 3 * 1000
let dwellLastActive = 0 // 初始为 0：必须先有页面内操作才开始计时
let dwellIdle = true
let dwellLeftPage = false
const dwellMarkActive = (() => {
  let last = 0
  return () => {
    const now = Date.now()
    if (now - last < 500) return // 节流 500ms，别让高频 mousemove 拖累页面
    last = now
    dwellLastActive = now
  }
})()
function dwellOnMouseLeave() {
  dwellLeftPage = true
  dwellIdle = true
  dwellLastActive = 0
  dwellActive.value = false
  reportDwell()
}
function dwellOnMouseEnter() {
  dwellLeftPage = false
  dwellIdle = false
  dwellLastActive = Date.now()
}
// 鼠标移出页面（移到浏览器地址栏/其他窗口）立即停止计时；移回页面恢复
document.addEventListener('mouseleave', dwellOnMouseLeave)
document.addEventListener('mouseenter', dwellOnMouseEnter)
window.addEventListener('mouseout', (e) => {
  if (!e.relatedTarget) dwellOnMouseLeave()
})
// 注意：不能开 capture——scroll 用捕获会把 1688 页面里轮播图/懒加载的「程序化滚动」
// 也收进来，空闲检测永不触发（32 分钟假停留的元凶）。冒泡阶段 window 只收用户滚页面。
for (const ev of ['mousedown', 'keydown', 'scroll', 'wheel', 'touchstart']) {
  window.addEventListener(ev, dwellMarkActive, { passive: true })
}
window.addEventListener('mousemove', () => {
  dwellLeftPage = false
  dwellMarkActive()
}, { passive: true })

setInterval(() => {
  if (document.visibilityState !== 'visible') { dwellActive.value = false; return } // 切走（含切到其他产品页）= 暂停，不计时也不写库
  if (!document.hasFocus()) { dwellActive.value = false; return } // 浏览器窗口失焦（用户在别的窗口干活）= 暂停
  if (dwellLeftPage) { dwellActive.value = false; return } // 鼠标移出页面 = 暂停
  const idle = Date.now() - dwellLastActive >= DWELL_IDLE_MS
  if (idle) {
    dwellActive.value = false
    if (!dwellIdle) { // 刚进入挂机：先把已累计的落库，之后不再计时
      dwellIdle = true
      reportDwell()
    }
    return
  }
  dwellIdle = false
  dwellActive.value = true
  dwellSeconds.value++
  // 每 5 秒增量落库一次：关页瞬间 runtime 消息不可靠，靠周期上报保证时长不丢（最多丢最后 5 秒）
  if (dwellSeconds.value - reportedDwell >= 5) reportDwell()
}, 1000)
const MAIN_TABS = [
  { key: 'product', label: '备注', path: '/product' },
  { key: 'analysis', label: '数据', path: '/analysis' },
  { key: 'other', label: '其他品', path: '/supplier-products' },
  { key: 'chat', label: '聊天', path: '/supplier-chat' },
  { key: 'supplierInfo', label: '供应商', path: '/supplier-info' },
]
const currentTab = computed(() => {
  if (route.path.startsWith('/product')) return 'product'
  if (route.path.startsWith('/supplier-products')) return 'other'
  if (route.path.startsWith('/supplier-chat')) return 'chat'
  if (route.path.startsWith('/supplier-info')) return 'supplierInfo'
  if (route.path.startsWith('/supplier')) return 'product'
  if (route.path.startsWith('/analysis')) return 'analysis'
  return 'product'
})
async function loadSupplierProfile(name) {
  if (!name) return
  try {
    const res = await dataApi(`/api/v1/suppliers/profile?name=${encodeURIComponent(name)}`, 'GET')
    if (res?.code === 200 && res.data) {
      if (res.data.address) supplierAddress.value = res.data.address
      if (res.data.brief_address) supplierBriefAddress.value = res.data.brief_address
      supplierFactoryInfo.value = res.data.factory_info || null
      supplierFactoryScore.value = res.data.factory_score ?? null
      supplierFactoryLevel.value = res.data.factory_level || ''
      supplierFactoryReasons.value = res.data.factory_reasons || []
    }
  } catch {}
}
// 后台隐藏页采集完工商信息/工厂名片后刷新当前供应商资料（面板评分/专票等立即更新）
function onSupplierUpdated() {
  if (store.currentSupplierName) loadSupplierProfile(store.currentSupplierName)
}
// ── 挂载时从页面抓取真实数据 ──
onMounted(async () => {
  console.log('App mounted win页面')
  window.addEventListener('alocs-supplier-updated', onSupplierUpdated)

  // 读取设置，决定是否停止页面加载（显式开启才停；默认值 false，见 stores/app.js）
  // 修复：原来的 `!== false` 判断在设置未写入时也会 window.stop()，
  // 把详情页加载拦腰截断，偶发整页空白只剩加载符
  const stored = await browser.storage.local.get('appSettings')
  if (stored.appSettings?.enableStopLoading === true) {
    stopLoading()
  }

  // 初始化用户
  await store.initUser()

  // 抓取页面 DOM 数据
  const data = await domStore.get_dom_all_data()
  console.log(data)
  productDom.value = data

  if (!data.productId) return

  // 设置当前商品
  store.currentOfferId = data.productId
  store.currentSupplierName = data.CompanyName || ''
  store.currentSupplierMemberId = data.memberId || ''
  // 先用详情页 DOM/内嵌脚本立即拿到简略地址，随后读已落库档案补详细地址
  supplierAddress.value = data.CompanyAddress || ''
  supplierBriefAddress.value = data.BriefAddress || ''
  loadSupplierProfile(data.CompanyName || '')

    try {
    // 上传浏览记录（后端自动处理商品入库 + 字段补充）
    const res = await store.recordBrowsing(
      data.productId,
      data.title,
      data.imageUrl,
      data.CompanyName
    )

    if (res.data) {
      viewerStats.value = res.data.viewers.map(v => ({
        initial: v.initial,
        name: v.username,
        avatar_color: v.avatar_color || null,
        count: v.count
      }))
      // 停留计时基准：本次浏览流水的时间戳，离开时按它精确回填时长
      dwellViewedAt.value = res.data.viewed_at || 0
    }

    // 自动创建供应商（后台静默），顺带保存详情页采集到的详细地址与简略地址（所在地区）
    if (data.CompanyName) {
      store.createSupplier(data.CompanyName, data.memberId, data.CompanyAddress || '', data.BriefAddress || '')
        .then(() => loadSupplierProfile(data.CompanyName))
        .catch(() => {})
    }

    // 采集卖家登录 ID → 店铺公司名 映射（旺旺客服页据此把会话对应到真实供应商）
    // 详情页内联脚本里有 "sellerLoginId":"xxx"（隔离世界读不到主世界的 window.context，走脚本正则）
    try {
      const sellerLoginId = (() => {
        for (const s of document.querySelectorAll('script')) {
          const m = (s.textContent || '').match(/"sellerLoginId"\s*:\s*"([^"]{2,40})"/)
          if (m) return m[1]
        }
        return ''
      })()
      if (sellerLoginId && data.CompanyName) {
        dataApi('/api/v1/suppliers/bind-loginid', 'POST', {
          login_id: sellerLoginId, supplier_name: data.CompanyName,
          address: data.CompanyAddress || '', brief_address: data.BriefAddress || '',
          address_source: 'detail_page', address_source_label: '商品详情页自动采集',
        }).catch(() => {})
      }
    } catch {}
  } catch (e) {
    console.error('Win 初始化失败:', e)
  }
})

// ── 导航到 Tab ──
function goToTab(tab) {
  const item = MAIN_TABS.find(t => t.key === tab)
  if (item) router.push(item.path)
}

// ── 浏览次数汇总 ──
const totalViewCount = computed(() =>
  viewerStats.value.reduce((s, v) => s + v.count, 0)
)

// ── 头像颜色（用户自选 > 哈希降级） ──
const colorPool = ['#ff6a00', '#2ecc71', '#3498db', '#9b59b6', '#e74c3c', '#1abc9c', '#f39c12', '#34495e']
function avatarColor(v) {
  if (v.avatar_color) return v.avatar_color
  let hash = 0
  for (let i = 0; i < (v.name || '').length; i++) hash = (v.name || '').charCodeAt(i) + ((hash << 5) - hash)
  return colorPool[Math.abs(hash) % colorPool.length]
}

// ── 头像栈数据 ──
const viewerAvatars = computed(() =>
  viewerStats.value.map(v => ({
    initial: v.initial,
    tooltip: `${v.name} · ${v.count}次`,
    color: avatarColor(v)
  }))
)

// ── 左侧嵌入面板：大屏固定左侧；小屏（左侧留白不足）展开时改为插入页面顶部横向展示 ──
const dockEl = ref(null)
const embedEl = ref(null)
const expanded = ref(false)
const dockTop = ref(64)
const dockWidth = ref(320)
const compactMode = ref(false)
const compactSlotEl = ref(null)
const DOCK_MIN_WIDTH = 260
const DOCK_MAX_WIDTH = 460
// 视口宽度小于该值时直接切换为顶部横向嵌入（不依赖 1688 主内容 left 是否随窗口重排）
const DOCK_COMPACT_VIEWPORT = 1900
const dockTimers = []
let dockResizeObserver = null
let viewportResizeObserver = null
let compactSlotNode = null

function findMainContentEl() {
  return document.querySelector('#shopNavigation')
    || document.querySelector('[class*="gallery"]')
    || document.querySelector('#productTitle')
    || null
}

// 小屏横向嵌入的占位容器：插在 1688 内容区最上方（红框位置），页面内容整体下移
function ensureCompactSlot() {
  if (!compactSlotNode) {
    compactSlotNode = document.createElement('div')
    compactSlotNode.id = 'alocs-win-compact-slot'
    compactSlotNode.style.cssText = 'position:relative;z-index:30;flex:0 0 auto;width:100%;'
  }
  const contentEl = document.querySelector('#content')
  const parent = contentEl || document.querySelector('#shopNavigation')?.parentElement
  if (!parent) return
  if (compactSlotNode.parentElement !== parent) {
    parent.insertBefore(compactSlotNode, parent.firstElementChild)
  }
  if (compactSlotEl.value !== compactSlotNode) compactSlotEl.value = compactSlotNode
}

function removeCompactSlot() {
  if (!compactSlotNode) return
  const node = compactSlotNode
  compactSlotNode = null
  compactSlotEl.value = null
  nextTick(() => node.remove())
}

function updateDockLayout() {
  const mainEl = findMainContentEl()
  const mainLeft = mainEl ? Math.max(0, Math.round(mainEl.getBoundingClientRect().left)) : 0
  // 小屏判定：以 1688 主内容左侧实际留白为准（留白不足 260px → 顶部横向嵌入）
  // 主内容尚未渲染时才用视口宽度兜底，避免宽屏留白足够时被误判为顶部
  const compact = mainEl
    ? mainLeft < DOCK_MIN_WIDTH
    : window.innerWidth < DOCK_COMPACT_VIEWPORT
  if (compact !== compactMode.value) compactMode.value = compact
  if (compact) ensureCompactSlot()
  else removeCompactSlot()
  // 宽度 = 屏幕左边到主内容（主图区域）的留白距离；过窄保底、过宽封顶
  dockWidth.value = mainLeft >= DOCK_MIN_WIDTH
    ? Math.min(mainLeft, DOCK_MAX_WIDTH)
    : DOCK_MIN_WIDTH
  const contentEl = document.querySelector('#content')
  const top = contentEl ? Math.round(contentEl.getBoundingClientRect().top) : 64
  dockTop.value = Math.min(Math.max(0, top), 200)
  if (mainEl && !dockResizeObserver && typeof ResizeObserver !== 'undefined') {
    dockResizeObserver = new ResizeObserver(() => updateDockLayout())
    dockResizeObserver.observe(mainEl)
  }
}

function onDockKeydown(e) {
  if (e.key === 'Escape' && expanded.value) expanded.value = false
}
function onDockOutsideClick(e) {
  if (!expanded.value) return
  const inDock = dockEl.value && dockEl.value.contains(e.target)
  const inEmbed = embedEl.value && embedEl.value.contains(e.target)
  if (!inDock && !inEmbed) expanded.value = false
}

onMounted(() => {
  updateDockLayout()
  window.addEventListener('resize', updateDockLayout)
  window.visualViewport?.addEventListener('resize', updateDockLayout)
  document.addEventListener('keydown', onDockKeydown)
  document.addEventListener('mousedown', onDockOutsideClick)
  // 拖动控制台/缩放窗口时，页面根元素尺寸变化也要实时重算（不依赖 1688 主内容是否重排）
  if (typeof ResizeObserver !== 'undefined') {
    viewportResizeObserver = new ResizeObserver(() => updateDockLayout())
    viewportResizeObserver.observe(document.documentElement)
  }
  // 1688 详情页异步渲染，主内容节点稍后才出现，延迟重算几次
  ;[300, 800, 1500, 3000].forEach(ms => {
    dockTimers.push(setTimeout(updateDockLayout, ms))
  })
})

onUnmounted(() => {
  window.removeEventListener('alocs-supplier-updated', onSupplierUpdated)
  window.removeEventListener('resize', updateDockLayout)
  window.visualViewport?.removeEventListener('resize', updateDockLayout)
  document.removeEventListener('keydown', onDockKeydown)
  document.removeEventListener('mousedown', onDockOutsideClick)
  dockTimers.forEach(t => clearTimeout(t))
  if (dockResizeObserver) { dockResizeObserver.disconnect(); dockResizeObserver = null }
  if (viewportResizeObserver) { viewportResizeObserver.disconnect(); viewportResizeObserver = null }
  removeCompactSlot()
})

</script>

<template>
  <!-- 小屏展开态：横向嵌入 1688 内容区顶部红框位置，页面内容整体下移、不遮挡主图 -->
  <Teleport v-if="compactMode && expanded && compactSlotEl" :to="compactSlotEl">
    <div ref="embedEl" class="embed-panel">
      <div class="embed-main">
        <WinOverview
          :product="productDom"
          :view-count="totalViewCount"
          :dwell-text="dwellText"
          :dwell-active="dwellActive"
          :viewer-avatars="viewerAvatars"
          :address="supplierAddress"
          :brief-address="supplierBriefAddress"
          :factory-score="supplierFactoryScore"
          :factory-level="supplierFactoryLevel"
          :factory-info="supplierFactoryInfo"
          :factory-reasons="supplierFactoryReasons"
          compact
        />
      </div>
      <div class="embed-content">
        <div class="embed-tabs">
          <span
            v-for="tab in MAIN_TABS"
            :key="tab.key"
            class="embed-tab"
            :class="{ active: currentTab === tab.key }"
            @click="goToTab(tab.key)"
          >{{ tab.label }}</span>
          <button type="button" class="embed-collapse" title="收起（Esc）" @click="expanded = false">收起 «</button>
        </div>
        <div class="embed-body">
          <router-view v-slot="{ Component }">
            <component :is="Component" :compact="true" />
          </router-view>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 大屏左侧固定面板 / 小屏收起窄条 -->
  <aside
    v-if="!compactMode || !expanded"
    ref="dockEl"
    class="win-dock"
    :class="{ expanded }"
    :style="{ top: dockTop + 'px', width: (expanded ? dockWidth : 48) + 'px' }"
  >
    <button
      v-if="!expanded"
      type="button"
      class="dock-strip"
      title="展开 1688 协作"
      @click="expanded = true"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span class="dock-strip-text">1688 协作</span>
    </button>
    <div v-else class="dock-panel">
      <div class="dock-head">
        <span class="dock-title">1688 协作</span>
        <button type="button" class="dock-collapse" title="收起（Esc）" @click="expanded = false">«</button>
      </div>
      <div class="dock-body">
        <!-- 产品概览区：左图右信息 -->
        <WinOverview
          :product="productDom"
          :view-count="totalViewCount"
          :dwell-text="dwellText"
          :dwell-active="dwellActive"
          :viewer-avatars="viewerAvatars"
          :address="supplierAddress"
          :brief-address="supplierBriefAddress"
          :factory-score="supplierFactoryScore"
          :factory-level="supplierFactoryLevel"
          :factory-info="supplierFactoryInfo"
          :factory-reasons="supplierFactoryReasons"
        />

        <!-- 主 Tab 栏 -->
        <div class="main-tabs">
          <span
            v-for="tab in MAIN_TABS"
            :key="tab.key"
            class="main-tab"
            :class="{ active: currentTab === tab.key }"
            @click="goToTab(tab.key)"
          >
            {{ tab.label }}
          </span>
        </div>

        <!-- 内容区 -->
        <div class="content-area">
          <router-view />
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
/* ── 左侧嵌入面板（固定不随详情页滚动）── */
.win-dock {
  position: fixed;
  left: 0;
  bottom: 0;
  z-index: 2147483647;
  background: #fff;
  border-right: 1px solid #e8e8e8;
  box-shadow: 2px 0 12px rgba(0, 0, 0, 0.06);
  overflow: hidden;
  box-sizing: border-box;
  color: #333;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
.win-dock.expanded {
  box-shadow: 4px 0 24px rgba(0, 0, 0, 0.12);
}
.dock-strip {
  width: 100%;
  height: 100%;
  border: none;
  background: #fff;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 0 0;
  color: #666;
  transition: background 0.15s, color 0.15s;
}
.dock-strip:hover {
  background: #fff7f0;
  color: #ff6a00;
}
.dock-strip-text {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  letter-spacing: 2px;
  font-size: 12px;
  font-weight: 500;
  color: inherit;
}
.dock-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.dock-head {
  height: 36px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid #f0f0f0;
  font-size: 13px;
  font-weight: 600;
  color: #333;
}
.dock-collapse {
  border: none;
  background: transparent;
  cursor: pointer;
  color: #999;
  font-size: 16px;
  line-height: 1;
  padding: 4px 6px;
  border-radius: 4px;
}
.dock-collapse:hover {
  background: #f5f5f5;
  color: #333;
}
.dock-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ── 小屏横向嵌入面板（插入页面顶部红框位置）── */
.embed-panel {
  position: relative;
  z-index: 30;
  height: 160px;
  margin: 8px 12px 10px;
  background: #fff;
  border: 1px solid #e6e8ec;
  border-radius: 8px;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
  display: flex;
  overflow: hidden;
  box-sizing: border-box;
  color: #333;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
.embed-main {
  width: 252px;
  flex: 0 0 252px;
  padding: 10px 12px;
  border-right: 1px solid #f0f0f0;
  box-sizing: border-box;
  overflow: hidden;
  display: flex;
  align-items: stretch;
}
.embed-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.embed-tabs {
  height: 34px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 10px;
  border-bottom: 1px solid #f0f0f0;
}
.embed-tab {
  position: relative;
  padding: 5px 8px;
  font-size: 12px;
  color: #666;
  cursor: pointer;
  white-space: nowrap;
  border-radius: 4px;
  transition: color 0.15s;
}
.embed-tab:hover {
  color: #1677ff;
}
.embed-tab.active {
  color: #1677ff;
  font-weight: 600;
}
.embed-tab.active::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -4px;
  transform: translateX(-50%);
  width: 18px;
  height: 2px;
  background: #1677ff;
  border-radius: 2px;
}
.embed-collapse {
  margin-left: auto;
  border: 1px solid #e6e8ec;
  background: #fff;
  color: #666;
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.embed-collapse:hover {
  background: #f5f5f5;
  color: #333;
}
.embed-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 8px 12px;
  box-sizing: border-box;
}
/* ── 主 Tab 栏 ── */
.main-tabs {
  display: flex;
  border-bottom: 1px solid #f0f0f0;
}

.main-tab {
  flex: 1;
  text-align: center;
  padding: 7px 0;
  font-size: 13px;
  color: #666;
  cursor: pointer;
  transition: all 0.2s;
  position: relative;
}

.main-tab.active {
  color: #1677ff;
  font-weight: 600;
}

.main-tab.active::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 24px;
  height: 2px;
  background: #1677ff;
}

/* ── 内容区 ── */
.content-area {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.content-area::-webkit-scrollbar {
  width: 3px;
}

.content-area::-webkit-scrollbar-thumb {
  background: #ddd;
  border-radius: 2px;
}
</style>