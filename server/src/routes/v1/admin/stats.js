// 管理员：服务器数据量概览
import { Router } from 'express'
import { authMiddleware, adminMiddleware } from '../../../middleware/index.js'
import { currentRev } from '../../../utils/rev.js'

const router = Router()

// GET /api/v1/admin/stats
router.get('/', authMiddleware, adminMiddleware, (req, res) => {
  const tables = [
    'users', 'products', 'comments', 'view_records', 'appear_records',
    'suppliers', 'quotes', 'chat_messages', 'ai_chats', 'geo_cache', 'updates',
  ]
  const counts = {}
  for (const t of tables) counts[t] = req.db.get(`SELECT COUNT(*) AS n FROM ${t}`).n

  let dbBytes = 0
  try {
    const pageCount = req.db.get('PRAGMA page_count').page_count
    const pageSize = req.db.get('PRAGMA page_size').page_size
    dbBytes = pageCount * pageSize
  } catch {}

  res.json({
    code: 200,
    data: {
      rev: currentRev(req.db),
      counts,
      db_bytes: dbBytes,
      db_mb: +(dbBytes / 1024 / 1024).toFixed(2),
    },
  })
})

export default router
