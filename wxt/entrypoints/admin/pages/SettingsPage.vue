<script setup>
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '@/stores/app.js'
import { getProfile } from '@/utils/localdb.js'
import { api } from '../utils/useApi.js'
import {
  AI_DEFAULTS, AI_PROVIDERS, detectProvider, getAiConfig, saveAiConfig, isAiConfigured, testAiConnection,
  RERANK_DEFAULTS, getRerankConfig, saveRerankConfig, isRerankConfigured, testRerankConnection,
} from '@/utils/aiClient.js'
import {
  getRemoteConfig, connectAndRegister, updateNickname,
  disconnect, saveRemoteConfig, SYNC_INTERVALS,
} from '@/utils/remoteClient.js'
import { loadAdaptRules, normalizeAdaptRules, DEFAULT_ADAPT_RULES_URL } from '@/utils/adaptRules.js'
import { DEFAULT_BLOCKED_URLS } from '@/utils/blockedUrls.js'
import BoxChartPreview from '../components/BoxChartPreview.vue'

const appStore = useAppStore()
// 设置分类页签：避免所有设置卡片堆在一页长滚动
const settingsTab = ref('ai')

// ── AI 分析配置（OpenAI 兼容接口，仅本机保存）──
const aiConfig = ref({ ...AI_DEFAULTS })
const aiSaving = ref(false)
const aiTesting = ref(false)
const aiTestResult = ref('')
const aiProvider = ref(detectProvider(AI_DEFAULTS.baseUrl))

const aiProviderDef = computed(() => AI_PROVIDERS.find(p => p.key === aiProvider.value) || null)

function pickProvider(p) {
  aiProvider.value = p.key
  aiConfig.value.baseUrl = p.baseUrl
  aiConfig.value.model = p.model
  aiTestResult.value = ''
}

function pickCustom() {
  aiProvider.value = 'custom'
  aiTestResult.value = ''
}

async function saveAi(silent = false) {
  if (!String(aiConfig.value.baseUrl || '').trim() || !String(aiConfig.value.model || '').trim()) {
    ElMessage.warning('请填写接口地址和模型')
    return false
  }
  aiSaving.value = true
  try {
    aiConfig.value = await saveAiConfig({ ...aiConfig.value })
    aiTestResult.value = ''
    if (!silent) ElMessage.success('AI 配置已保存')
    return true
  } finally {
    aiSaving.value = false
  }
}

async function testAi() {
  if (!isAiConfigured(aiConfig.value)) {
    ElMessage.warning('请先填写接口地址、API Key 和模型')
    return
  }
  const saved = await saveAi(true)
  if (!saved) return
  aiTesting.value = true
  aiTestResult.value = ''
  try {
    const reply = await testAiConnection()
    aiTestResult.value = `连接成功：${reply.slice(0, 40)}`
    ElMessage.success('AI 接口连接成功')
  } catch (e) {
    aiTestResult.value = `连接失败：${e.message}`
    ElMessage.error(e.message)
  } finally {
    aiTesting.value = false
  }
}

async function clearAiKey() {
  await saveAiConfig({ apiKey: '' })
  aiConfig.value.apiKey = ''
  aiTestResult.value = ''
  ElMessage.success('已清空 API Key')
}

// ── 重排序 Rerank（可选，硅基流动 BAAI/bge-reranker-v2-m3，Key 仅本机）──
const rerankConfig = ref({ ...RERANK_DEFAULTS })
const rerankSaving = ref(false)
const rerankTesting = ref(false)
const rerankTestResult = ref('')

async function saveRerank(silent = false) {
  if (rerankConfig.value.enabled && !isRerankConfigured({ ...rerankConfig.value, enabled: true })) {
    ElMessage.warning('启用重排序需要填写接口地址、模型和 API Key')
    return false
  }
  rerankSaving.value = true
  try {
    rerankConfig.value = await saveRerankConfig({ ...rerankConfig.value })
    rerankTestResult.value = ''
    if (!silent) ElMessage.success('重排序配置已保存')
    return true
  } finally {
    rerankSaving.value = false
  }
}

function onRerankToggle(on) {
  if (on && !String(rerankConfig.value.apiKey || '').trim()) {
    ElMessage.warning('还需填写 Rerank API Key，重排序才会生效')
  }
}

async function testRerank() {
  const saved = await saveRerank(true)
  if (!saved) return
  if (!isRerankConfigured(rerankConfig.value)) {
    ElMessage.warning('请先启用重排序并填写 Key')
    return
  }
  rerankTesting.value = true
  rerankTestResult.value = ''
  try {
    const results = await testRerankConnection()
    const top = [...results].sort((a, b) => b.score - a.score)[0]
    rerankTestResult.value = `连接成功：示例相关片段得分 ${top.score.toFixed(3)}`
    ElMessage.success('重排序接口连接成功')
  } catch (e) {
    rerankTestResult.value = `连接失败：${e.message}`
    ElMessage.error(e.message)
  } finally {
    rerankTesting.value = false
  }
}

async function clearRerankKey() {
  await saveRerankConfig({ apiKey: '' })
  rerankConfig.value.apiKey = ''
  rerankTestResult.value = ''
  ElMessage.success('已清空 Rerank Key')
}

const boxDefault = ref('product')
// 商品卡片趋势图（box1）柱状图样式：dual=双柱（浏览次数 + 停留时长）| line=柱 + 停留时长折线
const boxChartStyle = ref('dual')
function setBoxChartStyle(v) {
  if (boxChartStyle.value === v) return
  boxChartStyle.value = v
  autoSave()
}

// ── 快捷话术管理（客服页聊天面板顶部显示）──
const DEFAULT_PHRASES = [
  '你好，这款有货吗？', '最低多少钱？', '支持一件代发吗？', '可以发样品吗？',
  '多久能发货？', '可以定制吗？', '物流走什么快递？', '有量大优惠吗？',
]
const phrases = ref([])
const newPhrase = ref('')

async function savePhrases() {
  await browser.storage.local.set({ imQuickPhrases: [...phrases.value] })
}
function addPhrase() {
  const t = newPhrase.value.trim()
  if (!t) return
  phrases.value.push(t.slice(0, 60))
  newPhrase.value = ''
  savePhrases()
  ElMessage.success('已添加')
}
function removePhrase(i) {
  phrases.value.splice(i, 1)
  savePhrases()
}

// 富文本工具栏配置（精简：仅保留常用项，避免窗口内换行）
const toolbarConfig = ref({
  bold: true,
  italic: true,
  image: true,
  fullscreen: true,
})

const fontSizeOptions = [
  { label: '小', value: 'small' },
  { label: '中', value: 'medium' },
  { label: '大', value: 'large' },
]

// 1688 页面渲染开关
const pageSwitches = ref({
  enableSearchList: true,
  enableOfferList: true,
  enableHomeRecommend: true,
  enableShopPage: true,
  enableFactorySearch: true,
  enableStopLoading: true,
  enableCleanUrl: true,
})

// 找工厂卡片默认页签（note=备注 / trend=趋势，卡片上鼠标悬停切换）
const factoryCardTab = ref('note')

// ── 存储管理（单机版 IndexedDB）──
const storage = ref(null) // { usageMB, quotaMB, counts }
const quotaInput = ref(100)
const importing = ref(false)
const clearingStore = ref('') // 正在清理的数据类型（'' = 空闲）
const keepDays = ref(30)

// 数据清单：类型 → 展示名 / 说明 / 保护级 / 流水标记
const storeRows = [
  { store: 'profile', label: '个人资料', desc: '昵称、头像颜色', protect: true },
  { store: 'comments', label: '我的笔记/评论', desc: '商品/供应商协作笔记，创作数据', protect: true },
  { store: 'products', label: '商品信息', desc: '标题、图片、供应商名映射', cascade: true },
  { store: 'suppliers', label: '供应商', desc: '店铺名称、地址、会员号' },
  { store: 'updates', label: '更新日志', desc: '管理后台发布的更新公告' },
  { store: 'view_records', label: '浏览记录', desc: '点进详情页记录，影响累计浏览/趋势图', flow: true },
  { store: 'appear_records', label: '出现记录', desc: '列表页刷出记录，影响累计出现', flow: true },
  { store: 'operation_logs', label: '操作日志', desc: '本机操作审计记录', flow: true },
  { store: 'remote_snapshot', label: '服务器快照', desc: '他人共享数据缓存，下次同步自动恢复' },
]

// 清空商品时的级联选项弹窗（默认都不连带）
const cascadeDialog = ref({ visible: false, count: 0, withRecords: false, withComments: false })

async function loadStorage() {
  const res = await api('/api/v1/local/storage', 'GET')
  if (res.code === 200) {
    storage.value = res.data
    quotaInput.value = res.data.quotaMB
  }
}

async function saveQuota() {
  await api('/api/v1/local/quota', 'PUT', { quotaMB: quotaInput.value })
  ElMessage.success('存储上限已更新')
  loadStorage()
}

// 逐类清空：保护类需输入 DELETE，商品类走级联弹窗，其余二次确认
async function confirmClearStore(row) {
  const count = storage.value.counts[row.store] ?? 0
  if (count === 0) {
    ElMessage.info(`「${row.label}」当前没有数据，无需清理`)
    return
  }
  if (row.cascade) {
    cascadeDialog.value = { visible: true, count, withRecords: false, withComments: false }
    return
  }
  if (row.protect) {
    try {
      const { value } = await ElMessageBox.prompt(
        `「${row.label}」属于建议保留数据，清空后无法恢复，建议先导出备份。\n\n如确认清空，请输入：`,
        '高危操作确认',
        {
          confirmButtonText: '确认清空',
          cancelButtonText: '取消',
          inputPlaceholder: '输入 DELETE 确认',
          inputPattern: /^DELETE$/,
          inputErrorMessage: '请完整输入 DELETE',
        }
      )
      if (value !== 'DELETE') return
    } catch { return }
  } else {
    try {
      await ElMessageBox.confirm(
        `确定清空「${row.label}」？当前共 ${count} 条。\n该操作不可恢复，删除前建议先导出备份。`,
        '清空确认',
        { type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消' }
      )
    } catch { return }
  }
  await doClearStore(row.store)
}

async function doClearStore(store) {
  clearingStore.value = store
  try {
    const res = await api('/api/v1/local/clear-store', 'POST', { store })
    if (res.code === 200) ElMessage.success(`已清空「${storeRows.find(r => r.store === store)?.label || store}」`)
  } finally {
    clearingStore.value = ''
    loadStorage()
  }
}

async function doClearProducts() {
  clearingStore.value = 'products'
  try {
    const res = await api('/api/v1/local/clear-store', 'POST', {
      store: 'products',
      cascade: { records: cascadeDialog.value.withRecords, comments: cascadeDialog.value.withComments },
    })
    cascadeDialog.value.visible = false
    const n = res.data?.counts?.products ?? 0
    const tail = [
      cascadeDialog.value.withRecords ? '连带流水' : '',
      cascadeDialog.value.withComments ? '连带笔记' : '',
    ].filter(Boolean).join('、')
    ElMessage.success(`已清空 ${n} 个商品信息${tail ? '（' + tail + '）' : ''}`)
  } finally {
    clearingStore.value = ''
    loadStorage()
  }
}

// 快捷清理：保留最近 N 天的流水（浏览/出现/操作日志）
async function runPrune() {
  clearingStore.value = 'prune'
  try {
    const res = await api('/api/v1/local/prune', 'POST', { days: keepDays.value })
    const d = res.data?.deleted || {}
    const n = (d.view_records || 0) + (d.appear_records || 0) + (d.operation_logs || 0)
    if (n > 0) ElMessage.success(`已清理 ${n} 条 ${keepDays.value} 天前的流水记录`)
    else ElMessage.info(`没有早于最近 ${keepDays.value} 天的流水记录`)
  } finally {
    clearingStore.value = ''
    loadStorage()
  }
}

async function exportData() {
  const res = await api('/api/v1/local/export', 'POST', {})
  if (res.code !== 200) return
  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `alocs-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success('备份文件已导出')
}

function onImportFile(ev) {
  const file = ev.target.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = async (e) => {
    try {
      const data = JSON.parse(e.target.result)
      importing.value = true
      const res = await api('/api/v1/local/import', 'POST', { data, mode: 'merge' })
      importing.value = false
      if (res.code === 200) {
        ElMessage.success('导入成功，数据已合并到本机')
        loadStorage()
      } else {
        ElMessage.error(res.message || '导入失败')
      }
    } catch (err) {
      importing.value = false
      ElMessage.error('文件格式错误，导入失败')
    }
    ev.target.value = ''
  }
  reader.readAsText(file)
}

// ════════════════════════════════════
// 服务器连接（多人共享）
// ════════════════════════════════════
const connected = ref(false)
const connecting = ref(false)
const syncing = ref(false)
const serverInput = ref('')
const nicknameInput = ref('')
const shareEnabled = ref(false)
const multi = ref({ showOthersComments: true, showOthersViews: true, showOnListPage: true })
const syncText = ref('尚未同步')
const syncMode = ref('auto')
const syncInterval = ref(5)
const intervals = SYNC_INTERVALS

async function refreshRemote() {
  const cfg = await getRemoteConfig()
  connected.value = !!cfg.serverAddress
  if (cfg.serverAddress) serverInput.value = cfg.serverAddress
  nicknameInput.value = cfg.nickname
  shareEnabled.value = cfg.shareEnabled
  multi.value = cfg.multiSettings
  syncMode.value = cfg.syncMode
  syncInterval.value = cfg.syncInterval
  syncText.value = cfg.syncState.last_pull_at
    ? new Date(cfg.syncState.last_pull_at).toLocaleString('zh-CN', { hour12: false })
    : '尚未同步'
}

// 连接并注册
async function onConnect() {
  connecting.value = true
  try {
    await connectAndRegister(serverInput.value, nicknameInput.value)
    ElMessage.success('连接成功，已完成首次同步')
    refreshRemote()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    connecting.value = false
  }
}

// 修改昵称
async function onChangeNickname() {
  try {
    await updateNickname(nicknameInput.value)
    ElMessage.success('昵称已更新')
  } catch (e) {
    ElMessage.error(e.message)
    refreshRemote()
  }
}

// 同步方式切换：自动 / 仅手动
async function onSyncModeChange() {
  await saveRemoteConfig({ syncMode: syncMode.value })
  ElMessage.success(syncMode.value === 'manual' ? '已切换为仅手动同步' : '已开启自动同步')
  // 切回自动时立即同步一次，避免干等一个间隔
  if (syncMode.value === 'auto') onManualSync()
}

// 自动同步间隔变更
async function onIntervalChange() {
  await saveRemoteConfig({ syncInterval: syncInterval.value })
  ElMessage.success(`同步间隔已设为 ${syncInterval.value} 分钟`)
}

// 共享同意开关
async function onShareChange(v) {
  await saveRemoteConfig({ shareEnabled: v })
  ElMessage.success(v ? '已同意共享，下次同步时上传数据' : '已关闭共享')
  if (v) onManualSync()
}

// 三个他人数据展示开关
async function saveMulti() {
  await saveRemoteConfig({ multiSettings: { ...multi.value } })
}

// 立即同步（交给 background 执行）
async function onManualSync() {
  syncing.value = true
  try {
    const res = await browser.runtime.sendMessage({ type: 'remote-sync' })
    if (res.code !== 200) throw new Error(res.message)
    ElMessage.success('同步完成')
    refreshRemote()
  } catch (e) {
    ElMessage.error('同步失败：' + e.message)
  } finally {
    syncing.value = false
  }
}

// 断开连接，回到单机模式
async function onDisconnect() {
  try {
    await ElMessageBox.confirm(
      '断开后将回到单机模式，不再显示他人数据，本机数据保留。',
      '断开连接', { type: 'warning', confirmButtonText: '断开', cancelButtonText: '取消' }
    )
  } catch { return }
  await disconnect()
  ElMessage.success('已断开连接')
  refreshRemote()
}

onMounted(async () => {
  const stored = await browser.storage.local.get(['boxDefault', 'boxChartStyle', 'toolbarConfig', 'appSettings', 'imQuickPhrases'])
  aiConfig.value = await getAiConfig()
  aiProvider.value = detectProvider(aiConfig.value.baseUrl)
  rerankConfig.value = await getRerankConfig()
  if (stored.boxDefault) boxDefault.value = stored.boxDefault
  boxChartStyle.value = stored.boxChartStyle === 'line' ? 'line' : 'dual'
  if (stored.toolbarConfig) Object.assign(toolbarConfig.value, stored.toolbarConfig)

  if (stored.appSettings) {
    pageSwitches.value.enableSearchList = stored.appSettings.enableSearchList ?? true
    pageSwitches.value.enableOfferList = stored.appSettings.enableOfferList ?? true
    pageSwitches.value.enableHomeRecommend = stored.appSettings.enableHomeRecommend ?? true
    pageSwitches.value.enableShopPage = stored.appSettings.enableShopPage ?? true
    pageSwitches.value.enableFactorySearch = stored.appSettings.enableFactorySearch ?? true
    pageSwitches.value.enableStopLoading = stored.appSettings.enableStopLoading ?? true
    pageSwitches.value.enableCleanUrl = stored.appSettings.enableCleanUrl ?? true
    factoryCardTab.value = stored.appSettings.factoryCardDefaultTab === 'trend' ? 'trend' : 'note'
  }
  if (Array.isArray(stored.imQuickPhrases) && stored.imQuickPhrases.length) {
    phrases.value = [...stored.imQuickPhrases]
  } else {
    // 未自定义过 → 展示与客服页面板相同的默认话术（首次编辑时才落盘）
    phrases.value = [...DEFAULT_PHRASES]
  }
  loadStorage()
  await refreshRemote()
  await refreshAdaptRules()
  await refreshBlockedUrls()
  // 未连接且昵称为空时，用个人资料昵称预填
  if (!connected.value && !nicknameInput.value) {
    const p = await getProfile()
    if (p.nickname && p.nickname !== '我') nicknameInput.value = p.nickname
  }
})

// ── 1688 页面适配规则热更新（搜索页改版时无需重装插件，本机数据不受影响）──
const adaptRulesText = ref('')
const adaptRulesUrl = ref('')
const adaptRulesStatus = ref('')
const adaptRulesAutoInfo = ref('')
const adaptSaving = ref(false)
const adaptFetching = ref(false)

function fmtCheckTime(ts) {
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function refreshAdaptRules() {
  const {
    adaptRules, adaptRulesUrl: savedUrl, adaptRulesCheckedAt, adaptRulesCheckError,
  } = await browser.storage.local.get(['adaptRules', 'adaptRulesUrl', 'adaptRulesCheckedAt', 'adaptRulesCheckError'])
  if (savedUrl) adaptRulesUrl.value = savedUrl
  else if (!adaptRulesUrl.value) adaptRulesUrl.value = DEFAULT_ADAPT_RULES_URL
  const cur = await loadAdaptRules()
  adaptRulesText.value = JSON.stringify(cur, null, 2)
  adaptRulesStatus.value = adaptRules
    ? `已应用自定义规则（版本 ${cur.version}）`
    : `使用内置规则（版本 ${cur.version}）`
  if (!adaptRulesCheckedAt) adaptRulesAutoInfo.value = '尚未自动检查远程规则'
  else if (adaptRulesCheckError) adaptRulesAutoInfo.value = `上次检查失败：${adaptRulesCheckError}（${fmtCheckTime(adaptRulesCheckedAt)}）`
  else adaptRulesAutoInfo.value = `上次检查远程规则：${fmtCheckTime(adaptRulesCheckedAt)}`
}

function parseAdaptRulesText(text) {
  return normalizeAdaptRules(JSON.parse(text))
}

async function saveAdaptRules(rules) {
  await browser.storage.local.set({
    adaptRules: rules,
    adaptRulesUrl: adaptRulesUrl.value.trim(),
    adaptRulesCheckedAt: Date.now(),
    adaptRulesCheckError: '',
  })
  await refreshAdaptRules()
}

async function applyAdaptRules() {
  let rules
  try {
    rules = parseAdaptRulesText(adaptRulesText.value)
  } catch (e) {
    ElMessage.error('规则格式错误：' + (e.message || e))
    return
  }
  adaptSaving.value = true
  try {
    await saveAdaptRules(rules)
    ElMessage.success('规则已应用，刷新 1688 页面后生效')
  } finally {
    adaptSaving.value = false
  }
}

function onAdaptFile(ev) {
  const file = ev.target.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = async (e) => {
    adaptRulesText.value = String(e.target.result || '')
    await applyAdaptRules()
  }
  reader.readAsText(file)
  ev.target.value = ''
}

async function downloadAdaptRules() {
  const url = adaptRulesUrl.value.trim()
  if (!url) {
    ElMessage.warning('请先填写规则 URL')
    return
  }
  if (!/^https?:\/\//i.test(url)) {
    ElMessage.warning('规则 URL 需以 http:// 或 https:// 开头')
    return
  }
  adaptFetching.value = true
  try {
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const rules = parseAdaptRulesText(await res.text())
    await saveAdaptRules(rules)
    ElMessage.success('规则已下载并应用，刷新 1688 页面后生效')
  } catch (e) {
    ElMessage.error('下载/解析规则失败：' + (e.message || e))
  } finally {
    adaptFetching.value = false
  }
}

async function resetAdaptRules() {
  await browser.storage.local.remove('adaptRules')
  await refreshAdaptRules()
  ElMessage.success('已恢复内置规则')
}

// ── 屏蔽页面 URL（命中后该页面不注入插件 UI；内置默认 + 自定义）──
const blockedUrlsText = ref('')
const blockedSaving = ref(false)
const blockedDefaults = DEFAULT_BLOCKED_URLS

async function refreshBlockedUrls() {
  const { blockedUrls } = await browser.storage.local.get('blockedUrls')
  blockedUrlsText.value = Array.isArray(blockedUrls) ? blockedUrls.join('\n') : ''
}

function parseBlockedUrls(text) {
  const out = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#') || out.includes(s)) continue
    out.push(s)
  }
  return out
}

async function saveBlockedUrls() {
  const list = parseBlockedUrls(blockedUrlsText.value)
  blockedSaving.value = true
  try {
    if (list.length) await browser.storage.local.set({ blockedUrls: list })
    else await browser.storage.local.remove('blockedUrls')
    blockedUrlsText.value = list.join('\n')
    ElMessage.success('屏蔽规则已保存，刷新对应 1688 页面后生效')
  } finally {
    blockedSaving.value = false
  }
}

async function resetBlockedUrls() {
  await browser.storage.local.remove('blockedUrls')
  blockedUrlsText.value = ''
  ElMessage.success('已清空自定义屏蔽，仅保留内置默认屏蔽')
}

// ── 所有设置修改后自动保存（无防抖，立即落盘）──
async function autoSave() {
  // 构建完整的 appSettings
  const appSettings = {
    autoCheckUpdate: appStore.config.settings.autoCheckUpdate,
    defaultProductView: appStore.config.settings.defaultProductView,
    enableSearchList: pageSwitches.value.enableSearchList,
    enableOfferList: pageSwitches.value.enableOfferList,
    enableHomeRecommend: pageSwitches.value.enableHomeRecommend,
    enableShopPage: pageSwitches.value.enableShopPage,
    enableFactorySearch: pageSwitches.value.enableFactorySearch,
    enableStopLoading: pageSwitches.value.enableStopLoading,
    enableCleanUrl: pageSwitches.value.enableCleanUrl,
    factoryCardDefaultTab: factoryCardTab.value,
  }

  // 同步内存
  Object.assign(appStore.config.settings, {
    enableSearchList: pageSwitches.value.enableSearchList,
    enableOfferList: pageSwitches.value.enableOfferList,
    enableHomeRecommend: pageSwitches.value.enableHomeRecommend,
    enableShopPage: pageSwitches.value.enableShopPage,
    enableFactorySearch: pageSwitches.value.enableFactorySearch,
    enableStopLoading: pageSwitches.value.enableStopLoading,
    enableCleanUrl: pageSwitches.value.enableCleanUrl,
  })

  // 保存全部
  await browser.storage.local.set({
    appSettings,
    boxDefault: boxDefault.value,
    boxChartStyle: boxChartStyle.value,
    toolbarConfig: toolbarConfig.value,
  })

  ElMessage({
    message: '已保存',
    type: 'success',
    duration: 1200,
    showClose: false,
  })
}
</script>

<template>
  <section>
    <h2 class="page-title">系统设置</h2>

    <el-tabs v-model="settingsTab" class="settings-tabs">
    <el-tab-pane label="AI 配置" name="ai">

    <!-- AI 分析配置：接口地址 / API Key / 模型（仅本机保存） -->
    <el-card style="margin-bottom:16px">
      <template #header>AI 分析配置（OpenAI 兼容接口）</template>
      <el-form label-width="110px">
        <el-form-item label="服务商">
          <div class="ai-providers">
            <el-button
              v-for="p in AI_PROVIDERS"
              :key="p.key"
              size="small"
              :type="aiProvider === p.key ? 'primary' : 'default'"
              @click="pickProvider(p)"
            >{{ p.label }}</el-button>
            <el-button size="small" :type="aiProvider === 'custom' ? 'primary' : 'default'" @click="pickCustom">自定义</el-button>
            <a v-if="aiProviderDef" class="ai-doc" :href="aiProviderDef.docs" target="_blank" rel="noreferrer">接口文档</a>
            <a v-if="aiProviderDef?.keyUrl" class="ai-doc" :href="aiProviderDef.keyUrl" target="_blank" rel="noreferrer">申请 Key</a>
          </div>
          <div class="switch-desc">
            <template v-if="aiProvider === 'sensenova'">商汤日日新（OpenAI 兼容）。在商汤控制台申请以 sk- 开头的 Key 填到下方即可；模型可选 {{ aiProviderDef?.models.join(' / ') }}</template>
            <template v-else-if="aiProviderDef">已填入 {{ aiProviderDef.label }} 的默认地址和模型，可按需修改；Key 请到服务商控制台申请</template>
            <template v-else>任意 OpenAI 兼容接口：填到 /v1 即可（自动补 /chat/completions），也可直接填完整的 /chat/completions 地址</template>
          </div>
        </el-form-item>
        <el-form-item label="接口地址">
          <el-input v-model="aiConfig.baseUrl" placeholder="https://token.sensenova.cn/v1" style="width:380px" />
          <div class="switch-desc">DeepSeek、通义、智谱、中转站等 OpenAI 兼容接口同样适用</div>
        </el-form-item>
        <el-form-item label="API Key">
          <el-input v-model="aiConfig.apiKey" type="password" show-password placeholder="sk-..." style="width:380px" />
          <div class="switch-desc">仅保存在本机浏览器，不会上传到同步服务器；调用时直接发送到你填写的接口地址</div>
        </el-form-item>
        <el-form-item label="模型">
          <el-input v-model="aiConfig.model" placeholder="sensenova-6.8-flash-lite" style="width:260px" />
          <span v-if="aiProviderDef?.models?.length" class="switch-desc" style="margin-left:12px">常用：{{ aiProviderDef.models.join('、') }}</span>
        </el-form-item>
        <el-form-item label="温度">
          <el-slider v-model="aiConfig.temperature" :min="0" :max="1" :step="0.1" style="width:240px" />
          <span class="switch-desc" style="margin-left:12px">越低越稳定，采购分析建议 0.2–0.4</span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="aiSaving" @click="saveAi()">保存</el-button>
          <el-button :loading="aiTesting" @click="testAi">测试连接</el-button>
          <el-button v-if="aiConfig.apiKey" text type="danger" @click="clearAiKey">清空 Key</el-button>
          <span v-if="aiTestResult" class="ai-test-result" :class="{ bad: aiTestResult.startsWith('连接失败') }">{{ aiTestResult }}</span>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- 重排序 Rerank：本地 BM25 召回后重新打分（可选） -->
    <el-card style="margin-bottom:16px">
      <template #header>重排序 Rerank（可选 · 硅基流动 BAAI/bge-reranker-v2-m3）</template>
      <el-form label-width="110px">
        <el-form-item label="启用">
          <el-switch v-model="rerankConfig.enabled" @change="onRerankToggle" />
          <span class="switch-desc" style="margin-left:12px">
            开启后「AI 分析 → 定向检索」会先用本地 BM25 召回候选，再由 Rerank 模型重新排序；只发送候选文本，不上传全量数据
          </span>
        </el-form-item>
        <el-form-item label="接口地址">
          <el-input v-model="rerankConfig.baseUrl" placeholder="https://api.siliconflow.cn/v1" style="width:380px" />
          <a class="ai-doc" href="https://api-docs.siliconflow.cn/docs/api/rerank-post" target="_blank" rel="noreferrer">接口文档</a>
          <div class="switch-desc">自动补 /rerank；也兼容其他返回 results[].relevance_score 的重排序服务</div>
        </el-form-item>
        <el-form-item label="模型">
          <el-input v-model="rerankConfig.model" placeholder="BAAI/bge-reranker-v2-m3" style="width:260px" />
        </el-form-item>
        <el-form-item label="API Key">
          <el-input v-model="rerankConfig.apiKey" type="password" show-password placeholder="sk-..." style="width:380px" />
          <a class="ai-doc" href="https://cloud.siliconflow.cn/account/ak" target="_blank" rel="noreferrer">申请 Key</a>
          <div class="switch-desc">与对话模型的 Key 分开填写；仅保存在本机浏览器</div>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="rerankSaving" @click="saveRerank()">保存</el-button>
          <el-button :loading="rerankTesting" @click="testRerank">测试重排序</el-button>
          <el-button v-if="rerankConfig.apiKey" text type="danger" @click="clearRerankKey">清空 Key</el-button>
          <span v-if="rerankTestResult" class="ai-test-result" :class="{ bad: rerankTestResult.startsWith('连接失败') }">{{ rerankTestResult }}</span>
        </el-form-item>
      </el-form>
    </el-card>
    </el-tab-pane>

    <el-tab-pane label="多人共享" name="sync">
    <el-card style="margin-bottom:16px">
      <template #header>服务器连接 · 多人共享</template>

      <!-- 未连接：填写地址+昵称 -->
      <el-form v-if="!connected" label-width="100px">
        <el-form-item label="服务器地址">
          <el-input
            v-model="serverInput"
            placeholder="http://192.168.1.100:3000"
            style="width:320px"
          />
        </el-form-item>
        <el-form-item label="我的昵称">
          <el-input
            v-model="nicknameInput"
            placeholder="如：阿康"
            style="width:200px"
            maxlength="20"
            @keyup.enter="onConnect"
          />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="connecting" @click="onConnect">连接并注册</el-button>
          <span class="switch-desc" style="margin-left:12px">不连接即为单机模式，数据只保存在本机</span>
        </el-form-item>
      </el-form>

      <!-- 已连接：状态、共享开关、他人数据开关 -->
      <el-form v-else label-width="110px">
        <el-form-item label="连接状态">
          <el-tag type="success" size="small">已连接</el-tag>
          <span style="margin-left:10px;color:#606266;font-size:13px">{{ serverInput }}</span>
        </el-form-item>
        <el-form-item label="我的昵称">
          <el-input
            v-model="nicknameInput"
            style="width:160px"
            maxlength="20"
            @change="onChangeNickname"
          />
        </el-form-item>
        <el-form-item label="最近同步">
          <span style="color:#606266;font-size:13px">{{ syncText }}</span>
          <el-button size="small" style="margin-left:12px" :loading="syncing" @click="onManualSync">立即同步</el-button>
        </el-form-item>
        <el-form-item label="同步方式">
          <el-radio-group v-model="syncMode" @change="onSyncModeChange">
            <el-radio value="auto">自动同步</el-radio>
            <el-radio value="manual">仅手动</el-radio>
          </el-radio-group>
          <div class="switch-desc">手动模式下不会自动联网，仅在点击「立即同步」时同步</div>
        </el-form-item>
        <el-form-item v-if="syncMode === 'auto'" label="同步间隔">
          <el-select v-model="syncInterval" style="width:120px" @change="onIntervalChange">
            <el-option v-for="m in intervals" :key="m" :label="`每 ${m} 分钟`" :value="m" />
          </el-select>
        </el-form-item>

        <el-divider content-position="left">数据共享</el-divider>
        <el-form-item label="共享我的数据">
          <el-switch
            v-model="shareEnabled"
            active-text="同意共享"
            inactive-text="不共享"
            @change="onShareChange"
          />
          <div class="switch-desc">同意后，我的笔记与浏览/出现流水将上传服务器、团队可见；不共享也能查看他人数据</div>
        </el-form-item>

        <el-divider content-position="left">他人数据展示</el-divider>
        <el-form-item label="他人笔记">
          <el-switch v-model="multi.showOthersComments" @change="saveMulti" />
          <div class="switch-desc">商品/供应商详情中显示其他人的笔记</div>
        </el-form-item>
        <el-form-item label="他人浏览数量">
          <el-switch v-model="multi.showOthersViews" @change="saveMulti" />
          <div class="switch-desc">数据页显示其他人的浏览、出现次数</div>
        </el-form-item>
        <el-form-item label="列表页显示">
          <el-switch v-model="multi.showOnListPage" @change="saveMulti" />
          <div class="switch-desc">1688 搜索/店铺列表卡片上显示其他人的笔记与数量</div>
        </el-form-item>

        <el-form-item>
          <el-button type="danger" plain @click="onDisconnect">断开连接（回到单机模式）</el-button>
        </el-form-item>
      </el-form>
    </el-card>
    </el-tab-pane>

    <el-tab-pane label="页面与显示" name="page">
    <el-card style="margin-bottom:16px">
      <template #header>基础设置</template>
      <el-form label-width="140px">
        <el-form-item label="Box 默认面板">
          <el-select v-model="boxDefault" @change="autoSave">
            <el-option label="商品信息" value="product" />
            <el-option label="供应商信息" value="supplier" />
          </el-select>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- 商品卡片趋势图样式（box1 柱状图：浏览次数 + 详情页停留时长） -->
    <el-card style="margin-bottom:16px">
      <template #header>商品卡片趋势图样式（搜索列表卡片 box1，修改后自动保存）</template>
      <div class="chart-style-options">
        <button
          type="button"
          class="cso-item"
          :class="{ active: boxChartStyle === 'dual' }"
          @click="setBoxChartStyle('dual')"
        >
          <div class="cso-name">双柱样式</div>
          <div class="cso-desc">金柱 = 浏览次数，青柱 = 停留时长（右轴）</div>
        </button>
        <button
          type="button"
          class="cso-item"
          :class="{ active: boxChartStyle === 'line' }"
          @click="setBoxChartStyle('line')"
        >
          <div class="cso-name">柱 + 时长线</div>
          <div class="cso-desc">金柱 = 浏览次数，青线 = 停留时长趋势（右轴）</div>
        </button>
      </div>
      <BoxChartPreview :variant="boxChartStyle" />
      <div class="switch-desc chart-style-tip">
        停留时长取自商品详情页的停留计时（按天汇总）；选择后刷新 1688 列表页即可生效，悬停预览可查看每日出现 / 浏览 / 停留明细。
      </div>
    </el-card>

    <!-- 快捷话术管理（客服页聊天面板顶部显示） -->
    <el-card style="margin-bottom:16px">
      <template #header>快捷话术（客服页聊天面板顶部显示，点击自动填入输入框）</template>
      <div class="phrase-manage">
        <div v-for="(p, i) in phrases" :key="i + p" class="pm-row">
          <span class="pm-text">{{ p }}</span>
          <el-button size="small" type="danger" plain @click="removePhrase(i)">删除</el-button>
        </div>
        <div v-if="!phrases.length" class="pm-empty">暂无话术，添加后显示在客服页聊天面板顶部</div>
        <div class="pm-add">
          <el-input v-model="newPhrase" placeholder="添加常用话术…" maxlength="60" class="pm-input" @keyup.enter="addPhrase" />
          <el-button type="primary" @click="addPhrase">添加</el-button>
        </div>
        <div class="pm-tip">删除/添加即时生效，客服页聊天面板自动同步</div>
      </div>
    </el-card>

    <!-- 1688 页面渲染开关 -->
    <el-card style="margin-bottom:16px">
      <template #header>1688 页面渲染开关（修改后自动保存）</template>
      <el-form label-width="180px">
        <el-form-item label="搜索列表页">
          <el-switch v-model="pageSwitches.enableSearchList" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">s.1688.com / search.1688.com 搜索结果页</div>
        </el-form-item>
        <el-form-item label="以图搜款页">
          <el-switch v-model="pageSwitches.enableOfferList" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">1688 货源/以图搜款页</div>
        </el-form-item>
        <el-form-item label="首页推荐">
          <el-switch v-model="pageSwitches.enableHomeRecommend" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">www.1688.com 首页推荐/精选货源卡片</div>
        </el-form-item>
        <el-form-item label="供应商店铺页">
          <el-switch v-model="pageSwitches.enableShopPage" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">shop***.1688.com 供应商店铺首页 / 全部商品(offerlist)页</div>
        </el-form-item>
        <el-form-item label="找工厂页">
          <el-switch v-model="pageSwitches.enableFactorySearch" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">s.1688.com/company/pc/factory_search.htm 工厂卡片右侧备注（与商品页「供应商」页签同一份）</div>
        </el-form-item>
        <el-form-item label="找工厂卡片默认页签">
          <el-radio-group v-model="factoryCardTab" @change="autoSave">
            <el-radio value="note">备注</el-radio>
            <el-radio value="trend">趋势（折线图）</el-radio>
          </el-radio-group>
          <div class="switch-desc">打开找工厂页时卡片先显示哪一页签；页签胶囊在卡片右上角，鼠标放上去即可切换</div>
        </el-form-item>
        <el-form-item label="停止页面加载">
          <el-switch v-model="pageSwitches.enableStopLoading" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">进入商品详情页时自动停止页面加载，有些页面可能无法加载详情页，默认关闭</div>
        </el-form-item>
        <el-form-item label="净化详情页链接">
          <el-switch v-model="pageSwitches.enableCleanUrl" active-text="开启" inactive-text="关闭" @change="autoSave" />
          <div class="switch-desc">进入详情页自动去掉链接后缀参数，页面右侧出现悬浮按钮可一键复制干净链接</div>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- 富文本工具栏配置 -->
    <el-card>
      <template #header>评论编辑器工具栏（修改后自动保存）</template>
      <el-form label-width="100px">
        <el-form-item label="工具栏按钮">
          <el-checkbox v-model="toolbarConfig.bold" @change="autoSave">加粗</el-checkbox>
          <el-checkbox v-model="toolbarConfig.italic" @change="autoSave">斜体</el-checkbox>
          <el-checkbox v-model="toolbarConfig.image" @change="autoSave">插入图片</el-checkbox>
          <span class="switch-desc">评论框内可直接 Ctrl+V 粘贴截图</span>
        </el-form-item>
        <el-form-item label="全屏按钮">
          <el-switch v-model="toolbarConfig.fullscreen" active-text="显示" inactive-text="隐藏" @change="autoSave" />
        </el-form-item>
      </el-form>
    </el-card>
    </el-tab-pane>

    <el-tab-pane label="规则与屏蔽" name="rules">
    <!-- 屏蔽页面 URL：命中后整页不注入插件 UI -->
    <el-card style="margin-bottom:16px">
      <template #header>屏蔽页面 URL（命中后该页面不显示插件内容）</template>
      <el-form label-width="110px">
        <el-form-item label="内置默认">
          <el-tag v-for="u in blockedDefaults" :key="u" size="small" type="info" style="margin-right:6px">{{ u }}</el-tag>
          <div class="switch-desc">购物车页等默认不注入任何插件内容；下面的自定义规则在其基础上追加</div>
        </el-form-item>
        <el-form-item label="自定义规则">
          <el-input
            v-model="blockedUrlsText"
            type="textarea"
            :rows="4"
            spellcheck="false"
            placeholder="每行一条，例如：&#10;cart.1688.com&#10;www.1688.com/page/offerlist.htm&#10;*://*.1688.com/company/*"
          />
          <div class="switch-desc">
            每行一条，支持：域名（cart.1688.com）、域名+路径（www.1688.com/page/xxx.htm）、通配符（*://*.1688.com/cart*）；# 开头为注释。保存后刷新对应 1688 页面生效（页面脚本启动时读取）。
          </div>
        </el-form-item>
        <el-form-item label="操作">
          <el-button type="primary" :loading="blockedSaving" @click="saveBlockedUrls">保存屏蔽规则</el-button>
          <el-button text type="danger" @click="resetBlockedUrls">清空自定义</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- 页面适配规则热更新：1688 搜索页改版时无需重装插件 -->
    <el-card style="margin-bottom:16px">
      <template #header>1688 页面适配规则（搜索页改版时热更新，不用重装插件）</template>
      <el-form label-width="110px">
        <el-form-item label="当前状态">
          <el-tag :type="adaptRulesStatus.startsWith('已应用') ? 'success' : 'info'" size="small">{{ adaptRulesStatus }}</el-tag>
          <span class="switch-desc" style="margin-left:10px">{{ adaptRulesAutoInfo }}</span>
        </el-form-item>
        <el-form-item label="规则 JSON">
          <el-input
            v-model="adaptRulesText"
            type="textarea"
            :rows="10"
            spellcheck="false"
            style="font-family: Menlo, Consolas, monospace; font-size: 12px"
          />
          <div class="switch-desc">
            1688 改版时只需更新此规则：renderConfigs 配卡片挂载选择器，supplierSelectors 配供应商名选择器，genericSelectors 配兜底扫描，offerIdAttrs 配直接取商品 ID 的属性；应用后刷新 1688 页面生效，本机数据不受影响。
          </div>
        </el-form-item>
        <el-form-item label="操作">
          <el-button type="primary" :loading="adaptSaving" @click="applyAdaptRules">应用规则</el-button>
          <label class="import-btn">
            <input type="file" accept=".json" style="display:none" @change="onAdaptFile" />
            <el-button plain>导入 JSON 文件</el-button>
          </label>
          <el-button plain :loading="adaptFetching" @click="downloadAdaptRules">从 URL 下载</el-button>
          <el-button text type="danger" @click="resetAdaptRules">恢复内置默认</el-button>
        </el-form-item>
        <el-form-item label="规则 URL">
          <el-input v-model="adaptRulesUrl" placeholder="https://.../adapt-rules.json" style="width:420px" />
          <div class="switch-desc">默认指向本仓库 standalone-local 分支的规则文件；后台每 6 小时自动检查更新一次，打开 1688 列表页时也会触发检查（失败静默），也可点「从 URL 下载」立即拉取应用</div>
        </el-form-item>
      </el-form>
    </el-card>
    </el-tab-pane>

    <el-tab-pane label="数据与备份" name="data">
    <!-- 存储管理（单机版 IndexedDB） -->
    <el-card style="margin-bottom:16px">
      <template #header>
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span>存储管理（数据保存在本机浏览器）</span>
          <el-button size="small" @click="loadStorage">刷新用量</el-button>
        </div>
      </template>
      <el-form label-width="140px" v-if="storage">
        <el-form-item label="当前占用">
          <span class="storage-usage">{{ storage.usageMB }} MB</span>
          <el-progress
            :percentage="Math.min(100, +(storage.usageMB / storage.quotaMB * 100).toFixed(1))"
            :stroke-width="10"
            style="width:260px;margin-left:12px"
            :color="storage.usageMB / storage.quotaMB > 0.8 ? '#e74c3c' : '#c9975c'"
          />
        </el-form-item>
        <el-form-item label="数据清单">
          <el-table :data="storeRows" size="small" border style="width:100%">
            <el-table-column label="分类" width="120">
              <template #default="{ row }">{{ row.label }}</template>
            </el-table-column>
            <el-table-column label="说明 / 删除影响" min-width="190">
              <template #default="{ row }">
                <span class="store-desc">{{ row.desc }}</span>
              </template>
            </el-table-column>
            <el-table-column label="条数" width="70" align="right">
              <template #default="{ row }">{{ storage.counts[row.store] ?? 0 }}</template>
            </el-table-column>
            <el-table-column label="建议" width="90" align="center">
              <template #default="{ row }">
                <el-tag v-if="row.protect" size="small" type="warning">建议保留</el-tag>
                <el-tag v-else-if="row.flow" size="small" type="success">流水可清</el-tag>
                <span v-else style="color:#909399;font-size:12px">可清理</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="80" align="center">
              <template #default="{ row }">
                <el-button
                  size="small" text type="danger"
                  :disabled="!!clearingStore"
                  @click="confirmClearStore(row)"
                >清空</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div class="switch-desc" style="margin-top:6px">
            清空不可恢复，请先「导出备份」。带「建议保留」标签的为配置 / 创作数据，删除需输入 DELETE 确认；商品信息清空时可选择是否连带清理流水与笔记。
          </div>
        </el-form-item>
        <el-form-item label="快捷清理">
          <el-radio-group v-model="keepDays" :disabled="!!clearingStore">
            <el-radio-button :value="7">7天</el-radio-button>
            <el-radio-button :value="30">30天</el-radio-button>
            <el-radio-button :value="90">90天</el-radio-button>
          </el-radio-group>
          <el-button type="warning" plain :loading="clearingStore === 'prune'" @click="runPrune" style="margin-left:10px">清理更早的流水</el-button>
          <div class="switch-desc">只删除「浏览 / 出现记录 / 操作日志」中 N 天以前的数据，商品与评论不受影响</div>
        </el-form-item>
        <el-form-item label="自动清理上限">
          <el-input-number v-model="quotaInput" :min="10" :max="1024" :step="10" @change="saveQuota" />
          <span style="margin-left:8px;color:#999;font-size:12px">MB — 超过上限时自动删除最旧的浏览/出现记录（评论不受影响）</span>
        </el-form-item>
        <el-form-item label="迁移备份">
          <el-button type="primary" plain @click="exportData">导出备份文件</el-button>
          <label class="import-btn">
            <input type="file" accept=".json" style="display:none" @change="onImportFile" />
            <el-button type="success" plain :loading="importing">导入备份文件</el-button>
          </label>
        </el-form-item>
      </el-form>
      <div v-else style="color:#999;font-size:13px">读取存储信息中...</div>

      <!-- 清空商品信息的级联确认弹窗（默认都不连带） -->
      <el-dialog v-model="cascadeDialog.visible" title="清空商品信息" width="460px">
        <div style="color:#606266;line-height:1.7;font-size:13px">
          确认清空全部 <b>{{ cascadeDialog.count }}</b> 个商品信息？该操作不可恢复，建议先导出备份。
        </div>
        <div style="margin-top:14px">
          <el-checkbox v-model="cascadeDialog.withRecords">连带删除这些商品的浏览 / 出现记录（累计浏览、累计出现会归零）</el-checkbox>
        </div>
        <div style="margin-top:8px">
          <el-checkbox v-model="cascadeDialog.withComments">连带删除这些商品的我的笔记（商品评论）</el-checkbox>
        </div>
        <template #footer>
          <el-button @click="cascadeDialog.visible = false">取消</el-button>
          <el-button type="danger" :loading="clearingStore === 'products'" @click="doClearProducts">确认清空</el-button>
        </template>
      </el-dialog>
    </el-card>
    </el-tab-pane>
    </el-tabs>
  </section>
</template>

<style scoped>
.page-title { font-size: 20px; font-weight: 600; color: #303133; margin: 0 0 20px; }
.settings-tabs :deep(.el-tabs__header) { margin-bottom: 16px; }
.settings-tabs :deep(.el-tabs__content) { overflow: visible; }
.switch-desc { font-size: 12px; color: #909399; margin-top: 4px; }
.ai-providers { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 0; }
.ai-providers .el-button + .el-button { margin-left: 8px; }
.ai-doc { font-size: 12px; color: #8a6d3b; margin-left: 12px; text-decoration: none; }
.ai-doc:hover { text-decoration: underline; }
.ai-test-result { margin-left: 12px; font-size: 12px; color: #67c23a; }
.ai-test-result.bad { color: #f56c6c; }
.storage-usage { font-size: 16px; font-weight: 700; color: #303133; }
.store-desc { font-size: 12px; color: #909399; }
.import-btn { margin: 0 12px; }

/* 快捷话术管理 */
.pm-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid #f5f5f5;
}
.pm-text { flex: 1; font-size: 13px; color: #303133; }
.pm-empty { font-size: 12px; color: #bbb; padding: 6px 0; }
.pm-add { display: flex; gap: 8px; margin-top: 10px; }
.pm-input { flex: 1; max-width: 320px; }
.pm-tip { font-size: 11px; color: #bbb; margin-top: 6px; }

/* 商品卡片趋势图样式选择 + 预览 */
.chart-style-options { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.cso-item {
  flex: 1;
  min-width: 220px;
  text-align: left;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  padding: 10px 14px;
  cursor: pointer;
  transition: border-color .15s, box-shadow .15s;
}
.cso-item:hover { border-color: #c9975c; }
.cso-item.active { border-color: #c9975c; box-shadow: 0 0 0 2px rgba(201, 151, 92, .15); background: #fffaf3; }
.cso-name { font-size: 14px; font-weight: 600; color: #303133; margin-bottom: 4px; }
.cso-desc { font-size: 12px; color: #909399; line-height: 1.5; }
.chart-style-tip { margin-top: 12px; }
</style>
