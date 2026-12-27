// 高德地理编码后端代理：Key 只存在服务器，解析结果写入全队共享缓存
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSetting } from '../../../utils/settings.js'

const router = Router()

const ACCURATE_LEVELS = new Set([
  '门牌号', '门牌', '兴趣点', '道路', '道路交叉路口', '乡镇', '村庄', '开发区', '公交站台', '地铁站',
])
const RATE_LIMIT_PER_MIN = 30
const rateMap = new Map()

function normAddress(address) {
  return String(address || '').replace(/\s+/g, '').trim()
}

// POST /api/v1/geo/geocode { address }
router.post('/', authMiddleware, async (req, res) => {
  const address = String(req.body?.address || '').trim()
  if (!address) return res.status(400).json({ code: 400, message: 'address 必填' })

  // 简单内存限流（按用户），避免管理员 Key 被刷爆
  const now = Date.now()
  const hits = (rateMap.get(req.user.id) || []).filter(t => now - t < 60000)
  if (hits.length >= RATE_LIMIT_PER_MIN) {
    return res.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试' })
  }
  hits.push(now)
  rateMap.set(req.user.id, hits)

  const key = normAddress(address)
  // 管理员可关闭「自动共享解析结果」：关闭后不读也不写全队共享缓存
  const autoShare = getSetting(req.db, 'geo_auto_share') !== '0'
  const cached = autoShare ? req.db.get('SELECT * FROM geo_cache WHERE norm_address = ?', key) : null
  if (cached) {
    return res.json({
      code: 200,
      data: {
        lng: cached.lng,
        lat: cached.lat,
        level: cached.level,
        accurate: !!cached.accurate,
        formatted: cached.formatted,
        adcode: cached.adcode,
        cached: true,
      },
    })
  }

  const amapKey = getSetting(req.db, 'amap_key')
  if (!amapKey) return res.status(400).json({ code: 400, message: '管理员尚未配置高德地图 Key' })

  const url = `https://restapi.amap.com/v3/geocode/geo?key=${encodeURIComponent(amapKey)}&address=${encodeURIComponent(address)}&output=JSON`
  try {
    const resp = await fetch(url)
    const json = await resp.json()
    if (json.status !== '1') {
      return res.status(400).json({ code: 400, message: json.info || '高德接口返回错误' })
    }
    const g = json.geocodes?.[0]
    if (!g || !g.location) return res.json({ code: 200, data: null, message: '高德未匹配到该地址' })
    const [lng, lat] = String(g.location).split(',').map(Number)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      return res.json({ code: 200, data: null, message: '高德未匹配到该地址' })
    }
    const result = {
      lng,
      lat,
      level: g.level || '未知',
      accurate: ACCURATE_LEVELS.has(g.level),
      formatted: g.formatted_address || '',
      adcode: g.adcode || '',
    }
    if (autoShare) {
      req.db.run(`
        INSERT INTO geo_cache (norm_address, lng, lat, level, accurate, formatted, adcode, source, user_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?)
        ON CONFLICT(norm_address) DO UPDATE SET
          lng = excluded.lng, lat = excluded.lat, level = excluded.level, accurate = excluded.accurate,
          formatted = excluded.formatted, adcode = excluded.adcode, source = excluded.source,
          user_id = excluded.user_id, updated_at = excluded.updated_at
      `, key, lng, lat, result.level, result.accurate ? 1 : 0, result.formatted, result.adcode, req.user.id, now)
    }
    res.json({ code: 200, data: { ...result, cached: false } })
  } catch (e) {
    res.status(500).json({ code: 500, message: '高德请求失败：' + (e.message || e) })
  }
})

export default router
