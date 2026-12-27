// geocode.js — 高德地理编码（详细地址 → 真实经纬度）
// API Key 与解析结果缓存都只保存在本地浏览器存储中，不上传服务器

const KEY_STORAGE = 'mapAmapKey'
const CACHE_KEY = 'mapGeocodeCache'
const CACHE_MAX = 3000
const FAIL_RETRY_MS = 24 * 60 * 60 * 1000

// 高德返回的精度等级：这些等级可视为定位到具体地点/乡镇/道路
const ACCURATE_LEVELS = new Set([
  '门牌号', '门牌', '兴趣点', '道路', '道路交叉路口', '乡镇', '村庄', '开发区', '公交站台', '地铁站',
])

export function normAddress(address) {
  return String(address || '').replace(/\s+/g, '').trim()
}

export function isAccurateLevel(level) {
  return ACCURATE_LEVELS.has(level)
}

export async function loadAmapKey() {
  try {
    const { [KEY_STORAGE]: key } = await browser.storage.local.get(KEY_STORAGE)
    return String(key || '').trim()
  } catch {
    return ''
  }
}

export async function saveAmapKey(key) {
  const k = String(key || '').trim()
  try {
    if (k) await browser.storage.local.set({ [KEY_STORAGE]: k })
    else await browser.storage.local.remove(KEY_STORAGE)
  } catch (e) {
    console.error('[geocode] 保存高德 Key 失败:', e)
  }
  return k
}

export async function loadGeocodeCache() {
  try {
    const { [CACHE_KEY]: cache } = await browser.storage.local.get(CACHE_KEY)
    return cache && typeof cache === 'object' ? cache : {}
  } catch {
    return {}
  }
}

let cacheTimer = null
export function saveGeocodeCache(cache) {
  clearTimeout(cacheTimer)
  cacheTimer = setTimeout(async () => {
    try {
      const entries = Object.entries(cache)
      if (entries.length > CACHE_MAX) {
        entries.sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0))
        const keep = new Set(entries.slice(0, CACHE_MAX).map(([k]) => k))
        for (const k of Object.keys(cache)) if (!keep.has(k)) delete cache[k]
      }
      await browser.storage.local.set({ [CACHE_KEY]: cache })
    } catch (e) {
      console.error('[geocode] 缓存写入失败:', e)
    }
  }, 600)
}

export function isFreshFail(entry) {
  return !!entry && !entry.ok && Date.now() - (entry.ts || 0) < FAIL_RETRY_MS
}

// 调用高德 Web 服务地理编码接口；无结果返回 null，接口/网络错误抛错
export async function geocodeAddress(address, key) {
  const addr = String(address || '').trim()
  const k = String(key || '').trim()
  if (!addr || !k) throw new Error('缺少地址或高德 Key')
  const url = `https://restapi.amap.com/v3/geocode/geo?key=${encodeURIComponent(k)}&address=${encodeURIComponent(addr)}&output=JSON`
  const res = await fetch(url, { method: 'GET' })
  if (!res.ok) throw new Error('高德接口请求失败 HTTP ' + res.status)
  const json = await res.json()
  if (json.status !== '1') throw new Error(json.info || '高德接口返回错误')
  const g = json.geocodes?.[0]
  if (!g || !g.location) return null
  const [lng, lat] = String(g.location).split(',').map(Number)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  const level = g.level || '未知'
  return {
    lng,
    lat,
    level,
    accurate: isAccurateLevel(level),
    formatted: g.formatted_address || '',
    adcode: g.adcode || '',
  }
}
