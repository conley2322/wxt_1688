// 管理员：成员列表（含最近活跃、数据量）
import { Router } from 'express'
import { authMiddleware, adminMiddleware } from '../../../../middleware/index.js'

const router = Router()

// GET /api/v1/admin/users
router.get('/', authMiddleware, adminMiddleware, (req, res) => {
  const users = req.db.query(`
    SELECT u.id, u.username, u.nickname, u.avatar_color, u.is_admin, u.disabled, u.created_at, u.last_login_at,
           (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
    FROM users u ORDER BY u.id ASC
  `)
  const counts = {}
  const ownerColumns = {
    products: 'updated_by',
    comments: 'user_id',
    view_records: 'user_id',
    appear_records: 'user_id',
    chat_messages: 'user_id',
    suppliers: 'updated_by',
  }
  for (const [table, column] of Object.entries(ownerColumns)) {
    const rows = req.db.query(`SELECT ${column} AS uid, COUNT(*) AS n FROM ${table} GROUP BY ${column}`)
    for (const r of rows) {
      if (!r.uid) continue
      if (!counts[r.uid]) counts[r.uid] = {}
      counts[r.uid][table] = r.n
    }
  }
  res.json({
    code: 200,
    data: users.map(u => ({
      ...u,
      is_admin: !!u.is_admin,
      disabled: !!u.disabled,
      counts: counts[u.id] || {},
    })),
  })
})

export default router
