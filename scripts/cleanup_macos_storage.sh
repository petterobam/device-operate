#!/usr/bin/env bash
set -euo pipefail

# Conservative, interactive macOS storage cleanup.
# Must not be run with sudo.

DRY_RUN=0
ASSUME_YES=0
INCLUDE_MODELS=0
DO_TRASH=1
DO_APPS=1
DO_WORKTREES=1
DO_SIMULATORS=1
DO_CACHES=1
DO_MODELS=1
DO_LFS=1
DO_BUILD_ARTIFACTS=1
CUSTOM_MODEL_PATHS=()

LFS_REPOS=(
  "$HOME/WorkSpace/AI/影视团队规划/业务实验/赵董知识库/huace-leadership-kb"
)
FLUTTER_APP_PATHS=(
  "$HOME/.openclaw/workspace/codes/windchat-buddy-mobile/app"
)
DSH_DESKTOP_DIST="$HOME/.openclaw/workspace/codes/windchat-buddy/dsh-plugin-desktop/dist"

usage() {
  cat <<'USAGE'
用法:
  scripts/cleanup_macos_storage.sh [选项]

默认会逐项询问，不会静默删除。

选项:
  --dry-run                 只列出将删除的内容，不执行删除
  --yes                     跳过所有询问（请确认自己理解风险）
  --include-model-cache     同时清理本地 AI 模型库（兼容旧参数名）
  --include-models          清理 Hugging Face、Jan、Bionic / LM Studio、
                            Ollama、LocalAI 与 llama.cpp 的模型数据
  --model-path PATH         额外清理一个自定义模型文件或目录，可重复使用
  --skip-trash              跳过废纸篓
  --skip-apps               跳过 VS Code / Zed / Steam
  --skip-worktrees          跳过 Codex 工作树构建产物
  --skip-simulators         跳过不可用设备和旧 Xcode Simulator runtime
  --skip-caches             跳过开发工具和包管理器缓存
  --skip-models             跳过本地 AI 模型检测与清理
  --skip-lfs                跳过 Git LFS 未引用对象清理
  --skip-builds             跳过 Flutter 与桌面打包产物清理
  -h, --help                显示帮助

清理范围:
  1. Finder 废纸篓
  2. /Applications 下 7 个有风 Buddy 旧版本备份
  3. Visual Studio Code / Zed / Steam 的应用、扩展和用户数据
  4. Codex 工作树中的 Flutter build 与 .dart_tool
  5. 不可用 Simulator 设备，以及旧 iOS 17.0 与 visionOS 2.5 runtime
  6. uv、npm、pnpm、Gradle、Playwright、pip 等可重建缓存
  7. Hugging Face、Jan、Bionic / LM Studio、Ollama、LocalAI、
     llama.cpp 与自定义路径中的本地模型
  8. huace-leadership-kb 的 Git LFS 未引用本地对象
  9. windchat-buddy-mobile Flutter 构建产物与旧桌面打包测试产物

注意:
  - 不要使用 sudo 运行本脚本。
  - 删除 VS Code / Zed / Steam 前请先退出对应应用。
  - 删除 Steam 数据会移除 Steam 的应用数据；如果以后有游戏本体，也会一并删除。
  - 清理本地模型会删除权重文件，之后需要重新下载；脚本会跳过仍在运行的模型应用。
  - Flutter 构建和 Git LFS 清理不会删除源码或 Git 修改；桌面旧产物会保留 beta 与 mac-release。
  - 本脚本不会删除 Documents、Desktop、Downloads、Chrome、微信或 Codex 对话历史。
USAGE
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    --include-model-cache|--include-models) INCLUDE_MODELS=1 ;;
    --model-path)
      if (( $# < 2 )); then
        printf '错误：--model-path 需要一个文件或目录路径\n\n' >&2
        usage >&2
        exit 2
      fi
      case "$2" in
        "$HOME/"*|"/Applications/"*) CUSTOM_MODEL_PATHS+=("$2") ;;
        *)
          printf '错误：--model-path 仅允许 %s 或 /Applications 下的路径：%s\n\n' "$HOME" "$2" >&2
          usage >&2
          exit 2
          ;;
      esac
      shift
      ;;
    --skip-trash) DO_TRASH=0 ;;
    --skip-apps) DO_APPS=0 ;;
    --skip-worktrees) DO_WORKTREES=0 ;;
    --skip-simulators) DO_SIMULATORS=0 ;;
    --skip-caches) DO_CACHES=0 ;;
    --skip-models) DO_MODELS=0 ;;
    --skip-lfs) DO_LFS=0 ;;
    --skip-builds) DO_BUILD_ARTIFACTS=0 ;;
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
    log "${title}：没有发现可清理内容"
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

format_bytes() {
  local bytes="${1:-0}"
  awk -v bytes="$bytes" 'BEGIN {
    split("B KB MB GB TB PB", units, " ")
    value = bytes + 0
    unitIndex = 1
    while (value >= 1024 && unitIndex < 6) {
      value /= 1024
      unitIndex++
    }
    if (unitIndex == 1) {
      printf "%.0f %s\n", value, units[unitIndex]
    } else {
      printf "%.2f %s\n", value, units[unitIndex]
    }
  }'
}

trash_size_from_finder() {
  osascript <<'APPLESCRIPT'
on run
  tell application "Finder"
    set totalSize to 0
    set itemList to every item of trash
    repeat with i from 1 to (count of itemList)
      set thisItem to item i of itemList
      try
        set itemSize to physical size of thisItem
        if itemSize is missing value then
          set totalSize to totalSize + (my sizeOfFolder(thisItem as alias))
        else
          set totalSize to totalSize + itemSize
        end if
      on error
        try
          set totalSize to totalSize + (my sizeOfFolder(thisItem as alias))
        end try
      end try
    end repeat
    return totalSize
  end tell
end run

on sizeOfFolder(theFolder)
  tell application "Finder"
    set totalSize to 0
    set itemList to every item of theFolder
    repeat with i from 1 to (count of itemList)
      set thisItem to item i of itemList
      try
        set itemSize to physical size of thisItem
        if itemSize is missing value then
          set totalSize to totalSize + (my sizeOfFolder(thisItem as alias))
        else
          set totalSize to totalSize + itemSize
        end if
      on error
        try
          set totalSize to totalSize + (my sizeOfFolder(thisItem as alias))
        end try
      end try
    end repeat
    return totalSize
  end tell
end sizeOfFolder
APPLESCRIPT
}

empty_trash() {
  local path
  local size=""
  local size_bytes=""
  local uid
  local -a trash_paths=()

  uid="$(id -u)"
  while IFS= read -r -d '' path; do
    trash_paths+=("$path")
  done < <(
    {
      [[ -d "$HOME/.Trash" ]] && printf '%s\0' "$HOME/.Trash"
      find /Volumes -maxdepth 3 -type d -path "*/.Trashes/$uid" -print0 2>/dev/null
    } | awk 'BEGIN { RS="\\0"; ORS="\\0" } !seen[$0]++'
  )

  if (( ${#trash_paths[@]} > 0 )); then
    if ! size="$(du -sch "${trash_paths[@]}" 2>/dev/null | tail -n 1 | cut -f1)"; then
      size=""
    fi
  fi

  # macOS may deny direct .Trash reads to terminals without Full Disk Access.
  # Finder already has permission, so ask it for the physical size as a fallback.
  if [[ -z "$size" ]]; then
    size_bytes="$(trash_size_from_finder || true)"
    if [[ "$size_bytes" =~ ^[0-9]+$ ]]; then
      size="$(format_bytes "$size_bytes")"
    fi
  fi

  printf '\n== Finder 废纸篓 ==\n'
  if [[ -n "$size" ]]; then
    printf '将调用 Finder 清空废纸篓。当前实际检测占用约 %s。\n' "$size"
  else
    printf '将调用 Finder 清空废纸篓。无法读取废纸篓占用；可授予终端“完全磁盘访问权限”后重试。\n'
  fi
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

clean_lfs_cache() {
  local repo
  local lfs_path
  local before_size
  local after_size
  local dry_run_output
  local local_objects
  local retained_objects

  for repo in "${LFS_REPOS[@]}"; do
    [[ -d "$repo/.git" ]] || continue
    if ! command -v git >/dev/null 2>&1; then
      warn "找不到 git，跳过 Git LFS 清理"
      continue
    fi
    if ! git -C "$repo" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      warn "不是 Git 仓库，跳过：$repo"
      continue
    fi
    if ! git -C "$repo" lfs version >/dev/null 2>&1; then
      warn "当前 Git 未安装 LFS，跳过：$repo"
      continue
    fi

    lfs_path="$repo/.git/lfs"
    [[ -d "$lfs_path" ]] || continue
    before_size="$(du -sh "$lfs_path" 2>/dev/null | cut -f1 || true)"
    printf '\n== Git LFS 未引用对象 ==\n'
    printf '仓库：%s\n' "$repo"
    printf '当前 LFS 占用：%s\n' "${before_size:-未知}"

    if ! dry_run_output="$(git -C "$repo" lfs prune --dry-run --verbose 2>&1)"; then
      warn "无法检查 Git LFS 对象：$repo"
      continue
    fi
    printf '%s\n' "$dry_run_output"
    printf '只删除未被当前引用保留的本地 LFS 缓存；旧提交需要时仍可从远端重新下载。\n'

    if [[ "$dry_run_output" =~ prune:\ ([0-9]+)\ local\ objects,\ ([0-9]+)\ retained ]]; then
      local_objects="${BASH_REMATCH[1]}"
      retained_objects="${BASH_REMATCH[2]}"
      if (( local_objects <= retained_objects )); then
        log "Git LFS：没有发现未引用对象"
        continue
      fi
    fi

    if ! confirm "确认执行 git lfs prune？"; then
      log "已跳过：Git LFS 未引用对象"
      continue
    fi
    if (( DRY_RUN )); then
      printf 'DRY-RUN: git -C "%s" lfs prune\n' "$repo"
      continue
    fi
    if git -C "$repo" lfs prune; then
      after_size="$(du -sh "$lfs_path" 2>/dev/null | cut -f1 || true)"
      log "Git LFS 已清理：${before_size:-未知} -> ${after_size:-未知}"
    else
      warn "Git LFS 清理失败：$repo"
    fi
  done
}

clean_flutter_builds() {
  local app
  if pgrep -f 'flutter_tools|flutter build|dart .*build' >/dev/null 2>&1; then
    warn "检测到 Flutter / Dart 构建进程，已跳过 Flutter 构建产物"
    return 0
  fi

  for app in "${FLUTTER_APP_PATHS[@]}"; do
    [[ -d "$app" ]] || continue
    remove_paths "Flutter 构建与生成产物（保留源码）" \
      "$app/build" \
      "$app/.dart_tool" \
      "$app/.flutter-plugins-dependencies" \
      "$app/ios/Flutter/Generated.xcconfig" \
      "$app/ios/Flutter/flutter_export_environment.sh" \
      "$app/ios/Flutter/ephemeral" \
      "$app/macos/Flutter/ephemeral"
  done
}

clean_dsh_dist_artifacts() {
  local path
  local -a paths=(
    "$DSH_DESKTOP_DIST/mac-local"
    "$DSH_DESKTOP_DIST/mac-smoke"
    "$DSH_DESKTOP_DIST/mac-arm64"
    "$DSH_DESKTOP_DIST/.icon-icns"
  )

  [[ -d "$DSH_DESKTOP_DIST" ]] || return 0
  while IFS= read -r -d '' path; do
    paths+=("$path")
  done < <(find "$DSH_DESKTOP_DIST" -maxdepth 1 -type d \( -name 'size-p*' -o -name 'verify-node*' \) -print0 2>/dev/null)

  remove_paths "旧桌面打包与体积测试产物（保留 beta 和 mac-release）" "${paths[@]}"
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

simulator_unavailable_summary() {
  xcrun simctl list devices -j 2>/dev/null | python3 -c '
import json
import sys

data = json.load(sys.stdin)
devices = [
    device
    for runtime_devices in data.get("devices", {}).values()
    for device in runtime_devices
]
unavailable = [
    device
    for device in devices
    if device.get("isAvailable") is False or device.get("availabilityError")
]
size = sum(int(device.get("dataPathSize") or 0) for device in unavailable)
print("%d\t%d" % (len(unavailable), size))
'
}

clean_simulators() {
  local version record id last_used
  local row runtime_id
  local unavailable_summary
  local unavailable_count=0
  local unavailable_bytes=0
  local unavailable_size="未知"
  local -a runtime_ids=()
  local -a runtime_rows=()

  if ! command -v xcrun >/dev/null 2>&1; then
    log "Xcode command line tools 不可用，跳过 Simulator runtime"
  elif ! command -v python3 >/dev/null 2>&1; then
    warn "找不到 python3，无法安全解析 Simulator runtime 列表，跳过"
  else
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
    else
      printf '\n== 旧 Xcode Simulator runtime ==\n'
      for row in "${runtime_rows[@]}"; do
        printf '  - %b\n' "$row"
      done
      printf '  runtime 可从 Xcode 的 Components 页面重新下载。\n'
      printf '  删除后还会清理因此变为 unavailable 的模拟器设备数据。\n'

      if ! confirm "确认删除以上旧 runtime？"; then
        log "已跳过：旧 Simulator runtime"
      else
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
      fi
    fi

    unavailable_summary="$(simulator_unavailable_summary || true)"
    if [[ "$unavailable_summary" =~ ^[0-9]+$'\t'[0-9]+$ ]]; then
      IFS=$'\t' read -r unavailable_count unavailable_bytes <<< "$unavailable_summary"
    fi
    if [[ "$unavailable_bytes" =~ ^[0-9]+$ ]] && (( unavailable_bytes > 0 )); then
      unavailable_size="$(format_bytes "$unavailable_bytes")"
    fi

    if (( unavailable_count > 0 )); then
      printf '\n== 不可用 Simulator 设备 ==\n'
      printf '发现 %d 个不可用设备，设备数据约占用 %s。\n' "$unavailable_count" "$unavailable_size"
      printf '删除后可在需要时从 Xcode 重新创建模拟器。\n'
      if ! confirm "确认删除不可用 Simulator 设备？"; then
        log "已跳过：不可用 Simulator 设备"
      elif (( DRY_RUN )); then
        printf 'DRY-RUN: xcrun simctl delete unavailable\n'
      elif xcrun simctl delete unavailable 2>/dev/null; then
        log "已清理 unavailable 模拟器设备"
      else
        warn "unavailable 模拟器设备清理失败"
      fi
    else
      log "不可用 Simulator 设备：没有发现"
    fi
  fi
}

model_group_summary() {
  local label="$1"
  shift
  local path
  local size=""
  local -a existing=()

  for path in "$@"; do
    [[ -e "$path" ]] && existing+=("$path")
  done
  (( ${#existing[@]} > 0 )) || return 0

  size="$(du -sch "${existing[@]}" 2>/dev/null | tail -n 1 | cut -f1 || true)"
  printf '  - %s：%s\n' "$label" "${size:-未知}"
}

model_service_running() {
  local pattern="$1"
  [[ -n "$pattern" ]] && pgrep -f "$pattern" >/dev/null 2>&1
}

clean_model_group() {
  local label="$1"
  local running_pattern="$2"
  shift 2

  if (( ! INCLUDE_MODELS )); then
    model_group_summary "$label" "$@"
    return 0
  fi

  if model_service_running "$running_pattern"; then
    model_group_summary "$label" "$@"
    warn "$label 正在运行，已跳过模型清理：$running_pattern"
    return 0
  fi

  remove_paths "${label}（删除后需要重新下载）" "$@"
}

clean_models() {
  local hf_cache="${HF_HOME:-$HOME/.cache/huggingface}"
  local ollama_models="${OLLAMA_MODELS:-$HOME/.ollama/models}"
  local -a hf_paths=("$hf_cache")

  if [[ -n "${HF_HUB_CACHE:-}" && "$HF_HUB_CACHE" != "$hf_cache"/* ]]; then
    hf_paths+=("$HF_HUB_CACHE")
  fi
  if [[ -n "${TRANSFORMERS_CACHE:-}" && "$TRANSFORMERS_CACHE" != "$hf_cache"/* ]]; then
    hf_paths+=("$TRANSFORMERS_CACHE")
  fi

  printf '\n== 本地 AI 模型 ==\n'
  if (( ! INCLUDE_MODELS )); then
    printf '当前仅检测占用，不执行删除。加 --include-models 后可逐项确认清理。\n'
  fi

  clean_model_group "Hugging Face" "" "${hf_paths[@]}"
  clean_model_group "Jan" "/Jan.app/Contents/MacOS/Jan" \
    "$HOME/jan/llamacpp/models" \
    "$HOME/jan/mlx/models" \
    "$HOME/jan/models" \
    "$HOME/Library/Application Support/Jan/models"
  clean_model_group "Bionic / LM Studio" "/Bionic.app/Contents/MacOS/Bionic" \
    "$HOME/.lmstudio/models" \
    "$HOME/.lmstudio/hub/models" \
    "$HOME/.lmstudio/extensions/models" \
    "$HOME/Library/Application Support/Bionic/models"
  clean_model_group "Ollama" "ollama serve" "$ollama_models"
  clean_model_group "LocalAI" "/LocalAI Launcher.app/Contents/MacOS/LocalAI Launcher" \
    "$HOME/Library/Application Support/LocalAI Launcher/models" \
    "$HOME/Library/Application Support/local-ai/models" \
    "$HOME/Library/Application Support/LocalAI/models" \
    "$HOME/.local/share/local-ai/models" \
    "$HOME/.local/share/localai/models" \
    "$HOME/localai/models" \
    "$HOME/LocalAI/models"
  clean_model_group "llama.cpp 常见模型目录" "llama-server|llama-cli" \
    "$HOME/llama.cpp/models" \
    "$HOME/.cache/llama.cpp" \
    "$HOME/Library/Caches/llama.cpp"

  if (( ${#CUSTOM_MODEL_PATHS[@]} > 0 )); then
    clean_model_group "自定义模型路径" "llama-server|llama-cli" "${CUSTOM_MODEL_PATHS[@]}"
  elif (( ! INCLUDE_MODELS )); then
    printf '  - 自定义 llama.cpp 模型路径：可通过 --model-path 指定\n'
  fi

  if (( ! INCLUDE_MODELS )); then
    printf '确认不再需要这些模型后，重新运行并加 --include-models。\n'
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
if (( DO_LFS )); then clean_lfs_cache; fi
if (( DO_BUILD_ARTIFACTS )); then clean_flutter_builds; clean_dsh_dist_artifacts; fi
if (( DO_WORKTREES )); then clean_worktree_builds; fi
if (( DO_SIMULATORS )); then clean_simulators; fi
if (( DO_CACHES )); then clean_caches; fi
if (( DO_MODELS )); then clean_models; fi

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
