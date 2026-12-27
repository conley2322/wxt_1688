// suppliers 模块入口
import { Router } from 'express'

const router = Router()

router.use('/list', (await import('./list.js')).default)             // GET /api/v1/suppliers/list
router.use('/detail', (await import('./detail.js')).default)         // GET /api/v1/suppliers/detail
router.use('/map-points', (await import('./map-points.js')).default) // GET /api/v1/suppliers/map-points
router.use('/batch-info', (await import('./batch-info.js')).default) // GET /api/v1/suppliers/batch-info

export default router
