// 商品卡片批量信息：团队浏览/出现计数 + 看过的人头像 + 团队留言（列表页按当前页 offer_ids 请求）
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'

const router = Router()

// POST /api/v1/products/batch-info { offer_ids: [...] }
router.post('/', authMiddleware, (req, res) => {
  const offerIds = [...new Set((req.body?.offer_ids || []).map(x => String(x).trim()).filter(Boolean))].slice(0, 100)
  if (!offerIds.length) return res.json({ code: 200, data: {} })
  const ph = offerIds.map(() => '?').join(',')

  // 看过的人（按用户聚合浏览流水）
  const viewRows = req.db.query(`
    SELECT v.offer_id, u.id AS user_id, u.nickname, u.avatar_color,
           COUNT(*) AS view_count, MAX(v.viewed_at) AS last_viewed_at
    FROM view_records v JOIN users u ON u.id = v.user_id
    WHERE v.offer_id IN (${ph})
    GROUP BY v.offer_id, u.id
    ORDER BY last_viewed_at DESC
  `, ...offerIds)
  const appearRows = req.db.query(`
    SELECT offer_id, COUNT(*) AS n FROM appear_records WHERE offer_id IN (${ph}) GROUP BY offer_id
  `, ...offerIds)
  const commentRows = req.db.query(`
    SELECT c.id, c.target, c.user_id, COALESCE(u.nickname, c.nickname) AS nickname, u.avatar_color,
           c.text, c.created_at, c.updated_at
    FROM comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.kind = 'product' AND c.deleted = 0 AND c.target IN (${ph})
    ORDER BY COALESCE(c.updated_at, c.created_at) DESC
  `, ...offerIds)

  const out = {}
  for (const id of offerIds) {
    out[id] = { offer_id: id, view_count: 0, appear_count: 0, viewers: [], comments: [] }
  }
  for (const r of viewRows) {
    const item = out[r.offer_id]
    if (!item) continue
    item.view_count += r.view_count
    item.viewers.push({
      user_id: r.user_id,
      nickname: r.nickname,
      avatar_color: r.avatar_color,
      is_self: r.user_id === req.user.id,
      view_count: r.view_count,
      last_viewed_at: r.last_viewed_at,
    })
  }
  for (const r of appearRows) {
    const item = out[r.offer_id]
    if (item) item.appear_count = r.n
  }
  for (const c of commentRows) {
    const item = out[c.target]
    if (!item) continue
    item.comments.push({
      id: c.id,
      user_id: c.user_id,
      nickname: c.nickname,
      avatar_color: c.avatar_color,
      is_self: c.user_id === req.user.id,
      text: c.text,
      created_at: c.created_at,
      updated_at: c.updated_at,
    })
  }
  res.json({ code: 200, data: out })
})

export default router
