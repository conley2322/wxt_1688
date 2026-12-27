// 产品版本更新（内置更新日志）：读取 data/builtin-updates.json，自动返回最新记录
import { Router } from 'express'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const router = Router()
const FILE = process.env.UPDATES_FILE || join(process.cwd(), 'data', 'builtin-updates.json')

export async function loadUpdates() {
  try {
    const list = JSON.parse(await readFile(FILE, 'utf8'))
    return Array.isArray(list) ? list.filter(u => u && u.version) : []
  } catch {
    return []
  }
}

// GET /api/v1/updates/builtin?limit=5&offset=0
router.get('/', async (req, res) => {
  const all = (await loadUpdates()).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
  const limit = Math.max(0, parseInt(req.query.limit, 10) || 0)
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0)
  const data = limit ? all.slice(offset, offset + limit) : all
  res.json({ code: 200, data, total: all.length, message: '获取成功' })
})

export default router
