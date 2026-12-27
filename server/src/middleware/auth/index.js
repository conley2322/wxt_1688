// 登录态中间件：解析 x-session-token / Authorization Bearer，挂载 req.user
export function authMiddleware(req, res, next) {
  const raw = req.headers['x-session-token'] || req.headers.authorization || ''
  const token = String(raw).replace(/^Bearer\s+/i, '').trim()
  if (!token) return res.status(401).json({ code: 401, message: '未登录' })

  const row = req.db.get(`
    SELECT s.token, s.device_id, u.id, u.username, u.nickname, u.avatar_color, u.is_admin, u.disabled
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `, token)
  if (!row) return res.status(401).json({ code: 401, message: '登录已失效，请重新登录' })
  if (row.disabled) return res.status(403).json({ code: 403, message: '账号已被禁用，请联系管理员' })

  req.db.run('UPDATE sessions SET last_seen_at = ? WHERE token = ?', Date.now(), token)
  req.user = {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    avatar_color: row.avatar_color,
    is_admin: !!row.is_admin,
    token: row.token,
    device_id: row.device_id,
  }
  next()
}
