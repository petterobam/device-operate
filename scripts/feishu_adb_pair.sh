#!/usr/bin/env bash
set -euo pipefail

ADB="${ADB:-$HOME/Library/Android/sdk/platform-tools/adb}"
CONFIG_DIR="${CONFIG_DIR:-$HOME/.config/device-operate}"
CONFIG_FILE="${CONFIG_FILE:-$CONFIG_DIR/open-feishu.env}"
KEEPALIVE_FILE="${KEEPALIVE_FILE:-$CONFIG_DIR/wireless-keepalive.env}"
CACHE_FILE="${CACHE_FILE:-$CONFIG_DIR/wireless-endpoint}"

usage() {
  cat <<EOF
Usage: $(basename "$0") <配对码>

在手机「开发者选项 → 无线调试 → 使用配对码配对设备」页面显示的配对码，
直接传进来即可：

  $(basename "$0") 123456

脚本会自动完成：
  1. 通过 mDNS 找到手机当前的配对端口和连接端口
  2. adb pair
  3. adb connect
  4. 更新 WIRELESS_HOST 与端点缓存
  5. 校验 ro.serialno

前提：手机和这台 Mac 连在同一个 Wi-Fi 上。
EOF
}

log() {
  printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"
}

mdns_instance() {
  local stype="$1"
  local tmp pid
  tmp="$(mktemp -t adbpair.XXXXXX)"
  script -q /dev/null dns-sd -B "$stype" > "$tmp" 2>&1 &
  pid=$!
  sleep 4
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  tr -d '\r' < "$tmp" | awk '/Add/ && /adb-/ {print $NF}' | tail -n 1
  rm -f "$tmp"
}

mdns_host_port() {
  local instance="$1"
  local stype="$2"
  local tmp pid line host port ip

  tmp="$(mktemp -t adbpair.XXXXXX)"
  script -q /dev/null dns-sd -L "$instance" "$stype" > "$tmp" 2>&1 &
  pid=$!
  sleep 5
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true

  line="$(tr -d '\r' < "$tmp" | grep 'can be reached at' | tail -n 1)"
  rm -f "$tmp"
  [[ -z "$line" ]] && return 0

  host="$(printf '%s' "$line" | sed -n 's/.*can be reached at \(.*\)\.:\([0-9][0-9]*\).*/\1/p')"
  port="$(printf '%s' "$line" | sed -n 's/.*can be reached at .*:\([0-9][0-9]*\).*/\1/p')"
  [[ -z "$port" ]] && return 0

  ip="$(dscacheutil -q host -a name "$host" 2>/dev/null | awk '/ip_address/ {print $2; exit}')"
  if [[ -z "$ip" ]]; then
    ip="$(dscacheutil -q host -a name "$host.local" 2>/dev/null | awk '/ip_address/ {print $2; exit}')"
  fi
  if [[ -z "$ip" ]]; then
    ip="$(grep -h '^WIRELESS_HOST=' "$CONFIG_FILE" "$KEEPALIVE_FILE" 2>/dev/null \
      | sed 's/^WIRELESS_HOST=//; s/"//g' | head -n 1)"
  fi
  [[ -z "$ip" ]] && return 0

  printf '%s %s\n' "$ip" "$port"
}

scan_connect_port() {
  local ip="$1"
  command -v python3 >/dev/null 2>&1 || return 0
  python3 - "$ip" <<'PY' 2>/dev/null || true
import asyncio, sys
host = sys.argv[1]
sem = asyncio.Semaphore(600)
found = []

async def probe(port):
    async with sem:
        try:
            _, w = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=0.4)
            found.append(port)
            w.close()
        except Exception:
            pass

async def main():
    await asyncio.gather(*(probe(p) for p in range(32768, 61000)))

asyncio.run(main())
for port in sorted(found):
    print(port)
PY
}

update_configs() {
  local ip="$1" endpoint="$2"
  printf '%s\n' "$endpoint" > "$CACHE_FILE"

  local f
  for f in "$CONFIG_FILE" "$KEEPALIVE_FILE"; do
    [[ -f "$f" ]] || continue
    if grep -q '^WIRELESS_HOST=' "$f"; then
      sed -i '' "s|^WIRELESS_HOST=.*|WIRELESS_HOST=$ip|" "$f"
    else
      printf '\nWIRELESS_HOST=%s\n' "$ip" >> "$f"
    fi
  done
}

main() {
  if [[ $# -lt 1 || "$1" == "--help" || "$1" == "-h" ]]; then
    usage
    [[ $# -ge 1 ]] && exit 0
    exit 2
  fi

  local code="$1"

  if [[ ! "$code" =~ ^[0-9]{6}$ ]]; then
    echo "配对码应该是 6 位数字，收到的是: $code" >&2
    exit 2
  fi

  if [[ ! -x "$ADB" ]]; then
    echo "找不到 adb: $ADB" >&2
    exit 1
  fi

  "$ADB" start-server >/dev/null

  log "查找手机的配对服务…"
  local instance pairing_ip pairing_port
  instance="$(mdns_instance _adb-tls-pairing._tcp)"
  if [[ -z "$instance" ]]; then
    echo "没找到配对服务。请确认：" >&2
    echo "  1) 手机和 Mac 连的是同一个 Wi-Fi" >&2
    echo "  2) 手机上的「使用配对码配对设备」弹窗还开着（关掉就失效了）" >&2
    exit 1
  fi

  read -r pairing_ip pairing_port <<< "$(mdns_host_port "$instance" _adb-tls-pairing._tcp)"
  if [[ -z "${pairing_ip:-}" || -z "${pairing_port:-}" ]]; then
    echo "找到了配对服务但解析不出 IP/端口，请重试一次。" >&2
    exit 1
  fi

  log "配对端点: $pairing_ip:$pairing_port"
  if ! "$ADB" pair "$pairing_ip:$pairing_port" "$code"; then
    echo "配对失败：配对码过期、弹窗已关，或者手机和 Mac 不在同一网段。" >&2
    exit 1
  fi

  log "查找连接端口…"
  local connect_instance connect_ip connect_port
  connect_instance="$(mdns_instance _adb-tls-connect._tcp)"
  if [[ -n "$connect_instance" ]]; then
    read -r connect_ip connect_port <<< "$(mdns_host_port "$connect_instance" _adb-tls-connect._tcp)"
  fi

  if [[ -z "${connect_port:-}" ]]; then
    log "mDNS 没给出连接端口，扫描手机端口（约 30 秒）…"
    connect_ip="$pairing_ip"
    connect_port="$(scan_connect_port "$connect_ip" | tail -n 1)"
  fi

  if [[ -z "${connect_port:-}" ]]; then
    echo "配对成功，但没找到 adb 连接端口。请在手机上确认无线调试已打开。" >&2
    exit 1
  fi

  log "连接 $connect_ip:$connect_port"
  "$ADB" connect "$connect_ip:$connect_port"

  local serial
  serial="$("$ADB" -s "$connect_ip:$connect_port" shell getprop ro.serialno 2>/dev/null | tr -d '\r\n')"

  update_configs "$connect_ip" "$connect_ip:$connect_port"

  echo
  echo "✅ 完成"
  echo "   端点      $connect_ip:$connect_port"
  echo "   序列号    ${serial:-未知}"
  echo "   已更新    $CACHE_FILE"
  echo "   WIRELESS_HOST = $connect_ip"
}

main "$@"
