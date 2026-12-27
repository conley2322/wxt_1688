// 首次初始化管理员：随机生成初始管理密码（打印到服务器控制台），在 /admin 页面选用一次后失效
import { randomBytes } from 'node:crypto'
import { hashPassword, verifyPassword } from './password.js'

const INIT_KEY = 'admin_initial_password_hash'

export function hasAdmin(rawDb) {
  return !!rawDb.prepare('SELECT id FROM users WHERE is_admin = 1 LIMIT 1').get()
}

export function generateInitialAdminPassword(rawDb) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(8)
  let pwd = ''
  for (let i = 0; i < 8; i++) pwd += alphabet[bytes[i] % alphabet.length]
  rawDb.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(INIT_KEY, hashPassword(pwd), Date.now())
  return pwd
}

// 启动时调用：没有管理员且没有初始密码时生成；返回新生成的明文密码（仅当次）
export function ensureAdminBootstrap(rawDb) {
  if (hasAdmin(rawDb)) {
    rawDb.prepare('DELETE FROM settings WHERE key = ?').run(INIT_KEY)
    return { hasAdmin: true, password: '' }
  }
  const existing = rawDb.prepare('SELECT value FROM settings WHERE key = ?').get(INIT_KEY)
  if (existing) return { hasAdmin: false, password: '' }
  const password = generateInitialAdminPassword(rawDb)
  return { hasAdmin: false, password }
}

export function verifyInitialAdminPassword(rawDb, password) {
  const row = rawDb.prepare('SELECT value FROM settings WHERE key = ?').get(INIT_KEY)
  if (!row) return false
  return verifyPassword(String(password || ''), row.value)
}

export function consumeInitialAdminPassword(rawDb) {
  rawDb.prepare('DELETE FROM settings WHERE key = ?').run(INIT_KEY)
}
