<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts/core'
import { MapChart } from 'echarts/charts'
import { TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { api } from '../utils/useApi.js'
import { normalizeProvince, PROVINCE_NAMES } from '@/utils/region.js'
import chinaGeo from '@/utils/china-map.json'

echarts.use([MapChart, TooltipComponent, VisualMapComponent, CanvasRenderer])
echarts.registerMap('china', chinaGeo)

const suppliers = ref([])
const loading = ref(false)
const metric = ref('contacted')   // contacted | suppliers | messages
const selectedProvince = ref('')
const chartEl = ref(null)
let chart = null

const METRIC_LABEL = { contacted: '已沟通供应商', suppliers: '全部供应商', messages: '聊天消息数' }
const metricLabel = computed(() => METRIC_LABEL[metric.value] || '')
const UNKNOWN = '__unknown__'

const provinceStats = computed(() => {
  const map = new Map()
  for (const s of suppliers.value) {
    if (!s.province) continue
    const cur = map.get(s.province) || { name: s.province, suppliers: 0, contacted: 0, messages: 0 }
    cur.suppliers++
    if (s.chatCount > 0) {
      cur.contacted++
      cur.messages += s.chatCount
    }
    map.set(s.province, cur)
  }
  return map
})

const provinceRows = computed(() => [...provinceStats.value.values()]
  .map(p => ({ ...p, value: p[metric.value] || 0 }))
  .filter(p => p.value > 0)
  .sort((a, b) => b.value - a.value))

const maxRowValue = computed(() => provinceRows.value[0]?.value || 1)
function barPct(v) { return Math.max(3, Math.round((v / maxRowValue.value) * 100)) + '%' }

const totals = computed(() => {
  const list = suppliers.value
  const contacted = list.filter(s => s.chatCount > 0)
  return {
    suppliers: list.length,
    contacted: contacted.length,
    messages: list.reduce((n, s) => n + (s.chatCount || 0), 0),
    provinces: provinceStats.value.size,
    unknown: list.filter(s => !s.province).length,
  }
})

const filteredSuppliers = computed(() => {
  let list = suppliers.value
  if (selectedProvince.value === UNKNOWN) list = list.filter(s => !s.province)
  else if (selectedProvince.value) list = list.filter(s => s.province === selectedProvince.value)
  return list.slice().sort((a, b) =>
    (b.chatCount || 0) - (a.chatCount || 0) ||
    (b.productCount || 0) - (a.productCount || 0) ||
    a.name.localeCompare(b.name, 'zh-CN'))
})

const listTitle = computed(() => {
  if (selectedProvince.value === UNKNOWN) return '未识别地区'
  return selectedProvince.value || '全部地区'
})

// 省份来源：优先详细地址 → 详情页简略地址（所在地区）→ 公司名（通常含省市）兜底
function resolveProvince(address, briefAddress, name) {
  const byAddr = normalizeProvince(address)
  if (byAddr) return { province: byAddr, source: 'detail' }
  const byBrief = normalizeProvince(briefAddress)
  if (byBrief) return { province: byBrief, source: 'brief' }
  const byName = normalizeProvince(name)
  if (byName) return { province: byName, source: 'name' }
  return { province: '', source: '' }
}

async function load() {
  loading.value = true
  try {
    const [res, chatRes] = await Promise.all([
      api('/api/v1/products/grouped', 'GET'),
      api('/api/v1/chat/conversations', 'GET'),
    ])
    const chatMap = new Map()
    for (const c of (chatRes?.suppliers || [])) {
      const key = c.supplier_name || c.display_name || c.login_id || ''
      if (key) chatMap.set(key, c)
    }
    const list = []
    const seen = new Set()
    for (const g of (res?.data || [])) {
      const name = g.supplier_name
      const address = String(g.archive?.address || '').trim()
      const briefAddress = String(g.archive?.brief_address || '').trim()
      const chat = chatMap.get(name)
      const { province, source } = resolveProvince(address, briefAddress, name)
      list.push({
        name,
        address,
        briefAddress,
        province,
        source,
        inferred: source === 'name',
        productCount: g.product_count || 0,
        chatCount: chat?.count || 0,
        chatBytes: chat?.bytes || 0,
        lastChatTs: chat?.last_ts || 0,
      })
      seen.add(name)
    }
    // 只有聊天记录、没有商品分组的供应商也纳入（通常无地址 → 未识别地区）
    for (const c of (chatRes?.suppliers || [])) {
      const name = c.supplier_name || c.display_name || c.login_id || ''
      if (!name || seen.has(name)) continue
      const { province, source } = resolveProvince('', '', name)
      list.push({
        name,
        address: '',
        briefAddress: '',
        province,
        source,
        inferred: source === 'name',
        productCount: 0,
        chatCount: c.count || 0,
        chatBytes: c.bytes || 0,
        lastChatTs: c.last_ts || 0,
      })
    }
    suppliers.value = list
    if (selectedProvince.value && selectedProvince.value !== UNKNOWN && !provinceStats.value.has(selectedProvince.value)) {
      selectedProvince.value = ''
    }
    await nextTick()
    renderChart()
  } catch (e) {
    console.error('[MapPage] 加载失败:', e)
    ElMessage.error('地图数据加载失败：' + (e?.message || e))
  } finally {
    loading.value = false
  }
}

function renderChart() {
  if (!chartEl.value) return
  if (!chart) {
    chart = echarts.init(chartEl.value)
    chart.on('click', (p) => {
      if (p?.componentType === 'series' && p.name && p.name !== '南海诸岛') {
        selectedProvince.value = p.name
      }
    })
  }
  const stats = provinceStats.value
  const values = [...stats.values()].map(p => p[metric.value] || 0)
  const maxVal = Math.max(1, ...values)
  const data = PROVINCE_NAMES.map(name => ({
    name,
    value: stats.get(name)?.[metric.value] || 0,
  }))
  // 南海诸岛（地图要素）保持 0 值
  data.push({ name: '南海诸岛', value: 0 })

  chart.setOption({
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: '#fff',
      borderColor: '#e8dcc8',
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: '#303133', fontSize: 12 },
      formatter: (p) => {
        const st = stats.get(p.name)
        if (!st) return `<b>${p.name}</b><br/><span style="color:#909399">暂无供应商数据</span>`
        return `<b>${p.name}</b><br/>供应商 ${st.suppliers} 家<br/>已沟通 ${st.contacted} 家<br/>聊天 ${st.messages} 条`
      },
    },
    visualMap: {
      type: 'continuous',
      min: 0,
      max: maxVal,
      left: 12,
      bottom: 12,
      itemWidth: 12,
      itemHeight: 90,
      text: ['多', '少'],
      textStyle: { fontSize: 11, color: '#909399' },
      inRange: { color: ['#f8f4ed', '#f1dfc6', '#e0ba8a', '#c9975c', '#96662f'] },
      calculable: false,
    },
    series: [{
      name: metricLabel.value,
      type: 'map',
      map: 'china',
      roam: false,
      zoom: 1.18,
      center: [104.5, 36.5],
      selectedMode: false,
      label: { show: true, fontSize: 9, color: '#7a6a55' },
      itemStyle: { areaColor: '#f8f4ed', borderColor: '#d8c7ae', borderWidth: 0.6 },
      emphasis: {
        label: { show: true, color: '#fff', fontSize: 10 },
        itemStyle: { areaColor: '#b07b3e', borderColor: '#fff' },
      },
      data,
    }],
  }, true)
}

function onResize() { chart?.resize() }

onMounted(async () => {
  await load()
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  chart?.dispose()
  chart = null
})

watch([metric, provinceStats], async () => {
  await nextTick()
  renderChart()
})
</script>

<template>
  <div class="map-page">
    <header class="mp-head">
      <div>
        <h2 class="mp-title">工厂地图</h2>
        <p class="mp-sub">按供应商地址识别省份，统计各地区供应商数与沟通情况（地址取自店铺页「地址：...」；无地址时按公司名推断）</p>
      </div>
      <el-button type="primary" plain :loading="loading" @click="load">刷新数据</el-button>
    </header>

    <div class="mp-stats">
      <div class="st-card">
        <div class="st-num">{{ totals.provinces }}</div>
        <div class="st-label">覆盖省份</div>
      </div>
      <div class="st-card">
        <div class="st-num">{{ totals.suppliers }}</div>
        <div class="st-label">供应商总数</div>
      </div>
      <div class="st-card">
        <div class="st-num accent">{{ totals.contacted }}</div>
        <div class="st-label">已沟通供应商</div>
      </div>
      <div class="st-card">
        <div class="st-num">{{ totals.messages }}</div>
        <div class="st-label">聊天消息</div>
      </div>
      <div class="st-card clickable" :class="{ on: selectedProvince === UNKNOWN }" @click="selectedProvince = selectedProvince === UNKNOWN ? '' : UNKNOWN">
        <div class="st-num warn">{{ totals.unknown }}</div>
        <div class="st-label">未识别地区</div>
      </div>
    </div>

    <div class="mp-body">
      <section class="mp-map-card">
        <div class="mp-toolbar">
          <el-radio-group v-model="metric" size="small">
            <el-radio-button value="contacted">已沟通供应商</el-radio-button>
            <el-radio-button value="suppliers">全部供应商</el-radio-button>
            <el-radio-button value="messages">聊天消息数</el-radio-button>
          </el-radio-group>
          <span class="mp-tip">悬停看统计 · 点击省份查看该地区供应商</span>
        </div>
        <div ref="chartEl" class="mp-chart"></div>
      </section>

      <aside class="mp-side">
        <div class="side-card">
          <div class="side-title">
            省份排行
            <span class="side-sub">{{ metricLabel }}</span>
          </div>
          <div class="prov-list">
            <div
              v-for="p in provinceRows"
              :key="p.name"
              class="prov-row"
              :class="{ on: selectedProvince === p.name }"
              @click="selectedProvince = selectedProvince === p.name ? '' : p.name"
            >
              <span class="prov-name" :title="p.name">{{ p.name }}</span>
              <span class="prov-bar"><i :style="{ width: barPct(p.value) }"></i></span>
              <span class="prov-num">{{ p.value }}</span>
            </div>
            <div v-if="!provinceRows.length" class="pane-empty">
              暂无供应商地区数据。打开供应商详情页会自动采集所在地区（简略地址），打开店铺页/工厂页会补充详细地址；都没有时会按公司名识别省份。
            </div>
          </div>
        </div>

        <div class="side-card sup-card">
          <div class="side-title">
            {{ listTitle }} 供应商
            <span class="side-sub">{{ filteredSuppliers.length }} 家</span>
            <el-button v-if="selectedProvince" link type="primary" size="small" class="side-clear" @click="selectedProvince = ''">查看全部</el-button>
          </div>
          <div class="sup-list">
            <div v-for="s in filteredSuppliers" :key="s.name" class="sup-item">
              <div class="sup-main">
                <div class="sup-name" :title="s.name">{{ s.name }}</div>
                <div
                  class="sup-addr"
                  :class="{ empty: !s.address && !s.briefAddress && !s.province, inferred: s.inferred, brief: s.source === 'brief' }"
                  :title="s.address || (s.briefAddress ? `简略地址（详情页所在地区）：${s.briefAddress}` : (s.inferred ? `按公司名识别：${s.province}` : ''))"
                >
                  {{ s.address || s.briefAddress || (s.inferred ? `按公司名识别：${s.province}` : '暂无地址') }}
                </div>
              </div>
              <div class="sup-tags">
                <el-tag v-if="s.chatCount" size="small" type="warning">聊天 {{ s.chatCount }}</el-tag>
                <el-tag v-else size="small" type="info">未沟通</el-tag>
              </div>
            </div>
            <div v-if="!filteredSuppliers.length" class="pane-empty">暂无供应商</div>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.map-page { max-width: 1500px; }
.mp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
.mp-title { margin: 0; font-size: 20px; font-weight: 700; color: #303133; }
.mp-sub { margin: 6px 0 0; font-size: 12px; color: #909399; }

.mp-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.st-card {
  background: #fff; border: 1px solid #ebeef5; border-radius: 10px; padding: 14px 16px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.03);
}
.st-card.clickable { cursor: pointer; transition: border-color 0.15s, background 0.15s; }
.st-card.clickable:hover { border-color: #e0ba8a; background: #fdfaf5; }
.st-card.clickable.on { border-color: #c9975c; background: #fdf4ea; }
.st-num { font-size: 24px; font-weight: 700; color: #303133; line-height: 1.2; }
.st-num.accent { color: #c9975c; }
.st-num.warn { color: #b08a58; }
.st-label { margin-top: 4px; font-size: 12px; color: #909399; }

.mp-body { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 16px; align-items: start; }
.mp-map-card { background: #fff; border: 1px solid #ebeef5; border-radius: 10px; padding: 14px 16px 8px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.03); }
.mp-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.mp-tip { font-size: 12px; color: #a8abb2; }
.mp-chart { width: 100%; height: 600px; }

.mp-side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.side-card { background: #fff; border: 1px solid #ebeef5; border-radius: 10px; padding: 14px 16px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.03); }
.side-title { display: flex; align-items: baseline; gap: 8px; font-size: 14px; font-weight: 600; color: #303133; margin-bottom: 10px; }
.side-sub { font-size: 12px; font-weight: 400; color: #a8abb2; }
.side-clear { margin-left: auto; }

.prov-list { display: flex; flex-direction: column; gap: 4px; max-height: 240px; overflow-y: auto; }
.prov-row { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 6px; cursor: pointer; }
.prov-row:hover { background: #faf7f2; }
.prov-row.on { background: #fdf4ea; }
.prov-name { width: 96px; flex-shrink: 0; font-size: 12px; color: #606266; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.prov-bar { flex: 1; height: 8px; background: #f4f1eb; border-radius: 4px; overflow: hidden; }
.prov-bar i { display: block; height: 100%; background: linear-gradient(90deg, #e0ba8a, #c9975c); border-radius: 4px; }
.prov-num { width: 34px; text-align: right; font-size: 12px; font-weight: 600; color: #c9975c; flex-shrink: 0; }

.sup-card { display: flex; flex-direction: column; min-height: 240px; }
.sup-list { display: flex; flex-direction: column; gap: 6px; max-height: 380px; overflow-y: auto; }
.sup-item { display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border-radius: 6px; background: #fafbfc; }
.sup-item:hover { background: #fdf7ef; }
.sup-main { flex: 1; min-width: 0; }
.sup-name { font-size: 13px; font-weight: 600; color: #303133; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sup-addr { margin-top: 2px; font-size: 11px; color: #b08a58; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sup-addr.empty { color: #c0c4cc; }
.sup-addr.inferred { color: #9a8b78; }
.sup-addr.brief { color: #a57b46; font-style: italic; }
.sup-tags { flex-shrink: 0; padding-top: 1px; }

.pane-empty { font-size: 12px; color: #a8abb2; padding: 12px 4px; line-height: 1.6; }

@media (max-width: 1200px) {
  .mp-body { grid-template-columns: 1fr; }
  .mp-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .mp-chart { height: 480px; }
}
</style>
