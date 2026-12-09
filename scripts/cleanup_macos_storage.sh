#!/usr/bin/env bash
set -euo pipefail

# Conservative, interactive macOS storage cleanup.
# Must not be run with sudo.

DRY_RUN=0
ASSUME_YES=0
INCLUDE_MODEL_CACHE=0
DO_TRASH=1
DO_APPS=1
DO_WORKTREES=1
DO_SIMULATORS=1
DO_CACHES=1

usage() {
  cat <<'USAGE'
用法:
  scripts/cleanup_macos_storage.sh [选项]

默认会逐项询问，不会静默删除。

选项:
  --dry-run                 只列出将删除的内容，不执行删除
  --yes                     跳过所有询问（请确认自己理解风险）
  --include-model-cache     同时清理 Hugging Face 模型缓存（约 11 GB）
  --skip-trash              跳过废纸篓
  --skip-apps               跳过 VS Code / Zed / Steam
  --skip-worktrees          跳过 Codex 工作树构建产物
  --skip-simulators         跳过旧 Xcode Simulator runtime
  --skip-caches             跳过开发工具和包管理器缓存
  -h, --help                显示帮助

清理范围:
  1. Finder 废纸篓
  2. /Applications 下 7 个有风 Buddy 旧版本备份
  3. Visual Studio Code / Zed / Steam 的应用、扩展和用户数据
  4. Codex 工作树中的 Flutter build 与 .dart_tool
  5. 最近未使用的 iOS 17.0 与 visionOS 2.5 Simulator runtime
  6. uv、npm、pnpm、Gradle、Playwright、pip 等可重建缓存

注意:
  - 不要使用 sudo 运行本脚本。
  - 删除 VS Code / Zed / Steam 前请先退出对应应用。
  - 删除 Steam 数据会移除 Steam 的应用数据；如果以后有游戏本体，也会一并删除。
  - 本脚本不会删除 Documents、Desktop、Downloads、Chrome、微信或 Codex 对话历史。
USAGE
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    --include-model-cache) INCLUDE_MODEL_CACHE=1 ;;
    --skip-trash) DO_TRASH=0 ;;
    --skip-apps) DO_APPS=0 ;;
    --skip-worktrees) DO_WORKTREES=0 ;;
    --skip-simulators) DO_SIMULATORS=0 ;;
    --skip-caches) DO_CACHES=0 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数: %s\n\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

log() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
warn() { printf '[%s] 警告: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }
die() { printf '[%s] 错误: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; exit 1; }

confirm() {
  local prompt="$1"
  local answer=""
  if (( ASSUME_YES )); then
    return 0
  fi
  if (( DRY_RUN )); then
    return 0
  fi
  if [[ ! -t 0 ]]; then
    warn "当前不是交互终端，已跳过：$prompt"
    return 1
  fi
  read -r -p "$prompt [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]]
}

safe_to_remove() {
  local path="$1"
  [[ "$path" == "$HOME/"* || "$path" == "/Applications/"* ]]
}

remove_paths() {
  local title="$1"
  shift
  local path
  local size
  local -a existing=()

  for path in "$@"; do
    [[ -e "$path" ]] && existing+=("$path")
  done

  if (( ${#existing[@]} == 0 )); then
    log "$title：没有发现可清理内容"
    return 0
  fi

  printf '\n== %s ==\n' "$title"
  size="$(du -sch "${existing[@]}" 2>/dev/null | tail -n 1 | cut -f1 || true)"
  printf '预计占用：%s\n' "${size:-未知}"
  for path in "${existing[@]}"; do
    printf '  - %s (%s)\n' "$path" "$(du -sh "$path" 2>/dev/null | cut -f1 || printf '未知')"
  done

  if ! confirm "确认清理以上 ${#existing[@]} 项？"; then
    log "已跳过：$title"
    return 0
  fi

  for path in "${existing[@]}"; do
    if ! safe_to_remove "$path"; then
      warn "拒绝删除非白名单路径：$path"
      continue
    fi
    if (( DRY_RUN )); then
      printf 'DRY-RUN: rm -rf -- %q\n' "$path"
      continue
    fi
    if rm -rf -- "$path"; then
      log "已删除：$path"
    else
      warn "删除失败：$path"
    fi
  done
}

free_kb() {
  df -k /System/Volumes/Data 2>/dev/null | awk 'NR==2 { print $4 }'
}

show_space() {
  printf '\n磁盘状态:\n'
  df -h /System/Volumes/Data | awk 'NR==1 || NR==2'
}

empty_trash() {
  printf '\n== Finder 废纸篓 ==\n'
  printf '将调用 Finder 清空废纸篓。截图此前显示约 7.4 GB。\n'
  if ! confirm "确认清空废纸篓？"; then
    log "已跳过：废纸篓"
    return 0
  fi
  if (( DRY_RUN )); then
    printf 'DRY-RUN: osascript -e %q\n' 'tell application "Finder" to empty trash'
    return 0
  fi
  if osascript -e 'tell application "Finder" to empty trash' >/dev/null 2>&1; then
    log "废纸篓已清空"
  else
    warn "自动清空失败，请在 Finder 中手动清空废纸篓"
  fi
}

clean_old_app_backups() {
  local path
  local -a backups=()
  while IFS= read -r -d '' path; do
    backups+=("$path")
  done < <(find /Applications -maxdepth 1 -type d -name '.有风 Buddy*.previous.*' -print0 2>/dev/null)

  if (( ${#backups[@]} > 0 )); then
    remove_paths "有风 Buddy 旧版本备份" "${backups[@]}"
  else
    log "有风 Buddy 旧版本备份：没有发现"
  fi
}

check_apps_not_running() {
  local bundle
  local running=0
  local -a bundles=(
    "/Applications/Visual Studio Code.app"
    "/Applications/Zed.app"
    "/Applications/Steam.app"
  )
  for bundle in "${bundles[@]}"; do
    [[ -d "$bundle" ]] || continue
    if pgrep -f "$bundle/Contents/MacOS/" >/dev/null 2>&1; then
      warn "正在运行：$bundle"
      running=1
    fi
  done
  if (( running )); then
    warn "请先退出 VS Code / Zed / Steam，然后重新运行本脚本；本段已跳过"
    return 1
  fi
  return 0
}

clean_editors_and_steam() {
  local prefs_byhost
  local -a paths=(
    "/Applications/Visual Studio Code.app"
    "/Applications/Zed.app"
    "/Applications/Steam.app"
    "$HOME/.vscode"
    "$HOME/Library/Application Support/Code"
    "$HOME/Library/Application Support/Zed"
    "$HOME/Library/Application Support/Steam"
    "$HOME/Library/Caches/com.microsoft.VSCode"
    "$HOME/Library/Caches/com.microsoft.VSCode.ShipIt"
    "$HOME/Library/Caches/Zed"
    "$HOME/Library/Caches/Steam"
    "$HOME/Library/Preferences/com.microsoft.VSCode.plist"
    "$HOME/Library/Preferences/dev.zed.Zed.plist"
    "$HOME/Library/Preferences/vscode-sqltools"
    "$HOME/Library/HTTPStorages/com.microsoft.VSCode"
    "$HOME/Library/Logs/Zed"
    "$HOME/Library/Application Support/vscode-sqltools"
    "$HOME/Library/LaunchAgents/com.valvesoftware.steamclean.plist"
  )

  while IFS= read -r -d '' prefs_byhost; do
    paths+=("$prefs_byhost")
  done < <(find "$HOME/Library/Preferences/ByHost" -maxdepth 1 -type f -name 'com.microsoft.VSCode.ShipIt.*.plist' -print0 2>/dev/null)

  if ! check_apps_not_running; then
    return 0
  fi
  remove_paths "卸载 VS Code / Zed / Steam 及其用户数据" "${paths[@]}"
}

clean_worktree_builds() {
  local -a paths=(
    "$HOME/.codex/worktrees/testflight-0-1-4/windchat-buddy-mobile/app/build"
    "$HOME/.codex/worktrees/testflight-0-1-4/windchat-buddy-mobile/app/.dart_tool"
    "$HOME/.codex/worktrees/mobile-bottom-nav/windchat-buddy-mobile/app/build"
    "$HOME/.codex/worktrees/mobile-bottom-nav/windchat-buddy-mobile/app/.dart_tool"
    "$HOME/.codex/worktrees/meeting-companion/windchat-buddy-mobile/app/build"
    "$HOME/.codex/worktrees/meeting-companion/windchat-buddy-mobile/app/.dart_tool"
  )
  remove_paths "Codex 工作树 Flutter 构建产物（保留源码和 Git 修改）" "${paths[@]}"
}

runtime_record() {
  local version="$1"
  xcrun simctl runtime list -j 2>/dev/null | python3 -c '
import json
import sys

version = sys.argv[1]
data = json.load(sys.stdin)
for item in data.values():
    if item.get("version") == version:
        print("%s\t%s\t%s" % (
            item.get("identifier", ""),
            item.get("version", ""),
            item.get("lastUsedAt", ""),
        ))
        break
' "$version"
}

clean_simulators() {
  if ! command -v xcrun >/dev/null 2>&1; then
    log "Xcode command line tools 不可用，跳过 Simulator runtime"
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    warn "找不到 python3，无法安全解析 Simulator runtime 列表，跳过"
    return 0
  fi

  local version record id last_used
  local -a runtime_ids=()
  local -a runtime_rows=()

  # 保留当前正在使用的 iOS 18.5 与 iOS 26.5。
  for version in "17.0" "2.5"; do
    record="$(runtime_record "$version" || true)"
    [[ -n "$record" ]] || continue
    IFS=$'\t' read -r id version last_used <<< "$record"
    [[ -n "$id" ]] || continue
    runtime_ids+=("$id")
    runtime_rows+=("$id\t$version\t$last_used")
  done

  if (( ${#runtime_ids[@]} == 0 )); then
    log "旧 Simulator runtime：没有发现 iOS 17.0 或 visionOS 2.5"
    return 0
  fi

  printf '\n== 旧 Xcode Simulator runtime ==\n'
  local row
  for row in "${runtime_rows[@]}"; do
    printf '  - %b\n' "$row"
  done
  printf '  runtime 可从 Xcode 的 Components 页面重新下载。\n'
  printf '  删除后还会清理因此变为 unavailable 的模拟器设备数据。\n'

  if ! confirm "确认删除以上旧 runtime？"; then
    log "已跳过：旧 Simulator runtime"
    return 0
  fi

  local runtime_id
  for runtime_id in "${runtime_ids[@]}"; do
    if (( DRY_RUN )); then
      xcrun simctl runtime delete "$runtime_id" --dry-run 2>&1 || true
    else
      if xcrun simctl runtime delete "$runtime_id"; then
        log "已删除 runtime：$runtime_id"
      else
        warn "runtime 删除失败：$runtime_id"
      fi
    fi
  done

  if (( DRY_RUN )); then
    printf 'DRY-RUN: xcrun simctl delete unavailable\n'
  else
    xcrun simctl delete unavailable 2>/dev/null || true
    log "已清理 unavailable 模拟器设备"
  fi
}

clean_caches() {
  local -a paths=(
    "$HOME/.cache/uv"
    "$HOME/.cache/puppeteer"
    "$HOME/Library/Caches/ms-playwright"
    "$HOME/Library/Caches/electron"
    "$HOME/Library/Caches/CocoaPods"
    "$HOME/Library/Caches/pip"
    "$HOME/Library/Caches/org.swift.swiftpm"
    "$HOME/Library/Caches/JetBrains"
    "$HOME/Library/Caches/pnpm"
    "$HOME/Library/Caches/Homebrew"
    "$HOME/Library/Caches/go-build"
    "$HOME/.gradle/caches"
    "$HOME/.npm"
    "$HOME/Library/pnpm/store"
  )

  remove_paths "可重建的开发工具与包管理器缓存" "${paths[@]}"

  if (( INCLUDE_MODEL_CACHE )); then
    remove_paths "Hugging Face 模型缓存（之后需要重新下载）" "$HOME/.cache/huggingface"
  elif [[ -d "$HOME/.cache/huggingface" ]]; then
    printf '\nHugging Face 缓存约 11 GB，当前未包含。确认不再使用这些模型后可加 --include-model-cache。\n'
  fi
}

[[ "$(uname -s)" == "Darwin" ]] || die "本脚本只支持 macOS"
[[ "$(id -u)" -ne 0 ]] || die "不要使用 sudo / root 运行本脚本"
[[ -d /System/Volumes/Data ]] || die "找不到 /System/Volumes/Data"

command -v du >/dev/null 2>&1 || die "缺少命令：du"
command -v find >/dev/null 2>&1 || die "缺少命令：find"

show_space
BEFORE_FREE_KB="$(free_kb)"
[[ "$BEFORE_FREE_KB" =~ ^[0-9]+$ ]] || BEFORE_FREE_KB=0

printf '\n模式: %s\n' "$([[ $DRY_RUN -eq 1 ]] && echo '仅预演' || echo '实际清理')"
printf '说明: 每个类别都会单独询问；建议先运行 --dry-run 查看清单。\n'

if (( DO_TRASH )); then empty_trash; fi
if (( DO_APPS )); then clean_old_app_backups; clean_editors_and_steam; fi
if (( DO_WORKTREES )); then clean_worktree_builds; fi
if (( DO_SIMULATORS )); then clean_simulators; fi
if (( DO_CACHES )); then clean_caches; fi

printf '\n'
show_space
AFTER_FREE_KB="$(free_kb)"
[[ "$AFTER_FREE_KB" =~ ^[0-9]+$ ]] || AFTER_FREE_KB="$BEFORE_FREE_KB"
awk -v before="$BEFORE_FREE_KB" -v after="$AFTER_FREE_KB" 'BEGIN {
  delta = (after - before) / 1048576
  printf "本次可用空间变化: %+.2f GiB\n", delta
}'

if (( DRY_RUN )); then
  printf '\n预演完成，未删除任何文件。\n'
else
  printf '\n清理完成。如仍有大量“系统数据”，请重启后再次查看；部分缓存释放会在应用退出或重启后完成。\n'
fi
