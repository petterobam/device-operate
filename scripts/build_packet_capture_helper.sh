#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT_DIR/native/packet-capture/main.c"
OUTPUT_DIR="$ROOT_DIR/server/bin"
OUTPUT="$OUTPUT_DIR/packet-capture"

mkdir -p "$OUTPUT_DIR"
xcrun clang -O2 -Wall -Wextra "$SOURCE" -lpcap -o "$OUTPUT"
chmod +x "$OUTPUT"
codesign --force --sign - "$OUTPUT" >/dev/null
echo "Built $OUTPUT"
