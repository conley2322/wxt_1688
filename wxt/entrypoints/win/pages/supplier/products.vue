<script setup>
import { ref, watch } from 'vue'
import { useApiStore } from '@/stores/api/api.js'
import { api } from '@/utils/dataClient.js'

const store = useApiStore()
defineProps({ compact: { type: Boolean, default: false } })
const items = ref([])
const loading = ref(false)

async function load(name) {
  items.value = []
  if (!name) return
  loading.value = true
  try {
    const exclude = store.currentOfferId || ''
    const res = await api(`/api/v1/suppliers/viewed-products?name=${encodeURIComponent(name)}&exclude=${encodeURIComponent(exclude)}`, 'GET')
    if (res.code === 200) items.value = res.data || []
  } catch (e) {
    console.error('[win 其他品] 加载失败:', e)
  } finally {
    loading.value = false
  }
}

watch(
  [() => store.currentSupplierName, () => store.currentOfferId],
  ([name]) => load(name),
  { immediate: true }
)

function openOffer(offerId) {
  if (!offerId) return
  window.open(`https://detail.1688.com/offer/${offerId}.html`, '_blank')
}

function fmtDwell(sec) {
  const s = Math.round(sec || 0)
  const m = Math.floor(s / 60)
  return m > 0 ? `${m}分${String(s % 60).padStart(2, '0')}秒` : `${s}秒`
}

function fmtTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
</script>

<template>
  <div class="sup-products" :class="{ compact }">
    <div class="sp-head">
      <span class="sp-title">该供应商我看过的其他商品</span>
      <span class="sp-count">{{ loading ? '加载中…' : `共 ${items.length} 个` }}</span>
    </div>
    <div v-if="!loading && !items.length" class="sp-empty">还没看过这个供应商的其他商品</div>
    <div v-else class="sp-list">
      <div
        v-for="item in items"
        :key="item.offer_id"
        class="sp-item"
        :title="item.title"
        @click="openOffer(item.offer_id)"
      >
        <img v-if="item.main_img_url" class="sp-thumb" :src="item.main_img_url" alt="" />
        <div v-else class="sp-thumb sp-thumb-empty">图</div>
        <div class="sp-info">
          <div class="sp-name">{{ item.title }}</div>
          <div class="sp-meta">
            <span>浏览 {{ item.view_count }} 次</span>
            <span v-if="item.dwell_seconds">停留 {{ fmtDwell(item.dwell_seconds) }}</span>
            <span v-if="item.last_viewed_at">{{ fmtTime(item.last_viewed_at) }}</span>
          </div>
        </div>
        <span class="sp-arrow">›</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sup-products {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0 6px;
  flex-shrink: 0;
}
.sp-title {
  font-size: 12px;
  font-weight: 600;
  color: #333;
}
.sp-count {
  font-size: 11px;
  color: #999;
  white-space: nowrap;
}
.sp-empty {
  padding: 22px 0;
  text-align: center;
  font-size: 12px;
  color: #aaa;
}
.sp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 6px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
}
.sp-item:hover {
  background: #f5f7fa;
}
.sp-thumb {
  width: 34px;
  height: 34px;
  border-radius: 4px;
  object-fit: cover;
  flex-shrink: 0;
  background: #f2f3f5;
}
.sp-thumb-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: #bbb;
  border: 1px solid #eee;
  box-sizing: border-box;
}
.sp-info {
  flex: 1;
  min-width: 0;
}
.sp-name {
  font-size: 12px;
  color: #333;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}
.sp-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 1px;
  font-size: 10px;
  color: #999;
  line-height: 1.4;
}
.sp-arrow {
  flex-shrink: 0;
  font-size: 15px;
  color: #c0c4cc;
}

/* 小屏顶部横向嵌入：标题在左、商品卡片横向滚动，不纵向滚动 */
.sup-products.compact {
  flex-direction: row;
  align-items: stretch;
  gap: 8px;
  height: 100%;
  overflow: hidden;
}
.sup-products.compact .sp-head {
  flex: 0 0 92px;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 3px;
  padding: 0;
  border-right: 1px solid #f0f0f0;
}
.sup-products.compact .sp-title {
  font-size: 11px;
  line-height: 1.4;
}
.sup-products.compact .sp-count {
  font-size: 10px;
}
.sup-products.compact .sp-empty {
  flex: 1;
  padding: 0;
  align-self: center;
}
.sup-products.compact .sp-list {
  flex-direction: row;
  align-items: stretch;
  overflow-x: auto;
  overflow-y: hidden;
  gap: 8px;
  padding-bottom: 2px;
}
.sup-products.compact .sp-item {
  flex: 0 0 210px;
  width: 210px;
  height: 78px;
  align-items: center;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  padding: 6px 8px;
  box-sizing: border-box;
  overflow: hidden;
}
.sup-products.compact .sp-thumb {
  width: 42px;
  height: 42px;
}
.sup-products.compact .sp-name {
  font-size: 11px;
}
.sup-products.compact .sp-meta {
  gap: 4px;
  font-size: 10px;
}
</style>
