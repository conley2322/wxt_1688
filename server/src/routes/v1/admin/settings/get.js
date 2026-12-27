// 管理员：读取服务端配置（密钥只返回配置状态与掩码）
import { Router } from 'express'
import { authMiddleware, adminMiddleware } from '../../../../middleware/index.js'
import { getSetting } from '../../../../utils/settings.js'

const router = Router()

// GET /api/v1/admin/settings
router.get('/', authMiddleware, adminMiddleware, (req, res) => {
  const amapKey = getSetting(req.db, 'amap_key')
  const galleryToken = getSetting(req.db, 'gallery_token')
  res.json({
    code: 200,
    data: {
      amap_key_configured: !!amapKey,
      amap_key_hint: amapKey ? `${amapKey.slice(0, 3)}****${amapKey.slice(-3)}` : '',
      geo_auto_share: getSetting(req.db, 'geo_auto_share') !== '0',
      gallery_url: getSetting(req.db, 'gallery_url'),
      gallery_token_configured: !!galleryToken,
    },
  })
})

export default router
