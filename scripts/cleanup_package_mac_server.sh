#!/usr/bin/env bash
set -euo pipefail

# 清理 macOS 打包服务器 /Users/admin 下的可重建数据。
# 可从本机通过 SSH 运行；也可在服务器上使用 --local 运行。

DRY_RUN=0
ASSUME_YES=0
LOCAL_MODE=0
REMOTE_HOST="package_mac_wg"
FORWARD_ARGS=()

DO_TRASH=1
DO_DOWNLOADS=1
DO_BUILD_CACHE=1
DO_XCODE=1
DO_PACKAGE_CACHE=1

INCLUDE_NODE_MODULES=0
INCLUDE_STABLE_DIST=0
INCLUDE_CI_RELEASE=0
INCLUDE_SIMULATOR_RUNTIME=0
INCLUDE_OLD_FLUTTER=0
INCLUDE_COCOAPODS_REPOS=0
INCLUDE_GRADLE_CACHES=0
INCLUDE_SWIFTPM_CACHE=0
MIN_FREE_GB="${PACKAGE_MIN_FREE_GB:-15}"

usage() {
  cat <<'USAGE'
用法:
  scripts/cleanup_package_mac_server.sh [选项]
  scripts/cleanup_package_mac_server.sh --local [选项]

默认从本机通过 SSH 在 package_mac_wg 上运行；当前包机 WireGuard 备用地址可用。

远程选项:
  --host HOST                 SSH 主机名，默认 package_mac_wg
  --local                     在打包服务器本机直接运行

通用选项:
  --dry-run                   只列出清理内容，不删除
  --yes                       跳过确认（慎用）
  --skip-trash                跳过废纸篓
  --skip-downloads            跳过 Downloads 里的旧安装包
  --skip-build-cache          跳过 release/dist/build 输出
  --skip-xcode                跳过 Xcode DerivedData / DeviceSupport / Simulator 缓存
  --skip-package-cache        跳过 Yarn、Bun、npm、pub、Electron 等缓存

额外清理（默认关闭）:
  --include-node-modules      删除工作仓和 CI 仓的 node_modules（约 10.4 GB）
  --include-stable-dist       删除 windchat-buddy-stable 的 dist（约 2.5 GB）
  --include-ci-release        删除 ci/markard/release（约 2.3 GB）
  --include-simulator-runtime 删除除最新版外的 Simulator runtime
  --include-old-flutter       删除 ~/fvm/versions/3.29.3 和 3.35.3（约 5.9 GB）
  --include-cocoapods-repos   删除 ~/.cocoapods/repos/cocoapods（约 4.7 GB）
  --include-gradle-caches     删除 ~/.gradle/caches（约 4.0 GB，会重新下载 Android 依赖）
  --include-swiftpm-cache     删除 ~/Library/Caches/org.swift.swiftpm（约 658 MB，会重新下载 iOS 依赖）

默认处理:
  - ~/.Trash、Downloads 中 14 天前的安装包
  - 三套桌面工作仓的 dsh-plugin-desktop/lib，以及非 stable 的 dist
  - windchat-buddy-mobile 的 build、.dart_tool、Engine、dist、runtime 输出
  - ci/markard 的 dist、dist-electron、dist-server、.codegraph
  - 仅命中打包仓的 Xcode DerivedData、iOS DeviceSupport 旧版本（保留最新）
  - CoreSimulator/Caches/dyld
  - Yarn/Bun/npm/pub/Electron/Homebrew 等可重建缓存

注意:
  - 不使用 sudo。
  - 检测到 Xcode 或打包任务运行时，会跳过对应类别。
  - 默认不删除源码、Git 数据、签名凭据、node_modules、最新 CI 安装包、stable dist、SwiftPM / CocoaPods / Gradle 依赖缓存。
  - 受保护的凭据、Keychain、iOS 引擎与原生依赖缓存即使误配也不会被删除。
  - 清理后可用空间仍低于 PACKAGE_MIN_FREE_GB（默认 15 GiB）时会给出警告。
USAGE
}

log() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
warn() { printf '[%s] 警告: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }
die() { printf '[%s] 错误: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; exit 1; }

add_flag() {
  FORWARD_ARGS+=("$1")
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
      DRY_RUN=1; add_flag --dry-run; shift
      ;;
    --yes)
      ASSUME_YES=1; add_flag --yes; shift
      ;;
    --skip-trash)
      DO_TRASH=0; add_flag --skip-trash; shift
      ;;
    --skip-downloads)
      DO_DOWNLOADS=0; add_flag --skip-downloads; shift
      ;;
    --skip-build-cache)
      DO_BUILD_CACHE=0; add_flag --skip-build-cache; shift
      ;;
    --skip-xcode)
      DO_XCODE=0; add_flag --skip-xcode; shift
      ;;
    --skip-package-cache)
      DO_PACKAGE_CACHE=0; add_flag --skip-package-cache; shift
      ;;
    --include-node-modules)
      INCLUDE_NODE_MODULES=1; add_flag --include-node-modules; shift
      ;;
    --include-stable-dist)
      INCLUDE_STABLE_DIST=1; add_flag --include-stable-dist; shift
      ;;
    --include-ci-release)
      INCLUDE_CI_RELEASE=1; add_flag --include-ci-release; shift
      ;;
    --include-simulator-runtime)
      INCLUDE_SIMULATOR_RUNTIME=1; add_flag --include-simulator-runtime; shift
      ;;
    --include-old-flutter)
      INCLUDE_OLD_FLUTTER=1; add_flag --include-old-flutter; shift
      ;;
    --include-cocoapods-repos)
      INCLUDE_COCOAPODS_REPOS=1; add_flag --include-cocoapods-repos; shift
      ;;
    --include-gradle-caches)
      INCLUDE_GRADLE_CACHES=1; add_flag --include-gradle-caches; shift
      ;;
    --include-swiftpm-cache)
      INCLUDE_SWIFTPM_CACHE=1; add_flag --include-swiftpm-cache; shift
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

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

run_remote() {
  local remote_script
  local remote_args=""
  local arg quoted

  remote_script="/tmp/cleanup_package_mac_server.$$.sh"
  if (( ${#FORWARD_ARGS[@]} > 0 )); then
    for arg in "${FORWARD_ARGS[@]}"; do
      printf -v quoted '%q' "$arg"
      remote_args+=" $quoted"
    done
  fi

  command -v scp >/dev/null 2>&1 || die "缺少命令：scp"
  command -v ssh >/dev/null 2>&1 || die "缺少命令：ssh"

  log "上传清理脚本到 $REMOTE_HOST:$remote_script"
  scp -q -o ConnectTimeout=15 "$SCRIPT_PATH" "$REMOTE_HOST:$remote_script" || \
    die "上传失败；可尝试 --host package_mac_inner 或 --host package_mac_wg"

  log "在 $REMOTE_HOST 上运行清理脚本"
  ssh -tt -o ConnectTimeout=15 "$REMOTE_HOST" \
    "CLEANUP_PACKAGE_MAC_LOCAL=1 bash $(printf '%q' "$remote_script")$remote_args; rc=\$?; /bin/rm -f $(printf '%q' "$remote_script"); exit \$rc"
}

# 当脚本第一次从本机启动时，优先通过 SSH 执行；远程子进程由环境变量标记为本地执行。
if [[ "${CLEANUP_PACKAGE_MAC_LOCAL:-0}" == "1" ]]; then
  LOCAL_MODE=1
fi
if (( ! LOCAL_MODE )) && [[ "$(hostname)" != admindeMac-mini* ]]; then
  run_remote
  exit $?
fi

if (( ! LOCAL_MODE )) && [[ "$(hostname)" == admindeMac-mini* ]]; then
  LOCAL_MODE=1
fi
if (( LOCAL_MODE )) && [[ "$(hostname)" != admindeMac-mini* && "${CLEANUP_PACKAGE_MAC_LOCAL:-0}" != "1" && "${CLEANUP_PACKAGE_MAC_ALLOW_ANY:-0}" != "1" ]]; then
  die "当前主机不是打包服务器；如确认要在这里运行，请设置 CLEANUP_PACKAGE_MAC_ALLOW_ANY=1"
fi

[[ "$(uname -s)" == "Darwin" ]] || die "本脚本只支持 macOS"
[[ "$(id -u)" -ne 0 ]] || die "不要使用 sudo / root 运行本脚本"
[[ "$MIN_FREE_GB" =~ ^[0-9]+$ ]] || die "PACKAGE_MIN_FREE_GB 必须是非负整数"

PROTECTED_PATHS=(
  "$HOME/build-credentials"
  "$HOME/private_keys"
  "$HOME/keys"
  "$HOME/.ssh"
  "$HOME/Library/Keychains"
  "$HOME/Library/Caches/windchat-ios-native-assets"
  "$HOME/Library/Caches/dsh-ios-engine"
  "$HOME/windchat-mobile-runtime"
)

confirm() {
  local prompt="$1"
  local answer=""
  if (( ASSUME_YES )); then return 0; fi
  if (( DRY_RUN )); then return 0; fi
  if [[ ! -t 0 ]]; then
    warn "当前不是交互终端，已跳过：$prompt"
    return 1
  fi
  read -r -p "$prompt [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]]
}

safe_to_remove() {
  local path="$1"
  local home_real parent_real target base protected protected_real

  [[ "$path" == "$HOME/"* ]] || return 1
  [[ "$path" != *"/../"* && "$path" != *"/.." ]] || return 1

  base="$(basename "$path")"
  [[ -n "$base" && "$base" != "." && "$base" != ".." ]] || return 1

  home_real="$(cd "$HOME" 2>/dev/null && pwd -P)" || return 1
  parent_real="$(cd "$(dirname "$path")" 2>/dev/null && pwd -P)" || return 1
  target="$parent_real/$base"
  [[ "$target" == "$home_real/"* ]] || return 1

  case "$target" in
    "$home_real"|"$home_real/work"|"$home_real/ci"|"$home_real/work/windchat-buddy"|"$home_real/work/windchat-buddy-beta"|"$home_real/work/windchat-buddy-stable"|"$home_real/work/windchat-buddy-mobile"|"$home_real/ci/markard")
      REMOVAL_REJECT_REASON="目标是源码仓或上级目录"
      return 1
      ;;
  esac

  for protected in "${PROTECTED_PATHS[@]}"; do
    protected_real="$(cd "$(dirname "$protected")" 2>/dev/null && pwd -P)" || protected_real=""
    if [[ -n "$protected_real" ]]; then
      protected_real="$protected_real/$(basename "$protected")"
    else
      protected_real="$protected"
    fi
    case "$target" in
      "$protected_real"|"$protected_real/"*)
        REMOVAL_REJECT_REASON="命中受保护路径：$protected"
        return 1
        ;;
    esac
  done

  REMOVAL_REJECT_REASON=""
  return 0
}

remove_paths() {
  local title="$1"
  shift
  local path size
  local -a existing=()
  for path in "$@"; do
    [[ -e "$path" ]] && existing+=("$path")
  done
  if (( ${#existing[@]} == 0 )); then
    log "${title}：没有发现可清理内容"
    return 0
  fi

  size="$(du -sch "${existing[@]}" 2>/dev/null | tail -n 1 | cut -f1 || true)"
  printf '\n== %s ==\n预计占用：%s\n' "$title" "${size:-未知}"
  for path in "${existing[@]}"; do
    printf '  - %s (%s)\n' "$path" "$(du -sh "$path" 2>/dev/null | cut -f1 || printf '未知')"
  done
  if ! confirm "确认清理以上 ${#existing[@]} 项？"; then
    log "已跳过：$title"
    return 0
  fi

  for path in "${existing[@]}"; do
    if ! safe_to_remove "$path"; then
      warn "安全保护，拒绝删除：$path${REMOVAL_REJECT_REASON:+（$REMOVAL_REJECT_REASON）}"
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

free_kb() { df -k /System/Volumes/Data 2>/dev/null | awk 'NR==2 { print $4 }'; }
show_space() { printf '\n磁盘状态:\n'; df -h /System/Volumes/Data | awk 'NR==1 || NR==2'; }

empty_trash() {
  local -a items=()
  local path
  while IFS= read -r -d '' path; do items+=("$path"); done < <(find "$HOME/.Trash" -mindepth 1 -maxdepth 1 -print0 2>/dev/null)
  if (( ${#items[@]} == 0 )); then
    log "废纸篓：空"
    return 0
  fi
  printf '\n== 废纸篓 ==\n'
  du -sh "$HOME/.Trash" 2>/dev/null || true
  if ! confirm "确认清空废纸篓中的 ${#items[@]} 项？"; then
    log "已跳过：废纸篓"
    return 0
  fi
  if (( DRY_RUN )); then
    printf 'DRY-RUN: remove all entries under %q\n' "$HOME/.Trash"
    return 0
  fi
  find "$HOME/.Trash" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  log "废纸篓已清空"
}

clean_old_downloads() {
  local path
  local -a installers=()
  while IFS= read -r -d '' path; do installers+=("$path"); done < <(
    find "$HOME/Downloads" -maxdepth 1 -type f \
      \( -name '*.dmg' -o -name '*.pkg' -o -name '*.ipa' -o -name '*.zip' \) \
      -mtime +14 -print0 2>/dev/null
  )
  if (( ${#installers[@]} > 0 )); then
    remove_paths "Downloads 中 14 天前的安装包" "${installers[@]}"
  else
    log "Downloads 旧安装包：没有发现"
  fi
}

has_active_build() {
  pgrep -f '[e]lectron-builder|[n]otarytool|[x]codebuild|[f]lutter_tools\.snapshot.*build|[f]lutter build|[g]radle|[r]elease-testflight\.sh|[r]elease-android\.sh|[g]en_snapshot|[s]wift-frontend|[p]od install|dsh-plugin-desktop.*build' >/dev/null 2>&1
}

add_ignored_path() {
  local repo="$1"
  local rel="$2"
  local path="$repo/$rel"
  if [[ ! -e "$path" ]]; then
    return 0
  fi
  if ! git -C "$repo" check-ignore -q -- "$rel" 2>/dev/null; then
    warn "跳过非 Git 忽略路径：$path"
    return 0
  fi
  BUILD_PATHS+=("$path")
}

add_ignored_children() {
  local repo="$1"
  local parent_rel="$2"
  local pattern="$3"
  local parent="$repo/$parent_rel"
  local path rel

  [[ -d "$parent" ]] || return 0
  while IFS= read -r -d '' path; do
    rel="${path#$repo/}"
    add_ignored_path "$repo" "$rel"
  done < <(find "$parent" -mindepth 1 -maxdepth 1 -type d -name "$pattern" -print0 2>/dev/null)
}

clean_build_outputs() {
  if has_active_build; then
    if (( ! DRY_RUN )); then
      warn "检测到打包/Xcode 构建进程，跳过 build output 清理"
      return 0
    fi
    warn "检测到打包/Xcode 构建进程；仅预演模式，继续列出候选"
  fi

  local repo
  BUILD_PATHS=()
  repo="$HOME/work/windchat-buddy"
  add_ignored_path "$repo" "dsh-plugin-desktop/dist"
  add_ignored_path "$repo" "dsh-plugin-desktop/lib"
  if (( INCLUDE_NODE_MODULES )); then
    add_ignored_path "$repo" "dsh-plugin-desktop/node_modules"
  fi

  repo="$HOME/work/windchat-buddy-beta"
  add_ignored_path "$repo" "dsh-plugin-desktop/dist"
  add_ignored_path "$repo" "dsh-plugin-desktop/lib"
  if (( INCLUDE_NODE_MODULES )); then
    add_ignored_path "$repo" "dsh-plugin-desktop/node_modules"
  fi

  repo="$HOME/work/windchat-buddy-stable"
  add_ignored_path "$repo" "dsh-plugin-desktop/lib"
  if (( INCLUDE_STABLE_DIST )); then
    add_ignored_path "$repo" "dsh-plugin-desktop/dist"
  fi
  if (( INCLUDE_NODE_MODULES )); then
    add_ignored_path "$repo" "dsh-plugin-desktop/node_modules"
  fi

  repo="$HOME/ci/markard"
  add_ignored_path "$repo" "dist"
  add_ignored_path "$repo" "dist-electron"
  add_ignored_path "$repo" "dist-server"
  add_ignored_path "$repo" ".codegraph"
  add_ignored_path "$repo" ".e2e-tmp"
  if (( INCLUDE_CI_RELEASE )); then
    add_ignored_path "$repo" "release"
  fi
  if (( INCLUDE_NODE_MODULES )); then
    add_ignored_path "$repo" "node_modules"
  fi

  repo="$HOME/work/windchat-buddy-mobile"
  add_ignored_path "$repo" "app/build"
  add_ignored_path "$repo" "app/.dart_tool"
  add_ignored_path "$repo" "app/android/build"
  add_ignored_path "$repo" "app/ios/build"
  add_ignored_path "$repo" "app/ios/Engine"
  add_ignored_path "$repo" "app/ios/Pods"
  add_ignored_path "$repo" "app/ios/Flutter/ephemeral"
  add_ignored_path "$repo" "dist"
  add_ignored_path "$repo" "runtime/.work"
  add_ignored_children "$repo" "runtime" "out*"
  add_ignored_path "$repo" "site/build"

  # 默认保留 stable dist 和最新 ci/markard/release。
  if (( ${#BUILD_PATHS[@]} > 0 )); then
    remove_paths "可重建的打包输出与索引缓存" "${BUILD_PATHS[@]}"
  else
    log "build output：没有发现可清理内容"
  fi
}

clean_package_caches() {
  if has_active_build; then
    if (( ! DRY_RUN )); then
      warn "检测到构建进程，跳过包管理器缓存清理"
      return 0
    fi
    warn "检测到构建进程；仅预演模式，继续列出候选"
  fi

  local -a paths=(
    "$HOME/.yarn/berry/cache"
    "$HOME/.bun/install/cache"
    "$HOME/.pub-cache/hosted"
    "$HOME/.pub-cache/git"
    "$HOME/.npm"
    "$HOME/.dartServer"
    "$HOME/Library/Caches/electron"
    "$HOME/Library/Caches/electron-builder"
    "$HOME/Library/Caches/Homebrew"
    "$HOME/Library/Caches/bun"
  )
  if (( INCLUDE_OLD_FLUTTER )); then
    paths+=("$HOME/fvm/versions/3.29.3" "$HOME/fvm/versions/3.35.3")
  fi
  if (( INCLUDE_COCOAPODS_REPOS )); then
    paths+=("$HOME/.cocoapods/repos/cocoapods")
  fi
  if (( INCLUDE_GRADLE_CACHES )); then
    paths+=("$HOME/.gradle/caches")
  fi
  if (( INCLUDE_SWIFTPM_CACHE )); then
    paths+=("$HOME/Library/Caches/org.swift.swiftpm")
  fi
  remove_paths "Yarn / Bun / npm / pub / Electron / Homebrew 等可重建缓存" "${paths[@]}"
}

clean_xcode() {
  if pgrep -x Xcode >/dev/null 2>&1 || has_active_build; then
    if (( ! DRY_RUN )); then
      warn "检测到 Xcode 或构建进程，跳过 iOS DerivedData、DeviceSupport、CoreSimulator 缓存和 runtime 清理"
      return 0
    fi
    warn "检测到 Xcode 或构建进程；仅预演模式，继续列出候选"
  fi

  local -a xcode_paths=(
    "$HOME/Library/Developer/CoreSimulator/Caches/dyld"
    "$HOME/Library/Developer/Xcode/DocumentationCache"
  )

  local derived_root="$HOME/Library/Developer/Xcode/DerivedData"
  if [[ -d "$derived_root" ]]; then
    local derived_dir workspace
    while IFS= read -r -d '' derived_dir; do
      [[ -f "$derived_dir/info.plist" ]] || continue
      workspace="$(/usr/bin/plutil -extract WorkspacePath raw -o - "$derived_dir/info.plist" 2>/dev/null || true)"
      case "$workspace" in
        "$HOME/work/windchat-buddy/"*|"$HOME/work/windchat-buddy-beta/"*|"$HOME/work/windchat-buddy-stable/"*|"$HOME/work/windchat-buddy-mobile/"*|"$HOME/ci/markard/"*)
          xcode_paths+=("$derived_dir")
          ;;
      esac
    done < <(find "$derived_root" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null)
  fi

  local device_dir="$HOME/Library/Developer/Xcode/iOS DeviceSupport"
  if [[ -d "$device_dir" ]]; then
    local path newest=""
    local -a device_dirs=()
    while IFS= read -r -d '' path; do
      device_dirs+=("$path")
      if [[ -z "$newest" || "$path" -nt "$newest" ]]; then newest="$path"; fi
    done < <(find "$device_dir" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null)
    if (( ${#device_dirs[@]} > 0 )); then
      for path in "${device_dirs[@]}"; do
        [[ "$path" == "$newest" ]] || xcode_paths+=("$path")
      done
    fi
    [[ -n "$newest" ]] && log "iOS DeviceSupport 保留最新版本：$newest"
  fi

  remove_paths "Xcode 可重建缓存与旧 DeviceSupport" "${xcode_paths[@]}"

  if (( INCLUDE_SIMULATOR_RUNTIME )) && command -v xcrun >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
    local rows
    rows="$(xcrun simctl runtime list -j 2>/dev/null | python3 -c '
import json, re, sys
items=list(json.load(sys.stdin).values())
def key(v):
    return [int(x) for x in re.findall(r"\d+", v.get("version", "0"))]
items.sort(key=key)
for v in items[:-1]:
    print("%s\t%s\t%s" % (v.get("identifier", ""), v.get("version", ""), v.get("lastUsedAt", "")))
' || true)"
    if [[ -n "$rows" ]]; then
      local id version last_used
      printf '\n== 旧 Simulator runtime ==\n'
      while IFS=$'\t' read -r id version last_used; do
        printf '  - %s  version=%s  lastUsed=%s\n' "$id" "$version" "$last_used"
      done <<< "$rows"
      if confirm "确认删除以上非最新 Simulator runtime？"; then
        while IFS=$'\t' read -r id version last_used; do
          [[ -n "$id" ]] || continue
          if (( DRY_RUN )); then
            xcrun simctl runtime delete "$id" --dry-run 2>&1 || true
          else
            xcrun simctl runtime delete "$id" 2>/dev/null || warn "runtime 删除失败：$id"
          fi
        done <<< "$rows"
        if (( DRY_RUN )); then
          printf 'DRY-RUN: xcrun simctl delete unavailable\n'
        else
          xcrun simctl delete unavailable 2>/dev/null || true
        fi
      else
        log "已跳过：Simulator runtime"
      fi
    else
      log "Simulator runtime：只发现一个或没有可删除项"
    fi
  fi
}

[[ -d /System/Volumes/Data ]] || die "找不到 /System/Volumes/Data"
BEFORE_FREE_KB="$(free_kb)"
[[ "$BEFORE_FREE_KB" =~ ^[0-9]+$ ]] || BEFORE_FREE_KB=0
show_space
printf '\n模式: %s\n' "$([[ $DRY_RUN -eq 1 ]] && echo '仅预演' || echo '实际清理')"
printf '目标: %s\n' "$(hostname)"
printf '建议先运行 --dry-run。\n'

if (( DO_TRASH )); then empty_trash; fi
if (( DO_DOWNLOADS )); then clean_old_downloads; fi
if (( DO_BUILD_CACHE )); then clean_build_outputs; fi
if (( DO_XCODE )); then clean_xcode; fi
if (( DO_PACKAGE_CACHE )); then clean_package_caches; fi

printf '\n'
show_space
AFTER_FREE_KB="$(free_kb)"
[[ "$AFTER_FREE_KB" =~ ^[0-9]+$ ]] || AFTER_FREE_KB="$BEFORE_FREE_KB"
awk -v before="$BEFORE_FREE_KB" -v after="$AFTER_FREE_KB" 'BEGIN { printf "本次可用空间变化: %+.2f GiB（当前可用 %.2f GiB）\n", (after-before)/1048576, after/1048576 }'
MIN_FREE_KB=$(( MIN_FREE_GB * 1024 * 1024 ))
if (( AFTER_FREE_KB < MIN_FREE_KB )); then
  warn "当前可用空间低于 ${MIN_FREE_GB} GiB；TestFlight 打包仍可能因磁盘不足失败，请继续清理。"
fi
if (( DRY_RUN )); then
  printf '\n预演完成，未删除任何文件。\n'
else
  printf '\n清理完成。建议重新执行一次 --dry-run 确认剩余空间和清理项。\n'
fi
