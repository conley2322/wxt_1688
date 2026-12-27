// 图片上传代理（内嵌轻羽图床 Feather-ImgBed）：Token 只存在服务器，不下发给客户端
// 接口文档：http://43.142.148.77/_doc/3a6e8c1d/feather-api.md
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { getSetting } from '../../../utils/settings.js'

const router = Router()

const MAX_BYTES = 5 * 1024 * 1024
const OK_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

// 管理员填的可能是 Base URL，也可能是完整接口地址，统一归一成 Base URL
function galleryBase(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/api\/v1.*$/i, '')
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;,]+)?;base64,(.+)$/s)
  if (!m) return null
  return { mime: (m[1] || 'application/octet-stream').toLowerCase(), buffer: Buffer.from(m[2], 'base64') }
}

// POST /api/v1/gallery/upload { filename, mime, data_url }
router.post('/', authMiddleware, async (req, res) => {
  const b = req.body || {}
  const parsed = parseDataUrl(b.data_url)
  if (!parsed || !parsed.buffer.length) {
    return res.status(400).json({ code: 400, message: '缺少图片数据' })
  }
  if (parsed.buffer.length > MAX_BYTES) {
    return res.status(413).json({ code: 413, message: '图片超过图床 5MB 上限（请保持原尺寸降低 JPEG 质量后重试）' })
  }
  const mime = String(b.mime || parsed.mime || '').toLowerCase()
  if (!OK_MIMES.has(mime)) {
    return res.status(400).json({ code: 400, message: '不支持的图片格式（仅支持 JPEG / PNG / GIF / WebP）' })
  }

  const base = galleryBase(getSetting(req.db, 'gallery_url'))
  const token = getSetting(req.db, 'gallery_token')
  if (!base || !token) {
    return res.status(400).json({ code: 400, message: '管理员尚未配置图库地址或 Token' })
  }

  const filename = String(b.filename || `image.${mime.split('/')[1] || 'jpg'}`)
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 120)
  const headers = { Authorization: `Bearer ${token}` }

  try {
    const fd = new FormData()
    fd.append('file', new Blob([parsed.buffer], { type: mime }), filename)
    const upRes = await fetch(`${base}/api/v1/images`, { method: 'POST', headers, body: fd })
    const upJson = await upRes.json().catch(() => ({}))
    if (!upRes.ok || upJson.success === false) {
      const msg = upJson?.error?.message || `图床返回 ${upRes.status}`
      const status = upRes.status === 401 ? 502 : (upRes.status || 502)
      return res.status(status).json({ code: status, message: upRes.status === 401 ? '图床 Token 无效，请管理员检查图库配置' : msg })
    }
    const d = upJson.data || {}
    if (!d.id && !d.url) {
      return res.status(502).json({ code: 502, message: '图床响应缺少图片地址' })
    }

    // 按文档：上传后查详情，取 variants 里 kind=webp 的 url（与原图同尺寸）作为外链；不用 thumbnail
    let webpUrl = ''
    if (d.id) {
      try {
        const detRes = await fetch(`${base}/api/v1/images/${encodeURIComponent(d.id)}`, { headers })
        const detJson = await detRes.json().catch(() => ({}))
        const variant = (detJson?.data?.variants || []).find(v => v.kind === 'webp')
        if (variant?.url) webpUrl = variant.url
      } catch {}
    }
    const originalUrl = d.url || ''
    res.json({
      code: 200,
      data: {
        id: d.id || '',
        url: webpUrl || originalUrl,
        webp_url: webpUrl,
        original_url: originalUrl,
        width: d.width || 0,
        height: d.height || 0,
        size: d.size || parsed.buffer.length,
      },
      message: '上传成功',
    })
  } catch (e) {
    res.status(502).json({ code: 502, message: '图床请求失败：' + (e.message || e) })
  }
})

export default router
