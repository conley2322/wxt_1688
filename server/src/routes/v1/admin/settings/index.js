// admin/settings 模块入口
import { Router } from 'express'

const router = Router()

router.use('/', (await import('./get.js')).default)    // GET /api/v1/admin/settings
router.use('/', (await import('./update.js')).default) // PUT /api/v1/admin/settings

export default router
