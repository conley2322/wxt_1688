// 账号登录：支持同一账号多设备登录（每次登录生成新的 session token）
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { verifyPassword } from '../../../utils/password.js'

const router = Router()

// POST /api/v1/auth/login
router.post('/', (req, res) => {
  const username = String(req.body?.username || '').trim()
  const password = String(req.body?.password || '')
  const deviceId = String(req.body?.device_id || '').trim().slice(0, 64)
  if (!username || !password) {
    return res.status(400).json({ code: 400, message: '请输入账号和密码' })
  }
  const user = req.db.get('SELECT * FROM users WHERE username = ?', username)
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ code: 401, message: '账号或密码错误' })
  }
  if (user.disabled) {
    return res.status(403).json({ code: 403, message: '账号已被禁用，请联系管理员' })
  }
  const now = Date.now()
  const token = randomUUID()
  req.db.run(
    'INSERT INTO sessions (token, user_id, device_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    token, user.id, deviceId, now, now
  )
  req.db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now, user.id)
  res.json({
    code: 200,
    data: {
      token,
      user: {
        id: user.id,
        username: user.username,
        nickname: user.nickname,
        avatar_color: user.avatar_color,
        is_admin: !!user.is_admin,
      },
    },
    message: '登录成功',
  })
})

export default router
