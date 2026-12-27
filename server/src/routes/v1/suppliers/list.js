// 供应商摘要列表（供管理页列表 / 按需加载；不含大字段档案）
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { parseSupplierRow } from '../../../utils/contributors.js'

const router = Router()

// GET /api/v1/suppliers/list?since=&limit=&offset=&keyword=
router.get('/', authMiddleware, (req, res) => {
  const since = Math.max(0, parseInt(req.query.since) || 0)
  const limit = Math.min(Math.max(1, parseInt(req.query.limit) || 200), 1000)
  const offset = Math.max(0, parseInt(req.query.offset) || 0)
  const keyword = String(req.query.keyword || '').trim()

  let rows
  if (since > 0) {
    rows = req.db.query(
      'SELECT name, member_id, address, brief_address, factory_score, factory_level, geo, rev, updated_at FROM suppliers WHERE rev > ? ORDER BY rev ASC LIMIT ?',
      since, limit
    )
  } else if (keyword) {
    const like = `%${keyword}%`
    rows = req.db.query(
      `SELECT name, member_id, address, brief_address, factory_score, factory_level, geo, rev, updated_at
       FROM suppliers WHERE name LIKE ? OR address LIKE ? OR brief_address LIKE ? OR member_id LIKE ?
       ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
      like, like, like, like, limit, offset
    )
  } else {
    rows = req.db.query(
      'SELECT name, member_id, address, brief_address, factory_score, factory_level, geo, rev, updated_at FROM suppliers ORDER BY updated_at DESC LIMIT ? OFFSET ?',
      limit, offset
    )
  }

  const list = rows.map(r => {
    const parsed = parseSupplierRow({ ...r, factory_reasons: '', login_ids: '' })
    return {
      name: parsed.name,
      memberId: parsed.memberId,
      address: parsed.address,
      brief_address: parsed.brief_address,
      factory_score: parsed.factory_score,
      factory_level: parsed.factory_level,
      geo: parsed.geo,
      rev: parsed.rev,
      updated_at: parsed.updated_at,
    }
  })
  res.json({ code: 200, data: list })
})

export default router
