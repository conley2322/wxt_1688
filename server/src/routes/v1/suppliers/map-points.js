// 地图点位：有经纬度的供应商 + 贡献者头像（支持全部 / 我的工厂 / 同事的工厂筛选）
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSupplierContributors, mergeCollectorActions, parseSupplierRow } from '../../../utils/contributors.js'

const router = Router()

// GET /api/v1/suppliers/map-points?filter=all|mine|others
router.get('/', authMiddleware, (req, res) => {
  const filter = ['all', 'mine', 'others'].includes(req.query.filter) ? req.query.filter : 'all'
  const rows = req.db.query(
    "SELECT * FROM suppliers WHERE geo IS NOT NULL AND geo != '' ORDER BY updated_at DESC LIMIT 2000"
  )
  const names = rows.map(r => r.name)
  const contributors = mergeCollectorActions(
    req.db,
    getSupplierContributors(req.db, names, req.user.id),
    rows,
    req.user.id
  )

  let list = rows.map(r => {
    const s = parseSupplierRow(r)
    if (!s.geo || !Number.isFinite(Number(s.geo.lng)) || !Number.isFinite(Number(s.geo.lat))) return null
    const people = contributors[r.name] || []
    return {
      name: s.name,
      memberId: s.memberId,
      address: s.address,
      brief_address: s.brief_address,
      factory_score: s.factory_score,
      factory_level: s.factory_level,
      geo: s.geo,
      contributors: people,
      rev: s.rev,
      updated_at: s.updated_at,
    }
  }).filter(Boolean)

  if (filter === 'mine') {
    list = list.filter(p => p.contributors.some(c => c.is_self))
  } else if (filter === 'others') {
    list = list.filter(p => p.contributors.some(c => !c.is_self))
  }

  res.json({ code: 200, data: list })
})

export default router
