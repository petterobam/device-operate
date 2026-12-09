#!/bin/bash
set -euo pipefail

SUPPORT_DIR="/Library/Application Support/device-operate"
DAEMON_SCRIPT="$SUPPORT_DIR/chmod-bpf.sh"
PLIST="/Library/LaunchDaemons/com.device-operate.chmodbpf.plist"
LABEL="com.device-operate.chmodbpf"

mkdir -p "$SUPPORT_DIR"
cat > "$DAEMON_SCRIPT" <<'SCRIPT'
#!/bin/bash
set -euo pipefail
CONSOLE_USER="$(/usr/bin/stat -f '%Su' /dev/console 2>/dev/null || true)"
if [[ -z "$CONSOLE_USER" || "$CONSOLE_USER" == "root" || "$CONSOLE_USER" == "loginwindow" ]]; then
  exit 0
fi
for device in /dev/bpf*; do
  [[ -e "$device" ]] || continue
  /usr/sbin/chown "$CONSOLE_USER":wheel "$device"
  /bin/chmod 0600 "$device"
done
SCRIPT
chmod 0755 "$DAEMON_SCRIPT"
chown root:wheel "$DAEMON_SCRIPT"

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$DAEMON_SCRIPT</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
chmod 0644 "$PLIST"
chown root:wheel "$PLIST"

/bin/launchctl bootout system "$PLIST" >/dev/null 2>&1 || true
/bin/launchctl bootstrap system "$PLIST"
/bin/launchctl enable "system/$LABEL" >/dev/null 2>&1 || true
/bin/launchctl kickstart -k "system/$LABEL" >/dev/null 2>&1 || true
"$DAEMON_SCRIPT"

if [[ ! -r /dev/bpf0 || ! -w /dev/bpf0 ]]; then
  echo "BPF 权限配置完成，但 /dev/bpf0 仍不可读写。" >&2
  exit 1
fi

echo "内置抓包引擎已获得当前登录用户的 BPF 访问权限。"
