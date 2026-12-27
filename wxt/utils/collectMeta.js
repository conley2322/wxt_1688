// collectMeta.js — 供应商资料采集元信息（获取时间 / 获取方式 / 获取人）
// 供后台工厂信息、客服页信息页、详情页供应商信息共用。
//
// 数据结构（前后端 / 多人协作同步统一约定，后续不要随意改名）：
// meta = {
//   collected_at: number,          // 获取时间（毫秒时间戳）
//   collected_by: {                // 获取人（多人协作时由服务端从登录态写入真实用户）
//     id: string,                  // 单机模式为 'local' 或本机协作 token；服务端接入后为用户 ID
//     name: string,                // 展示用昵称
//   },
//   source: string,                // 机器可读来源标识，见 COLLECT_SOURCES
//   source_label: string,          // 展示用来源说明
//   method: 'auto' | 'manual',     // 获取方式：自动采集 / 手动录入
// }
//
// 多人协作接口预留：
// - 落库字段统一为 <资料类型>_meta：business_info_meta / factory_info_meta / archive_info_meta / address_meta。
// - 服务端实现同路径接口时，用鉴权用户覆盖 collected_by，并把请求来源写入 source；
//   同步合并时按 collected_at 取较新者，同时保留对应 collected_by 用于展示“谁获取到的”。
export function fmtCollectTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const p = x => String(x).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 采集元信息 → 一行展示文案：获取于 … · 获取人：… · 方式：…
export function fmtCollectMeta(meta) {
  if (!meta || !meta.collected_at) return ''
  const parts = [`获取于 ${fmtCollectTime(meta.collected_at)}`]
  const by = meta.collected_by?.name || ''
  if (by) parts.push(`获取人：${by}`)
  const src = meta.source_label || meta.source || ''
  if (src) parts.push(`方式：${src}`)
  return parts.join(' · ')
}

// 预留：从元信息取稳定采集人 ID（多人协作对比 / 去重时使用）
export function collectMetaById(meta) {
  return meta?.collected_by?.id || ''
}
