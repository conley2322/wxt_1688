# ALOCS-1688 采购助手

一款运行在 1688 网站上的 **Chrome 浏览器扩展（Manifest V3）**，支持 **单机 / 多人共享双模式**：

- **单机模式**（默认）：装上即用，数据全部保存在本机浏览器（IndexedDB），不需要任何服务器
- **多人共享模式**（可选）：在设置页填写团队服务器地址，成员之间共享商品笔记与浏览动态，减少重复看货、重复沟通

> 打开 1688，一眼就知道这个商品自己或同事有没有看过、备注过什么。

## 功能特性

### 商品详情页浮窗（Win）

注入 `detail.1688.com/offer/*`，可拖拽、位置自动记忆，内含三个 Tab：

- **商品**：富文本笔记编辑器（自动保存）+ 团队成员笔记列表
- **供应商**：供应商笔记 + 团队成员的供应商笔记
- **数据**：累计浏览/出现统计、近 7/14/30 天趋势图（可叠加他人曲线）、浏览时段分布、**浏览时间轴**（谁在什么时候看过，滚到底自动刷新）

### 旺旺客服页侧边栏（Im）

注入千牛/旺旺客服聊天窗口，随会话切换自动更新：

- **备注**：直接在客服页给当前供应商写备注，同步进本地库
- **工厂信息**：展示供应商档案（来自旺旺「档案」Tab 的自动保存），按 **基础信息 / 工厂实力 / 服务指标** 分组——经营模式、交易方式、成立日期、主营信息、厂房面积、员工人数、生产档期、加工定制、认证信息、货描/响应/发货/回头率
- **商品**：该供应商看过的商品及其备注
- **聊天记录**：客服聊天消息实时采集入库，随时回看
- **AI**：直接分析当前会话的档案、商品、备注与聊天记录；对话与后台「我的货源 · AI」共用同一份存储，两边实时互通
- 五个页签支持**拖拽排序**（记忆布局），话术快捷输入支持置顶固定（话术库在后台设置里维护）

### AI 分析（可选，用户自带 Key）

- **后台「AI 分析」页**：整体数据洞察 + 定向检索问答
  - 整体分析：聚合统计、供应商/商品 TopN、趋势与档案分布 → 输出结论、分节要点、风险与下一步
  - 定向检索：本地 BM25 检索（MiniSearch，中文单字 + 二元分词）只把命中的档案、备注、商品与聊天片段交给模型，不发送全量数据库
  - 可选硅基流动 Rerank（`BAAI/bge-reranker-v2-m3`）：检索召回 12 → 重排 8 → 展示 6，失败自动退回 BM25
- **供应商 AI 对话**：后台「我的货源 · AI」按供应商独立多轮对话，支持快捷问题、停止、重试、复制、清空
- **客服页 AI 页签**：不离开聊天窗口就能追问当前供应商，问答会同步到后台
- **聊天噪音过滤**：系统提示、自动回复、寒暄、短句、重复内容在分析时过滤，原始记录仍完整保留

> AI 接口默认预设商汤日日新，也支持 OpenAI / DeepSeek / 任意 OpenAI 兼容地址。API Key 由用户自己填写，只保存在本机 `browser.storage.local`，不上传服务器、不写入数据库、不随多人共享同步。

### 商品卡片注入（Box）

在以下页面的每张商品卡片下方注入信息条：

- **搜索列表页**（s.1688.com / search.1688.com）
- **供应商店铺页**（店铺二级域名不固定，shop 前缀 / 自定义域名均可，React fiber 识别卡片）
- **以图搜图页 / 首页推荐**

卡片内容：

- 出现次数（列表刷出 +1）/ 浏览次数（点进详情页 +1）
- 同供应商已看商品数、近 30 天出现/浏览双图
- 多人模式下：他人浏览计数、**团队留言**卡片
- **「跳转商品」链接**：没有链接的商品也能凭商品编号一键打开详情页

### 管理后台

浏览器扩展页直接打开，免登录：

- **我的货源**：微信式左右分栏，左侧供应商列表、右侧详情
  - **全字段搜索**：供应商名、登录 ID、年限、工厂信息全部字段、工厂备注、商品标题、商品备注一处覆盖，支持多词
  - **工厂筛选**：经营模式 / 交易方式 / 认证信息 / 厂房面积档 / 员工人数档 / 资料状态，多选叠加；**级联计数**保证面板数字与列表严格一致，无内容选项自动隐藏
  - 右栏页签：备注 / 工厂信息 / 看过哪些商品 / 数据 / 聊天记录 / AI 分析（可拖拽排序）
- **AI 分析**：整体数据洞察 + 定向检索问答（见上）
- **数据概览**：浏览/出现/笔记总量统计与图表
- **存储管理**：IndexedDB 用量、容量上限、过期清理、分类自主清理、备份导出 / 导入
- **系统设置**：服务器连接（地址 / 昵称 / 共享开关 / 同步方式）、1688 页面渲染开关、**话术管理**（置顶固定）、**AI 接口**（服务商 / 地址 / Key / 模型 / 测试连接）与**重排序**配置
- **更新日志**：内置版本公告 + 手动发布记录，时间轴展示

### 多人共享与隐私

- **免注册**：填昵称即可连接，身份令牌由扩展自动生成
- **共享需明确同意**：打开「共享我的数据」开关后才上传；不共享也能查看他人数据
- **三个展示开关**：是否显示他人笔记、是否显示他人浏览数量、是否在列表页显示
- **同步方式可选**：自动同步（间隔 1 / 3 / 5 / 10 / 15 分钟）或仅手动

### 数据安全

- 数据全部存本机 IndexedDB，按扩展 ID 定位；升级 / 回滚版本 / 重载扩展**不影响数据**
- 扩展 ID 经 manifest `key` 固定，同一浏览器反复安装不会产生多个 ID、不会分裂数据
- 升级请用 [从旧版本升级](#从旧版本升级数据全部保留) 的覆盖方式；**卸载扩展**时若勾选删除数据，或直接「移除扩展」，才会清空 IndexedDB
- AI / Rerank 的 API Key 只存在本机 `browser.storage.local`，不进入数据库、不随备份导出、不参与多人共享；发给模型的只有检索命中的片段，不是全量数据

### 本地 AI / Skill：拉取并查询插件数据

数据保存在浏览器扩展的 IndexedDB 里，仓库内置一个 Skill（[.claude/skills/alocs-data/SKILL.md](.claude/skills/alocs-data/SKILL.md)），让其他本地 AI 通过 CDP 直接从运行中的 QQ 浏览器拉取数据，再查询：

1. 让 QQ 浏览器带调试端口启动（双击 `scripts/start-qqbrowser-debug.command`，或执行 `open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=9222 --restore-last-session`）
2. 拉取数据（不需要人工点导出）：

```bash
# 免安装 Node 的独立二进制（macOS / Windows 均可，推荐）
bash scripts/install-alocs-skill-bin.sh                # macOS 首次安装到 ~/.alocs-data/bin
powershell -ExecutionPolicy Bypass -File scripts\install-alocs-skill-bin.ps1  # Windows
~/.alocs-data/bin/alocs-pull --launch                  # 拉取（浏览器没开时自动带调试端口启动）
~/.alocs-data/bin/alocs-query stats                    # 查询

# 或者本机有 Node 22+ 时直接运行源码
node .claude/skills/alocs-data/pull.js --launch
```

3. 支持 Skill 的 AI 会自动发现 `.claude/skills/alocs-data`；也可以直接运行零依赖查询脚本（读 SQLite 需 Node 22+，读 JSON 支持 Node 18+；默认读 `~/.alocs-data/alocs.sqlite`，也兼容手动导出的备份）：

```bash
node .claude/skills/alocs-data/query.js stats                        # 总览 + 浏览 Top 供应商/商品
node .claude/skills/alocs-data/query.js suppliers 锅具                # 供应商搜索
node .claude/skills/alocs-data/query.js supplier 广州创展进出口有限公司  # 档案/备注/商品/聊天
node .claude/skills/alocs-data/query.js search 报价 500件             # 跨供应商/商品/备注/聊天全文搜索
node .claude/skills/alocs-data/query.js products 炒锅                 # 商品列表（含出现/浏览次数）
node .claude/skills/alocs-data/query.js chats 创展 --keyword 交期      # 某供应商聊天记录
node .claude/skills/alocs-data/query.js ai-chats 创展                 # 某供应商 AI 对话记录
node .claude/skills/alocs-data/query.js notes 打样                   # 所有备注
node .claude/skills/alocs-data/query.js sql "SELECT COUNT(*) FROM chat_messages"  # 只读 SQL 查询
```

- 数据文件是 SQLite（表：`products / suppliers / comments / view_records / appear_records / chat_messages / updates / operation_logs / profile / remote_snapshot / ai_supplier_chats / meta`），可直接用 `sql` 命令或任意 SQLite 工具查询
- 覆盖：供应商档案、商品、备注、浏览/出现记录、旺旺聊天记录、AI 对话；不含接口 Key、设置
- 聊天图片默认保留 URL（`images` 列，去掉内嵌 base64 `src`，`image_count` 记录原图数量），需要完整图片加 `--with-images`；`--write-json` 可额外输出 `latest.json`
- 备用手动导出：后台「系统设置 → 存储管理 → 迁移备份 → 导出备份文件」（不含 AI 对话）
- 选项：`query.js` 支持 `--file <路径>`、`--limit <n>`、`--keyword <词>`、`--json`；`pull.js` 支持 `--port <n>`、`--out <路径>`、`--launch`、`--write-json`、`--with-images`

## 技术栈

| 层级 | 技术 |
|------|------|
| 扩展框架 | WXT ^0.20 |
| 前端 | Vue 3（组合式 API）+ Pinia + Element Plus + ECharts + wangEditor |
| 本地检索 | MiniSearch（BM25，中文单字 + 二元分词） |
| 本地存储 | IndexedDB（扩展 background 统一持有） |
| 共享后端 | Express + better-sqlite3（SQLite，免注册免登录） |

## 目录结构

```
wxt_1688/
├── wxt/                # Chrome 扩展主项目
│   ├── entrypoints/
│   │   ├── background.js            # Service Worker：本地数据中枢 + AI 转发 + 同步调度
│   │   ├── popup/                   # 工具栏弹窗（昵称、入口）
│   │   ├── admin/                   # 管理后台（我的货源/数据概览/AI 分析/设置等）
│   │   ├── im/                      # 旺旺客服页侧边栏（备注/聊天/AI/商品/信息）
│   │   ├── win/                     # 详情页浮窗（Vue Router 三 Tab）
│   │   ├── box/                     # 列表卡片注入 UI
│   │   ├── box-content.content.js   # 卡片注入（挂载 UI）
│   │   └── win-content.content.js   # 详情页浮窗注入
│   ├── stores/                      # Pinia：api / auth / dom
│   └── utils/
│       ├── localdb.js               # IndexedDB 封装与建表
│       ├── localapi.js              # 本地接口路由（含他人数据合并、AI 上下文）
│       ├── aiClient.js              # AI / Rerank 配置与调用（自带 Key）
│       ├── aiPrompts.js             # 分析/对话提示词与结果解析
│       ├── aiSearch.js              # 本地 BM25 检索索引
│       ├── aiBridge.js              # content script → background 的 AI 转发
│       ├── chatFilter.js            # 聊天噪音过滤与转录
│       ├── supplierAiStore.js       # 供应商 AI 对话共享存储
│       ├── remoteClient.js          # 多人共享同步层
│       └── dataClient.js            # 页面脚本调用本地接口的客户端
├── server/             # 多人共享后端（Express + SQLite）
│   └── src/routes/v1/   # clients（注册）/ sync（push、pull）/ updates
├── CHANGELOG.md         # 版本更新记录
├── PROJECT.md           # 详细项目文档
└── CLAUDE.md            # AI 协作开发规范
```

## 快速开始

### 安装发行版（推荐给同事 / 非开发使用）

从 [Releases](../../releases) 下载 `alocs-1688-standalone-<版本>-chrome.zip`：

1. 解压到**一个固定位置**（例如 `~/ALOCS-1688`，之后不要移动或改名）
2. 打开 `chrome://extensions`（QQ 浏览器为 `qqbrowser://extensions`），开启右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择解压出来的文件夹

> 从 v1.2.3 起，ZIP 和 CRX 统一使用扩展 ID `omlkcfhmicbbekplnfclgnpldachonoo`。Chrome 用户请用上述解压加载方式。允许安装 CRX 的浏览器也可选 CRX，升级时沿用原来的安装方式。

### 升级与保留本机数据

本机 IndexedDB 按浏览器用户配置和扩展 ID 存储。使用同一浏览器配置、同一扩展 ID，原位升级后继续使用原来的数据。

旧 ZIP 曾使用 `jfmjpidelkddbbfdjaopimehhconoekm`。从这个 ID 转到新版会启用一份新数据库；如需带入旧记录，请先从旧版后台导出，再在新版导入。旧版使用新版统一 ID 的用户，可按原安装方式升级。

#### 方法 A：一键升级脚本（推荐）

从仓库 `tools/` 下载对应脚本，双击运行：

| 系统 | 文件 | 说明 |
|---|---|---|
| macOS | `一键升级-macOS.command` | 首次运行若被系统拦截，右键 → 打开 |
| Windows | `一键升级-Windows.bat` | 与 `update-windows.ps1` 放在同一目录 |

对于脚本能找到的已安装扩展目录，脚本会自动完成：查最新版 → 下载 → 校验扩展 ID → 备份旧目录 → 整目录覆盖 → 提示重载。全程不动数据库，末尾还会问你是否自动重启浏览器让更新生效。

同版本会直接提示「已是最新」，不会重复覆盖。

#### 方法 B：手动三步

1. 从 Releases 下载新版本 zip，解压
2. 把解压内容**覆盖**到原来的扩展文件夹（保持文件夹名不变，直接全选替换）
3. `chrome://extensions` 找到「ALOCS-1688 单机版」，点刷新 ↻（只刷新 1688 页面无效）

#### ⚠️ 千万别这么做

- **不要「先移除旧扩展再装新的」**——移除时浏览器会删掉该 ID 对应的 IndexedDB，数据就真没了
- 已经用「加载已解压」安装的用户，在原文件夹覆盖和重载。正式包的 `manifest.json` 必须保留 `key`。
- 升级前建议顺手导出一次备份：后台 → 存储管理 → 导出 JSON



### 打包和签名

发布者请参阅 [固定扩展 ID 与签名私钥](docs/发行签名与固定扩展ID.md)。打包时若 ZIP 公钥、CRX 私钥与固定 ID 有任何不一致，命令会失败。

### 从源码构建（单机模式）

```bash
cd wxt
npm install
npm run build
```

然后 Chrome 打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `wxt/.output/chrome-mv3` 即可，数据只存在本机。

### 多人共享模式

```bash
# 1. 启动团队服务器（任选一台常开的电脑，默认 :3000）
cd server
npm install
npm run dev

# 2. 每个成员构建扩展
cd ../wxt && npm install && npm run build

# 3. 扩展加载后：管理页 → 系统设置 → 服务器连接
#    - 服务器电脑本机填 http://localhost:3000
#    - 同一局域网其他成员填 http://<服务器局域网IP>:3000，如 http://192.168.1.100:3000
#    - 填昵称 → 连接并注册 → 打开「共享我的数据」
```

> 服务器需对局域网开放 3000 端口；成员电脑需与服务器在同一局域网。

## 常用命令

```bash
# 扩展（wxt/）
npm run dev          # 开发模式（热更新，日志全开）
npm run build        # 构建
npm run compile      # vue-tsc 类型检查
npm run zip          # 打包 zip

# 后端（server/）
npm run dev          # 热重载（nodemon）
npm start            # 生产模式
```

## 相关文档

- [CHANGELOG.md](./CHANGELOG.md) — 版本更新记录
- [PROJECT.md](./PROJECT.md) — 详细项目文档
- [docs/单机版-操作手册与需求文档.md](./docs/单机版-操作手册与需求文档.md) — 单机版操作手册 / 踩坑记录 / 需求清单
- [CLAUDE.md](./CLAUDE.md) — AI 协作开发规范
