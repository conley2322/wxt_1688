// geo 模块入口
import { Router } from 'express'

const router = Router()

router.use('/geocode', (await import('./geocode.js')).default) // POST /api/v1/geo/geocode
router.use('/config', (await import('./config.js')).default)   // GET /api/v1/geo/config

export default router
