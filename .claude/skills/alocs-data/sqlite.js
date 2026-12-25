// SQLite 适配层：Node 22+ 用内置 node:sqlite；Bun 编译的独立二进制用 bun:sqlite
// 两者 API 基本一致（prepare().run/all、exec、close），供 pull.js / query.js 共用

function openSqlite(file, readOnly) {
  if (typeof Bun !== 'undefined') {
    const { Database } = require('bun:sqlite')
    return readOnly ? new Database(file, { readonly: true }) : new Database(file, { create: true })
  }
  // 动态拼接模块名，避免 Bun 打包器静态解析 node:sqlite
  const name = 'node:' + 'sqlite'
  const origEmitWarning = process.emitWarning
  process.emitWarning = function (warning, ...args) {
    const msg = typeof warning === 'string' ? warning : (warning && warning.message) || ''
    if (String(msg).includes('SQLite is an experimental feature')) return
    return origEmitWarning.call(process, warning, ...args)
  }
  let DatabaseSync
  try {
    ;({ DatabaseSync } = require(name))
  } catch {
    throw new Error('读写 SQLite 需要 Node 22+（当前 ' + process.version + '），或使用 skill 的独立二进制版本')
  } finally {
    process.emitWarning = origEmitWarning
  }
  if (!readOnly) return new DatabaseSync(file)
  return new DatabaseSync(file, { readOnly: true })
}

module.exports = { openSqlite }
