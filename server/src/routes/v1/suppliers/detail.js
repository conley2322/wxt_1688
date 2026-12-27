// 单个供应商完整档案（含 geo 与贡献者）；?meta=1 仅返回版本号供本地缓存校验
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSupplierContributors, mergeCollectorActions, parseSupplierRow } from '../../../utils/contributors.js'

const router = Router()

// GET /api/v1/suppliers/detail?name=xx&meta=1
// 也支持按 memberId / loginId 查询（未绑定名称的账号查询云端是否已有档案时用）
router.get('/', authMiddleware, (req, res) => {
  const name = String(req.query.name || '').trim()
  const memberId = String(req.query.memberId || '').trim()
  const loginId = String(req.query.loginId || '').trim()
  if (!name && !memberId && !loginId) return res.status(400).json({ code: 400, message: 'name 或 memberId 必填' })
  let row = name ? req.db.get('SELECT * FROM suppliers WHERE name = ?', name) : null
  if (!row && memberId) row = req.db.get('SELECT * FROM suppliers WHERE member_id = ?', memberId)
  if (!row && (loginId || memberId)) {
    // 详情页传的 id 可能是登录名（不是 b2b memberId）：在 login_ids JSON 数组里找
    const k = loginId || memberId
    row = req.db.get("SELECT * FROM suppliers WHERE login_ids LIKE ? ORDER BY rev DESC LIMIT 1", `%"${k}"%`)
  }
  if (!row) return res.json({ code: 200, data: null })

  if (req.query.meta) {
    return res.json({ code: 200, data: { name: row.name, rev: row.rev, updated_at: row.updated_at } })
  }

  const contributors = mergeCollectorActions(
    req.db,
    getSupplierContributors(req.db, [row.name], req.user.id),
    [row],
    req.user.id
  )
  res.json({ code: 200, data: { ...parseSupplierRow(row), contributors: contributors[row.name] || [] } })
})

export default router
