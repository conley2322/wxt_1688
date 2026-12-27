// 一键发版：升版本 → 提交 wxt/ 下改动 → 打 tag 推送 → GitHub Actions 打包签名并发布 Release
// 用法：
//   npm run release            自动 +1 patch 版本（1.2.37 → 1.2.38）
//   npm run release -- 1.3.0   指定版本号
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { RELEASE_ID } from './chromium-release.js'

const root = dirname(dirname(fileURLToPath(import.meta.url))) // wxt/
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })

const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

const cmp = (a, b) => {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}
const nextPatch = (v) => {
  const [a, b, c] = v.split('.').map(Number)
  return `${a}.${b}.${c + 1}`
}

const arg = process.argv[2]
const version = (arg || nextPatch(pkg.version)).replace(/^v/, '')
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本号格式应为 x.y.z，收到：${arg}`)
if (cmp(version, pkg.version) <= 0) throw new Error(`新版本 ${version} 必须大于当前版本 ${pkg.version}`)

const tag = `package-v${version}`
try {
  execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tag}`], { cwd: root, stdio: 'pipe' })
  throw new Error(`tag ${tag} 已存在，不能重复发布`)
} catch (e) {
  if (e.message.startsWith('tag ')) throw e
}

// 发版前必须已在产品更新日志里写好本版本记录
const updates = JSON.parse(readFileSync(join(root, 'utils/builtin-updates.json'), 'utf8'))
if (!updates.some(u => u.version === version)) {
  throw new Error(`请先在 wxt/utils/builtin-updates.json 添加 v${version} 的更新记录，再发版`)
}

pkg.version = version
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')

// 只提交 wxt/ 目录下的改动（扩展本体），server/ 等无关改动不会被带进去
git('add', '-A')
git('commit', '-m', `chore(release): v${version}`)
git('tag', tag)
git('push')
git('push', 'origin', tag)

// 构建打包并同步到自建服务器：安装包 zip + update.xml + 更新日志（失败不阻塞发版）
try {
  const outDir = join(root, '.output', 'chrome-mv3')
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' })
  const zipPath = join(root, '.output', `alocs-1688-standalone-${version}-chrome.zip`)
  rmSync(zipPath, { force: true })
  execFileSync('zip', ['-qr', zipPath, '.'], { cwd: outDir })
  const xmlPath = join(root, '.output', 'update.xml')
  writeFileSync(xmlPath, `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${RELEASE_ID}'>
    <updatecheck codebase='http://43.142.148.77:8789/updates/alocs-1688.crx' version='${version}' />
  </app>
</gupdate>
`)
  execFileSync('ssh', ['newlog-ai', 'mkdir -p /www/alocs-server/data/release'], { stdio: 'pipe' })
  execFileSync('scp', [zipPath, xmlPath, 'newlog-ai:/www/alocs-server/data/release/'], { stdio: 'pipe' })
  execFileSync('scp', [join(root, 'utils/builtin-updates.json'), 'newlog-ai:/www/alocs-server/data/builtin-updates.json'], { stdio: 'pipe' })
  console.log('安装包、更新清单、更新日志已同步到服务器')
} catch (e) {
  console.warn('同步到服务器失败（不影响 GitHub 发版）:', e.message)
}

console.log(`\n已推送 ${tag}，GitHub Actions 正在打包签名并发布 Release。`)
console.log('查看进度：https://github.com/conley2322/wxt_1688/actions')
console.log(`发布完成后同事的 Chrome 会自动更新到 v${version}，无需任何操作。`)
