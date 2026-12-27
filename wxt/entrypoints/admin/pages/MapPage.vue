<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts/core'
import { MapChart, ScatterChart } from 'echarts/charts'
import { TooltipComponent, VisualMapComponent, GeoComponent } from 'echarts/components'
import { LabelLayout } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { api } from '../utils/useApi.js'
import { PROVINCE_NAMES, resolveRegion, CITY_OPTIONS } from '@/utils/region.js'
import chinaGeo from '@/utils/china-map.json'

echarts.use([MapChart, ScatterChart, TooltipComponent, VisualMapComponent, GeoComponent, LabelLayout, CanvasRenderer])
echarts.registerMap('china', chinaGeo)

// 香港 / 澳门区域名称文字太长，地图上暂时隐藏
const HIDDEN_LABELS = new Set(['香港特别行政区', '澳门特别行政区'])
const MY_LOC_KEY = 'mapMyLocation'

const suppliers = ref([])
const loading = ref(false)
const metric = ref('contacted')   // contacted | suppliers | messages
const selectedProvince = ref('')
const selectedCity = ref('')
const rankMode = ref('city')      // city | province
const chartEl = ref(null)
let chart = null

// 我的位置（保存在本地浏览器存储，仅自己可见）
const myLoc = ref(null)
const myLocEditing = ref(false)
const myLocForm = ref({ name: '', cityKey: '', lng: '', lat: '' })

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

const cityStats = computed(() => {
  const map = new Map()
  for (const s of suppliers.value) {
    if (!s.city) continue
    let cur = map.get(s.city)
    if (!cur) {
      cur = {
        key: s.city,
        name: s.city,
        shortName: s.city.replace(/市$/, ''),
        province: s.province,
        parentCity: s.parentCity,
        lng: s.lng,
        lat: s.lat,
        level: s.level,
        suppliers: 0,
        contacted: 0,
        messages: 0,
        scoreSum: 0,
        scoreCount: 0,
      }
      map.set(s.city, cur)
    }
    cur.suppliers++
    if (s.chatCount > 0) {
      cur.contacted++
      cur.messages += s.chatCount
    }
    if (typeof s.factoryScore === 'number') {
      cur.scoreSum += s.factoryScore
      cur.scoreCount++
    }
  }
  return map
})

const provinceRows = computed(() => [...provinceStats.value.values()]
  .map(p => ({ ...p, key: p.name, value: p[metric.value] || 0 }))
  .filter(p => p.value > 0)
  .sort((a, b) => b.value - a.value))

const cityRows = computed(() => [...cityStats.value.values()]
  .map(c => ({ ...c, value: c[metric.value] || 0 }))
  .filter(c => c.value > 0)
  .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN')))

const rankRows = computed(() => rankMode.value === 'city' ? cityRows.value : provinceRows.value)
const maxRowValue = computed(() => rankRows.value[0]?.value || 1)
function barPct(v) { return Math.max(3, Math.round((v / maxRowValue.value) * 100)) + '%' }

const totals = computed(() => {
  const list = suppliers.value
  const contacted = list.filter(s => s.chatCount > 0)
  return {
    suppliers: list.length,
    contacted: contacted.length,
    messages: list.reduce((n, s) => n + (s.chatCount || 0), 0),
    provinces: provinceStats.value.size,
    cities: cityStats.value.size,
    unknown: list.filter(s => !s.province).length,
  }
})

const filteredSuppliers = computed(() => {
  let list = suppliers.value
  if (selectedCity.value) list = list.filter(s => s.city === selectedCity.value)
  else if (selectedProvince.value === UNKNOWN) list = list.filter(s => !s.province)
  else if (selectedProvince.value) list = list.filter(s => s.province === selectedProvince.value)
  return list.slice().sort((a, b) =>
    (b.chatCount || 0) - (a.chatCount || 0) ||
    (b.productCount || 0) - (a.productCount || 0) ||
    a.name.localeCompare(b.name, 'zh-CN'))
})

const listTitle = computed(() => {
  if (selectedCity.value) return selectedCity.value
  if (selectedProvince.value === UNKNOWN) return '未识别地区'
  return selectedProvince.value || '全部地区'
})

function scoreTagType(level) {
  if (level === '高') return 'success'
  if (level === '中') return 'warning'
  return 'info'
}

function toggleRank(p) {
  if (rankMode.value === 'city') {
    if (selectedCity.value === p.name) {
      selectedCity.value = ''
      selectedProvince.value = ''
    } else {
      selectedCity.value = p.name
      selectedProvince.value = p.province || ''
    }
  } else {
    selectedCity.value = ''
    selectedProvince.value = selectedProvince.value === p.name ? '' : p.name
  }
}

function clearSelection() {
  selectedCity.value = ''
  selectedProvince.value = ''
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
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
      const region = resolveRegion(address, briefAddress)
      const fi = g.archive?.factory_info || null
      list.push({
        name,
        address,
        briefAddress,
        province: region.province,
        city: region.city,
        parentCity: region.parentCity,
        lng: region.lng,
        lat: region.lat,
        level: region.level,
        source: region.source,
        productCount: g.product_count || 0,
        chatCount: chat?.count || 0,
        chatBytes: chat?.bytes || 0,
        lastChatTs: chat?.last_ts || 0,
        factoryScore: typeof g.archive?.factory_score === 'number' ? g.archive.factory_score : null,
        factoryLevel: g.archive?.factory_level || '',
        isFactory: fi?.['是否真实工厂'] || '',
      })
      seen.add(name)
    }
    // 只有聊天记录、没有商品分组的供应商也纳入（无地址 → 未识别地区）
    for (const c of (chatRes?.suppliers || [])) {
      const name = c.supplier_name || c.display_name || c.login_id || ''
      if (!name || seen.has(name)) continue
      list.push({
        name,
        address: '',
        briefAddress: '',
        province: '',
        city: '',
        parentCity: '',
        lng: null,
        lat: null,
        level: '',
        source: '',
        productCount: 0,
        chatCount: c.count || 0,
        chatBytes: c.bytes || 0,
        lastChatTs: c.last_ts || 0,
        factoryScore: null,
        factoryLevel: '',
        isFactory: '',
      })
    }
    suppliers.value = list
    if (selectedCity.value && !cityStats.value.has(selectedCity.value)) {
      selectedCity.value = ''
    }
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
    chart.on('click', onChartClick)
  }
  const stats = provinceStats.value
  const cStats = cityStats.value
  const values = [...stats.values()].map(p => p[metric.value] || 0)
  const maxVal = Math.max(1, ...values)
  const data = PROVINCE_NAMES.map(name => ({
    name,
    value: stats.get(name)?.[metric.value] || 0,
  }))
  // 南海诸岛（地图要素）保持 0 值
  data.push({ name: '南海诸岛', value: 0 })

  const cityPoints = [...cStats.values()].map(c => ({
    name: c.name,
    value: [c.lng, c.lat, c[metric.value] || 0],
    cityKey: c.key,
    shortName: c.shortName,
    province: c.province,
    suppliers: c.suppliers,
    contacted: c.contacted,
    messages: c.messages,
    avgScore: c.scoreCount ? Math.round(c.scoreSum / c.scoreCount) : null,
  }))
  const maxCityVal = Math.max(1, ...cityPoints.map(p => p.value[2]))

  const series = [
    {
      name: metricLabel.value,
      type: 'map',
      map: 'china',
      geoIndex: 0,
      selectedMode: false,
      data,
    },
    {
      name: '城市分布',
      type: 'scatter',
      coordinateSystem: 'geo',
      geoIndex: 0,
      z: 5,
      symbolSize: (val) => 6 + Math.sqrt(Math.max(0, val[2] || 0) / maxCityVal) * 18,
      data: cityPoints,
      itemStyle: {
        color: '#c9873c',
        opacity: 0.85,
        borderColor: '#fff',
        borderWidth: 1.2,
      },
      label: {
        show: true,
        position: 'right',
        formatter: (p) => `${p.data.shortName}${p.data.value[2] ? ' ' + p.data.value[2] : ''}`,
        fontSize: 10,
        color: '#6b4b22',
        backgroundColor: 'rgba(255,255,255,0.78)',
        padding: [1, 3],
        borderRadius: 3,
      },
      labelLayout: { moveOverlap: 'shiftY' },
      emphasis: {
        scale: 1.4,
        label: { show: true, fontWeight: 600 },
      },
    },
  ]

  if (myLoc.value) {
    series.push({
      name: '我的位置',
      type: 'scatter',
      coordinateSystem: 'geo',
      geoIndex: 0,
      z: 8,
      symbol: 'diamond',
      symbolSize: 16,
      data: [{ name: myLoc.value.name, value: [myLoc.value.lng, myLoc.value.lat] }],
      itemStyle: { color: '#2f7fe0', borderColor: '#fff', borderWidth: 2 },
      label: {
        show: true,
        position: 'right',
        formatter: (p) => p.data.name,
        fontSize: 11,
        fontWeight: 600,
        color: '#2f7fe0',
        backgroundColor: 'rgba(255,255,255,0.88)',
        padding: [2, 4],
        borderRadius: 3,
      },
    })
  }

  chart.setOption({
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: '#fff',
      borderColor: '#e8dcc8',
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: '#303133', fontSize: 12 },
      extraCssText: 'max-width: 320px; white-space: normal;',
      formatter: (p) => {
        if (p.seriesName === '我的位置') {
          const loc = myLoc.value
          if (!loc) return ''
          return `<b>${esc(loc.name)}</b><br/><span style="color:#909399">我的位置 · ${loc.lng.toFixed(3)}, ${loc.lat.toFixed(3)}</span>`
        }
        if (p.seriesType === 'scatter') {
          const d = p.data || {}
          const lines = [
            `<b>${esc(d.name)}</b>${d.province && d.province !== d.name ? `<span style="color:#909399"> · ${esc(d.province)}</span>` : ''}`,
            `供应商 ${d.suppliers} 家 · 已沟通 ${d.contacted} 家`,
            `聊天 ${d.messages} 条`,
          ]
          if (d.avgScore != null) lines.push(`工厂评分均值 ${d.avgScore} 分`)
          const all = suppliers.value.filter(s => s.city === d.cityKey)
          const top = all.slice()
            .sort((a, b) => (b.factoryScore ?? -1) - (a.factoryScore ?? -1))
            .slice(0, 5)
          if (top.length) {
            lines.push('<span style="color:#909399">供应商：</span>')
            for (const s of top) {
              const score = s.factoryScore != null
                ? `（${s.factoryScore}分${s.factoryLevel ? '·' + s.factoryLevel : ''}）`
                : '（未评分）'
              lines.push(`· ${esc(s.name)}${score}`)
            }
            if (all.length > top.length) lines.push(`… 共 ${all.length} 家，点击查看全部`)
          }
          return lines.join('<br/>')
        }
        const st = stats.get(p.name)
        if (!st) return `<b>${esc(p.name)}</b><br/><span style="color:#909399">暂无供应商数据</span>`
        const cityCount = [...cStats.values()].filter(c => c.province === p.name).length
        return `<b>${esc(p.name)}</b><br/>供应商 ${st.suppliers} 家<br/>已沟通 ${st.contacted} 家<br/>聊天 ${st.messages} 条`
          + (cityCount ? `<br/>覆盖城市 ${cityCount} 个` : '')
          + '<br/><span style="color:#909399">点击查看该省供应商</span>'
      },
    },
    visualMap: {
      type: 'continuous',
      seriesIndex: 0,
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
    geo: {
      map: 'china',
      roam: true,
      zoom: 1.18,
      center: [104.5, 36.5],
      scaleLimit: { min: 0.9, max: 12 },
      selectedMode: false,
      label: {
        show: true,
        fontSize: 9,
        color: '#7a6a55',
        formatter: (p) => HIDDEN_LABELS.has(p.name) ? '' : p.name,
      },
      itemStyle: { areaColor: '#f8f4ed', borderColor: '#d8c7ae', borderWidth: 0.6 },
      emphasis: {
        label: { show: true, color: '#fff', fontSize: 10, formatter: (p) => HIDDEN_LABELS.has(p.name) ? '' : p.name },
        itemStyle: { areaColor: '#b07b3e', borderColor: '#fff' },
      },
    },
    series,
  }, true)
}

function onChartClick(p) {
  const d = p?.data
  if (p?.seriesName === '我的位置') return
  if (p?.seriesType === 'scatter' && d?.cityKey) {
    if (selectedCity.value === d.cityKey) {
      clearSelection()
    } else {
      selectedCity.value = d.cityKey
      selectedProvince.value = d.province || ''
    }
    return
  }
  const name = p?.name
  if (name && name !== '南海诸岛' && PROVINCE_NAMES.includes(name)) {
    selectedCity.value = ''
    selectedProvince.value = selectedProvince.value === name ? '' : name
  }
}

// ── 我的位置 ──
async function loadMyLoc() {
  try {
    const { [MY_LOC_KEY]: saved } = await browser.storage.local.get(MY_LOC_KEY)
    if (saved && Number.isFinite(Number(saved.lng)) && Number.isFinite(Number(saved.lat))) {
      myLoc.value = {
        name: saved.name || '我的位置',
        lng: Number(saved.lng),
        lat: Number(saved.lat),
      }
    }
  } catch (e) {
    console.error('[MapPage] 读取我的位置失败:', e)
  }
}

function editMyLoc() {
  if (myLoc.value) {
    myLocForm.value = {
      name: myLoc.value.name,
      cityKey: '',
      lng: String(myLoc.value.lng),
      lat: String(myLoc.value.lat),
    }
  } else {
    myLocForm.value = { name: '我的位置', cityKey: '', lng: '', lat: '' }
  }
  myLocEditing.value = true
}

function onPickMyCity(key) {
  const c = CITY_OPTIONS.find(o => o.key === key)
  if (!c) return
  myLocForm.value.lng = String(c.lng)
  myLocForm.value.lat = String(c.lat)
}

async function saveMyLoc() {
  const lng = Number(myLocForm.value.lng)
  const lat = Number(myLocForm.value.lat)
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < 73 || lng > 135 || lat < 3 || lat > 54) {
    ElMessage.warning('请填写有效的经纬度（中国范围：经度 73~135，纬度 3~54）')
    return
  }
  const loc = {
    name: String(myLocForm.value.name || '').trim() || '我的位置',
    lng,
    lat,
  }
  try {
    await browser.storage.local.set({ [MY_LOC_KEY]: loc })
  } catch (e) {
    ElMessage.error('保存失败：' + (e?.message || e))
    return
  }
  myLoc.value = loc
  myLocEditing.value = false
  ElMessage.success('已保存我的位置')
  renderChart()
}

async function clearMyLoc() {
  try {
    await browser.storage.local.remove(MY_LOC_KEY)
  } catch (e) {
    console.error('[MapPage] 清除我的位置失败:', e)
  }
  myLoc.value = null
  myLocEditing.value = false
  renderChart()
}

function onResize() { chart?.resize() }

onMounted(async () => {
  await loadMyLoc()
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
watch(rankMode, () => {
  if (rankMode.value === 'province') selectedCity.value = ''
})
</script>

<template>
  <div class="map-page">
    <header class="mp-head">
      <div>
        <h2 class="mp-title">工厂地图</h2>
        <p class="mp-sub">按供应商地址识别到城市（如 浙江省 · 金华市 / 义乌市），标注每个城市的位置与供应商，支持缩放；地址取自工商注册地址/店铺页「地址」/详情页所在地区，未采集到地址的归入「未识别地区」</p>
      </div>
      <el-button type="primary" plain :loading="loading" @click="load">刷新数据</el-button>
    </header>

    <div class="mp-stats">
      <div class="st-card">
        <div class="st-num">{{ totals.cities }}</div>
        <div class="st-label">覆盖城市（{{ totals.provinces }} 省）</div>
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
      <div class="st-card clickable" :class="{ on: selectedProvince === UNKNOWN }" @click="selectedProvince = selectedProvince === UNKNOWN ? '' : UNKNOWN; selectedCity = ''">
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
          <span class="mp-tip">滚轮缩放 · 拖拽移动 · 悬停看统计 · 点击省份/城市查看供应商</span>
        </div>
        <div ref="chartEl" class="mp-chart"></div>
      </section>

      <aside class="mp-side">
        <div class="side-card">
          <div class="side-title">
            {{ rankMode === 'city' ? '城市排行' : '省份排行' }}
            <span class="side-sub">{{ metricLabel }}</span>
            <el-radio-group v-model="rankMode" size="small" class="side-switch">
              <el-radio-button value="city">市</el-radio-button>
              <el-radio-button value="province">省</el-radio-button>
            </el-radio-group>
          </div>
          <div class="prov-list">
            <div
              v-for="p in rankRows"
              :key="p.key"
              class="prov-row"
              :class="{ on: rankMode === 'city' ? selectedCity === p.name : (selectedProvince === p.name && !selectedCity) }"
              @click="toggleRank(p)"
            >
              <span class="prov-name" :title="rankMode === 'city' && p.province ? `${p.province} · ${p.name}` : p.name">{{ p.name }}</span>
              <span class="prov-bar"><i :style="{ width: barPct(p.value) }"></i></span>
              <span class="prov-num">{{ p.value }}</span>
            </div>
            <div v-if="!rankRows.length" class="pane-empty">
              暂无供应商地区数据。进入供应商商品详情页会自动采集所在地区（简略地址），进入店铺主页会补充详细地址；未采集到地址的供应商归入「未识别地区」，不会按公司名猜测。
            </div>
          </div>
        </div>

        <div class="side-card">
          <div class="side-title">
            我的位置
            <span v-if="myLoc && !myLocEditing" class="side-sub">{{ myLoc.lng.toFixed(3) }}, {{ myLoc.lat.toFixed(3) }}</span>
            <el-button v-if="!myLocEditing" link type="primary" size="small" class="side-clear" @click="editMyLoc">{{ myLoc ? '修改' : '设置' }}</el-button>
          </div>
          <template v-if="myLocEditing">
            <div class="myloc-form">
              <el-input v-model="myLocForm.name" size="small" maxlength="20" placeholder="位置名称（如：我的公司）" />
              <el-select
                v-model="myLocForm.cityKey"
                size="small"
                filterable
                clearable
                placeholder="选择城市自动定位（也可直接填经纬度）"
                @change="onPickMyCity"
              >
                <el-option v-for="c in CITY_OPTIONS" :key="c.key" :label="c.label" :value="c.key" />
              </el-select>
              <div class="myloc-coords">
                <el-input v-model="myLocForm.lng" size="small" placeholder="经度，如 120.075" />
                <el-input v-model="myLocForm.lat" size="small" placeholder="纬度，如 29.307" />
              </div>
              <div class="myloc-actions">
                <el-button size="small" type="primary" @click="saveMyLoc">保存</el-button>
                <el-button size="small" @click="myLocEditing = false">取消</el-button>
                <el-button v-if="myLoc" size="small" type="danger" link @click="clearMyLoc">清除</el-button>
              </div>
            </div>
          </template>
          <template v-else>
            <div v-if="myLoc" class="myloc-view">{{ myLoc.name }}</div>
            <div v-else class="myloc-hint">可填写自己的位置（选择城市自动定位，或手动填写经纬度），会在地图上用蓝色标记显示。</div>
          </template>
        </div>

        <div class="side-card sup-card">
          <div class="side-title">
            {{ listTitle }} 供应商
            <span class="side-sub">{{ filteredSuppliers.length }} 家</span>
            <el-button v-if="selectedProvince || selectedCity" link type="primary" size="small" class="side-clear" @click="clearSelection">查看全部</el-button>
          </div>
          <div class="sup-list">
            <div v-for="s in filteredSuppliers" :key="s.name" class="sup-item">
              <div class="sup-main">
                <div class="sup-name" :title="s.name">{{ s.name }}</div>
                <div
                  class="sup-addr"
                  :class="{ empty: !s.address && !s.briefAddress, brief: s.source === 'brief' }"
                  :title="s.address || (s.briefAddress ? `简略地址（详情页所在地区）：${s.briefAddress}` : '暂无地址（进入详情页或店铺主页后自动补充）')"
                >
                  {{ s.address || s.briefAddress || '暂无地址' }}
                </div>
                <div class="sup-tags">
                  <el-tag v-if="s.city" size="small" effect="plain" type="primary">{{ s.parentCity ? s.parentCity + ' · ' + s.city : s.city }}</el-tag>
                  <el-tag v-if="s.chatCount" size="small" type="warning">聊天 {{ s.chatCount }}</el-tag>
                  <el-tag v-else size="small" type="info">未沟通</el-tag>
                  <el-tag v-if="s.isFactory === '是'" size="small" type="success" effect="plain">真实工厂</el-tag>
                  <el-tag v-else-if="s.isFactory === '否'" size="small" type="info" effect="plain">非工厂</el-tag>
                  <el-tag v-if="s.factoryScore != null" size="small" :type="scoreTagType(s.factoryLevel)" effect="plain">
                    工厂评分 {{ s.factoryScore }}{{ s.factoryLevel ? ' · ' + s.factoryLevel : '' }}
                  </el-tag>
                  <el-tag v-else size="small" type="info" effect="plain">工厂未评分</el-tag>
                </div>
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
.side-switch { margin-left: auto; }

.prov-list { display: flex; flex-direction: column; gap: 4px; max-height: 240px; overflow-y: auto; }
.prov-row { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 6px; cursor: pointer; }
.prov-row:hover { background: #faf7f2; }
.prov-row.on { background: #fdf4ea; }
.prov-name { width: 96px; flex-shrink: 0; font-size: 12px; color: #606266; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.prov-bar { flex: 1; height: 8px; background: #f4f1eb; border-radius: 4px; overflow: hidden; }
.prov-bar i { display: block; height: 100%; background: linear-gradient(90deg, #e0ba8a, #c9975c); border-radius: 4px; }
.prov-num { width: 34px; text-align: right; font-size: 12px; font-weight: 600; color: #c9975c; flex-shrink: 0; }

.myloc-form { display: flex; flex-direction: column; gap: 8px; }
.myloc-coords { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.myloc-actions { display: flex; align-items: center; gap: 8px; }
.myloc-view { font-size: 13px; color: #303133; }
.myloc-hint { font-size: 12px; color: #a8abb2; line-height: 1.6; }

.sup-card { display: flex; flex-direction: column; min-height: 240px; }
.sup-list { display: flex; flex-direction: column; gap: 6px; max-height: 460px; overflow-y: auto; }
.sup-item { display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border-radius: 6px; background: #fafbfc; }
.sup-item:hover { background: #fdf7ef; }
.sup-main { flex: 1; min-width: 0; }
.sup-name { font-size: 13px; font-weight: 600; color: #303133; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sup-addr { margin-top: 2px; font-size: 11px; color: #b08a58; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sup-addr.empty { color: #c0c4cc; }
.sup-addr.brief { color: #a57b46; font-style: italic; }
.sup-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }

.pane-empty { font-size: 12px; color: #a8abb2; padding: 12px 4px; line-height: 1.6; }

@media (max-width: 1200px) {
  .mp-body { grid-template-columns: 1fr; }
  .mp-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .mp-chart { height: 480px; }
}
</style>
