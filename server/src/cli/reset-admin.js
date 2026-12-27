// 命令行工具：
//   尚未设置管理员：npm run reset-admin → 生成新的初始管理密码
//   已有管理员忘记密码：npm run reset-admin -- <账号> <新密码> → 重置该账号密码并设为管理员
import { db } from '../config/database.js'
import { initDatabase } from '../database/init.js'
import { generateInitialAdminPassword, hasAdmin } from '../utils/adminBootstrap.js'
import { hashPassword } from '../utils/password.js'

initDatabase(db)

const [username, newPassword] = process.argv.slice(2)

if (hasAdmin(db)) {
  if (!username || !newPassword) {
    console.log('已存在管理员，无需初始管理密码。')
    console.log('如需重置某个账号的密码并设为管理员：npm run reset-admin -- <账号> <新密码>')
    process.exit(0)
  }
  const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username)
  if (!user) {
    console.log('账号不存在：' + username)
    process.exit(1)
  }
  db.prepare('UPDATE users SET is_admin = 1, disabled = 0, password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id)
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id)
  console.log(`已重置 ${username} 的密码并设为管理员（该账号需重新登录）`)
  process.exit(0)
}

const password = generateInitialAdminPassword(db)
console.log('已生成新的初始管理密码（旧的已失效）')
console.log(`初始管理密码：${password}`)
console.log('打开 http://<服务器IP>:3000/admin 输入该密码，选择一个用户设为管理员')
process.exit(0)
