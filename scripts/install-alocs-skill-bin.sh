#!/bin/bash
# macOS 一键安装 alocs-data skill 的免 Node 二进制（alocs-pull / alocs-query）
# 从 GitHub Release 下载到 ~/.alocs-data/bin
set -euo pipefail

REPO="${ALOCS_REPO:-conley2322/wxt_1688}"
BASE="https://github.com/${REPO}/releases/latest/download"
BIN_DIR="${HOME}/.alocs-data/bin"
mkdir -p "$BIN_DIR"

ARCH="$(uname -m)"
case "$ARCH" in
  arm64)  SUFFIX="darwin-arm64" ;;
  x86_64) SUFFIX="darwin-x64" ;;
  *) echo "不支持的 CPU 架构：$ARCH" >&2; exit 1 ;;
esac

for name in pull query; do
  echo "下载 alocs-${name} (${SUFFIX}) ..."
  curl -fL --retry 5 --retry-delay 2 --retry-all-errors -C - -o "$BIN_DIR/alocs-${name}" "${BASE}/alocs-${name}-${SUFFIX}"
  chmod +x "$BIN_DIR/alocs-${name}"
done

echo "已安装到 ${BIN_DIR}："
ls -lh "$BIN_DIR/alocs-pull" "$BIN_DIR/alocs-query"
echo "用法：${BIN_DIR}/alocs-pull --launch && ${BIN_DIR}/alocs-query stats"
