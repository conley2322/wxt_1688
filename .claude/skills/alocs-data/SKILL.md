---
name: alocs-data
description: 拉取并查询 ALOCS-1688 单机版浏览器插件的本地数据（供应商档案、商品、备注、浏览/出现记录、旺旺聊天记录、AI 对话）。当用户询问自己的 1688 采购数据、供应商情况、报价/交期/起订量、历史聊天、浏览统计，或要求每天定时同步插件数据时使用。
---

# ALOCS-1688 数据拉取与查询

数据保存在 QQ 浏览器扩展的 IndexedDB 里（`chrome-extension://omlkcfhmicbbekplfnclgnpldachonoo`）。
本 Skill 通过 **Chrome DevTools Protocol (CDP)** 直接从运行中的 QQ 浏览器拉取数据，落盘为本地 JSON 后查询，全程本地、只读、不联网上传。

## 拉取数据（不需要人工点导出）

前提：**QQ 浏览器以远程调试端口 9222 启动**，且插件已启用。

```bash
# 从 QQ 浏览器实时拉取，写入 ~/.alocs-data/alocs.sqlite（SQLite，约 2MB）
node .claude/skills/alocs-data/pull.js

# 浏览器没开时自动以调试端口启动再拉取（适合定时任务）
node .claude/skills/alocs-data/pull.js --launch

# 可选：同时写一份 JSON（~/.alocs-data/latest.json）；保留聊天图片 base64
node .claude/skills/alocs-data/pull.js --write-json --with-images
```

输出文件：

- `~/.alocs-data/alocs.sqlite`：最新数据（`query.js` 默认优先读它）
- `--write-json` 时额外写 `~/.alocs-data/latest.json`
- 聊天图片在插件里是 `{ url, src }`：`url` 是原图链接、`src` 是内嵌 base64 副本（约 40MB）。默认保留 `images: [{ url }]`、去掉 `src`，并用 `image_count` 记录原图数量，文件约 2MB；需要完整图片加 `--with-images`

拉取内容：`products`、`view_records`、`appear_records`、`suppliers`、`comments`（备注）、`chat_messages`、`updates`、`operation_logs`、`profile`、`remote_snapshot`，外加 `ai_supplier_chats`（供应商 AI 对话）。
不包含：AI 接口 Key、Rerank Key、页面设置（不会读取导出）。

### 启动方式（QQ 浏览器带调试端口）

任选其一：

1. 双击仓库脚本 `scripts/start-qqbrowser-debug.command`（或把它做成 App 放 Dock：本机已生成 `~/Applications/启动QQ浏览器（调试端口）.app`）
2. 终端命令（先退出正在运行的 QQ 浏览器）：
   ```bash
   open -na "/Applications/QQBrowser.app" --args --remote-debugging-port=9222 --restore-last-session
   ```

注意：

- 如果 QQ 浏览器已在运行但没带调试端口，`pull.js` 会报错提示先退出再用上面的方式重开
- 调试端口只监听本机 `127.0.0.1:9222`；可用 `--port` 或环境变量 `ALOCS_CDP_PORT` 改端口
- 每天定时任务的推荐流程：先 `pull.js --launch`，再 `query.js ...`

### 备用：手动导出备份

如果无法带调试端口启动，也可在插件后台「系统设置 → 存储管理 → 迁移备份 → 导出备份文件」，得到 `alocs-backup-*.json`（默认在 `~/Downloads`），`query.js` 会自动查找；但手动导出的备份**不含 AI 对话**。

## 查询命令

脚本：`.claude/skills/alocs-data/query.js`（Node 18+，零依赖）

```bash
# 数据总览：数量 + 浏览 Top 供应商/商品
node .claude/skills/alocs-data/query.js stats

# 供应商列表（可按名称/登录ID/档案/备注/商品标题关键词筛选）
node .claude/skills/alocs-data/query.js suppliers 锅具

# 单个供应商详情：档案、备注、商品、聊天记录
node .claude/skills/alocs-data/query.js supplier 广州创展进出口有限公司

# 跨供应商/商品/备注/聊天全文搜索（空格分词，全部命中）
node .claude/skills/alocs-data/query.js search 报价 500件

# 商品列表（含出现/浏览次数）
node .claude/skills/alocs-data/query.js products 炒锅

# 某供应商的聊天记录（可加 --keyword 过滤，--limit 控制条数）
node .claude/skills/alocs-data/query.js chats 创展 --keyword 交期 --limit 50

# 某供应商的 AI 对话记录（需要 pull.js 拉取的文件）
node .claude/skills/alocs-data/query.js ai-chats 创展

# 所有备注
node .claude/skills/alocs-data/query.js notes 打样

# 直接对 SQLite 执行只读 SQL（输出 JSON，适合复杂统计）
node .claude/skills/alocs-data/query.js sql "SELECT supplier_name, COUNT(*) n FROM chat_messages GROUP BY supplier_name ORDER BY n DESC LIMIT 10"
```

通用选项：

- `--file <path>`：手动指定备份文件（默认自动找最新）
- `--limit <n>`：限制输出条数
- `--keyword <词>`：`chats` 命令的聊天内容过滤
- `--json`：输出 JSON，便于其他程序处理

## 回答用户问题的建议流程

1. **每次使用本 Skill 查询前，都先运行 `pull.js`（必要时加 `--launch`）拉取最新数据并确认输出无错误**；除非用户明确说只看已有快照
2. 用 `stats` 看数据规模与 Top 供应商/商品
3. 不确定供应商名字时用 `suppliers <关键词>` 或 `search <关键词>` 定位
4. 问某家供应商情况时用 `supplier <名称>`（档案、备注、商品、聊天都在一份输出里）
5. 问报价/交期/起订量/承诺时，以聊天记录原文和备注为准，引用具体供应商名与时间，不臆造未出现的信息
6. 拉取失败（调试端口连不上）时，提示用户用带调试端口的启动器打开 QQ 浏览器，不要回退去读过期文件冒充最新数据

## 数据结构（SQLite 表 / JSON 字段）

`~/.alocs-data/alocs.sqlite` 表结构（列名与备份 JSON 字段对应，可直接用 `sql` 命令或任意 SQLite 工具查）：

| 表 | 主要列 |
|---|---|
| `meta` | `key, value`（app / exportedAt / source） |
| `products` | `offer_id, title, main_img_url, supplier_name, created_at` |
| `suppliers` | `name, address, member_id, login_ids(JSON), year, archive_info(JSON: 经营模式/认证信息/员工人数/回头率…), profile_updated_at, raw(完整 JSON)` |
| `comments` | `id, kind('supplier'\|'product'), target, text(HTML), created_at, updated_at` |
| `view_records` / `appear_records` | `offer_id, viewed_at / appeared_at(ms)` |
| `chat_messages` | `id, conversation_code, login_id, display_name, supplier_name, sender('me'\|'them'), nick, time, ts, text, image_count, images(JSON: 默认 [{url}]，--with-images 时含 src)` |
| `ai_supplier_chats` | `supplier_name, idx, id, role('user'\|'assistant'), text, at` |
| `updates` / `operation_logs` / `profile` / `remote_snapshot` | 更新日志、操作日志、个人资料、远端快照 |

也兼容手动导出的备份 JSON（`--file <alocs-backup-*.json>`），字段名与表列基本一致，`images` 为数组。

## 注意

- 拉取的是实时快照；用户说「刚聊的」但查询不到时，重新运行一次 `pull.js`
- 金额、起订量、交期等以聊天/备注原文为准，不要换算或推测
- 不要把整份 JSON 原样倒给用户，按问题提取相关供应商/片段
