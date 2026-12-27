// settings 表读写（服务端配置）
export function getSetting(db, key) {
  const row = db.get('SELECT value FROM settings WHERE key = ?', key)
  return row ? row.value : ''
}

export function setSetting(rawDb, key, value) {
  if (value === '' || value === null || value === undefined) {
    rawDb.prepare('DELETE FROM settings WHERE key = ?').run(key)
    return
  }
  rawDb.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), Date.now())
}
