// 管理员：更新成员（禁用/启用、重置密码、设/取消管理员、改昵称头像）
import { Router } from 'express'
import { authMiddleware, adminMiddleware } from '../../../../middleware/index.js'
import { hashPassword } from '../../../../utils/password.js'

const router = Router()

// PATCH /api/v1/admin/users  body: { user_id, disabled?, password?, is_admin?, nickname?, avatar_color? }
router.patch('/', authMiddleware, adminMiddleware, (req, res) => {
  const userId = parseInt(req.body?.user_id)
  if (!userId) return res.status(400).json({ code: 400, message: 'user_id 必填' })
  const target = req.db.get('SELECT * FROM users WHERE id = ?', userId)
  if (!target) return res.status(404).json({ code: 404, message: '用户不存在' })

  // 不允许取消最后一个管理员，也不允许禁用最后一个管理员
  const adminCount = req.db.get('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').n
  const willRemoveAdmin = req.body?.is_admin === false || req.body?.is_admin === 0
  const willDisable = req.body?.disabled === true || req.body?.disabled === 1
  if (target.is_admin && (willRemoveAdmin || willDisable) && adminCount <= 1) {
    return res.status(400).json({ code: 400, message: '至少需要保留一个管理员' })
  }

  const patch = {}
  if (req.body?.disabled !== undefined) patch.disabled = req.body.disabled ? 1 : 0
  if (req.body?.is_admin !== undefined) patch.is_admin = req.body.is_admin ? 1 : 0
  if (req.body?.nickname !== undefined) {
    const nickname = String(req.body.nickname || '').trim().slice(0, 20)
    if (nickname) patch.nickname = nickname
  }
  if (req.body?.avatar_color !== undefined) {
    const color = String(req.body.avatar_color || '').trim().slice(0, 20)
    if (color) patch.avatar_color = color
  }
  if (req.body?.password) {
    const pwd = String(req.body.password)
    if (pwd.length < 4) return res.status(400).json({ code: 400, message: '密码至少 4 位' })
    patch.password_hash = hashPassword(pwd)
    // 重置密码后让该用户所有旧会话失效
    req.db.run('DELETE FROM sessions WHERE user_id = ?', userId)
  }

  const keys = Object.keys(patch)
  if (!keys.length) return res.status(400).json({ code: 400, message: '没有可更新的字段' })
  req.db.run(
    `UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map(k => patch[k]), userId
  )
  const updated = req.db.get('SELECT id, username, nickname, avatar_color, is_admin, disabled FROM users WHERE id = ?', userId)
  res.json({ code: 200, data: { ...updated, is_admin: !!updated.is_admin, disabled: !!updated.disabled }, message: '已更新' })
})

export default router
