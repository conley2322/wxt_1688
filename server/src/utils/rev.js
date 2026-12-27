// 全局版本号：每次业务写入取一个单调递增的 rev，客户端按游标增量拉取
export function nextRev(rawDb) {
  const row = rawDb.prepare(`
    INSERT INTO meta (key, value) VALUES ('rev', '1')
    ON CONFLICT(key) DO UPDATE SET value = CAST(meta.value AS INTEGER) + 1
    RETURNING CAST(value AS INTEGER) AS rev
  `).get()
  return Number(row.rev)
}

export function currentRev(db) {
  const row = db.get("SELECT value FROM meta WHERE key = 'rev'")
  return row ? Number(row.value) : 0
}
