# 我的macOS · Device Operate

一个窗口管理你的 Mac：实时资源监控、应用治理、存储清理、网络足迹、抓包工具与系统定时任务。

[下载 macOS 版](https://github.com/petterobam/device-operate/releases/latest) · [产品介绍页](https://petterobam.github.io/device-operate/) · [查看界面截图](#界面)

![进程管理](docs/assets/app-processes.png)

## 功能

- 实时 CPU / 内存 / Swap / 磁盘 I/O / 网络 / 温度监控与阈值告警
- 「进程管理」顶部是可折叠的资源大盘（收起后保留 CPU / 内存 / 磁盘 / 网络 / 告警摘要条），下面用「进程 / 应用」子 tab 切换：
  - **进程**：列表与树状两种视图，树状视图的父行累加全部子进程的 CPU / 内存 / 线程（小字标注自身占用与子进程数），排序同样按子树合计
  - **应用**：按应用 bundle 汇总 CPU、内存、线程数与进程数，根行可展开查看并按需终止其中的进程
- 应用清单、运行状态、资源占用、打开 / 重启 / 强停 / 卸载
- 存储分类、大文件、缓存清理与安全确认
- 按应用聚合的外联 / 入站 / 监听连接，世界地图与 Clash/Mihomo 代理透视
- LaunchAgent / LaunchDaemon / Crontab 统一管理与执行日志
- 内置 SSH 客户端工作台：多标签终端、主机分组/标签、SFTP 文件、端口转发、远程状态、会话片段与主机指纹校验
- 工具板块内置“我的剪贴板”：自动记录文字、截图、文件与富文本，支持浏览、搜索、预览、复制、多选删除和手动清理媒体
- 工具板块内置 Clash / Mihomo 配置：自动发现主配置与 Clash Verge profile，集中管理直连白名单、基础路由、YAML 预览与域名命中测试
- 真实 `~/.ssh` 管理、文件关联与应用授权
- “我的轨迹”自动记录前台应用、窗口、文件与网页，并提供轨迹、时间线、项目、逐条记录、专注、报告与标签规则
- “抓包工具”内置 libpcap 抓包 helper 与自研协议解析器，提供实时抓包、显示过滤、数据包解析、会话/端点统计、跟随流与导出
- 本地优先；网络足迹不抓取载荷，抓包工具只在用户主动开始时读取数据包，且不上传系统数据
- 「我的数据库」工作台：复用 Locus 的连接、查询、对象、历史、导入导出与受保护写入模型，支持 SQLite / PostgreSQL / MySQL / Redis
- 「我的命令」工作台：初始化 shell 历史并注入可卸载的全局 zsh 监听，按“命令 + 执行目录”统计所有终端里的最近与高频命令；支持业务分组、目录坐标、命令多选批量终端组，以及内嵌的全宽终端工作区

## 界面

| 网络足迹 | 我的应用 |
| --- | --- |
| ![网络足迹](docs/assets/app-network.png) | ![我的应用](docs/assets/app-apps.png) |

| 存储空间 | 系统定时任务 |
| --- | --- |
| ![存储空间](docs/assets/app-storage.png) | ![系统定时任务](docs/assets/app-tasks.png) |

## 我的轨迹

侧边栏的“我的轨迹”是应用内建的本机活动记录与时间分析工作区，不依赖或启动外部 Trace 应用。菜单覆盖参考应用的完整功能：

- 概览、并行轨迹、时间线、按标签、按应用、项目、逐条记录
- 专注与目标、报告、标签、规则、设置

原生采集组件通过 macOS Accessibility API 读取前台应用与当前窗口，Node 服务负责 SQLite 存储、标签规则、专注时段和分析，React 界面负责所有展示与操作。数据保存在 `~/.config/device-operate/trace.sqlite`，不会上传。首次使用需要在系统设置中授予辅助功能权限；未授权时仍可记录前台应用，但读不到窗口标题、文件路径和网页地址。

参考源码检出到 `refs/Trace` 并已加入 `.gitignore`，不会进入主仓库提交。原生采集组件随 `npm run build:native` 构建，也可单独运行 `bash scripts/build_trace_capture_helper.sh`。

## 我的命令

侧边栏的“工作台 > 我的命令”把 shell 历史、可复用命令和本地终端放在同一个工作区：

- 首次进入可安装全局 zsh 监听并导入 `~/.zsh_history`、`~/.bash_history` 或 fish history
- 全局监听通过 `~/.zshrc` 中的可卸载管理块覆盖 Terminal、Warp、iTerm 等所有交互式 zsh，不只记录应用内终端
- 统计键同时包含命令内容和执行前目录；从历史导入的旧记录通常没有可靠目录，会明确显示“目录未记录”
- 可以创建分组、保存常用命令、记录目录坐标，并从高频或最近统计中把命令收进分组
- 命令卡可一键在“我的命令”内启动终端
- 在一个命令分组里可多选命令，选择“分栏同时运行”或“每个命令一个 Tab”，批量创建并启动终端组
- 终端组直接挂在业务命令分组下；点击分组后左侧展开相关终端组，不再保留独立的“终端组”导航项
- 终端组标题栏提供“编辑”，创建后可修改名称和说明，不会重启当前会话或重跑启动命令
- 应用内终端与全局监听会自动去重，不会把同一条命令记录两次
- 终端内容支持选择复制、全选和运行态粘贴；历史预览可直接复制，激活后可输入并使用 `↑` 调用历史命令
- “运行到终端”会复用同业务分组中已有的活动终端；只有没有活动会话时才创建新的终端组
- 终端会话具备自动恢复：shell 退出后保持同一窗格和历史，自动恢复最后目录；连续失败时可手动“唤醒终端”，且不会重跑启动命令

数据保存在 `~/.config/device-operate/my-commands/`，只存在本机，不上传。详细说明见 [`docs/my-commands.md`](docs/my-commands.md)。

## 我的剪贴板

侧边栏的“工具 > 我的剪贴板”会持续监听 macOS 粘贴板：

- 文字直接保存到本地索引，支持全文搜索、预览和一键复制
- 截图、PDF、RTF、HTML 等非文字内容保存到 `~/.config/device-operate/clipboard/media/`，历史记录保留路径关联
- 复制文件时记录原文件路径，可在 Finder 中定位或在默认应用中打开
- 可暂停监听、捕获当前剪贴板、多选删除，或单独清除媒体而保留文字历史
- 所有数据只保存在本机，不会上传

原生采集 helper 随 `npm run build:native` 构建，源码位于 `native/clipboard-history/main.swift`。应用监听开启后每 0.45 秒检查一次 macOS 粘贴板变化；重复内容只在离开最新记录后再次复制时重新记录。

## Clash / Mihomo 配置

侧边栏的“工具配置 > Clash / Mihomo”用于在本机维护 Clash 配置，不读取或上传订阅内容：

- 自动发现运行中的配置、`~/.config/mihomo/config.yaml`、`~/.config/clash/config.yaml` 与 Clash Verge profile
- 编辑混合端口、模式、日志等级、控制接口、局域网、IPv6、DNS 与 TUN 开关
- 集中维护 `DIRECT` 白名单，支持域名、域名后缀、关键字、IPv4 / IPv6 CIDR、进程与端口规则
- 右侧实时预览可管理字段的 YAML，并输入域名模拟最终命中的规则与出口策略
- 保存时只合并可管理字段，代理节点、策略组和其他配置原样保留；写入前生成 `.device-operate.bak` 备份
- 代理密钥、节点和订阅内容不会返回给前端预览；保存后重启 Clash / Mihomo 生效

## SSH 客户端工作台

侧边栏的“工具配置 > SSH 客户端”把 SSH 连接、文件传输和转发放进了应用本身，不启动也不依赖单独的 SSH 客户端：

![SSH 客户端工作台](docs/assets/ssh-client.png)

- 多标签交互终端，支持终端尺寸同步、`⌘C` / `⌘V` 复制粘贴、右键剪贴板菜单、输出搜索、清屏、链接打开与命令片段
- 主机分组、标签、主题色、跳板机、保活、登录后自动命令和可选会话日志
- 私钥、SSH Agent、密码与 keyboard-interactive；密码和私钥口令只在本次连接内存中使用
- 首次连接确认 SHA-256 主机指纹，保存到应用自己的 `known_hosts`；指纹变化时拒绝自动覆盖
- SFTP 目录浏览、上传、下载、重命名、权限修改、递归删除与 1 MiB 内文本文件编辑
- 本地、远程和 SOCKS5 动态端口转发，默认仅监听回环地址
- 远端系统、负载、磁盘与内存状态简报
- 可从 `~/.ssh/config` 导入现有 Host，同时保留原有 Key 与配置管理页

实现使用应用内 Node 服务、`ssh2` 协议库和 xterm.js，不包含 Motty 的 Go 可执行文件或运行时依赖。功能模型参考并重新实现自 [Motty](https://github.com/t8y2/motty)（MIT），参考源码固定检出在 `refs/motty` 并已加入 `.gitignore`。详细边界见 [`docs/ssh-client.md`](docs/ssh-client.md)。

## 安装

1. 从 [Releases](https://github.com/petterobam/device-operate/releases/latest) 下载 `My-macOS-0.2.0-arm64.dmg`
2. 打开 DMG，把「我的macOS」拖入「应用程序」
3. 首次打开：已完成 Developer ID 签名与 Apple 公证，无需绕过 Gatekeeper
4. 按需授予完全磁盘访问 / 自动化权限，以启用应用授权、登录项等完整能力

要求：macOS 13+，Apple Silicon（arm64）；“我的轨迹”的窗口级采集需要 macOS 14+ 与辅助功能权限。

---

# Device Operate

Local tools for operating the connected Android phone and monitoring macOS scheduled tasks.

## Feishu Android Command

Install the global command:

```bash
scripts/install_global_command.sh
```

Run the Feishu automation:

```bash
open-feishu-android
```

Run immediately without the configured random delay:

```bash
open-feishu-android --no-random
```

Other useful overrides:

```bash
open-feishu-android --close-delay 30
open-feishu-android --random-delay-min 0 --random-delay-max 1800
```

Local config lives at:

```bash
~/.config/device-operate/open-feishu.env
```

## Scheduled Task Monitor

Build, install, replace the existing `我的macOS.app` in `/Applications`, and launch it:

```bash
./install_app.sh
```

Start the local app:

```bash
npm run dev
```

Open:

```text
http://127.0.0.1:5173/
```

The app can:

- show native APFS capacity, available space, disk format, media type, and scanned storage categories
- surface cleanup targets for user caches, logs, Xcode data, device backups, old downloads, and Trash
- find large files with macOS Spotlight and rank large directories by measured or known minimum usage
- preview large files and directory contents, reveal them in Finder, and move individual items to Trash
- open the built-in macOS Storage settings for the complete system-managed category view
- list and search applications from the standard macOS application directories
- list macOS login items, add installed applications, and remove login items without uninstalling the app
- catalog application privacy permissions, read per-app TCC decisions when Full Disk Access is available, open the matching System Settings pane, and reset individual authorization records
- analyze applications by category, opening frequency, last use, 30-day usage time, and 90-day crash history
- group applications into high-frequency, review, removal, observation, and protected-system recommendations with explicit reasons
- show running application process counts, memory usage, and elapsed time
- open, force-stop, and restart applications
- uninstall non-system applications by moving them to the Trash
- initialize, inspect, copy, and regenerate local SSH keys without exposing private key contents until an explicit copy action
- parse and manage `~/.ssh/config` Host entries while preserving unrelated comments and directives
- group common file types by their current default application
- search file associations and change their macOS default application
- monitor per-application outbound and accepted inbound network connections, attribute public IPs to countries/regions, and visualize them on a local world map
- restore proxied destinations through a local Clash/Mihomo control socket when available, without capturing payloads
- list user and system LaunchAgent / LaunchDaemon tasks
- list user crontab tasks
- detect active Launchd and Cron executions, including PID and elapsed time (Cron uses exact command and cron-ancestor matching)
- show task details and output logs
- manually add user LaunchAgent tasks
- manually append user crontab tasks
- run a listed task immediately

The API runs on:

```text
http://127.0.0.1:4177/
```

Implementation scope and macOS permission boundaries are documented in [`docs/macos-application-management.md`](docs/macos-application-management.md).

## Agent Conversation, Alerts, System Info, Network and Backup

The app now covers five additional workstreams beyond process, storage,
application, SSH and task management.

### Agent conversation

- New **Agent 管理 > 对话** page: ask in plain language, the agent calls local
  tools and answers with the real values it read.
- The same tool catalog powers the page, the HTTP `/api/agent/tools` surface and
  the Claude Agent SDK harness. Tools are graded `read`, `write` and
  `destructive`; write and destructive tools only run after the matching
  permission level is selected in the chat header (stored in
  `~/.config/device-operate/agent.json`).
- When the Claude CLI/SDK is unavailable or its login expired, the server probes
  credentials (cached 30s), falls back to a deterministic local rules engine, and
  trips a 5 minute circuit breaker so a turn never blocks for minutes.

### Alerts, history and notifications

- Background sampler (30s) appends metrics to
  `~/.config/device-operate/metrics-history.jsonl` and evaluates five threshold
  rules: sustained CPU, memory pressure, swap usage, disk usage and CPU
  temperature.
- Fired alerts are delivered through macOS Notification Center (Electron
  `Notification` in the packaged app, `osascript` when only the API runs).
- **进程管理** shows an "告警与历史趋势" panel with active alerts, per-metric
  min/avg/max, sparklines, the rule list and "立即采样"/"测试通知" buttons. The
  panel lives in the collapsible 大盘: tall windows open it expanded, short
  windows open it collapsed into a one-line CPU / memory / disk / network /
  alert strip so the 进程 / 应用 list below keeps its height.
- 进程/应用汇总行由 `src/process-rows.js` 计算（`node --test` 覆盖，见
  `test/process-rows.test.js`）。
- Electron now keeps a menu bar tray item showing `CPU% · 内存%`, active alerts
  and quick actions (open window, open monitor directory, quit).

### Battery, power, sleep log and software updates

- **系统信息 > 电池与电源**: charge, charging state, health percentage,
  condition, cycle count, serial number plus battery/AC power policy
  (`system_profiler SPPowerDataType`).
- **系统信息 > 睡眠唤醒**:最近 sleep/DarkWake/Wake events with reason, charge
  and duration, parsed from `pmset -g log`.
- **系统信息 > 软件更新**: current macOS version, available updates with sizes
  and restart requirements, auto-update preferences, plus a shortcut into
  System Settings. Results are cached for 30 minutes.

### Network diagnostics

- **系统信息 > 网络诊断**: ping with latency/loss statistics, traceroute hops,
  DNS lookups, TCP port checks, local listening ports with loopback/exposed
  classification, proxy configuration per network service and a Cloudflare
  download speed test.
- Every target is validated (`normalizeHost` / `normalizePort`) before it is
  passed to a command, so arbitrary input cannot reach the shell.

### Backup, config export and uninstall leftovers

- **系统信息 > 备份与导出**: Time Machine destinations, recent backups, session
  progress, APFS local snapshots (with per-snapshot delete) and configuration
  export/import covering task metadata, Agent permissions, the Feishu automation
  env file and `~/.ssh/config`. Credential-looking lines are redacted on export.
- **系统信息 > 卸载残留**: scans `~/Library` for reverse-DNS containers that no
  installed application claims (verified with Spotlight), reports their size and
  moves selected leftovers to the Trash. Removal is restricted to `~/Library`.

Verification for these features: `npm test` (96 tests), `npm run build`, and live
API checks against the local machine for every new endpoint.

## AI 对话（Pi 运行时）与手动 AI 配置

对话不再由 shell 出去的 harness 承担，而是嵌在本地服务里的 Pi 运行时：

```text
我的macOS（Electron 主进程 + 本地 Express 服务）
  └─ Pi 运行时（进程内嵌入 pi-agent-core）
       ├─ pi-ai      → 提供方抽象、凭证解析、token/成本统计
       ├─ tools      → fs / search / bash + 本机运维工具（按风险分级 + 权限确认）
       └─ HTTP       → /api/agent/chat 等接口把工具调用与结果推给界面
```

### 组成

- `server/agent/pi-runtime.js` —— pi-agent-core 的 `Agent` 循环 + pi-ai 的 `streamSimple` 作为 `streamFn`；
  工具桥把本仓库的工具目录（含 fs/搜索/bash）转成 pi 的 `AgentTool`；`beforeToolCall` 执行权限闸门；
  `message_end` 事件里累计 `usage`，并用 pi-ai 的价格表结算成本。
- `server/agent/ai-config.js` —— `~/.config/device-operate/ai.json`（权限 0600）。既是界面写入的配置，
  也是 pi-ai 的 `CredentialStore`（`read`/`list`/`modify`/`delete`）；支持环境变量兜底
  （`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GROQ_API_KEY` 等），环境变量不会被写回文件。
- `server/agent/ai-usage.js` —— `~/.config/device-operate/ai-usage.jsonl`，记录每轮 token 与成本，聚合成
  总量与按模型分组。
- `server/agent/system-tools.js` —— `read_file` / `list_directory` / `search_files` / `write_file` /
  `run_command`。路径必须在用户主目录或临时目录内，凭据类文件（`ai.json`、`~/.ssh/id_*`、钥匙串、
  `.aws/credentials`）一律拒绝；危险命令（`sudo`、`mkfs`、`rm -rf /`、`dd if=`、`curl | sh` 等）在执行前拦截。

### 手动配置菜单

`Agent 管理 > AI 配置`：

- 提供方列表来自 pi-ai 目录（约 41 个提供方、1600+ 模型），选中后按需拉取该提供方的模型列表。
- 填写 API Key 与可选 Base URL（自建或代理网关，会覆盖模型自带的 baseUrl）。
- 选择默认模型与思考等级；`检查凭证` 做离线校验，`实测连通` 会发送一次极小的真实请求。
- 展示累计 token 与成本；界面上只显示掩码，例如 `sk-ant…7890`。

对话页会显示当前运行时（`Pi · <模型>` 或 `Pi 未配置 · 本地规则`），并在每轮回答后附带 token 与成本。
未配置任何提供方时，对话自动降级为本地规则引擎，并在界面提示去 AI 配置。

### 任务备注也走 Pi

`generate-task-remark` 现在优先调用 Pi 的 `complete()`（无工具的 one-shot 补全）：读入内置 skill 与任务详情，
要求模型只输出 JSON，再解析成 alias/note/tags。未配置模型时回落到 Claude harness / 本地规则，并在
`warning` 里说明原因；该轮同样计入 token 与成本。

### 自定义提供方

AI 配置页可直接添加任意 OpenAI 兼容网关：填 ID、显示名、Base URL、Key、协议
（`openai-completions` / `openai-responses` / `anthropic-messages`）与模型 ID 列表。运行时会复用对应
内置提供方的传输实现，并把模型对象上的 `baseUrl` 指向网关。

### 接口

```text
GET    /api/ai/status                运行时状态 + 用量摘要
GET    /api/ai/providers             提供方与凭证状态（不含模型明细）
GET    /api/ai/models?provider=id    指定提供方的模型目录
GET    /api/ai/config                脱敏后的配置快照
PUT    /api/ai/config/provider/:id   写入 API Key / Base URL
DELETE /api/ai/config/provider/:id   清除凭证
PUT    /api/ai/config/custom         自定义 OpenAI 兼容提供方
PUT    /api/ai/config/default        设置默认提供方、模型、思考等级
POST   /api/ai/test                  凭证校验（live=true 时发一次真实请求）
GET    /api/ai/usage                 token 与成本聚合
POST   /api/agent/chat               对话（Pi 运行时；未配置时降级本地规则）
POST   /api/agent/chat/stream        流式对话（SSE）
DELETE /api/agent/chat/:sessionId    重置会话
```

## Network Footprint Monitor

See [docs/network-monitor.md](docs/network-monitor.md) for architecture, privacy boundaries, API routes and the follow-up roadmap.
