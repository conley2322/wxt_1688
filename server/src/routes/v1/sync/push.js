// 批量增量推送：商品 / 笔记 / 浏览与出现流水 / 供应商档案 / 话术 / 聊天 / AI 对话
// 全部幂等可重放；每条变更取全局递增 rev，客户端据此做增量拉取
import { Router } from 'express'
import { authMiddleware } from '../../../middleware/index.js'
import { nextRev, currentRev } from '../../../utils/rev.js'
import { mergeSupplier, toMs } from '../../../utils/supplierMerge.js'

const router = Router()

const num = (v, d = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}
const safeArr = (v) => {
  if (Array.isArray(v)) return v
  try {
    const o = JSON.parse(v || '[]')
    return Array.isArray(o) ? o : []
  } catch {
    return []
  }
}
const safeObjStr = (v) => {
  if (!v) return ''
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v)
  } catch {
    return ''
  }
}

// POST /api/v1/sync/push
router.post('/', authMiddleware, (req, res) => {
  const userId = req.user.id
  const deviceId = String(req.body?.device_id || req.user.device_id || '').trim().slice(0, 64)
  const b = req.body || {}
  const products = Array.isArray(b.products) ? b.products.slice(0, 2000) : []
  const comments = Array.isArray(b.comments) ? b.comments.slice(0, 2000) : []
  const viewRecords = Array.isArray(b.view_records) ? b.view_records.slice(0, 5000) : []
  const appearRecords = Array.isArray(b.appear_records) ? b.appear_records.slice(0, 5000) : []
  const suppliers = Array.isArray(b.suppliers) ? b.suppliers.slice(0, 500) : []
  const quotes = Array.isArray(b.quotes) ? b.quotes.slice(0, 500) : []
  const chatMessages = Array.isArray(b.chat_messages) ? b.chat_messages.slice(0, 2000) : []
  const aiChats = Array.isArray(b.ai_chats) ? b.ai_chats.slice(0, 100) : []

  const counts = {
    products: 0, comments: 0, view_records: 0, appear_records: 0,
    suppliers: 0, quotes: 0, chat_messages: 0, ai_chats: 0,
  }

  const run = req.rawDb.transaction(() => {
    const now = Date.now()

    // ── 商品 ──
    for (const p of products) {
      const offerId = String(p?.offer_id || '').trim()
      if (!offerId) continue
      const title = String(p.title || '').slice(0, 300)
      const img = String(p.main_img_url || '').slice(0, 1000)
      const sup = String(p.supplier_name || '').trim().slice(0, 200)
      const exist = req.db.get('SELECT * FROM products WHERE offer_id = ?', offerId)
      if (!exist) {
        const rev = nextRev(req.rawDb)
        req.db.run(
          'INSERT INTO products (offer_id, title, main_img_url, supplier_name, rev, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
          offerId, title, img, sup, rev, now, userId
        )
        counts.products++
      } else {
        const next = {
          title: title || exist.title,
          main_img_url: img || exist.main_img_url,
          supplier_name: sup || exist.supplier_name,
        }
        if (next.title !== exist.title || next.main_img_url !== exist.main_img_url || next.supplier_name !== exist.supplier_name) {
          const rev = nextRev(req.rawDb)
          req.db.run(
            'UPDATE products SET title = ?, main_img_url = ?, supplier_name = ?, rev = ?, updated_at = ?, updated_by = ? WHERE offer_id = ?',
            next.title, next.main_img_url, next.supplier_name, rev, now, userId, offerId
          )
          counts.products++
        }
      }
    }

    // ── 笔记 / 备注（只允许本人改自己的记录）──
    for (const c of comments) {
      const id = String(c?.id || '').trim()
      if (!id) continue
      const kind = String(c.kind || 'product')
      const target = String(c.target || '')
      const text = String(c.text || '')
      const memberId = String(c.member_id || '')
      const aliases = JSON.stringify(safeArr(c.aliases))
      const mergedInto = c.merged_into ? String(c.merged_into) : null
      const deleted = c.deleted ? 1 : 0
      const createdAt = toMs(c.created_at) || now
      const updatedAt = c.updated_at ? toMs(c.updated_at) : null
      const exist = req.db.get('SELECT * FROM comments WHERE id = ?', id)
      if (!exist) {
        const rev = nextRev(req.rawDb)
        req.db.run(`
          INSERT INTO comments (id, kind, target, user_id, nickname, text, member_id, aliases, merged_into, rev, created_at, updated_at, deleted)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, id, kind, target, userId, req.user.nickname, text, memberId, aliases, mergedInto, rev, createdAt, updatedAt, deleted)
        counts.comments++
      } else if (exist.user_id === userId) {
        const changed = exist.text !== text || exist.member_id !== memberId || exist.aliases !== aliases
          || String(exist.merged_into || '') !== String(mergedInto || '') || Number(exist.deleted) !== deleted
          || exist.nickname !== req.user.nickname
        if (changed) {
          const rev = nextRev(req.rawDb)
          req.db.run(`
            UPDATE comments SET kind = ?, target = ?, nickname = ?, text = ?, member_id = ?, aliases = ?,
              merged_into = ?, deleted = ?, updated_at = ?, rev = ?
            WHERE id = ?
          `, kind, target, req.user.nickname, text, memberId, aliases, mergedInto, deleted, updatedAt || now, rev, id)
          counts.comments++
        }
      }
    }

    // ── 浏览流水（多设备去重键；同一条可后续补 duration）──
    for (const r of viewRecords) {
      const offerId = String(r?.offer_id || '').trim()
      const clientRowId = num(r?.client_row_id, -1)
      if (!offerId || clientRowId < 0) continue
      const info = req.db.run(`
        INSERT OR IGNORE INTO view_records (offer_id, user_id, device_id, client_row_id, viewed_at, duration, rev)
        VALUES (?, ?, ?, ?, ?, ?, 0)
      `, offerId, userId, deviceId, clientRowId, toMs(r.viewed_at) || now, Math.max(0, num(r.duration, 0)))
      if (info.changes) {
        const rev = nextRev(req.rawDb)
        req.db.run('UPDATE view_records SET rev = ? WHERE id = ?', rev, info.lastInsertRowid)
        counts.view_records++
      } else if (num(r.duration, 0) > 0) {
        const ex = req.db.get(
          'SELECT id, duration FROM view_records WHERE user_id = ? AND device_id = ? AND client_row_id = ?',
          userId, deviceId, clientRowId
        )
        if (ex && num(r.duration, 0) > ex.duration) {
          const rev = nextRev(req.rawDb)
          req.db.run('UPDATE view_records SET duration = ?, rev = ? WHERE id = ?', num(r.duration, 0), rev, ex.id)
          counts.view_records++
        }
      }
    }

    // ── 出现流水 ──
    for (const r of appearRecords) {
      const offerId = String(r?.offer_id || '').trim()
      const clientRowId = num(r?.client_row_id, -1)
      if (!offerId || clientRowId < 0) continue
      const info = req.db.run(`
        INSERT OR IGNORE INTO appear_records (offer_id, user_id, device_id, client_row_id, appeared_at, rev)
        VALUES (?, ?, ?, ?, ?, 0)
      `, offerId, userId, deviceId, clientRowId, toMs(r.appeared_at) || now)
      if (info.changes) {
        const rev = nextRev(req.rawDb)
        req.db.run('UPDATE appear_records SET rev = ? WHERE id = ?', rev, info.lastInsertRowid)
        counts.appear_records++
      }
    }

    // ── 供应商档案（按子块 collected_at 合并）──
    for (const s of suppliers) {
      const r = mergeSupplier(req, req.user, s)
      if (r.changed) counts.suppliers++
    }

    // ── 话术库 ──
    for (const q of quotes) {
      const id = String(q?.id || '').trim()
      const text = String(q?.text || '')
      if (!id || !text) continue
      const deleted = q.deleted ? 1 : 0
      const exist = req.db.get('SELECT * FROM quotes WHERE id = ?', id)
      if (!exist) {
        const rev = nextRev(req.rawDb)
        req.db.run(
          'INSERT INTO quotes (id, user_id, text, sort, rev, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id, userId, text, num(q.sort, 0), rev, toMs(q.created_at) || now, q.updated_at ? toMs(q.updated_at) : null, deleted
        )
        counts.quotes++
      } else if (exist.user_id === userId) {
        const sort = num(q.sort, 0)
        if (exist.text !== text || exist.sort !== sort || Number(exist.deleted) !== deleted) {
          const rev = nextRev(req.rawDb)
          req.db.run('UPDATE quotes SET text = ?, sort = ?, deleted = ?, updated_at = ?, rev = ? WHERE id = ?',
            text, sort, deleted, now, rev, id)
          counts.quotes++
        }
      }
    }

    // ── 聊天记录（只存图片 URL；客户端裁剪后上传）──
    for (const m of chatMessages) {
      const id = String(m?.id || '').trim()
      if (!id) continue
      const deleted = m.deleted ? 1 : 0
      const images = JSON.stringify(safeArr(m.images).map(x => (typeof x === 'string' ? { url: x } : { url: x?.url || '' })).filter(x => x.url))
      const links = JSON.stringify(safeArr(m.links).map(l => ({ text: String(l?.text || '').slice(0, 80), href: String(l?.href || '').slice(0, 300), offer_id: String(l?.offer_id || '') })))
      const exist = req.db.get('SELECT * FROM chat_messages WHERE id = ?', id)
      if (!exist) {
        const rev = nextRev(req.rawDb)
        req.db.run(`
          INSERT INTO chat_messages (id, user_id, conversation_code, login_id, display_name, supplier_name, sender, nick, time, ts, text, images, links, rev, saved_at, deleted)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, id, userId, String(m.conversation_code || ''), String(m.login_id || ''), String(m.display_name || ''),
          String(m.supplier_name || ''), m.sender === 'me' ? 'me' : 'them', String(m.nick || ''), String(m.time || ''),
          toMs(m.ts) || now, String(m.text || '').slice(0, 2000), images, links, rev, now, deleted)
        counts.chat_messages++
      } else if (exist.user_id === userId) {
        const changed = exist.text !== String(m.text || '').slice(0, 2000) || Number(exist.deleted) !== deleted
          || exist.images !== images || exist.links !== links
        if (changed) {
          const rev = nextRev(req.rawDb)
          req.db.run(
            'UPDATE chat_messages SET text = ?, images = ?, links = ?, deleted = ?, rev = ? WHERE id = ?',
            String(m.text || '').slice(0, 2000), images, links, deleted, rev, id
          )
          counts.chat_messages++
        }
      }
    }

    // ── AI 对话（按用户 + 供应商覆盖）──
    for (const a of aiChats) {
      const supplierName = String(a?.supplier_name || '').trim()
      if (!supplierName) continue
      const messages = JSON.stringify(safeArr(a.messages))
      const exist = req.db.get('SELECT * FROM ai_chats WHERE user_id = ? AND supplier_name = ?', userId, supplierName)
      if (!exist) {
        const rev = nextRev(req.rawDb)
        req.db.run(
          'INSERT INTO ai_chats (user_id, supplier_name, messages, rev, updated_at) VALUES (?, ?, ?, ?, ?)',
          userId, supplierName, messages, rev, now
        )
        counts.ai_chats++
      } else if (exist.messages !== messages) {
        const rev = nextRev(req.rawDb)
        req.db.run('UPDATE ai_chats SET messages = ?, rev = ?, updated_at = ? WHERE user_id = ? AND supplier_name = ?',
          messages, rev, now, userId, supplierName)
        counts.ai_chats++
      }
    }
  })

  try {
    run()
  } catch (e) {
    console.error('[sync/push]', e)
    return res.status(500).json({ code: 500, message: '同步写入失败：' + (e.message || e) })
  }

  res.json({ code: 200, data: { cursor: currentRev(req.db), counts, server_time: Date.now() }, message: '同步成功' })
})

export default router
