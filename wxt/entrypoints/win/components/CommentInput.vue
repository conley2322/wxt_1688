<template>
  <div ref="rootEl" class="rich-editor-wrap" :class="{ fullscreen: isFullscreen, compact }">
    <div class="editor-header">
      <span class="save-status" :class="status">{{ statusLabel }}</span>
      <button
        class="action-btn save-btn"
        :class="{ dirty: dirty && status !== 'saving' }"
        :title="dirty ? '保存修改（⌘/Ctrl+S）' : '保存（当前没有修改）'"
        @click="doSave"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
          <polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>
        </svg>
        <span>保存</span>
      </button>
      <button v-if="canFullscreen && !hideFullscreen && !compact" class="action-btn fullscreen-btn" @click="toggleFullscreen" :title="isFullscreen ? '退出全屏' : '全屏编辑'">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <template v-if="!isFullscreen">
            <polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>
            <line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>
          </template>
          <template v-else>
            <polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/>
            <line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>
          </template>
        </svg>
      </button>
    </div>
    <div id="_editor_container" class="editor-container" :class="{ 'is-fullscreen': isFullscreen }" spellcheck="false"></div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { createEditor } from '@wangeditor/editor'
import '@wangeditor/editor/dist/css/style.css'
import { ElMessage } from 'element-plus'
import { api } from '@/utils/dataClient.js'

const props = defineProps({
  kind: { type: String, required: true }, // product / supplier
  target: { type: String, required: true }, // 商品 offer_id 或供应商名称
  placeholder: { type: String, default: '写点什么，编辑后点保存...' },
  showToolbar: { type: Boolean, default: true }, // 兼容旧调用方（工具栏已统一移除）
  memberId: { type: String, default: '' }, // 供应商 memberId，与名字共同作为备注的稳定键
  repOfferId: { type: String, default: '' }, // 找工厂卡的代表商品 offerId（后端反查公司名当别名）
  hideFullscreen: { type: Boolean, default: false }, // 宿主自管全屏（找工厂卡全屏覆盖层内嵌时隐藏自带全屏按钮）
  compact: { type: Boolean, default: false }, // 小屏顶部横向嵌入：压缩编辑区高度
})

// 保存成功后抛给宿主（找工厂卡用它刷新统计）；win 页面不监听也不受影响
const emit = defineEmits(['saved'])

let editor = null
const rootEl = ref(null)
const isFullscreen = ref(false)
const canFullscreen = ref(true)

// 保存状态：'' | saving | saved | error
const status = ref('')
const statusText = ref('')
// 最近一次保存时间（加载时取已有备注的更新时间，保存成功后更新为当前时间）
const lastSavedAt = ref(0)
// 是否有未保存修改：改为手动保存后，由它驱动保存按钮的可用/高亮状态
const dirty = ref(false)
let ready = false
let suppress = false
let lastEditAt = 0
let refreshFromStore = null
let onCommentChanged = null
let onKeySave = null
let pollTimer = null

function fmtSaveTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const p = n => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`
  return sameDay ? time : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`
}

// 右侧状态文案：保存中 / 失败 / 已保存 + 保存时间
const statusLabel = computed(() => {
  if (status.value === 'saving') return '保存中…'
  if (status.value === 'error') return '保存失败，可重试'
  if (statusText.value) return statusText.value
  if (lastSavedAt.value) return `已保存 ${fmtSaveTime(lastSavedAt.value)}`
  return ''
})

// 找工厂卡带上代表商品 offerId：后端据此反查公司名当别名，与详情页写的那条对齐
function repQuery() {
  return props.kind !== 'product' && props.repOfferId ? '&rep_offer=' + encodeURIComponent(props.repOfferId) : ''
}
function memberQuery() {
  return props.kind !== 'product' && props.memberId ? '&member_id=' + encodeURIComponent(props.memberId) : ''
}
// 评论读取/自动保存路径
function loadPath() {
  return props.kind === 'product'
    ? `/api/v1/products/${props.target}/comments`
    : `/api/v1/suppliers/comments?supplier_name=${encodeURIComponent(props.target)}${memberQuery()}${repQuery()}`
}
function autoPath() {
  return props.kind === 'product'
    ? `/api/v1/products/${props.target}/comments/auto`
    : `/api/v1/suppliers/comments/auto?supplier_name=${encodeURIComponent(props.target)}${memberQuery()}${repQuery()}`
}

// 手动保存：改完点「保存」或按 ⌘/Ctrl+S 才落盘。
// 之前自动保存的体验不好（打字时一直在存、失败也无感），改为显式触发。
function setStatus(s) {
  status.value = s
  statusText.value = ''
}

// ── 图片插入：粘贴/拖拽图片时由 wangEditor 调用 ──
// 按图床文档：≤5MB 且格式合法原样上传；>5MB 或格式不支持时保持原尺寸只降 JPEG 质量（95→70），不裁切不缩放
const GALLERY_MAX_BYTES = 5 * 1024 * 1024
const GALLERY_OK_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
let imageUploading = false

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片无法解析（格式不支持或文件损坏）')) }
    img.src = url
  })
}

async function prepareGalleryImage(file) {
  if (file.size <= GALLERY_MAX_BYTES && GALLERY_OK_TYPES.has(file.type)) {
    return { blob: file, filename: file.name || 'image.jpg', mime: file.type }
  }
  if (file.type === 'image/gif') throw new Error('GIF 超过 5MB，图床不支持压缩上传')
  const img = await loadImageElement(file)
  const w = img.naturalWidth || img.width
  const h = img.naturalHeight || img.height
  if (!w || !h) throw new Error('图片尺寸无效')
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  const base = String(file.name || 'image').replace(/\.[^.]+$/, '')
  for (const q of [0.95, 0.92, 0.9, 0.88, 0.85, 0.82, 0.8, 0.78, 0.75, 0.72, 0.7]) {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q))
    if (blob && blob.size <= GALLERY_MAX_BYTES) {
      return { blob, filename: `${base}.jpg`, mime: 'image/jpeg' }
    }
  }
  throw new Error('质量降到 70 仍超过 5MB，无法上传（不缩小原尺寸）')
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = e => resolve(e.target.result)
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

async function insertImageFile(file, insertFn) {
  if (imageUploading) {
    ElMessage.warning('图片正在上传，请稍候')
    return
  }
  imageUploading = true
  setStatus('')
  statusText.value = '图片上传中…'
  try {
    const prepared = await prepareGalleryImage(file)
    const dataUrl = await blobToDataUrl(prepared.blob)
    const res = await api('/api/v1/gallery/upload', 'POST', {
      filename: prepared.filename,
      mime: prepared.mime,
      data_url: dataUrl,
    })
    if (res?.code !== 200 || !res?.data?.url) throw new Error(res?.message || '上传失败')
    insertFn(res.data.url, file.name || '')
    statusText.value = '图片已上传'
    setTimeout(() => { if (statusText.value === '图片已上传') statusText.value = '' }, 1500)
  } catch (e) {
    setStatus('')
    ElMessage.error('图片上传失败：' + (e?.message || e))
  } finally {
    imageUploading = false
  }
}

async function doSave() {
  if (!editor) return
  const html = editor.getHtml()
  setStatus('saving')
  try {
    const res = await api(autoPath(), 'PUT', { text: html, member_id: props.memberId || '', rep_offer: props.repOfferId || '' })
    if (res.code === 200) {
      dirty.value = false
      lastSavedAt.value = Date.now()
      setStatus('saved')
      emit('saved')
    } else {
      setStatus('error')
    }
  } catch {
    setStatus('error')
  }
}

onMounted(async () => {
  await nextTick()

  try {
    const stored = await browser.storage.local.get('toolbarConfig')
    if (stored.toolbarConfig && stored.toolbarConfig.fullscreen === false) canFullscreen.value = false
  } catch {}

  // 创建编辑器。注意：选择器一律在自己根节点内查元素后传「元素对象」——
  // 不能传字符串，wangEditor 内部用全局 document.querySelector，
  // 跨文档场景（如 IM 页面板挂在同源 iframe 里）会查错文档导致编辑器挂不上
  const containerEl = rootEl.value?.querySelector('#_editor_container')
  editor = createEditor({
    selector: containerEl,
    html: '<p><br></p>',
    config: {
      placeholder: props.placeholder,
      hoverbarKeys: {},
      onChange() {
        if (!ready || suppress || !editor) return
        // 手动保存：只标记“有未保存修改”，不自动落库
        lastEditAt = Date.now()
        if (!dirty.value) {
          dirty.value = true
          setStatus('')
        }
      },
      MENU_CONF: {
        uploadImage: {
          async customUpload(file, insertFn) {
            await insertImageFile(file, insertFn)
          },
        },
      },
    },
    mode: 'simple',
  })

  try { editor.disableHoverbar() } catch {}

  // 加载已有评论内容（setHtml 会触发 onChange，用 suppress 屏蔽）
  try {
    const res = await api(loadPath(), 'GET')
    const list = res.code === 200 && Array.isArray(res.data) ? res.data : []
    const mine = list[0]
    if (mine && mine.text) {
      suppress = true
      editor.setHtml(mine.text)
      suppress = false
    }
    if (mine) {
      const ts = new Date(mine.updated_at || mine.created_at || 0).getTime()
      if (ts) lastSavedAt.value = ts
    }
  } catch {}

  ready = true

  // ── 跨窗口同步 ──
  // 找工厂页与商品详情浮窗是两个 content script，在一边改完另一边（未刷新）也要同步上屏。
  // 不能用 editor.isFocused() 判断——切标签页回来时焦点往往还“停”在编辑器上，会永远不刷新；
  // 改用「最近 2 秒内是否主动输入」判断，既能同步又不会冲掉正在打的字。
  refreshFromStore = async () => {
    if (!editor) return
    if (dirty.value) return // 有未保存修改时不能拿库里的旧内容盖掉
    if (Date.now() - lastEditAt < 2000) return
    try {
      const res = await api(loadPath(), 'GET')
      const list = res.code === 200 && Array.isArray(res.data) ? res.data : []
      const remote = (list[0] && list[0].text) || ''
      const cur = editor.getHtml()
      const norm = s => String(s || '').replace(/\s/g, '')
      if (norm(remote) === norm(cur)) return
      suppress = true
      editor.setHtml(remote || '<p><br></p>')
      suppress = false
      status.value = 'saved'
      statusText.value = '已同步'
      setTimeout(() => { if (statusText.value === '已同步') statusText.value = '' }, 1500)
    } catch {}
  }

  // 另一侧保存后会写一个 storage 信号（background 的 runtime.sendMessage 到不了 content script）
  onCommentChanged = (changes) => {
    const c = changes && changes.__commentChanged && changes.__commentChanged.newValue
    if (!c || c.kind !== props.kind) return
    const sameMember = !!(c.memberId && props.memberId && c.memberId === props.memberId)
    const a = String(c.target || ''), b = String(props.target || '')
    const sameName = !!(a && b && (a === b || a.includes(b) || b.includes(a)))
    if (!sameMember && !sameName) return
    refreshFromStore()
  }
  window.addEventListener('focus', refreshFromStore)
  document.addEventListener('visibilitychange', refreshFromStore)
  try { if (typeof browser !== 'undefined') browser.storage.onChanged.addListener(onCommentChanged) } catch {}

  // 兜底轮询：个别内嵌 iframe 收不到 onChanged 时，靠信号时间戳自己刷
  let lastSignalTs = 0
  pollTimer = setInterval(async () => {
    try {
      const s = await browser.storage.local.get('__commentChanged')
      const c = s && s.__commentChanged
      if (!c || !c.ts || c.ts === lastSignalTs) return
      lastSignalTs = c.ts
      if (onCommentChanged) onCommentChanged({ __commentChanged: { newValue: c } })
    } catch {}
  }, 2500)

  // ⌘/Ctrl+S 快捷保存（编辑器内输入时也能直接存）
  onKeySave = (e) => {
    if (!(e.metaKey || e.ctrlKey) || String(e.key).toLowerCase() !== 's') return
    // 只处理焦点落在本编辑器内的（找工厂页同时挂着多个编辑器）
    const t = e.target
    if (!rootEl.value || !(t instanceof Node) || !rootEl.value.contains(t)) return
    e.preventDefault()
    if (dirty.value) doSave()
  }
  window.addEventListener('keydown', onKeySave, true)
})

onBeforeUnmount(() => {
  if (onKeySave) window.removeEventListener('keydown', onKeySave, true)
  if (refreshFromStore) {
    window.removeEventListener('focus', refreshFromStore)
    document.removeEventListener('visibilitychange', refreshFromStore)
  }
  if (onCommentChanged) {
    try { browser.storage.onChanged.removeListener(onCommentChanged) } catch {}
  }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  try { editor?.destroy() } catch {}
})

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value
  nextTick(() => editor?.focus())
}
</script>

<style scoped>
.rich-editor-wrap {
  background: #fff; display: flex; flex-direction: column;
  min-height: 0; flex: 1;
}
.rich-editor-wrap.fullscreen {
  position: fixed; top: 0; left: 0; right: 0; bottom: 0;
  z-index: 2147483647; display: flex; flex-direction: column;
}
.editor-header { display: flex; align-items: center; justify-content: flex-end; gap: 6px; padding: 6px 12px; flex-shrink: 0; }
.save-status { font-size: 11px; color: #999; flex-shrink: 0; }
.save-status.saved { color: #52c41a; }
.save-status.error { color: #ff4d4f; }
.save-status.saving { color: #1677ff; }
.action-btn { border: none; border-radius: 6px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
/* 手动保存按钮：无修改时置灰不可点，有未保存内容时变成主色提醒 */
.save-btn { gap: 3px; height: 24px; padding: 0 8px; font-size: 11px; flex-shrink: 0;
  background: #f5f5f5; border: 1px solid #e5e5e5; color: #888; transition: all .15s; }
.save-btn:hover:not(:disabled) { background: #efefef; }
.save-btn.dirty { background: #c9975c; border-color: #c9975c; color: #fff; }
.save-btn.dirty:hover { background: #bb8a4f; }
.save-btn:active { transform: translateY(1px); }
.fullscreen-btn { width: 28px; height: 28px; background: transparent; color: #999; flex-shrink: 0; }
.fullscreen-btn:hover { background: #f0f0f0; color: #333; }
.editor-container { flex: 1; min-height: 120px; overflow-y: auto; overflow-x: hidden; }
.editor-container.is-fullscreen { flex: 1; }

:deep(.w-e-toolbar) { border: none !important; border-bottom: 1px solid #f0f0f0 !important; border-radius: 0 !important; }
:deep(.w-e-text-container) { border: none !important; border-radius: 0 !important; overflow-x: hidden !important; }
:deep(.w-e-text-container .w-e-scroll) { overflow-x: hidden !important; }
:deep(.w-e-text-container [data-slate-editor]) { min-height: 100px; padding: 8px 12px; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; word-break: break-word; }
/* 连续长串（无空格）强制换行，避免备注区出现横向滚动条 */
:deep(.w-e-text-container [data-slate-editor] *) { max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
/* 正文段落去掉默认外边距，避免首行与光标/占位文字错位 */
:deep(.w-e-text-container [data-slate-editor] p) { margin: 0; }
:deep(.w-e-text-container [data-slate-editor] p + p) { margin-top: 4px; }
/* 占位文字与正文同一内边距、字号、行高，保证光标与文字位置对齐 */
:deep(.w-e-text-placeholder) { top: 8px; left: 12px; font-size: 13px; line-height: 1.6; color: #ccc; }
:deep(.w-e-modal) { z-index: 2147483648; }

/* 小屏顶部横向嵌入：压缩编辑器，适配 160px 高面板 */
.rich-editor-wrap.compact { height: 100%; }
.rich-editor-wrap.compact .editor-header { padding: 2px 8px; gap: 4px; }
.rich-editor-wrap.compact .save-btn { height: 22px; padding: 0 6px; }
.rich-editor-wrap.compact .editor-container { min-height: 0; overflow-y: auto; }
.rich-editor-wrap.compact :deep(.w-e-text-container) { min-height: 0 !important; }
.rich-editor-wrap.compact :deep(.w-e-text-container [data-slate-editor]) {
  min-height: 46px;
  padding: 4px 8px;
  font-size: 12px;
  line-height: 1.5;
}
.rich-editor-wrap.compact :deep(.w-e-text-placeholder) { top: 4px; left: 8px; font-size: 12px; line-height: 1.5; }
</style>
