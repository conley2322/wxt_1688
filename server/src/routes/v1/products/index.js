// products 模块入口
import { Router } from 'express'

const router = Router()

router.use('/batch-info', (await import('./batch-info.js')).default) // POST /api/v1/products/batch-info

export default router
