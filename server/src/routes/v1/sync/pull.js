// 按需拉取：按 rev 增量拉取指定类型的数据（默认不含流水/聊天/AI，避免一次拉太多）
// 客户端先调 /sync/changes 拿变化摘要，再按需调这里拉数据；大列表优先走聚合接口
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { currentRev } from '../../../utils/rev.js'
import { getSupplierContributors, mergeCollectorActions, parseSupplierRow } from '../../../utils/contributors.js'

const router = Router()
const DAY = 86400000
const DEFAULT_TYPES = ['products', 'comments', 'suppliers', 'quotes', 'updates']
const ALL_TYPES = ['products', 'comments', 'suppliers', 'quotes', 'updates', 'chat_messages', 'ai_chats', 'view_records', 'appear_records']

const parseJson = (s, fallback) => {
  try {
    const v = JSON.parse(s)
    return v === null || v === undefined ? fallback : v
  } catch {
    return fallback
  }
}

// GET /api/v1/sync/pull?since=0&types=products,comments,suppliers&limit=500&days=30
router.get('/', authMiddleware, (req, res) => {
  const since = Math.max(0, parseInt(req.query.since) || 0)
  const limit = Math.min(Math.max(1, parseInt(req.query.limit) || 500), 2000)
  const days = Math.min(Math.max(1, parseInt(req.query.days) || 30), 365)
  const requested = String(req.query.types || '').split(',').map(s => s.trim()).filter(Boolean)
  const types = (requested.length ? requested : DEFAULT_TYPES).filter(t => ALL_TYPES.includes(t))

  const serverRev = currentRev(req.db)
  const data = {}
  const truncatedAt = []
  const selfId = req.user.id
  // 全队公开资料（昵称 / 头像色）：每次 pull 都带上最新值（包括没有新数据时），
  // 成员修改资料后其他设备同步即可刷新各处头像/昵称
  const publicUsers = () => req.db
    .query('SELECT id, username, nickname, avatar_color FROM users WHERE disabled = 0')
    .map(u => ({ id: u.id, username: u.username, nickname: u.nickname, avatar_color: u.avatar_color }))

  if (since >= serverRev) {
    return res.json({ code: 200, data: { cursor: serverRev, server_time: Date.now(), has_more: false, data: { users: publicUsers() } } })
  }

  for (const type of types) {
    let rows = []
    if (type === 'products') {
      rows = req.db.query(
        'SELECT offer_id, title, main_img_url, supplier_name, rev, updated_at, updated_by FROM products WHERE rev > ? ORDER BY rev ASC LIMIT ?',
        since, limit
      )
      data.products = rows
    } else if (type === 'comments') {
      const list = req.db.query(`
        SELECT c.id, c.kind, c.target, c.user_id, c.nickname, c.text, c.member_id, c.aliases,
               c.merged_into, c.rev, c.created_at, c.updated_at, c.deleted, u.avatar_color
        FROM comments c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.rev > ? ORDER BY c.rev ASC LIMIT ?
      `, since, limit)
      rows = list
      data.comments = list.map(c => ({
        ...c,
        aliases: parseJson(c.aliases, []),
        deleted: !!c.deleted,
        is_self: c.user_id === selfId,
      }))
    } else if (type === 'suppliers') {
      rows = req.db.query('SELECT * FROM suppliers WHERE rev > ? ORDER BY rev ASC LIMIT ?', since, limit)
      const names = rows.map(r => r.name)
      const contributors = mergeCollectorActions(req.db, getSupplierContributors(req.db, names, selfId), rows, selfId)
      data.suppliers = rows.map(r => ({ ...parseSupplierRow(r), contributors: contributors[r.name] || [] }))
    } else if (type === 'quotes') {
      rows = req.db.query(
        'SELECT id, user_id, text, sort, rev, created_at, updated_at, deleted FROM quotes WHERE rev > ? ORDER BY rev ASC LIMIT ?',
        since, limit
      )
      data.quotes = rows.map(q => ({ ...q, deleted: !!q.deleted, is_self: q.user_id === selfId }))
    } else if (type === 'updates') {
      rows = req.db.query('SELECT * FROM updates WHERE rev > ? ORDER BY rev ASC LIMIT ?', since, limit)
      data.updates = rows.map(u => ({ ...u, deleted: !!u.deleted }))
    } else if (type === 'chat_messages') {
      rows = req.db.query(`
        SELECT m.id, m.user_id, u.nickname, u.avatar_color, m.conversation_code, m.login_id,
               m.display_name, m.supplier_name, m.sender, m.nick, m.time, m.ts, m.text,
               m.images, m.links, m.rev, m.saved_at, m.deleted
        FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.rev > ? ORDER BY m.rev ASC LIMIT ?
      `, since, limit)
      data.chat_messages = rows.map(m => ({
        ...m,
        images: parseJson(m.images, []),
        links: parseJson(m.links, []),
        deleted: !!m.deleted,
        is_self: m.user_id === selfId,
      }))
    } else if (type === 'ai_chats') {
      rows = req.db.query(`
        SELECT a.user_id, a.supplier_name, a.messages, a.rev, a.updated_at, u.nickname, u.avatar_color
        FROM ai_chats a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.rev > ? ORDER BY a.rev ASC LIMIT ?
      `, since, limit)
      data.ai_chats = rows.map(a => ({
        ...a,
        messages: parseJson(a.messages, []),
        is_self: a.user_id === selfId,
      }))
    } else if (type === 'view_records') {
      const floor = Date.now() - days * DAY
      rows = req.db.query(`
        SELECT v.id, v.offer_id, v.user_id, u.nickname, u.avatar_color, v.device_id, v.client_row_id,
               v.viewed_at, v.duration, v.rev
        FROM view_records v LEFT JOIN users u ON u.id = v.user_id
        WHERE v.rev > ? AND v.viewed_at >= ? ORDER BY v.rev ASC LIMIT ?
      `, since, floor, limit)
      data.view_records = rows.map(r => ({ ...r, is_self: r.user_id === selfId }))
    } else if (type === 'appear_records') {
      const floor = Date.now() - days * DAY
      rows = req.db.query(`
        SELECT a.id, a.offer_id, a.user_id, u.nickname, u.avatar_color, a.device_id, a.client_row_id,
               a.appeared_at, a.rev
        FROM appear_records a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.rev > ? AND a.appeared_at >= ? ORDER BY a.rev ASC LIMIT ?
      `, since, floor, limit)
      data.appear_records = rows.map(r => ({ ...r, is_self: r.user_id === selfId }))
    }

    if (rows.length >= limit) {
      const last = rows[rows.length - 1]
      const lastRev = Number(last?.rev) || since
      truncatedAt.push(lastRev)
    }
  }

  const hasMore = truncatedAt.length > 0 && Math.min(...truncatedAt) < serverRev
  const nextCursor = hasMore ? Math.min(...truncatedAt) : serverRev
  data.users = publicUsers()
  res.json({
    code: 200,
    data: {
      cursor: nextCursor,
      server_time: Date.now(),
      has_more: hasMore,
      data,
    },
  })
})

export default router
