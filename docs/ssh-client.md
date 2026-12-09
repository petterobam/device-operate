# SSH 客户端工作台

“工具配置 > SSH 客户端”是本应用内置的 SSH 工作台。它把终端、主机管理、SFTP、端口转发和远端状态集成进 Electron 应用，不启动 Motty，也不依赖 Motty 的 Go 可执行文件。

## 功能范围

### 连接与主机

- 保存主机名称、地址、端口、用户名、分组、标签、主题色和跳板机。
- 认证方式支持 SSH Agent、私钥文件、密码和 keyboard-interactive。
- 从 OpenSSH 导入但没有 `IdentityFile` 的主机按 OpenSSH 行为自动尝试 `~/.ssh/id_rsa`、`~/.ssh/id_ecdsa`、`~/.ssh/id_ed25519`；只有 Agent socket 实际可连接时才尝试 Agent。
- 支持保活间隔、登录后自动执行命令和可选的终端会话日志。
- 支持从本机 `~/.ssh/config` 导入 Host，并解析 `ProxyJump` 别名到应用内跳板主机。原配置仍可在“密钥与 ~/.ssh/config”页中管理。
- 每台主机记录最近连接时间；最近连接历史最多保留 100 条。

### 终端

- xterm.js 多标签终端，默认使用 `xterm-256color`。
- 终端尺寸变化会同步到远端 PTY。
- 支持输出搜索、链接打开、复制、粘贴和清屏。
- 支持鼠标选择、`⌘C` / `⌘V`、`⌘A` 全选、标题栏复制粘贴按钮及右键剪贴板菜单。
- `Ctrl+C` 保留为远端终端中断信号；跨平台复制使用 `Ctrl+Shift+C`。
- 支持向当前连接发送已保存的命令片段。
- 终端数据通过本地 SSE 流传输，不回传任何服务器数据到外部服务。

### SFTP

- 浏览远端目录、读取文件信息、上传和下载文件。
- 新建目录、重命名、修改权限和递归删除。
- 1 MiB 以内的 UTF-8 文本可在应用内打开和保存。
- 远端没有 SFTP subsystem 时会显示明确错误，不会静默降级或启动外部工具。

### 端口转发

- 本地转发：本机监听端口，通过 SSH 连接访问远端目标。
- 远程转发：请求 SSH 服务器监听端口，并转发到本机可访问的目标。
- 动态 SOCKS5：本机 SOCKS5 代理，通过 SSH 连接发送目标请求。
- 三种规则都由应用内 SSH 连接持有，会话断开时自动停止。
- 默认监听地址为 `127.0.0.1`。用户显式修改监听地址后，应自行评估网络暴露风险。

### 远端状态

- 每 15 秒执行一次只读采集命令，显示系统版本、运行时间、负载、根文件系统与内存/交换信息。
- 采集失败会显示退出码和错误提示，不会自动安装远端软件。

## 安全边界

- 密码和私钥口令只保存在当前 SSH 会话内存中，不写入配置文件。
- 主机指纹在首次连接时显示，用户确认后写入 `~/.config/device-operate/ssh-known-hosts.json`；该文件权限为 `0600`。
- 已保存指纹发生变化时，应用拒绝继续连接，不提供自动覆盖按钮。
- 主机资料、命令片段、转发规则和最近连接保存在 `~/.config/device-operate/ssh-client.json`，权限为 `0600`。
- 会话日志默认关闭；显式开启后写入 `~/.config/device-operate/ssh-session-logs/`。日志可能包含终端输出中的敏感信息。
- 端口转发默认只绑定回环地址。远程监听还受 SSH 服务端 `AllowTcpForwarding` 和 GatewayPorts 策略限制。
- 应用不执行 Motty 进程，不导入 Motty 的配置数据库，也不使用其证书、保险库或更新机制。

## 技术实现

- `server/ssh-client.js`：SSH 连接、认证、主机密钥校验、终端流、SFTP、转发和持久化。
- `server/index.js`：本地 HTTP/SSE 路由。
- `src/SshClientWorkspace.jsx`：主机工作台、终端标签、SFTP、转发和状态界面。
- `src/ssh-client.css`：SSH 功能作用域样式。
- `@xterm/xterm`、`@xterm/addon-fit`、`@xterm/addon-search`、`@xterm/addon-web-links`：终端渲染和交互。
- `ssh2`：SSH-2 协议、PTY、SFTP 与端口转发。

## 与 Motty 的关系

本功能的产品结构参考 Motty 的主机、终端、SFTP、转发和监控组合，但代码是针对本应用的 React、Node 和 Electron 架构重新实现的。Motty 源码固定在 `refs/motty` 的 `96bb004`，只用于功能对照，`refs/` 已加入 `.gitignore`，不会进入主仓库或安装包。

Motty 使用 MIT 许可证；本应用没有复制其 Go 终端模拟器、VNC/RDP 协议栈、AI 助手、云同步或保险库代码。VNC、RDP、AI 终端助手和云同步不在本次集成范围内。

## 当前限制

- 只支持 SSH-2；不支持 Telnet、串口、Mosh、VNC 或 RDP。
- 不自带 SCP fallback；远端必须提供 SFTP subsystem 才能使用文件面板。
- 不支持 X11、Agent forwarding、ProxyCommand 或 OpenSSH 证书的完整配置语义；`ProxyJump` 当前按单跳处理，多跳列表取第一跳。
- SSH 算法与服务器策略由 `ssh2` 和目标服务器协商决定。
- 会话日志不自动脱敏；开启前应确认远端输出是否包含凭据或个人信息。
