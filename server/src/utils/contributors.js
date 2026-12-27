// 供应商贡献者聚合：看过该供应商任意商品的人 + 采集过档案的人
// 口径：看过就算（按浏览流水经商品映射到供应商），采集人取档案各子块的 collected_by
export function getSupplierContributors(db, names, selfUserId) {
  const result = {}
  const unique = [...new Set((names || []).filter(Boolean))]
  if (!unique.length) return result
  const placeholders = unique.map(() => '?').join(',')
  const rows = db.query(`
    SELECT p.supplier_name AS supplier_name, u.id AS user_id, u.nickname, u.avatar_color,
           MIN(v.viewed_at) AS first_at, MAX(v.viewed_at) AS last_at, COUNT(*) AS view_count
    FROM products p
    JOIN view_records v ON v.offer_id = p.offer_id
    JOIN users u ON u.id = v.user_id
    WHERE p.supplier_name IN (${placeholders})
    GROUP BY p.supplier_name, u.id
    ORDER BY first_at ASC
  `, ...unique)
  for (const r of rows) {
    (result[r.supplier_name] ||= []).push({
      user_id: r.user_id,
      nickname: r.nickname,
      avatar_color: r.avatar_color,
      is_self: r.user_id === selfUserId,
      first_at: r.first_at,
      last_at: r.last_at,
      view_count: r.view_count,
      actions: ['viewed'],
    })
  }
  return result
}

const META_FIELDS = ['address_meta', 'business_info_meta', 'factory_info_meta', 'archive_info_meta']

// 把档案采集人合并进贡献者列表（actions 增加 collected）
export function mergeCollectorActions(db, contributors, supplierRows, selfUserId) {
  const users = new Map(db.query('SELECT id, nickname, avatar_color FROM users').map(u => [String(u.id), u]))
  for (const row of supplierRows) {
    const list = contributors[row.name] || []
    for (const field of META_FIELDS) {
      let meta = null
      try {
        meta = JSON.parse(row[field] || '')
      } catch {
        meta = null
      }
      const cid = meta?.collected_by?.id
      if (!cid) continue
      const u = users.get(String(cid))
      if (!u) continue
      let item = list.find(c => c.user_id === u.id)
      if (!item) {
        item = {
          user_id: u.id,
          nickname: u.nickname,
          avatar_color: u.avatar_color,
          is_self: u.id === selfUserId,
          first_at: 0,
          last_at: 0,
          view_count: 0,
          actions: [],
        }
        list.push(item)
      }
      if (!item.actions.includes('collected')) item.actions.push('collected')
      const ts = Number(meta.collected_at) || 0
      if (ts) {
        if (!item.first_at || ts < item.first_at) item.first_at = ts
        if (ts > item.last_at) item.last_at = ts
      }
    }
    contributors[row.name] = list
  }
  return contributors
}

// 解析供应商行中的 JSON 字段，返回给前端的结构
export function parseSupplierRow(row) {
  if (!row) return null
  const parse = (s, fallback) => {
    try {
      const v = JSON.parse(s)
      return v === null || v === undefined ? fallback : v
    } catch {
      return fallback
    }
  }
  return {
    name: row.name,
    memberId: row.member_id || '',
    loginIds: parse(row.login_ids, []),
    address: row.address || '',
    brief_address: row.brief_address || '',
    year: row.year || '',
    archive_info: parse(row.archive_info, null),
    business_info: parse(row.business_info, null),
    factory_info: parse(row.factory_info, null),
    archive_info_meta: parse(row.archive_info_meta, null),
    business_info_meta: parse(row.business_info_meta, null),
    factory_info_meta: parse(row.factory_info_meta, null),
    address_meta: parse(row.address_meta, null),
    factory_score: row.factory_score ?? null,
    factory_level: row.factory_level || '',
    factory_reasons: parse(row.factory_reasons, []),
    geo: parse(row.geo, null),
    profile_updated_at: row.profile_updated_at || null,
    rev: row.rev,
    updated_at: row.updated_at,
    updated_by: row.updated_by || null,
  }
}
