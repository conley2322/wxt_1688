#!/usr/bin/env node
// ALOCS-1688 Skill 拉取脚本：通过 Chrome DevTools Protocol (CDP) 从 QQ 浏览器扩展实时导出数据
// 前提：QQ 浏览器以 --remote-debugging-port=9222 启动（见 SKILL.md「启动方式」），且插件已启用
// 用法：node pull.js [--port 9222] [--out <file>] [--ext-id <id>] [--json]

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn, execFileSync } = require('node:child_process')

const DEFAULT_PORT = 9222
const DEFAULT_EXT_ID = 'omlkcfhmicbbekplnfclgnpldachonoo'
const STORE_NAMES = [
  'profile', 'products', 'view_records', 'appear_records', 'suppliers',
  'comments', 'updates', 'operation_logs', 'remote_snapshot', 'chat_messages',
]

const HELP = `ALOCS-1688 Skill 拉取脚本（CDP）

从正在运行的 QQ 浏览器里读取插件数据（IndexedDB + AI 对话），保存为本地 JSON。

用法：
  node pull.js [选项]

选项：
  --port <n>        QQ 浏览器远程调试端口（默认 9222，也可用环境变量 ALOCS_CDP_PORT）
  --out <path>      输出文件（默认 ~/.alocs-data/latest.json，同时按天归档到 ~/.alocs-data/alocs-backup-YYYY-MM-DD.json）
  --ext-id <id>     插件扩展 ID（默认 om...onoo，也可用环境变量 ALOCS_EXT_ID）
  --launch          连不上调试端口且 QQ 浏览器未运行时，自动带调试端口启动它再拉取
  --json            输出 JSON 摘要
  --help            显示帮助

前提：
  QQ 浏览器需带 --remote-debugging-port=9222 启动（见 SKILL.md）
  示例：open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=9222
`

function parseArgs(argv) {
  const opts = { port: 0, out: '', extId: '', json: false, help: false, launch: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--launch') opts.launch = true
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
    execFileSync('pgrep', ['-x', 'QQBrowser'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// 浏览器没开时自动以调试端口启动（已在运行但没开端口时返回 null）
async function tryLaunchBrowser(port) {
  if (isQQBrowserRunning()) return null
  const child = spawn('open', [
    '-na', '/Applications/QQBrowser.app',
    '--args', `--remote-debugging-port=${port}`,
  ], { detached: true, stdio: 'ignore' })
  child.unref()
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

function localDateStr(d) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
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
      throw new Error(
        `无法连接 QQ 浏览器调试端口 ${port}。` +
        (running
          ? 'QQ 浏览器正在运行但没有开启调试端口：请先退出 QQ 浏览器，再用调试启动器/命令重新打开（见 SKILL.md「启动方式」）。'
          : 'QQ 浏览器未运行：可用 --launch 自动启动，或手动执行：') +
        (running ? '' : `\n  open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=${port}`)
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
  const backup = {
    _meta: {
      app: 'ALOCS-1688-standalone',
      version: 1,
      exportedAt: new Date().toISOString(),
      source: 'skill-cdp',
    },
    ...data,
    ai_supplier_chats: payload.aiChats || {},
  }

  const dataDir = path.join(os.homedir(), '.alocs-data')
  const outPath = opts.out ? path.resolve(opts.out) : path.join(dataDir, 'latest.json')
  const archivePath = path.join(dataDir, `alocs-backup-${localDateStr(new Date())}.json`)
  const json = JSON.stringify(backup)
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(outPath, json)
  if (archivePath !== outPath) fs.writeFileSync(archivePath, json)

  const count = name => (data[name]?.rows || []).length
  const summary = {
    ok: true,
    port,
    exported_at: backup._meta.exportedAt,
    totals: {
      suppliers: count('suppliers'),
      products: count('products'),
      view_records: count('view_records'),
      appear_records: count('appear_records'),
      notes: count('comments'),
      chat_messages: count('chat_messages'),
      ai_chat_suppliers: Object.keys(backup.ai_supplier_chats || {}).length,
    },
    out: outPath,
    archive: archivePath,
  }
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const t = summary.totals
    console.log('已从 QQ 浏览器拉取 ALOCS-1688 数据（CDP 实时）')
    console.log(`  供应商 ${t.suppliers}｜商品 ${t.products}｜浏览 ${t.view_records}｜出现 ${t.appear_records}｜备注 ${t.notes}｜聊天 ${t.chat_messages}｜AI 对话供应商 ${t.ai_chat_suppliers}`)
    console.log(`  输出：${outPath}`)
    console.log(`  归档：${archivePath}`)
  }
}

main().catch((e) => {
  console.error('错误：' + (e && e.message ? e.message : e))
  process.exit(1)
})
