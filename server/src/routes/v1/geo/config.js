// 地理编码配置（登录用户可读）：是否开启自动共享解析结果、管理员是否已配置高德 Key
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSetting } from '../../../utils/settings.js'

const router = Router()

// GET /api/v1/geo/config
router.get('/', authMiddleware, (req, res) => {
  res.json({
    code: 200,
    data: {
      auto_share: getSetting(req.db, 'geo_auto_share') !== '0',
      has_key: !!getSetting(req.db, 'amap_key'),
    },
  })
})

export default router
