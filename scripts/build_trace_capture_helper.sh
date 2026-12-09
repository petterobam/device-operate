#!/bin/bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT_DIR/build"
swiftc -O "$ROOT_DIR/native/trace-capture/main.swift" -o "$ROOT_DIR/build/trace-capture"
codesign --force --sign - "$ROOT_DIR/build/trace-capture" >/dev/null
echo "Built $ROOT_DIR/build/trace-capture"
