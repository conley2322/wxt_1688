<script setup>
defineProps({
  product: { type: Object, default: () => ({}) },
  viewCount: { type: Number, default: 0 },
  dwellText: { type: String, default: '0秒' },
  dwellActive: { type: Boolean, default: false },
  viewerAvatars: { type: Array, default: () => [] },
  address: { type: String, default: '' },
  briefAddress: { type: String, default: '' },
  factoryScore: { type: Number, default: null },
  factoryLevel: { type: String, default: '' },
  factoryInfo: { type: Object, default: () => null },
  factoryReasons: { type: Array, default: () => [] },
  compact: { type: Boolean, default: false },
})
</script>

<template>
  <div class="product-overview" :class="{ compact }">
    <img class="overview-thumb" :src="product.imageUrl" alt="" />
    <div class="overview-info">
      <div class="overview-title" :title="product.title">{{ product.title }}</div>
      <div class="overview-supplier" :title="product.CompanyName">{{ product.CompanyName }}</div>
      <div
        v-if="address || briefAddress"
        class="overview-address"
        :title="address || `简略地址（详情页所在地区）：${briefAddress}`"
      >
        <span class="addr-label">地址</span>
        <span class="addr-text">{{ address || briefAddress }}</span>
        <span v-if="!address && briefAddress" class="addr-tag">简略</span>
      </div>
      <div v-if="factoryScore != null || factoryInfo" class="factory-line" :title="factoryReasons.length ? '评分依据：' + factoryReasons.join('；') : '平台/商家填报信息，建议向工厂确认'">
        <span v-if="factoryScore != null" class="factory-chip score" :class="'lv-' + (factoryLevel || 'none')">真实工厂 {{ factoryScore }}分 {{ factoryLevel }}</span>
        <span v-if="factoryInfo && factoryInfo['增值税发票']" class="factory-chip" :class="{ vat: factoryInfo['增值税发票'] === '有' }">专票：{{ factoryInfo['增值税发票'] === '有' ? '有' : '无' }}</span>
        <span v-if="factoryInfo && factoryInfo['认证机构']" class="factory-chip auth">{{ factoryInfo['认证机构'] }}认证</span>
        <span v-if="factoryInfo && factoryInfo['加工方式']" class="factory-chip craft" :title="'加工方式：' + factoryInfo['加工方式']">代工：{{ factoryInfo['加工方式'] }}</span>
      </div>
      <div class="overview-stats">
        <span class="view-count">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
          {{ viewCount }}次
        </span>
        <span class="dwell-count" :class="{ active: dwellActive }" :title="dwellActive ? '正在计时中（鼠标移出或 3 秒无操作会暂停）' : '已暂停计时，移动鼠标或操作页面后继续'">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          {{ dwellText }}
          <span class="dwell-dot" :class="{ on: dwellActive }" aria-hidden="true"></span>
        </span>
        <span class="avatar-stack">
          <span
            v-for="(v, i) in viewerAvatars.slice(0, 3)"
            :key="i"
            class="avatar-dot"
            :style="{ background: v.color, zIndex: viewerAvatars.length - i }"
            :title="v.tooltip"
          >{{ v.initial }}</span>
          <span v-if="viewerAvatars.length > 3" class="avatar-more">+{{ viewerAvatars.length - 3 }}</span>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.product-overview {
  display: flex;
  gap: 8px;
  padding: 6px 10px;
  align-items: center;
  border-bottom: 1px solid #f0f0f0;
}

.overview-thumb {
  width: 48px;
  height: 48px;
  border-radius: 4px;
  object-fit: cover;
  flex-shrink: 0;
}

.overview-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.overview-title {
  font-size: 12px;
  font-weight: 600;
  color: #333;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}

.overview-supplier {
  font-size: 11px;
  color: #999;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}

.overview-address {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.4;
  color: #777;
}

.addr-label {
  flex-shrink: 0;
  color: #aaa;
}

.addr-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.addr-tag {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 14px;
  padding: 0 4px;
  border-radius: 3px;
  color: #a57b46;
  background: #fdf3e6;
}

.factory-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  margin-top: 1px;
}

.factory-chip {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 15px;
  padding: 0 4px;
  border-radius: 3px;
  color: #666;
  background: #f2f3f5;
  white-space: nowrap;
}

.factory-chip.score.lv-高 { color: #1f8a4c; background: #e8f8ee; }
.factory-chip.score.lv-中 { color: #a56a12; background: #fdf3e2; }
.factory-chip.score.lv-低,
.factory-chip.score.lv-未识别 { color: #8c8c8c; background: #f2f3f5; }
.factory-chip.vat { color: #1f8a4c; background: #e8f8ee; }
.factory-chip.auth { color: #2b6cb0; background: #eaf3fc; }
.factory-chip.craft {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 120px;
}

.overview-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 1px;
}

.view-count {
  font-size: 11px;
  color: #888;
  white-space: nowrap;
}

.dwell-count {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  color: #c9975c;
  white-space: nowrap;
}

.dwell-count.active {
  color: #4a7c5e;
}

/* 计时状态小圆点：绿色 = 正在计时，灰色 = 暂停 */
.dwell-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #cfcfcf;
  margin-left: 1px;
  flex-shrink: 0;
  transition: background .2s;
}

.dwell-dot.on {
  background: #3ecf6e;
  box-shadow: 0 0 0 2px rgba(62, 207, 110, .22);
  animation: dwell-dot-pulse 1.4s ease-in-out infinite;
}

@keyframes dwell-dot-pulse {
  0%, 100% { box-shadow: 0 0 0 1px rgba(62, 207, 110, .18); }
  50% { box-shadow: 0 0 0 3px rgba(62, 207, 110, .32); }
}

.avatar-stack {
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
}

.avatar-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid #fff;
  color: #fff;
  font-size: 9px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: -5px;
}

.avatar-dot:first-child {
  margin-left: 0;
}

.avatar-more {
  font-size: 10px;
  color: #999;
  margin-left: 2px;
}

/* 小屏横向嵌入：主信息区更紧凑，标题允许两行 */
.product-overview.compact {
  padding: 0;
  border-bottom: none;
  align-items: flex-start;
  height: 100%;
  box-sizing: border-box;
}

.product-overview.compact .overview-title {
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.product-overview.compact .overview-address {
  margin-top: 1px;
}
</style>
