// address.js — 地址文本清洗（去掉 1688 页脚/导航等无关内容）
// 例：「广东阳江市江城区银岭科技产业园A3区A3-4-4号地技术支持：旺铺管理入口|免责声明|客服中心」
// →「广东阳江市江城区银岭科技产业园A3区A3-4-4号地」

const ADDRESS_STOP_RE = /技术支持|旺铺管理入口|免责声明|客服中心|ICP备|营业执照|Copyright|©/i

export function cleanAddress(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  s = s.split(ADDRESS_STOP_RE)[0]
  s = s.replace(/[|｜,，;；:：\s]+$/, '').trim()
  return s.slice(0, 120)
}

export function cleanArchiveInfo(info) {
  if (!info || typeof info !== 'object') return info
  const out = {}
  for (const [k, v] of Object.entries(info)) {
    out[k] = /地址/.test(k) && typeof v === 'string' ? cleanAddress(v) : v
  }
  return out
}
