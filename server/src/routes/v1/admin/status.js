// 管理员初始化状态（/admin 页面用，无需登录）
import { Router } from 'express'
import { hasAdmin } from '../../../utils/adminBootstrap.js'

const router = Router()

// GET /api/v1/admin/status
router.get('/', (req, res) => {
  res.json({ code: 200, data: { has_admin: hasAdmin(req.rawDb) } })
})

export default router
