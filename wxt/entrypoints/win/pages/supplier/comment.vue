<script setup>
import { useApiStore } from '@/stores/api/api.js'
import CommentInput from '@/entrypoints/win/components/CommentInput.vue'
import OthersComments from '@/entrypoints/win/components/OthersComments.vue'

const store = useApiStore()
defineProps({ compact: { type: Boolean, default: false } })
</script>

<template>
  <div class="comment-page" :class="{ compact }">
    <CommentInput
      v-if="store.currentSupplierName"
      class="editor-col"
      :key="store.currentSupplierName + '|' + store.currentSupplierMemberId"
      kind="supplier"
      :target="store.currentSupplierName"
      :memberId="store.currentSupplierMemberId"
      :compact="compact"
    />
    <div class="others-wrap" :class="{ compact }">
      <OthersComments
        v-if="store.currentSupplierName"
        :key="'others-' + store.currentSupplierName + '|' + store.currentSupplierMemberId"
        kind="supplier"
        :target="store.currentSupplierName"
        :memberId="store.currentSupplierMemberId"
        :compact="compact"
      />
    </div>
  </div>
</template>

<style scoped>
.comment-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
/* 他人笔记区：占满剩余高度并可滚动，左右间距与上方编辑器对齐 */
.others-wrap {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 12px 12px;
}

/* 小屏顶部横向嵌入：编辑器在左、他人笔记横向卡片在右 */
.comment-page.compact {
  flex-direction: row;
  gap: 10px;
  align-items: stretch;
  overflow: hidden;
}
.comment-page.compact .editor-col {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding-right: 10px;
  border-right: 1px solid #f0f0f0;
  box-sizing: border-box;
}
.comment-page.compact .others-wrap {
  flex: 0 0 40%;
  min-width: 240px;
  max-width: 46%;
  height: 100%;
  padding: 0;
  overflow: hidden;
}
</style>
