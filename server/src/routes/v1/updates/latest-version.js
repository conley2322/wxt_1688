// 最新版本查询（扩展启动时检查更新）：取更新日志中最新的一条版本号
import { Router } from 'express'
import { loadUpdates } from './builtin.js'

const router = Router()

// GET /api/v1/updates/latest-version
router.get('/', async (_req, res) => {
  const all = (await loadUpdates()).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
  res.json({ code: 200, data: { version: all[0]?.version || '', url: '' } })
})

export default router
