// admin/users 模块入口
import { Router } from 'express'

const router = Router()

router.use('/', (await import('./list.js')).default)   // GET   /api/v1/admin/users
router.use('/', (await import('./update.js')).default) // PATCH /api/v1/admin/users

export default router
