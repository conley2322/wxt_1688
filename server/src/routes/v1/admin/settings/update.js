// 管理员：更新服务端配置（高德 Key、图库地址等）
import { Router } from 'express'
import { authMiddleware, adminMiddleware } from '../../../../middleware/index.js'
import { setSetting } from '../../../../utils/settings.js'

const router = Router()

// PUT /api/v1/admin/settings { amap_key?, gallery_url?, gallery_token? }
router.put('/', authMiddleware, adminMiddleware, (req, res) => {
  const b = req.body || {}
  if (b.amap_key !== undefined) setSetting(req.rawDb, 'amap_key', String(b.amap_key || '').trim())
  if (b.geo_auto_share !== undefined) setSetting(req.rawDb, 'geo_auto_share', b.geo_auto_share ? '1' : '0')
  if (b.gallery_url !== undefined) setSetting(req.rawDb, 'gallery_url', String(b.gallery_url || '').trim())
  if (b.gallery_token !== undefined) setSetting(req.rawDb, 'gallery_token', String(b.gallery_token || '').trim())
  res.json({ code: 200, data: { updated: true }, message: '设置已保存' })
})

export default router
