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
import {
  normAddress, loadAmapKey, saveAmapKey, loadGeocodeCache, saveGeocodeCache,
  isFreshFail, geocodeAddress, isAccurateLevel,
} from '@/utils/geocode.js'
import { getRemoteConfig, remoteApi } from '@/utils/remoteClient.js'
import chinaGeo from '@/utils/china-map.json'
import provinceMaps from '@/utils/china-province-maps.json'
import cityMaps from '@/utils/china-city-maps.json'

echarts.use([MapChart, ScatterChart, TooltipComponent, VisualMapComponent, GeoComponent, LabelLayout, CanvasRenderer])
echarts.registerMap('china', chinaGeo)

// 香港 / 澳门区域名称文字太长，地图上暂时隐藏
const HIDDEN_LABELS = new Set(['香港特别行政区', '澳门特别行政区'])
const MUNI_PROVINCES = new Set(['北京市', '天津市', '上海市', '重庆市'])
const MY_LOC_KEY = 'mapMyLocation'
const registeredMaps = new Set()
const boundsCache = new Map()
const fallbackCityGeoCache = new Map()
const cityRegionNamesCache = new Map()
const PART_SUFFIX = '__part'

const suppliers = ref([])
const allSuppliers = ref([])     // 未按「全部/我的/同事」筛选的完整列表
const mapFilter = ref('all')      // all=全部 | mine=我的 | others=同事
const serverGeocodeReady = ref(false) // 已登录服务器且管理员已配置高德 Key：可走服务器代理
const geoAutoShare = ref(true)        // 管理员开关：解析结果是否自动共享给团队（写回供应商 geo 并同步）
const loading = ref(false)
const metric = ref('contacted')   // contacted | suppliers | messages
const selectedProvince = ref('')
const selectedRegion = ref('')    // 当前省/市地图里的市或区县筛选
const drillProvince = ref('')     // 当前进入查看的省份
const drillCity = ref('')         // 当前进入查看的城市
const chartEl = ref(null)
let chart = null

const focusedSupplierName = ref('')   // 点击右侧列表后在图上高亮的供应商

// 我的位置（保存在本地浏览器存储，仅自己可见）
const myLoc = ref(null)
const myLocEditing = ref(false)
const myLocForm = ref({ name: '', cityKey: '', lng: '', lat: '' })

// 高德地理编码（Key 与缓存仅保存在本地浏览器存储）
const amapKey = ref('')
const amapKeyInput = ref('')
const geocodeCache = {}
const geocodeProgress = ref({ running: false, done: 0, total: 0, failed: 0, error: '' })

const METRIC_LABEL = { contacted: '已沟通供应商', suppliers: '全部供应商', messages: '聊天消息数' }
const metricLabel = computed(() => METRIC_LABEL[metric.value] || '')
const UNKNOWN = '__unknown__'

function cityOf(s) {
  if (MUNI_PROVINCES.has(s.province)) return s.province
  return s.parentCity || s.city || ''
}
function countyOf(s) {
  return s.district || (s.parentCity ? s.city : '')
}

function hasProvinceMap(name) {
  return !!(provinceMaps[name] && provinceMaps[name].features?.length)
}

function getCityGeoJson(cityName, provinceName) {
  if (!cityName) return null
  if (cityMaps[cityName]?.features?.length) return cityMaps[cityName]
  const key = `${provinceName}|${cityName}`
  if (fallbackCityGeoCache.has(key)) return fallbackCityGeoCache.get(key)
  const feat = provinceMaps[provinceName]?.features?.find(f => f.properties?.name === cityName)
  const geo = feat ? { type: 'FeatureCollection', features: [feat] } : null
  fallbackCityGeoCache.set(key, geo)
  return geo
}

// 拆分出的飞地/分片要素（如 青山湖区__part0）归属原行政区，但不参与高亮着色
function baseRegionName(name) {
  const s = String(name || '')
  const i = s.indexOf(PART_SUFFIX)
  return i >= 0 ? s.slice(0, i) : s
}

function hideRegionLabel(name) {
  return HIDDEN_LABELS.has(baseRegionName(name)) || String(name || '').includes(PART_SUFFIX)
}

function getCityRegionNames(cityName, provinceName) {
  const key = `${provinceName}|${cityName}`
  if (cityRegionNamesCache.has(key)) return cityRegionNamesCache.get(key)
  const geo = getCityGeoJson(cityName, provinceName)
  const names = geo
    ? [...new Set(geo.features.map(f => baseRegionName(f.properties?.name || '')).filter(Boolean))]
    : []
  cityRegionNamesCache.set(key, names)
  return names
}

// 当前地图层级下，供应商归属的区域名（省视图中为地级市/直辖区的区；市视图中为区县）
function currentRegionOf(s) {
  if (drillCity.value) {
    if (cityOf(s) !== drillCity.value) return ''
    const names = getCityRegionNames(drillCity.value, drillProvince.value)
    return names.length <= 1 ? drillCity.value : countyOf(s)
  }
  if (drillProvince.value) {
    return MUNI_PROVINCES.has(drillProvince.value) ? countyOf(s) : cityOf(s)
  }
  return ''
}

const provinceStats = computed(() => {
  const map = new Map()
  for (const s of suppliers.value) {
    if (!s.province) continue
    const cur = map.get(s.province) || { name: s.province, suppliers: 0, contacted: 0, messages: 0, located: 0 }
    cur.suppliers++
    if (s.chatCount > 0) {
      cur.contacted++
      cur.messages += s.chatCount
    }
    if (s.geo) cur.located++
    map.set(s.province, cur)
  }
  return map
})

// 当前省/市地图按要素聚合
const mapLevelStats = computed(() => {
  const map = new Map()
  if (!drillProvince.value) return map
  for (const s of suppliers.value) {
    if (s.province !== drillProvince.value) continue
    if (drillCity.value && cityOf(s) !== drillCity.value) continue
    const region = currentRegionOf(s)
    if (!region) continue
    const cur = map.get(region) || { name: region, suppliers: 0, contacted: 0, messages: 0, located: 0 }
    cur.suppliers++
    if (s.chatCount > 0) {
      cur.contacted++
      cur.messages += s.chatCount
    }
    if (s.geo) cur.located++
    map.set(region, cur)
  }
  return map
})

const provinceRows = computed(() => [...provinceStats.value.values()]
  .map(p => ({ ...p, key: p.name, value: p[metric.value] || 0 }))
  .filter(p => p.value > 0)
  .sort((a, b) => b.value - a.value))

const mapLevelRows = computed(() => [...mapLevelStats.value.values()]
  .map(r => ({ ...r, key: r.name, value: r[metric.value] || 0 }))
  .filter(r => r.value > 0)
  .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN')))

const rankRows = computed(() => drillProvince.value ? mapLevelRows.value : provinceRows.value)
const rankTitle = computed(() => {
  if (!drillProvince.value) return '省份排行'
  if (drillCity.value) return '区县排行'
  return MUNI_PROVINCES.has(drillProvince.value) ? '区域排行' : '城市排行'
})
const maxRowValue = computed(() => rankRows.value[0]?.value || 1)
function barPct(v) { return Math.max(3, Math.round((v / maxRowValue.value) * 100)) + '%' }

const geoSummary = computed(() => {
  const res = { accurate: 0, approx: 0, failed: 0, pending: 0, noAddress: 0 }
  for (const s of suppliers.value) {
    if (!s.address) { res.noAddress++; continue }
    if (s.geo) {
      if (s.geo.accurate) res.accurate++
      else res.approx++
    } else if (s.geoState === 'failed') res.failed++
    else res.pending++
  }
  return res
})

const totals = computed(() => {
  const list = suppliers.value
  const contacted = list.filter(s => s.chatCount > 0)
  return {
    suppliers: list.length,
    contacted: contacted.length,
    messages: list.reduce((n, s) => n + (s.chatCount || 0), 0),
    provinces: provinceStats.value.size,
    cities: new Set(list.filter(s => s.city).map(s => s.city)).size,
    located: list.filter(s => s.geo).length,
    unknown: list.filter(s => !s.province).length,
  }
})

const filteredSuppliers = computed(() => {
  let list = suppliers.value
  if (selectedProvince.value === UNKNOWN) list = list.filter(s => !s.province)
  else if (selectedRegion.value) {
    list = list.filter(s => {
      if (s.province !== drillProvince.value) return false
      if (drillCity.value && cityOf(s) !== drillCity.value) return false
      return currentRegionOf(s) === selectedRegion.value
    })
  } else if (selectedProvince.value) list = list.filter(s => s.province === selectedProvince.value)
  return list.slice().sort((a, b) =>
    (b.chatCount || 0) - (a.chatCount || 0) ||
    (b.productCount || 0) - (a.productCount || 0) ||
    a.name.localeCompare(b.name, 'zh-CN'))
})

const listTitle = computed(() => {
  if (selectedProvince.value === UNKNOWN) return '未识别地区'
  if (selectedRegion.value) return selectedRegion.value
  if (drillCity.value) return drillCity.value
  return selectedProvince.value || '全部地区'
})

// 地图筛选：全部 / 我的（我看过或采集过）/ 同事（其他成员看过或采集过）
function applyMapFilter() {
  const list = allSuppliers.value
  const f = mapFilter.value
  if (f === 'mine') {
    suppliers.value = list.filter(s => s.localOwned || (s.contributors || []).some(c => c.is_self))
  } else if (f === 'others') {
    suppliers.value = list.filter(s => (s.contributors || []).some(c => !c.is_self))
  } else {
    suppliers.value = list
  }
  if (selectedRegion.value && !mapLevelStats.value.has(selectedRegion.value)) selectedRegion.value = ''
  if (selectedProvince.value && selectedProvince.value !== UNKNOWN && !provinceStats.value.has(selectedProvince.value)) {
    selectedProvince.value = ''
    drillProvince.value = ''
    drillCity.value = ''
  }
  nextTick(() => renderChart())
}

function scoreTagType(level) {
  if (level === '高') return 'success'
  if (level === '中') return 'warning'
  return 'info'
}

function shortSupplierName(name) {
  const s = String(name || '').replace(/(有限责任公司|股份有限公司|有限公司|公司|工厂|厂|商行|经营部|店)$/, '')
  return s.length > 10 ? s.slice(0, 10) + '…' : s
}

// ── 进入 / 退出省、市 ──
function enterProvince(name) {
  focusedSupplierName.value = ''
  if (!hasProvinceMap(name)) {
    selectedProvince.value = selectedProvince.value === name ? '' : name
    selectedRegion.value = ''
    return
  }
  drillProvince.value = name
  drillCity.value = ''
  selectedProvince.value = name
  selectedRegion.value = ''
}

function enterCity(name) {
  focusedSupplierName.value = ''
  const prov = drillProvince.value
  if (!getCityGeoJson(name, prov)) {
    selectedRegion.value = selectedRegion.value === name ? '' : name
    return
  }
  drillCity.value = name
  selectedRegion.value = ''
}

function exitProvince() {
  focusedSupplierName.value = ''
  drillProvince.value = ''
  drillCity.value = ''
  selectedProvince.value = ''
  selectedRegion.value = ''
}

function goBack() {
  focusedSupplierName.value = ''
  if (drillCity.value) {
    drillCity.value = ''
    selectedRegion.value = ''
    return
  }
  if (drillProvince.value) exitProvince()
}

const backLabel = computed(() => {
  if (drillCity.value) return `← 返回${drillProvince.value}`
  if (drillProvince.value) return '← 返回全国'
  return ''
})

const crumbText = computed(() => {
  if (drillCity.value) return `${drillProvince.value} · ${drillCity.value}`
  return drillProvince.value
})

function onRankClick(p) {
  focusedSupplierName.value = ''
  if (!drillProvince.value) {
    enterProvince(p.name)
  } else {
    selectedRegion.value = selectedRegion.value === p.name ? '' : p.name
  }
}

function toggleUnknown() {
  focusedSupplierName.value = ''
  if (selectedProvince.value === UNKNOWN) {
    selectedProvince.value = ''
  } else {
    drillProvince.value = ''
    drillCity.value = ''
    selectedRegion.value = ''
    selectedProvince.value = UNKNOWN
  }
}

function clearSelection() {
  focusedSupplierName.value = ''
  if (selectedRegion.value) {
    selectedRegion.value = ''
    return
  }
  if (!drillProvince.value) {
    selectedProvince.value = ''
    selectedRegion.value = ''
  }
}

// ── 点击右侧供应商列表 → 跳转到对应地区并放大到其位置 ──
let pendingFocus = null

function applyPendingFocus() {
  if (!pendingFocus || !chart) return
  const f = pendingFocus
  pendingFocus = null
  chart.setOption({ geo: { center: [f.lng, f.lat], zoom: f.zoom } })
}

function focusSupplier(s) {
  if (!s.geo) {
    focusedSupplierName.value = ''
    if (s.province && hasProvinceMap(s.province) && drillProvince.value !== s.province) {
      drillProvince.value = s.province
      drillCity.value = ''
      selectedProvince.value = s.province
      selectedRegion.value = ''
    }
    ElMessage.info('该供应商还没有真实经纬度（需要详细地址并完成高德解析）')
    return
  }
  focusedSupplierName.value = s.name
  let changed = false
  let level = 'nation'
  if (s.province && hasProvinceMap(s.province)) {
    if (drillProvince.value !== s.province) {
      drillProvince.value = s.province
      drillCity.value = ''
      selectedProvince.value = s.province
      selectedRegion.value = ''
      changed = true
    }
    const city = cityOf(s)
    if (!MUNI_PROVINCES.has(s.province) && city && drillCity.value !== city && getCityGeoJson(city, s.province)) {
      drillCity.value = city
      selectedRegion.value = ''
      changed = true
    }
    level = drillCity.value ? 'city' : 'province'
  }
  const zoom = level === 'city' ? 7 : level === 'province' ? 9 : 6
  pendingFocus = { lng: s.geo.lng, lat: s.geo.lat, zoom }
  if (changed) {
    // 等待 watch 触发重新渲染后再聚焦放大
    return
  }
  renderChart()
  applyPendingFocus()
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// ── 地理编码状态 ──
function attachGeoState(s) {
  s.geoError = ''
  if (!s.address) {
    s.geo = null
    s.geoState = 'none'
    return
  }
  const entry = geocodeCache[normAddress(s.address)]
  if (entry?.ok) {
    s.geo = { lng: entry.lng, lat: entry.lat, level: entry.level, accurate: isAccurateLevel(entry.level), formatted: entry.formatted || '' }
    s.geoState = 'ok'
  } else if (isFreshFail(entry)) {
    s.geo = null
    s.geoState = 'failed'
    s.geoError = entry.reason || ''
  } else {
    s.geo = null
    s.geoState = 'pending'
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// 地理编码：已登录服务器时优先走服务器代理（管理员配置的高德 Key，结果全队共享缓存）；
// 服务器不可用/未配置 Key 时回退到本机填写的高德 Key 直连
async function geocodeWithFallback(address) {
  const key = amapKey.value
  let serverErr = null
  const cfg = await getRemoteConfig()
  if (cfg.serverAddress && cfg.sessionToken) {
    try {
      return await remoteApi('/api/v1/geo/geocode', 'POST', { address })
    } catch (e) {
      serverErr = e
    }
  }
  if (key) return geocodeAddress(address, key)
  if (serverErr) throw serverErr
  throw new Error('缺少地址或高德 Key')
}

async function runGeocode(retryFailed = false) {
  if (geocodeProgress.value.running) return
  const cfg = await getRemoteConfig()
  const serverReady = !!(cfg.serverAddress && cfg.sessionToken)
  if (serverReady) {
    const geoCfg = await remoteApi('/api/v1/geo/config').catch(() => null)
    geoAutoShare.value = geoCfg?.auto_share !== false
    serverGeocodeReady.value = !!geoCfg?.has_key
  } else {
    serverGeocodeReady.value = false
  }
  if (!serverReady && !amapKey.value) {
    ElMessage.warning('请先填写高德开放平台「Web服务」Key')
    return
  }
  const targets = suppliers.value.filter(s => {
    if (!s.address) return false
    const entry = geocodeCache[normAddress(s.address)]
    if (entry?.ok) return false
    if (!retryFailed && isFreshFail(entry)) return false
    return true
  })
  if (!targets.length) {
    if (retryFailed) ElMessage.info('没有需要重试的地址')
    return
  }
  geocodeProgress.value = { running: true, done: 0, total: targets.length, failed: 0, error: '' }
  for (const s of targets) {
    const ck = normAddress(s.address)
    try {
      const result = await geocodeWithFallback(s.address)
      if (result) {
        geocodeCache[ck] = { ok: true, ...result, ts: Date.now() }
        s.geo = { lng: result.lng, lat: result.lat, level: result.level, accurate: result.accurate, formatted: result.formatted }
        s.geoState = 'ok'
        s.geoError = ''
        // 解析结果写回供应商档案并随同步共享给团队；管理员关闭「自动共享」时只在本地使用
        if (geoAutoShare.value) {
          try { await api('/api/v1/suppliers/geo', 'POST', { name: s.name, geo: { ...s.geo, updated_at: Date.now() } }) } catch {}
        }
      } else {
        geocodeCache[ck] = { ok: false, reason: '高德未匹配到该地址', ts: Date.now() }
        s.geo = null
        s.geoState = 'failed'
        s.geoError = '高德未匹配到该地址'
        geocodeProgress.value.failed++
      }
    } catch (e) {
      const msg = e?.message || String(e)
      // Key 无效 / 配额用完等，直接中止本次批量解析
      if (/INVALID|KEY|QUOTA|LIMIT|权限|配额|OVER/i.test(msg)) {
        geocodeProgress.value.error = msg
        geocodeProgress.value.running = false
        saveGeocodeCache(geocodeCache)
        ElMessage.error('高德地理编码失败：' + msg)
        return
      }
      geocodeCache[ck] = { ok: false, reason: msg, ts: Date.now() }
      s.geo = null
      s.geoState = 'failed'
      s.geoError = msg
      geocodeProgress.value.failed++
    }
    geocodeProgress.value.done++
    saveGeocodeCache(geocodeCache)
    await sleep(320)
  }
  saveGeocodeCache(geocodeCache)
  geocodeProgress.value.running = false
  await nextTick()
  renderChart()
}

async function saveKeyAndGeocode() {
  const k = String(amapKeyInput.value || '').trim()
  if (!k) {
    ElMessage.warning('请填写高德「Web服务」Key')
    return
  }
  amapKey.value = await saveAmapKey(k)
  amapKeyInput.value = amapKey.value
  ElMessage.success('已保存高德 Key（仅存本机浏览器）')
  runGeocode(false)
}

async function load() {
  loading.value = true
  try {
    const cfg = await getRemoteConfig()
    const remoteReady = !!(cfg.serverAddress && cfg.sessionToken)
    const [res, chatRes, pointsRes, geoCfg] = await Promise.all([
      api('/api/v1/products/grouped', 'GET'),
      api('/api/v1/chat/conversations', 'GET'),
      // 已登录服务器：拉取全队点位（共享 geo + 贡献者头像）
      remoteReady ? remoteApi('/api/v1/suppliers/map-points?filter=all').catch(() => null) : Promise.resolve(null),
      // 服务器地理编码配置：管理员是否配置了高德 Key、是否自动共享解析结果
      remoteReady ? remoteApi('/api/v1/geo/config').catch(() => null) : Promise.resolve(null),
    ])
    geoAutoShare.value = geoCfg?.auto_share !== false
    serverGeocodeReady.value = remoteReady && !!geoCfg?.has_key
    const remotePoints = new Map()
    if (Array.isArray(pointsRes)) for (const p of pointsRes) remotePoints.set(p.name, p)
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
      const point = remotePoints.get(name)
      const sharedGeo = point?.geo || g.archive?.geo || null
      const s = {
        name,
        address,
        briefAddress,
        province: region.province,
        city: region.city,
        parentCity: region.parentCity,
        district: region.district,
        detailed: region.detailed,
        source: region.source,
        hasBizAddress: !!String(g.archive?.business_info?.['注册地址'] || '').trim(),
        productCount: g.product_count || 0,
        chatCount: chat?.count || 0,
        chatBytes: chat?.bytes || 0,
        lastChatTs: chat?.last_ts || 0,
        factoryScore: typeof g.archive?.factory_score === 'number' ? g.archive.factory_score : null,
        factoryLevel: g.archive?.factory_level || '',
        isFactory: fi?.['是否真实工厂'] || '',
        contributors: point?.contributors || g.archive?.contributors || [],
        localOwned: (g.product_count || 0) > 0 || (g.comment_count || 0) > 0
          || (g.products || []).some(p => (p.comment_count || 0) > 0),
      }
      attachGeoState(s)
      if (sharedGeo && Number.isFinite(Number(sharedGeo.lng)) && Number.isFinite(Number(sharedGeo.lat))) {
        s.geo = {
          lng: Number(sharedGeo.lng), lat: Number(sharedGeo.lat),
          level: sharedGeo.level || '', accurate: !!sharedGeo.accurate, formatted: sharedGeo.formatted || '',
        }
        s.geoState = 'ok'
        s.geoError = ''
      }
      list.push(s)
      seen.add(name)
    }
    // 只有聊天记录、没有商品分组的供应商也纳入（无地址 → 未识别地区）
    for (const c of (chatRes?.suppliers || [])) {
      const name = c.supplier_name || c.display_name || c.login_id || ''
      if (!name || seen.has(name)) continue
      const s = {
        name,
        address: '',
        briefAddress: '',
        province: '',
        city: '',
        parentCity: '',
        district: '',
        detailed: null,
        source: '',
        hasBizAddress: false,
        productCount: 0,
        chatCount: c.count || 0,
        chatBytes: c.bytes || 0,
        lastChatTs: c.last_ts || 0,
        factoryScore: null,
        factoryLevel: '',
        isFactory: '',
        contributors: remotePoints.get(name)?.contributors || [],
        localOwned: (c.count || 0) > 0,
      }
      attachGeoState(s)
      list.push(s)
    }
    allSuppliers.value = list
    applyMapFilter()
    await nextTick()
    renderChart()
    if ((amapKey.value || serverGeocodeReady.value) && geoSummary.value.pending > 0) runGeocode(false)
  } catch (e) {
    console.error('[MapPage] 加载失败:', e)
    ElMessage.error('地图数据加载失败：' + (e?.message || e))
  } finally {
    loading.value = false
  }
}

// ── 地图边界范围（用于「我的位置」判断）──
function scanCoords(coords, acc) {
  if (typeof coords[0] === 'number') {
    const [lng, lat] = coords
    if (lng < acc.minLng) acc.minLng = lng
    if (lng > acc.maxLng) acc.maxLng = lng
    if (lat < acc.minLat) acc.minLat = lat
    if (lat > acc.maxLat) acc.maxLat = lat
    return
  }
  for (const c of coords) scanCoords(c, acc)
}

function featuresBounds(features, cacheKey) {
  if (cacheKey && boundsCache.has(cacheKey)) return boundsCache.get(cacheKey)
  const acc = { minLng: Infinity, maxLng: -Infinity, minLat: Infinity, maxLat: -Infinity }
  for (const f of (features || [])) {
    if (f.geometry?.coordinates) scanCoords(f.geometry.coordinates, acc)
  }
  if (!Number.isFinite(acc.minLng)) {
    const b = { minLng: 73, maxLng: 135, minLat: 3, maxLat: 54 }
    if (cacheKey) boundsCache.set(cacheKey, b)
    return b
  }
  if (cacheKey) boundsCache.set(cacheKey, acc)
  return acc
}

// 仅使用高德地理编码解析出的真实经纬度，不做任何人为偏移
function buildSupplierMarkers() {
  const prov = drillProvince.value
  if (!prov) return []
  const city = drillCity.value
  return suppliers.value
    .filter(s => s.province === prov && s.geo && (!city || cityOf(s) === city))
    .map(s => ({
      name: s.name,
      value: [s.geo.lng, s.geo.lat],
      shortLabel: (s.geo.accurate ? '' : '≈') + shortSupplierName(s.name),
      supplier: s,
      itemStyle: {
        color: s.chatCount > 0 ? '#c9873c' : '#8e9aaf',
        opacity: s.geo.accurate ? 1 : 0.45,
        borderType: s.geo.accurate ? 'solid' : 'dashed',
      },
    }))
}

function renderChart() {
  if (!chartEl.value) return
  // 当前指标全为 0（如同事账号没有聊天数据，或看「同事」筛选）但地图有带省份的供应商时，
  // 自动切到「全部供应商」，避免鼠标悬停有数据却没有任何色块
  if (metric.value !== 'suppliers' && !rankRows.value.length && suppliers.value.some(s => s.province)) {
    metric.value = 'suppliers'
    return
  }
  if (!chart) {
    chart = echarts.init(chartEl.value)
    chart.on('click', onChartClick)
  }
  const prov = drillProvince.value
  const city = drillCity.value
  let level = 'nation'
  let geojson = null
  let mapName = 'china'

  if (prov && hasProvinceMap(prov)) {
    if (city) {
      const cg = getCityGeoJson(city, prov)
      if (cg) {
        level = 'city'
        geojson = cg
        mapName = `city-${prov}-${city}`
      } else {
        level = 'province'
        geojson = provinceMaps[prov]
        mapName = `province-${prov}`
      }
    } else {
      level = 'province'
      geojson = provinceMaps[prov]
      mapName = `province-${prov}`
    }
  }

  if (level !== 'nation') {
    if (!registeredMaps.has(mapName)) {
      echarts.registerMap(mapName, geojson)
      registeredMaps.add(mapName)
    }
  }

  const regionStats = level === 'nation' ? provinceStats.value : mapLevelStats.value
  const values = [...regionStats.values()].map(r => r[metric.value] || 0)
  const maxVal = Math.max(1, ...values)

  let data
  if (level === 'nation') {
    data = PROVINCE_NAMES.map(name => ({
      name,
      value: regionStats.get(name)?.[metric.value] || 0,
    }))
    data.push({ name: '南海诸岛', value: 0 })
  } else {
    data = geojson.features.map(f => {
      const name = f.properties?.name || ''
      return { name, value: regionStats.get(name)?.[metric.value] || 0 }
    })
  }

  const series = [
    {
      name: metricLabel.value,
      type: 'map',
      map: mapName,
      geoIndex: 0,
      selectedMode: false,
      data,
    },
  ]

  if (level !== 'nation') {
    const markers = buildSupplierMarkers()
    if (markers.length) {
      series.push({
        name: '供应商位置',
        type: 'scatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        z: 6,
        symbolSize: 9,
        data: markers,
        itemStyle: { borderColor: '#fff', borderWidth: 1.5 },
        label: {
          show: true,
          position: 'right',
          formatter: (p) => p.data.shortLabel,
          fontSize: 10,
          color: '#5b4a35',
          backgroundColor: 'rgba(255,255,255,0.82)',
          padding: [1, 3],
          borderRadius: 3,
        },
        labelLayout: { moveOverlap: 'shiftY' },
        emphasis: {
          scale: 1.5,
          label: { show: true, fontWeight: 600 },
        },
      })
    }
  }

  // 右侧列表点击选中的供应商：外圈高亮
  if (level !== 'nation' && focusedSupplierName.value) {
    const fs = suppliers.value.find(s =>
      s.name === focusedSupplierName.value && s.geo && s.province === prov &&
      (!drillCity.value || cityOf(s) === drillCity.value))
    if (fs) {
      series.push({
        name: '选中供应商',
        type: 'scatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        z: 10,
        symbolSize: 28,
        silent: true,
        data: [{ name: fs.name, value: [fs.geo.lng, fs.geo.lat] }],
        itemStyle: { color: 'rgba(47,127,224,0.16)', borderColor: '#2f7fe0', borderWidth: 2 },
      })
    }
  }

  // 我的位置
  let showMyLoc = !!myLoc.value
  if (showMyLoc && level !== 'nation') {
    const b = featuresBounds(geojson.features, `map:${mapName}`)
    const loc = myLoc.value
    if (loc.lng < b.minLng - 0.2 || loc.lng > b.maxLng + 0.2 || loc.lat < b.minLat - 0.2 || loc.lat > b.maxLat + 0.2) {
      showMyLoc = false
    }
  }
  if (showMyLoc) {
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

  const geoLayout = level === 'nation'
    ? { zoom: 1.18, center: [104.5, 36.5] }
    : { zoom: 1.05 }

  chart.setOption({
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: '#fff',
      borderColor: '#e8dcc8',
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: '#303133', fontSize: 12 },
      extraCssText: 'max-width: 340px; white-space: normal;',
      formatter: (p) => {
        if (p.seriesName === '选中供应商') return ''
        if (p.seriesName === '我的位置') {
          const loc = myLoc.value
          if (!loc) return ''
          return `<b>${esc(loc.name)}</b><br/><span style="color:#909399">我的位置 · ${loc.lng.toFixed(3)}, ${loc.lat.toFixed(3)}</span>`
        }
        if (p.seriesName === '供应商位置') {
          const s = p.data?.supplier
          if (!s) return ''
          const locParts = [s.province, s.city, s.district].filter((v, i, a) => v && a.indexOf(v) === i)
          const lines = [`<b>${esc(s.name)}</b>`]
          lines.push(`<span style="color:#909399">${esc(locParts.join(' · '))}</span>`)
          if (s.address) lines.push(`详细地址：${esc(s.address)}`)
          if (s.geo) {
            if (s.geo.formatted) lines.push(`高德解析：${esc(s.geo.formatted)}`)
            lines.push(`定位精度：${esc(s.geo.level || '未知')}${s.geo.accurate ? '' : '（近似位置）'}`)
          }
          lines.push(`地址来源：${s.hasBizAddress ? '工商注册地址' : '店铺/档案详细地址'}`)
          const fparts = []
          if (s.isFactory === '是') fparts.push('真实工厂')
          else if (s.isFactory === '否') fparts.push('非工厂')
          if (s.factoryScore != null) fparts.push(`工厂评分 ${s.factoryScore}${s.factoryLevel ? '·' + s.factoryLevel : ''}`)
          else fparts.push('工厂未评分')
          lines.push(fparts.join(' · '))
          lines.push(`聊天 ${s.chatCount || 0} 条 · 商品 ${s.productCount || 0}`)
          return lines.join('<br/>')
        }
        const regionName = baseRegionName(p.name)
        const st = level === 'nation' ? provinceStats.value.get(regionName) : regionStats.get(regionName)
        if (level === 'nation') {
          if (!st) {
            return `<b>${esc(regionName)}</b><br/><span style="color:#909399">暂无供应商数据</span>${hasProvinceMap(regionName) ? '<br/><span style="color:#909399">点击进入该省</span>' : ''}`
          }
          const cityCount = new Set(suppliers.value.filter(s => s.province === regionName && s.city).map(s => s.city)).size
          return `<b>${esc(regionName)}</b><br/>供应商 ${st.suppliers} 家<br/>已沟通 ${st.contacted} 家<br/>聊天 ${st.messages} 条`
            + (cityCount ? `<br/>覆盖城市 ${cityCount} 个` : '')
            + `<br/>已解析定位 ${st.located} 家`
            + (hasProvinceMap(regionName) ? '<br/><span style="color:#909399">点击进入该省查看详细位置</span>' : '')
        }
        if (!st) {
          const hint = level === 'province' && !MUNI_PROVINCES.has(prov)
            ? (getCityGeoJson(regionName, prov) ? '点击进入该市查看详细位置' : '')
            : '点击查看该区域供应商'
          return `<b>${esc(regionName)}</b><br/><span style="color:#909399">暂无供应商数据</span>${hint ? `<br/><span style="color:#909399">${hint}</span>` : ''}`
        }
        let hint = '点击查看该区域供应商'
        if (level === 'province' && !MUNI_PROVINCES.has(prov)) {
          hint = getCityGeoJson(regionName, prov) ? '点击进入该市查看详细位置' : '点击查看该区域供应商'
        }
        return `<b>${esc(regionName)}</b><br/>供应商 ${st.suppliers} 家<br/>已沟通 ${st.contacted} 家<br/>聊天 ${st.messages} 条<br/>已解析定位 ${st.located} 家<br/><span style="color:#909399">${hint}</span>`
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
      map: mapName,
      roam: true,
      scaleLimit: { min: 0.9, max: 20 },
      selectedMode: false,
      ...geoLayout,
      label: {
        show: true,
        fontSize: level === 'nation' ? 9 : 10,
        color: '#7a6a55',
        formatter: (p) => hideRegionLabel(p.name) ? '' : p.name,
      },
      itemStyle: { areaColor: '#f8f4ed', borderColor: '#d8c7ae', borderWidth: 0.6 },
      emphasis: {
        label: { show: true, color: '#fff', fontSize: 10, formatter: (p) => hideRegionLabel(p.name) ? '' : p.name },
        itemStyle: { areaColor: '#b07b3e', borderColor: '#fff' },
      },
    },
    series,
  }, true)
}

function onChartClick(p) {
  if (p?.seriesName === '我的位置' || p?.seriesName === '供应商位置' || p?.seriesName === '选中供应商') return
  const name = baseRegionName(p?.name)
  if (!name) return
  focusedSupplierName.value = ''
  const prov = drillProvince.value
  if (!prov) {
    if (name !== '南海诸岛' && PROVINCE_NAMES.includes(name)) enterProvince(name)
    return
  }
  if (drillCity.value) {
    const names = getCityRegionNames(drillCity.value, prov)
    if (names.includes(name)) selectedRegion.value = selectedRegion.value === name ? '' : name
    return
  }
  if (MUNI_PROVINCES.has(prov)) {
    selectedRegion.value = selectedRegion.value === name ? '' : name
    return
  }
  if (provinceMaps[prov]?.features?.some(f => baseRegionName(f.properties?.name) === name)) {
    enterCity(name)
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
  amapKey.value = await loadAmapKey()
  amapKeyInput.value = amapKey.value
  Object.assign(geocodeCache, await loadGeocodeCache())
  await loadMyLoc()
  await load()
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  chart?.dispose()
  chart = null
})

watch([metric, provinceStats, mapLevelStats, drillProvince, drillCity], async () => {
  await nextTick()
  renderChart()
  applyPendingFocus()
})
</script>

<template>
  <div class="map-page">
    <header class="mp-head">
      <div>
        <h2 class="mp-title">工厂地图</h2>
        <p class="mp-sub">点击省份 → 点击城市 → 查看供应商真实位置；点位仅使用高德地理编码解析详细地址得到的真实经纬度，不做人为偏移，未解析或解析失败的供应商不落点。</p>
      </div>
      <el-button type="primary" plain :loading="loading" @click="load">刷新数据</el-button>
    </header>

    <div class="mp-stats">
      <div class="st-card">
        <div class="st-num">{{ totals.located }}</div>
        <div class="st-label">已解析定位（{{ totals.cities }} 城 / {{ totals.provinces }} 省）</div>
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
      <div class="st-card clickable" :class="{ on: selectedProvince === UNKNOWN }" @click="toggleUnknown">
        <div class="st-num warn">{{ totals.unknown }}</div>
        <div class="st-label">未识别地区</div>
      </div>
    </div>

    <div class="mp-body">
      <section class="mp-map-card">
        <div class="mp-toolbar">
          <div class="mp-toolbar-left">
            <el-button v-if="drillProvince" size="small" @click="goBack">{{ backLabel }}</el-button>
            <span v-if="crumbText" class="mp-crumb">{{ crumbText }}</span>
            <el-radio-group v-model="metric" size="small">
              <el-radio-button value="contacted">已沟通供应商</el-radio-button>
              <el-radio-button value="suppliers">全部供应商</el-radio-button>
              <el-radio-button value="messages">聊天消息数</el-radio-button>
            </el-radio-group>
            <el-radio-group v-model="mapFilter" size="small" @change="applyMapFilter">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="mine">我的</el-radio-button>
              <el-radio-button value="others">同事</el-radio-button>
            </el-radio-group>
          </div>
          <span class="mp-legend" v-if="drillProvince">
            <i class="dot contacted"></i>已沟通
            <i class="dot idle"></i>未沟通
            <i class="dot approx"></i>近似
          </span>
          <span class="mp-tip">
            {{ drillProvince ? '点击区域筛选 · ' : '点击省份进入 · ' }}滚轮缩放 · 拖拽移动 · 已解析定位 {{ totals.located }} 家
          </span>
        </div>
        <div ref="chartEl" class="mp-chart"></div>
      </section>

      <aside class="mp-side">
        <div class="side-card">
          <div class="side-title">
            {{ rankTitle }}
            <span class="side-sub">{{ metricLabel }}</span>
          </div>
          <div class="prov-list">
            <div
              v-for="p in rankRows"
              :key="p.key"
              class="prov-row"
              :class="{ on: drillProvince ? selectedRegion === p.name : (selectedProvince === p.name && !selectedRegion) }"
              @click="onRankClick(p)"
            >
              <span class="prov-name" :title="p.name">{{ p.name }}</span>
              <span class="prov-bar"><i :style="{ width: barPct(p.value) }"></i></span>
              <span class="prov-num">{{ p.value }}</span>
            </div>
            <div v-if="!rankRows.length" class="pane-empty">
              暂无供应商地区数据。进入供应商商品详情页会自动采集所在地区（简略地址），进入店铺主页/工商页会补充详细地址；只有详细地址才能通过高德解析定位到地图。
            </div>
          </div>
        </div>

        <div class="side-card">
          <div class="side-title">
            位置解析
            <span class="side-sub">高德地理编码</span>
          </div>
          <div class="geo-summary">
            <span class="geo-chip ok">精准 {{ geoSummary.accurate }}</span>
            <span class="geo-chip approx">近似 {{ geoSummary.approx }}</span>
            <span class="geo-chip pending">待解析 {{ geoSummary.pending }}</span>
            <span class="geo-chip fail">失败 {{ geoSummary.failed }}</span>
          </div>
          <div class="geo-key-row">
            <el-input v-model="amapKeyInput" size="small" type="password" show-password placeholder="高德开放平台「Web服务」Key" />
            <el-button size="small" type="primary" @click="saveKeyAndGeocode">保存</el-button>
          </div>
          <div class="geo-hint">Key 仅保存在本机浏览器；按工商/店铺详细地址解析真实经纬度，解析失败不落点。可在 lbs.amap.com 申请「Web服务」Key。
            <template v-if="serverGeocodeReady">
              当前已登录服务器：优先走管理员配置的高德代理<template v-if="geoAutoShare">，解析结果自动共享给团队（其他成员同步后直接可用）；</template><template v-else>，管理员已关闭「自动共享解析结果」，解析仅在本机使用。</template>
            </template>
            <template v-else>已登录服务器且管理员配置了高德 Key 时，优先走服务器代理并共享解析结果。</template>
          </div>
          <div v-if="geocodeProgress.running" class="geo-progress">
            正在解析 {{ geocodeProgress.done }}/{{ geocodeProgress.total }}（失败 {{ geocodeProgress.failed }}）
          </div>
          <div v-else-if="geocodeProgress.error" class="geo-error">{{ geocodeProgress.error }}</div>
          <div v-else class="geo-actions">
            <el-button v-if="geoSummary.pending > 0 && (amapKey || serverGeocodeReady)" size="small" @click="runGeocode(false)">
              {{ serverGeocodeReady && !amapKey ? '服务器代理解析' : '解析' }} {{ geoSummary.pending }} 个地址
            </el-button>
            <el-button v-if="geoSummary.failed > 0 && (amapKey || serverGeocodeReady)" size="small" @click="runGeocode(true)">重试失败项（{{ geoSummary.failed }}）</el-button>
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
            <el-button v-if="selectedRegion || (!drillProvince && selectedProvince)" link type="primary" size="small" class="side-clear" @click="clearSelection">查看全部</el-button>
          </div>
          <div class="sup-list">
            <div
              v-for="s in filteredSuppliers"
              :key="s.name"
              class="sup-item"
              :class="{ on: focusedSupplierName === s.name, locatable: !!s.geo }"
              :title="s.geo ? '点击在地图上定位并放大' : '暂无真实经纬度，点击查看所在地区'"
              @click="focusSupplier(s)"
            >
              <div class="sup-main">
                <div class="sup-name-row">
                  <div class="sup-name" :title="s.name">{{ s.name }}</div>
                  <div v-if="s.contributors && s.contributors.length" class="sup-avatars">
                    <span
                      v-for="(c, i) in s.contributors.slice(0, 5)"
                      :key="'sc-' + (c.user_id ?? i) + '-' + i"
                      class="sup-av"
                      :style="{ background: c.avatar_color || '#8a8f99', zIndex: 5 - i }"
                      :title="`${c.nickname || '匿名'}${c.is_self ? '（我）' : ''}${(c.actions || []).includes('collected') ? ' · 采集过档案' : ''}`"
                    >{{ (c.nickname || '?').slice(0, 1) }}</span>
                    <span v-if="s.contributors.length > 5" class="sup-av more">+{{ s.contributors.length - 5 }}</span>
                  </div>
                </div>
                <div
                  class="sup-addr"
                  :class="{ empty: !s.address && !s.briefAddress, brief: s.source === 'brief' }"
                  :title="s.address || (s.briefAddress ? `简略地址（详情页所在地区）：${s.briefAddress}` : '暂无地址（进入详情页或店铺主页后自动补充）')"
                >
                  {{ s.address || s.briefAddress || '暂无地址' }}
                </div>
                <div class="sup-tags">
                  <el-tag v-if="s.city" size="small" effect="plain" type="primary">{{ s.parentCity ? s.parentCity + ' · ' + s.city : s.city }}</el-tag>
                  <el-tag v-if="s.geo" size="small" :type="s.geo.accurate ? 'success' : 'warning'" effect="plain" :title="`高德解析精度：${s.geo.level || '未知'}`">
                    {{ s.geo.accurate ? '精准定位' : '近似定位' }}{{ s.geo.level ? ' · ' + s.geo.level : '' }}
                  </el-tag>
                  <el-tag v-else-if="s.address && s.geoState === 'failed'" size="small" type="danger" effect="plain" :title="s.geoError || '解析失败'">解析失败</el-tag>
                  <el-tag v-else-if="s.address" size="small" type="info" effect="plain">待解析位置</el-tag>
                  <el-tag v-else size="small" type="info" effect="plain">仅省市，未标注地图</el-tag>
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
.mp-toolbar-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mp-crumb { font-size: 14px; font-weight: 600; color: #c9975c; }
.mp-legend { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: #909399; }
.mp-legend .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-left: 6px; }
.mp-legend .dot.contacted { background: #c9873c; }
.mp-legend .dot.idle { background: #8e9aaf; }
.mp-legend .dot.approx { background: #c9873c; opacity: 0.45; border: 1px dashed #fff; }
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

.geo-summary { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.geo-chip { font-size: 11px; padding: 1px 6px; border-radius: 4px; background: #f4f6f8; color: #606266; }
.geo-chip.ok { background: #eef8f1; color: #3f8f5a; }
.geo-chip.approx { background: #fdf4ea; color: #b07b3e; }
.geo-chip.pending { background: #f4f6f8; color: #909399; }
.geo-chip.fail { background: #fdf0f0; color: #c45656; }
.geo-key-row { display: flex; gap: 8px; align-items: center; }
.geo-key-row .el-input { flex: 1; }
.geo-hint { margin-top: 6px; font-size: 11px; color: #a8abb2; line-height: 1.6; }
.geo-progress { margin-top: 8px; font-size: 12px; color: #c9975c; }
.geo-error { margin-top: 8px; font-size: 12px; color: #c45656; line-height: 1.5; }
.geo-actions { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px; }

.myloc-form { display: flex; flex-direction: column; gap: 8px; }
.myloc-coords { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.myloc-actions { display: flex; align-items: center; gap: 8px; }
.myloc-view { font-size: 13px; color: #303133; }
.myloc-hint { font-size: 12px; color: #a8abb2; line-height: 1.6; }

.sup-card { display: flex; flex-direction: column; min-height: 240px; }
.sup-list { display: flex; flex-direction: column; gap: 6px; max-height: 460px; overflow-y: auto; }
.sup-item { display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border-radius: 6px; background: #fafbfc; cursor: pointer; transition: background 0.15s, box-shadow 0.15s; }
.sup-item:hover { background: #fdf7ef; }
.sup-item.on { background: #fdf4ea; box-shadow: inset 0 0 0 1px #e0ba8a; }
.sup-main { flex: 1; min-width: 0; }
.sup-name-row { display: flex; align-items: center; gap: 8px; }
.sup-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; color: #303133; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sup-avatars { display: inline-flex; align-items: center; flex-shrink: 0; padding-left: 5px; }
.sup-av {
  width: 18px; height: 18px; border-radius: 50%; border: 1px solid #fff;
  margin-left: -5px; color: #fff; font-size: 10px; font-weight: 600;
  display: inline-flex; align-items: center; justify-content: center;
  flex-shrink: 0; line-height: 1; overflow: hidden; box-sizing: border-box;
}
.sup-av:first-child { margin-left: 0; }
.sup-av.more { background: #9ca3af; font-size: 9px; }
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
