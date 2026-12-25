#!/bin/bash
# 构建 alocs-data skill 的免 Node 独立二进制（macOS arm64/x64 + Windows x64）
# 需要 bun（https://bun.sh）；CI 由 .github/workflows/build-skill-binaries.yml 调用
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-dist-skill}"
ENTRY=".claude/skills/alocs-data"
mkdir -p "$OUT"

build() {
  local entry="$1" target="$2" out="$3"
  echo "==> $entry -> $out ($target)"
  bun build --compile --target="$target" "$ENTRY/$entry" --outfile "$OUT/$out"
}

build pull.js bun-darwin-arm64 alocs-pull-darwin-arm64
build pull.js bun-darwin-x64   alocs-pull-darwin-x64
build pull.js bun-windows-x64  alocs-pull-windows-x64.exe

build query.js bun-darwin-arm64 alocs-query-darwin-arm64
build query.js bun-darwin-x64   alocs-query-darwin-x64
build query.js bun-windows-x64  alocs-query-windows-x64.exe

ls -lh "$OUT"
