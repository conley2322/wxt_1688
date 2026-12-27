// Express 入口
import express from 'express'
import cors from 'cors'
import compression from 'compression'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import routes from './routes/index.js'
import { dbMiddleware } from './middleware/index.js'
import { config } from './config/index.js'
import { db } from './config/database.js'
import { ensureAdminBootstrap } from './utils/adminBootstrap.js'

const app = express()
const __dirname = dirname(fileURLToPath(import.meta.url))

app.use(cors()) // 局域网内任意机器可访问（反射请求来源）
app.use(compression()) // JSON 压缩，明显降低同步流量
app.use(express.json({ limit: '20mb' })) // 批量同步可能携带较多流水
app.use(dbMiddleware)

// 扩展更新源：update.xml 与安装包 zip（发版脚本自动同步到 data/release）
app.use('/updates', express.static(join(process.cwd(), 'data', 'release')))

// 服务器端极简管理页：仅用于首次设置管理员
app.get('/admin', (_req, res) => res.sendFile(join(__dirname, '../public/admin.html')))

app.use(routes)

// 根路径健康检查（扩展端测试连接用）
app.get('/', (_req, res) => {
  res.json({ code: 200, data: { name: 'ALOCS-1688 Server', version: '0.5.0' } })
})

// 未匹配的 /api/* 一律返回 JSON（避免 Express 默认 404 返回 HTML，前端 JSON 解析时报错）
app.use('/api', (_req, res) => {
  res.status(404).json({ code: 404, message: '接口不存在或插件版本过旧，请更新插件' })
})

// 统一错误处理：请求体解析失败 / 未捕获异常也返回 JSON
app.use((err, _req, res, _next) => {
  if (res.headersSent) return
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ code: 400, message: '请求体不是合法的 JSON' })
  }
  console.error('[ALOCS-Server] 未处理错误:', err)
  res.status(500).json({ code: 500, message: err?.message || '服务器内部错误' })
})

const bootstrap = ensureAdminBootstrap(db)

app.listen(config.port, () => {
  console.log(`[ALOCS-Server] 已启动 — http://0.0.0.0:${config.port}`)
  if (bootstrap.password) {
    console.log(`[ALOCS-Server] 尚未设置管理员，请打开 http://<服务器IP>:${config.port}/admin`)
    console.log(`[ALOCS-Server] 初始管理密码：${bootstrap.password}`)
  } else if (!bootstrap.hasAdmin) {
    console.log('[ALOCS-Server] 尚未设置管理员；如需重置初始管理密码请执行：npm run reset-admin')
  }
})
