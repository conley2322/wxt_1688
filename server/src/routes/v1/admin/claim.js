// 首次设置管理员：验证初始管理密码 + 指定一个用户为管理员，成功后初始密码失效
import { Router } from 'express'
import { hasAdmin, verifyInitialAdminPassword, consumeInitialAdminPassword } from '../../../utils/adminBootstrap.js'

const router = Router()

// POST /api/v1/admin/claim { password, user_id }
router.post('/', (req, res) => {
  if (hasAdmin(req.rawDb)) return res.status(400).json({ code: 400, message: '管理员已设置，无需重复操作' })
  if (!verifyInitialAdminPassword(req.rawDb, req.body?.password)) {
    return res.status(401).json({ code: 401, message: '初始管理密码错误' })
  }
  const userId = parseInt(req.body?.user_id)
  if (!userId) return res.status(400).json({ code: 400, message: '请选择要设为管理员的用户' })
  const user = req.db.get('SELECT id, username, nickname FROM users WHERE id = ?', userId)
  if (!user) return res.status(404).json({ code: 404, message: '用户不存在' })

  req.db.run('UPDATE users SET is_admin = 1 WHERE id = ?', userId)
  consumeInitialAdminPassword(req.rawDb)
  res.json({ code: 200, data: { user_id: user.id, username: user.username, nickname: user.nickname }, message: '已设为管理员' })
})

export default router
