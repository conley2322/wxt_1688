// 退出登录：删除当前会话（不影响同一账号在其他设备的登录）
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'

const router = Router()

// POST /api/v1/auth/logout
router.post('/', authMiddleware, (req, res) => {
  req.db.run('DELETE FROM sessions WHERE token = ?', req.user.token)
  res.json({ code: 200, data: null, message: '已退出登录' })
})

export default router
