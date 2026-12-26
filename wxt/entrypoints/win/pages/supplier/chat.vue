<script setup>
import { ref, computed, watch } from 'vue'
import { useApiStore } from '@/stores/api/api.js'
import { api } from '@/utils/dataClient.js'
import { classifyChat } from '@/utils/chatFilter.js'

const store = useApiStore()
defineProps({ compact: { type: Boolean, default: false } })
const messages = ref([])
const loading = ref(false)
const hideNoise = ref(true)

const classified = computed(() => classifyChat(messages.value))
const display = computed(() => (hideNoise.value ? classified.value.messages : messages.value))
const summary = computed(() => {
  const list = messages.value
  if (!list.length) return { chatted: false, text: '还没聊过这个供应商' }
  const last = list.reduce((t, m) => Math.max(t, m.ts || 0), 0)
  return { chatted: true, text: `已聊过 · ${list.length} 条 · 最近 ${fmtTime(last)}` }
})

async function load(name) {
  messages.value = []
  if (!name) return
  loading.value = true
  try {
    let list = []
    const res = await api(`/api/v1/chat/messages?supplier_name=${encodeURIComponent(name)}&limit=500`, 'GET')
    if (res.code === 200) list = res.data || []
    // 未识别供应商（记录里 supplier_name 为显示名兜底）按显示名/登录 ID 再捞一遍
    if (!list.length) {
      const all = await api('/api/v1/chat/messages?limit=800', 'GET')
      if (all.code === 200) list = (all.data || []).filter(m => (m.display_name || m.login_id) === name)
    }
    messages.value = list
  } catch (e) {
    console.error('[win 聊天] 加载失败:', e)
  } finally {
    loading.value = false
  }
}

watch(() => store.currentSupplierName, (name) => load(name), { immediate: true })

function fmtTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function preview(m) {
  const text = String(m.text || '').trim()
  if (text) return text
  const tags = []
  if ((m.images || []).length) tags.push(`[图片×${m.images.length}]`)
  if ((m.links || []).length) tags.push(`[商品×${m.links.length}]`)
  return tags.join(' ') || '[空消息]'
}
</script>

<template>
  <div class="sup-chat" :class="{ compact }">
    <div class="sc-head">
      <span class="sc-status" :class="{ chatted: summary.chatted }">
        <i class="sc-dot" />{{ loading ? '加载中…' : summary.text }}
      </span>
      <label class="sc-filter" title="过滤系统提示、自动回复、寒暄等">
        <input v-model="hideNoise" type="checkbox" />
        <span>隐藏无用消息</span>
      </label>
    </div>
    <div v-if="!loading && !messages.length" class="sc-empty">暂无聊天记录（在旺旺客服页收发消息后会自动保存）</div>
    <div v-else-if="!display.length" class="sc-empty">已隐藏全部 {{ messages.length }} 条消息（均为系统提示 / 自动回复 / 寒暄等）</div>
    <div v-else class="sc-list">
      <div
        v-for="m in display"
        :key="m.id || (m.ts + '|' + m.text)"
        class="sc-msg"
        :class="{ me: m.sender === 'me' }"
      >
        <div class="sc-meta">
          <span class="sc-who">{{ m.sender === 'me' ? '我' : '对方' }}</span>
          <span class="sc-time">{{ fmtTime(m.ts) }}</span>
        </div>
        <div class="sc-text">{{ preview(m) }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sup-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.sc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0 6px;
  flex-shrink: 0;
}
.sc-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: #999;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sc-status.chatted {
  color: #52a35b;
}
.sc-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c8cdd5;
  flex-shrink: 0;
}
.sc-status.chatted .sc-dot {
  background: #52a35b;
}
.sc-filter {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-size: 11px;
  color: #888;
  cursor: pointer;
  white-space: nowrap;
}
.sc-filter input {
  margin: 0;
  width: 12px;
  height: 12px;
}
.sc-empty {
  padding: 22px 0;
  text-align: center;
  font-size: 12px;
  color: #aaa;
}
.sc-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}
.sc-msg {
  padding: 5px 8px;
  border-radius: 6px;
  background: #f7f8fa;
  align-self: flex-start;
  max-width: 88%;
}
.sc-msg.me {
  align-self: flex-end;
  background: #eef6ff;
}
.sc-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 1px;
  font-size: 10px;
  color: #999;
  line-height: 1.4;
}
.sc-who {
  font-weight: 600;
  color: #7a828f;
}
.sc-msg.me .sc-who {
  color: #4a86d8;
}
.sc-text {
  font-size: 12px;
  line-height: 1.45;
  color: #333;
  word-break: break-word;
  white-space: pre-wrap;
}

/* 小屏顶部横向嵌入：状态在左、消息卡片横向滚动，不纵向滚动 */
.sup-chat.compact {
  flex-direction: row;
  align-items: stretch;
  gap: 8px;
  height: 100%;
  overflow: hidden;
}
.sup-chat.compact .sc-head {
  flex: 0 0 140px;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 5px;
  padding: 0 8px 0 0;
  border-right: 1px solid #f0f0f0;
}
.sup-chat.compact .sc-status {
  white-space: normal;
  line-height: 1.45;
  font-size: 11px;
}
.sup-chat.compact .sc-empty {
  flex: 1;
  padding: 0;
  align-self: center;
}
.sup-chat.compact .sc-list {
  flex-direction: row;
  align-items: stretch;
  overflow-x: auto;
  overflow-y: hidden;
  gap: 8px;
  padding-right: 0;
  padding-bottom: 2px;
}
.sup-chat.compact .sc-msg {
  flex: 0 0 210px;
  width: 210px;
  max-width: 210px;
  align-self: stretch;
  overflow-y: auto;
  box-sizing: border-box;
}
</style>
