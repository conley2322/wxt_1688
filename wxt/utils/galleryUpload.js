// 轻羽图床（Feather-ImgBed）直传：单机模式本地配置图库时使用（已登录服务器时走服务端代理）
// 接口文档：http://43.142.148.77/_doc/3a6e8c1d/feather-api.md
const MAX_BYTES = 5 * 1024 * 1024
const OK_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function galleryBase(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/api\/v1.*$/i, '')
}

function dataUrlToBlob(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;,]+)?;base64,(.+)$/s)
  if (!m) return null
  const mime = (m[1] || 'application/octet-stream').toLowerCase()
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return { mime, blob: new Blob([bytes], { type: mime }), size: bytes.length }
}

export async function uploadToGalleryDirect({ baseUrl, token, filename, mime, dataUrl }) {
  const base = galleryBase(baseUrl)
  if (!base || !token) throw new Error('未配置图库地址或 Token')
  const parsed = dataUrlToBlob(dataUrl)
  if (!parsed || !parsed.size) throw new Error('缺少图片数据')
  if (parsed.size > MAX_BYTES) throw new Error('图片超过图床 5MB 上限')
  const type = String(mime || parsed.mime || '').toLowerCase()
  if (!OK_MIMES.has(type)) throw new Error('不支持的图片格式（仅支持 JPEG / PNG / GIF / WebP）')

  const headers = { Authorization: `Bearer ${token}` }
  const fd = new FormData()
  fd.append('file', parsed.blob, String(filename || `image.${type.split('/')[1] || 'jpg'}`))
  let upRes
  try {
    upRes = await fetch(`${base}/api/v1/images`, { method: 'POST', headers, body: fd })
  } catch {
    throw new Error('无法连接图床，请检查网络')
  }
  const upJson = await upRes.json().catch(() => ({}))
  if (!upRes.ok || upJson.success === false) {
    throw new Error(upRes.status === 401 ? '图床 Token 无效' : (upJson?.error?.message || `图床返回 ${upRes.status}`))
  }
  const d = upJson.data || {}
  if (!d.id && !d.url) throw new Error('图床响应缺少图片地址')

  // 按文档：上传后查详情，取 variants 里 kind=webp 的 url（与原图同尺寸）；不用 thumbnail
  let webpUrl = ''
  if (d.id) {
    try {
      const detRes = await fetch(`${base}/api/v1/images/${encodeURIComponent(d.id)}`, { headers })
      const detJson = await detRes.json().catch(() => ({}))
      const variant = (detJson?.data?.variants || []).find(v => v.kind === 'webp')
      if (variant?.url) webpUrl = variant.url
    } catch {}
  }
  return {
    id: d.id || '',
    url: webpUrl || d.url || '',
    webp_url: webpUrl,
    original_url: d.url || '',
    width: d.width || 0,
    height: d.height || 0,
    size: d.size || parsed.size,
  }
}
