// admin 模块入口
import { Router } from 'express'

const router = Router()

router.use('/status', (await import('./status.js')).default)           // GET  /api/v1/admin/status
router.use('/claim-users', (await import('./claim-users.js')).default) // POST /api/v1/admin/claim-users
router.use('/claim', (await import('./claim.js')).default)             // POST /api/v1/admin/claim
router.use('/users', (await import('./users/index.js')).default)       // GET  /api/v1/admin/users  /  PATCH /api/v1/admin/users
router.use('/settings', (await import('./settings/index.js')).default) // GET  /api/v1/admin/settings  /  PUT /api/v1/admin/settings
router.use('/stats', (await import('./stats.js')).default)             // GET  /api/v1/admin/stats

export default router
