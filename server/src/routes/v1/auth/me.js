// 当前登录用户信息（/me）：读取与修改自己的昵称 / 头像颜色
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'

const router = Router()

// GET /api/v1/auth/me
router.get('/', authMiddleware, (req, res) => {
  res.json({
    code: 200,
    data: {
      id: req.user.id,
      username: req.user.username,
      nickname: req.user.nickname,
      avatar_color: req.user.avatar_color,
      is_admin: req.user.is_admin,
    },
  })
})

// PATCH /api/v1/auth/me { nickname?, avatar_color? } — 修改自己账号的昵称 / 头像颜色
router.patch('/', authMiddleware, (req, res) => {
  const b = req.body || {}
  const cur = req.db.get('SELECT id, username, nickname, avatar_color, is_admin FROM users WHERE id = ?', req.user.id)
  if (!cur) return res.status(404).json({ code: 404, message: '账号不存在' })
  let nickname = cur.nickname
  let avatarColor = cur.avatar_color
  if (b.nickname !== undefined) {
    const n = String(b.nickname || '').trim().slice(0, 20)
    if (!n) return res.status(400).json({ code: 400, message: '昵称不能为空' })
    nickname = n
  }
  if (b.avatar_color !== undefined && String(b.avatar_color || '').trim()) {
    const c = String(b.avatar_color).trim()
    if (!/^#[0-9a-fA-F]{6}$/.test(c)) return res.status(400).json({ code: 400, message: '头像颜色格式应为 #rrggbb' })
    avatarColor = c
  }
  if (nickname !== cur.nickname || avatarColor !== cur.avatar_color) {
    req.db.run('UPDATE users SET nickname = ?, avatar_color = ? WHERE id = ?', nickname, avatarColor, req.user.id)
  }
  res.json({
    code: 200,
    data: { id: cur.id, username: cur.username, nickname, avatar_color: avatarColor, is_admin: !!cur.is_admin },
    message: '已保存',
  })
})

export default router
