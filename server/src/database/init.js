// 建表（幂等：已存在则跳过）
// 新版数据模型：账号（users/sessions）+ 全局版本号（meta）+ 共享业务表（带 user_id 与 rev）
// 旧版「免注册 token」结构（clients 表）在启动时自动重建为新表
const SCHEMAS = [
  // 用户账号
  `CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    nickname      TEXT NOT NULL,
    avatar_color  TEXT NOT NULL DEFAULT '#8a8f99',
    is_admin      INTEGER NOT NULL DEFAULT 0,
    disabled      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    last_login_at INTEGER
  )`,
  // 登录会话（多设备：一个账号可有多条）
  `CREATE TABLE IF NOT EXISTS sessions (
    token        TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL,
    device_id    TEXT NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  // 服务端配置（管理员初始密码、高德 Key、图库配置等）
  `CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // 全局版本号（增量同步游标）
  `CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  // 商品（按 1688 offer_id 唯一）
  `CREATE TABLE IF NOT EXISTS products (
    offer_id      TEXT PRIMARY KEY,
    title         TEXT NOT NULL DEFAULT '',
    main_img_url  TEXT NOT NULL DEFAULT '',
    supplier_name TEXT NOT NULL DEFAULT '',
    rev           INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL,
    updated_by    INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_products_rev ON products(rev)`,
  `CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(supplier_name)`,
  // 笔记 / 备注（UUID 主键，deleted 为删除标记）
  `CREATE TABLE IF NOT EXISTS comments (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,
    target      TEXT NOT NULL,
    user_id     INTEGER NOT NULL,
    nickname    TEXT NOT NULL DEFAULT '',
    text        TEXT NOT NULL DEFAULT '',
    member_id   TEXT NOT NULL DEFAULT '',
    aliases     TEXT NOT NULL DEFAULT '[]',
    merged_into TEXT,
    rev         INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER,
    deleted     INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_comments_kind_target ON comments(kind, target)`,
  `CREATE INDEX IF NOT EXISTS idx_comments_rev ON comments(rev)`,
  // 浏览流水（多设备去重键：user_id + device_id + client_row_id）
  `CREATE TABLE IF NOT EXISTS view_records (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    offer_id      TEXT NOT NULL,
    user_id       INTEGER NOT NULL,
    device_id     TEXT NOT NULL DEFAULT '',
    client_row_id INTEGER NOT NULL,
    viewed_at     INTEGER NOT NULL,
    duration      INTEGER NOT NULL DEFAULT 0,
    rev           INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, device_id, client_row_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_view_offer ON view_records(offer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_view_user ON view_records(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_view_rev ON view_records(rev)`,
  // 出现流水
  `CREATE TABLE IF NOT EXISTS appear_records (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    offer_id      TEXT NOT NULL,
    user_id       INTEGER NOT NULL,
    device_id     TEXT NOT NULL DEFAULT '',
    client_row_id INTEGER NOT NULL,
    appeared_at   INTEGER NOT NULL,
    rev           INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, device_id, client_row_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_appear_offer ON appear_records(offer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_appear_user ON appear_records(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_appear_rev ON appear_records(rev)`,
  // 供应商档案
  `CREATE TABLE IF NOT EXISTS suppliers (
    name                TEXT PRIMARY KEY,
    member_id           TEXT NOT NULL DEFAULT '',
    login_ids           TEXT NOT NULL DEFAULT '[]',
    address             TEXT NOT NULL DEFAULT '',
    brief_address       TEXT NOT NULL DEFAULT '',
    year                TEXT NOT NULL DEFAULT '',
    archive_info        TEXT NOT NULL DEFAULT '',
    business_info       TEXT NOT NULL DEFAULT '',
    factory_info        TEXT NOT NULL DEFAULT '',
    archive_info_meta   TEXT NOT NULL DEFAULT '',
    business_info_meta  TEXT NOT NULL DEFAULT '',
    factory_info_meta   TEXT NOT NULL DEFAULT '',
    address_meta        TEXT NOT NULL DEFAULT '',
    factory_score       INTEGER,
    factory_level       TEXT NOT NULL DEFAULT '',
    factory_reasons     TEXT NOT NULL DEFAULT '[]',
    geo                 TEXT NOT NULL DEFAULT '',
    profile_updated_at  INTEGER,
    rev                 INTEGER NOT NULL DEFAULT 0,
    updated_at          INTEGER NOT NULL,
    updated_by          INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_suppliers_rev ON suppliers(rev)`,
  `CREATE INDEX IF NOT EXISTS idx_suppliers_member ON suppliers(member_id)`,
  // 快捷话术库
  `CREATE TABLE IF NOT EXISTS quotes (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    text       TEXT NOT NULL,
    sort       INTEGER NOT NULL DEFAULT 0,
    rev        INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER,
    deleted    INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_quotes_rev ON quotes(rev)`,
  // 旺旺聊天记录（可选共享，只存图片 URL）
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id                TEXT PRIMARY KEY,
    user_id           INTEGER NOT NULL,
    conversation_code TEXT NOT NULL DEFAULT '',
    login_id          TEXT NOT NULL DEFAULT '',
    display_name      TEXT NOT NULL DEFAULT '',
    supplier_name     TEXT NOT NULL DEFAULT '',
    sender            TEXT NOT NULL DEFAULT 'them',
    nick              TEXT NOT NULL DEFAULT '',
    time              TEXT NOT NULL DEFAULT '',
    ts                INTEGER NOT NULL,
    text              TEXT NOT NULL DEFAULT '',
    images            TEXT NOT NULL DEFAULT '[]',
    links             TEXT NOT NULL DEFAULT '[]',
    rev               INTEGER NOT NULL DEFAULT 0,
    saved_at          INTEGER NOT NULL,
    deleted           INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_supplier ON chat_messages(supplier_name)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_rev ON chat_messages(rev)`,
  // AI 对话（按用户 + 供应商）
  `CREATE TABLE IF NOT EXISTS ai_chats (
    user_id       INTEGER NOT NULL,
    supplier_name TEXT NOT NULL,
    messages      TEXT NOT NULL DEFAULT '[]',
    rev           INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL,
    PRIMARY KEY (user_id, supplier_name)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_chats_rev ON ai_chats(rev)`,
  // 团队公告 / 更新记录
  `CREATE TABLE IF NOT EXISTS updates (
    id         TEXT PRIMARY KEY,
    version    TEXT NOT NULL DEFAULT '',
    title      TEXT NOT NULL DEFAULT '',
    content    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'published',
    created_by INTEGER,
    rev        INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER,
    deleted    INTEGER NOT NULL DEFAULT 0
  )`,
  // 高德地理编码共享缓存
  `CREATE TABLE IF NOT EXISTS geo_cache (
    norm_address TEXT PRIMARY KEY,
    lng          REAL NOT NULL,
    lat          REAL NOT NULL,
    level        TEXT NOT NULL DEFAULT '',
    accurate     INTEGER NOT NULL DEFAULT 0,
    formatted    TEXT NOT NULL DEFAULT '',
    adcode       TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT '',
    user_id      INTEGER,
    updated_at   INTEGER NOT NULL
  )`,
]

// 旧版（免注册 token 结构）存在时直接重建：数据归属依赖账号，无法平滑迁移
const LEGACY_TABLES = ['clients', 'products', 'view_records', 'appear_records', 'comments']

export function initDatabase(database) {
  const hasLegacy = database.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='clients'"
  ).get()
  const hasUsers = database.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='users'"
  ).get()
  if (hasLegacy && !hasUsers) {
    for (const t of LEGACY_TABLES) database.exec(`DROP TABLE IF EXISTS ${t}`)
    console.warn('[ALOCS-Server] 检测到旧版数据结构（免注册 token），已重建为账号版数据表')
  }
  for (const sql of SCHEMAS) database.exec(sql)
}
