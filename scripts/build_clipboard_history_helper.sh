#!/bin/bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT_DIR/build"
swiftc -O "$ROOT_DIR/native/clipboard-history/main.swift" -o "$ROOT_DIR/build/clipboard-history"
codesign --force --sign - "$ROOT_DIR/build/clipboard-history" >/dev/null
echo "Built $ROOT_DIR/build/clipboard-history"
