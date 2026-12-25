#!/usr/bin/env node
// ALOCS-1688 数据查询工具（零依赖；读 SQLite 需 Node 22+，读 JSON 支持 Node 18+）
// 数据来源：pull.js 通过 CDP 拉取的 ~/.alocs-data/alocs.sqlite（或手动导出的 alocs-backup-*.json）
//
// 用法：
//   node query.js stats
//   node query.js suppliers [关键词]
//   node query.js supplier <供应商名>
//   node query.js search <关键词>
//   node query.js products [关键词]
//   node query.js chats <供应商名> [--keyword 关键词]
//   node query.js ai-chats <供应商名>
//   node query.js notes [关键词]
//   node query.js sql "SELECT ..."
// 通用选项：--file <数据文件路径>  --limit <数量>  --json

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const HELP = `ALOCS-1688 数据查询工具

命令：
  stats                        数据总览（数量、Top 供应商/商品）
  suppliers [关键词]           供应商列表（名称/登录ID/档案/备注匹配）
  supplier <名称>              单个供应商详情（档案、备注、商品、聊天记录）
  search <关键词>              跨供应商/商品/备注/聊天全文搜索
  products [关键词]            商品列表（含出现/浏览次数）
  chats <供应商> [--keyword x] 查看某供应商的聊天记录
  ai-chats <供应商>            查看某供应商的 AI 对话记录（来自 CDP 拉取的文件）
  notes [关键词]               所有备注（供应商备注 + 商品备注）
  sql "SELECT ..."             直接对 SQLite 数据文件执行只读 SQL（输出 JSON）

选项：
  --file <path>     指定数据文件（默认优先 ~/.alocs-data/alocs.sqlite，其次 latest.json / 下载目录备份）
  --limit <n>       限制输出条数
  --keyword <词>    配合 chats 过滤聊天内容
  --json            输出 JSON（方便其他程序处理）
`

function parseArgs(argv) {
  const opts = { file: '', json: false, limit: 0, keyword: '', help: false }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--file') opts.file = argv[++i] || ''
    else if (a.startsWith('--file=')) opts.file = a.slice(7)
    else if (a === '--limit') opts.limit = Number(argv[++i]) || 0
    else if (a.startsWith('--limit=')) opts.limit = Number(a.slice(8)) || 0
    else if (a === '--keyword') opts.keyword = argv[++i] || ''
    else if (a.startsWith('--keyword=')) opts.keyword = a.slice(10)
    else positional.push(a)
  }
  return { opts, positional }
}

function findBackupFile(explicit) {
  if (explicit) {
    if (fs.existsSync(explicit)) return path.resolve(explicit)
    throw new Error(`备份文件不存在：${explicit}`)
  }
  if (process.env.ALOCS_BACKUP && fs.existsSync(process.env.ALOCS_BACKUP)) return process.env.ALOCS_BACKUP
  // skill 通过 CDP 拉取的固定文件（优先 SQLite，其次兼容旧 JSON）
  const pulledDb = path.join(os.homedir(), '.alocs-data', 'alocs.sqlite')
  if (fs.existsSync(pulledDb)) return pulledDb
  const pulled = path.join(os.homedir(), '.alocs-data', 'latest.json')
  if (fs.existsSync(pulled)) return pulled
  const dirs = [
    path.join(os.homedir(), 'Downloads'),
    path.join(os.homedir(), 'Desktop'),
    path.join(os.homedir(), 'Documents'),
    process.cwd(),
  ]
  for (const dir of dirs) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    let best = null
    for (const n of names) {
      if (!/^alocs-backup-.*\.json$/i.test(n)) continue
      const full = path.join(dir, n)
      try {
        const st = fs.statSync(full)
        if (!best || st.mtimeMs > best.mtimeMs) best = { full, mtimeMs: st.mtimeMs }
      } catch { /* ignore */ }
    }
    if (best) return best.full
  }
  throw new Error('未找到备份文件：请先运行 node .claude/skills/alocs-data/pull.js 通过 CDP 拉取（需 QQ 浏览器带调试端口启动），或用 --file 指定备份路径')
}

function rows(data, name) {
  const v = data[name]
  if (Array.isArray(v)) return v
  if (v && Array.isArray(v.rows)) return v.rows
  return []
}

function isSqliteFile(file) {
  return /\.(sqlite|sqlite3|db)$/i.test(file)
}

function openSqlite(file, readOnly) {
  // Node 22+ 内置 SQLite；屏蔽 ExperimentalWarning
  const orig = process.emitWarning
  process.emitWarning = function (warning, ...args) {
    const msg = typeof warning === 'string' ? warning : (warning && warning.message) || ''
    if (String(msg).includes('SQLite is an experimental feature')) return
    return orig.call(process, warning, ...args)
  }
  let sqlite
  try {
    sqlite = require('node:sqlite')
  } catch {
    throw new Error('读取 SQLite 需要 Node 22+（当前 ' + process.version + '）；可改用 --file 指定手动导出的 JSON 备份')
  } finally {
    process.emitWarning = orig
  }
  return new sqlite.DatabaseSync(file, readOnly ? { readOnly: true } : undefined)
}

function parseJson(s, fallback) {
  if (s === null || s === undefined || s === '') return fallback
  try { return JSON.parse(s) } catch { return fallback }
}

// 从 SQLite 还原成与备份 JSON 相同的数据结构，后续查询命令无需区分数据源
function loadSqliteData(file) {
  const db = openSqlite(file, true)
  try {
    const all = (sql) => { try { return db.prepare(sql).all().map(r => Object.assign({}, r)) } catch { return [] } }
    const meta = {}
    for (const r of all('SELECT key, value FROM meta')) meta[r.key] = parseJson(r.value, r.value)
    const products = all('SELECT * FROM products')
    const suppliers = all('SELECT * FROM suppliers').map((r) => ({
      ...parseJson(r.raw, {}),
      name: r.name,
      address: r.address ?? undefined,
      memberId: r.member_id ?? undefined,
      loginIds: parseJson(r.login_ids, []),
      year: r.year ?? undefined,
      archive_info: parseJson(r.archive_info, null),
      profile_updated_at: r.profile_updated_at ?? undefined,
      created_at: r.created_at ?? undefined,
    }))
    const comments = all('SELECT * FROM comments')
    const views = all('SELECT * FROM view_records')
    const appears = all('SELECT * FROM appear_records')
    const chats = all('SELECT * FROM chat_messages').map((r) => {
      const out = { ...r }
      const imgs = parseJson(r.images, [])
      out.images = Array.isArray(imgs) ? imgs : []
      if (r.image_count !== null && r.image_count !== undefined) out.image_count = r.image_count
      delete out.images_json
      return out
    })
    const updates = all('SELECT * FROM updates')
    const logs = all('SELECT * FROM operation_logs')
    const profile = all('SELECT * FROM profile')
    const snapshots = all('SELECT data FROM remote_snapshot').map(r => parseJson(r.data, null)).filter(Boolean)
    const aiChats = {}
    for (const r of all('SELECT * FROM ai_supplier_chats ORDER BY supplier_name, idx')) {
      if (!aiChats[r.supplier_name]) aiChats[r.supplier_name] = []
      aiChats[r.supplier_name].push({ id: r.id, role: r.role, text: r.text, at: r.at })
    }
    return {
      _meta: meta,
      profile: { rows: profile },
      products: { rows: products },
      suppliers: { rows: suppliers },
      comments: { rows: comments },
      view_records: { rows: views },
      appear_records: { rows: appears },
      chat_messages: { rows: chats },
      updates: { rows: updates },
      operation_logs: { rows: logs },
      remote_snapshot: { rows: snapshots },
      ai_supplier_chats: aiChats,
    }
  } finally {
    db.close()
  }
}

function loadData(file) {
  if (isSqliteFile(file)) return loadSqliteData(file)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function fmtTime(ts) {
  if (!ts) return '-'
  const d = new Date(Number(ts))
  if (Number.isNaN(d.getTime())) return String(ts)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function truncate(s, n = 160) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

// ── 供应商名归一化（与插件 localapi.js 的 sameSupplierName 同思路）──
function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（）()【】\[\]「」《》<>·.,，、\-_/\\|:：;；'"“”‘’]+/g, '')
}
function nameCore(s) {
  return normName(s)
    .replace(/[a-z0-9０-９]+$/g, '')
    .replace(/(电话|手机|联系|微信|客服|旺旺|地址).*$/, '')
}
function sameNormalized(na, ca, nb, cb) {
  if (!na || !nb) return false
  if (na === nb) return true
  for (const [x, y] of [[na, nb], [ca, cb], [na, cb], [ca, nb]]) {
    if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true
  }
  return false
}
function sameName(a, b) {
  return sameNormalized(normName(a), nameCore(a), normName(b), nameCore(b))
}

function buildContext(data) {
  const products = rows(data, 'products')
  const views = rows(data, 'view_records')
  const appears = rows(data, 'appear_records')
  const suppliers = rows(data, 'suppliers')
  const comments = rows(data, 'comments')
  const chats = rows(data, 'chat_messages')

  const viewCount = new Map()
  const lastView = new Map()
  for (const r of views) {
    viewCount.set(r.offer_id, (viewCount.get(r.offer_id) || 0) + 1)
    lastView.set(r.offer_id, Math.max(lastView.get(r.offer_id) || 0, r.viewed_at || 0))
  }
  const appearCount = new Map()
  const lastAppear = new Map()
  for (const r of appears) {
    appearCount.set(r.offer_id, (appearCount.get(r.offer_id) || 0) + 1)
    lastAppear.set(r.offer_id, Math.max(lastAppear.get(r.offer_id) || 0, r.appeared_at || 0))
  }

  const productNotes = new Map()
  const supplierNotes = new Map()
  const pushMap = (map, k, v) => {
    if (!k || !v) return
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(v)
  }
  for (const c of comments) {
    const text = stripHtml(c.text)
    if (!text) continue
    if (c.kind === 'supplier') pushMap(supplierNotes, c.target, text)
    else if (c.kind === 'product') pushMap(productNotes, c.target, text)
  }

  const supplierByName = new Map(suppliers.map(s => [s.name, s]))
  const names = []
  const nameNorms = []
  const nameCores = []
  // norm -> 规范名称：同一写法只做一次查重，且模糊比较用预计算的 norm/core，避免重复正则
  const addSeen = new Map()
  const addName = (n) => {
    const t = String(n || '').trim()
    if (!t) return
    const norm = normName(t)
    if (addSeen.has(norm)) return
    const core = nameCore(t)
    for (let i = 0; i < names.length; i++) {
      if (sameNormalized(nameNorms[i], nameCores[i], norm, core)) {
        addSeen.set(norm, names[i])
        return
      }
    }
    names.push(t)
    nameNorms.push(norm)
    nameCores.push(core)
    addSeen.set(norm, t)
  }
  suppliers.forEach(s => addName(s.name))
  products.forEach(p => addName(p.supplier_name))
  supplierNotes.forEach((_, k) => addName(k))
  chats.forEach(m => addName(m.supplier_name || m.display_name || m.login_id))

  const resolveName = (raw) => {
    const t = String(raw || '').trim()
    if (!t) return null
    const norm = normName(t)
    const hit = addSeen.get(norm)
    if (hit) return hit
    const core = nameCore(t)
    for (let i = 0; i < names.length; i++) {
      if (sameNormalized(nameNorms[i], nameCores[i], norm, core)) return names[i]
    }
    return null
  }

  const productsBySupplier = new Map(names.map(n => [n, []]))
  for (const p of products) {
    const key = resolveName(p.supplier_name)
    if (key) productsBySupplier.get(key).push(p)
  }
  const chatsBySupplier = new Map(names.map(n => [n, []]))
  const loginIdToName = new Map()
  for (const s of suppliers) {
    const key = resolveName(s.name)
    for (const id of s.loginIds || []) if (id) loginIdToName.set(id, key)
  }
  for (const m of chats) {
    let key = m.login_id ? loginIdToName.get(m.login_id) : null
    if (!key) key = resolveName(m.supplier_name || m.display_name || m.login_id)
    if (key) chatsBySupplier.get(key).push(m)
  }
  const notesBySupplier = new Map(names.map(n => [n, []]))
  for (const [k, list] of supplierNotes) {
    const key = resolveName(k)
    if (key) notesBySupplier.get(key).push(...list)
  }
  const supplierByNameNorm = new Map()
  for (const s of suppliers) {
    const key = resolveName(s.name)
    if (key && !supplierByNameNorm.has(key)) supplierByNameNorm.set(key, s)
  }

  const supplierList = names.map((name) => {
    const s = supplierByName.get(name) || supplierByNameNorm.get(name) || {}
    const loginIds = s.loginIds || []
    const supProducts = (productsBySupplier.get(name) || [])
      .map(p => ({
        offer_id: p.offer_id,
        title: p.title || '(无标题)',
        views: viewCount.get(p.offer_id) || 0,
        appears: appearCount.get(p.offer_id) || 0,
        last_view_at: lastView.get(p.offer_id) || 0,
        notes: productNotes.get(p.offer_id) || [],
      }))
      .sort((a, b) => b.views - a.views || b.appears - a.appears)
    const supChats = (chatsBySupplier.get(name) || []).slice().sort((a, b) => (a.ts || 0) - (b.ts || 0))
    const notes = notesBySupplier.get(name) || []
    let viewTotal = 0
    let appearTotal = 0
    let lastActive = 0
    for (const p of supProducts) {
      viewTotal += p.views
      appearTotal += p.appears
      lastActive = Math.max(lastActive, p.last_view_at)
    }
    if (supChats.length) lastActive = Math.max(lastActive, supChats[supChats.length - 1].ts || 0)
    return {
      name,
      archive: s.archive_info || null,
      loginIds,
      year: s.year || '',
      profile_updated_at: s.profile_updated_at || 0,
      products: supProducts,
      notes,
      chats: supChats,
      viewTotal,
      appearTotal,
      lastActive,
    }
  }).sort((a, b) => b.viewTotal - a.viewTotal || b.chats.length - a.chats.length)

  const aiChats = data.ai_supplier_chats && typeof data.ai_supplier_chats === 'object' && !Array.isArray(data.ai_supplier_chats)
    ? data.ai_supplier_chats
    : {}

  return { products, views, appears, suppliers, comments, chats, viewCount, appearCount, lastView, lastAppear, productNotes, supplierNotes, supplierList, aiChats }
}

function archiveLines(archive) {
  if (!archive || typeof archive !== 'object') return []
  return Object.entries(archive)
    .map(([k, v]) => [k, v == null ? '' : String(v).trim()])
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k}：${v}`)
}

function matchTerms(text, terms) {
  if (!terms.length) return true
  const s = String(text || '').toLowerCase()
  return terms.every(t => s.includes(t))
}

function chatLine(m) {
  const who = m.sender === 'me' ? '我' : (m.nick ? `对方(${m.nick})` : '对方')
  const text = m.text ? truncate(m.text, 500) : ((m.image_count || (m.images || []).length) ? '[图片]' : '')
  return `[${fmtTime(m.ts)}] ${who}：${text}`
}

function supplierSummaryLine(s) {
  const arch = s.archive || {}
  const bits = [arch['经营模式'], arch['认证信息'], arch['员工人数']].filter(Boolean).join(' / ')
  return `${s.name}｜商品 ${s.products.length}｜浏览 ${s.viewTotal}｜出现 ${s.appearTotal}｜聊天 ${s.chats.length} 条｜备注 ${s.notes.length}${bits ? '｜' + bits : ''}`
}

// ── 各命令 ──
function cmdStats(ctx, data, file) {
  const lines = []
  lines.push(`备份文件：${file}`)
  if (data._meta?.exportedAt) lines.push(`导出时间：${data._meta.exportedAt}`)
  lines.push(`数据量：供应商 ${ctx.suppliers.length}｜商品 ${ctx.products.length}｜浏览记录 ${ctx.views.length}｜出现记录 ${ctx.appears.length}｜备注 ${ctx.comments.length}｜聊天消息 ${ctx.chats.length}｜AI 对话 ${Object.keys(ctx.aiChats).length} 个供应商`)
  const topSup = ctx.supplierList.slice(0, 10)
  lines.push('', '供应商 Top 10（按浏览）：')
  topSup.forEach((s, i) => lines.push(`  ${i + 1}. ${supplierSummaryLine(s)}`))
  const topProd = ctx.products
    .map(p => ({ ...p, views: ctx.viewCount.get(p.offer_id) || 0, appears: ctx.appearCount.get(p.offer_id) || 0 }))
    .sort((a, b) => b.views - a.views || b.appears - a.appears)
    .slice(0, 10)
  lines.push('', '商品 Top 10（按浏览）：')
  topProd.forEach((p, i) => lines.push(`  ${i + 1}. [${p.views} 浏览 / ${p.appears} 出现] ${p.title || '(无标题)'}（${p.supplier_name || '未知供应商'}）`))
  lines.push('', '说明：不含接口 Key / 设置；手动导出的备份不含 AI 对话，CDP 拉取（pull.js）的文件包含 AI 对话；数据为导出时的快照。')
  return {
    lines,
    data: {
      file,
      exported_at: data._meta?.exportedAt || null,
      totals: {
        suppliers: ctx.suppliers.length, products: ctx.products.length,
        view_records: ctx.views.length, appear_records: ctx.appears.length,
        notes: ctx.comments.length, chat_messages: ctx.chats.length,
      },
      top_suppliers: topSup.map(s => ({ name: s.name, products: s.products.length, views: s.viewTotal, appears: s.appearTotal, chats: s.chats.length })),
      top_products: topProd.map(p => ({ offer_id: p.offer_id, title: p.title, supplier: p.supplier_name, views: p.views, appears: p.appears })),
    },
  }
}

function cmdSuppliers(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const list = ctx.supplierList.filter((s) => {
    if (!terms.length) return true
    const blob = [
      s.name, ...s.loginIds, ...archiveLines(s.archive), ...s.notes,
      ...s.products.map(p => p.title),
    ].join(' ')
    return matchTerms(blob, terms)
  })
  const limit = opts.limit || 50
  const shown = list.slice(0, limit)
  const lines = []
  lines.push(`命中供应商 ${list.length} 个${list.length > shown.length ? `（显示前 ${shown.length} 个）` : ''}：`)
  shown.forEach((s, i) => lines.push(`  ${i + 1}. ${supplierSummaryLine(s)}`))
  if (!list.length) lines.push('  （无匹配，可试试更短的关键词或查看 stats）')
  return {
    lines,
    data: shown.map(s => ({ name: s.name, loginIds: s.loginIds, products: s.products.length, views: s.viewTotal, appears: s.appearTotal, chats: s.chats.length, notes: s.notes.length })),
  }
}

function findSupplier(ctx, q) {
  const exact = ctx.supplierList.filter(s => s.name === q)
  if (exact.length) return { list: exact, exact: true }
  const fuzzy = ctx.supplierList.filter(s => sameName(s.name, q) || s.loginIds.includes(q) || s.name.includes(q) || normName(s.name).includes(normName(q)))
  return { list: fuzzy, exact: false }
}

function cmdSupplier(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  if (!q) throw new Error('用法：supplier <供应商名称>')
  const { list, exact } = findSupplier(ctx, q)
  if (!list.length) throw new Error(`没找到供应商「${q}」，可先用 suppliers <关键词> 搜索`)
  if (list.length > 1 && !exact) {
    return {
      lines: [`「${q}」匹配到 ${list.length} 个供应商，请指定更完整的名称：`, ...list.slice(0, 20).map((s, i) => `  ${i + 1}. ${supplierSummaryLine(s)}`)],
      data: list.map(s => ({ name: s.name })),
    }
  }
  const s = list[0]
  const chatLimit = opts.limit || 80
  const prodLimit = opts.limit || 20
  const lines = []
  lines.push(`供应商：${s.name}`)
  if (s.loginIds.length) lines.push(`登录 ID：${s.loginIds.join(' / ')}`)
  if (s.year) lines.push(`诚信通年限：${s.year}`)
  if (s.profile_updated_at) lines.push(`档案更新：${fmtTime(s.profile_updated_at)}`)
  const arch = archiveLines(s.archive)
  lines.push('', '档案信息：', ...(arch.length ? arch : ['  （无档案信息）']))
  lines.push('', `数据概况：商品 ${s.products.length} 个｜浏览 ${s.viewTotal} 次｜出现 ${s.appearTotal} 次｜聊天 ${s.chats.length} 条｜备注 ${s.notes.length} 条｜最近互动 ${fmtTime(s.lastActive)}`)
  lines.push('', '我的备注：')
  if (s.notes.length) s.notes.forEach((n, i) => lines.push(`  ${i + 1}. ${n}`))
  else lines.push('  （无）')
  lines.push('', `商品（按浏览排序，最多 ${prodLimit} 个）：`)
  if (s.products.length) {
    s.products.slice(0, prodLimit).forEach((p, i) => {
      lines.push(`  ${i + 1}. [浏览 ${p.views} / 出现 ${p.appears}] ${p.title}（offer_id: ${p.offer_id}）${p.notes.length ? `｜备注：${truncate(p.notes.join('；'), 100)}` : ''}`)
    })
  } else lines.push('  （无商品数据）')
  lines.push('', `聊天记录（共 ${s.chats.length} 条，显示最近 ${Math.min(chatLimit, s.chats.length)} 条）：`)
  if (s.chats.length) s.chats.slice(-chatLimit).forEach(m => lines.push('  ' + chatLine(m)))
  else lines.push('  （无聊天记录）')
  return {
    lines,
    data: {
      name: s.name, loginIds: s.loginIds, year: s.year, archive: s.archive,
      totals: { products: s.products.length, views: s.viewTotal, appears: s.appearTotal, chats: s.chats.length, notes: s.notes.length },
      notes: s.notes,
      products: s.products.slice(0, prodLimit),
      chats: s.chats.slice(-chatLimit).map(m => ({ ts: m.ts, sender: m.sender, nick: m.nick, text: m.text })),
    },
  }
}

function cmdSearch(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  if (!q) throw new Error('用法：search <关键词>')
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const limit = opts.limit || 10
  const result = { suppliers: [], products: [], notes: [], chats: [] }
  const lines = []

  for (const s of ctx.supplierList) {
    const blob = [s.name, ...s.loginIds, ...archiveLines(s.archive), ...s.notes].join(' ')
    if (matchTerms(blob, terms)) result.suppliers.push({ name: s.name, summary: supplierSummaryLine(s) })
  }
  for (const p of ctx.products) {
    if (matchTerms([p.title, p.offer_id, p.supplier_name].join(' '), terms)) {
      result.products.push({
        offer_id: p.offer_id, title: p.title, supplier: p.supplier_name,
        views: ctx.viewCount.get(p.offer_id) || 0, appears: ctx.appearCount.get(p.offer_id) || 0,
      })
    }
  }
  for (const c of ctx.comments) {
    const text = stripHtml(c.text)
    if (text && matchTerms(text, terms)) result.notes.push({ kind: c.kind, target: c.target, text })
  }
  for (const m of ctx.chats) {
    if (matchTerms([m.text, m.supplier_name, m.display_name].join(' '), terms)) {
      result.chats.push({ ts: m.ts, supplier: m.supplier_name || m.display_name || m.login_id || '', sender: m.sender, text: truncate(m.text, 300) })
    }
  }

  lines.push(`搜索「${q}」：供应商 ${result.suppliers.length}｜商品 ${result.products.length}｜备注 ${result.notes.length}｜聊天 ${result.chats.length}`)
  if (result.suppliers.length) {
    lines.push('', '【供应商】')
    result.suppliers.slice(0, limit).forEach((s, i) => lines.push(`  ${i + 1}. ${s.summary}`))
  }
  if (result.products.length) {
    lines.push('', '【商品】')
    result.products.slice(0, limit).forEach((p, i) => lines.push(`  ${i + 1}. ${p.title}（${p.supplier || '未知'}）[浏览 ${p.views} / 出现 ${p.appears}] offer_id=${p.offer_id}`))
  }
  if (result.notes.length) {
    lines.push('', '【备注】')
    result.notes.slice(0, limit).forEach((n, i) => lines.push(`  ${i + 1}. [${n.kind === 'supplier' ? '供应商' : '商品'}:${n.target}] ${truncate(n.text, 200)}`))
  }
  if (result.chats.length) {
    lines.push('', '【聊天】')
    result.chats.slice(-limit).forEach((m, i) => lines.push(`  ${i + 1}. [${fmtTime(m.ts)}] ${m.supplier}｜${m.sender === 'me' ? '我' : '对方'}：${m.text}`))
  }
  if (!result.suppliers.length && !result.products.length && !result.notes.length && !result.chats.length) {
    lines.push('', '  （没有命中记录）')
  }
  return { lines, data: result }
}

function cmdProducts(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const all = ctx.products
    .map(p => ({
      offer_id: p.offer_id, title: p.title || '(无标题)', supplier: p.supplier_name || '未知供应商',
      views: ctx.viewCount.get(p.offer_id) || 0, appears: ctx.appearCount.get(p.offer_id) || 0,
      last_view_at: ctx.lastView.get(p.offer_id) || 0,
      notes: ctx.productNotes.get(p.offer_id) || [],
    }))
    .filter(p => matchTerms([p.title, p.offer_id, p.supplier, ...p.notes].join(' '), terms))
    .sort((a, b) => b.views - a.views || b.appears - a.appears)
  const limit = opts.limit || 30
  const shown = all.slice(0, limit)
  const lines = [`命中商品 ${all.length} 个${all.length > shown.length ? `（显示前 ${shown.length} 个）` : ''}：`]
  shown.forEach((p, i) => {
    lines.push(`  ${i + 1}. [浏览 ${p.views} / 出现 ${p.appears}] ${p.title}｜${p.supplier}｜offer_id=${p.offer_id}${p.notes.length ? `｜备注：${truncate(p.notes.join('；'), 100)}` : ''}`)
  })
  if (!all.length) lines.push('  （无匹配）')
  return { lines, data: shown }
}

function cmdChats(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  if (!q) throw new Error('用法：chats <供应商名> [--keyword 关键词]')
  const { list } = findSupplier(ctx, q)
  if (!list.length) throw new Error(`没找到供应商「${q}」，可先用 suppliers <关键词> 搜索`)
  let chats = []
  for (const s of list) chats.push(...s.chats)
  // 去重（多个名称相近的供应商可能命中同一条消息）
  const seen = new Set();
  chats = chats.filter(m => (seen.has(m.id) ? false : (seen.add(m.id), true))).sort((a, b) => (a.ts || 0) - (b.ts || 0))
  const kw = opts.keyword.trim().toLowerCase()
  if (kw) chats = chats.filter(m => String(m.text || '').toLowerCase().includes(kw))
  const limit = opts.limit || 100
  const shown = chats.slice(-limit)
  const names = list.map(s => s.name).join(' / ')
  const lines = [`供应商：${names}｜聊天 ${chats.length} 条${chats.length > shown.length ? `（显示最近 ${shown.length} 条）` : ''}`]
  if (kw) lines.push(`关键词过滤：${opts.keyword}`)
  lines.push('')
  if (!chats.length) lines.push('  （无聊天记录）')
  else shown.forEach(m => lines.push('  ' + chatLine(m)))
  return {
    lines,
    data: { suppliers: list.map(s => s.name), total: chats.length, messages: shown.map(m => ({ ts: m.ts, sender: m.sender, nick: m.nick, text: m.text })) },
  }
}

function cmdAiChats(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  if (!q) throw new Error('用法：ai-chats <供应商名>')
  const keys = Object.keys(ctx.aiChats || {})
  if (!keys.length) throw new Error('当前备份文件里没有 AI 对话数据（手动导出的备份不含 AI 对话，请用 pull.js 通过 CDP 拉取）')
  const matched = keys.filter(k => k === q || sameName(k, q) || k.includes(q) || normName(k).includes(normName(q)))
  if (!matched.length) {
    throw new Error(`没找到供应商「${q}」的 AI 对话，已有：${keys.slice(0, 20).join('、')}${keys.length > 20 ? '…' : ''}`)
  }
  const limit = opts.limit || 40
  const lines = []
  const data = {}
  for (const k of matched) {
    const msgs = (ctx.aiChats[k] || []).slice(-limit)
    lines.push(`供应商：${k}（AI 对话 ${(ctx.aiChats[k] || []).length} 条，显示最近 ${msgs.length} 条）`)
    if (!msgs.length) lines.push('  （无记录）')
    msgs.forEach(m => {
      const who = m.role === 'user' ? '我' : 'AI'
      lines.push(`  [${fmtTime(m.at || m.ts)}] ${who}：${truncate(m.text || '', 500)}`)
    })
    lines.push('')
    data[k] = msgs.map(m => ({ at: m.at || m.ts, role: m.role, text: m.text }))
  }
  return { lines, data }
}

function cmdNotes(ctx, positional, opts) {
  const q = (positional[1] || '').trim()
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const all = []
  for (const c of ctx.comments) {
    const text = stripHtml(c.text)
    if (!text) continue
    if (!matchTerms([text, c.target].join(' '), terms)) continue
    all.push({ kind: c.kind, target: c.target, text, created_at: c.created_at })
  }
  const limit = opts.limit || 50
  const shown = all.slice(0, limit)
  const lines = [`备注 ${all.length} 条${all.length > shown.length ? `（显示前 ${shown.length} 条）` : ''}：`]
  shown.forEach((n, i) => lines.push(`  ${i + 1}. [${n.kind === 'supplier' ? '供应商' : '商品'}:${n.target}] ${truncate(n.text, 200)}`))
  if (!all.length) lines.push('  （无匹配）')
  return { lines, data: shown }
}

function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2))
  if (opts.help || !positional.length) {
    console.log(HELP)
    return
  }
  const cmd = positional[0]
  const file = findBackupFile(opts.file)
  if (cmd === 'sql') {
    const q = positional.slice(1).join(' ').trim()
    if (!q) throw new Error('用法：sql "SELECT ..."')
    if (!isSqliteFile(file)) {
      throw new Error('当前数据文件不是 SQLite：请先运行 pull.js 生成 ~/.alocs-data/alocs.sqlite，或用 --file 指定 .sqlite 文件')
    }
    const db = openSqlite(file, true)
    try {
      const result = db.prepare(q).all().map(r => Object.assign({}, r))
      console.log(JSON.stringify(result, null, 2))
    } finally {
      db.close()
    }
    return
  }
  let data
  try {
    data = loadData(file)
  } catch (e) {
    throw new Error(`数据文件解析失败：${file}\n${e.message}`)
  }
  if (data?._meta?.app && data._meta.app !== 'ALOCS-1688-standalone') {
    throw new Error('不是有效的 ALOCS 单机版备份文件（_meta.app 不匹配）')
  }
  const ctx = buildContext(data)
  let out
  switch (cmd) {
    case 'stats': out = cmdStats(ctx, data, file); break
    case 'suppliers': out = cmdSuppliers(ctx, positional, opts); break
    case 'supplier': out = cmdSupplier(ctx, positional, opts); break
    case 'search': out = cmdSearch(ctx, positional, opts); break
    case 'products': out = cmdProducts(ctx, positional, opts); break
    case 'chats': out = cmdChats(ctx, positional, opts); break
    case 'ai-chats': out = cmdAiChats(ctx, positional, opts); break
    case 'notes': out = cmdNotes(ctx, positional, opts); break
    default: throw new Error(`未知命令「${cmd}」，可用命令见 --help`)
  }
  if (opts.json) console.log(JSON.stringify(out.data, null, 2))
  else console.log(out.lines.join('\n'))
}

try {
  main()
} catch (e) {
  console.error('错误：' + (e && e.message ? e.message : e))
  process.exit(1)
}
