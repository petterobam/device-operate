#!/usr/bin/env bash
set -euo pipefail

ADB="${ADB:-$HOME/Library/Android/sdk/platform-tools/adb}"
LOG_DIR="${LOG_DIR:-$HOME/Library/Logs/device-operate}"
LOG_FILE="${LOG_FILE:-$LOG_DIR/open-feishu.log}"
CONFIG_FILE="${CONFIG_FILE:-$HOME/.config/device-operate/open-feishu.env}"

# Target device.
#   USB:  keep the hardware serial, e.g. 88f5a97b
#   WLAN: the same value still works; it is also matched against ro.serialno
#         when the phone is only reachable over Wi-Fi.
DEVICE_SERIAL="${DEVICE_SERIAL:-}"
WANT_SERIAL=""

# Wireless debugging (adb over TCP).
#   ADB_CONNECT=192.168.1.23:40321     explicit endpoint; the port changes
#                                      every time wireless debugging is toggled
#   ADB_PAIR_ENDPOINT / ADB_PAIR_CODE  one-time pairing code
#   WIRELESS_MODE=auto|force|off
#   WIRELESS_CACHE                     remembers the last working endpoint
#   WIRELESS_SCAN=1                    fall back to a short LAN port probe when
#                                      mDNS is blocked by the router
#   WIRELESS_HOST=192.168.1.23         IP to probe when nothing else is known
ADB_CONNECT="${ADB_CONNECT:-}"
ADB_PAIR_ENDPOINT="${ADB_PAIR_ENDPOINT:-}"
ADB_PAIR_CODE="${ADB_PAIR_CODE:-}"
WIRELESS_MODE="${WIRELESS_MODE:-auto}"
WIRELESS_CACHE="${WIRELESS_CACHE:-$HOME/.config/device-operate/wireless-endpoint}"
WIRELESS_SCAN="${WIRELESS_SCAN:-1}"
WIRELESS_HOST="${WIRELESS_HOST:-}"
WIRELESS_SCAN_PORT_MIN="${WIRELESS_SCAN_PORT_MIN:-32768}"
WIRELESS_SCAN_PORT_MAX="${WIRELESS_SCAN_PORT_MAX:-60999}"

ANDROID_PIN="${ANDROID_PIN:-}"
FEISHU_PACKAGE="${FEISHU_PACKAGE:-}"
FEISHU_PACKAGES="${FEISHU_PACKAGES:-com.ss.android.lark com.larksuite.suite}"
FEISHU_CLOSE_DELAY_SECONDS="${FEISHU_CLOSE_DELAY_SECONDS:-10}"
ADB_WAIT_SECONDS="${ADB_WAIT_SECONDS:-20}"
ADB_CONNECT_RETRIES="${ADB_CONNECT_RETRIES:-2}"
LOCK_SCREEN="${LOCK_SCREEN:-1}"
RANDOM_DELAY_MIN_SECONDS="${RANDOM_DELAY_MIN_SECONDS:-0}"
RANDOM_DELAY_MAX_SECONDS="${RANDOM_DELAY_MAX_SECONDS:-0}"
FAIL_ALERT_WEBHOOK="${FAIL_ALERT_WEBHOOK:-}"
FAIL_ALERT_COUNT="${FAIL_ALERT_COUNT:-10}"
FAIL_ALERT_INTERVAL_SECONDS="${FAIL_ALERT_INTERVAL_SECONDS:-1}"
FAIL_ALERT_COOLDOWN_SECONDS="${FAIL_ALERT_COOLDOWN_SECONDS:-0}"
FAIL_ALERT_STATE="${FAIL_ALERT_STATE:-$HOME/.config/device-operate/last-wireless-alert}"
CONNECT_ONLY="${CONNECT_ONLY:-0}"
SUPPRESS_DESKTOP_ALERT="${SUPPRESS_DESKTOP_ALERT:-0}"
REMINDER_TITLE="${REMINDER_TITLE:-飞书提醒}"
REMINDER_TEXT="${REMINDER_TEXT:-请进入假勤快机器人，由你本人手动完成打卡。}"

if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck source=/dev/null
  source "$CONFIG_FILE"
fi

println() {
  printf '%s\n' "$*"
}

log() {
  println "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG_FILE"
}

fail() {
  log "ERROR: $*"
  exit 1
}

show_usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Device:
  --wireless                    Force WLAN (adb over TCP) mode.
  --usb                         USB only, never try WLAN.
  --connect HOST:PORT           Wireless endpoint for adb connect.
  --pair HOST:PORT CODE         One-time pairing with the code on the phone.
  --connect-only                Only establish the adb link, then exit.
  --scan                        Allow probing the LAN for the adb port.
  --no-scan                     Never probe the LAN for the adb port.

Timing:
  --no-random                   Disable random startup delay for this run.
  --random-delay-min SECONDS    Override RANDOM_DELAY_MIN_SECONDS.
  --random-delay-max SECONDS    Override RANDOM_DELAY_MAX_SECONDS.
  --close-delay SECONDS         Override FEISHU_CLOSE_DELAY_SECONDS.
  --no-lock                     Leave the screen on after closing Feishu.
  --help                        Show this help message.
EOF
}

need_value() {
  if [[ $# -lt 2 ]]; then
    echo "Missing value for $1" >&2
    exit 2
  fi
}

parse_cli_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --wireless)
        WIRELESS_MODE=force
        shift
        ;;
      --usb)
        WIRELESS_MODE=off
        shift
        ;;
      --connect)
        need_value "$@"
        ADB_CONNECT="$2"
        WIRELESS_MODE=force
        shift 2
        ;;
      --pair)
        if [[ $# -lt 3 ]]; then
          echo "Usage: --pair HOST:PORT CODE" >&2
          exit 2
        fi
        ADB_PAIR_ENDPOINT="$2"
        ADB_PAIR_CODE="$3"
        shift 3
        ;;
      --connect-only)
        CONNECT_ONLY=1
        SUPPRESS_DESKTOP_ALERT=1
        shift
        ;;
      --scan)
        WIRELESS_SCAN=1
        shift
        ;;
      --no-scan)
        WIRELESS_SCAN=0
        shift
        ;;
      --no-lock)
        LOCK_SCREEN=0
        shift
        ;;
      --no-random)
        RANDOM_DELAY_MIN_SECONDS=0
        RANDOM_DELAY_MAX_SECONDS=0
        shift
        ;;
      --random-delay-min)
        need_value "$@"
        RANDOM_DELAY_MIN_SECONDS="$2"
        shift 2
        ;;
      --random-delay-max)
        need_value "$@"
        RANDOM_DELAY_MAX_SECONDS="$2"
        shift 2
        ;;
      --close-delay)
        need_value "$@"
        FEISHU_CLOSE_DELAY_SECONDS="$2"
        shift 2
        ;;
      --help|-h)
        show_usage
        exit 0
        ;;
      *)
        echo "Unknown option: $1" >&2
        show_usage >&2
        exit 2
        ;;
    esac
  done
}

parse_cli_args "$@"

mkdir -p "$LOG_DIR"

# ---------- adb basics ----------

run_adb() {
  if [[ -n "$DEVICE_SERIAL" ]]; then
    "$ADB" -s "$DEVICE_SERIAL" "$@"
  else
    "$ADB" "$@"
  fi
}

ready_serials() {
  "$ADB" devices 2>/dev/null | awk 'NR > 1 && $2 == "device" { print $1 }'
}

device_table() {
  "$ADB" devices 2>/dev/null | awk 'NR > 1 && $1 != "" { print $1 " " $2 }'
}

offline_wireless() {
  "$ADB" devices 2>/dev/null | awk 'NR > 1 && $2 != "device" && $1 ~ /:/ { print $1 }'
}

line_count() {
  set -- $1
  printf '%s' "$#"
}

has_line() {
  local want="$2" item
  for item in $1; do
    if [[ "$item" == "$want" ]]; then
      return 0
    fi
  done
  return 1
}

is_wireless_serial() {
  [[ "$1" == *:* ]]
}

endpoint_host() {
  [ -z "${1:-}" ] && return 0
  printf '%s' "${1%%:*}"
}

device_serialno() {
  "$ADB" -s "$1" shell getprop ro.serialno 2>/dev/null | tr -d '\r\n'
}

# ---------- wireless bootstrap ----------

cached_endpoint() {
  if [[ -f "$WIRELESS_CACHE" ]]; then
    tr -d '\r\n ' < "$WIRELESS_CACHE" | sed -n '1p'
  fi
}

cache_endpoint() {
  local endpoint="$1"
  mkdir -p "$(dirname "$WIRELESS_CACHE")" 2>/dev/null || true
  printf '%s\n' "$endpoint" > "$WIRELESS_CACHE" 2>/dev/null || true
}

mdns_endpoint() {
  local service="$1"
  "$ADB" mdns services 2>/dev/null \
    | awk -v s="$service" 'index($0, s) { print $NF }' \
    | grep -E '^[0-9.]+:[0-9]+$' \
    | sed -n '1p'
}

# Some routers drop multicast from the Mac but still deliver it from the phone,
# so adb mdns finds nothing while a direct TCP endpoint works. Probe for it.
scan_endpoints() {
  local host="$1"
  [ -z "$host" ] && return 0
  command -v python3 >/dev/null 2>&1 || return 0

  python3 - "$host" "$WIRELESS_SCAN_PORT_MIN" "$WIRELESS_SCAN_PORT_MAX" 2>/dev/null <<'PROBE' || true
import asyncio
import sys

host = sys.argv[1]
low = int(sys.argv[2])
high = int(sys.argv[3])


def sweep(concurrency, timeout):
    sem = asyncio.Semaphore(concurrency)
    found = []

    async def probe(port):
        async with sem:
            try:
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(host, port), timeout=timeout
                )
                found.append(port)
                writer.close()
            except Exception:
                pass

    async def run():
        await asyncio.gather(*(probe(p) for p in range(low, high + 1)))

    asyncio.run(run())
    return sorted(found)


# Keep concurrency moderate: phone Wi-Fi stacks drop SYNs above ~1000 in flight.
open_ports = sweep(600, 0.4)
if not open_ports:
    open_ports = sweep(400, 0.9)

for port in open_ports:
    print("%s:%d" % (host, port))
PROBE
}

try_adb_connect() {
  local endpoint="$1"
  local attempt out

  for (( attempt = 1; attempt <= ADB_CONNECT_RETRIES; attempt++ )); do
    out="$("$ADB" connect "$endpoint" 2>&1 || true)"
    println "$out" | tee -a "$LOG_FILE"
    case "$out" in
      *connected*) return 0 ;;
    esac
  done
  return 1
}

pair_wireless() {
  local endpoint="$1"
  local code="$2"
  local out

  log "Pairing with $endpoint"
  out="$("$ADB" pair "$endpoint" "$code" 2>&1 || true)"
  println "$out" | tee -a "$LOG_FILE"
  case "$out" in
    *"Successfully paired"*) return 0 ;;
    *) return 1 ;;
  esac
}

# Endpoints to try, best first.
wireless_candidates() {
  local item
  local endpoint

  for item in $(ready_serials); do
    if is_wireless_serial "$item"; then
      printf '%s\n' "$item"
    fi
  done

  endpoint="$(cached_endpoint)"
  if [[ -n "$endpoint" ]]; then
    printf '%s\n' "$endpoint"
  fi

  if [[ -n "$ADB_CONNECT" ]]; then
    printf '%s\n' "$ADB_CONNECT"
  fi

  endpoint="$(mdns_endpoint '_adb-tls-connect._tcp')"
  if [[ -n "$endpoint" ]]; then
    printf '%s\n' "$endpoint"
  fi
}

ensure_wireless() {
  local endpoint=""
  local pair_endpoint=""
  local host=""
  local item

  if [[ "$WIRELESS_MODE" == "off" ]]; then
    return 0
  fi

  # auto: only reach for Wi-Fi when nothing is connected already.
  if [[ "$WIRELESS_MODE" == "auto" ]] && [[ -n "$(ready_serials)" ]]; then
    return 0
  fi

  for item in $(offline_wireless); do
    log "Dropping stale wireless entry $item"
    "$ADB" disconnect "$item" >/dev/null 2>&1 || true
  done

  if [[ -n "$ADB_PAIR_CODE" ]]; then
    pair_endpoint="$ADB_PAIR_ENDPOINT"
    if [[ -z "$pair_endpoint" ]]; then
      pair_endpoint="$(mdns_endpoint '_adb-tls-pairing._tcp')"
    fi
    if [[ -z "$pair_endpoint" ]]; then
      log "Pairing code set, but no pairing endpoint found; pass --pair HOST:PORT CODE"
    elif ! pair_wireless "$pair_endpoint" "$ADB_PAIR_CODE"; then
      log "Pairing failed (expired code, wrong IP, or already paired)"
    else
      ADB_PAIR_CODE=""
    fi
  fi

  for endpoint in $(wireless_candidates); do
    log "Trying wireless endpoint: $endpoint"
    if try_adb_connect "$endpoint"; then
      log "Wireless adb connected: $endpoint"
      cache_endpoint "$endpoint"
      return 0
    fi
  done

  if [[ "$WIRELESS_SCAN" == "1" ]]; then
    host="$WIRELESS_HOST"
    if [[ -z "$host" ]]; then
      host="$(endpoint_host "$(cached_endpoint)")"
    fi
    if [[ -z "$host" ]]; then
      host="$(endpoint_host "$ADB_CONNECT")"
    fi
    if [[ -z "$host" ]]; then
      log "No known phone IP; set WIRELESS_HOST=192.168.x.x to enable the port probe"
    else
      log "Looking for the wireless debugging port on $host (this takes a few seconds)"
      for endpoint in $(scan_endpoints "$host"); do
        log "Trying discovered endpoint: $endpoint"
        if try_adb_connect "$endpoint"; then
          log "Wireless adb connected: $endpoint"
          cache_endpoint "$endpoint"
          return 0
        fi
      done
      log "No wireless adb port answered on $host"
    fi
  fi

  return 0
}

wait_for_any_device() {
  local deadline=$((SECONDS + ADB_WAIT_SECONDS))

  while (( SECONDS <= deadline )); do
    if [[ -n "$(ready_serials)" ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# Resolves the real target into DEVICE_SERIAL (ip:port for WLAN).
select_device() {
  local cands=""
  local count=0
  local c=""

  if ! wait_for_any_device; then
    log "adb devices:"
    device_table | tee -a "$LOG_FILE" || true
    explain_missing_device "$WANT_SERIAL"
    alert_connection_failure "未发现可用设备（无线调试可能已关闭）"
    fail "no authorized Android device detected; check WLAN debugging, pairing, or set ADB_CONNECT"
  fi

  cands="$(ready_serials)"

  if [[ -n "$WANT_SERIAL" ]]; then
    for c in $cands; do
      if [[ "$c" == "$WANT_SERIAL" ]] || [[ "$c" == *"$WANT_SERIAL"* ]]; then
        DEVICE_SERIAL="$c"
        return 0
      fi
    done

    for c in $cands; do
      if is_wireless_serial "$c" && [[ "$(device_serialno "$c")" == *"$WANT_SERIAL"* ]]; then
        log "Matched wireless endpoint $c to serial $WANT_SERIAL via ro.serialno"
        DEVICE_SERIAL="$c"
        return 0
      fi
    done

    log "adb devices:"
    device_table | tee -a "$LOG_FILE" || true
    alert_connection_failure "配置的设备 $WANT_SERIAL 未连接"
    fail "configured device $WANT_SERIAL is not connected or not authorized"
  fi

  count="$(line_count "$cands")"
  if (( count > 1 )); then
    if [[ "$WIRELESS_MODE" == "force" ]]; then
      for c in $cands; do
        if is_wireless_serial "$c"; then
          DEVICE_SERIAL="$c"
          return 0
        fi
      done
    fi
    log "adb devices:"
    device_table | tee -a "$LOG_FILE" || true
    fail "multiple devices detected; set DEVICE_SERIAL to the target serial"
  fi

  DEVICE_SERIAL="$(printf '%s' "$cands" | sed -n '1p')"
}

# Reconnects when Wi-Fi debugging drops mid-run.
run_adb_checked() {
  local attempt=0

  for (( attempt = 1; attempt <= 3; attempt++ )); do
    if has_line "$(ready_serials)" "$DEVICE_SERIAL"; then
      run_adb "$@"
      return $?
    fi
    log "Device $DEVICE_SERIAL not ready (attempt $attempt), reconnecting"
    DEVICE_SERIAL=""
    ensure_wireless >/dev/null 2>&1 || true
    select_device >/dev/null 2>&1 || true
    sleep 1
  done

  alert_connection_failure "运行中设备掉线"
  fail "device disappeared while running adb command"
}

# ---------- flow helpers ----------

apply_random_delay() {
  local min="$RANDOM_DELAY_MIN_SECONDS"
  local max="$RANDOM_DELAY_MAX_SECONDS"
  local delay=0

  if ! [[ "$min" =~ ^[0-9]+$ && "$max" =~ ^[0-9]+$ ]]; then
    fail "RANDOM_DELAY_MIN_SECONDS and RANDOM_DELAY_MAX_SECONDS must be non-negative integers"
  fi

  if (( max < min )); then
    fail "RANDOM_DELAY_MAX_SECONDS must be greater than or equal to RANDOM_DELAY_MIN_SECONDS"
  fi

  if (( max == 0 )); then
    return 0
  fi

  delay=$(( min + RANDOM % (max - min + 1) ))
  log "Random delay selected: ${delay}s"
  sleep "$delay"
}

notify_desktop() {
  local title="$1"
  local text="$2"

  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display notification \"$text\" with title \"$title\"" >/dev/null 2>&1 || true
  fi
}

notify_user() {
  log "$REMINDER_TEXT"
  notify_desktop "$REMINDER_TITLE" "$REMINDER_TEXT"
}

# Pings a Feishu custom-bot webhook a few times when the phone is unreachable,
# so a missed check-in does not fail silently.
alert_connection_failure() {
  local reason="$1"
  local payload=""
  local i=0

  if [[ "$SUPPRESS_DESKTOP_ALERT" != "1" ]]; then
    notify_desktop "手机未连接" "$reason"
  fi

  if [[ -z "$FAIL_ALERT_WEBHOOK" ]]; then
    log "No FAIL_ALERT_WEBHOOK configured; skipping Feishu alert"
    return 0
  fi

  if ! command -v curl >/dev/null 2>&1; then
    log "curl not found; skipping Feishu alert"
    return 0
  fi

  if ! [[ "$FAIL_ALERT_COUNT" =~ ^[0-9]+$ ]] || (( FAIL_ALERT_COUNT < 1 )); then
    log "FAIL_ALERT_COUNT must be a positive integer; skipping Feishu alert"
    return 0
  fi

  if [[ "$FAIL_ALERT_COOLDOWN_SECONDS" =~ ^[0-9]+$ ]] && (( FAIL_ALERT_COOLDOWN_SECONDS > 0 )) && [[ -f "$FAIL_ALERT_STATE" ]]; then
    last_alert="$(cat "$FAIL_ALERT_STATE" 2>/dev/null || echo 0)"
    if [[ "$last_alert" =~ ^[0-9]+$ ]] && (( $(date +%s) - last_alert < FAIL_ALERT_COOLDOWN_SECONDS )); then
      log "Feishu alert suppressed (cooldown ${FAIL_ALERT_COOLDOWN_SECONDS}s)"
      return 0
    fi
  fi

  log "Sending $FAIL_ALERT_COUNT Feishu alert(s): $reason"

  payload=$(printf '{"msg_type":"text","content":{"text":"%s"}}' \
    "【警告】飞书打卡脚本连不上手机 $(date '+%m-%d %H:%M')：${reason}。请检查手机无线调试是否被关闭。")

  for (( i = 1; i <= FAIL_ALERT_COUNT; i++ )); do
    if curl -sS -m 10 -H 'Content-Type: application/json' -d "$payload" "$FAIL_ALERT_WEBHOOK" >/dev/null 2>&1; then
      log "Feishu alert $i/$FAIL_ALERT_COUNT sent"
    else
      log "Feishu alert $i/$FAIL_ALERT_COUNT failed"
    fi
    if (( i < FAIL_ALERT_COUNT )); then
      sleep "$FAIL_ALERT_INTERVAL_SECONDS"
    fi
  done
  mkdir -p "$(dirname "$FAIL_ALERT_STATE")" 2>/dev/null || true
  date +%s > "$FAIL_ALERT_STATE" 2>/dev/null || true
}

find_recent_task_id() {
  local package="$1"

  run_adb_checked shell dumpsys activity recents 2>/dev/null | awk -v package="$package" '
      $0 ~ "Task[{].*" package { in_task = 1 }
      in_task && match($0, /taskId=[0-9]+/) {
        print substr($0, RSTART + 7, RLENGTH - 7)
        exit
      }
    '
}

remove_recent_task() {
  local package="$1"
  local task_id=""

  task_id="$(find_recent_task_id "$package" | tr -d '\r' | sed -n '1p')"
  if [[ -z "$task_id" ]]; then
    log "No recent task found for $package"
    return 0
  fi

  log "Removing recent task $task_id for $package"
  run_adb_checked shell cmd activity stack remove "$task_id" >/dev/null 2>&1 || true
}

close_feishu_and_lock() {
  local package="$1"

  log "Waiting ${FEISHU_CLOSE_DELAY_SECONDS}s before closing $package"
  sleep "$FEISHU_CLOSE_DELAY_SECONDS"

  remove_recent_task "$package"

  log "Force-stopping $package"
  run_adb_checked shell am force-stop "$package" >/dev/null 2>&1 || true

  if [[ "$LOCK_SCREEN" != "1" ]]; then
    log "Skipping screen lock (LOCK_SCREEN=$LOCK_SCREEN)"
    return 0
  fi

  log "Locking screen"
  run_adb_checked shell input keyevent KEYCODE_SLEEP >/dev/null 2>&1 || run_adb_checked shell input keyevent 223 >/dev/null
}

explain_missing_device() {
  local serial="$1"

  if [[ "$WIRELESS_MODE" == "off" ]] && command -v system_profiler >/dev/null 2>&1 && [[ -n "$serial" ]]; then
    if system_profiler SPUSBDataType 2>/dev/null | grep -q "$serial"; then
      log "USB sees serial $serial but adb does not; re-check USB debugging authorization"
    fi
  fi

  log "WLAN checklist: phone and Mac on the same Wi-Fi; Wireless debugging ON;"
  log "  paired once; the connect port changes after every toggle, so keep"
  log "  WIRELESS_HOST set for the port probe or pass --connect HOST:PORT."
  log "  If the phone was just rebooted, Android turns the wireless debugging toggle off."
  notify_desktop "手机未连接" "无线调试可能被关掉了，请在手机上打开「开发者选项 → 无线调试」"
}

# ---------- main ----------

if [[ ! -x "$ADB" ]]; then
  fail "adb not found or not executable at $ADB"
fi

log "Starting Android wake/unlock/open Feishu flow"

apply_random_delay

WANT_SERIAL="$DEVICE_SERIAL"

"$ADB" start-server >/dev/null

ensure_wireless

select_device

log "Using device: $DEVICE_SERIAL"

if [[ "$CONNECT_ONLY" == "1" ]]; then
  log "Connect-only mode: link is up, exiting"
  exit 0
fi

screen_state="$(run_adb_checked shell dumpsys power 2>/dev/null | awk -F= '/mWakefulness=|Display Power: state=|mHoldingDisplaySuspendBlocker=|mScreenOn=/ { print }' | tr '\n' ' ')"
log "Power state: ${screen_state:-unknown}"

run_adb_checked shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || run_adb_checked shell input keyevent 224 >/dev/null
sleep 1

# Swipe up to dismiss the keyguard on devices without a secure lock, or to reveal PIN entry.
run_adb_checked shell input swipe 540 1800 540 500 300 >/dev/null 2>&1 || true
sleep 1

if [[ -n "$ANDROID_PIN" ]]; then
  log "Entering configured PIN"
  run_adb_checked shell input text "$ANDROID_PIN" >/dev/null
  run_adb_checked shell input keyevent KEYCODE_ENTER >/dev/null 2>&1 || run_adb_checked shell input keyevent 66 >/dev/null
  sleep 1
fi

if [[ -n "$FEISHU_PACKAGE" ]]; then
  package_candidates="$FEISHU_PACKAGE"
else
  package_candidates="$FEISHU_PACKAGES"
fi

for package in $package_candidates; do
  if ! run_adb_checked shell pm path "$package" >/dev/null 2>&1; then
    log "Package not installed: $package"
    continue
  fi

  log "Launching Feishu/Lark package: $package"
  if run_adb_checked shell monkey -p "$package" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; then
    log "Launch command sent successfully for $package"
    notify_user
    close_feishu_and_lock "$package"
    exit 0
  fi

  log "monkey launch failed for $package; trying cmd package launcher discovery"
  activity="$(run_adb_checked shell cmd package resolve-activity --brief "$package" 2>/dev/null | tail -n 1 | tr -d '\r')"
  if [[ "$activity" == */* ]]; then
    run_adb_checked shell am start -n "$activity" >/dev/null
    log "Activity launched: $activity"
    notify_user
    close_feishu_and_lock "$package"
    exit 0
  fi
done

fail "could not launch Feishu/Lark; set FEISHU_PACKAGE in $CONFIG_FILE if your package name is different"
