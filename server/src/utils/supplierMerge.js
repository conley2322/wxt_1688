// 供应商档案合并：按子块（地址 / 档案 / 工商 / 工厂）各自的 collected_at 取较新，
// 避免多人分别采集不同字段时互相整条覆盖
import { nextRev } from './rev.js'

export function toMs(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const n = Date.parse(v)
  return Number.isFinite(n) ? n : 0
}

function safeObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string' && v) {
    try {
      const o = JSON.parse(v)
      return o && typeof o === 'object' ? o : null
    } catch {
      return null
    }
  }
  return null
}

function jsonArr(v) {
  if (Array.isArray(v)) return v
  try {
    const o = JSON.parse(v || '[]')
    return Array.isArray(o) ? o : []
  } catch {
    return []
  }
}

function metaTs(meta) {
  const o = safeObj(meta)
  return toMs(o?.collected_at)
}

// 工商/工厂块完整性：残缺数据（如未登录 1688 只拿到公司名称）不能覆盖完整数据
const BIZ_REQUIRED = ['公司名称', '统一社会信用代码', '注册地址', '经营范围', '法定代表人', '注册资本', '成立日期', '登记机关', '企业类型', '营业期限']
const FACTORY_CORE = ['增值税发票', '加工方式', '工厂面积', '员工总数', '工厂简介']
function blockIncomplete(kind, obj) {
  if (!obj || typeof obj !== 'object') return true
  if (obj._incomplete) return true
  if (kind === 'business') return !BIZ_REQUIRED.every(k => String(obj[k] || '').trim())
  if (kind === 'factory') return !FACTORY_CORE.some(k => String(obj[k] || '').trim())
  return false
}

function pickJson(curStr, curMetaStr, nextObj, nextMetaObj, kind = '') {
  const curObj = safeObj(curStr)
  if (!nextObj) return { value: curStr || '', meta: curMetaStr || '', updated: false }
  const nextTs = metaTs(nextMetaObj)
  const curTs = metaTs(curMetaStr)
  let take = false
  if (!curObj) take = true
  else if (kind) {
    const curInc = blockIncomplete(kind, curObj)
    const nextInc = blockIncomplete(kind, nextObj)
    take = curInc !== nextInc ? (curInc && !nextInc) : nextTs > curTs
  } else {
    take = nextTs > curTs
  }
  if (take) {
    return { value: JSON.stringify(nextObj), meta: JSON.stringify(nextMetaObj || {}), updated: true }
  }
  return { value: curStr || '', meta: curMetaStr || '', updated: false }
}

function pickText(cur, next, curMetaStr, nextMetaObj) {
  const text = String(next || '').trim()
  if (!text) return cur || ''
  const nextTs = metaTs(nextMetaObj)
  const curTs = metaTs(curMetaStr)
  if (!cur || nextTs > curTs) return text
  return cur
}

export function mergeSupplier(req, user, inc) {
  const name = String(inc?.name || '').trim()
  if (!name) return { changed: false, skipped: true }
  const now = Date.now()
  const exist = req.db.get('SELECT * FROM suppliers WHERE name = ?', name)

  const incLoginIds = jsonArr(inc.loginIds || inc.login_ids)
  const incAddress = String(inc.address || '').trim()
  const incBrief = String(inc.brief_address || inc.briefAddress || '').trim()
  const incYear = String(inc.year || '').trim()
  const incMemberId = String(inc.memberId || inc.member_id || '').trim()
  const incArchive = safeObj(inc.archive_info) || safeObj(inc.archiveInfo)
  const incBusiness = safeObj(inc.business_info) || safeObj(inc.businessInfo)
  const incFactory = safeObj(inc.factory_info) || safeObj(inc.factoryInfo)
  const incArchiveMeta = safeObj(inc.archive_info_meta)
  const incBusinessMeta = safeObj(inc.business_info_meta)
  const incFactoryMeta = safeObj(inc.factory_info_meta)
  const incAddressMeta = safeObj(inc.address_meta)
  const incGeo = safeObj(inc.geo)
  const incScore = Number.isFinite(Number(inc.factory_score)) && inc.factory_score !== null && inc.factory_score !== '' ? Number(inc.factory_score) : null
  const incLevel = String(inc.factory_level || '').trim()
  const incReasons = Array.isArray(inc.factory_reasons) ? inc.factory_reasons : jsonArr(inc.factory_reasons)
  const incProfileAt = inc.profile_updated_at ? Number(inc.profile_updated_at) || toMs(inc.profile_updated_at) : 0

  if (!exist) {
    const rev = nextRev(req.rawDb)
    req.db.run(`
      INSERT INTO suppliers (
        name, member_id, login_ids, address, brief_address, year,
        archive_info, business_info, factory_info,
        archive_info_meta, business_info_meta, factory_info_meta, address_meta,
        factory_score, factory_level, factory_reasons, geo, profile_updated_at,
        rev, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      name, incMemberId, JSON.stringify(incLoginIds), incAddress, incBrief, incYear,
      incArchive ? JSON.stringify(incArchive) : '',
      incBusiness ? JSON.stringify(incBusiness) : '',
      incFactory ? JSON.stringify(incFactory) : '',
      incArchiveMeta ? JSON.stringify(incArchiveMeta) : '',
      incBusinessMeta ? JSON.stringify(incBusinessMeta) : '',
      incFactoryMeta ? JSON.stringify(incFactoryMeta) : '',
      incAddressMeta ? JSON.stringify(incAddressMeta) : '',
      incScore, incLevel, JSON.stringify(incReasons),
      incGeo ? JSON.stringify(incGeo) : '',
      incProfileAt || null,
      rev, now, user.id
    )
    return { changed: true, created: true, rev }
  }

  // 合并已有记录
  const curLoginIds = jsonArr(exist.login_ids)
  const loginIds = [...new Set([...curLoginIds, ...incLoginIds].filter(Boolean))]

  const address = incAddress
    ? pickText(exist.address, incAddress, exist.address_meta, incAddressMeta)
    : (exist.address || '')
  const briefAddress = incBrief || exist.brief_address || ''
  const year = incYear || exist.year || ''
  const memberId = incMemberId || exist.member_id || ''
  const archive = pickJson(exist.archive_info, exist.archive_info_meta, incArchive, incArchiveMeta)
  const business = pickJson(exist.business_info, exist.business_info_meta, incBusiness, incBusinessMeta, 'business')
  const factory = pickJson(exist.factory_info, exist.factory_info_meta, incFactory, incFactoryMeta, 'factory')
  const archiveMeta = archive.updated || !exist.archive_info_meta
    ? (archive.updated ? archive.meta : (exist.archive_info_meta || ''))
    : exist.archive_info_meta
  const businessMeta = business.updated || !exist.business_info_meta
    ? (business.updated ? business.meta : (exist.business_info_meta || ''))
    : exist.business_info_meta
  const factoryMeta = factory.updated || !exist.factory_info_meta
    ? (factory.updated ? factory.meta : (exist.factory_info_meta || ''))
    : exist.factory_info_meta
  let addressMeta = exist.address_meta || ''
  if (incAddress && address === incAddress && addressMeta !== JSON.stringify(incAddressMeta || {})) {
    addressMeta = JSON.stringify(incAddressMeta || {})
  }

  // geo：按 updated_at 取较新（旧版 geo 可能没有 updated_at，用 0 兜底）
  let geo = exist.geo || ''
  let geoChanged = false
  if (incGeo && Number.isFinite(Number(incGeo.lng)) && Number.isFinite(Number(incGeo.lat))) {
    const curGeo = safeObj(exist.geo)
    if (!curGeo || toMs(incGeo.updated_at) >= toMs(curGeo.updated_at)) {
      const nextGeo = JSON.stringify(incGeo)
      if (nextGeo !== exist.geo) { geo = nextGeo; geoChanged = true }
    }
  }

  // 工厂评分
  const scoreChanged = (factory.updated || business.updated) && (incScore !== null || incLevel)
  const factoryScore = scoreChanged ? incScore : exist.factory_score
  const factoryLevel = scoreChanged ? incLevel : exist.factory_level
  const factoryReasons = scoreChanged ? JSON.stringify(incReasons) : exist.factory_reasons
  const profileUpdatedAt = Math.max(Number(exist.profile_updated_at) || 0, incProfileAt) || null

  const next = {
    member_id: memberId,
    login_ids: JSON.stringify(loginIds),
    address,
    brief_address: briefAddress,
    year,
    archive_info: archive.value || '',
    business_info: business.value || '',
    factory_info: factory.value || '',
    archive_info_meta: archiveMeta,
    business_info_meta: businessMeta,
    factory_info_meta: factoryMeta,
    address_meta: addressMeta,
    factory_score: factoryScore,
    factory_level: factoryLevel,
    factory_reasons: factoryReasons,
    geo,
    profile_updated_at: profileUpdatedAt,
  }

  const diffs = Object.keys(next).filter(k => String(next[k] ?? '') !== String(exist[k] ?? ''))
  if (!diffs.length) return { changed: false, rev: null }

  const rev = nextRev(req.rawDb)
  req.db.run(
    `UPDATE suppliers SET ${diffs.map(k => `${k} = ?`).join(', ')}, rev = ?, updated_at = ?, updated_by = ? WHERE name = ?`,
    ...diffs.map(k => next[k]), rev, now, user.id, name
  )
  return { changed: true, rev, geoChanged }
}
