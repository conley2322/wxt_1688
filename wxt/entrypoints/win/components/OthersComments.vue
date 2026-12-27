<script setup>
// 他人笔记列表（商品/供应商共用）
// 数据由 localapi 按「他人笔记」开关裁剪：未连接或关闭时返回空数组
import { ref, watch } from 'vue'
import { api } from '@/utils/dataClient.js'

const props = defineProps({
  kind: { type: String, required: true }, // 'product' | 'supplier'
  target: { type: [String, Number], required: true },
  memberId: { type: String, default: '' }, // 供应商唯一 ID：有 ID 时按 ID 关联备注
  compact: { type: Boolean, default: false }, // 小屏顶部横向嵌入：横向卡片排列
})

const list = ref([])
const loaded = ref(false)

async function load() {
  const path = props.kind === 'product'
    ? `/api/v1/products/${encodeURIComponent(props.target)}/others`
    : `/api/v1/suppliers/others?supplier_name=${encodeURIComponent(props.target)}${props.memberId ? '&member_id=' + encodeURIComponent(props.memberId) : ''}`
  const res = await api(path)
  list.value = res.code === 200 ? (res.data.comments || []) : []
  loaded.value = true
}

watch(() => [props.target, props.memberId], load, { immediate: true })

const AVATAR_COLORS = ['#f59e0b', '#3b82f6', '#10b981', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316']
function avatarColor(name) {
  let h = 0
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}
function fmtTime(iso) {
  const d = new Date(iso)
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}
</script>

<template>
  <div class="others-comments" :class="{ compact }">
    <div v-if="list.length" class="oc-title">同事备注 · {{ list.length }}</div>
    <div v-if="!list.length && loaded" class="oc-empty">暂无同事备注</div>

    <div v-for="c in list" :key="c.id" class="oc-item">
      <span class="oc-avatar" :style="{ background: c.avatar_color || avatarColor(c.nickname) }">
        {{ (c.nickname || '?').slice(0, 1) }}
      </span>
      <div class="oc-body">
        <div class="oc-meta">
          <span class="oc-name">{{ c.nickname || '匿名' }}</span>
          <span class="oc-time">{{ fmtTime(c.updated_at || c.created_at) }}</span>
        </div>
        <div class="oc-text" v-html="c.text"></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.others-comments {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.oc-title {
  font-size: 12px;
  color: #888;
  margin: 10px 0 6px;
}
.oc-empty {
  font-size: 12px;
  color: #bbb;
  padding: 8px 0;
}
.oc-item {
  display: flex;
  gap: 8px;
  padding: 8px 0;
  border-top: 1px solid #f0f0f0;
}
.oc-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  color: #fff;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.oc-body {
  flex: 1;
  min-width: 0;
}
.oc-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 2px;
}
.oc-name {
  font-size: 12px;
  color: #333;
  font-weight: 600;
}
.oc-time {
  font-size: 11px;
  color: #bbb;
}
.oc-text {
  font-size: 13px;
  color: #555;
  line-height: 1.6;
  word-break: break-all;
  overflow-wrap: anywhere;
}
.oc-text :deep(p) {
  margin: 0;
}
.oc-text :deep(img) {
  max-width: 100%;
}

/* 小屏顶部横向嵌入：他人笔记改为横向卡片，不纵向滚动 */
.others-comments.compact {
  flex-direction: row;
  align-items: stretch;
  gap: 8px;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
}
.others-comments.compact .oc-title {
  flex-shrink: 0;
  align-self: center;
  margin: 0;
  writing-mode: vertical-rl;
  letter-spacing: 1px;
  font-size: 11px;
}
.others-comments.compact .oc-empty {
  align-self: center;
  padding: 0;
  white-space: nowrap;
}
.others-comments.compact .oc-item {
  flex: 0 0 210px;
  width: 210px;
  border-top: none;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  padding: 5px 8px;
  overflow-y: auto;
  box-sizing: border-box;
}
.others-comments.compact .oc-avatar {
  width: 22px;
  height: 22px;
  font-size: 11px;
}
.others-comments.compact .oc-text {
  font-size: 12px;
  line-height: 1.45;
}
</style>
