<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useApiStore } from '@/stores/api/api.js'
import { api as dataApi } from '@/utils/dataClient.js'
import { groupFactoryInfo, isFactoryInfoIncomplete } from '@/utils/factoryInfo.js'
import { fmtCollectMeta } from '@/utils/collectMeta.js'

const props = defineProps({ compact: { type: Boolean, default: false } })
const store = useApiStore()
const profile = ref(null)
const loading = ref(false)

async function loadProfile() {
  const name = store.currentSupplierName
  if (!name) { profile.value = null; return }
  loading.value = true
  try {
    const res = await dataApi(`/api/v1/suppliers/profile?name=${encodeURIComponent(name)}`, 'GET')
    if (res?.code === 200) profile.value = res.data || null
  } catch {} finally {
    loading.value = false
  }
}

const supplierId = computed(() => profile.value?.memberId || (profile.value?.loginIds || [])[0] || '')
const supplierIdLabel = computed(() => {
  if (profile.value?.memberId) return profile.value.memberId
  if (supplierId.value) return supplierId.value + '（登录名）'
  return '未获取到供应商 ID'
})
const productId = computed(() => store.currentOfferId || '')
const address = computed(() => profile.value?.address || profile.value?.brief_address || '')
const factoryInfo = computed(() => profile.value?.factory_info || null)
const score = computed(() => profile.value?.factory_score ?? null)
const level = computed(() => profile.value?.factory_level || '')
const reasons = computed(() => profile.value?.factory_reasons || [])
const businessGroups = computed(() => groupFactoryInfo(profile.value?.business_info || null))
const factoryGroups = computed(() => groupFactoryInfo(factoryInfo.value))
const factoryIncomplete = computed(() => !!factoryInfo.value && isFactoryInfoIncomplete(factoryInfo.value))
const archiveGroups = computed(() => groupFactoryInfo(profile.value?.archive_info || null))
// 资料采集记录（获取时间 / 获取方式 / 获取人）
const bizMetaText = computed(() => fmtCollectMeta(profile.value?.business_info_meta))
const archiveMetaText = computed(() => fmtCollectMeta(profile.value?.archive_info_meta))
const factoryCardMetaText = computed(() => fmtCollectMeta(profile.value?.factory_info_meta))

onMounted(() => {
  loadProfile()
  window.addEventListener('alocs-supplier-updated', loadProfile)
})
onUnmounted(() => {
  window.removeEventListener('alocs-supplier-updated', loadProfile)
})
watch(() => store.currentSupplierName, () => loadProfile())
</script>

<template>
  <div class="sup-info-page" :class="{ compact: props.compact }">
    <div class="si-head">
      <div class="si-name">{{ store.currentSupplierName || '未识别到供应商' }}</div>
      <div class="si-ids">
        <span class="si-id" :class="{ miss: !supplierId }">供应商 ID：{{ supplierIdLabel }}</span>
        <span class="si-id" :class="{ miss: !productId }">商品 ID：{{ productId || '未获取到商品 ID' }}</span>
      </div>
    </div>

    <div class="si-summary">
      <div class="si-score-row">
        <span class="si-score-label">真实工厂可信度</span>
        <span v-if="score != null" class="si-score" :class="'lv-' + (level || 'none')">{{ score }} 分 · {{ level }}</span>
        <span v-else class="si-score lv-none">未评分</span>
        <span v-if="factoryInfo && factoryInfo['增值税发票']" class="si-chip" :class="{ on: factoryInfo['增值税发票'] === '有' }">增值税发票：{{ factoryInfo['增值税发票'] }}</span>
        <span v-if="factoryInfo && factoryInfo['开票点数']" class="si-chip">开票点数：{{ factoryInfo['开票点数'] }}</span>
      </div>
      <div v-if="factoryInfo && (factoryInfo['认证机构'] || factoryInfo['认证等级'] || factoryInfo['加工方式'] || factoryInfo['是否真实工厂'])" class="si-chips">
        <span v-if="factoryInfo['是否真实工厂']" class="si-chip" :class="{ on: factoryInfo['是否真实工厂'] === '是' }">是否真实工厂：{{ factoryInfo['是否真实工厂'] }}</span>
        <span v-if="factoryInfo['认证机构']" class="si-chip on">{{ factoryInfo['认证机构'] }}认证</span>
        <span v-if="factoryInfo['认证等级']" class="si-chip on">{{ factoryInfo['认证等级'] }}</span>
        <span v-if="factoryInfo['加工方式']" class="si-chip">代工：{{ factoryInfo['加工方式'] }}</span>
      </div>
      <div class="si-addr" :class="{ miss: !address }">
        <span class="si-addr-label">地址</span>
        <span class="si-addr-val">{{ address || '暂无地址记录（打开详情页会采集简略地址，店铺页/工商信息可补详细地址）' }}</span>
      </div>
      <div v-if="reasons.length" class="si-reasons" :title="reasons.join('；')">评分依据：{{ reasons.join('；') }}</div>
    </div>

    <div class="si-tip">平台/商家填报信息，开票、认证、设备等建议向工厂确认</div>

    <div v-if="bizMetaText || archiveMetaText || factoryCardMetaText || businessGroups.length || factoryGroups.length || archiveGroups.length" class="si-collect">
      <div v-if="bizMetaText || businessGroups.length" class="si-collect-row"><span class="si-collect-tag">工商信息</span>{{ bizMetaText || '旧数据：暂无采集记录' }}</div>
      <div v-if="archiveMetaText || archiveGroups.length" class="si-collect-row"><span class="si-collect-tag">旺旺档案</span>{{ archiveMetaText || '旧数据：暂无采集记录' }}</div>
      <div v-if="factoryCardMetaText || factoryGroups.length" class="si-collect-row"><span class="si-collect-tag">工厂名片</span>{{ factoryCardMetaText || '旧数据：暂无采集记录' }}</div>
    </div>

    <div v-if="businessGroups.length || factoryGroups.length || archiveGroups.length" class="si-groups">
      <div v-for="g in businessGroups" :key="'biz-' + g.key" class="si-group">
        <div class="si-group-title">{{ g.label }} <span class="si-sub">（来自主体资质）</span></div>
        <div v-for="r in g.rows" :key="'biz-' + r.key" class="si-row">
          <span class="si-key">{{ r.key }}</span>
          <span class="si-val" :title="r.value">{{ r.value }}</span>
        </div>
      </div>
      <div v-for="g in factoryGroups" :key="'fc-' + g.key" class="si-group">
        <div class="si-group-title">{{ g.label }} <span class="si-sub">（来自找工厂名片）</span></div>
        <div v-for="r in g.rows" :key="'fc-' + r.key" class="si-row">
          <span class="si-key">{{ r.key }}</span>
          <span class="si-val" :title="r.value">{{ r.value }}</span>
        </div>
      </div>
      <div v-for="g in archiveGroups" :key="'arc-' + g.key" class="si-group">
        <div class="si-group-title">{{ g.label }} <span class="si-sub">（来自供应商档案）</span></div>
        <div v-for="r in g.rows" :key="'arc-' + r.key" class="si-row">
          <span class="si-key">{{ r.key }}</span>
          <span class="si-val" :title="r.value">{{ r.value }}</span>
        </div>
      </div>
      <div v-if="factoryIncomplete" class="si-incomplete-tip">
        未登录 1688 时仅能获取到公司名称；登录后再次打开该商品会自动补全完整工商/工厂信息。
      </div>
    </div>
    <div v-else-if="loading" class="si-empty">加载中…</div>
    <div v-else class="si-empty">暂无工商/工厂信息：打开该供应商的商品详情页或店铺主页会自动采集；刚打开时请等待 10–20 秒后台采集完成。</div>
  </div>
</template>

<style scoped>
.sup-info-page {
  height: 100%;
  overflow-y: auto;
  padding: 8px 10px 14px;
  box-sizing: border-box;
  font-size: 12px;
  color: #333;
}

.si-head {
  margin-bottom: 6px;
}

.si-name {
  font-size: 13px;
  font-weight: 600;
  color: #222;
  line-height: 18px;
  word-break: break-all;
}

.si-ids {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}

.si-id {
  font-size: 10px;
  line-height: 16px;
  padding: 0 5px;
  border-radius: 3px;
  background: #f4f6f8;
  color: #606266;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.si-id.miss {
  background: #fdf3e2;
  color: #b88230;
}

.si-summary {
  padding: 6px 8px;
  border-radius: 6px;
  background: #f8faf9;
  border: 1px solid #e6f0ea;
}

.si-score-row,
.si-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.si-chips {
  margin-top: 4px;
}

.si-score-label {
  font-size: 11px;
  color: #4b6b55;
  font-weight: 600;
}

.si-score {
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 4px;
}

.si-score.lv-高 { color: #1f8a4c; background: #e3f6e9; }
.si-score.lv-中 { color: #a56a12; background: #fdf1de; }
.si-score.lv-低,
.si-score.lv-未识别,
.si-score.lv-none { color: #8c8c8c; background: #eef0f2; }

.si-chip {
  font-size: 10px;
  line-height: 17px;
  padding: 0 5px;
  border-radius: 3px;
  background: #eef0f2;
  color: #666;
}

.si-chip.on {
  background: #e3f6e9;
  color: #1f8a4c;
}

.si-addr {
  display: flex;
  gap: 6px;
  margin-top: 5px;
  line-height: 17px;
  color: #444;
}

.si-addr-label {
  flex-shrink: 0;
  color: #909399;
}

.si-addr.miss .si-addr-val {
  color: #b88230;
}

.si-reasons {
  margin-top: 4px;
  font-size: 10px;
  line-height: 15px;
  color: #7c8b82;
  word-break: break-all;
}

.si-tip {
  margin: 5px 0 6px;
  font-size: 10px;
  color: #a8abb2;
}

.si-collect {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 8px;
  padding: 5px 7px;
  border-radius: 6px;
  background: #fafbfc;
  border: 1px solid #eef0f2;
  font-size: 10px;
  line-height: 15px;
  color: #7c858f;
}

.si-collect-row { display: flex; gap: 5px; align-items: flex-start; word-break: break-all; }
.si-collect-tag {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 3px;
  background: #eef2f6;
  color: #5f6b7a;
  font-size: 10px;
  line-height: 15px;
}

.si-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.si-incomplete-tip {
  padding: 6px 8px;
  border-radius: 6px;
  background: #fdf3e2;
  color: #b88230;
  font-size: 11px;
  line-height: 17px;
}

.si-group {
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  padding: 6px 8px;
  background: #fff;
}

.si-group-title {
  font-size: 12px;
  font-weight: 600;
  color: #303133;
  margin-bottom: 4px;
}

.si-sub {
  font-size: 10px;
  font-weight: 400;
  color: #a8abb2;
}

.si-row {
  display: flex;
  gap: 6px;
  padding: 2px 0;
  line-height: 17px;
  border-top: 1px dashed #f4f4f4;
}

.si-key {
  flex-shrink: 0;
  width: 78px;
  color: #909399;
  font-size: 11px;
  word-break: break-all;
}

.si-val {
  flex: 1;
  min-width: 0;
  color: #303133;
  font-size: 11px;
  word-break: break-all;
}

.si-empty {
  padding: 14px 6px;
  text-align: center;
  color: #a8abb2;
  font-size: 12px;
  line-height: 18px;
}

/* 小屏顶部横向嵌入：多列排布，减少纵向占用 */
.sup-info-page.compact {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  overflow-y: auto;
}

.sup-info-page.compact .si-head,
.sup-info-page.compact .si-summary,
.sup-info-page.compact .si-tip {
  width: 280px;
  margin-bottom: 0;
}

.sup-info-page.compact .si-groups {
  flex: 1;
  min-width: 320px;
  flex-direction: row;
  align-items: flex-start;
}

.sup-info-page.compact .si-group {
  flex: 1;
  min-width: 240px;
}
</style>
