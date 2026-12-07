#!/usr/bin/env bash
# 等值线标高工作台 —— 独立图形入口启动脚本
# 用法: ./start.sh [端口]   （默认 8000）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

PORT="${1:-8000}"
URL="http://localhost:${PORT}/"

echo "============================================================"
echo " 等值线标高工作台"
echo " 图形入口: ${URL}index.html"
echo " 也可以直接双击打开: ${ROOT}/index.html"
echo " 按 Ctrl+C 停止静态服务"
echo "============================================================"

# 若端口已被占用，python http.server 会报错；给出明确提示
if command -v python3 >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1; then
  PY=python
else
  echo "未找到 python3；可直接用浏览器打开 index.html（无需服务）。" >&2
  exit 1
fi

# 尝试自动打开浏览器（无 DISPLAY 的环境静默跳过）
if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  echo "（无图形显示环境，跳过自动打开浏览器）"
else
  ( xdg-open "$URL" >/dev/null 2>&1 || true ) &
fi

exec "$PY" -m http.server "$PORT" --bind 0.0.0.0
