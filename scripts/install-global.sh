#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/agy-telemetry-monitor"

mkdir -p "$(dirname "$TARGET_DIR")"
rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"

for item in package.json plugin.json mcp_config.json hooks.json README.md core hooks mcp sidecars skills docs scripts; do
  if [ -e "${SOURCE_DIR}/${item}" ]; then
    cp -R "${SOURCE_DIR}/${item}" "${TARGET_DIR}/"
  fi
done

echo "已将 agy-telemetry-monitor 安装至: ${TARGET_DIR}"
echo "提示: 插件仅使用官方扩展点，未修改任何 AGY 客户端文件或 config.json。"
