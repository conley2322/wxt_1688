// 本地供应商档案合并（与服务端 supplierMerge 同规则）：
// 云端/远端数据与本地记录按子块（档案 / 工商 / 工厂 / 地址 / geo 坐标）各自的采集时间取较新，
// 避免云端旧数据覆盖本地较新采集，也避免本地旧数据覆盖云端较新采集。
// 工商/工厂块额外按「完整性」优先：完整数据永远胜过残缺数据（如未登录 1688 只拿到的公司名称）。
// 返回合并后的新对象；无变化时返回 null（调用方不需要写库）。
import { isBusinessInfoIncomplete, isFactoryInfoIncomplete } from './factoryInfo.js'

function asObj(v) {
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

function toMs(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const n = Date.parse(v)
  return Number.isFinite(n) ? n : 0
}

function metaTs(meta) {
  return toMs(asObj(meta)?.collected_at)
}

function same(a, b) {
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  } catch {
    return a === b
  }
}

// local：本地 suppliers 记录（可为 null）；remote：云端 detail 返回或远端快照里的 suppliers 项
export function mergeSupplierLocal(local, remote) {
  if (!remote || !remote.name) return null
  const base = local
    ? { ...local }
    : { name: remote.name, address: '', brief_address: '', memberId: '', loginIds: [], created_at: Date.now(), _origin: 'remote' }
  let changed = !local

  const set = (k, v) => {
    if (!same(base[k], v)) {
      base[k] = v
      changed = true
    }
  }

  // 子块：完整性优先（完整 > 残缺），同等完整度再按采集时间取较新
  const completenessTest = {
    business_info: isBusinessInfoIncomplete,
    factory_info: isFactoryInfoIncomplete,
  }
  const pickBlock = (infoKey, metaKey) => {
    const inc = asObj(remote[infoKey])
    if (!inc) return false
    const cur = asObj(base[infoKey])
    const test = completenessTest[infoKey]
    let take = false
    if (!cur) take = true
    else if (test) {
      const curInc = test(cur)
      const incInc = test(inc)
      take = curInc !== incInc ? (curInc && !incInc) : metaTs(remote[metaKey]) > metaTs(base[metaKey])
    } else {
      take = metaTs(remote[metaKey]) > metaTs(base[metaKey])
    }
    if (take) {
      set(infoKey, inc)
      if (remote[metaKey] !== undefined) set(metaKey, remote[metaKey] || null)
      return true
    }
    return false
  }

  pickBlock('archive_info', 'archive_info_meta')
  pickBlock('business_info', 'business_info_meta')
  const factoryApplied = pickBlock('factory_info', 'factory_info_meta')
  // 工厂块更新时，评分字段跟随该块（与服务端逻辑一致）
  if (factoryApplied && remote.factory_score !== undefined && remote.factory_score !== null) {
    set('factory_score', remote.factory_score)
    set('factory_level', remote.factory_level || '')
    if (Array.isArray(remote.factory_reasons)) set('factory_reasons', remote.factory_reasons)
  }

  // 地址：按 address_meta.collected_at 取较新
  const incAddr = String(remote.address || '').trim()
  if (incAddr && (!base.address || metaTs(remote.address_meta) > metaTs(base.address_meta))) {
    set('address', incAddr)
    if (remote.address_meta !== undefined) set('address_meta', remote.address_meta || null)
  }
  if (remote.brief_address && !base.brief_address) set('brief_address', remote.brief_address)
  if (remote.year && !base.year) set('year', remote.year)
  if (remote.memberId && !base.memberId) set('memberId', remote.memberId)
  const loginIds = [...new Set([...(base.loginIds || []), ...(remote.loginIds || [])].filter(Boolean))]
  if (loginIds.length !== (base.loginIds || []).length) set('loginIds', loginIds)

  // geo：按 updated_at 取较新
  const incGeo = asObj(remote.geo)
  if (incGeo && Number.isFinite(Number(incGeo.lng)) && Number.isFinite(Number(incGeo.lat))) {
    const curGeo = asObj(base.geo)
    if (!curGeo || toMs(incGeo.updated_at) >= toMs(curGeo.updated_at)) set('geo', incGeo)
  }

  const profAt = Math.max(Number(base.profile_updated_at) || 0, Number(remote.profile_updated_at) || 0) || null
  if (profAt && profAt !== (base.profile_updated_at || null)) set('profile_updated_at', profAt)

  if (Number.isFinite(Number(remote.rev)) && Number(remote.rev) > Number(base._rev || 0)) {
    base._rev = Number(remote.rev)
    changed = true
  }
  if (Array.isArray(remote.contributors)) set('contributors', remote.contributors)

  return changed ? base : null
}
