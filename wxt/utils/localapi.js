// localapi.js — 单机版本地接口路由器
// 拦截原后端的所有 /api/v1/* 路径，在 IndexedDB 上实现同名接口，
// 返回结构与原后端一致（{ code, data, total... }），页面代码无需大改。

import { db, uid, getProfile, saveProfile, storageInfo, getQuotaMB, setQuotaMB, cleanupIfNeeded, exportData, importData, clearStore, clearProducts, pruneStore, STORES, getAllWithKeys } from './localdb.js'
import { stripHtml, joinSearch, countFactoryFields, matchSearch, scoreFactory, isFactoryInfoIncomplete } from './factoryInfo.js'
import { filterChatForAi, classifyChat, formatChatTranscript } from './chatFilter.js'
import { retrieveSuppliers, invalidateAiIndex } from './aiSearch.js'
import { loadBuiltinUpdates, refreshBuiltinUpdatesFromRemote } from './builtinUpdates.js'
import { cleanAddress, cleanArchiveInfo } from './address.js'
import { addCommentTombstone, getRemoteConfig, syncOnce, remoteApi, announcePageSync } from './remoteClient.js'
import { mergeSupplierLocal } from './supplierLocalMerge.js'
import { uploadToGalleryDirect } from './galleryUpload.js'

const DAY = 86400000

function ok(data, extra = {}) {
  return { code: 200, data, message: '获取成功', ...extra }
}

async function me() {
  return getProfile()
}

// ── 资料采集元信息（获取时间 / 获取方式 / 获取人；多人协作预留）──
// 结构约定见 utils/collectMeta.js：
//   meta = { collected_at, collected_by: { id, name }, source, source_label, method }
// 说明：
// 1. 当前为单机模式：获取人优先取本机协作配置（browser.storage 的 token/nickname），否则取本机资料昵称。
// 2. 后续接入服务端多人协作时，在服务端对应接口（POST /api/v1/suppliers 等）里从登录态/JWT
//    解析真实用户并覆盖 collected_by 即可；字段结构与前端展示无需改动。
// 3. 多人同步合并时按 collected_at 取较新者，同时保留 collected_by 展示“谁获取到的”。
// 4. 新增资料类型沿用 <type>_meta 命名（business_info_meta / factory_info_meta / archive_info_meta / address_meta）。
const ADDRESS_SOURCE_LABELS = {
  detail_page: '商品详情页自动采集',
  shop_page: '店铺主页自动采集',
  wangwang_archive: '旺旺客服「档案」自动读取',
  factory_page: '旺旺工厂页自动采集',
  businessinfor: '工商主体资质页（工商注册地址）',
}
async function resolveCollector() {
  try {
    const stored = await browser.storage.local.get(['serverUser', 'sessionToken', 'nickname'])
    // 已登录服务器账号：以账号 user_id 作为采集人标识（多人贡献者聚合按此匹配）
    const u = stored.serverUser
    if (u && u.id != null && stored.sessionToken) {
      return { id: String(u.id), name: u.nickname || u.username || '我' }
    }
    const name = String(stored.nickname || '').trim()
    if (name) return { id: 'local', name }
  } catch {}
  const p = await me().catch(() => null)
  return { id: 'local', name: p?.nickname || '我' }
}
function makeCollectMeta(by, source, sourceLabel, method = 'auto') {
  return {
    collected_at: Date.now(),
    collected_by: { id: by?.id || 'local', name: by?.name || '我' },
    source,
    source_label: sourceLabel,
    method,
  }
}

async function log(action, detail) {
  await db.add('operation_logs', { action, detail, created_at: Date.now() })
}

// 备注变更广播：找工厂页与商品详情浮窗是两个 content script，
// 用 storage.local 写一个信号（storage.onChanged 在 content script 里也能收到），
// 另一侧监听到后立即重读数据库，不用刷新就能看到同一份文字。
// （runtime.sendMessage 从 background 发不到 content script，所以必须走 storage）
function broadcastCommentChanged(kind, target, memberId) {
  try {
    browser.storage.local.set({ __commentChanged: { kind, target: target || '', memberId: memberId || '', ts: Date.now() } })
  } catch {}
  scheduleRemoteSync()
}

// 备注保存/删除后延迟触发一次同步（防抖）：同事与其他设备能尽快看到最新备注，
// 不必等自动同步间隔或手动点「立即同步」
let remoteSyncTimer = null
function scheduleRemoteSync() {
  if (remoteSyncTimer) clearTimeout(remoteSyncTimer)
  remoteSyncTimer = setTimeout(async () => {
    remoteSyncTimer = null
    try {
      const cfg = await getRemoteConfig()
      if (!cfg.shareEnabled || cfg.shareUpload.comments === false) return
      await syncOnce()
    } catch {}
  }, 2000)
}

// ── 查询辅助 ──
// 一条供应商备注是否属于该供应商：
// 1) 双方都有供应商 memberId（唯一 ID）时，只认 ID 相同——一个供应商一个 ID，不能靠名称相近
// 2) 任一方没有 ID（历史数据 / 没有 ID 来源的页面）时，才退回名称/历史别名兜底
function isSupplierCommentOf(c, target, memberId) {
  if (!c || c.kind !== 'supplier') return false
  const cid = String(c.member_id || '').trim()
  const mid = String(memberId || '').trim()
  if (cid && mid) return cid === mid
  if (sameSupplierName(c.target, target)) return true
  return Array.isArray(c.aliases) && c.aliases.some(a => sameSupplierName(a, target))
}

// 同一供应商的全部备注，按「最近修改」倒序（merged_into 是已被合并的旧记录，忽略）
function supplierCommentHits(list, target, memberId) {
  return list
    .filter(c => !c.merged_into && isSupplierCommentOf(c, target, memberId))
    .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at))
}

async function myComments(kind, target, memberId = '') {
  const list = await db.all('comments')
  if (kind === 'supplier') return supplierCommentHits(list, target, memberId)
  return list
    .filter(c => c.kind === kind && c.target === target)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
}

// 用代表商品 offerId 反查已入库的公司名（找工厂卡的工厂名与详情页公司名可能不是同一个主体）
async function supplierNameByOffer(offerId) {
  if (!offerId) return ''
  const p = await db.get('products', String(offerId))
  return (p && p.supplier_name) || ''
}

// 供应商名称归一：去掉「(个体工商户)/(个人独资)/(普通合伙)」等登记类型后缀与空白，
// 用于店铺页头部名 ↔ 档案/详情页全称对齐
function normalizeSupplierName(s) {
  return String(s || '')
    .replace(/[（(]\s*(?:个体工商户|个人独资|普通合伙|有限合伙)\s*[）)]/g, '')
    .replace(/\s+/g, '')
    .trim()
}

// 地址写入时定位已有供应商：精确名 → memberId → loginId → 归一化名称（避免店铺页头部简称另建一条）
async function findSupplierForAddress(name, memberId, loginId = '') {
  const exact = await db.get('suppliers', name)
  if (exact) return exact
  const list = await db.all('suppliers')
  if (memberId) {
    const byMid = list.find(s => s.memberId && s.memberId === memberId)
    if (byMid) return byMid
  }
  if (loginId) {
    const byLogin = list.find(s => (s.loginIds || []).includes(loginId))
    if (byLogin) return byLogin
  }
  const key = normalizeSupplierName(name)
  if (!key) return null
  return list.find(s => normalizeSupplierName(s.name) === key)
    || list.find(s => (s.loginIds || []).some(x => normalizeSupplierName(x) === key))
    || null
}

async function upsertProduct(offer_id, title, main_img_url, supplier_name) {
  let p = await db.get('products', offer_id)
  if (!p) {
    p = { offer_id, title: title || '', main_img_url: main_img_url || '', supplier_name: supplier_name ? supplier_name.trim() : '', created_at: Date.now() }
    await db.put('products', p)
  } else {
    // 补充空字段（每次浏览都可能拿到新数据）；标题允许「补全」——
    // 新标题以旧标题为前缀且更长视为同一商品的更完整版本
    // （旧兜底 split('-')[0] 曾把 type-c… 截成 "type"，重访页面时用全标题自愈）
    const patch = {}
    if (!p.main_img_url && main_img_url) patch.main_img_url = main_img_url
    if (title && (!p.title || (title.startsWith(p.title) && title.length > p.title.length))) patch.title = title
    if (!p.supplier_name && supplier_name) patch.supplier_name = supplier_name.trim()
    if (Object.keys(patch).length) await db.put('products', { ...p, ...patch })
  }
  return db.get('products', offer_id)
}

// 连带删除单个商品的全部数据：浏览/出现流水 + 商品评论 + 商品本体
async function purgeProduct(offer_id) {
  await db.deleteWhere('view_records', r => r.offer_id === offer_id)
  await db.deleteWhere('appear_records', r => r.offer_id === offer_id)
  const cmts = (await db.all('comments')).filter(c => c.kind === 'product' && c.target === offer_id)
  for (const c of cmts) await deleteComment(c)
  await db.delete('products', offer_id)
}

// 删除备注并记录删除墓碑：开启共享后同步给服务器，其他人的列表里也会消失
async function deleteComment(c) {
  if (!c || !c.id) return
  await db.delete('comments', c.id)
  try { await addCommentTombstone(c) } catch {}
}

// ════════════════════════════════════
// 远程（他人）数据合并辅助
// ════════════════════════════════════
// 多人共享的「查看别人」开关（按数据类别独立控制，查看不依赖是否上传自己的数据）
async function getMultiSettings() {
  const s = await browser.storage.local.get(['shareView', 'serverAddress', 'sessionToken'])
  const view = s.shareView || {}
  const connected = !!(s.serverAddress && s.sessionToken)
  return {
    connected,
    showOthersComments: connected && view.comments !== false,
    showOthersViews: connected && view.flow !== false,
    showOnListPage: connected && (view.comments !== false || view.flow !== false),
  }
}

// 当前登录账号的用户 ID（用于从远端快照里排除自己，避免和本地数据重复）
async function getSelfUserId() {
  const { serverUser, sessionToken } = await browser.storage.local.get(['serverUser', 'sessionToken'])
  return serverUser && sessionToken && serverUser.id != null ? String(serverUser.id) : ''
}

// 云端优先：已登录时按 名称 / 会员ID / 登录名 从服务器拉取供应商档案，
// 按子块采集时间取较新写回本地（云端有就用云端的较新数据，本地较新的块保留），返回合并后的本地记录
async function pullCloudSupplier(params = {}) {
  try {
    const qs = new URLSearchParams()
    if (params.name) qs.set('name', params.name)
    if (params.memberId) qs.set('memberId', params.memberId)
    if (params.loginId) qs.set('loginId', params.loginId)
    if (![...qs.keys()].length) return null
    const cloud = await remoteApi('/api/v1/suppliers/detail?' + qs.toString())
    if (!cloud || !cloud.name) return null
    const local = await db.get('suppliers', cloud.name)
    const merged = mergeSupplierLocal(local, cloud)
    if (merged) {
      await db.put('suppliers', merged)
      // 云端有更新的档案并已合并到本地 → 右上角提示来源
      announcePageSync({ down: '档案 1' })
    }
    return merged || local || null
  } catch {
    return null
  }
}

// 远程评论的时间可能是数字时间戳或 ISO 字符串，统一转毫秒数
function commentTime(c) {
  const v = c.updated_at || c.created_at
  return typeof v === 'number' ? v : new Date(v).getTime()
}

// 远端快照拆分（新格式按 id 存对象；兼容旧版数组 + clients 结构）
function snapshotLists(snap) {
  if (!snap) return { views: [], appears: [], comments: [], users: {} }
  if (Array.isArray(snap.view_records) || Array.isArray(snap.clients)) {
    const users = {}
    for (const c of snap.clients || []) {
      users[String(c.token)] = { id: c.token, nickname: c.nickname || '匿名', avatar_color: c.avatar_color || '#8a8f99' }
    }
    return {
      views: (snap.view_records || []).map(r => ({ ...r, user_id: r.token, is_self: false })),
      appears: (snap.appear_records || []).map(r => ({ ...r, user_id: r.token, is_self: false })),
      comments: (snap.comments || []).map(c => ({ ...c, user_id: c.token, is_self: false })),
      users,
    }
  }
  return {
    views: Object.values(snap.view_records || {}),
    appears: Object.values(snap.appear_records || {}),
    comments: Object.values(snap.comments || {}),
    users: snap.users || {},
  }
}

function isOtherRow(row, selfId) {
  if (!row || row.is_self) return false
  if (!selfId) return true
  return String(row.user_id ?? row.token ?? '') !== String(selfId)
}

// 远端评论补齐展示字段（昵称 / 头像颜色 / 作者标识）
function commentView(c, users) {
  const u = users[String(c.user_id)] || {}
  return {
    ...c,
    // 昵称/头像色优先用快照里的最新用户资料（成员改资料后同步即可生效），再退回评论行里的旧值
    nickname: u.nickname || c.nickname || '匿名',
    avatar_color: u.avatar_color || c.avatar_color || '#8a8f99',
    token: c.user_id != null ? String(c.user_id) : (c.token || ''),
  }
}

// 商品维度他人数据（评论按最近更新降序）
function othersForProduct(snap, offer_id, selfId) {
  if (!snap) return { view_count: 0, appear_count: 0, comments: [] }
  const { views, appears, comments, users } = snapshotLists(snap)
  const view_count = views.filter(r => r.offer_id === String(offer_id) && isOtherRow(r, selfId)).length
  const appear_count = appears.filter(r => r.offer_id === String(offer_id) && isOtherRow(r, selfId)).length
  const list = comments
    .filter(c => c.kind === 'product' && c.target === String(offer_id) && isOtherRow(c, selfId))
    .map(c => commentView(c, users))
    .sort((a, b) => commentTime(b) - commentTime(a))
  return { view_count, appear_count, comments: list }
}

// 供应商维度他人笔记
function othersForSupplier(snap, name, selfId, memberId = '') {
  if (!snap) return { comments: [] }
  const { comments, users } = snapshotLists(snap)
  const list = comments
    .filter(c => !c.merged_into && isOtherRow(c, selfId) && supplierCommentMatches(c, name, memberId))
    .map(c => commentView(c, users))
    .sort((a, b) => commentTime(b) - commentTime(a))
  return { comments: list }
}

// 供应商备注是否属于该供应商（与编辑器一致：有 ID 认 ID，无 ID 才用名称/别名兜底）
function supplierCommentMatches(c, target, memberId) {
  if (!c || c.kind !== 'supplier') return false
  const cid = String(c.member_id || '').trim()
  const mid = String(memberId || '').trim()
  if (cid && mid) return cid === mid
  if (c.target === target || sameSupplierName(c.target, target)) return true
  return Array.isArray(c.aliases) && c.aliases.some(a => a === target || sameSupplierName(a, target))
}

// 商品近 30 天他人每日聚合（与 stats 本地 daily 对齐）
function othersDailyForProduct(snap, offer_id, selfId) {
  const daily = []
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const { views, appears } = snapshotLists(snap)
  const others = views.filter(r => r.offer_id === offer_id && isOtherRow(r, selfId))
  const otherAppears = appears.filter(r => r.offer_id === offer_id && isOtherRow(r, selfId))
  for (let i = 29; i >= 0; i--) {
    const dayStart = today.getTime() - i * DAY
    daily.push({
      view: others.filter(v => v.viewed_at >= dayStart && v.viewed_at < dayStart + DAY).length,
      appear: otherAppears.filter(v => v.appeared_at >= dayStart && v.appeared_at < dayStart + DAY).length,
    })
  }
  return daily
}

// ── 看过的人聚合（box 卡片重叠头像）──
function aggregateProductViewers({ snap, offer_id, self, localViews, includeOthers = true }) {
  const map = new Map()
  const order = []
  const add = (key, info, ts) => {
    if (!key) return
    let item = map.get(key)
    if (!item) {
      item = {
        user_id: info.user_id,
        nickname: info.nickname || '匿名',
        avatar_color: info.avatar_color || '#8a8f99',
        is_self: !!info.is_self,
        view_count: 0,
        last_viewed_at: 0,
      }
      map.set(key, item)
      order.push(key)
    }
    item.view_count++
    if (ts && ts > item.last_viewed_at) item.last_viewed_at = ts
  }
  const selfKey = self?.id ? String(self.id) : 'local'
  if (includeOthers) {
    const { views, users } = snapshotLists(snap)
    for (const r of views) {
      if (r.offer_id !== String(offer_id)) continue
      const uid = String(r.user_id ?? r.token ?? '')
      if (!uid || r.is_self || uid === selfKey) continue
      const u = users[uid] || {}
      add(uid, {
        user_id: r.user_id ?? uid,
        nickname: u.nickname || r.nickname,
        avatar_color: u.avatar_color || r.avatar_color,
      }, r.viewed_at)
    }
  }
  for (const r of localViews) add(selfKey, { user_id: self?.id || 'local', nickname: self?.nickname, avatar_color: self?.avatar_color }, r.viewed_at)
  return order.map(k => map.get(k))
    .sort((a, b) => Number(b.is_self) - Number(a.is_self) || b.last_viewed_at - a.last_viewed_at)
}

// 看过某供应商任意商品的人 + 采集过档案的人（box 卡片底部供应商行右侧重叠头像）
function aggregateSupplierViewers({ snap, supplierName, self, localRecords, localProducts, includeOthers = true }) {
  const map = new Map()
  const order = []
  const add = (key, info, ts) => {
    if (!key) return
    let item = map.get(key)
    if (!item) {
      item = {
        user_id: info.user_id,
        nickname: info.nickname || '匿名',
        avatar_color: info.avatar_color || '#8a8f99',
        is_self: !!info.is_self,
        actions: ['viewed'],
        view_count: 0,
        last_at: 0,
      }
      map.set(key, item)
      order.push(key)
    }
    item.view_count++
    if (ts && ts > item.last_at) item.last_at = ts
  }
  const selfKey = self?.id ? String(self.id) : 'local'
  const offerSupplier = {}
  if (includeOthers) {
    for (const p of Object.values(snap?.products || {})) offerSupplier[p.offer_id] = p.supplier_name || ''
  }
  for (const p of localProducts) if (!offerSupplier[p.offer_id]) offerSupplier[p.offer_id] = p.supplier_name || ''
  const belongs = (offer_id) => {
    const nm = offerSupplier[offer_id]
    return !!nm && (nm === supplierName || sameSupplierName(nm, supplierName))
  }
  if (includeOthers) {
    const { views, users } = snapshotLists(snap)
    for (const r of views) {
      const uid = String(r.user_id ?? r.token ?? '')
      if (!uid || r.is_self || uid === selfKey) continue
      if (!belongs(r.offer_id)) continue
      const u = users[uid] || {}
      add(uid, { user_id: r.user_id ?? uid, nickname: u.nickname || r.nickname, avatar_color: u.avatar_color || r.avatar_color }, r.viewed_at)
    }
    let contrib = snap?.suppliers?.[supplierName]?.contributors || []
    if (!contrib.length && snap?.suppliers) {
      for (const [nm, s] of Object.entries(snap.suppliers)) {
        if (nm === supplierName || sameSupplierName(nm, supplierName)) { contrib = s.contributors || []; break }
      }
    }
    for (const c of contrib) {
      const uid = String(c.user_id)
      if (!uid || c.is_self || uid === selfKey) continue
      add(uid, { user_id: c.user_id, nickname: c.nickname, avatar_color: c.avatar_color }, c.last_at || 0)
      const item = map.get(uid)
      if (item && (c.actions || []).includes('collected') && !item.actions.includes('collected')) item.actions.push('collected')
    }
  }
  for (const r of localRecords) {
    if (!belongs(r.offer_id)) continue
    add(selfKey, { user_id: self?.id || 'local', nickname: self?.nickname, avatar_color: self?.avatar_color }, r.viewed_at)
  }
  return order.map(k => map.get(k))
    .sort((a, b) => Number(b.is_self) - Number(a.is_self) || (b.last_at || 0) - (a.last_at || 0))
}

// 供应商活跃排行：按「看过的商品」聚合到供应商（没看过的供应商不进排行）
// 概览首页与分页接口共用，保证两处口径与排序完全一致
function aggregateSuppliers(products, records, appears) {
  const viewCount = {}, firstView = {}, lastView = {}, appearCount = {}
  for (const r of records) {
    viewCount[r.offer_id] = (viewCount[r.offer_id] || 0) + 1
    if (!firstView[r.offer_id] || r.viewed_at < firstView[r.offer_id]) firstView[r.offer_id] = r.viewed_at
    if (!lastView[r.offer_id] || r.viewed_at > lastView[r.offer_id]) lastView[r.offer_id] = r.viewed_at
  }
  for (const a of appears) appearCount[a.offer_id] = (appearCount[a.offer_id] || 0) + 1
  const supMap = new Map()
  for (const p of products) {
    if (!viewCount[p.offer_id]) continue
    const name = p.supplier_name || '未知供应商'
    let s = supMap.get(name)
    if (!s) {
      s = { name, product_count: 0, view_count: 0, appear_count: 0, first_view_at: null, last_view_at: null }
      supMap.set(name, s)
    }
    s.product_count++
    s.view_count += viewCount[p.offer_id]
    s.appear_count += appearCount[p.offer_id] || 0
    if (!s.first_view_at || firstView[p.offer_id] < s.first_view_at) s.first_view_at = firstView[p.offer_id]
    if (!s.last_view_at || lastView[p.offer_id] > s.last_view_at) s.last_view_at = lastView[p.offer_id]
  }
  return [...supMap.values()].sort((a, b) => b.view_count - a.view_count || b.last_view_at - a.last_view_at)
}

// ── AI 分析辅助：档案摘要 / 取值计数 / 截断 ──
function archiveSummaryOf(supplier) {
  const a = supplier?.archive_info || {}
  const out = {}
  if (a['经营模式']) out.model = String(a['经营模式']).slice(0, 60)
  if (a['交易方式']) out.trade = String(a['交易方式']).slice(0, 60)
  if (a['认证信息']) out.cert = String(a['认证信息']).slice(0, 60)
  if (a['厂房面积']) out.area = String(a['厂房面积']).slice(0, 60)
  if (a['员工人数']) out.employees = String(a['员工人数']).slice(0, 60)
  if (a['主营产品']) out.products = String(a['主营产品']).slice(0, 80)
  if (a['主营行业']) out.industry = String(a['主营行业']).slice(0, 80)
  if (supplier?.year) out.year = String(supplier.year).slice(0, 30)
  return out
}

function topCounts(values, limit = 8) {
  const map = new Map()
  for (const v of values) {
    const k = String(v || '').trim()
    if (!k) continue
    map.set(k, (map.get(k) || 0) + 1)
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }))
}

function clip(text, n) {
  const s = String(text || '')
  return s.length > n ? s.slice(0, n) + '…' : s
}

// 大数组求极值不能用 spread（参数个数有上限，数据一多会栈溢出）
function minOf(values, fallback = null) {
  let m = Infinity
  for (const v of values) if (v < m) m = v
  return m === Infinity ? fallback : m
}
function maxOf(values, fallback = null) {
  let m = -Infinity
  for (const v of values) if (v > m) m = v
  return m === -Infinity ? fallback : m
}

// ── 供应商名称归一 / 兼容匹配 ──
// 客服页抓到的是会话昵称或整段会话头部文本（如「先科金属制品厂 18666603678 (xk0750)」），
// 详情页存的是公司全名（如「江门市新会区会城先科金属制品厂」），只能靠归一后的包含关系对齐。
function normSupplierName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（）()【】\[\]「」《》<>·.,，、\-_/\\|:：;；'"“”‘’]+/g, '')
}

// 去掉尾部的电话/账号等数字串，留下公司名主干
function supplierNameCore(s) {
  return normSupplierName(s)
    .replace(/[a-z0-9０-９]+$/g, '')
    .replace(/(电话|手机|联系|微信|客服|旺旺|地址).*$/, '')
}

function sameSupplierName(a, b) {
  const na = normSupplierName(a)
  const nb = normSupplierName(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const ca = supplierNameCore(a)
  const cb = supplierNameCore(b)
  for (const [x, y] of [[na, nb], [ca, cb], [na, cb], [ca, nb]]) {
    if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true
  }
  return false
}

// ════════════════════════════════════
// 路由表
// ════════════════════════════════════
async function route(path, method, body, query) {
  const user = await me()

  // ── 个人资料 / 存储管理 ──
  if (path === '/api/v1/users' && method === 'GET') {
    return ok([{ id: 1, username: user.nickname, nickname: user.nickname, email: user.email || '', avatar_color: user.avatar_color, role: 'admin', status: 1, created_at: '' }])
  }
  if (path === '/api/v1/users/profile' && method === 'PUT') {
    const patch = {}
    if (body.avatar_color) patch.avatar_color = body.avatar_color
    if (body.username || body.nickname) patch.nickname = body.username || body.nickname
    if (body.email !== undefined) patch.email = body.email
    const p = await saveProfile(patch)
    return ok(p)
  }
  // 账号改了昵称：把本地供应商档案里自己采集的「获取人」(collected_by.name) 一并更新
  if (path === '/api/v1/profile/update-collector-name' && method === 'POST') {
    const id = String(body?.id || '')
    const name = String(body?.name || '').trim()
    if (!id || !name) return ok({ updated: 0 })
    let updated = 0
    const list = await db.all('suppliers')
    for (const s of list) {
      const next = { ...s }
      let changed = false
      for (const k of ['archive_info_meta', 'business_info_meta', 'factory_info_meta', 'address_meta']) {
        let m = next[k]
        if (typeof m === 'string') {
          try { m = JSON.parse(m) } catch { m = null }
        }
        if (m && typeof m === 'object' && String(m?.collected_by?.id ?? '') === id && m.collected_by.name !== name) {
          next[k] = { ...m, collected_by: { ...m.collected_by, name } }
          changed = true
        }
      }
      if (changed) {
        await db.put('suppliers', next)
        updated++
      }
    }
    return ok({ updated })
  }
  if (path === '/api/v1/local/storage' && method === 'GET') {
    const [info, quotaMB] = [await storageInfo(), await getQuotaMB()]
    return ok({ ...info, quotaMB })
  }
  if (path === '/api/v1/local/quota' && method === 'PUT') {
    await setQuotaMB(body.quotaMB)
    return ok({ quotaMB: await getQuotaMB() })
  }
  if (path === '/api/v1/local/cleanup' && method === 'POST') {
    return ok(await cleanupIfNeeded())
  }
  // 按类型清空数据（用户自主抉择）：POST /api/v1/local/clear-store  { store, cascade? }
  if (path === '/api/v1/local/clear-store' && method === 'POST') {
    const { store, cascade } = body || {}
    if (store === 'products') {
      const r = await clearProducts({ withRecords: !!cascade?.records, withComments: !!cascade?.comments })
      await log('POST /api/v1/local/clear-store',
        `清空商品信息 ${r.products} 个${r.records ? `，连带流水 ${r.records} 条` : ''}${r.comments ? `，连带商品笔记 ${r.comments} 条` : ''}`)
    } else if (STORES[store] !== undefined) {
      const n = await clearStore(store)
      await log('POST /api/v1/local/clear-store', `清空「${store}」共 ${n} 条`)
    } else {
      return { code: 400, message: '未知的数据类型: ' + store }
    }
    invalidateAiIndex()
    return ok(await storageInfo())
  }
  // 保留最近 N 天的流水（浏览/出现/操作日志），只删更早的：POST /api/v1/local/prune  { days }
  if (path === '/api/v1/local/prune' && method === 'POST') {
    const days = Math.max(1, parseInt(body.days) || 30)
    const deleted = {}
    for (const s of ['view_records', 'appear_records', 'operation_logs']) {
      deleted[s] = await pruneStore(s, days)
    }
    await log('POST /api/v1/local/prune', `保留最近 ${days} 天流水，清理浏览 ${deleted.view_records}/出现 ${deleted.appear_records}/日志 ${deleted.operation_logs} 条`)
    invalidateAiIndex()
    return ok({ deleted, ...(await storageInfo()) })
  }
  if (path === '/api/v1/local/export' && method === 'POST') {
    return ok(await exportData())
  }
  if (path === '/api/v1/local/import' && method === 'POST') {
    const info = await importData(body.data, body.mode || 'merge')
    invalidateAiIndex()
    return ok(info)
  }

  // ── 商品浏览（win 详情页每次进入调用）──
  // 每次进入都是一条新流水（进→关=一个闭环；刷新/重开各算一次，用户口径 2026-11-14），
  // 停留时长由 /view_records/duration 累加到本次进入的那条上
  if (path === '/api/v1/products/Product_browsing_history' && method === 'POST') {
    const { offer_id, title, main_img_url, supplier_name } = body
    await upsertProduct(offer_id, title, main_img_url, supplier_name)
    const all = await db.all('view_records')
    const mine = all.filter(r => r.offer_id === offer_id).sort((a, b) => b.viewed_at - a.viewed_at)
    const viewed_at = Date.now()
    await db.add('view_records', { offer_id, viewed_at })
    // 同 viewed_at 碎片自愈：工厂店到访与详情页打开并发写（或 SW 重投递）会落几条
    // 同一时间戳的记录——合并成一条（时长求和），保证「一个周期只有一条时长」
    const dups = mine.filter(r => r.viewed_at === viewed_at)
    if (dups.length > 1) {
      const sum = Math.min(dups.reduce((s, r) => s + (r.duration || 0), 0), 86400)
      await db.deleteWhere('view_records', r => r.offer_id === offer_id && r.viewed_at === viewed_at)
      await db.add('view_records', { offer_id, viewed_at, duration: sum })
    }
    invalidateAiIndex()
    const records = (await db.all('view_records')).filter(r => r.offer_id === offer_id)
    const p = await getProfile()
    // 看过的人：自己 + 其他成员（按账号头像/昵称聚合，受「查看别人的浏览」开关控制）
    const [snap, multi, selfId, st] = await Promise.all([
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      getSelfUserId(),
      browser.storage.local.get('serverUser'),
    ])
    const su = st?.serverUser || null
    const self = {
      id: su?.id ?? selfId ?? 'local',
      nickname: su?.nickname || su?.username || p.nickname || '我',
      avatar_color: su?.avatar_color || p.avatar_color,
    }
    const viewers = aggregateProductViewers({
      snap, offer_id, self, localViews: records, includeOthers: multi.showOthersViews !== false,
    }).map(v => ({
      username: v.nickname,
      initial: (v.nickname || '?').charAt(0),
      avatar_color: v.avatar_color,
      count: v.view_count,
      is_self: v.is_self,
    }))
    return ok({
      view_count: records.length,
      viewers,
      viewed_at, // 离开页面时按 (offer_id, viewed_at) 精确回填停留时长
    })
  }

  // ── 详情页停留时长上报（关闭/切走详情页时调用）──
  // duration 为本次页面会话的「增量」（客户端只报未上报过的部分），累加到流水上；
  // 5 分钟合并窗口内的刷新会在同一条流水上持续累加
  if (path === '/api/v1/view_records/duration' && method === 'POST') {
    const { offer_id, viewed_at, duration } = body || {}
    if (!offer_id || !viewed_at || !(duration > 0)) return ok(null)
    // view_records 是自增主键 store，db.all() 的行不带 key——db.put(row) 不带 key 会「插入新行」
    // 而不是更新原行（每次上报多一条流水、浏览次数虚高的元凶）。必须用 getAllWithKeys 拿 key 更新。
    const { keys, rows } = await getAllWithKeys('view_records')
    const hits = []
    rows.forEach((r, i) => {
      if (r.offer_id === offer_id && r.viewed_at === viewed_at) hits.push({ row: r, key: keys[i] })
    })
    if (!hits.length) return ok(null)
    // 同 viewed_at 重复碎片自愈：合并时长成一条（历史 put 缺 key 造成的碎片由此收敛）
    let keep = hits[0]
    if (hits.length > 1) {
      const sum = hits.reduce((s, h) => s + (h.row.duration || 0), 0)
      keep.row.duration = sum
      for (let i = 1; i < hits.length; i++) await db.delete('view_records', hits[i].key)
    }
    keep.row.duration = Math.min((keep.row.duration || 0) + Math.round(duration), 86400)
    await db.put('view_records', keep.row, keep.key)
    invalidateAiIndex()
    return ok({ duration: keep.row.duration })
  }

  // 纠错：清零某条流水的停留时长，并把同 viewed_at 的重复碎片收敛成一条
  //（误计时修正 + 旧版 db.put 缺 key 造成的重复行清理）
  if (path === '/api/v1/view_records/reset_dwell' && method === 'POST') {
    const { offer_id, viewed_at } = body || {}
    if (!offer_id || !viewed_at) return ok(null)
    const { keys, rows } = await getAllWithKeys('view_records')
    const hits = []
    rows.forEach((r, i) => {
      if (r.offer_id === offer_id && r.viewed_at === viewed_at) hits.push({ row: r, key: keys[i] })
    })
    if (!hits.length) return ok(null)
    hits.sort((a, b) => (b.row.duration || 0) - (a.row.duration || 0))
    for (let i = 1; i < hits.length; i++) await db.delete('view_records', hits[i].key)
    hits[0].row.duration = 0
    await db.put('view_records', hits[0].row, hits[0].key)
    invalidateAiIndex()
    return ok({ duration: 0, removed: hits.length - 1 })
  }

  // ── 工厂店卡片页到访（sale.1688.com/factory/card.html）：算看过该供应商 ──
  // 一次调用完成：供应商落库 + 商品补全（标题/图回填）+ 特征商品浏览流水 + 页面商品出现流水
  if (path === '/api/v1/suppliers/visit_records' && method === 'POST') {
    const name = String(body.supplier_name || '').trim()
    if (!name) return ok(null)
    const exist = await db.get('suppliers', name)
    if (!exist) {
      await db.put('suppliers', { name, address: '', brief_address: '', memberId: body.memberId || '', created_at: Date.now() })
    } else if (body.memberId && !exist.memberId) {
      exist.memberId = body.memberId
      await db.put('suppliers', exist)
    }
    for (const p of (body.products || [])) {
      if (!p || !p.offer_id) continue
      await upsertProduct(String(p.offer_id), p.title, p.main_img_url, name)
    }
    const now = Date.now()
    const viewIds = [...new Set((body.view_offer_ids || []).map(String).filter(Boolean))]
    // 特征商品浏览走 5 分钟合并窗口：反复进出工厂店页不刷流水
    // 出现流水不再在这里记：工厂店商品网格由 box 组件挂载时的 batch 语义统一记，避免双计
    const MERGE_WINDOW = 5 * 60 * 1000
    const lastViewTs = {}
    for (const r of await db.all('view_records')) {
      if (!lastViewTs[r.offer_id] || r.viewed_at > lastViewTs[r.offer_id]) lastViewTs[r.offer_id] = r.viewed_at
    }
    let viewed = 0
    for (const oid of viewIds) {
      if (lastViewTs[oid] && now - lastViewTs[oid] < MERGE_WINDOW) continue
      await db.add('view_records', { offer_id: oid, viewed_at: now })
      viewed++
    }
    invalidateAiIndex()
    return ok({ viewed })
  }
  if (path === '/api/v1/products' && method === 'POST') {
    await upsertProduct(body.offer_id, body.title, body.main_img_url, body.supplier_name)
    return ok({ offer_id: body.offer_id })
  }
  if (path === '/api/v1/suppliers' && method === 'POST') {
    const name = String(body.name || '').trim()
    if (!name) return { code: 400, message: 'name 必填' }
    // address=详细地址（店铺页/工厂页/旺旺档案），brief_address=简略地址（详情页所在地区）
    const addr = cleanAddress(body.address)
    const brief = String(body.brief_address || '').trim().slice(0, 120)
    const memberId = String(body.memberId || '').trim()
    const loginId = String(body.loginId || '').trim()
    const businessInfo = body.business_info && typeof body.business_info === 'object' ? body.business_info : null
    const factoryInfo = body.factory_info && typeof body.factory_info === 'object' ? body.factory_info : null
    const bizRegAddr = businessInfo ? cleanAddress(businessInfo['注册地址'] || '') : ''
    // 新地址是旧地址的前缀（如店铺页短地址 vs 工商注册地址）时保留更长更详细的旧地址
    const shouldReplaceAddr = (next, cur) => !!next && next !== cur && !(cur && cur.startsWith(next) && cur.length > next.length)
    // 采集人只在本请求确实写入资料时才解析；同一次请求内复用同一采集人
    let _collector = null
    const getCollector = async () => _collector || (_collector = await resolveCollector())
    const bizMeta = businessInfo
      ? makeCollectMeta(await getCollector(), 'businessinfor', '工商主体资质页自动采集')
      : null
    const facMeta = factoryInfo
      ? makeCollectMeta(await getCollector(), 'factory_card', '1688工厂名片页自动采集')
      : null
    const pageAddrSource = body.address_source || 'detail_page'
    const pageAddrLabel = body.address_source_label || ADDRESS_SOURCE_LABELS[pageAddrSource] || '页面自动采集'
    const exist = await findSupplierForAddress(name, memberId, loginId)
    const wasFactoryIncomplete = exist ? isFactoryInfoIncomplete(exist.factory_info) : false
    if (!exist) {
      await db.put('suppliers', {
        name,
        // 工商注册地址优先作为详细地址，没有工商信息时才用店铺页/档案地址兜底
        address: bizRegAddr || addr,
        brief_address: brief,
        memberId,
        ...(loginId ? { loginIds: [loginId] } : {}),
        ...(businessInfo ? { business_info: businessInfo, business_info_meta: bizMeta } : {}),
        ...(factoryInfo ? { factory_info: factoryInfo, factory_info_meta: facMeta } : {}),
        ...((bizRegAddr || addr) ? {
          address_meta: bizRegAddr
            ? makeCollectMeta(await getCollector(), 'businessinfor', ADDRESS_SOURCE_LABELS.businessinfor)
            : makeCollectMeta(await getCollector(), pageAddrSource, pageAddrLabel),
        } : {}),
        created_at: Date.now(),
      })
      const created = await db.get('suppliers', name)
      if (created && (businessInfo || factoryInfo)) {
        const sc = scoreFactory(created.factory_info || null, created.business_info || null)
        created.factory_score = sc.score
        created.factory_level = sc.level
        created.factory_reasons = sc.reasons
        await db.put('suppliers', created)
      }
    } else {
      let changed = false
      let addrUpdated = false
      if (bizRegAddr) {
        // 已有工商注册地址时直接以工商地址为准，店铺页/档案地址不再覆盖
        if (exist.address !== bizRegAddr) { exist.address = bizRegAddr; changed = true; addrUpdated = true }
      } else if (shouldReplaceAddr(addr, exist.address)) {
        exist.address = addr; changed = true; addrUpdated = true
      }
      if (addrUpdated) {
        exist.address_meta = bizRegAddr
          ? makeCollectMeta(await getCollector(), 'businessinfor', ADDRESS_SOURCE_LABELS.businessinfor)
          : makeCollectMeta(await getCollector(), pageAddrSource, pageAddrLabel)
      }
      if (brief && exist.brief_address !== brief) { exist.brief_address = brief; changed = true }
      if (body.clear_member_id && exist.memberId) {
        delete exist.memberId
        changed = true
      } else if (memberId && !exist.memberId) {
        exist.memberId = memberId
        changed = true
      } else if (!memberId && loginId && exist.memberId) {
        // 详情页只有登录名（没有卖家 b2b memberId）时，清掉旧版误存成买家的 memberId
        delete exist.memberId
        changed = true
      }
      if (loginId && !(exist.loginIds || []).includes(loginId)) {
        exist.loginIds = [...(exist.loginIds || []), loginId]
        changed = true
      }
      if (businessInfo) {
        exist.business_info = { ...(exist.business_info || {}), ...businessInfo }
        exist.business_info_meta = bizMeta
        changed = true
      }
      if (factoryInfo) {
        const prevFactory = exist.factory_info && typeof exist.factory_info === 'object' ? exist.factory_info : null
        // 残缺结果（未登录 1688 只拿到公司名称）不能覆盖已有的完整工厂档案
        if (!(isFactoryInfoIncomplete(factoryInfo) && prevFactory && !isFactoryInfoIncomplete(prevFactory))) {
          exist.factory_info = { ...(prevFactory || {}), ...factoryInfo }
          // 新版采集到完整工厂档案后，清掉旧版误判留下的「非工厂说明」与残缺标记
          if (!isFactoryInfoIncomplete(factoryInfo)) {
            delete exist.factory_info['说明']
            delete exist.factory_info['_incomplete']
          }
          exist.factory_info_meta = facMeta
          changed = true
        }
      }
      if (changed && (businessInfo || factoryInfo)) {
        const sc = scoreFactory(exist.factory_info || null, exist.business_info || null)
        exist.factory_score = sc.score
        exist.factory_level = sc.level
        exist.factory_reasons = sc.reasons
      }
      if (changed) await db.put('suppliers', exist)
    }
    const finalRec = await db.get('suppliers', exist ? exist.name : name)
    return ok({
      name: finalRec?.name || name,
      factory_incomplete: isFactoryInfoIncomplete(finalRec?.factory_info),
      factory_was_incomplete: wasFactoryIncomplete,
    })
  }

  // ── 供应商地图坐标写入（高德解析结果落库；开启共享后随供应商档案同步给团队）──
  if (path === '/api/v1/suppliers/geo' && method === 'POST') {
    const name = String(body.name || '').trim()
    const geo = body.geo
    if (!name || !geo || typeof geo !== 'object') return { code: 400, message: 'name 与 geo 必填' }
    const lng = Number(geo.lng)
    const lat = Number(geo.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { code: 400, message: 'geo 坐标无效' }
    const s = await db.get('suppliers', name)
    if (!s) return ok(null)
    s.geo = {
      lng, lat,
      level: geo.level || '',
      accurate: !!geo.accurate,
      formatted: geo.formatted || '',
      updated_at: Number(geo.updated_at) || Date.now(),
    }
    await db.put('suppliers', s)
    return ok(s.geo)
  }

  // ── 图片上传（内嵌轻羽图床）：已登录走服务器代理（Token 不下发），单机读本机图库配置直传 ──
  if (path === '/api/v1/gallery/upload' && method === 'POST') {
    const payload = {
      filename: String(body?.filename || ''),
      mime: String(body?.mime || ''),
      data_url: String(body?.data_url || ''),
    }
    const cfg = await getRemoteConfig()
    if (cfg.serverAddress && cfg.sessionToken) {
      try {
        const data = await remoteApi('/api/v1/gallery/upload', 'POST', payload)
        return ok(data)
      } catch (e) {
        return { code: e.code || 500, message: e.message || '图片上传失败' }
      }
    }
    const { galleryConfig } = await browser.storage.local.get('galleryConfig')
    try {
      const data = await uploadToGalleryDirect({
        baseUrl: galleryConfig?.base_url,
        token: galleryConfig?.token,
        ...payload,
      })
      return ok(data)
    } catch (e) {
      return { code: 400, message: e.message || '图片上传失败' }
    }
  }

  // ── 卡片批量信息（box）──
  // 语义：requestBatch 只对"本次页面会话首次渲染"的商品发请求，
  // 因此收到请求 = 该商品本次刷出 → 出现次数 +1（与详情页浏览次数分开统计）
  if (path === '/api/v1/products/batch_info' && method === 'POST') {
    const uniqueIds = [...new Set(body.offer_ids || [])]
    // 页面提取的供应商名（offer_id → 名称），在添加记录时与产品一一对应
    const supplierMap = body.supplier_map || {}
    // 出现次数 +1（每个商品一条流水）。刷新类请求（record_appear=false，数据静默更新）不记，
    // 否则同一页面会话反复刷新会把出现次数刷高（双计）
    if (body.record_appear !== false) {
      for (const offer_id of uniqueIds) {
        await db.add('appear_records', { offer_id, appeared_at: Date.now() })
      }
    }
    const [products, records, comments, appears, snap, multi, selfProfile, selfId] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('comments'), db.all('appear_records'),
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      me(),
      getSelfUserId(),
    ])
    const self = { id: selfId || '', nickname: (selfProfile && selfProfile.nickname) || '我', avatar_color: (selfProfile && selfProfile.avatar_color) || '#8a8f99' }
    // 有浏览记录的商品集合（box2 计数依据）
    const viewedOfferIds = new Set(records.map(r => r.offer_id))
    const result = {}
    // 每个请求的商品都返回一条（未浏览过的返回 0），保证卡片一定能匹配到真实数据
    for (const offer_id of uniqueIds) {
      const p = products.find(x => x.offer_id === offer_id)
      const pageSupplierName = typeof supplierMap[offer_id] === 'string' ? supplierMap[offer_id].trim() : ''
      // 建立/补充 产品↔供应商 映射：列表刷出时即落库，无需等点进详情页
      let supplierName = p?.supplier_name || ''
      if (!supplierName && pageSupplierName) {
        supplierName = pageSupplierName
        if (p) {
          await db.put('products', { ...p, supplier_name: pageSupplierName })
        } else {
          await db.put('products', { offer_id, title: '', main_img_url: '', supplier_name: pageSupplierName, created_at: Date.now() })
        }
      }
      const views = records.filter(r => r.offer_id === offer_id)
      const apps = appears.filter(r => r.offer_id === offer_id)
      const cmts = comments.filter(c => c.kind === 'product' && c.target === offer_id)
      // 最近 50 天按天聚合（box1 上下双图数据源：出现 + 浏览，前端按需切片 7/15/20/30/50）
      const timeline = []
      const today = new Date(); today.setHours(0, 0, 0, 0)
      for (let i = 49; i >= 0; i--) {
        const dayStart = today.getTime() - i * DAY
        const label = `${String(new Date(dayStart).getMonth() + 1).padStart(2, '0')}-${String(new Date(dayStart).getDate()).padStart(2, '0')}`
        timeline.push({
          date: label,
          appear: apps.filter(v => v.appeared_at >= dayStart && v.appeared_at < dayStart + DAY).length,
          view: views.filter(v => v.viewed_at >= dayStart && v.viewed_at < dayStart + DAY).length,
          // 当天浏览次数对应的详情页停留总时长（秒），详情页计时已按增量写入 view_records.duration
          dwell: views
            .filter(v => v.viewed_at >= dayStart && v.viewed_at < dayStart + DAY)
            .reduce((s, v) => s + (v.duration || 0), 0),
        })
      }
      // box2：供应商维度 —— 按供应商名精确匹配，该供应商下我浏览过的商品数（去重）
      const supplierViewedCount = supplierName
        ? new Set(products.filter(x => x.supplier_name === supplierName && viewedOfferIds.has(x.offer_id)).map(x => x.offer_id)).size
        : 0

      // 他人数据（受多人查看开关控制）
      const o = multi.showOnListPage ? othersForProduct(snap, offer_id, selfId) : null
      const others = o
        ? {
            appear_count: multi.showOthersViews ? o.appear_count : 0,
            view_count: multi.showOthersViews ? o.view_count : 0,
            comments: multi.showOthersComments ? o.comments : [],
            viewers: aggregateProductViewers({ snap, offer_id, self, localViews: views, includeOthers: multi.showOthersViews }),
          }
        : { appear_count: 0, view_count: 0, comments: [], viewers: [] }
      const supplierViewers = (multi.showOnListPage && supplierName)
        ? aggregateSupplierViewers({
            snap, supplierName, self, localRecords: records, localProducts: products,
            includeOthers: multi.showOthersViews,
          })
        : []

      result[offer_id] = {
        appear_count: apps.length,
        view_count: views.length,
        comment_count: cmts.length,
        i_have_viewed: views.length > 0,
        last_viewed_at: views.length ? maxOf(views.map(v => v.viewed_at)) : null,
        my_views_timeline: timeline,
        supplier_name: supplierName,
        supplier_viewed_count: supplierViewedCount,
        supplier_viewers: supplierViewers,
        others,
      }
    }
    return ok(result)
  }

  // ── 商品列表（管理后台）──
  if (path === '/api/v1/products/mine' && method === 'GET') {
    const pageNum = parseInt(query.page) || 1
    const pageSize = parseInt(query.page_size) || 20
    let products = await db.all('products')
    const [records, comments] = await Promise.all([db.all('view_records'), db.all('comments')])
    const lastView = {}
    for (const r of records) lastView[r.offer_id] = Math.max(lastView[r.offer_id] || 0, r.viewed_at)
    // 只显示我浏览过的商品（对齐原版语义）
    let list = products.filter(p => lastView[p.offer_id])
    let result = list.map(p => {
      const cmts = comments.filter(c => c.kind === 'product' && c.target === p.offer_id)
      return {
        ...p,
        my_comment: (cmts[0] || {}).text || null,
        comment_count: cmts.length,
        view_count: (lastView[p.offer_id] ? records.filter(r => r.offer_id === p.offer_id).length : 0),
      }
    })
    if (query.search && query.search_type === 'title') {
      result = result.filter(p => p.title && p.title.includes(query.search))
    }
    if (query.search && query.search_type === 'comment') {
      result = result.filter(p => cmtsTextHas(p.offer_id, query.search, comments))
    }
    // 按笔记状态筛选：commented=有笔记 / uncommented=仅浏览无笔记
    if (query.comment_status === 'commented') result = result.filter(p => p.comment_count > 0)
    else if (query.comment_status === 'uncommented') result = result.filter(p => p.comment_count === 0)
    if (query.sort_by === 'view_count') {
      result.sort((a, b) => query.sort_order === 'asc' ? a.view_count - b.view_count : b.view_count - a.view_count)
    } else if (query.sort_by === 'comment_count') {
      result.sort((a, b) => query.sort_order === 'asc' ? a.comment_count - b.comment_count : b.comment_count - a.comment_count)
    } else {
      result.sort((a, b) => (lastView[b.offer_id] || 0) - (lastView[a.offer_id] || 0))
    }
    // 概览统计（不受筛选影响，供页面顶部统计卡片使用）
    const statsOverview = {
      total: list.length,
      commented: list.filter(p => comments.some(c => c.kind === 'product' && c.target === p.offer_id)).length,
      total_views: records.length,
    }
    statsOverview.uncommented = statsOverview.total - statsOverview.commented
    const total = result.length
    return ok(result.slice((pageNum - 1) * pageSize, pageNum * pageSize), { total, stats: statsOverview })
  }

  // ── 我的货源：供应商分组 + 组内全部商品（合并页数据源）──  // GET /api/v1/products/grouped
  if (path === '/api/v1/products/grouped' && method === 'GET') {
    const [products, records, comments, appears, suppliersTable, selfId] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('comments'), db.all('appear_records'), db.all('suppliers'), getSelfUserId(),
    ])
    // 浏览计数 / 最近浏览 / 停留总时长（秒）
    const viewCountMap = {}
    const lastView = {}
    const dwellMap = {}
    for (const r of records) {
      viewCountMap[r.offer_id] = (viewCountMap[r.offer_id] || 0) + 1
      lastView[r.offer_id] = Math.max(lastView[r.offer_id] || 0, r.viewed_at)
      if (r.duration) dwellMap[r.offer_id] = (dwellMap[r.offer_id] || 0) + r.duration
    }
    // 出现计数
    const appearCountMap = {}
    for (const a of appears) appearCountMap[a.offer_id] = (appearCountMap[a.offer_id] || 0) + 1
    // 商品评论 / 供应商评论（按 target 归组）
    const productCommentMap = {}
    const supplierCommentMap = {}
    for (const c of comments) {
      if (c.kind === 'product') (productCommentMap[c.target] ||= []).push(c)
      if (c.kind === 'supplier') (supplierCommentMap[c.target] ||= []).push(c)
    }
    // 供应商集合：浏览过的商品所属供应商 ∪ suppliers 表 ∪ 有供应商评论的
    const viewedIds = new Set(records.map(r => r.offer_id))
    const names = new Set()
    for (const p of products) if (p.supplier_name && viewedIds.has(p.offer_id)) names.add(p.supplier_name)
    for (const s of suppliersTable) names.add(s.name)
    for (const name of Object.keys(supplierCommentMap)) names.add(name)
    // 供应商档案（旺旺「档案」落库）：工厂信息与搜索都取自这里
    const supplierByName = new Map(suppliersTable.map(s => [s.name, s]))

    let groups = [...names].filter(Boolean).map(name => {
      const supCmts = (supplierCommentMap[name] || [])
        .slice()
        .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at))
      const prods = products
        .filter(p => p.supplier_name === name && viewedIds.has(p.offer_id))
        .map(p => {
          const cs = productCommentMap[p.offer_id] || []
          return {
            offer_id: p.offer_id,
            title: p.title,
            main_img_url: p.main_img_url,
            view_count: viewCountMap[p.offer_id] || 0,
            appear_count: appearCountMap[p.offer_id] || 0,
            dwell_seconds: dwellMap[p.offer_id] || 0,
            comment_count: cs.length,
            my_comment: cs[0]?.text || null,
            last_viewed_at: lastView[p.offer_id] || null,
          }
        })
      // 组内：有笔记的在前，再按最近浏览降序
      prods.sort((a, b) => Number(b.comment_count > 0) - Number(a.comment_count > 0)
        || (b.last_viewed_at || 0) - (a.last_viewed_at || 0))
      const sup = supplierByName.get(name) || null
      const archiveInfo = cleanArchiveInfo(sup?.archive_info || null)
      const supAddress = cleanAddress(sup?.address || '')
      // 搜索文本：供应商名 + 登录 ID + 年限 + 工厂信息全部字段值
      //           + 工厂备注（供应商评论）+ 商品标题 + 商品备注（商品评论）
      // 页面按 search_blob 做本地过滤，一处覆盖三类来源，且不区分大小写
      const blobParts = [
        name,
        supAddress,
        sup?.brief_address || '',
        ...(sup?.loginIds || []),
        sup?.year || '',
        ...Object.values(archiveInfo || {}),
        ...Object.values(sup?.business_info || {}),
        ...Object.values(sup?.factory_info || {}),
      ]
      for (const c of supCmts) blobParts.push(stripHtml(c.text).slice(0, 1000))
      for (const p of prods) {
        blobParts.push(p.title || '')
        for (const c of (productCommentMap[p.offer_id] || [])) {
          blobParts.push(stripHtml(c.text).slice(0, 1000))
        }
      }
      // 归属：本地有浏览商品/本地备注，或本地采集的档案 → 我的；
      // 仅由远端同步合并进来（_origin=remote，或贡献者里没有自己且本机无任何活动）→ 其他
      let isRemoteOnly = false
      if (sup && prods.length === 0 && supCmts.length === 0) {
        if (sup._origin === 'remote') {
          isRemoteOnly = true
        } else {
          const contribs = Array.isArray(sup.contributors) ? sup.contributors : []
          const selfContrib = selfId && contribs.some(c => String(c.user_id) === String(selfId))
          if (selfId && contribs.length > 0 && !selfContrib) isRemoteOnly = true
        }
      }
      return {
        supplier_name: name,
        origin: isRemoteOnly ? 'other' : 'mine',
        comment_count: supCmts.length,
        supplier_comments: supCmts,
        products: prods,
        product_count: prods.length,
        archive: sup ? {
          memberId: sup.memberId || '',
          address: supAddress,
          brief_address: sup.brief_address || '',
          year: sup.year || '',
          info: archiveInfo,
          business_info: sup.business_info || null,
          business_info_meta: sup.business_info_meta || null,
          factory_info: sup.factory_info || null,
          factory_info_meta: sup.factory_info_meta || null,
          archive_info_meta: sup.archive_info_meta || null,
          address_meta: sup.address_meta || null,
          factory_score: sup.factory_score ?? null,
          factory_level: sup.factory_level || '',
          factory_reasons: sup.factory_reasons || [],
          loginIds: sup.loginIds || [],
          profile_updated_at: sup.profile_updated_at || null,
          geo: sup.geo || null,
          contributors: sup.contributors || [],
        } : null,
        field_count: countFactoryFields(archiveInfo),
        search_blob: joinSearch(blobParts),
        last_activity: Math.max(
          maxOf(prods.map(p => p.last_viewed_at || 0), 0),
          maxOf(supCmts.map(c => new Date(c.updated_at || c.created_at).getTime()), 0)
        ),
      }
    })
    const groupHasNotes = g => g.comment_count > 0 || g.products.some(p => p.comment_count > 0)
    // 组排序：有笔记的在前，再按最近活动降序
    groups.sort((a, b) => Number(groupHasNotes(b)) - Number(groupHasNotes(a)) || b.last_activity - a.last_activity)

    // 搜索：供应商名 / 工厂信息 / 工厂备注 / 商品标题 / 商品备注（统一走 search_blob）
    if (query.search) {
      groups = groups.filter(g => matchSearch(g.search_blob, query.search))
    }

    const stats = {
      total_suppliers: groups.length,
      suppliers_with_notes: groups.filter(groupHasNotes).length,
      total_products: groups.reduce((s, g) => s + g.product_count, 0),
      products_with_notes: groups.reduce((s, g) => s + g.products.filter(p => p.comment_count > 0).length, 0),
      total_views: records.length,
      total_appears: appears.length,
    }
    return ok(groups, { stats })
  }

  // ── 删除商品（连带浏览/出现流水和商品评论）──  // DELETE /api/v1/products/:id
  const mProductDelete = path.match(/^\/api\/v1\/products\/([^/]+)$/)
  if (mProductDelete && method === 'DELETE') {
    const offer_id = decodeURIComponent(mProductDelete[1])
    await purgeProduct(offer_id)
    invalidateAiIndex()
    await log('DELETE /api/v1/products/:id', `删除了商品 ${offer_id} 及其全部数据`)
    return ok(null)
  }

  // ── 删除供应商（连带名下商品全部数据 + 供应商评论 + 旺旺聊天记录）──  // DELETE /api/v1/suppliers/:name
  // name 可能是供应商名，也可能是聊天-only 条目的显示名/登录 ID，三者都要匹配
  const mSupplierDelete = path.match(/^\/api\/v1\/suppliers\/([^/]+)$/)
  if (mSupplierDelete && method === 'DELETE') {
    const name = decodeURIComponent(mSupplierDelete[1])
    const prods = await db.all('products')
    const ids = [...new Set(prods.filter(p => p.supplier_name === name).map(p => p.offer_id))]
    for (const id of ids) await purgeProduct(id)
    const supCmts = (await db.all('comments')).filter(c => c.kind === 'supplier' && c.target === name)
    for (const c of supCmts) await deleteComment(c)
    await db.delete('suppliers', name)
    const chats = await db.deleteWhere('chat_messages',
      m => m.supplier_name === name || m.display_name === name || m.login_id === name)
    invalidateAiIndex()
    await log('DELETE /api/v1/suppliers/:name', `删除了供应商「${name}」及名下 ${ids.length} 个商品、${chats} 条聊天记录`)
    return ok(null)
  }

  // ── 商品数据统计 ──  // GET /api/v1/products/:id/stats
  const mProductStats = path.match(/^\/api\/v1\/products\/([^/]+)\/stats$/)
  if (mProductStats && method === 'GET') {
    const offer_id = decodeURIComponent(mProductStats[1])
    const [products, records, comments, appears, snap, multi, selfId] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('comments'), db.all('appear_records'),
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      getSelfUserId(),
    ])
    const views = records.filter(r => r.offer_id === offer_id)
    const apps = appears.filter(r => r.offer_id === offer_id)
    const cmts = comments.filter(c => c.kind === 'product' && c.target === offer_id)

    // 近 30 天每日聚合（出现 + 浏览）
    const daily = []
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (let i = 29; i >= 0; i--) {
      const dayStart = today.getTime() - i * DAY
      const d = new Date(dayStart)
      daily.push({
        date: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        view: views.filter(v => v.viewed_at >= dayStart && v.viewed_at < dayStart + DAY).length,
        appear: apps.filter(v => v.appeared_at >= dayStart && v.appeared_at < dayStart + DAY).length,
      })
    }

    // 24 小时浏览时段分布
    const hourly = new Array(24).fill(0)
    for (const v of views) hourly[new Date(v.viewed_at).getHours()]++

    const product = products.find(p => p.offer_id === offer_id)
    const supplierName = product?.supplier_name || ''
    const viewedOfferIds = new Set(records.map(r => r.offer_id))
    const supplierViewedCount = supplierName
      ? new Set(products.filter(p => p.supplier_name === supplierName && viewedOfferIds.has(p.offer_id)).map(p => p.offer_id)).size
      : 0
    const dwellTotal = views.reduce((s, v) => s + (v.duration || 0), 0)

    return ok({
      totals: {
        view_count: views.length,
        appear_count: apps.length,
        comment_count: cmts.length,
        dwell_seconds: dwellTotal,
      },
      // 商品基础信息（IM 客服页询价商品卡展示用，本地库可能没有——未浏览过时为空）
      offer_id,
      title: product?.title || '',
      main_img_url: product?.main_img_url || '',
      first_viewed_at: views.length ? minOf(views.map(v => v.viewed_at)) : null,
      last_viewed_at: views.length ? maxOf(views.map(v => v.viewed_at)) : null,
      // 每次浏览的精确时间（降序），供管理页浏览时间线使用
      view_times: views.map(v => v.viewed_at).sort((a, b) => b - a),
      supplier_name: supplierName,
      supplier_viewed_count: supplierViewedCount,
      daily,
      hourly,
      // 他人浏览/出现（近 30 天），未连接或关闭开关时返回 0
      others_totals: multi.showOthersViews
        ? { view_count: othersForProduct(snap, offer_id, selfId).view_count,
            appear_count: othersForProduct(snap, offer_id, selfId).appear_count }
        : { view_count: 0, appear_count: 0 },
      others_daily: multi.showOthersViews
        ? othersDailyForProduct(snap, offer_id, selfId)
        : null,
    })
  }

  // ── 商品浏览时间轴 ──  // GET /api/v1/products/:id/view-timeline
  const mViewTimeline = path.match(/^\/api\/v1\/products\/([^/]+)\/view-timeline$/)
  if (mViewTimeline && method === 'GET') {
    const offer_id = decodeURIComponent(mViewTimeline[1])
    const [records, snap, multi, profile, selfId] = await Promise.all([
      db.all('view_records'),
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      me(),
      getSelfUserId(),
    ])
    // 自己的昵称/头像色：已登录账号优先（改资料后各处一致），单机退回本机资料
    const { serverUser } = await browser.storage.local.get('serverUser')
    const myName = serverUser?.nickname || profile.nickname || '我'
    const myColor = serverUser?.avatar_color || profile.avatar_color || '#8a8f99'

    // 自己的浏览：取本地记录（含停留时长）。
    // 同一 viewed_at = 同一浏览周期（5 分钟合并窗口语义）：聚合为一条、时长求和——
    // 多入口（工厂店到访+详情页打开）并发写会落几条同 viewed_at 碎片，显示上必须只有一条
    const byTs = new Map()
    for (const r of records.filter(r2 => r2.offer_id === offer_id)) {
      byTs.set(r.viewed_at, (byTs.get(r.viewed_at) || 0) + (r.duration || 0))
    }
    const items = [...byTs.entries()]
      .map(([viewed_at, duration]) => ({
        token: selfId || 'local',
        user_id: selfId || 'local',
        nickname: myName,
        avatar_color: myColor,
        viewed_at,
        mine: true,
        duration,
      }))

    // 他人浏览：远程快照中排除自己（避免与本地重复），受 showOthersViews 控制
    if (multi.showOthersViews && snap) {
      const { views, users } = snapshotLists(snap)
      for (const r of views) {
        if (r.offer_id !== offer_id || !isOtherRow(r, selfId)) continue
        const uid = String(r.user_id ?? r.token ?? '')
        const u = users[uid] || {}
        items.push({
          token: uid,
          user_id: r.user_id ?? uid,
          nickname: u.nickname || r.nickname || '匿名',
          avatar_color: u.avatar_color || r.avatar_color || '#8a8f99',
          viewed_at: r.viewed_at,
          mine: false,
        })
      }
    }

    items.sort((a, b) => a.viewed_at - b.viewed_at) // 正序：旧在上、新在下
    // 总停留时长（秒）：本商品全部浏览流水时长合计（仅本地自有记录有 duration）
    const totalDwell = (records.filter(r => r.offer_id === offer_id)).reduce((s, r) => s + (r.duration || 0), 0)

    // 按天聚合（本地时区）：日历热力图用。count 含他人浏览，dwell 仅本地自有记录有时长
    const dailyMap = new Map()
    for (const it of items) {
      const d = new Date(it.viewed_at)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const cur = dailyMap.get(key) || { date: key, count: 0, dwell: 0 }
      cur.count++
      cur.dwell += it.duration || 0
      dailyMap.set(key, cur)
    }
    const daily = [...dailyMap.values()].sort((a, b) => (a.date < b.date ? -1 : 1))

    return ok(items, { total_dwell: totalDwell, view_total: items.length, daily })
  }

  // ── 商品备注：其他成员（自己的备注在编辑框里，不在这里重复显示）──  // GET /api/v1/products/:id/others
  const mProductOthers = path.match(/^\/api\/v1\/products\/([^/]+)\/others$/)
  if (mProductOthers && method === 'GET') {
    const offer_id = decodeURIComponent(mProductOthers[1])
    const [snap, multi, selfId] = await Promise.all([
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      getSelfUserId(),
    ])
    if (!multi.showOthersComments) return ok({ comments: [] })
    return ok(othersForProduct(snap, offer_id, selfId))
  }

  // ── 供应商备注：其他成员 ──  // GET /api/v1/suppliers/others?supplier_name=xx[&member_id=xx]
  if (path === '/api/v1/suppliers/others' && method === 'GET') {
    const [snap, multi, selfId] = await Promise.all([
      db.get('remote_snapshot', 'snapshot'),
      getMultiSettings(),
      getSelfUserId(),
    ])
    if (!multi.showOthersComments) return ok({ comments: [] })
    return ok(othersForSupplier(snap, query.supplier_name || '', selfId, query.member_id || ''))
  }

  // ── 商品评论 ──
  const mProductComments = path.match(/^\/api\/v1\/products\/([^/]+)\/comments$/)
  if (mProductComments && method === 'GET') {
    return ok(await myComments('product', decodeURIComponent(mProductComments[1])))
  }
  if (mProductComments && method === 'POST') {
    const target = decodeURIComponent(mProductComments[1])
    const c = { id: uid(), kind: 'product', target, text: body.text, created_at: new Date().toISOString(), updated_at: null }
    await db.put('comments', c)
    await log('POST ' + path, '添加了商品评论')
    return ok(c)
  }
  const mCommentUpd = path.match(/^\/api\/v1\/products\/comments\/([^/]+)$/)
  if (mCommentUpd && method === 'PUT') {
    const c = await db.get('comments', mCommentUpd[1])
    if (c) { c.text = body.text; c.updated_at = new Date().toISOString(); await db.put('comments', c) }
    return ok(c)
  }
  if (mCommentUpd && method === 'DELETE') {
    await deleteComment(await db.get('comments', mCommentUpd[1]))
    await log('DELETE ' + path, '删除了商品评论')
    return ok(null)
  }

  // 商品评论自动保存：有则更新、无则创建、清空则删除  // PUT /api/v1/products/:id/comments/auto
  const mProductCommentAuto = path.match(/^\/api\/v1\/products\/([^/]+)\/comments\/auto$/)
  if (mProductCommentAuto && method === 'PUT') {
    const target = decodeURIComponent(mProductCommentAuto[1])
    const existing = (await db.all('comments')).find(x => x.kind === 'product' && x.target === target)
    const blank = !hasCommentContent(body.text)
    if (blank && existing) { await deleteComment(existing); broadcastCommentChanged('product', target); return ok(null) }
    if (blank) return ok(null)
    if (existing) {
      existing.text = body.text
      existing.updated_at = new Date().toISOString()
      await db.put('comments', existing)
      broadcastCommentChanged('product', target)
      return ok(existing)
    }
    const c = { id: uid(), kind: 'product', target, text: body.text, created_at: new Date().toISOString(), updated_at: null }
    await db.put('comments', c)
    broadcastCommentChanged('product', target)
    return ok(c)
  }

  // ── 商品标签接口已移除（标签功能下线）──

  // ── 供应商 ──
  if (path === '/api/v1/suppliers/my-suppliers' && method === 'GET') {
    const [products, records, comments, suppliers] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('comments'), db.all('suppliers'),
    ])
    const names = new Set()
    for (const p of products) if (p.supplier_name && records.some(r => r.offer_id === p.offer_id)) names.add(p.supplier_name)
    for (const s of suppliers) names.add(s.name)
    let list = [...names].filter(Boolean).map(name => {
      const myProducts = [...new Set(products.filter(p => p.supplier_name === name).map(p => p.offer_id))]
        .filter(oid => records.some(r => r.offer_id === oid))
      const cmts = supplierCommentHits(comments, name, (suppliers.find(s => s.name === name) || {}).memberId || '')
      const prods = products.filter(p => p.supplier_name === name && myProducts.includes(p.offer_id))
        .sort((a, b) => (lastViewOf(b.offer_id, records)) - (lastViewOf(a.offer_id, records)))
        .slice(0, 20)
        .map(p => ({ offer_id: p.offer_id, title: p.title, main_img_url: p.main_img_url }))
      return { supplier_name: name, comments: cmts, products: prods, comment_count: cmts.length, product_count: myProducts.length }
    })
    const stats = {
      total: list.length,
      commented: list.filter(s => s.comment_count > 0).length,
      totalProducts: list.reduce((sum, s) => sum + s.product_count, 0),
    }
    stats.viewed = stats.total - stats.commented
    if (query.filter === 'commented') list = list.filter(s => s.comment_count > 0)
    else if (query.filter === 'viewed') list = list.filter(s => s.comment_count === 0)
    if (query.search) list = list.filter(s => s.supplier_name.toLowerCase().includes(query.search.toLowerCase()))
    list.sort((a, b) => (a.comment_count > 0 && b.comment_count === 0) ? -1 : (b.comment_count > 0 && a.comment_count === 0) ? 1 : b.product_count - a.product_count)
    const total = list.length
    const pageNum = parseInt(query.page) || 1
    const pageSize = parseInt(query.page_size) || 10
    return ok(list.slice((pageNum - 1) * pageSize, pageNum * pageSize), { total, stats })
  }

  // ── 找工厂页：按工厂名批量读取备注 + 统计 + 近 30 天浏览趋势 ──
  // 工厂卡只能拿到「工厂名」，与详情页的「公司名」可能不是同一个主体：
  // 用卡片代表商品（_topOfferId_）反查 products.supplier_name 当别名，两处才能读到同一条
  if (path === '/api/v1/suppliers/batch_info' && method === 'POST') {
    const names = [...new Set((body.names || []).filter(Boolean).map(n => String(n).trim()))]
    const memberIds = body.memberIds || {}
    const offerIds = body.offerIds || {}
    const [comments, products, records, chats, suppliers] = await Promise.all([
      db.all('comments'), db.all('products'), db.all('view_records'), db.all('chat_messages'), db.all('suppliers'),
    ])
    // memberId → 落库供应商名桥：同一工厂在不同页面拿到的名字可能差一两个字，
    // 统计以落库名为键聚合；凭 memberId 找回 visit_records/详情页用的正式名一起参与匹配
    const nameByMemberId = {}
    for (const s of suppliers) if (s.memberId) nameByMemberId[s.memberId] = s.name
    const viewedOfferIds = new Set(records.map(r => r.offer_id))
    const offerSupplier = {}
    for (const p of products) offerSupplier[p.offer_id] = p.supplier_name || ''
    const day0 = new Date(); day0.setHours(0, 0, 0, 0)
    const startTs = day0.getTime() - 29 * DAY
    const pad = n => String(n).padStart(2, '0')
    const dateLabels = []
    for (let i = 0; i < 30; i++) {
      const d = new Date(startTs + i * DAY)
      dateLabels.push(`${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
    }
    // 近 30 天浏览流水按（供应商名, 日）预聚合 + 全期浏览总次数（商品“次数”）
    const perNameDays = {}
    const perNameViewTotal = {}
    for (const r of records) {
      const nm = offerSupplier[r.offer_id]
      if (!nm) continue
      perNameViewTotal[nm] = (perNameViewTotal[nm] || 0) + 1
      if (!r.viewed_at || r.viewed_at < startTs) continue
      const idx = Math.floor((r.viewed_at - startTs) / DAY)
      if (idx < 0 || idx > 29) continue
      if (!perNameDays[nm]) perNameDays[nm] = new Array(30).fill(0)
      perNameDays[nm][idx]++
    }
    // 商品数量线：按商品「首次浏览日」聚合（每天新看几款），去重口径与 viewed_product_count 一致
    const offerFirstView = {}
    for (const r of records) {
      if (!r.viewed_at) continue
      if (offerFirstView[r.offer_id] === undefined || r.viewed_at < offerFirstView[r.offer_id]) {
        offerFirstView[r.offer_id] = r.viewed_at
      }
    }
    const perNameProdDays = {}
    for (const [oid, ts] of Object.entries(offerFirstView)) {
      const nm = offerSupplier[oid]
      if (!nm || ts < startTs) continue
      const idx = Math.floor((ts - startTs) / DAY)
      if (idx < 0 || idx > 29) continue
      if (!perNameProdDays[nm]) perNameProdDays[nm] = new Array(30).fill(0)
      perNameProdDays[nm][idx]++
    }
    const result = {}
    for (const name of names) {
      const mid = memberIds[name] || ''
      const aliasName = offerSupplier[offerIds[name] || ''] || ''
      const supName = mid ? (nameByMemberId[mid] || '') : ''
      const matchers = [name, aliasName, supName].filter(Boolean)
      let myCmts = supplierCommentHits(comments, name, mid)
      if (!myCmts.length && aliasName) myCmts = supplierCommentHits(comments, aliasName, mid)
      if (!myCmts.length && supName && supName !== name) myCmts = supplierCommentHits(comments, supName, mid)
      const viewedCount = new Set(
        products.filter(p => viewedOfferIds.has(p.offer_id) && matchers.some(m => sameSupplierName(p.supplier_name, m))).map(p => p.offer_id)
      ).size
      // 趋势聚合：先按精确键取，miss 时按相近名扫描（落库名与查询名可能差一两个字）；
      // 命中键去重后再求和，防止 name/aliasName/supName 相近命中同一条导致双计
      const collectKeys = per => {
        const keys = new Set()
        for (const m of matchers) {
          if (per[m]) { keys.add(m); continue }
          for (const k of Object.keys(per)) if (sameSupplierName(k, m)) keys.add(k)
        }
        return keys
      }
      const days = new Array(30).fill(0)
      for (const k of collectKeys(perNameDays)) {
        const d = perNameDays[k]
        for (let i = 0; i < 30; i++) days[i] += d[i]
      }
      const prodDays = new Array(30).fill(0)
      for (const k of collectKeys(perNameProdDays)) {
        const d = perNameProdDays[k]
        for (let i = 0; i < 30; i++) prodDays[i] += d[i]
      }
      // 浏览总次数：对去重后的供应商 key 求和（name 与 aliasName 可能模糊命中同一个，避免重复计数）
      const viewCount = Object.keys(perNameViewTotal).reduce(
        (s, nm) => matchers.some(m => sameSupplierName(nm, m)) ? s + perNameViewTotal[nm] : s, 0)
      const chatHits = chats.filter(c => matchers.some(m => sameSupplierName(c.supplier_name, m) || sameSupplierName(c.display_name, m)))
      // 聊天“次数”＝有消息的天数去重（10/20/23 号各聊过 → 3 次）；趋势取近 30 天逐日条数
      const chatDaySet = new Set()
      const chatDays = new Array(30).fill(0)
      for (const c of chatHits) {
        if (!c.ts) continue
        chatDaySet.add(new Date(c.ts).setHours(0, 0, 0, 0))
        const idx = Math.floor((c.ts - startTs) / DAY)
        if (idx >= 0 && idx <= 29) chatDays[idx]++
      }
      result[name] = {
        my_comments: myCmts,
        comment_count: myCmts.length,
        viewed_product_count: viewedCount,
        view_count: viewCount,
        views_timeline: dateLabels.map((date, i) => ({ date, count: days[i] })),
        chat_count: chatHits.length,
        chat_days: chatDaySet.size,
        chat_timeline: dateLabels.map((date, i) => ({ date, count: chatDays[i] })),
        product_timeline: dateLabels.map((date, i) => ({ date, count: prodDays[i] })),
      }
    }
    return ok(result)
  }

  const mSupComments = path === '/api/v1/suppliers/comments'
  if (mSupComments && method === 'GET') {
    const target = query.supplier_name || ''
    const memberId = query.member_id || ''
    // 找工厂页只能拿到「工厂名」，与详情页的「公司名」可能不同：
    // 用卡片代表商品反查已入库的 supplier_name 再试一次，保证两处读的是同一条
    const repName = await supplierNameByOffer(query.rep_offer || '')
    let list = await myComments('supplier', target, memberId)
    if (!list.length && repName && !sameSupplierName(repName, target)) list = await myComments('supplier', repName, memberId)
    return ok(list)
  }
  if (mSupComments && method === 'POST') {
    const c = { id: uid(), kind: 'supplier', target: body.supplier_name, text: body.text, created_at: new Date().toISOString(), updated_at: null }
    await db.put('comments', c)
    if (!(await db.get('suppliers', body.supplier_name))) {
      await db.put('suppliers', { name: body.supplier_name, address: '', memberId: '', created_at: Date.now() })
    }
    await log('POST ' + path, `给供应商「${body.supplier_name}」添加了评论`)
    return ok(c)
  }
  const mSupCommentId = path.match(/^\/api\/v1\/suppliers\/comments\/([^/]+)$/)
  // 关键：排除 'auto'——否则 PUT /suppliers/comments/auto 会先被 :id 路由截胡
  // （把 'auto' 当评论 id 查不到 → 返回 ok(null)=200），自动保存从未真正落库
  if (mSupCommentId && mSupCommentId[1] !== 'auto' && method === 'PUT') {
    const c = await db.get('comments', mSupCommentId[1])
    if (c) { c.text = body.text; c.updated_at = new Date().toISOString(); await db.put('comments', c) }
    return ok(c)
  }
  if (mSupCommentId && mSupCommentId[1] !== 'auto' && method === 'DELETE') {
    await deleteComment(await db.get('comments', mSupCommentId[1]))
    return ok(null)
  }

  // 供应商评论自动保存：有则更新、无则创建、清空则删除  // PUT /api/v1/suppliers/comments/auto?supplier_name=xx
  const mSupCommentAuto = path === '/api/v1/suppliers/comments/auto'
  if (mSupCommentAuto && method === 'PUT') {
    const target = query.supplier_name || ''
    const memberId = body.member_id || query.member_id || ''
    const repName = await supplierNameByOffer(body.rep_offer || query.rep_offer || '')
    // 找工厂页与详情页共用同一条记录：memberId / 名字相近 / 历史别名
    const hits = supplierCommentHits(await db.all('comments'), target, memberId)
    const blank = !hasCommentContent(body.text)
    if (blank) {
      // 清空：删除属于当前供应商的全部备注（与界面显示的备注列表口径一致）
      for (const c of hits) {
        await deleteComment(c)
      }
      broadcastCommentChanged('supplier', target, memberId)
      return ok(null)
    }
    const existing = hits[0]
    if (existing) {
      // 同一家因两处页面写法不同而存了多条 → 保留最新一条，其余标记合并（读取时忽略）
      for (const c of hits.slice(1)) {
        c.merged_into = existing.id
        await db.put('comments', c)
      }
      existing.text = body.text
      existing.updated_at = new Date().toISOString()
      if (memberId) existing.member_id = memberId
      if (!existing.target && target) existing.target = target
      // 别名一旦连上就永久绑定：以后名字有出入也能命中
      const aliasAdd = [target, repName].filter(n => n && !sameSupplierName(existing.target, n))
      if (aliasAdd.length) {
        const aliases = new Set(existing.aliases || [])
        aliasAdd.forEach(n => aliases.add(n))
        existing.aliases = [...aliases]
      }
      await db.put('comments', existing)
      broadcastCommentChanged('supplier', existing.target, memberId)
      for (const a of (existing.aliases || [])) broadcastCommentChanged('supplier', a, memberId)
      return ok(existing)
    }
    const c = { id: uid(), kind: 'supplier', target, member_id: memberId, text: body.text, created_at: new Date().toISOString(), updated_at: null }
    if (repName && !sameSupplierName(target, repName)) c.aliases = [repName]
    await db.put('comments', c)
    broadcastCommentChanged('supplier', target, memberId)
    if (repName) broadcastCommentChanged('supplier', repName, memberId)
    if (target && !(await db.get('suppliers', target))) {
      await db.put('suppliers', { name: target, address: '', memberId: memberId || '', created_at: Date.now() })
    }
    return ok(c)
  }

  // ── 旺旺客服：loginId ↔ 供应商 绑定（详情页每次浏览时回传，打通 IM 会话与真实店名）──
  // POST /api/v1/suppliers/bind-loginid { login_id, supplier_name }
  if (path === '/api/v1/suppliers/bind-loginid' && method === 'POST') {
    const loginId = String(body.login_id || '').trim()
    const name = String(body.supplier_name || '').trim()
    if (!loginId || !name) return { code: 400, message: 'login_id / supplier_name 必填' }
    const addr = cleanAddress(body.address)
    const brief = String(body.brief_address || '').trim().slice(0, 120)
    const addrSource = body.address_source || 'detail_page'
    const addrLabel = body.address_source_label || ADDRESS_SOURCE_LABELS[addrSource] || '商品详情页自动采集'
    let s = await db.get('suppliers', name)
    if (!s) {
      const meta = addr ? makeCollectMeta(await resolveCollector(), addrSource, addrLabel) : null
      s = {
        name, address: addr, brief_address: brief, memberId: '', loginIds: [loginId], created_at: Date.now(),
        ...(meta ? { address_meta: meta } : {}),
      }
    } else {
      const ids = new Set(s.loginIds || [])
      const patch = { ...s, loginIds: [...ids] }
      if (addr) {
        if (addr !== s.address) patch.address_meta = makeCollectMeta(await resolveCollector(), addrSource, addrLabel)
        patch.address = addr
      }
      if (brief) patch.brief_address = brief
      s = patch
    }
    await db.put('suppliers', s)
    return ok({ name, login_id: loginId })
  }
  // GET /api/v1/suppliers/by-memberid?memberId=b2b-xxx — 按会员 ID 读取供应商（用于判断是否已采集工商信息）
  if (path === '/api/v1/suppliers/by-memberid' && method === 'GET') {
    const memberId = String(query.memberId || '').trim()
    if (!memberId) return ok(null)
    // 云端优先：先查服务器是否已有该供应商档案（别的电脑采集过），有则按块合并写回本地，
    // 这样本机不会重复打开隐藏页采集，展示的「获取人 / 获取时间」也是云端真实首次采集者
    const cloud = await pullCloudSupplier({ memberId, loginId: memberId })
    const list = await db.all('suppliers')
    let s = list.find(x => x.memberId === memberId || (x.loginIds || []).includes(memberId)) || null
    if (!s && cloud) s = await db.get('suppliers', cloud.name) || null
    if (!s) return ok(null)
    return ok({
      name: s.name,
      memberId: s.memberId || '',
      address: cleanAddress(s.address || ''),
      brief_address: s.brief_address || '',
      business_info: s.business_info || null,
      business_info_meta: s.business_info_meta || null,
      factory_info: s.factory_info || null,
      factory_info_meta: s.factory_info_meta || null,
      archive_info_meta: s.archive_info_meta || null,
      address_meta: s.address_meta || null,
      factory_score: s.factory_score ?? null,
      factory_level: s.factory_level || '',
      factory_reasons: s.factory_reasons || [],
    })
  }
  // GET /api/v1/suppliers/by-loginid?login_id=xx
  const mSupByLogin = path === '/api/v1/suppliers/by-loginid'
  if (mSupByLogin && method === 'GET') {
    const loginId = String(query.login_id || '').trim()
    if (!loginId) return ok(null)
    const list = await db.all('suppliers')
    const hit = list.find(s => (s.loginIds || []).includes(loginId))
    return ok(hit ? { name: hit.name } : null)
  }
  // GET /api/v1/suppliers/resolve?name=&login_id= — IM 会话名/旺旺 loginId 反查本地供应商
  // 解决「会话昵称（如 博宸五金制品）」与「详情页公司全名（如 潮州市博宸五金制品有限公司）」不一致
  // 匹配顺序：loginId 精确 → 供应商名精确 → 名称互相包含（模糊）→ 历史聊天已绑定的 supplier_name
  if (path === '/api/v1/suppliers/resolve' && method === 'GET') {
    const rawName = String(query.name || '').trim()
    const loginId = String(query.login_id || '').trim()
    const tCore = supplierNameCore(rawName)
    const list = await db.all('suppliers')

    let best = null
    const take = (s, by, score) => {
      if (!best || score > best.score) best = { name: s.name, matched_by: by, score }
    }

    if (loginId) {
      const hit = list.find(s => (s.loginIds || []).includes(loginId))
      if (hit) take(hit, 'loginid', 100)
    }
    if (!best && rawName) {
      const hit = list.find(s => s.name === rawName)
      if (hit) take(hit, 'name', 90)
    }
    if (!best && rawName) {
      for (const s of list) {
        if (!sameSupplierName(rawName, s.name)) continue
        const c = supplierNameCore(s.name)
        const ratio = tCore && c ? Math.min(tCore.length, c.length) / Math.max(tCore.length, c.length) : 0
        take(s, 'fuzzy', 60 + ratio * 20)
      }
    }
    if (!best && (loginId || rawName)) {
      const chats = await db.all('chat_messages')
      const hitChat = chats.find(m =>
        m.supplier_name &&
        !sameSupplierName(m.supplier_name, rawName) &&
        ((loginId && m.login_id === loginId) ||
          (rawName && sameSupplierName(m.display_name, rawName)) ||
          (rawName && sameSupplierName(m.supplier_name, rawName)))
      )
      if (hitChat) {
        const s = list.find(x => x.name === hitChat.supplier_name)
        if (s) take(s, 'chat', 70)
      }
    }
    return ok(best ? { name: best.name, matched_by: best.matched_by } : null)
  }
  // GET /api/v1/suppliers/profile?name=xx — 读取已保存的供应商档案（客服页信息页 / 后台工厂信息页共用）
  // 档案由客服页自动读取旺旺「档案」Tab 后落库，这里只做读取，不触发抓取
  if (path === '/api/v1/suppliers/profile' && method === 'GET') {
    const name = String(query.name || '').trim()
    if (!name) return ok(null)
    // 云端优先：打开档案前先拉取云端较新的档案块写回本地（云端没有则沿用本地）
    const cloud = await pullCloudSupplier({ name })
    const s = cloud || await db.get('suppliers', name)
    if (!s) return ok(null)
    // 历史脏数据顺手清洗（地址里混入 1688 页脚「技术支持：旺铺管理入口|免责声明|客服中心」等）
    const addr = cleanAddress(s.address || '')
    const info = cleanArchiveInfo(s.archive_info || null)
    if (addr !== (s.address || '') || JSON.stringify(info) !== JSON.stringify(s.archive_info || null)) {
      s.address = addr
      s.archive_info = info
      await db.put('suppliers', s)
    }
    return ok({
      name: s.name,
      memberId: s.memberId || '',
      address: addr,
      brief_address: s.brief_address || '',
      year: s.year || '',
      archive_info: info,
      business_info: s.business_info || null,
      business_info_meta: s.business_info_meta || null,
      factory_info: s.factory_info || null,
      factory_info_meta: s.factory_info_meta || null,
      archive_info_meta: s.archive_info_meta || null,
      address_meta: s.address_meta || null,
      factory_score: s.factory_score ?? null,
      factory_level: s.factory_level || '',
      factory_reasons: s.factory_reasons || [],
      loginIds: s.loginIds || [],
      profile_updated_at: s.profile_updated_at || null,
      field_count: countFactoryFields(info),
    })
  }

  // POST /api/v1/suppliers/profile { login_id, name, year?, info?, remove_loginid? }
  // 旺旺客服「档案」Tab 里的真实店铺信息落库（loginId 绑定 + 基础信息）
  // remove_loginid=true 时从其他供应商的 loginIds 里摘除该 login_id（清理历史污染映射）
  if (path === '/api/v1/suppliers/profile' && method === 'POST') {
    const loginId = String(body.login_id || '').trim()
    const name = String(body.name || '').trim()
    if (!loginId || !name) return { code: 400, message: 'login_id / name 必填' }
    if (body.remove_loginid) {
      const list = await db.all('suppliers')
      for (const s of list) {
        if (s.name !== name && (s.loginIds || []).includes(loginId)) {
          await db.put('suppliers', { ...s, loginIds: s.loginIds.filter(x => x !== loginId) })
        }
      }
      return ok({ name, login_id: loginId, removed: true })
    }
    let s = await db.get('suppliers', name)
    if (!s) {
      s = { name, address: '', brief_address: '', memberId: '', loginIds: [loginId], created_at: Date.now() }
    } else {
      const ids = new Set(s.loginIds || [])
      ids.add(loginId)
      s = { ...s, loginIds: [...ids] }
    }
    let addrUpdated = false
    let addrSource = ''
    if (body.year) s.year = String(body.year).slice(0, 20)
    if (body.info && typeof body.info === 'object') {
      const info = cleanArchiveInfo(body.info)
      s.archive_info = info
      s.archive_info_meta = makeCollectMeta(await resolveCollector(), 'wangwang_archive', ADDRESS_SOURCE_LABELS.wangwang_archive)
      // 档案里若含地址字段（公司地址/工厂地址/经营地址/地址），同步到 suppliers.address
      const addrKey = Object.keys(info).find(k => /地址/.test(k))
      const addrVal = addrKey ? cleanAddress(info[addrKey]) : ''
      if (addrVal && addrVal !== s.address) { s.address = addrVal; addrUpdated = true; addrSource = 'wangwang_archive' }
    }
    if (body.address) {
      const next = cleanAddress(body.address)
      if (next && next !== s.address) { s.address = next; addrUpdated = true; addrSource = body.address_source || 'wangwang_archive' }
    }
    if (addrUpdated) {
      s.address_meta = makeCollectMeta(
        await resolveCollector(),
        addrSource,
        body.address_source_label || ADDRESS_SOURCE_LABELS[addrSource] || '档案/页面自动采集'
      )
    }
    if (body.brief_address) s.brief_address = String(body.brief_address).trim().slice(0, 120)
    s.profile_updated_at = Date.now()
    await db.put('suppliers', s)
    // 摘除其他供应商名下的同名 login_id（防历史污染映射互相抢）
    const list = await db.all('suppliers')
    for (const other of list) {
      if (other.name !== name && (other.loginIds || []).includes(loginId)) {
        await db.put('suppliers', { ...other, loginIds: other.loginIds.filter(x => x !== loginId) })
      }
    }
    return ok({ name, login_id: loginId })
  }

  // ── 旺旺客服：聊天记录（实时采集，永久保存，不参与自动清理）──
  // POST /api/v1/chat/messages { messages: [{ id, conversation_code, login_id, display_name,
  //   supplier_name, sender, nick, time, ts, text, images: [{ url }] }] }
  // 图片在 background（本文件运行处）下载转 dataUrl 后落库，保证永久可看
  const _imgCache = new Map()
  async function fetchImageDataUrl(url) {
    if (_imgCache.has(url)) return _imgCache.get(url)
    let out = null
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 20000)
      const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit' })
      clearTimeout(timer)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const blob = await res.blob()
      if (blob.size > 8 * 1024 * 1024) throw new Error('too large')
      out = await new Promise((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(r.result)
        r.onerror = reject
        r.readAsDataURL(blob)
      })
    } catch { out = null }
    _imgCache.set(url, out)
    return out
  }

  if (path === '/api/v1/chat/messages' && method === 'POST') {
    const incoming = Array.isArray(body.messages) ? body.messages.slice(0, 100) : []
    let saved = 0
    for (const msg of incoming) {
      if (!msg || !msg.id) continue
      const exist = await db.get('chat_messages', msg.id)
      if (exist) {
        // 旧记录补全：链接（链接桥上线前入库的没有）、时间戳（早期解析失败兜底成采集时刻的）
        const needLinks = msg.links && msg.links.length && (!exist.links || !exist.links.length)
        const needTs = msg.ts && exist.ts !== msg.ts
        if (needLinks || needTs) {
          if (needLinks) {
            const images = []
            for (const img of (msg.images || []).slice(0, 9)) {
              const url = typeof img === 'string' ? img : img?.url
              if (!url) continue
              const src = await fetchImageDataUrl(url)
              images.push({ url, src })
            }
            exist.links = msg.links
            exist.images = images.length ? images : exist.images
          }
          if (needTs) {
            exist.ts = msg.ts
            if (msg.time && !exist.time) exist.time = msg.time
          }
          await db.put('chat_messages', exist)
        }
        continue
      }
      // 下载图片（每张独立尝试，失败保留原 url）
      const images = []
      for (const img of (msg.images || []).slice(0, 9)) {
        const url = typeof img === 'string' ? img : img?.url
        if (!url) continue
        const src = await fetchImageDataUrl(url)
        images.push({ url, src })
      }
      const record = {
        id: msg.id,
        conversation_code: msg.conversation_code || '',
        login_id: msg.login_id || '',
        display_name: msg.display_name || '',
        supplier_name: msg.supplier_name || '',
        sender: msg.sender === 'me' ? 'me' : 'them',
        nick: msg.nick || '',
        time: msg.time || '',
        ts: Number(msg.ts) || Date.now(),
        text: String(msg.text || '').slice(0, 2000),
        images,
        links: (msg.links || []).slice(0, 5).map(l => ({ text: String(l.text || '').slice(0, 80), href: String(l.href || '').slice(0, 300), offer_id: String(l.offer_id || '') })),
        saved_at: Date.now(),
      }
      await db.put('chat_messages', record)
      saved++
    }
    if (saved) invalidateAiIndex()
    return ok({ saved })
  }
  // GET /api/v1/chat/messages?login_id=xx&conversation_code=xx&supplier_name=xx&limit=300
  if (path === '/api/v1/chat/messages' && method === 'GET') {
    const all = await db.all('chat_messages')
    let list = all
    if (query.login_id) list = list.filter(r => r.login_id === query.login_id)
    if (query.conversation_code) list = list.filter(r => r.conversation_code === query.conversation_code)
    if (query.supplier_name) list = list.filter(r => r.supplier_name === query.supplier_name)
    list.sort((a, b) => a.ts - b.ts)
    const limit = Math.max(1, parseInt(query.limit) || 300)
    return ok(list.slice(-limit))
  }
  // GET /api/v1/suppliers/viewed-products?name=xx&exclude=offerId — 该供应商下我看过的其他商品
  if (path === '/api/v1/suppliers/viewed-products' && method === 'GET') {
    const name = decodeURIComponent(query.name || '')
    const exclude = String(query.exclude || '')
    if (!name) return ok([])
    const [products, records] = await Promise.all([db.all('products'), db.all('view_records')])
    const viewed = new Map()
    for (const r of records) {
      if (!r.offer_id) continue
      const cur = viewed.get(r.offer_id) || { count: 0, dwell: 0, last: 0 }
      cur.count++
      cur.dwell += (r.duration || 0)
      cur.last = Math.max(cur.last, r.viewed_at || 0)
      viewed.set(r.offer_id, cur)
    }
    const list = products
      .filter(p => p.offer_id !== exclude && viewed.has(p.offer_id) && sameSupplierName(p.supplier_name || '', name))
      .map(p => {
        const v = viewed.get(p.offer_id)
        return {
          offer_id: p.offer_id,
          title: p.title || p.offer_id,
          main_img_url: p.main_img_url || '',
          supplier_name: p.supplier_name || '',
          view_count: v.count,
          dwell_seconds: v.dwell,
          last_viewed_at: v.last,
        }
      })
      .sort((a, b) => b.last_viewed_at - a.last_viewed_at)
    return ok(list)
  }
  // GET /api/v1/suppliers/stats?name=xx — 供应商维度聚合数据（IM 信息页 + 管理后台数据概览）
  if (path === '/api/v1/suppliers/stats' && method === 'GET') {
    const name = decodeURIComponent(query.name || '')
    if (!name) return ok({ totals: { product_count: 0, view_count: 0, appear_count: 0 }, daily: [], timeline: [] })
    const [products, records, appears] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('appear_records'),
    ])
    const offerIds = new Set(products.filter(p => p.supplier_name === name).map(p => p.offer_id))
    const views = records.filter(r => offerIds.has(r.offer_id))
    const apps = appears.filter(r => offerIds.has(r.offer_id))
    const titleOf = {}
    for (const p of products) titleOf[p.offer_id] = p.title
    // 近 30 天按天聚合（浏览 + 出现）
    const daily = []
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (let i = 29; i >= 0; i--) {
      const dayStart = today.getTime() - i * DAY
      const d = new Date(dayStart)
      daily.push({
        date: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        view: views.filter(v => v.viewed_at >= dayStart && v.viewed_at < dayStart + DAY).length,
        appear: apps.filter(v => v.appeared_at >= dayStart && v.appeared_at < dayStart + DAY).length,
      })
    }
    // 浏览时间轴：该供应商所有商品的浏览事件（新→旧，最近 50 条，含停留时长）
    const timeline = views
      .slice()
      .sort((a, b) => b.viewed_at - a.viewed_at)
      .slice(0, 50)
      .map(v => ({ ts: v.viewed_at, offer_id: v.offer_id, title: titleOf[v.offer_id] || v.offer_id, duration: v.duration || 0 }))
    const viewTimes = views.map(v => v.viewed_at)
    // 停留总时长（秒）：该供应商全部商品浏览流水时长合计
    const dwellTotal = views.reduce((s, v) => s + (v.duration || 0), 0)
    // 24 小时浏览时段分布
    const hourly = new Array(24).fill(0)
    for (const v of views) hourly[new Date(v.viewed_at).getHours()]++
    // 热力图：星期 × 小时 浏览次数矩阵（0=周一 … 6=周日）
    const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0))
    for (const v of views) {
      const d = new Date(v.viewed_at)
      const wd = (d.getDay() + 6) % 7
      heatmap[wd][d.getHours()]++
    }
    return ok({
      totals: {
        product_count: offerIds.size,
        view_count: views.length,
        appear_count: apps.length,
        dwell_seconds: dwellTotal,
      },
      first_view_at: viewTimes.length ? minOf(viewTimes) : null,
      last_view_at: viewTimes.length ? maxOf(viewTimes) : null,
      daily,
      hourly,
      heatmap,
      timeline,
    })
  }

  // ── 概览页：全局统计（全部本地流水聚合，单机自足）──  // GET /api/v1/stats/overview
  if (path === '/api/v1/stats/overview' && method === 'GET') {
    const [products, records, appears, comments, chatCount] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('appear_records'), db.all('comments'), db.count('chat_messages'),
    ])
    const productOf = {}
    for (const p of products) productOf[p.offer_id] = p

    // 供应商活跃排行：只看「看过」的商品，按供应商聚合（没看过的供应商不进排行）
    // 首屏只回 50 条，滚到底走 /stats/suppliers 分页，避免供应商多时一次渲染全部
    const suppliersAll = aggregateSuppliers(products, records, appears)
    const viewedProducts = suppliersAll.reduce((n, s) => n + s.product_count, 0)

    // 近 30 天按天聚合（单趟分桶，全量流水下比逐天 filter 快）
    const viewByDay = {}, appearByDay = {}
    for (const r of records) {
      const ds = new Date(r.viewed_at).setHours(0, 0, 0, 0)
      viewByDay[ds] = (viewByDay[ds] || 0) + 1
    }
    for (const a of appears) {
      const ds = new Date(a.appeared_at).setHours(0, 0, 0, 0)
      appearByDay[ds] = (appearByDay[ds] || 0) + 1
    }
    const daily = []
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (let i = 29; i >= 0; i--) {
      const dayStart = today.getTime() - i * DAY
      const d = new Date(dayStart)
      daily.push({
        date: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        view: viewByDay[dayStart] || 0,
        appear: appearByDay[dayStart] || 0,
      })
    }
    // 24 小时浏览时段分布 + 星期×小时热力图（0=周一 … 6=周日）
    const hourly = new Array(24).fill(0)
    const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0))
    for (const r of records) {
      const d = new Date(r.viewed_at)
      hourly[d.getHours()]++
      heatmap[(d.getDay() + 6) % 7][d.getHours()]++
    }
    // 最近浏览时间轴（第一页 50 条，后续页走 /stats/timeline）
    const timeline = records.slice().sort((a, b) => b.viewed_at - a.viewed_at).slice(0, 50)
      .map(r => ({
        ts: r.viewed_at,
        offer_id: r.offer_id,
        title: productOf[r.offer_id]?.title || r.offer_id,
        supplier_name: productOf[r.offer_id]?.supplier_name || '',
      }))
    return ok({
      totals: {
        supplier_count: suppliersAll.length,
        product_count: viewedProducts,
        view_count: records.length,
        appear_count: appears.length,
        comment_count: comments.length,
        chat_count: chatCount,
      },
      suppliers: suppliersAll.slice(0, 50),
      daily,
      hourly,
      heatmap,
      timeline,
    })
  }

  // ── 概览页：供应商排行分页（offset/limit，排序口径与首屏一致）──  // GET /api/v1/stats/suppliers
  if (path === '/api/v1/stats/suppliers' && method === 'GET') {
    const offset = Math.max(parseInt(query.offset) || 0, 0)
    const limit = Math.min(parseInt(query.limit) || 50, 200)
    const [products, records, appears] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('appear_records'),
    ])
    const all = aggregateSuppliers(products, records, appears)
    return ok(all.slice(offset, offset + limit), { total: all.length })
  }

  // ── 概览页：全局浏览时间轴分页（before = 上一页最后一条 ts）──  // GET /api/v1/stats/timeline
  if (path === '/api/v1/stats/timeline' && method === 'GET') {
    const before = parseInt(query.before) || Number.MAX_SAFE_INTEGER
    const limit = Math.min(parseInt(query.limit) || 50, 200)
    const [records, products] = await Promise.all([db.all('view_records'), db.all('products')])
    const productOf = {}
    for (const p of products) productOf[p.offer_id] = p
    const items = records
      .filter(r => r.viewed_at < before)
      .sort((a, b) => b.viewed_at - a.viewed_at)
      .slice(0, limit)
      .map(r => ({
        ts: r.viewed_at,
        offer_id: r.offer_id,
        title: productOf[r.offer_id]?.title || r.offer_id,
        supplier_name: productOf[r.offer_id]?.supplier_name || '',
      }))
    return ok(items)
  }

  // ════════════════════════════════════
  // AI 分析：上下文拼装 + 本地检索（Retrieve）
  // 数据量大时不把全量内容交给模型：供应商级用「本品数据 + 过滤后的近期聊天」，
  // 全局级用「聚合统计 + TopN」，定向问题先本地检索再只送相关片段。
  // ════════════════════════════════════

  // GET /api/v1/ai/context/supplier?name=xx — 单个供应商的分析上下文
  if (path === '/api/v1/ai/context/supplier' && method === 'GET') {
    const name = decodeURIComponent(query.name || '').trim()
    if (!name) return { code: 400, message: 'name 必填' }
    const [products, records, appears, comments, suppliers, chats] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('appear_records'),
      db.all('comments'), db.all('suppliers'), db.all('chat_messages'),
    ])
    const sup = suppliers.find(s => s.name === name)
      || suppliers.find(s => sameSupplierName(s.name, name))
      || null
    // 别名集合：同一供应商可能以公司全名 / 会话昵称 / 整段会话头部文本 / 历史登录 ID 出现
    const aliasNames = new Set([name])
    const loginIds = new Set(sup?.loginIds || [])
    for (const s of suppliers) {
      if (s.name === name || sameSupplierName(s.name, name)) {
        aliasNames.add(s.name)
        for (const id of s.loginIds || []) loginIds.add(id)
      }
    }
    const hitCache = new Map()
    const nameHit = v => {
      if (!v) return false
      if (hitCache.has(v)) return hitCache.get(v)
      let hit = aliasNames.has(v) || loginIds.has(v)
      if (!hit) {
        for (const a of aliasNames) {
          if (sameSupplierName(v, a)) { hit = true; break }
        }
      }
      hitCache.set(v, hit)
      return hit
    }
    const prods = products.filter(p => nameHit(p.supplier_name))
    const offerIds = new Set(prods.map(p => p.offer_id))
    const views = records.filter(r => offerIds.has(r.offer_id))
    const apps = appears.filter(a => offerIds.has(a.offer_id))
    const viewCount = {}, lastView = {}
    for (const r of views) {
      viewCount[r.offer_id] = (viewCount[r.offer_id] || 0) + 1
      lastView[r.offer_id] = Math.max(lastView[r.offer_id] || 0, r.viewed_at)
    }
    const productNotes = new Map()
    const supplierNotes = []
    for (const c of comments) {
      if (c.kind === 'product' && offerIds.has(c.target)) {
        if (!productNotes.has(c.target)) productNotes.set(c.target, [])
        productNotes.get(c.target).push(stripHtml(c.text || ''))
      } else if (c.kind === 'supplier' && nameHit(c.target)) {
        supplierNotes.push(stripHtml(c.text || ''))
      }
    }
    const chatHit = m => nameHit(m.supplier_name) || nameHit(m.display_name) || nameHit(m.login_id)
    let myChats = chats.filter(chatHit)
    // 同一会话的记录可能被挂在不同名称下，命中一条就带上整段会话
    const convCodes = new Set(myChats.map(m => m.conversation_code).filter(Boolean))
    if (convCodes.size) {
      myChats = chats.filter(m => chatHit(m) || (m.conversation_code && convCodes.has(m.conversation_code)))
    }
    const { messages: keptChats, stats: noise } = filterChatForAi(myChats, { maxMessages: 300, maxChars: 12000 })
    const productList = prods
      .map(p => ({
        offer_id: p.offer_id,
        title: clip(p.title, 100),
        view_count: viewCount[p.offer_id] || 0,
        last_viewed_at: lastView[p.offer_id] || null,
        note: clip((productNotes.get(p.offer_id) || [])[0] || '', 300),
      }))
      .sort((a, b) => b.view_count - a.view_count || (b.last_viewed_at || 0) - (a.last_viewed_at || 0))
      .slice(0, 40)
    const chatTs = myChats.map(m => m.ts).filter(Boolean)
    return ok({
      name,
      archive: archiveSummaryOf(sup),
      login_ids: [...loginIds],
      totals: {
        product_count: prods.length,
        view_count: views.length,
        appear_count: apps.length,
        comment_count: supplierNotes.length,
        chat_count: myChats.length,
        chat_kept: keptChats.length,
        chat_filtered: noise.filtered,
        first_view_at: views.length ? minOf(views.map(v => v.viewed_at)) : null,
        last_view_at: views.length ? maxOf(views.map(v => v.viewed_at)) : null,
        first_chat_at: chatTs.length ? minOf(chatTs) : null,
        last_chat_at: chatTs.length ? maxOf(chatTs) : null,
      },
      products: productList,
      notes: supplierNotes.slice(0, 10).map(t => clip(t.replace(/\s+/g, ' '), 300)),
      transcript: formatChatTranscript(keptChats, '供应商'),
      noise,
      truncated: {
        products: prods.length > productList.length,
        chats: myChats.length - noise.filtered > keptChats.length,
      },
    })
  }

  // GET /api/v1/ai/context/overview — 全局分析上下文（聚合 + TopN，规模恒定）
  if (path === '/api/v1/ai/context/overview' && method === 'GET') {
    const [products, records, appears, comments, chats, suppliers] = await Promise.all([
      db.all('products'), db.all('view_records'), db.all('appear_records'),
      db.all('comments'), db.all('chat_messages'), db.all('suppliers'),
    ])
    const supByName = new Map(suppliers.map(s => [s.name, s]))
    const suppliersAll = aggregateSuppliers(products, records, appears)
    const supplierNoteCount = {}
    for (const c of comments) {
      if (c.kind === 'supplier' && c.target) supplierNoteCount[c.target] = (supplierNoteCount[c.target] || 0) + 1
    }

    // 聊天按供应商归组：统计噪音过滤前后的条数
    const chatGroups = new Map()
    for (const m of chats) {
      const key = m.supplier_name || m.display_name || m.login_id || '未知'
      if (!chatGroups.has(key)) chatGroups.set(key, [])
      chatGroups.get(key).push(m)
    }
    const noiseTotals = { total: chats.length, kept: 0, filtered: 0, system: 0, auto: 0, greeting: 0, short: 0, duplicate: 0, empty: 0 }
    const chatSuppliers = []
    for (const [key, list] of chatGroups) {
      const { stats } = classifyChat(list)
      for (const k of Object.keys(noiseTotals)) if (k !== 'total' && k !== 'kept' && k !== 'filtered') noiseTotals[k] += stats[k] || 0
      noiseTotals.kept += stats.kept
      noiseTotals.filtered += stats.filtered
      chatSuppliers.push({
        name: key,
        count: list.length,
        kept: stats.kept,
        filtered: stats.filtered,
        last_ts: maxOf(list.map(m => m.ts || 0), 0),
      })
    }
    chatSuppliers.sort((a, b) => b.last_ts - a.last_ts)

    // 商品浏览排行
    const viewOf = {}
    for (const r of records) viewOf[r.offer_id] = (viewOf[r.offer_id] || 0) + 1
    const topProducts = products
      .filter(p => viewOf[p.offer_id])
      .sort((a, b) => (viewOf[b.offer_id] || 0) - (viewOf[a.offer_id] || 0))
      .slice(0, 25)
      .map(p => ({ title: clip(p.title, 80), supplier_name: p.supplier_name || '', view_count: viewOf[p.offer_id] || 0 }))

    // 近 30 天趋势 + 24 小时分布
    const viewByDay = {}, appearByDay = {}
    for (const r of records) {
      const ds = new Date(r.viewed_at).setHours(0, 0, 0, 0)
      viewByDay[ds] = (viewByDay[ds] || 0) + 1
    }
    for (const a of appears) {
      const ds = new Date(a.appeared_at).setHours(0, 0, 0, 0)
      appearByDay[ds] = (appearByDay[ds] || 0) + 1
    }
    const daily = []
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (let i = 29; i >= 0; i--) {
      const dayStart = today.getTime() - i * DAY
      const d = new Date(dayStart)
      daily.push({
        date: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        view: viewByDay[dayStart] || 0,
        appear: appearByDay[dayStart] || 0,
      })
    }
    const hourly = new Array(24).fill(0)
    for (const r of records) hourly[new Date(r.viewed_at).getHours()]++

    // 档案字段分布（经营模式 / 交易方式 / 认证信息）
    const fieldValues = k => suppliers.map(s => s.archive_info?.[k]).filter(Boolean)
    const distributions = {
      model: topCounts(fieldValues('经营模式')),
      trade: topCounts(fieldValues('交易方式')),
      cert: topCounts(fieldValues('认证信息')),
    }

    const topSuppliers = suppliersAll.slice(0, 25).map(s => ({
      name: s.name,
      product_count: s.product_count,
      view_count: s.view_count,
      appear_count: s.appear_count,
      note_count: supplierNoteCount[s.name] || 0,
      last_view_at: s.last_view_at,
      archive: archiveSummaryOf(supByName.get(s.name)),
      chat: (() => {
        const c = chatSuppliers.find(x => x.name === s.name)
        return c ? { count: c.count, kept: c.kept, last_ts: c.last_ts } : null
      })(),
    }))

    return ok({
      totals: {
        supplier_count: suppliersAll.length,
        supplier_profile_count: suppliers.length,
        product_count: products.length,
        viewed_product_count: suppliersAll.reduce((n, s) => n + s.product_count, 0),
        view_count: records.length,
        appear_count: appears.length,
        note_count: comments.length,
        chat_count: chats.length,
        chat_supplier_count: chatGroups.size,
      },
      chat_noise: noiseTotals,
      suppliers: topSuppliers,
      chat_suppliers: chatSuppliers.slice(0, 20).map(c => ({ ...c })),
      products: topProducts,
      daily,
      hourly,
      distributions,
      scope: {
        suppliers_included: topSuppliers.length,
        suppliers_total: suppliersAll.length,
        products_included: topProducts.length,
        products_total: products.filter(p => viewOf[p.offer_id]).length,
        chats_included: Math.min(noiseTotals.kept, 12000),
        chats_total: chats.length,
      },
    })
  }

  // POST /api/v1/ai/retrieve { question, limit } — 本地检索相关供应商（不调用外部 AI）
  if (path === '/api/v1/ai/retrieve' && method === 'POST') {
    const question = String(body.question || '').trim()
    if (!question) return { code: 400, message: 'question 必填' }
    const limit = Math.max(1, Math.min(parseInt(body.limit) || 6, 12))
    const { hits, indexed } = await retrieveSuppliers(question, limit)
    return ok({ question, hits, indexed })
  }

  // POST /api/v1/chat/rekey { login_id, supplier_name } — 供应商解析成功后，把该登录 ID
  // 下历史聊天记录的 supplier_name 从显示名兜底改挂为真实供应商名
  if (path === '/api/v1/chat/rekey' && method === 'POST') {
    const loginId = String(body.login_id || '').trim()
    const name = String(body.supplier_name || '').trim()
    if (!loginId || !name) return { code: 400, message: 'login_id / supplier_name 必填' }
    const { rows } = await getAllWithKeys('chat_messages')
    let n = 0
    for (const row of rows) {
      if (row.login_id === loginId && row.supplier_name !== name) {
        // chat_messages 是 keyPath='id' 的内联主键 store，put 只传值（key 在值里）
        await db.put('chat_messages', { ...row, supplier_name: name })
        n++
      }
    }
    if (n) await log('POST /api/v1/chat/rekey', `把 ${loginId} 的 ${n} 条聊天记录改挂到「${name}」名下`)
    if (n) invalidateAiIndex()
    return ok({ updated: n })
  }

  // POST /api/v1/chat/repair-ts — 一次性修复存量记录的时间戳（time 字符串重新解析，
  // 替换掉当年解析失败兜底成 Date.now() 的假时间），供管理后台调用
  if (path === '/api/v1/chat/repair-ts' && method === 'POST') {
    const { rows } = await getAllWithKeys('chat_messages')
    let fixed = 0
    for (const row of rows) {
      const parsed = row.time ? new Date(String(row.time).replace(' ', 'T')).getTime() : NaN
      if (Number.isFinite(parsed) && parsed > 0 && parsed !== row.ts) {
        await db.put('chat_messages', { ...row, ts: parsed })
        fixed++
      }
    }
    await log('POST /api/v1/chat/repair-ts', `修复了 ${fixed} 条聊天记录的时间戳`)
    if (fixed) invalidateAiIndex()
    return ok({ fixed })
  }

  // POST /api/v1/chat/delete { supplier_name? | conversation_code? | login_id? } — 管理后台按供应商/会话删除
  if (path === '/api/v1/chat/delete' && method === 'POST') {
    let n = 0
    if (body.supplier_name) {
      n += await db.deleteWhere('chat_messages', r => r.supplier_name === body.supplier_name)
      await log('POST /api/v1/chat/delete', `删除了「${body.supplier_name}」的聊天记录 ${n} 条`)
    } else if (body.conversation_code) {
      n += await db.deleteWhere('chat_messages', r => r.conversation_code === body.conversation_code)
      await log('POST /api/v1/chat/delete', `删除了会话 ${body.conversation_code.slice(0, 30)} 的聊天记录 ${n} 条`)
    } else if (body.login_id) {
      n += await db.deleteWhere('chat_messages', r => r.login_id === body.login_id)
      await log('POST /api/v1/chat/delete', `删除了 ${body.login_id} 的聊天记录 ${n} 条`)
    } else {
      return { code: 400, message: '需指定 supplier_name / conversation_code / login_id 之一' }
    }
    if (n) invalidateAiIndex()
    return ok({ deleted: n })
  }
  // GET /api/v1/chat/conversations —— 管理后台「聊天记录」页数据源
  if (path === '/api/v1/chat/conversations' && method === 'GET') {
    const all = await db.all('chat_messages')
    const map = new Map()
    for (const r of all) {
      const g = map.get(r.conversation_code) || {
        conversation_code: r.conversation_code,
        login_id: r.login_id,
        display_name: r.display_name,
        supplier_name: r.supplier_name,
        count: 0, image_count: 0, bytes: 0, first_ts: r.ts, last_ts: r.ts,
      }
      g.count++
      g.image_count += (r.images || []).length
      g.bytes += JSON.stringify(r).length
      g.first_ts = Math.min(g.first_ts, r.ts)
      g.last_ts = Math.max(g.last_ts, r.ts)
      if (!g.supplier_name && r.supplier_name) g.supplier_name = r.supplier_name
      map.set(r.conversation_code, g)
    }
    const conversations = [...map.values()].sort((a, b) => b.last_ts - a.last_ts)
    // 按供应商聚合（管理后台左栏：供应商名称 + 单个占用 + 删除）
    const smap = new Map()
    for (const r of all) {
      const key = r.supplier_name || r.display_name || r.login_id || '未知'
      const g = smap.get(key) || { key, supplier_name: r.supplier_name || '', display_name: r.display_name || '', login_id: r.login_id || '', count: 0, image_count: 0, bytes: 0, first_ts: r.ts, last_ts: r.ts }
      g.count++
      g.image_count += (r.images || []).length
      g.bytes += JSON.stringify(r).length
      g.first_ts = Math.min(g.first_ts, r.ts)
      g.last_ts = Math.max(g.last_ts, r.ts)
      if (!g.supplier_name && r.supplier_name) g.supplier_name = r.supplier_name
      smap.set(key, g)
    }
    const suppliers = [...smap.values()].sort((a, b) => b.last_ts - a.last_ts)
    const stats = {
      conversations: conversations.length,
      suppliers: suppliers.length,
      messages: all.length,
      images: conversations.reduce((s, c) => s + c.image_count, 0),
      bytes: conversations.reduce((s, c) => s + c.bytes, 0),
    }
    return ok(conversations, { stats, suppliers })
  }

  // ── 供应商标签接口已移除（标签功能下线）──

  // ── 更新日志 ──
  if (path === '/api/v1/updates' && method === 'GET') {
    // 先尝试拉取远程更新日志（6 小时节流，3 秒超时，失败静默用缓存/内置）
    try { await refreshBuiltinUpdatesFromRemote() } catch (e) { console.warn('[updates] 远程更新日志检查失败:', e.message) }
    const list = await db.all('updates')
    // 合并内置公告：用户已发布同版本号时内置版不重复展示
    const userVersions = new Set(list.map(u => u.version))
    const builtin = (await loadBuiltinUpdates()).filter(u => !userVersions.has(u.version))
    return ok([...list, ...builtin].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)))
  }
  if (path === '/api/v1/updates' && method === 'POST') {
    const p = await me()
    const u = {
      id: uid(), version: body.version, title: body.title, content: body.content, status: body.status || 'draft',
      created_by: p.nickname, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }
    await db.put('updates', u)
    return ok({ id: u.id })
  }
  const mUpdate = path.match(/^\/api\/v1\/updates\/([^/]+)$/)
  if (mUpdate && method === 'PUT') {
    const u = await db.get('updates', mUpdate[1])
    if (!u) return { code: 404, message: '不存在' }
    const p = await me()
    Object.assign(u, body, { updated_by: p.nickname, updated_at: new Date().toISOString() })
    await db.put('updates', u)
    return ok(u)
  }
  if (mUpdate && method === 'DELETE') {
    await db.delete('updates', mUpdate[1])
    return ok(null)
  }

  // ── 操作日志 ──
  if (path === '/api/v1/operations/logs' && method === 'GET') {
    const list = (await db.all('operation_logs')).sort((a, b) => b.created_at - a.created_at)
    const total = list.length
    const pageNum = parseInt(query.page) || 1
    const pageSize = parseInt(query.page_size) || 20
    const page = list.slice((pageNum - 1) * pageSize, pageNum * pageSize)
      .map(l => ({ ...l, username: '我', created_at: new Date(l.created_at).toLocaleString('zh-CN', { hour12: false }) }))
    return ok(page, { total })
  }

  return { code: 404, message: '本地接口未实现: ' + method + ' ' + path }
}

function lastViewOf(offer_id, records) {
  let t = 0
  for (const r of records) if (r.offer_id === offer_id && r.viewed_at > t) t = r.viewed_at
  return t
}

function cmtsTextHas(offer_id, search, comments) {
  return comments.some(c => c.kind === 'product' && c.target === offer_id && c.text && c.text.includes(search))
}

// 评论内容是否为空（纯文本为空且不含图片）
function hasCommentContent(html) {
  if (!html) return false
  const text = String(html).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
  return !!text || /<img[^>]+src=/.test(html)
}

/**
 * 统一入口：解析 path 上的 query，分发给路由
 * 返回与原后端一致的结构 { code, data, ... }
 */
export async function handle(pathWithQuery, method = 'GET', body = undefined) {
  const [path, qs] = pathWithQuery.split('?')
  const query = {}
  if (qs) for (const [k, v] of new URLSearchParams(qs)) query[k] = v
  try {
    return await route(path, method.toUpperCase(), body, query)
  } catch (e) {
    console.error('[localapi]', method, path, e)
    return { code: 500, message: '本地数据操作失败: ' + (e && e.message), error: e && e.message }
  }
}
