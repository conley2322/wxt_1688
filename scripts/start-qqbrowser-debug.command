#!/bin/bash
# 以远程调试端口 9222 启动 QQ 浏览器，供 ALOCS-1688 Skill 通过 CDP 拉取插件数据
# 用法：双击本文件，或做成 App / 快捷方式使用（端口可用环境变量 ALOCS_CDP_PORT 覆盖）
set -u
PORT="${ALOCS_CDP_PORT:-9222}"
APP="/Applications/QQBrowser.app"

if [ ! -d "$APP" ]; then
  echo "未找到 $APP"
  exit 1
fi

# 已有带调试端口的实例：直接激活
if curl -s --max-time 1 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
  open -a "$APP"
  exit 0
fi

# 已有普通实例：先退出（--restore-last-session 会尽量恢复标签页）
if pgrep -x "QQBrowser" >/dev/null 2>&1; then
  osascript -e 'tell application "QQBrowser" to quit' >/dev/null 2>&1 || true
  sleep 2
fi

open -na "$APP" --args --remote-debugging-port="$PORT" --restore-last-session
