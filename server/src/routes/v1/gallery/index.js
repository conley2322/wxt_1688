// gallery 模块入口：内嵌轻羽图床（Feather-ImgBed）图片上传
import { Router } from 'express'

const router = Router()

router.use('/upload', (await import('./upload.js')).default) // POST /api/v1/gallery/upload

export default router
