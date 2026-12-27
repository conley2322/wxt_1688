// factoryInfo.js — 旺旺「档案」工厂信息的归一化工具
// 档案里字段因供应商而异（生产厂家/贸易公司、有无认证、有无 BSR 指标都不同），
// 这里统一做三件事：字段分组（前端展示）、数值解析与分档（筛选选项）、搜索文本拼装。
// 纯函数，无浏览器 API —— localapi（background）与页面都可直接引用。

/** 已知字段的分组顺序（未列出的字段归入「其他信息」，保持档案原始顺序） */
export const INFO_GROUPS = [
  { key: 'basic', label: '基础信息', fields: ['经营模式', '交易方式', '成立日期', '主营信息'] },
  { key: 'factory', label: '工厂实力', fields: ['厂房面积', '员工人数', '生产档期', '加工定制', '认证信息'] },
  { key: 'service', label: '服务指标', fields: ['货描相符', '响应速度', '发货速度', '回头率'] },
  { key: 'business', label: '工商信息', fields: ['公司名称', '统一社会信用代码', '注册号', '法定代表人', '注册资本', '企业类型', '登记机关', '成立日期', '营业期限', '年报时间', '注册地址', '经营范围'] },
  { key: 'factoryCard', label: '工厂名片', fields: ['是否真实工厂', '认证机构', '认证等级', '增值税发票', '开票点数', '加工方式', '定制起订量', '贴牌起订量', '接外贸订单', '成立时间', '年交易额', '工厂面积', '员工总数', '生产人数', '月产值', '原材料采购时间', '特殊工艺', '主营产品', '供货客户', '定制能力', '产线设备', '工厂标签', '工厂简介', '工厂地址', '专利品牌'] },
]

/** 富文本 → 纯文本（备注搜索用） */
export function stripHtml(html) {
  if (!html) return ''
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 搜索文本归一：小写 + 去多余空白 */
export function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** 多段文本拼成可搜索的一整串（跳过空值） */
export function joinSearch(parts) {
  return normalizeText((parts || []).filter(Boolean).join(' \u0001 '))
}

/** 关键词匹配：按空格分词，全部命中才算命中（支持「ABS 塑料」这类多词查询） */
export function matchSearch(blob, keyword) {
  const kw = normalizeText(keyword)
  if (!kw) return true
  const text = String(blob || '')
  return kw.split(/\s+/).filter(Boolean).every(t => text.includes(t))
}

/**
 * 档案字段分组：
 * 返回 [{ key, label, rows: [{ key, value }] }]，只保留有值的分组。
 * 未在 INFO_GROUPS 中登记的字段按档案原顺序追加到「其他信息」。
 */
export function groupFactoryInfo(info) {
  const src = info && typeof info === 'object' ? info : {}
  const used = new Set()
  const out = []

  for (const g of INFO_GROUPS) {
    const rows = []
    for (const field of g.fields) {
      const v = src[field]
      if (v === undefined || v === null || String(v).trim() === '') continue
      rows.push({ key: field, value: String(v).trim() })
      used.add(field)
    }
    if (rows.length) out.push({ key: g.key, label: g.label, rows })
  }

  const others = Object.keys(src)
    .filter(k => !used.has(k) && !k.startsWith('_'))
    .map(k => ({ key: k, value: String(src[k] ?? '').trim() }))
    .filter(r => r.value)
  if (others.length) out.push({ key: 'others', label: '其他信息', rows: others })

  return out
}

/** 工商信息完整所需字段（缺任一即视为不完整，需要后续补采） */
export const BIZ_REQUIRED_FIELDS = ['公司名称', '统一社会信用代码', '注册地址', '经营范围', '法定代表人', '注册资本', '成立日期', '登记机关', '企业类型', '营业期限']

export function isBusinessInfoIncomplete(info) {
  if (!info || typeof info !== 'object') return true
  if (info._incomplete) return true
  return !BIZ_REQUIRED_FIELDS.every(k => String(info[k] || '').trim())
}

/** 工厂名片核心字段：一个都没有（只拿到公司名称/非工厂说明）视为残缺 */
const FACTORY_CORE_FIELDS = ['增值税发票', '加工方式', '工厂面积', '员工总数', '工厂简介']

export function isFactoryInfoIncomplete(info) {
  if (!info || typeof info !== 'object') return true
  if (info._incomplete) return true
  return !FACTORY_CORE_FIELDS.some(k => String(info[k] || '').trim())
}

/** 档案字段总数（判断「有没有工厂信息」用） */
export function countFactoryFields(info) {
  return groupFactoryInfo(info).reduce((n, g) => n + g.rows.length, 0)
}

/**
 * 从文本里取一个代表数值：支持「1.9万」「1900㎡」「10-50人」「约 100 人」
 * 区间取上界（产能/规模按上限估更稳妥），无数字返回 null
 */
export function parseNumber(text) {
  const s = String(text || '').replace(/,/g, '')
  if (!s) return null
  const wan = s.match(/(\d+(?:\.\d+)?)\s*万/)
  if (wan) return Math.round(parseFloat(wan[1]) * 10000)
  const nums = s.match(/\d+(?:\.\d+)?/g)
  if (!nums || !nums.length) return null
  return Math.max(...nums.map(n => parseFloat(n)))
}

/** 厂房面积分档 */
export const AREA_BUCKETS = [
  { value: 'lt500', label: '500㎡ 以下', test: n => n < 500 },
  { value: '500-1000', label: '500–1000㎡', test: n => n >= 500 && n < 1000 },
  { value: '1000-3000', label: '1000–3000㎡', test: n => n >= 1000 && n < 3000 },
  { value: 'gt3000', label: '3000㎡ 以上', test: n => n >= 3000 },
]

/** 员工人数分档 */
export const EMP_BUCKETS = [
  { value: 'lt50', label: '50 人以下', test: n => n < 50 },
  { value: '50-100', label: '50–100 人', test: n => n >= 50 && n < 100 },
  { value: '100-300', label: '100–300 人', test: n => n >= 100 && n < 300 },
  { value: 'gt300', label: '300 人以上', test: n => n >= 300 },
]

function bucketOf(buckets, text) {
  const n = parseNumber(text)
  if (n === null) return ''
  const hit = buckets.find(b => b.test(n))
  return hit ? hit.value : ''
}

export function areaBucket(text) { return bucketOf(AREA_BUCKETS, text) }
export function employeeBucket(text) { return bucketOf(EMP_BUCKETS, text) }

/**
 * 真实工厂可信度评分（0-100）：
 * 只看「能不能证明是真实工厂」的证据，不把开票/销量等当成工厂可信度；
 * 评分明细用于后端和面板展示，提示用户这是平台/商家填报数据，最终仍需向工厂确认。
 */
export function scoreFactory(factoryInfo, businessInfo) {
  const f = factoryInfo && typeof factoryInfo === 'object' ? factoryInfo : {}
  const reasons = []
  let score = 0
  const add = (n, why) => { score += n; reasons.push(`${why} +${n}`) }
  const hasArchive = f['是否真实工厂'] === '是' || !!(f['增值税发票'] || f['加工方式'] || f['工厂面积'] || f['员工总数'] || f['工厂简介'])
  if (hasArchive) add(15, '1688 工厂名片档案')
  if (f['认证机构'] || f['认证等级']) add(25, '第三方验厂/机构认证')
  if (f['认证等级']) add(10, '深度认证/官方保障')
  if (f['工厂面积'] || f['员工总数'] || f['生产人数']) add(10, '有厂房面积/员工规模数据')
  if (f['年交易额'] || f['月产值']) add(5, '有产值/交易额数据')
  if (f['加工方式'] || f['定制能力'] || f['特殊工艺']) add(10, '有代工/定制能力')
  if (f['产线设备']) add(10, '有工厂产线/加工设备信息')
  if (businessInfo && /制造|生产|加工/.test(String(businessInfo['经营范围'] || ''))) add(5, '工商经营范围含制造/加工')
  if (f['专利品牌'] || f['知识产权']) add(5, '有专利/品牌/知识产权')
  score = Math.min(100, score)
  const level = score >= 80 ? '高' : score >= 50 ? '中' : score > 0 ? '低' : '未识别'
  return { score, level, reasons }
}

/** 档案更新时间格式化（后台/客服页共用） */
export function fmtProfileTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const p = x => String(x).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
