// remoteClient.js — 多人共享同步层（账号登录 + rev 增量同步）
// 配置存 browser.storage.local：
//   serverAddress  服务器地址（空 = 单机模式）
//   sessionToken   登录会话令牌（账号密码登录，支持多设备同时登录）
//   serverUser     { id, username, nickname, avatar_color, is_admin }
//   deviceId       本机设备标识（多设备流水去重键）
//   shareEnabled   总开关：是否上传我的数据
//   shareUpload    { [类别]: boolean } 每类数据「上传给别人」
//   shareView      { [类别]: boolean } 每类数据「查看别人」
//   syncMode       'auto' = 按间隔自动同步 | 'manual' = 仅手动同步
//   syncInterval   自动同步间隔（分钟）：1 / 3 / 5 / 10 / 15
//   syncState      { rev, flow_view_last_key, flow_appear_last_key, last_push_at, last_pull_at, last_error }
import { db, getAllWithKeys, getProfile, saveProfile } from './localdb.js'
import { mergeSupplierLocal } from './supplierLocalMerge.js'

export const SYNC_INTERVALS = [1, 3, 5, 10, 15]

// 可共享数据类别：上传 / 查看各有一个独立开关
export const SHARE_CATEGORIES = [
  { key: 'products', label: '商品信息', desc: '商品标题、主图、所属供应商', uploadDefault: true, viewDefault: true },
  { key: 'comments', label: '商品 / 供应商备注', desc: '我对商品和供应商写的备注', uploadDefault: true, viewDefault: true },
  { key: 'flow', label: '浏览 / 出现流水', desc: '浏览记录、出现次数与详情页停留时长', uploadDefault: true, viewDefault: true },
  { key: 'suppliers', label: '供应商档案', desc: '地址、工商信息、工厂名片、评分与地图位置', uploadDefault: true, viewDefault: true },
  { key: 'quotes', label: '快捷话术', desc: '客服页快捷话术库', uploadDefault: true, viewDefault: true },
  { key: 'chat', label: '旺旺聊天记录', desc: '只同步文字与图片链接，不含图片本体', uploadDefault: false, viewDefault: true },
  { key: 'ai', label: 'AI 对话记录', desc: '与 AI 的问答记录', uploadDefault: false, viewDefault: true },
]

export const DEFAULT_SHARE_UPLOAD = Object.fromEntries(SHARE_CATEGORIES.map(c => [c.key, c.uploadDefault]))
export const DEFAULT_SHARE_VIEW = Object.fromEntries(SHARE_CATEGORIES.map(c => [c.key, c.viewDefault]))

const DEFAULT_SYNC_STATE = {
  rev: 0,
  flow_view_last_key: 0,
  flow_appear_last_key: 0,
  last_push_at: 0,
  last_pull_at: 0,
  last_error: '',
}
const DAY = 86400000
const FLOW_KEEP_DAYS = 60          // 本地快照保留的流水天数
const PULL_TYPES = 'products,comments,suppliers,quotes,updates,chat_messages,ai_chats,view_records,appear_records'
const TOMBSTONE_KEY = '__syncTombstones'   // 本地删除墓碑（评论等无物理删除通知，需要显式上传 deleted）

function normalizeAddress(addr) {
  return String(addr || '').trim().replace(/\/+$/, '')
}

export async function getRemoteConfig() {
  const s = await browser.storage.local.get([
    'serverAddress', 'sessionToken', 'serverUser', 'deviceId',
    'shareEnabled', 'shareUpload', 'shareView', 'syncMode', 'syncInterval', 'syncState',
  ])
  return {
    serverAddress: normalizeAddress(s.serverAddress),
    sessionToken: s.sessionToken || '',
    user: s.serverUser || null,
    deviceId: s.deviceId || '',
    shareEnabled: s.shareEnabled === true,
    shareUpload: { ...DEFAULT_SHARE_UPLOAD, ...(s.shareUpload || {}) },
    shareView: { ...DEFAULT_SHARE_VIEW, ...(s.shareView || {}) },
    syncMode: s.syncMode === 'manual' ? 'manual' : 'auto',
    syncInterval: SYNC_INTERVALS.includes(s.syncInterval) ? s.syncInterval : 5,
    syncState: { ...DEFAULT_SYNC_STATE, ...(s.syncState || {}) },
  }
}

export async function saveRemoteConfig(patch) {
  await browser.storage.local.set(patch)
}

// 当前已登录的账号用户（未登录返回 null）
export async function getRemoteUser() {
  const { serverUser, sessionToken } = await browser.storage.local.get(['serverUser', 'sessionToken'])
  if (!serverUser || !sessionToken) return null
  return serverUser
}

export async function ensureDeviceId() {
  const { deviceId } = await browser.storage.local.get('deviceId')
  if (deviceId) return deviceId
  const next = crypto.randomUUID()
  await browser.storage.local.set({ deviceId: next })
  return next
}

async function request(cfg, path, method = 'GET', body = null) {
  const headers = { 'Content-Type': 'application/json' }
  if (cfg.sessionToken) headers['x-session-token'] = cfg.sessionToken
  let res
  try {
    res = await fetch(cfg.serverAddress + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (e) {
    throw new Error('无法连接服务器，请检查地址与网络')
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.code !== 200) {
    const err = new Error(json.message || `服务器响应 ${res.status}`)
    err.code = json.code || res.status
    throw err
  }
  return json.data
}

// 测试服务器是否在线（健康检查）
export async function testConnection(address) {
  const url = normalizeAddress(address)
  if (!/^https?:\/\/\S+/.test(url)) throw new Error('请填写 http:// 或 https:// 开头的完整地址（含端口）')
  let res
  try {
    res = await fetch(url + '/')
  } catch (e) {
    throw new Error('无法连接服务器，请检查地址与网络')
  }
  const json = await res.json().catch(() => null)
  if (!json || json.code !== 200) throw new Error('不是有效的 ALOCS 服务器，请检查地址')
  return json.data
}

async function applyLogin(serverAddress, data) {
  const user = data.user || {}
  const prev = await browser.storage.local.get('shareEnabled')
  await browser.storage.local.set({
    serverAddress,
    sessionToken: data.token || '',
    serverUser: user,
    nickname: user.nickname || user.username || '',
    // 首次登录默认开启「共享我的数据」：登录后本机已有数据归属当前账号并上传（可稍后手动关闭）
    shareEnabled: prev.shareEnabled === undefined ? true : !!prev.shareEnabled,
  })
  const patch = {}
  if (user.nickname) patch.nickname = user.nickname
  if (user.avatar_color) patch.avatar_color = user.avatar_color
  if (Object.keys(patch).length) await saveProfile(patch).catch(() => {})
}

// 注册账号并登录（头像颜色沿用本机资料设置）
export async function registerAccount({ address, username, password, nickname }) {
  const serverAddress = normalizeAddress(address)
  const name = String(username || '').trim()
  if (!name) throw new Error('请填写账号')
  if (String(password || '').length < 4) throw new Error('密码至少 4 位')
  await testConnection(serverAddress)
  const deviceId = await ensureDeviceId()
  const profile = await getProfile()
  const data = await request({ serverAddress, sessionToken: '' }, '/api/v1/auth/register', 'POST', {
    username: name,
    password,
    nickname: String(nickname || '').trim() || name,
    avatar_color: profile.avatar_color || '#8a8f99',
    device_id: deviceId,
  })
  await applyLogin(serverAddress, data)
  return data.user
}

// 账号密码登录（同一账号可在多台设备登录）
export async function loginAccount({ address, username, password }) {
  const serverAddress = normalizeAddress(address)
  if (!String(username || '').trim() || !String(password || '')) throw new Error('请填写账号和密码')
  await testConnection(serverAddress)
  const deviceId = await ensureDeviceId()
  const data = await request({ serverAddress, sessionToken: '' }, '/api/v1/auth/login', 'POST', {
    username: String(username).trim(),
    password,
    device_id: deviceId,
  })
  await applyLogin(serverAddress, data)
  return data.user
}

// 刷新当前账号信息（含 is_admin）
export async function refreshMe() {
  const cfg = await getRemoteConfig()
  if (!cfg.serverAddress || !cfg.sessionToken) return null
  const user = await request(cfg, '/api/v1/auth/me')
  await browser.storage.local.set({ serverUser: user })
  return user
}

// 退出登录（保留服务器地址，本机数据与快照保留）
export async function logoutAccount() {
  const cfg = await getRemoteConfig()
  if (cfg.serverAddress && cfg.sessionToken) {
    try { await request(cfg, '/api/v1/auth/logout', 'POST') } catch {}
  }
  await browser.storage.local.remove(['sessionToken', 'serverUser'])
}

// 断开连接：回到单机模式，清除远程快照（本地数据保留）
export async function disconnect() {
  await logoutAccount()
  await browser.storage.local.remove(['serverAddress', 'shareEnabled', 'syncState', 'serverUser', TOMBSTONE_KEY])
  await db.delete('remote_snapshot', 'snapshot')
}

// ════════════════════════════════════
// 评论删除墓碑
// ════════════════════════════════════
export async function addCommentTombstone(c) {
  if (!c || !c.id) return
  const { [TOMBSTONE_KEY]: all } = await browser.storage.local.get(TOMBSTONE_KEY)
  const tombs = all && typeof all === 'object' ? all : {}
  const list = Array.isArray(tombs.comments) ? tombs.comments : []
  if (!list.some(t => t.id === c.id)) {
    list.push({
      id: c.id,
      kind: c.kind,
      target: c.target,
      member_id: c.member_id || '',
      aliases: c.aliases || [],
      created_at: c.created_at || new Date().toISOString(),
    })
  }
  tombs.comments = list.slice(-1000)
  await browser.storage.local.set({ [TOMBSTONE_KEY]: tombs })
}

async function loadCommentTombstones() {
  const { [TOMBSTONE_KEY]: all } = await browser.storage.local.get(TOMBSTONE_KEY)
  return Array.isArray(all?.comments) ? all.comments : []
}

async function clearCommentTombstones(ids) {
  if (!ids || !ids.length) return
  const { [TOMBSTONE_KEY]: all } = await browser.storage.local.get(TOMBSTONE_KEY)
  const tombs = all && typeof all === 'object' ? all : {}
  const set = new Set(ids)
  tombs.comments = (Array.isArray(tombs.comments) ? tombs.comments : []).filter(t => !set.has(t.id))
  await browser.storage.local.set({ [TOMBSTONE_KEY]: tombs })
}

// 快捷话术：本地是纯文本数组，用文本哈希生成稳定 id 供服务端存储
function quoteId(text) {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return 'q_' + (h >>> 0).toString(36)
}

// 历史数据（单机时期采集）的采集人标识是 'local'，上传时改写为当前登录账号，贡献者头像才能正确归属
function fixMetaCollector(meta, user) {
  if (!meta || typeof meta !== 'object') return meta || null
  const by = meta.collected_by
  if ((!by || !by.id || by.id === 'local') && user) {
    return { ...meta, collected_by: { id: String(user.id), name: user.nickname || user.username || '我' } }
  }
  return meta
}

// 构建增量推送负载（按「上传给别人」开关过滤；删除墓碑一并上传）
async function buildPushPayload(cfg, deviceId) {
  const up = cfg.shareUpload
  const payload = {}

  if (up.products) {
    const products = await db.all('products')
    payload.products = products.map(p => ({
      offer_id: p.offer_id,
      title: p.title || '',
      main_img_url: p.main_img_url || '',
      supplier_name: p.supplier_name || '',
    }))
  }

  if (up.comments) {
    const comments = await db.all('comments')
    const tombs = await loadCommentTombstones()
    payload.comments = [
      ...comments.map(c => ({
        id: c.id,
        kind: c.kind,
        target: c.target,
        text: c.text || '',
        member_id: c.member_id || '',
        aliases: c.aliases || [],
        merged_into: c.merged_into || '',
        created_at: c.created_at,
        updated_at: c.updated_at || null,
      })),
      ...tombs.map(t => ({
        id: t.id,
        kind: t.kind,
        target: t.target,
        text: '',
        member_id: t.member_id || '',
        aliases: t.aliases || [],
        created_at: t.created_at,
        updated_at: Date.now(),
        deleted: true,
      })),
    ]
  }

  if (up.suppliers) {
    const suppliers = await db.all('suppliers')
    payload.suppliers = suppliers.map(s => ({
      name: s.name,
      memberId: s.memberId || '',
      loginIds: s.loginIds || [],
      address: s.address || '',
      brief_address: s.brief_address || '',
      year: s.year || '',
      archive_info: s.archive_info || null,
      business_info: s.business_info || null,
      factory_info: s.factory_info || null,
      archive_info_meta: fixMetaCollector(s.archive_info_meta, cfg.user),
      business_info_meta: fixMetaCollector(s.business_info_meta, cfg.user),
      factory_info_meta: fixMetaCollector(s.factory_info_meta, cfg.user),
      address_meta: fixMetaCollector(s.address_meta, cfg.user),
      factory_score: s.factory_score ?? null,
      factory_level: s.factory_level || '',
      factory_reasons: s.factory_reasons || [],
      geo: s.geo || null,
      profile_updated_at: s.profile_updated_at || null,
    }))
  }

  // 浏览/出现流水：按自增主键水位增量上传；已上传记录补传最新 duration（停留时长）。
  // 未开启共享时也推进水位，保证关闭共享期间产生的流水不会被事后上传
  const [viewBundle, appearBundle] = await Promise.all([
    getAllWithKeys('view_records'),
    getAllWithKeys('appear_records'),
  ])
  let viewLastKey = Number(cfg.syncState.flow_view_last_key) || 0
  let appearLastKey = Number(cfg.syncState.flow_appear_last_key) || 0
  const maxViewKey = viewBundle.keys.reduce((m, k) => Math.max(m, Number(k) || 0), 0)
  const maxAppearKey = appearBundle.keys.reduce((m, k) => Math.max(m, Number(k) || 0), 0)

  // 已上传过的流水回写 `_synced_duration`：之后同步只有停留时长变化时才重传，
  // 避免每次同步都重传近 30 天的全部流水
  const syncedViewRows = []
  if (up.flow) {
    const floor = Date.now() - FLOW_KEEP_DAYS * DAY
    const viewRecords = []
    viewBundle.rows.forEach((row, i) => {
      const key = Number(viewBundle.keys[i]) || 0
      const dur = row.duration || 0
      const isNew = key > viewLastKey
      const durChanged = !isNew && dur > 0 && (row.viewed_at || 0) >= floor && row._synced_duration !== dur
      if (isNew || durChanged) {
        viewRecords.push({
          offer_id: row.offer_id,
          client_row_id: key,
          viewed_at: row.viewed_at,
          duration: dur,
        })
        syncedViewRows.push({ key, row })
      }
    })
    const appearRecords = []
    appearBundle.rows.forEach((row, i) => {
      const key = Number(appearBundle.keys[i]) || 0
      if (key > appearLastKey) {
        appearRecords.push({ offer_id: row.offer_id, client_row_id: key, appeared_at: row.appeared_at })
      }
    })
    payload.view_records = viewRecords.slice(0, 5000)
    payload.appear_records = appearRecords.slice(0, 5000)
  }
  viewLastKey = maxViewKey
  appearLastKey = maxAppearKey

  if (up.quotes) {
    const { imQuickPhrases } = await browser.storage.local.get('imQuickPhrases')
    if (Array.isArray(imQuickPhrases)) {
      payload.quotes = imQuickPhrases
        .map((text, i) => ({ id: quoteId(String(text)), text: String(text), sort: i }))
        .filter(q => q.text)
    }
  }

  if (up.chat) {
    const chats = await db.all('chat_messages')
    const recent = chats.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0)).slice(-2000)
    payload.chat_messages = recent.map(m => ({
      id: m.id,
      conversation_code: m.conversation_code || '',
      login_id: m.login_id || '',
      display_name: m.display_name || '',
      supplier_name: m.supplier_name || '',
      sender: m.sender === 'me' ? 'me' : 'them',
      nick: m.nick || '',
      time: m.time || '',
      ts: m.ts || 0,
      text: m.text || '',
      images: (Array.isArray(m.images) ? m.images : [])
        .map(x => (typeof x === 'string' ? { url: x } : { url: x?.url || x?.src || '' }))
        .filter(x => x.url),
      links: Array.isArray(m.links) ? m.links : [],
    }))
  }

  if (up.ai) {
    const { aiSupplierChats } = await browser.storage.local.get('aiSupplierChats')
    if (aiSupplierChats && typeof aiSupplierChats === 'object') {
      payload.ai_chats = Object.entries(aiSupplierChats)
        .filter(([name, msgs]) => name && Array.isArray(msgs) && msgs.length)
        .slice(0, 100)
        .map(([supplier_name, messages]) => ({ supplier_name, messages }))
    }
  }

  return {
    payload,
    viewLastKey,
    appearLastKey,
    syncedViewRows,
    tombstoneIds: (payload.comments || []).filter(c => c.deleted).map(c => c.id),
  }
}

// ════════════════════════════════════
// 远端快照（增量拉取，按 rev 游标合并）
// ════════════════════════════════════
function emptySnapshot() {
  return {
    rev: 0,
    server_time: 0,
    users: {},
    products: {},
    comments: {},
    suppliers: {},
    quotes: {},
    chat_messages: {},
    ai_chats: {},
    updates: {},
    view_records: {},
    appear_records: {},
  }
}

function rememberUser(snap, row) {
  if (!row || row.user_id === undefined || row.user_id === null) return
  const id = String(row.user_id)
  const cur = snap.users[id] || { id: row.user_id }
  // 已存在的用户资料优先（pull 带回的全队最新昵称/头像色不被旧流水行里的旧值覆盖）
  snap.users[id] = {
    id: row.user_id,
    username: cur.username || row.username || '',
    nickname: cur.nickname || row.nickname || '',
    avatar_color: cur.avatar_color || row.avatar_color || '#8a8f99',
  }
}

function mergePullData(snap, d, selfId = '') {
  const counts = {}
  const add = (k) => { counts[k] = (counts[k] || 0) + 1 }
  // 自己上传后又被拉回的记录不算「云端加载」
  const isSelf = (row) => row?.is_self === true || (row?.user_id != null && String(row.user_id) === selfId)
  const isSelfUpdate = (by) => by != null && String(by) === selfId
  // 全队最新公开资料（昵称/头像色）：每次 pull 都带，不计入云端加载数量
  for (const u of d.users || []) {
    if (u?.id == null) continue
    const key = String(u.id)
    const cur = snap.users[key] || { id: u.id }
    snap.users[key] = {
      id: u.id,
      username: u.username || cur.username || '',
      nickname: u.nickname || cur.nickname || '',
      avatar_color: u.avatar_color || cur.avatar_color || '#8a8f99',
    }
  }
  for (const p of d.products || []) {
    if (!p?.offer_id) continue
    snap.products[p.offer_id] = p
    if (!isSelfUpdate(p.updated_by)) add('products')
  }
  for (const c of d.comments || []) {
    if (!c?.id) continue
    if (c.deleted) delete snap.comments[c.id]
    else { snap.comments[c.id] = c; rememberUser(snap, c) }
    if (!isSelf(c)) add('comments')
  }
  for (const s of d.suppliers || []) {
    if (!s?.name) continue
    snap.suppliers[s.name] = s
    if (!isSelfUpdate(s.updated_by)) add('suppliers')
  }
  for (const q of d.quotes || []) {
    if (!q?.id) continue
    if (q.deleted) delete snap.quotes[q.id]
    else { snap.quotes[q.id] = q; rememberUser(snap, q) }
    if (!isSelf(q)) add('quotes')
  }
  for (const m of d.chat_messages || []) {
    if (!m?.id) continue
    if (m.deleted) delete snap.chat_messages[m.id]
    else { snap.chat_messages[m.id] = m; rememberUser(snap, m) }
    if (!isSelf(m)) add('chat_messages')
  }
  for (const a of d.ai_chats || []) {
    if (!a?.supplier_name) continue
    snap.ai_chats[`${a.user_id}:${a.supplier_name}`] = a
    rememberUser(snap, a)
    if (!isSelf(a)) add('ai_chats')
  }
  for (const u of d.updates || []) {
    if (!u?.id) continue
    if (u.deleted) delete snap.updates[u.id]
    else snap.updates[u.id] = u
  }
  for (const r of d.view_records || []) {
    if (r?.id == null) continue
    snap.view_records[r.id] = r
    rememberUser(snap, r)
    if (!isSelf(r)) add('view_records')
  }
  for (const r of d.appear_records || []) {
    if (r?.id == null) continue
    snap.appear_records[r.id] = r
    rememberUser(snap, r)
    if (!isSelf(r)) add('appear_records')
  }
  return counts
}

async function pullAll(cfg, sinceRev) {
  let snap = await db.get('remote_snapshot', 'snapshot')
  // 旧版快照结构（数组/clients）直接重建
  if (!snap || Array.isArray(snap?.view_records) || Array.isArray(snap?.clients)) snap = emptySnapshot()
  const base = emptySnapshot()
  for (const k of Object.keys(base)) {
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      if (!snap[k] || typeof snap[k] !== 'object' || Array.isArray(snap[k])) snap[k] = {}
    }
  }

  let since = Number(sinceRev) || 0
  let count = 0
  const byType = {}
  const selfId = String(cfg.user?.id ?? '')
  for (let round = 0; round < 20; round++) {
    const data = await request(cfg, `/api/v1/sync/pull?since=${since}&days=30&limit=2000&types=${PULL_TYPES}`)
    if (data?.data) {
      const got = mergePullData(snap, data.data, selfId)
      for (const [k, v] of Object.entries(got)) {
        byType[k] = (byType[k] || 0) + v
        count += v
      }
    }
    const nextSince = Number(data?.cursor) || since
    if (!data?.has_more || nextSince <= since) {
      since = nextSince
      break
    }
    since = nextSince
  }

  snap.rev = since
  snap.server_time = Date.now()

  // 流水只保留近 FLOW_KEEP_DAYS 天
  const floor = Date.now() - FLOW_KEEP_DAYS * DAY
  for (const key of ['view_records', 'appear_records']) {
    for (const [id, row] of Object.entries(snap[key])) {
      const ts = row.viewed_at ?? row.appeared_at ?? 0
      if (ts && ts < floor) delete snap[key][id]
    }
  }

  await db.put('remote_snapshot', snap, 'snapshot')
  return { snapshot: snap, rev: since, count, byType }
}

// 远端供应商档案合并进本地 suppliers 表（地图/货源/AI 检索直接可用）
// 按子块采集时间取较新（与服务端 mergeSupplier 同规则）：
// 云端较新的块覆盖本地较旧块，本地较新的块保留并随下次同步上传，不会整条互相覆盖
async function mergeRemoteSuppliers(snap) {
  const list = Object.values(snap?.suppliers || {})
  for (const s of list) {
    if (!s?.name) continue
    const local = await db.get('suppliers', s.name)
    const merged = mergeSupplierLocal(local, s)
    if (merged) await db.put('suppliers', merged)
  }
}

// 右上角提示用的简写标签（同一类别合并：浏览/出现 → 流水）
const SYNC_TYPE_META = {
  products: { key: 'products', label: '商品' },
  comments: { key: 'comments', label: '备注' },
  suppliers: { key: 'suppliers', label: '档案' },
  view_records: { key: 'flow', label: '流水' },
  appear_records: { key: 'flow', label: '流水' },
  quotes: { key: 'quotes', label: '话术' },
  chat_messages: { key: 'chat', label: '聊天' },
  ai_chats: { key: 'ai', label: 'AI' },
}

function summarizeCounts(counts) {
  const merged = {}
  for (const [k, v] of Object.entries(counts || {})) {
    const meta = SYNC_TYPE_META[k]
    if (!meta || !v) continue
    merged[meta.label] = (merged[meta.label] || 0) + Number(v)
  }
  return Object.entries(merged).map(([label, n]) => `${label} ${n}`).join(' · ')
}

// 把本次上传 / 云端加载的简略摘要发给当前 1688 页面，在右上角提示框显示
export async function announcePageSync({ up = '', down = '' } = {}) {
  if (!up && !down) return
  try {
    const tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true })
    const tab = tabs && tabs[0]
    if (!tab?.id || !/^https?:\/\/([a-z0-9-]+\.)*1688\.com\//i.test(tab.url || '')) return
    await browser.tabs.sendMessage(tab.id, { type: 'sync-summary', up, down })
  } catch {}
}

// 同步一次：共享打开 → 增量推送；登录后无论是否共享都增量拉取他人数据
export async function syncOnce() {
  const cfg = await getRemoteConfig()
  if (!cfg.serverAddress) return { skipped: true, reason: '未配置服务器' }
  if (!cfg.sessionToken || !cfg.user) return { skipped: true, reason: '未登录' }
  const deviceId = await ensureDeviceId()

  let nextState = { ...cfg.syncState }
  let pushed = null
  try {
    if (cfg.shareEnabled) {
      const built = await buildPushPayload(cfg, deviceId)
      pushed = await request(cfg, '/api/v1/sync/push', 'POST', { device_id: deviceId, ...built.payload })
      nextState = {
        ...nextState,
        flow_view_last_key: built.viewLastKey,
        flow_appear_last_key: built.appearLastKey,
        last_push_at: Date.now(),
      }
      await clearCommentTombstones(built.tombstoneIds)
      // 回写「时长已同步」标记，后续同步只有时长变化才重传流水
      for (const { key, row } of built.syncedViewRows || []) {
        await db.put('view_records', { ...row, _synced_duration: row.duration || 0 }, key)
      }
    }

    const pulled = await pullAll(cfg, nextState.rev || 0)
    nextState = { ...nextState, rev: pulled.rev, last_pull_at: Date.now(), last_error: '' }
    await browser.storage.local.set({ syncState: nextState, __remoteSyncedAt: Date.now() })
    // 查看别人「供应商档案」开启时，才把远端供应商档案合并进本地表
    if (cfg.shareView.suppliers !== false) {
      await mergeRemoteSuppliers(pulled.snapshot)
    }

    // 右上角提示：只列本次真正变化的数据（别人新增的才叫云端加载，自己传回的不算）
    const upCounts = {}
    for (const [k, v] of Object.entries(pushed?.counts || {})) if (v) upCounts[k] = v
    const downCounts = {}
    for (const [k, v] of Object.entries(pulled.byType || {})) {
      if (!v) continue
      const cat = SYNC_TYPE_META[k]?.key
      if (cat && cfg.shareView[cat] === false) continue
      downCounts[k] = v
    }
    const upText = summarizeCounts(upCounts)
    const downText = summarizeCounts(downCounts)
    if (upText || downText) announcePageSync({ up: upText, down: downText })

    return { pushed, pulled: pulled.count, cursor: pulled.rev, byType: pulled.byType }
  } catch (e) {
    await browser.storage.local.set({ syncState: { ...nextState, last_error: e.message || String(e) } })
    throw e
  }
}

// 已登录时请求远端接口（供地图点位 / 卡片聚合信息等使用；未登录返回 null）
export async function remoteApi(path, method = 'GET', body = null) {
  const cfg = await getRemoteConfig()
  if (!cfg.serverAddress || !cfg.sessionToken) return null
  return request(cfg, path, method, body)
}
