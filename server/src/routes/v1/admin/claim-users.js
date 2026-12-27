// 初始管理密码验证通过后，返回可选用户列表（避免未授权暴露成员列表）
import { Router } from 'express'
import { hasAdmin, verifyInitialAdminPassword } from '../../../utils/adminBootstrap.js'

const router = Router()

// POST /api/v1/admin/claim-users { password }
router.post('/', (req, res) => {
  if (hasAdmin(req.rawDb)) return res.status(400).json({ code: 400, message: '管理员已设置，无需重复操作' })
  const ok = verifyInitialAdminPassword(req.rawDb, req.body?.password)
  if (!ok) return res.status(401).json({ code: 401, message: '初始管理密码错误' })
  const users = req.db.query(
    'SELECT id, username, nickname, avatar_color, created_at FROM users ORDER BY id ASC LIMIT 500'
  )
  res.json({ code: 200, data: users })
})

export default router
