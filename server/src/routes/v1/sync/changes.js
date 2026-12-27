// 增量变更摘要：返回游标之后各表变化的 id + rev（不含大字段），客户端据此按需拉取
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { currentRev } from '../../../utils/rev.js'

const router = Router()

// GET /api/v1/sync/changes?since=0
router.get('/', authMiddleware, (req, res) => {
  const since = Math.max(0, parseInt(req.query.since) || 0)
  const cursor = currentRev(req.db)
  if (since >= cursor) {
    return res.json({ code: 200, data: { cursor, server_time: Date.now(), changed: false } })
  }

  const products = req.db.query('SELECT offer_id, rev, updated_at FROM products WHERE rev > ? ORDER BY rev ASC LIMIT 1000', since)
  const comments = req.db.query('SELECT id, kind, target, user_id, deleted, rev, updated_at FROM comments WHERE rev > ? ORDER BY rev ASC LIMIT 1000', since)
  const suppliers = req.db.query('SELECT name, rev, updated_at FROM suppliers WHERE rev > ? ORDER BY rev ASC LIMIT 1000', since)
  const quotes = req.db.query('SELECT id, deleted, rev, updated_at FROM quotes WHERE rev > ? ORDER BY rev ASC LIMIT 1000', since)
  const chatMessages = req.db.query('SELECT id, deleted, rev, saved_at FROM chat_messages WHERE rev > ? ORDER BY rev ASC LIMIT 1000', since)
  const aiChats = req.db.query('SELECT user_id, supplier_name, rev, updated_at FROM ai_chats WHERE rev > ? ORDER BY rev ASC LIMIT 500', since)
  const updates = req.db.query('SELECT id, deleted, rev, updated_at FROM updates WHERE rev > ? ORDER BY rev ASC LIMIT 200', since)
  const view = req.db.get('SELECT COUNT(*) AS n, COALESCE(MAX(rev), 0) AS max_rev FROM view_records WHERE rev > ?', since)
  const appear = req.db.get('SELECT COUNT(*) AS n, COALESCE(MAX(rev), 0) AS max_rev FROM appear_records WHERE rev > ?', since)

  res.json({
    code: 200,
    data: {
      cursor,
      server_time: Date.now(),
      changed: true,
      products,
      comments,
      suppliers,
      quotes,
      chat_messages: chatMessages,
      ai_chats: aiChats,
      updates,
      flow: {
        view_records: view.n,
        appear_records: appear.n,
        view_max_rev: view.max_rev,
        appear_max_rev: appear.max_rev,
      },
    },
  })
})

export default router
