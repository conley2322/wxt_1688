// auth 模块入口
import { Router } from 'express'

const router = Router()

router.use('/register', (await import('./register.js')).default) // POST /api/v1/auth/register
router.use('/login', (await import('./login.js')).default)       // POST /api/v1/auth/login
router.use('/logout', (await import('./logout.js')).default)     // POST /api/v1/auth/logout
router.use('/me', (await import('./me.js')).default)             // GET  /api/v1/auth/me

export default router
