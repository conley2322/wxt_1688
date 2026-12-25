---
name: alocs-data
description: 查询 ALOCS-1688 单机版浏览器插件导出的备份数据（供应商档案、商品、备注、浏览/出现记录、旺旺聊天记录）。当用户询问自己的 1688 采购数据、供应商情况、报价/交期/起订量、历史聊天、浏览统计时使用。
---

# ALOCS-1688 数据查询

查询 ALOCS-1688 单机版插件导出的本地备份 JSON，**只读、纯本地，不联网**。

## 数据从哪来

数据保存在 QQ 浏览器扩展的 IndexedDB 里，外部程序不直接读；先在插件后台导出快照：

1. 打开插件后台「管理页面」→「系统设置」→「存储管理」→「迁移备份」
2. 点 **导出备份文件**，浏览器下载 `alocs-backup-YYYY-MM-DD.json`（默认在 `~/Downloads`）
3. 数据有更新时重新导出一次即可（备份是导出时的快照）

> 备份包含：供应商档案、商品、备注（供应商备注/商品备注）、浏览记录、出现记录、旺旺聊天记录、更新日志、操作日志。
> 不包含：AI 对话记录（`aiSupplierChats`）、AI 接口 Key、页面设置。

## 查询工具

脚本：`.claude/skills/alocs-data/query.js`（Node 18+，零依赖），默认自动查找 `~/Downloads` 下最新的 `alocs-backup-*.json`。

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

# 所有备注
node .claude/skills/alocs-data/query.js notes 打样
```

通用选项：

- `--file <path>`：手动指定备份文件（默认自动找最新）
- `--limit <n>`：限制输出条数
- `--keyword <词>`：`chats` 命令的聊天内容过滤
- `--json`：输出 JSON，便于其他程序处理

## 回答用户问题的建议流程

1. 先用 `stats` 看数据规模与 Top 供应商/商品
2. 不确定供应商名字时用 `suppliers <关键词>` 或 `search <关键词>` 定位
3. 问某家供应商情况时用 `supplier <名称>`（档案、备注、商品、聊天都在一份输出里）
4. 问报价/交期/起订量/承诺时，以聊天记录原文和备注为准，引用具体供应商名与时间，不臆造未出现的信息
5. 找不到就说明「备份数据里没有」，并提示用户可能还没导出最新备份

## 数据结构（备份 JSON）

| 字段 | 内容 |
|---|---|
| `products` | `{ offer_id, title, main_img_url, supplier_name }` |
| `suppliers` | `{ name, loginIds, year, archive_info: {经营模式, 交易方式, 认证信息, 厂房面积, 员工人数, 主营信息, 货描相符, 响应速度, 发货速度, 回头率…}, profile_updated_at }` |
| `comments` | `{ kind: 'supplier'\|'product', target, text(HTML), created_at }` |
| `view_records` / `appear_records` | `{ offer_id, viewed_at / appeared_at(ms) }` |
| `chat_messages` | `{ id, supplier_name, display_name, login_id, sender: 'me'\|'them', nick, ts, text, images }` |

## 注意

- 备份是快照，不是实时数据；用户说「刚聊的」但查询不到时，提醒重新导出
- 金额、起订量、交期等以聊天/备注原文为准，不要换算或推测
- 不要把整份备份 JSON 原样倒给用户，按问题提取相关供应商/片段
