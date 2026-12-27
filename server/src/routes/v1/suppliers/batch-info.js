// 供应商批量摘要（列表卡片 / 找工厂卡用）：基础信息 + 团队浏览统计 + 看过的人头像
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSupplierContributors, mergeCollectorActions, parseSupplierRow } from '../../../utils/contributors.js'

const router = Router()

// GET /api/v1/suppliers/batch-info?names=a,b,c
router.get('/', authMiddleware, (req, res) => {
  const names = [...new Set(String(req.query.names || '').split(',').map(s => s.trim()).filter(Boolean))].slice(0, 100)
  if (!names.length) return res.json({ code: 200, data: {} })
  const ph = names.map(() => '?').join(',')

  const rows = req.db.query(`SELECT * FROM suppliers WHERE name IN (${ph})`, ...names)
  const contributors = mergeCollectorActions(
    req.db,
    getSupplierContributors(req.db, names, req.user.id),
    rows,
    req.user.id
  )

  const viewStats = req.db.query(`
    SELECT p.supplier_name AS supplier_name,
           COUNT(DISTINCT v.offer_id) AS viewed_product_count,
           COUNT(*) AS view_count
    FROM products p JOIN view_records v ON v.offer_id = p.offer_id
    WHERE p.supplier_name IN (${ph})
    GROUP BY p.supplier_name
  `, ...names)
  const appearStats = req.db.query(`
    SELECT p.supplier_name AS supplier_name, COUNT(*) AS appear_count
    FROM products p JOIN appear_records a ON a.offer_id = p.offer_id
    WHERE p.supplier_name IN (${ph})
    GROUP BY p.supplier_name
  `, ...names)
  const viewMap = Object.fromEntries(viewStats.map(v => [v.supplier_name, v]))
  const appearMap = Object.fromEntries(appearStats.map(v => [v.supplier_name, v]))

  const out = {}
  for (const name of names) {
    const row = rows.find(r => r.name === name)
    if (!row) continue
    const s = parseSupplierRow(row)
    const vs = viewMap[name] || {}
    out[name] = {
      name,
      address: s.address,
      brief_address: s.brief_address,
      factory_score: s.factory_score,
      factory_level: s.factory_level,
      geo: s.geo,
      viewed_product_count: vs.viewed_product_count || 0,
      view_count: vs.view_count || 0,
      appear_count: (appearMap[name] || {}).appear_count || 0,
      viewers: contributors[name] || [],
      updated_at: s.updated_at,
      rev: s.rev,
    }
  }
  res.json({ code: 200, data: out })
})

export default router
