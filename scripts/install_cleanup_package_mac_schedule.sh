#!/usr/bin/env bash
set -euo pipefail

# 在打包机上安装每天 04:00 自动执行的清理 LaunchAgent。
# 默认从当前机器通过 SSH 安装到 package_mac_wg；也可在打包机上使用 --local。

LABEL="com.device-operate.cleanup-package-mac"
REMOTE_HOST="${PACKAGE_MAC_HOST:-package_mac_wg}"
LOCAL_MODE=0
DRY_RUN=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CLEANUP_SCRIPT="$SCRIPT_DIR/cleanup_package_mac_server.sh"
PLIST_TEMPLATE="$REPO_DIR/launchd/$LABEL.plist"

log() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
die() { printf '[%s] 错误: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
用法:
  scripts/install_cleanup_package_mac_schedule.sh [选项]

选项:
  --host HOST    SSH 主机名，默认 package_mac_wg
  --local        在当前打包机上直接安装
  --dry-run      只显示将安装的文件和 LaunchAgent 配置，不写入

安装后会每天本地时间 04:00 自动执行:
  /bin/bash ~/.local/bin/cleanup-package-mac-server.sh --local --yes

日志:
  ~/Library/Logs/device-operate/cleanup-package-mac.log
  ~/Library/Logs/device-operate/cleanup-package-mac.err
USAGE
}

while (( $# > 0 )); do
  case "$1" in
    --host)
      (( $# >= 2 )) || die "--host 需要主机名"
      REMOTE_HOST="$2"
      shift 2
      ;;
    --local)
      LOCAL_MODE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "未知参数: $1"
      ;;
  esac
done

[[ -f "$CLEANUP_SCRIPT" ]] || die "找不到清理脚本：$CLEANUP_SCRIPT"
[[ -f "$PLIST_TEMPLATE" ]] || die "找不到 LaunchAgent 模板：$PLIST_TEMPLATE"

if (( LOCAL_MODE )); then
  TARGET_HOME="$HOME"
  TARGET_HOST="$(hostname)"
else
  command -v ssh >/dev/null 2>&1 || die "缺少命令：ssh"
  command -v scp >/dev/null 2>&1 || die "缺少命令：scp"
  TARGET_HOME="$(ssh -o ConnectTimeout=15 "$REMOTE_HOST" 'printf %s "$HOME"')" || die "无法连接 $REMOTE_HOST"
  TARGET_HOST="$(ssh -o ConnectTimeout=15 "$REMOTE_HOST" 'hostname')" || die "无法读取 $REMOTE_HOST 主机名"
fi

[[ -n "$TARGET_HOME" && "$TARGET_HOME" == /* ]] || die "目标 HOME 无效：$TARGET_HOME"
[[ "$TARGET_HOST" == admindeMac-mini* ]] || die "目标主机不是打包机：$TARGET_HOST"

TARGET_BIN="$TARGET_HOME/.local/bin/cleanup-package-mac-server.sh"
TARGET_PLIST="$TARGET_HOME/Library/LaunchAgents/$LABEL.plist"
TARGET_LOGDIR="$TARGET_HOME/Library/Logs/device-operate"

PLIST_TMP="$(mktemp "${TMPDIR:-/tmp}/$LABEL.XXXXXX.plist")"
trap 'rm -f "$PLIST_TMP"' EXIT

sed -e "s#__HOME__#$TARGET_HOME#g" -e "s#__SCRIPT_PATH__#$TARGET_BIN#g" \
  "$PLIST_TEMPLATE" > "$PLIST_TMP"

command -v plutil >/dev/null 2>&1 || die "缺少命令：plutil"
plutil -lint "$PLIST_TMP" >/dev/null || die "LaunchAgent 模板无效"

if (( DRY_RUN )); then
  log "目标主机：$TARGET_HOST"
  log "将安装清理脚本：$TARGET_BIN"
  log "将安装 LaunchAgent：$TARGET_PLIST"
  log "计划运行时间：每天 04:00（--local --yes）"
  log "日志目录：$TARGET_LOGDIR"
  exit 0
fi

if (( LOCAL_MODE )); then
  mkdir -p "$(dirname "$TARGET_BIN")" "$(dirname "$TARGET_PLIST")" "$TARGET_LOGDIR"
  cp "$CLEANUP_SCRIPT" "$TARGET_BIN"
  chmod 755 "$TARGET_BIN"
  cp "$PLIST_TMP" "$TARGET_PLIST"
  chmod 644 "$TARGET_PLIST"
  plutil -lint "$TARGET_PLIST" >/dev/null
  launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$TARGET_PLIST"
  launchctl enable "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null
else
  ssh -o ConnectTimeout=15 "$REMOTE_HOST" \
    'mkdir -p "$HOME/.local/bin" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/device-operate"'
  scp -q -o ConnectTimeout=15 "$CLEANUP_SCRIPT" "$REMOTE_HOST:$TARGET_BIN"
  scp -q -o ConnectTimeout=15 "$PLIST_TMP" "$REMOTE_HOST:$TARGET_PLIST"
  ssh -o ConnectTimeout=15 "$REMOTE_HOST" bash -s -- "$LABEL" "$TARGET_BIN" "$TARGET_PLIST" <<'REMOTE'
set -euo pipefail
LABEL="$1"
BIN="$2"
PLIST="$3"
chmod 755 "$BIN"
chmod 644 "$PLIST"
plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
launchctl print "gui/$(id -u)/$LABEL" >/dev/null
REMOTE
fi

log "已安装每日 04:00 清理任务：$LABEL"
log "清理脚本：$TARGET_BIN"
log "LaunchAgent：$TARGET_PLIST"
log "日志：$TARGET_LOGDIR/cleanup-package-mac.log（以及 .err）"
