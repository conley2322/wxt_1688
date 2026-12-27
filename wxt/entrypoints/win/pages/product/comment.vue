<script setup>
import { ref } from 'vue'
import { useApiStore } from '@/stores/api/api.js'
import CommentInput from '@/entrypoints/win/components/CommentInput.vue'
import OthersComments from '@/entrypoints/win/components/OthersComments.vue'

const store = useApiStore()
defineProps({ compact: { type: Boolean, default: false } })

// 商品与供应商合并到同一页签：上面商品、下面供应商，各自可折叠以节省面板高度
const productOpen = ref(true)
const supplierOpen = ref(true)
</script>

<template>
  <div class="comment-page" :class="{ compact }">
    <!-- 商品备注 -->
    <section class="cmb-section">
      <div class="cmb-head" @click="productOpen = !productOpen">
        <span class="cmb-arrow" :class="{ open: productOpen }">▸</span>
        <span class="cmb-title">商品</span>
        <span class="cmb-sub">商品备注与同事评论</span>
      </div>
      <div v-show="productOpen" class="section-body">
        <CommentInput
          v-if="store.currentOfferId"
          class="editor-col"
          :key="store.currentOfferId"
          kind="product"
          :target="String(store.currentOfferId)"
          :compact="compact"
        />
        <div class="others-wrap">
          <OthersComments
            v-if="store.currentOfferId"
            :key="'others-' + store.currentOfferId"
            kind="product"
            :target="String(store.currentOfferId)"
            :compact="compact"
          />
        </div>
      </div>
    </section>

    <!-- 供应商备注 -->
    <section class="cmb-section">
      <div class="cmb-head" @click="supplierOpen = !supplierOpen">
        <span class="cmb-arrow" :class="{ open: supplierOpen }">▸</span>
        <span class="cmb-title">供应商</span>
        <span class="cmb-sub">供应商备注与同事评论</span>
      </div>
      <div v-show="supplierOpen" class="section-body">
        <CommentInput
          v-if="store.currentSupplierName"
          class="editor-col"
          :key="store.currentSupplierName + '|' + store.currentSupplierMemberId"
          kind="supplier"
          :target="store.currentSupplierName"
          :memberId="store.currentSupplierMemberId"
          :compact="compact"
        />
        <div class="others-wrap">
          <OthersComments
            v-if="store.currentSupplierName"
            :key="'others-' + store.currentSupplierName + '|' + store.currentSupplierMemberId"
            kind="supplier"
            :target="store.currentSupplierName"
            :memberId="store.currentSupplierMemberId"
            :compact="compact"
          />
        </div>
        <div v-if="!store.currentSupplierName" class="empty-tip">未识别到供应商名称</div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.comment-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
}

.cmb-section {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-bottom: 1px solid #f0f0f0;
}

.cmb-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  cursor: pointer;
  user-select: none;
  background: #fafafa;
  flex-shrink: 0;
}

.cmb-head:hover {
  background: #f4f4f4;
}

.cmb-arrow {
  font-size: 10px;
  color: #999;
  transition: transform .15s;
}

.cmb-arrow.open {
  transform: rotate(90deg);
}

.cmb-title {
  font-size: 12px;
  font-weight: 600;
  color: #333;
}

.cmb-sub {
  font-size: 10px;
  color: #aaa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.section-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.editor-col {
  flex-shrink: 0;
}

.others-wrap {
  min-height: 0;
  overflow-y: auto;
  padding: 0 12px 10px;
}

.empty-tip {
  padding: 10px 12px;
  font-size: 12px;
  color: #aaa;
}

/* 小屏顶部横向嵌入：两个区块并排，各自内部纵向排列 */
.comment-page.compact {
  flex-direction: row;
  gap: 10px;
  overflow: hidden;
}

.comment-page.compact .cmb-section {
  flex: 1;
  min-width: 0;
  height: 100%;
  border-bottom: none;
  overflow: hidden;
}

.comment-page.compact .section-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
</style>
