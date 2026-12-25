#!/usr/bin/env node
// ALOCS-1688 Skill 拉取脚本：通过 Chrome DevTools Protocol (CDP) 从 QQ 浏览器扩展实时导出数据
// 前提：QQ 浏览器以 --remote-debugging-port=9222 启动（见 SKILL.md「启动方式」），且插件已启用
// 用法：node pull.js [--port 9222] [--out <file>] [--ext-id <id>] [--json]

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn, execFileSync } = require('node:child_process')

const { openSqlite } = require('./sqlite.js')

const DEFAULT_PORT = 9222
const DEFAULT_EXT_ID = 'omlkcfhmicbbekplnfclgnpldachonoo'
const STORE_NAMES = [
  'profile', 'products', 'view_records', 'appear_records', 'suppliers',
  'comments', 'updates', 'operation_logs', 'remote_snapshot', 'chat_messages',
]

const HELP = `ALOCS-1688 Skill 拉取脚本（CDP）

从正在运行的 QQ 浏览器里读取插件数据（IndexedDB + AI 对话），保存为本地 SQLite（~/.alocs-data/alocs.sqlite）。

用法：
  node pull.js [选项]

选项：
  --port <n>        QQ 浏览器远程调试端口（默认 9222，也可用环境变量 ALOCS_CDP_PORT）
  --out <path>      输出 SQLite 路径（默认 ~/.alocs-data/alocs.sqlite）
  --write-json      同时写一份 ~/.alocs-data/latest.json（兼容旧工具/手动查看）
  --with-images     保留聊天图片内嵌 base64（默认保留图片 URL，去掉 base64 src，文件小很多）
  --ext-id <id>     插件扩展 ID（默认 om...onoo，也可用环境变量 ALOCS_EXT_ID）
  --launch          连不上调试端口且 QQ 浏览器未运行时，自动带调试端口启动它再拉取
  --json            输出 JSON 摘要
  --help            显示帮助

前提：
  QQ 浏览器需带 --remote-debugging-port=9222 启动（见 SKILL.md）
  macOS：open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=9222
  Windows：scripts\\start-qqbrowser-debug.bat（或 QQBrowser.exe --remote-debugging-port=9222）
`

function parseArgs(argv) {
  const opts = { port: 0, out: '', extId: '', json: false, help: false, launch: false, withImages: false, writeJson: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--launch') opts.launch = true
    else if (a === '--with-images') opts.withImages = true
    else if (a === '--write-json') opts.writeJson = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--port') opts.port = Number(argv[++i]) || 0
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7)) || 0
    else if (a === '--out') opts.out = argv[++i] || ''
    else if (a.startsWith('--out=')) opts.out = a.slice(6)
    else if (a === '--ext-id') opts.extId = argv[++i] || ''
    else if (a.startsWith('--ext-id=')) opts.extId = a.slice(9)
  }
  return opts
}

async function getJSON(url, timeoutMs = 3000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function isQQBrowserRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq QQBrowser.exe'], { encoding: 'utf8' })
      return /QQBrowser\.exe/i.test(out)
    }
    execFileSync('pgrep', ['-x', 'QQBrowser'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function findQQBrowserExe() {
  if (process.platform !== 'win32') return ''
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files'
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
  const local = process.env.LOCALAPPDATA || ''
  const candidates = [
    path.join(pf, 'Tencent', 'QQBrowser', 'QQBrowser.exe'),
    path.join(pf86, 'Tencent', 'QQBrowser', 'QQBrowser.exe'),
    path.join(pf86, 'Tencent', 'QQBrowser', 'Application', 'QQBrowser.exe'),
    local && path.join(local, 'Tencent', 'QQBrowser', 'Application', 'QQBrowser.exe'),
    local && path.join(local, 'Tencent', 'QQBrowser', 'QQBrowser.exe'),
  ].filter(Boolean)
  return candidates.find(p => fs.existsSync(p)) || ''
}

function launchQQBrowser(port) {
  const args = [`--remote-debugging-port=${port}`, '--restore-last-session']
  if (process.platform === 'win32') {
    const exe = findQQBrowserExe()
    if (!exe) throw new Error(`未找到 QQBrowser.exe，请手动以 --remote-debugging-port=${port} 启动 QQ 浏览器（或运行 scripts/start-qqbrowser-debug.bat）`)
    const child = spawn(exe, args, { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  if (process.platform === 'darwin') {
    const child = spawn('open', [
      '-na', '/Applications/QQBrowser.app',
      '--args', ...args,
    ], { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  throw new Error(`当前系统不支持自动启动 QQ 浏览器，请手动加 --remote-debugging-port=${port} 启动`)
}

// 浏览器没开时自动以调试端口启动（已在运行但没开端口时返回 null）
async function tryLaunchBrowser(port) {
  if (isQQBrowserRunning()) return null
  launchQQBrowser(port)
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500))
    try {
      return await getJSON(`http://127.0.0.1:${port}/json/version`, 1000)
    } catch { /* wait */ }
  }
  return null
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.ws = null
    this.seq = 0
    this.pending = new Map()
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl)
      this.ws = ws
      let opened = false
      ws.addEventListener('open', () => { opened = true; resolve() })
      ws.addEventListener('error', () => { if (!opened) reject(new Error('CDP WebSocket 连接失败')) })
      ws.addEventListener('message', (ev) => {
        let msg
        try { msg = JSON.parse(String(ev.data)) } catch { return }
        if (!msg.id || !this.pending.has(msg.id)) return
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else p.resolve(msg.result)
      })
      ws.addEventListener('close', () => {
        for (const p of this.pending.values()) {
          clearTimeout(p.timer)
          p.reject(new Error('CDP 连接已关闭'))
        }
        this.pending.clear()
      })
    })
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 调用超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    try { this.ws?.close() } catch { /* ignore */ }
  }
}

// 在扩展后台页面上下文里执行：读取 IndexedDB 全部 store + storage.local 的 AI 对话
async function extractInPage(storeNames) {
  const DB_NAME = 'alocs-local'
  const openReq = indexedDB.open(DB_NAME)
  const db = await new Promise((resolve, reject) => {
    openReq.onsuccess = () => resolve(openReq.result)
    openReq.onerror = () => reject(openReq.error || new Error('打开本地数据库失败'))
  })
  const data = {}
  for (const name of storeNames) {
    if (!db.objectStoreNames.contains(name)) {
      data[name] = { rows: [] }
      continue
    }
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(name, 'readonly')
      const req = tx.objectStore(name).getAll()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    data[name] = { rows }
  }
  db.close()
  let aiChats = {}
  try {
    const stored = await chrome.storage.local.get('aiSupplierChats')
    const v = stored && stored.aiSupplierChats
    if (v && typeof v === 'object' && !Array.isArray(v)) aiChats = v
  } catch { /* ignore */ }
  return JSON.stringify({ data, aiChats })
}

function sqlValue(v) {
  if (v === undefined || v === null) return null
  if (typeof v === 'object') return JSON.stringify(v)
  return v
}

// 把拉取到的数据写成 SQLite（原子替换：先写 .tmp 再 rename）
function writeSqlite(dbPath, data, meta, aiChats, withImages) {
  const tmpPath = dbPath + '.tmp'
  for (const p of [tmpPath, tmpPath + '-journal', tmpPath + '-wal', tmpPath + '-shm']) {
    try { fs.unlinkSync(p) } catch { /* ignore */ }
  }
  const db = openSqlite(tmpPath, false)
  try {
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE profile (nickname TEXT, avatar_color TEXT);
      CREATE TABLE products (offer_id TEXT PRIMARY KEY, title TEXT, main_img_url TEXT, supplier_name TEXT, created_at INTEGER);
      CREATE TABLE suppliers (name TEXT PRIMARY KEY, address TEXT, member_id TEXT, login_ids TEXT, year TEXT, archive_info TEXT, profile_updated_at INTEGER, created_at INTEGER, raw TEXT);
      CREATE TABLE comments (id TEXT PRIMARY KEY, kind TEXT, target TEXT, text TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE view_records (offer_id TEXT, viewed_at INTEGER);
      CREATE TABLE appear_records (offer_id TEXT, appeared_at INTEGER);
      CREATE TABLE chat_messages (id TEXT PRIMARY KEY, conversation_code TEXT, login_id TEXT, display_name TEXT, supplier_name TEXT, sender TEXT, nick TEXT, time TEXT, ts INTEGER, text TEXT, image_count INTEGER, images TEXT);
      CREATE TABLE updates (id TEXT PRIMARY KEY, version TEXT, title TEXT, content TEXT, status TEXT, created_by TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE operation_logs (action TEXT, detail TEXT, created_at INTEGER);
      CREATE TABLE remote_snapshot (data TEXT);
      CREATE TABLE ai_supplier_chats (supplier_name TEXT, idx INTEGER, id TEXT, role TEXT, text TEXT, at INTEGER);
      CREATE INDEX idx_products_supplier ON products(supplier_name);
      CREATE INDEX idx_chat_supplier ON chat_messages(supplier_name);
      CREATE INDEX idx_chat_ts ON chat_messages(ts);
      CREATE INDEX idx_view_offer ON view_records(offer_id);
      CREATE INDEX idx_appear_offer ON appear_records(offer_id);
      CREATE INDEX idx_comments_target ON comments(kind, target);
    `)
    const rows = name => (data[name]?.rows || [])
    db.exec('BEGIN')
    const insMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    for (const [k, v] of Object.entries(meta)) insMeta.run(k, JSON.stringify(v))
    const insProfile = db.prepare('INSERT INTO profile (nickname, avatar_color) VALUES (?, ?)')
    for (const r of rows('profile')) insProfile.run(sqlValue(r.nickname), sqlValue(r.avatar_color))
    const insProduct = db.prepare('INSERT OR REPLACE INTO products (offer_id, title, main_img_url, supplier_name, created_at) VALUES (?, ?, ?, ?, ?)')
    for (const r of rows('products')) {
      insProduct.run(sqlValue(r.offer_id), sqlValue(r.title), sqlValue(r.main_img_url), sqlValue(r.supplier_name), sqlValue(r.created_at))
    }
    const insSupplier = db.prepare('INSERT OR REPLACE INTO suppliers (name, address, member_id, login_ids, year, archive_info, profile_updated_at, created_at, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const r of rows('suppliers')) {
      insSupplier.run(
        sqlValue(r.name), sqlValue(r.address), sqlValue(r.memberId), sqlValue(r.loginIds),
        sqlValue(r.year), sqlValue(r.archive_info), sqlValue(r.profile_updated_at), sqlValue(r.created_at), JSON.stringify(r)
      )
    }
    const insComment = db.prepare('INSERT OR REPLACE INTO comments (id, kind, target, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    for (const r of rows('comments')) {
      insComment.run(sqlValue(r.id), sqlValue(r.kind), sqlValue(r.target), sqlValue(r.text), sqlValue(r.created_at), sqlValue(r.updated_at))
    }
    const insView = db.prepare('INSERT INTO view_records (offer_id, viewed_at) VALUES (?, ?)')
    for (const r of rows('view_records')) insView.run(sqlValue(r.offer_id), sqlValue(r.viewed_at))
    const insAppear = db.prepare('INSERT INTO appear_records (offer_id, appeared_at) VALUES (?, ?)')
    for (const r of rows('appear_records')) insAppear.run(sqlValue(r.offer_id), sqlValue(r.appeared_at))
    const insChat = db.prepare('INSERT OR REPLACE INTO chat_messages (id, conversation_code, login_id, display_name, supplier_name, sender, nick, time, ts, text, image_count, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const r of rows('chat_messages')) {
      const imgs = Array.isArray(r.images) ? r.images : []
      const imgCount = Number(r.image_count) || imgs.length
      insChat.run(
        sqlValue(r.id), sqlValue(r.conversation_code), sqlValue(r.login_id), sqlValue(r.display_name),
        sqlValue(r.supplier_name), sqlValue(r.sender), sqlValue(r.nick), sqlValue(r.time), sqlValue(r.ts),
        sqlValue(r.text), imgCount, imgs.length ? JSON.stringify(imgs) : null
      )
    }
    const insUpdate = db.prepare('INSERT OR REPLACE INTO updates (id, version, title, content, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    for (const r of rows('updates')) {
      insUpdate.run(sqlValue(r.id), sqlValue(r.version), sqlValue(r.title), sqlValue(r.content), sqlValue(r.status), sqlValue(r.created_by), sqlValue(r.created_at), sqlValue(r.updated_at))
    }
    const insLog = db.prepare('INSERT INTO operation_logs (action, detail, created_at) VALUES (?, ?, ?)')
    for (const r of rows('operation_logs')) insLog.run(sqlValue(r.action), sqlValue(r.detail), sqlValue(r.created_at))
    const insSnapshot = db.prepare('INSERT INTO remote_snapshot (data) VALUES (?)')
    for (const r of rows('remote_snapshot')) insSnapshot.run(JSON.stringify(r))
    const insAi = db.prepare('INSERT INTO ai_supplier_chats (supplier_name, idx, id, role, text, at) VALUES (?, ?, ?, ?, ?, ?)')
    for (const [name, msgs] of Object.entries(aiChats || {})) {
      ;(Array.isArray(msgs) ? msgs : []).forEach((m, i) => {
        insAi.run(name, i, sqlValue(m?.id), sqlValue(m?.role), sqlValue(m?.text), Number(m?.at ?? m?.ts) || null)
      })
    }
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    try { db.close() } catch { /* ignore */ }
    try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
    throw new Error('写入 SQLite 失败：' + (e.message || e))
  }
  db.close()
  fs.renameSync(tmpPath, dbPath)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP)
    return
  }
  const port = opts.port || Number(process.env.ALOCS_CDP_PORT) || DEFAULT_PORT
  const base = `http://127.0.0.1:${port}`
  let version
  try {
    version = await getJSON(base + '/json/version')
  } catch {
    if (opts.launch) version = await tryLaunchBrowser(port)
    if (!version) {
      const running = isQQBrowserRunning()
      const manualCmd = process.platform === 'win32'
        ? 'scripts\\start-qqbrowser-debug.bat'
        : `open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=${port}`
      throw new Error(
        `无法连接 QQ 浏览器调试端口 ${port}。` +
        (running
          ? 'QQ 浏览器正在运行但没有开启调试端口：请先退出 QQ 浏览器，再用调试启动器/命令重新打开（见 SKILL.md「启动方式」）。'
          : 'QQ 浏览器未运行：可用 --launch 自动启动，或手动执行：') +
        (running ? '' : `\n  ${manualCmd}`)
      )
    }
  }

  const extId = opts.extId || process.env.ALOCS_EXT_ID || DEFAULT_EXT_ID
  const adminUrl = `chrome-extension://${extId}/admin.html`
  let targets = await getJSON(base + '/json/list')
  let page = targets.find(t => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith(adminUrl))
  let created = false
  let browserCdp = null

  if (!page) {
    browserCdp = new CDP(version.webSocketDebuggerUrl)
    await browserCdp.connect()
    await browserCdp.send('Target.createTarget', { url: adminUrl })
    created = true
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 300))
      targets = await getJSON(base + '/json/list')
      page = targets.find(t => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith(adminUrl))
      if (page && page.webSocketDebuggerUrl) break
    }
    if (!page || !page.webSocketDebuggerUrl) {
      browserCdp.close()
      throw new Error('已请求打开扩展后台页但未找到页面，请确认插件 ALOCS-1688 单机版已安装并启用')
    }
  }

  const cdp = new CDP(page.webSocketDebuggerUrl)
  await cdp.connect()
  let payload
  try {
    // 等页面就绪（扩展 API / IndexedDB 可用）
    let ready = false
    for (let i = 0; i < 20; i++) {
      try {
        const r = await cdp.send('Runtime.evaluate', {
          expression: "typeof chrome !== 'undefined' && !!chrome.storage && !!indexedDB && document.readyState !== 'loading'",
          returnByValue: true,
        })
        if (r.result && r.result.value === true) { ready = true; break }
      } catch { /* retry */ }
      await new Promise(r => setTimeout(r, 250))
    }
    if (!ready) throw new Error('扩展后台页未就绪，无法读取数据')

    const expr = `(${extractInPage.toString()})(${JSON.stringify(STORE_NAMES)})`
    const res = await cdp.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    }, 60000)
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '未知错误'
      throw new Error('页面内读取失败：' + msg)
    }
    if (!res.result || typeof res.result.value !== 'string') throw new Error('页面未返回有效数据')
    payload = JSON.parse(res.result.value)
  } finally {
    cdp.close()
    if (created && browserCdp) {
      try { await browserCdp.send('Target.closeTarget', { targetId: page.id }) } catch { /* ignore */ }
    }
    browserCdp?.close()
  }

  const data = payload.data || {}
  // 聊天图片在插件里是 { url, src }：url 是原图链接，src 是内嵌 base64 副本（占 40MB）。
  // 默认保留 url、去掉 src；需要完整 base64 可加 --with-images
  const chatRowsRaw = data.chat_messages?.rows || []
  const chatRows = chatRowsRaw.map((m) => {
    const imgs = Array.isArray(m.images) ? m.images : []
    if (opts.withImages) return m
    const { images, ...rest } = m
    const urls = imgs
      .map(x => (typeof x === 'string' ? { url: x } : (x && x.url ? { url: x.url } : null)))
      .filter(Boolean)
    return { ...rest, image_count: imgs.length, images: urls }
  })
  const normalized = {
    ...data,
    chat_messages: { ...(data.chat_messages || {}), rows: chatRows },
  }
  const meta = {
    app: 'ALOCS-1688-standalone',
    version: 1,
    exportedAt: new Date().toISOString(),
    source: 'skill-cdp',
  }
  const aiChats = payload.aiChats || {}

  const dataDir = path.join(os.homedir(), '.alocs-data')
  const dbPath = opts.out ? path.resolve(opts.out) : path.join(dataDir, 'alocs.sqlite')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  writeSqlite(dbPath, normalized, meta, aiChats, opts.withImages)

  let jsonPath = ''
  if (opts.writeJson) {
    jsonPath = path.join(dataDir, 'latest.json')
    const backup = { _meta: meta, ...normalized, ai_supplier_chats: aiChats }
    fs.writeFileSync(jsonPath, JSON.stringify(backup))
  }

  const count = name => (normalized[name]?.rows || []).length
  const summary = {
    ok: true,
    port,
    exported_at: meta.exportedAt,
    totals: {
      suppliers: count('suppliers'),
      products: count('products'),
      view_records: count('view_records'),
      appear_records: count('appear_records'),
      notes: count('comments'),
      chat_messages: count('chat_messages'),
      ai_chat_suppliers: Object.keys(aiChats).length,
    },
    sqlite: dbPath,
    ...(jsonPath ? { json: jsonPath } : {}),
    with_images: !!opts.withImages,
  }
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const t = summary.totals
    console.log('已从 QQ 浏览器拉取 ALOCS-1688 数据（CDP 实时）')
    console.log(`  供应商 ${t.suppliers}｜商品 ${t.products}｜浏览 ${t.view_records}｜出现 ${t.appear_records}｜备注 ${t.notes}｜聊天 ${t.chat_messages}｜AI 对话供应商 ${t.ai_chat_suppliers}`)
    console.log(`  输出：${dbPath}（SQLite）`)
    if (jsonPath) console.log(`  JSON：${jsonPath}`)
    if (!opts.withImages) console.log('  提示：默认保留聊天图片 URL（images 列），已去掉内嵌 base64 src；需要完整图片可加 --with-images')
  }
}

main().catch((e) => {
  console.error('错误：' + (e && e.message ? e.message : e))
  process.exit(1)
})
