// 账号注册（开放自助注册，注册成功即登录）
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { hashPassword } from '../../../utils/password.js'

const router = Router()

// POST /api/v1/auth/register
router.post('/', (req, res) => {
  const username = String(req.body?.username || '').trim()
  const password = String(req.body?.password || '')
  const nickname = String(req.body?.nickname || '').trim().slice(0, 20) || username
  const avatarColor = String(req.body?.avatar_color || '').trim().slice(0, 20) || '#8a8f99'
  const deviceId = String(req.body?.device_id || '').trim().slice(0, 64)

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ code: 400, message: '账号需为 3-20 位字母、数字或下划线' })
  }
  if (password.length < 4) {
    return res.status(400).json({ code: 400, message: '密码至少 4 位' })
  }
  const exist = req.db.get('SELECT id FROM users WHERE username = ?', username)
  if (exist) return res.status(400).json({ code: 400, message: '该账号已存在' })

  const now = Date.now()
  const info = req.db.run(
    'INSERT INTO users (username, password_hash, nickname, avatar_color, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)',
    username, hashPassword(password), nickname, avatarColor, now, now
  )
  const userId = Number(info.lastInsertRowid)
  const token = randomUUID()
  req.db.run(
    'INSERT INTO sessions (token, user_id, device_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    token, userId, deviceId, now, now
  )
  const user = req.db.get('SELECT id, username, nickname, avatar_color, is_admin FROM users WHERE id = ?', userId)
  res.json({ code: 200, data: { token, user: { ...user, is_admin: !!user.is_admin } }, message: '注册成功' })
})

export default router
