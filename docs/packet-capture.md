# 抓包工具（内置引擎）

“抓包工具”不再启动、检测或依赖 Wireshark、tshark、dumpcap、tcpdump。Wireshark 只作为菜单与功能组织参考；实际采集、协议解析、显示过滤、统计、跟随流和导出都在本应用内完成。

## 组成

```text
Electron / React 工作台
  ├─ packet-capture（内置 macOS helper，只负责 libpcap/BPF 边界）
  │    ├─ interfaces
  │    ├─ capture
  │    ├─ read（pcap / pcapng）
  │    └─ merge
  ├─ server/packet-dissector.js（Ethernet / IP / TCP / UDP / DNS / HTTP / TLS / ARP / DHCP / ICMP …）
  ├─ server/packet-filter.js（受限、可解释的显示过滤器）
  └─ server/packet-capture.js（会话、统计、流跟随、导出和 API）
```

### 为什么仍使用 libpcap

macOS 的实时抓包必须经过 BPF。`libpcap` 是 macOS 自带的系统抓包接口，也是 `tcpdump` 的底层库；它不是 Wireshark 应用，不包含 Wireshark 的协议解析器或 GUI。本应用只使用它做三件事：

1. 枚举网络接口；
2. 编译 BPF 捕获过滤器并写入 pcap；
3. 迭代读取 pcap/pcapng 容器。

协议解析、会话编号、显示过滤器、统计和导出均由本应用的 JavaScript 代码完成。

## 参考源码

Wireshark 源码检出于：

```text
refs/wireshark
origin: git@github.com:wireshark/wireshark.git
```

本次菜单参考 `ui/qt/wireshark_main_window.ui` 的一级结构：

```text
File / Edit / View / Go / Capture / Analyze / Statistics / Telephony / Wireless / Tools / Help
```

`shared/packet-capture-menus.js` 保存菜单契约。源码目录已在 `.gitignore` 中，不会进入主仓库；运行时不会读取或加载 Wireshark 源码/二进制。

## 已实现能力

- 接口发现：内置 helper 通过 libpcap 枚举接口
- 实时抓包：接口、BPF 捕获过滤器、时长、最大包数、开始/停止/重启
- 打开本地 `.pcap` / `.pcapng` / `.cap` / `.erf` / `.snoop`，支持本机文件选择和上传导入
- 数据包列表：时间、源/目的、协议、长度、Info、TCP/UDP 流号
- 显示过滤器兼容子集：`tcp.port == 443` / `eq 443`、`ip.addr == 1.1.1.1`、`http.request`、`dns.qry.name contains ...`、`tls.handshake.type == 1`、布尔 `and/or/not`、`&&/||/!` 和括号
- 数据包详情树、十六进制字节和抓包截断提示
- 协议解析：Ethernet / VLAN / IPv4 / IPv6 / TCP / UDP / ICMP / ARP / DNS / mDNS / DHCP / HTTP / TLS ClientHello / SSH / QUIC 基础识别
- 统计：文件属性、协议层级、会话、端点、包长分布、I/O 图、协议分布、Expert Information、DNS/HTTP/TLS 树、RTP/VoIP、WLAN/UDP multicast 基础项
- TCP / UDP 流重组：按序列号合并分段、去重重传、报告缺口和重传片段
- 跟随 TCP / UDP / TLS 流，支持 ASCII / Hex / Raw
- 从重组后的 TCP 流解析 HTTP Content-Length / chunked 响应并导出对象
- 导出 CSV / JSON / PDML / PSML / 文本 / pcap，合并抓包文件
- 最近文件、Finder 定位、内置抓包权限安装入口

部分参考菜单中的深层功能已保留入口，但内置解析器仍会明确提示“尚未实现这一细分功能”，不会伪装成已完成。例如协议着色规则、Lua 插件、完整 TCP 流图形和所有厂商私有协议统计。

## BPF 权限

实时抓包需要当前登录用户能够访问 `/dev/bpf*`。首次使用时，界面会显示“启用内置抓包权限”：

1. 点击后由 macOS 管理授权弹窗确认；
2. 应用安装自己的 `com.device-operate.chmodbpf` LaunchDaemon；
3. 该 daemon 只把 BPF 设备权限授予当前控制台用户，不安装 Wireshark；
4. 之后回到抓包工具即可开始实时采集。

打开和分析已有 pcap 文件不需要 BPF 权限。

## API

```text
GET    /api/packet-capture/status
GET    /api/packet-capture/interfaces
POST   /api/packet-capture/choose-file
POST   /api/packet-capture/open
POST   /api/packet-capture/upload
POST   /api/packet-capture/read
GET    /api/packet-capture/packet/:number
POST   /api/packet-capture/start
POST   /api/packet-capture/stop
POST   /api/packet-capture/analyze
POST   /api/packet-capture/follow
POST   /api/packet-capture/export
POST   /api/packet-capture/objects
POST   /api/packet-capture/bytes
POST   /api/packet-capture/save-as
POST   /api/packet-capture/merge
POST   /api/packet-capture/install-bpf
POST   /api/packet-capture/reveal
POST   /api/packet-capture/help
PATCH  /api/packet-capture/preferences
POST   /api/packet-capture/close
```

配置和抓包文件位于：

```text
~/.config/device-operate/packet-capture.json
~/.config/device-operate/captures/
```

## 安全边界

- 抓包文件、过滤器和命令行参数都通过参数数组传入，不经过 shell。
- 显示过滤器由受限解析器执行，不运行任意 JavaScript。
- 上传限制 250 MiB，单个文件分析上限 4 GiB，单次扫描最多 50,000 个数据包，单页最多 2,000 个。
- BPF 权限辅助程序只修改 `/dev/bpf*` 的设备所有权和权限，不修改防火墙、网络配置或用户密码。
- 不读取 HTTPS 解密密钥，不绕过 TLS；HTTP 对象导出只处理明文 HTTP 载荷。
