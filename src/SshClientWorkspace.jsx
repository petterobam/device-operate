import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardPaste,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  File,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  KeyRound,
  Laptop,
  LoaderCircle,
  Network,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings2,
  ShieldCheck,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  User,
  Wifi,
  X
} from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import "./ssh-client.css";
import {
  readClipboardText,
  resolveTerminalClipboardAction,
  terminalClipboardShortcutLabel,
  writeClipboardText
} from "./terminal-clipboard.js";
import TerminalClipboardMenu from "./TerminalClipboardMenu.jsx";

const EMPTY_STATE = {
  profiles: [],
  snippets: [],
  forwards: [],
  history: [],
  sessions: [],
  knownHostCount: 0,
  preferences: {},
  dataPath: "",
  logDirectory: ""
};

const AUTH_LABELS = {
  auto: "自动（Agent / 密钥）",
  agent: "SSH Agent",
  key: "私钥文件",
  password: "密码 / 键盘交互"
};

const FORWARD_LABELS = {
  local: "本地转发",
  remote: "远程转发",
  dynamic: "动态 SOCKS5"
};

const GROUP_COLORS = ["#2f7e68", "#4f6f9e", "#9a6a35", "#8a5377", "#527a3f", "#7a5d9c"];

async function requestJson(method, url, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(url, options);
  const body = await response.json();
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

const clientApi = {
  get: (url) => requestJson("GET", url),
  post: (url, payload = {}) => requestJson("POST", url, payload),
  patch: (url, payload = {}) => requestJson("PATCH", url, payload),
  delete: (url, payload) => requestJson("DELETE", url, payload)
};

function joinRemote(base, name) {
  const left = String(base || ".").replace(/\/+$/, "");
  if (!left || left === ".") return name;
  return `${left}/${name}`;
}

function parentRemote(value) {
  const source = String(value || ".").replace(/\/+$/, "");
  if (!source || source === "." || source === "/") return ".";
  const index = source.lastIndexOf("/");
  if (index <= 0) return "/";
  return source.slice(0, index);
}

function formatBytes(value) {
  const number = Number(value || 0);
  if (!number) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(number) / Math.log(1024)));
  return `${(number / 1024 ** index).toFixed(index === 0 || number / 1024 ** index >= 100 ? 0 : 1)} ${units[index]}`;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function decodeBase64(value) {
  const binary = atob(value || "");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function groupProfiles(profiles) {
  const groups = new Map();
  for (const profile of profiles) {
    const name = profile.group || "默认";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(profile);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function statusLabel(status) {
  return ({ connecting: "连接中", authenticating: "认证中", connected: "已连接", closed: "已断开", error: "连接失败" })[status] || status;
}

function SshHostAvatar({ profile, small = false }) {
  return (
    <span className={`sshHostAvatar ${small ? "isSmall" : ""}`} style={{ "--host-color": profile.color || "#2f7e68" }}>
      <Server size={small ? 15 : 18} />
    </span>
  );
}

function HostEditorModal({ profile, profiles, onClose, onSaved }) {
  const editing = Boolean(profile?.id);
  const [form, setForm] = useState(() => ({
    id: profile?.id || "",
    name: profile?.name || "",
    host: profile?.host || "",
    port: profile?.port || 22,
    username: profile?.username || "",
    group: profile?.group || "默认",
    color: profile?.color || "#3d8b73",
    tags: (profile?.tags || []).join(", "),
    authMethod: profile?.authMethod || "auto",
    privateKeyPath: profile?.privateKeyPath || "",
    jumpProfileId: profile?.jumpProfileId || "",
    startupCommand: profile?.startupCommand || "",
    keepaliveSeconds: profile?.keepaliveSeconds ?? 20,
    sessionLog: Boolean(profile?.sessionLog)
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function setField(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const payload = {
      ...form,
      port: Number(form.port),
      keepaliveSeconds: Number(form.keepaliveSeconds),
      tags: form.tags.split(",").map((item) => item.trim()).filter(Boolean)
    };
    try {
      const saved = editing
        ? await clientApi.patch(`/api/ssh-client/profiles/${encodeURIComponent(profile.id)}`, payload)
        : await clientApi.post("/api/ssh-client/profiles", payload);
      onSaved(saved, editing);
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sshModalBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="sshModal sshHostEditor" onSubmit={submit}>
        <div className="sshModalHeader">
          <div><span className="sshModalGlyph"><Server size={19} /></span><div><strong>{editing ? "编辑主机" : "新增 SSH 主机"}</strong><p>主机资料保存在本机，密码只在连接时使用，不写入磁盘。</p></div></div>
          <button type="button" className="sshIconButton" onClick={onClose} aria-label="关闭"><X size={17} /></button>
        </div>
        <div className="sshFormGrid sshHostFormGrid">
          <label><span>显示名称</span><input value={form.name} onChange={(event) => setField("name", event.target.value)} placeholder="生产 Web 01" autoFocus /></label>
          <label><span>地址</span><input value={form.host} onChange={(event) => setField("host", event.target.value)} placeholder="10.0.0.12 或 server.example.com" /></label>
          <label><span>端口</span><input type="number" min="1" max="65535" value={form.port} onChange={(event) => setField("port", event.target.value)} /></label>
          <label><span>用户名</span><input value={form.username} onChange={(event) => setField("username", event.target.value)} placeholder="deploy" /></label>
          <label><span>分组</span><input value={form.group} onChange={(event) => setField("group", event.target.value)} placeholder="生产环境" /></label>
          <label><span>标签</span><input value={form.tags} onChange={(event) => setField("tags", event.target.value)} placeholder="web, nginx" /></label>
          <label><span>认证方式</span><select value={form.authMethod} onChange={(event) => setField("authMethod", event.target.value)}>{Object.entries(AUTH_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label><span>主题色</span><div className="sshColorField"><input type="color" value={form.color} onChange={(event) => setField("color", event.target.value)} /><code>{form.color}</code></div></label>
          <label className="sshFormWide"><span>私钥路径</span><input value={form.privateKeyPath} onChange={(event) => setField("privateKeyPath", event.target.value)} placeholder="~/.ssh/id_ed25519" /></label>
          <label className="sshFormWide"><span>跳板机</span><select value={form.jumpProfileId} onChange={(event) => setField("jumpProfileId", event.target.value)}><option value="">直连</option>{profiles.filter((item) => item.id !== form.id).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.username}@{item.host}</option>)}</select></label>
          <label className="sshFormWide"><span>登录后自动执行</span><input value={form.startupCommand} onChange={(event) => setField("startupCommand", event.target.value)} placeholder="cd /srv/app" /></label>
          <label><span>保活间隔（秒）</span><input type="number" min="0" max="300" value={form.keepaliveSeconds} onChange={(event) => setField("keepaliveSeconds", event.target.value)} /></label>
          <label className="sshCheckboxLabel"><input type="checkbox" checked={form.sessionLog} onChange={(event) => setField("sessionLog", event.target.checked)} /><span>保存终端会话日志</span></label>
        </div>
        {error && <div className="sshInlineError">{error}</div>}
        <div className="sshModalActions">
          <button type="button" className="secondaryButton" onClick={onClose}>取消</button>
          <button type="submit" className="primaryButton" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}<span>{busy ? "保存中" : "保存主机"}</span></button>
        </div>
      </form>
    </div>
  );
}

function CredentialsModal({ profile, onClose, onConnect }) {
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const needsPassword = profile.authMethod === "password";
  const needsPassphrase = profile.authMethod === "key" || (profile.authMethod === "auto" && profile.privateKeyPath);

  async function submit(event) {
    event.preventDefault();
    if (needsPassword && !password) {
      setError("请输入登录密码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onConnect({ password, passphrase });
    } catch (connectError) {
      setError(connectError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sshModalBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="sshModal sshCredentialsModal" onSubmit={submit}>
        <div className="sshModalHeader">
          <div><SshHostAvatar profile={profile} /><div><strong>连接 {profile.name}</strong><p>{profile.username || "默认用户"}@{profile.host}:{profile.port} · {AUTH_LABELS[profile.authMethod]}</p></div></div>
          <button type="button" className="sshIconButton" onClick={onClose} aria-label="关闭"><X size={17} /></button>
        </div>
        {needsPassword && <label className="sshCredentialField"><span>登录密码</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus placeholder="密码只用于本次连接" /></label>}
        {needsPassphrase && <label className="sshCredentialField"><span>私钥口令（可选）</span><input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} autoFocus={!needsPassword} placeholder={profile.privateKeyPath || "私钥文件"} /></label>}
        {!needsPassword && !needsPassphrase && <div className="sshCredentialNotice"><ShieldCheck size={18} /><span>将通过本机 SSH Agent 或系统可用凭据完成认证。若服务器继续询问，会在此窗口提示。</span></div>}
        <div className="sshCredentialNotice subtle"><ShieldCheck size={16} /><span>首次连接会显示主机指纹；信任后写入应用自己的 known_hosts。密码不会持久化。</span></div>
        {error && <div className="sshInlineError">{error}</div>}
        <div className="sshModalActions">
          <button type="button" className="secondaryButton" onClick={onClose}>取消</button>
          <button type="submit" className="primaryButton" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <TerminalIcon size={15} />}<span>{busy ? "正在建立连接" : "打开终端"}</span></button>
        </div>
      </form>
    </div>
  );
}

function TrustHostModal({ request, onClose, onDecision }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(trusted) {
    setBusy(true);
    setError("");
    try {
      await onDecision(request, trusted);
    } catch (decisionError) {
      setError(decisionError.message);
      setBusy(false);
    }
  }
  const changed = request.kind === "host-key-changed";
  return (
    <div className="sshModalBackdrop">
      <div className="sshModal sshTrustModal">
        <div className="sshModalHeader">
          <div><span className={`sshModalGlyph ${changed ? "danger" : ""}`}><ShieldCheck size={20} /></span><div><strong>{changed ? "主机密钥已变化" : "确认服务器身份"}</strong><p>{request.host}:{request.port}</p></div></div>
          <button type="button" className="sshIconButton" onClick={onClose} aria-label="关闭"><X size={17} /></button>
        </div>
        <div className="sshFingerprintBox"><span>SHA-256 指纹</span><code>{request.fingerprint || request.actual}</code></div>
        {changed ? <div className="sshInlineError">当前指纹与之前保存的不一致。可能是服务器重装，也可能是中间人攻击。应用不会自动替换已保存指纹。</div> : <p className="sshTrustCopy">这是首次连接这台服务器。核对指纹后，应用会将它与主机地址绑定并保存在本机。</p>}
        {error && <div className="sshInlineError">{error}</div>}
        <div className="sshModalActions">
          <button type="button" className="secondaryButton" onClick={onClose}>取消连接</button>
          {!changed && <button type="button" className="primaryButton" disabled={busy} onClick={() => decide(true)}><ShieldCheck size={15} /><span>信任并继续</span></button>}
        </div>
      </div>
    </div>
  );
}

function AuthPromptModal({ prompt, onClose, onSubmit }) {
  const [answers, setAnswers] = useState(() => (prompt.questions || []).map(() => ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit(prompt, answers);
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }
  return (
    <div className="sshModalBackdrop">
      <form className="sshModal sshAuthModal" onSubmit={submit}>
        <div className="sshModalHeader">
          <div><span className="sshModalGlyph"><KeyRound size={19} /></span><div><strong>{prompt.name || "服务器要求额外验证"}</strong><p>{prompt.instructions || "请完成下面的认证问题。"}</p></div></div>
          <button type="button" className="sshIconButton" onClick={onClose} aria-label="关闭"><X size={17} /></button>
        </div>
        {(prompt.questions || []).map((question, index) => (
          <label className="sshCredentialField" key={`${question.prompt}-${index}`}><span>{question.prompt || `问题 ${index + 1}`}</span><input type={question.echo ? "text" : "password"} value={answers[index]} onChange={(event) => setAnswers((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} autoFocus={index === 0} /></label>
        ))}
        {error && <div className="sshInlineError">{error}</div>}
        <div className="sshModalActions"><button type="button" className="secondaryButton" onClick={onClose}>取消</button><button type="submit" className="primaryButton" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}<span>提交</span></button></div>
      </form>
    </div>
  );
}

function TerminalTabPane({ tab, active, onStatus, onPrompt, onClose, panel, setPanel, snippets, onRefresh }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const fitRef = useRef(null);
  const searchRef = useRef(null);
  const inputRef = useRef("");
  const inputTimerRef = useRef(null);
  const clipboardTimerRef = useRef(null);
  const closedRef = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [size, setSize] = useState({ cols: 120, rows: 32 });
  const [status, setStatus] = useState(tab.status || "connecting");
  const [error, setError] = useState(tab.error || "");
  const [snippetOpen, setSnippetOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [clipboardMenu, setClipboardMenu] = useState(null);
  const [clipboardFeedback, setClipboardFeedback] = useState("");

  function updateStatus(nextStatus, message = "") {
    setStatus(nextStatus);
    if (message) setError(message);
    onStatus?.(tab.sessionId, nextStatus, message);
  }

  async function flushInput() {
    if (!inputRef.current) return;
    const data = inputRef.current;
    inputRef.current = "";
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/input`, { data });
    } catch (inputError) {
      terminalRef.current?.writeln(`\r\n\x1b[31m输入发送失败：${inputError.message}\x1b[0m`);
    }
  }

  function queueInput(data) {
    inputRef.current += data;
    if (inputTimerRef.current) return;
    inputTimerRef.current = window.setTimeout(() => {
      inputTimerRef.current = null;
      flushInput();
    }, 8);
  }

  function showClipboardFeedback(message) {
    setClipboardFeedback(message);
    if (clipboardTimerRef.current) window.clearTimeout(clipboardTimerRef.current);
    clipboardTimerRef.current = window.setTimeout(() => setClipboardFeedback(""), 1400);
  }

  async function copySelection() {
    const text = terminalRef.current?.getSelection() || "";
    if (!text) return false;
    try {
      await writeClipboardText(text);
      showClipboardFeedback(`已复制 ${text.length} 个字符`);
      return true;
    } catch (copyError) {
      showClipboardFeedback(copyError.message || "复制失败");
      return false;
    }
  }

  async function pasteClipboard(textOverride) {
    try {
      const text = textOverride ?? await readClipboardText();
      if (!text) return false;
      terminalRef.current?.paste(text);
      terminalRef.current?.focus();
      showClipboardFeedback("已粘贴");
      return true;
    } catch (pasteError) {
      showClipboardFeedback(pasteError.message || "粘贴失败");
      return false;
    }
  }

  function selectAllTerminal() {
    terminalRef.current?.selectAll();
    terminalRef.current?.focus();
    setHasSelection(true);
  }

  function openClipboardMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    const pane = event.currentTarget.closest(".sshTerminalPane");
    const rect = (pane || event.currentTarget).getBoundingClientRect();
    terminalRef.current?.focus();
    setClipboardMenu({
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      width: rect.width,
      height: rect.height
    });
  }

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "block",
      fontFamily: '"SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 8000,
      allowProposedApi: true,
      convertEol: false,
      theme: {
        background: "#101817",
        foreground: "#dbe7e2",
        cursor: "#8ce0bd",
        selectionBackground: "#2f5f51",
        black: "#101817",
        red: "#ed8b84",
        green: "#82c7a5",
        yellow: "#ddc278",
        blue: "#83a8d8",
        magenta: "#c39ad3",
        cyan: "#76c7c0",
        white: "#dbe7e2",
        brightBlack: "#60736b",
        brightRed: "#f2a29a",
        brightGreen: "#a5e3c3",
        brightYellow: "#ead797",
        brightBlue: "#a4c2ea",
        brightMagenta: "#d7b4e4",
        brightCyan: "#9bdcd6",
        brightWhite: "#ffffff"
      }
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri, "_blank", "noopener,noreferrer")));
    term.open(containerRef.current);
    terminalRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;
    requestAnimationFrame(() => {
      try {
        fit.fit();
        const next = { cols: term.cols, rows: term.rows };
        setSize(next);
        clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/resize`, next).catch(() => {});
      } catch {}
    });
    term.onData(queueInput);
    term.attachCustomKeyEventHandler((event) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && event.shiftKey && event.key.toLowerCase() === "f") {
        setSearchOpen(true);
        return false;
      }
      return true;
    });
    const selectionSubscription = term.onSelectionChange(() => setHasSelection(term.hasSelection()));
    const handleClipboardKey = (event) => {
      const action = resolveTerminalClipboardAction(event, term.hasSelection());
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === "copy") copySelection();
      else if (action === "paste") pasteClipboard();
      else if (action === "select-all") selectAllTerminal();
    };
    const handleNativePaste = (event) => {
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      pasteClipboard(text);
    };
    const handleNativeCopy = (event) => {
      const selection = term.getSelection();
      if (!selection) return;
      event.preventDefault();
      event.clipboardData?.setData("text/plain", selection);
      writeClipboardText(selection).catch(() => {});
      showClipboardFeedback(`已复制 ${selection.length} 个字符`);
    };
    containerRef.current.addEventListener("keydown", handleClipboardKey, true);
    containerRef.current.addEventListener("paste", handleNativePaste, true);
    containerRef.current.addEventListener("copy", handleNativeCopy, true);
    term.onTitleChange((title) => {
      if (title) onStatus?.(tab.sessionId, status, "", title);
    });

    const events = new EventSource(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/events`);
    events.addEventListener("ready", (event) => {
      const payload = JSON.parse(event.data || "{}");
      updateStatus("connected");
      clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/resize`, { cols: term.cols, rows: term.rows }).catch(() => {});
      setSize({ cols: term.cols, rows: term.rows });
      if (payload.fingerprint) term.writeln(`\x1b[38;5;109m已连接 · ${payload.fingerprint}\x1b[0m\r`);
    });
    events.addEventListener("data", (event) => {
      const payload = JSON.parse(event.data || "{}");
      term.write(decodeBase64(payload.data));
    });
    events.addEventListener("stderr", (event) => {
      const payload = JSON.parse(event.data || "{}");
      term.write(decodeBase64(payload.data));
    });
    events.addEventListener("status", (event) => {
      const payload = JSON.parse(event.data || "{}");
      updateStatus(payload.status || status);
    });
    events.addEventListener("error", (event) => {
      if (!event.data) return;
      const payload = JSON.parse(event.data || "{}");
      updateStatus("error", payload.message || "SSH 会话发生错误");
      term.writeln(`\r\n\x1b[31m${payload.message || "SSH 会话发生错误"}\x1b[0m`);
    });
    events.addEventListener("host-key", (event) => {
      const payload = JSON.parse(event.data || "{}");
      onPrompt?.({ kind: "host-key", sessionId: tab.sessionId, ...payload });
    });
    events.addEventListener("host-key-changed", (event) => {
      const payload = JSON.parse(event.data || "{}");
      onPrompt?.({ kind: "host-key-changed", sessionId: tab.sessionId, ...payload });
    });
    events.addEventListener("auth-prompt", (event) => {
      const payload = JSON.parse(event.data || "{}");
      onPrompt?.({ kind: "auth-prompt", sessionId: tab.sessionId, ...payload });
    });
    events.addEventListener("close", (event) => {
      const payload = JSON.parse(event.data || "{}");
      closedRef.current = true;
      updateStatus("closed", payload.reason || "会话已断开");
      onRefresh?.();
    });
    events.onerror = () => {
      if (!closedRef.current && status !== "connected") setError("无法接收终端数据流");
    };

    const observer = new ResizeObserver(() => {
      if (!active) return;
      requestAnimationFrame(() => {
        try {
          fit.fit();
          const next = { cols: term.cols, rows: term.rows };
          if (next.cols !== size.cols || next.rows !== size.rows) {
            setSize(next);
            clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/resize`, next).catch(() => {});
          }
        } catch {}
      });
    });
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      events.close();
      selectionSubscription.dispose();
      containerRef.current?.removeEventListener("keydown", handleClipboardKey, true);
      containerRef.current?.removeEventListener("paste", handleNativePaste, true);
      containerRef.current?.removeEventListener("copy", handleNativeCopy, true);
      if (inputTimerRef.current) clearTimeout(inputTimerRef.current);
      if (clipboardTimerRef.current) clearTimeout(clipboardTimerRef.current);
      flushInput().catch(() => {});
      term.dispose();
      terminalRef.current = null;
    };
  }, [tab.sessionId]);

  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
        terminalRef.current?.focus();
      } catch {}
    });
  }, [active, panel]);

  function runSearch(direction = "next") {
    if (!searchText) return;
    if (direction === "previous") searchRef.current?.findPrevious(searchText);
    else searchRef.current?.findNext(searchText);
  }

  async function sendSnippet(command) {
    setSnippetOpen(false);
    if (status !== "connected") return;
    await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}/input`, { data: `${command}\r` });
  }

  return (
    <div className={`sshTerminalPane ${active ? "active" : ""}`} style={{ display: active ? "flex" : "none" }} onMouseDown={() => setClipboardMenu(null)}>
      <div className="sshTerminalToolbar">
        <div className="sshTerminalIdentity"><span className={`sshStatusDot ${status}`} /><div><strong>{tab.name}</strong><small>{tab.username || "user"}@{tab.host}:{tab.port}</small></div></div>
        <div className="sshTerminalActions">
          <button type="button" className="sshIconButton" onClick={copySelection} disabled={!hasSelection} title={`复制选中内容（${terminalClipboardShortcutLabel("copy")}）`}><Copy size={14} /></button>
          <button type="button" className="sshIconButton" onClick={() => pasteClipboard()} title={`粘贴（${terminalClipboardShortcutLabel("paste")}）`}><ClipboardPaste size={14} /></button>
          <button type="button" className={`sshToolButton ${searchOpen ? "active" : ""}`} onClick={() => setSearchOpen((value) => !value)} title="查找终端内容"><Search size={15} /><span>查找</span></button>
          <button type="button" className={`sshToolButton ${panel === "sftp" ? "active" : ""}`} onClick={() => setPanel(panel === "sftp" ? null : "sftp")} title="SFTP 文件"><FolderOpen size={15} /><span>文件</span></button>
          <button type="button" className={`sshToolButton ${panel === "monitor" ? "active" : ""}`} onClick={() => setPanel(panel === "monitor" ? null : "monitor")} title="远程资源监控"><Activity size={15} /><span>状态</span></button>
          <button type="button" className={`sshToolButton ${panel === "forwards" ? "active" : ""}`} onClick={() => setPanel(panel === "forwards" ? null : "forwards")} title="端口转发"><Network size={15} /><span>隧道</span></button>
          <div className="sshToolMenu">
            <button type="button" className={`sshToolButton ${snippetOpen ? "active" : ""}`} onClick={() => setSnippetOpen((value) => !value)} title="发送命令片段"><Send size={15} /><span>片段</span></button>
            {snippetOpen && <div className="sshSnippetMenu"><div><strong>命令片段</strong><span>点击后立即发送</span></div>{snippets.map((snippet) => <button type="button" key={snippet.id} onClick={() => sendSnippet(snippet.command)}><code>{snippet.command}</code><small>{snippet.name}</small></button>)}{!snippets.length && <p>还没有命令片段</p>}</div>}
          </div>
          <button type="button" className="sshIconButton" onClick={() => terminalRef.current?.clear()} title="清屏"><Square size={14} /></button>
          <button type="button" className="sshIconButton" onClick={() => onClose(tab)} title="关闭会话"><X size={15} /></button>
        </div>
      </div>
      {searchOpen && <div className="sshTerminalSearch"><Search size={14} /><input value={searchText} onChange={(event) => setSearchText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") runSearch(event.shiftKey ? "previous" : "next"); if (event.key === "Escape") setSearchOpen(false); }} placeholder="查找终端输出" autoFocus /><button type="button" onClick={() => runSearch("previous")} title="上一个"><ArrowUp size={14} /></button><button type="button" onClick={() => runSearch("next")} title="下一个"><ArrowDown size={14} /></button><button type="button" onClick={() => setSearchOpen(false)} title="关闭"><X size={14} /></button></div>}
      <div className="sshTerminalCanvas" ref={containerRef} onContextMenu={openClipboardMenu} />
      <TerminalClipboardMenu menu={clipboardMenu} hasSelection={hasSelection} canPaste onCopy={copySelection} onPaste={() => pasteClipboard()} onSelectAll={selectAllTerminal} onClose={() => setClipboardMenu(null)} />
      {status === "error" && error && <div className="sshTerminalOverlay"><Circle size={13} /><strong>连接失败</strong><span>{error}</span><button type="button" className="secondaryButton" onClick={() => onClose(tab)}>关闭标签</button></div>}
      <div className="sshTerminalStatusbar"><span><Circle size={7} /> {statusLabel(status)}</span><span className={clipboardFeedback ? "twClipboardFeedback" : ""}>{clipboardFeedback || "UTF-8"}</span><span>SSH</span><span>{size.cols} × {size.rows}</span>{tab.processName && <span className="sshProcessName">{tab.processName}</span>}</div>
    </div>
  );
}

function SftpFileEditor({ sessionId, path, onClose }) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let live = true;
    clientApi.get(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/text?path=${encodeURIComponent(path)}`)
      .then((result) => { if (live) setContent(result.content); })
      .catch((loadError) => { if (live) setError(loadError.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [sessionId, path]);

  async function save() {
    setBusy(true);
    setError("");
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/text`, { path, content });
      setDirty(false);
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sshModalBackdrop sshEditorBackdrop">
      <div className="sshModal sshFileEditorModal">
        <div className="sshModalHeader"><div><span className="sshModalGlyph"><FileCode2 size={19} /></span><div><strong>{path.split("/").pop()}</strong><p>{path} · 最大 1 MiB</p></div></div><button type="button" className="sshIconButton" onClick={onClose} aria-label="关闭"><X size={17} /></button></div>
        {loading ? <div className="sshPanelLoading"><LoaderCircle size={18} className="spin" /> 正在读取文件</div> : <textarea value={content} onChange={(event) => { setContent(event.target.value); setDirty(true); }} spellCheck="false" />}
        {error && <div className="sshInlineError">{error}</div>}
        <div className="sshModalActions"><span className="sshEditorDirty">{dirty ? "有未保存修改" : "已同步"}</span><button type="button" className="secondaryButton" onClick={onClose}>关闭</button><button type="button" className="primaryButton" onClick={save} disabled={busy || !dirty}><Save size={15} /><span>{busy ? "保存中" : "保存"}</span></button></div>
      </div>
    </div>
  );
}

function SftpPanel({ sessionId, onClose }) {
  const [currentPath, setCurrentPath] = useState(".");
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [editingFile, setEditingFile] = useState("");
  const uploadRef = useRef(null);

  async function load(target = currentPath) {
    setLoading(true);
    setError("");
    try {
      const result = await clientApi.get(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp?path=${encodeURIComponent(target)}`);
      setEntries(result.entries || []);
      setCurrentPath(target);
      setSelected(null);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load("."); }, [sessionId]);

  async function download(entry) {
    try {
      const target = joinRemote(currentPath, entry.name);
      const response = await fetch(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/download?path=${encodeURIComponent(target)}`);
      if (!response.ok) throw new Error("下载失败");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = entry.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (downloadError) {
      setError(downloadError.message);
    }
  }

  async function uploadFiles(files) {
    if (!files?.length) return;
    setError("");
    for (const file of files) {
      try {
        const target = joinRemote(currentPath, file.name);
        const response = await fetch(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/upload?path=${encodeURIComponent(target)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file
        });
        const body = await response.json();
        if (!body.ok) throw new Error(body.error || `上传 ${file.name} 失败`);
      } catch (uploadError) {
        setError(uploadError.message);
        break;
      }
    }
    if (uploadRef.current) uploadRef.current.value = "";
    await load(currentPath);
  }

  async function createFolder() {
    const name = window.prompt("新目录名称");
    if (!name?.trim()) return;
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/mkdir`, { path: joinRemote(currentPath, name.trim()) });
      await load(currentPath);
    } catch (actionError) {
      setError(actionError.message);
    }
  }

  async function rename(entry) {
    const name = window.prompt("重命名为", entry.name);
    if (!name?.trim() || name.trim() === entry.name) return;
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/rename`, { fromPath: joinRemote(currentPath, entry.name), toPath: joinRemote(currentPath, name.trim()) });
      await load(currentPath);
    } catch (actionError) {
      setError(actionError.message);
    }
  }

  async function changeMode(entry) {
    const mode = window.prompt("文件权限（八进制）", entry.permissions);
    if (!mode?.trim()) return;
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/chmod`, { path: joinRemote(currentPath, entry.name), mode: mode.trim() });
      await load(currentPath);
    } catch (actionError) {
      setError(actionError.message);
    }
  }

  async function remove(entry) {
    const target = joinRemote(currentPath, entry.name);
    if (!window.confirm(`确认删除 ${target}？${entry.type === "directory" ? "目录及其中的内容会递归删除。" : ""}`)) return;
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/sftp/delete`, { path: target, recursive: entry.type === "directory" });
      await load(currentPath);
    } catch (actionError) {
      setError(actionError.message);
    }
  }

  function openEntry(entry) {
    if (entry.type === "directory") load(joinRemote(currentPath, entry.name));
    else setEditingFile(joinRemote(currentPath, entry.name));
  }

  return (
    <aside className="sshSidePanel sshSftpPanel">
      <div className="sshSidePanelHeader"><div><FolderOpen size={16} /><strong>SFTP 文件</strong></div><button type="button" className="sshIconButton" onClick={onClose}><X size={15} /></button></div>
      <div className="sshSftpPathbar"><button type="button" onClick={() => load(parentRemote(currentPath))} title="上一级"><ArrowUp size={14} /></button><div title={currentPath}><Folder size={14} /><code>{currentPath}</code></div><button type="button" onClick={() => load(currentPath)} title="刷新"><RefreshCw size={14} /></button></div>
      <div className="sshSftpActions"><button type="button" onClick={createFolder}><FolderOpen size={14} /><span>新建目录</span></button><button type="button" onClick={() => uploadRef.current?.click()}><Upload size={14} /><span>上传</span></button><input ref={uploadRef} type="file" multiple hidden onChange={(event) => uploadFiles(event.target.files)} /></div>
      {error && <div className="sshInlineError compact">{error}</div>}
      <div className="sshSftpList">
        <div className="sshSftpListHeader"><span>名称</span><span>大小</span><span>修改时间</span></div>
        {loading && <div className="sshPanelLoading"><LoaderCircle size={18} className="spin" /> 读取目录</div>}
        {!loading && !entries.length && !error && <div className="sshPanelEmpty"><FolderOpen size={22} /><strong>目录为空</strong></div>}
        {!loading && entries.map((entry) => (
          <div key={entry.name} className={`sshSftpRow ${selected === entry.name ? "selected" : ""}`} onClick={() => setSelected(entry.name)} onDoubleClick={() => openEntry(entry)}>
            <div className="sshSftpName">{entry.type === "directory" ? <Folder size={15} /> : entry.type === "symlink" ? <ExternalLink size={14} /> : <File size={14} />}<span title={entry.name}>{entry.name}</span></div>
            <span>{entry.type === "directory" ? "—" : formatBytes(entry.size)}</span>
            <span>{formatDate(entry.modifiedAt)}</span>
            {selected === entry.name && <div className="sshSftpRowActions" onClick={(event) => event.stopPropagation()}>
              {entry.type !== "directory" && <button type="button" onClick={() => download(entry)} title="下载"><Download size={13} /></button>}
              <button type="button" onClick={() => rename(entry)} title="重命名"><Pencil size={13} /></button>
              <button type="button" onClick={() => changeMode(entry)} title="修改权限"><ShieldCheck size={13} /></button>
              <button type="button" onClick={() => remove(entry)} title="删除"><Trash2 size={13} /></button>
            </div>}
          </div>
        ))}
      </div>
      <div className="sshSftpFooter"><span>双击目录进入，双击文件编辑</span><span>{entries.length} 项</span></div>
      {editingFile && <SftpFileEditor sessionId={sessionId} path={editingFile} onClose={() => setEditingFile("")} />}
    </aside>
  );
}

function MonitorPanel({ sessionId, onClose }) {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const command = `printf '__OS__\\n'; uname -srm 2>/dev/null; printf '__UPTIME__\\n'; uptime; printf '__DISK__\\n'; df -Pk / 2>/dev/null | tail -1; printf '__MEM__\\n'; free -m 2>/dev/null || vm_stat 2>/dev/null | head -16; printf '__LOAD__\\n'; cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg 2>/dev/null`;
      const result = await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/exec`, { command });
      const sections = {};
      let current = "";
      for (const line of (result.stdout || "").split("\n")) {
        const match = line.match(/^__(.+)__$/);
        if (match) { current = match[1].toLowerCase(); sections[current] = []; }
        else if (current && line.trim()) sections[current].push(line.trim());
      }
      const disk = sections.disk?.[0]?.split(/\s+/) || [];
      const diskPercent = disk.find((item) => /^\d+%$/.test(item));
      setSnapshot({ ...sections, raw: result.stdout, stderr: result.stderr, code: result.code, diskPercent });
      setUpdatedAt(new Date().toISOString());
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [sessionId]);

  return (
    <aside className="sshSidePanel sshMonitorPanel">
      <div className="sshSidePanelHeader"><div><Activity size={16} /><strong>远程状态</strong></div><div className="sshPanelHeaderActions"><button type="button" className="sshIconButton" onClick={load} title="刷新"><RefreshCw size={14} /></button><button type="button" className="sshIconButton" onClick={onClose}><X size={15} /></button></div></div>
      {loading && !snapshot && <div className="sshPanelLoading"><LoaderCircle size={18} className="spin" /> 正在采集</div>}
      {error && <div className="sshInlineError compact">{error}</div>}
      {snapshot && <>
        <div className="sshMonitorStamp"><span className="sshStatusDot connected" /><span>每 15 秒更新</span><time>{formatDate(updatedAt)}</time></div>
        <section className="sshMonitorCard"><div><Laptop size={15} /><span>系统</span></div><code>{snapshot.os?.join(" ") || "未知"}</code></section>
        <section className="sshMonitorCard"><div><Clock3 size={15} /><span>运行时间与负载</span></div><code>{snapshot.uptime?.join(" ") || "—"}</code><code className="secondary">{snapshot.load?.join(" ") || ""}</code></section>
        <section className="sshMonitorCard disk"><div><HardDrive size={15} /><span>根文件系统</span>{snapshot.diskPercent && <strong>{snapshot.diskPercent}</strong>}</div>{snapshot.diskPercent && <div className="sshMiniBar"><span style={{ width: snapshot.diskPercent }} /></div>}<code>{snapshot.disk?.join(" ") || "—"}</code></section>
        <section className="sshMonitorCard"><div><Activity size={15} /><span>内存与交换</span></div><pre>{snapshot.mem?.join("\n") || "—"}</pre></section>
        {snapshot.code !== 0 && <div className="sshMonitorHint">采集命令退出码 {snapshot.code}，部分系统可能不支持若干项。</div>}
      </>}
    </aside>
  );
}

function ForwardPanel({ rules, profiles, activeSession, onClose, onChanged }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState({ name: "", type: "local", profileId: activeSession?.profileId || profiles[0]?.id || "", listenHost: "127.0.0.1", listenPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 });

  async function run(rule, action) {
    if (action === "start" && !activeSession) {
      setError("请先打开一个已连接的终端标签，再启动转发。");
      return;
    }
    setBusy(rule.id);
    setError("");
    try {
      if (action === "start") await clientApi.post(`/api/ssh-client/forwards/${encodeURIComponent(rule.id)}/start`, { sessionId: activeSession.sessionId });
      else if (action === "stop") await clientApi.post(`/api/ssh-client/forwards/${encodeURIComponent(rule.id)}/stop`, {});
      else {
        if (!window.confirm(`删除转发规则「${rule.name}」？`)) return;
        await clientApi.delete(`/api/ssh-client/forwards/${encodeURIComponent(rule.id)}`);
      }
      await onChanged();
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusy("");
    }
  }

  async function submit(event) {
    event.preventDefault();
    setBusy("new");
    setError("");
    try {
      await clientApi.post("/api/ssh-client/forwards", { ...form, listenPort: Number(form.listenPort), remotePort: Number(form.remotePort) });
      setFormOpen(false);
      setForm({ name: "", type: "local", profileId: activeSession?.profileId || profiles[0]?.id || "", listenHost: "127.0.0.1", listenPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 });
      await onChanged();
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy("");
    }
  }

  const visible = rules.filter((rule) => !activeSession || rule.profileId === activeSession.profileId);
  return (
    <aside className="sshSidePanel sshForwardPanel">
      <div className="sshSidePanelHeader"><div><Network size={16} /><strong>端口转发</strong></div><div className="sshPanelHeaderActions"><button type="button" className="sshIconButton" onClick={() => setFormOpen((value) => !value)} title="新增规则"><Plus size={15} /></button><button type="button" className="sshIconButton" onClick={onClose}><X size={15} /></button></div></div>
      {activeSession ? <div className="sshForwardSession"><span className="sshStatusDot connected" />使用会话：{activeSession.name}</div> : <div className="sshForwardSession warning">需要先连接主机才能启动规则</div>}
      {error && <div className="sshInlineError compact">{error}</div>}
      {formOpen && <form className="sshForwardForm" onSubmit={submit}>
        <label><span>名称</span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="数据库隧道" /></label>
        <label><span>类型</span><select value={form.type} onChange={(event) => setForm((current) => ({ ...current, type: event.target.value }))}>{Object.entries(FORWARD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="wide"><span>主机</span><select value={form.profileId} onChange={(event) => setForm((current) => ({ ...current, profileId: event.target.value }))}>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
        <label><span>本地监听</span><div className="sshPortPair"><input value={form.listenHost} onChange={(event) => setForm((current) => ({ ...current, listenHost: event.target.value }))} /><input type="number" value={form.listenPort} onChange={(event) => setForm((current) => ({ ...current, listenPort: event.target.value }))} /></div></label>
        {form.type !== "dynamic" && <label><span>远端目标</span><div className="sshPortPair"><input value={form.remoteHost} onChange={(event) => setForm((current) => ({ ...current, remoteHost: event.target.value }))} /><input type="number" value={form.remotePort} onChange={(event) => setForm((current) => ({ ...current, remotePort: event.target.value }))} /></div></label>}
        <div className="sshForwardFormActions"><button type="button" className="secondaryButton" onClick={() => setFormOpen(false)}>取消</button><button type="submit" className="primaryButton" disabled={busy === "new"}>保存规则</button></div>
      </form>}
      <div className="sshForwardList">
        {!visible.length && <div className="sshPanelEmpty"><Network size={22} /><strong>还没有转发规则</strong><span>本地、远程和 SOCKS5 隧道都会在应用内运行。</span></div>}
        {visible.map((rule) => <article key={rule.id} className={`sshForwardRule ${rule.running ? "running" : ""}`}><div className="sshForwardRuleHead"><span className="sshForwardType">{FORWARD_LABELS[rule.type]}</span><span className={`sshForwardState ${rule.running ? "running" : ""}`}>{rule.running ? "运行中" : "已停止"}</span></div><strong>{rule.name}</strong><code>{rule.listenHost}:{rule.assignedPort || rule.listenPort}{rule.type !== "dynamic" ? ` → ${rule.remoteHost}:${rule.remotePort}` : " → SOCKS5"}</code><div className="sshForwardRuleActions">{rule.running ? <button type="button" className="secondaryButton" onClick={() => run(rule, "stop")} disabled={busy === rule.id}><Square size={13} />停止</button> : <button type="button" className="primaryButton" onClick={() => run(rule, "start")} disabled={busy === rule.id}><Play size={13} />启动</button>}<button type="button" className="sshIconButton" onClick={() => run(rule, "delete")} disabled={busy === rule.id}><Trash2 size={14} /></button></div></article>)}
      </div>
    </aside>
  );
}

function SnippetPanel({ snippets, sessionId, onClose, onChanged }) {
  const [form, setForm] = useState({ name: "", command: "", description: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(command) {
    if (!sessionId) {
      setError("请先打开终端");
      return;
    }
    try {
      await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(sessionId)}/input`, { data: `${command}\r` });
    } catch (sendError) {
      setError(sendError.message);
    }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await clientApi.post("/api/ssh-client/snippets", form);
      setForm({ name: "", command: "", description: "" });
      await onChanged();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(snippet) {
    if (!window.confirm(`删除命令片段「${snippet.name}」？`)) return;
    await clientApi.delete(`/api/ssh-client/snippets/${encodeURIComponent(snippet.id)}`).catch((removeError) => setError(removeError.message));
    await onChanged();
  }

  return (
    <aside className="sshSidePanel sshSnippetPanel">
      <div className="sshSidePanelHeader"><div><Send size={16} /><strong>命令片段</strong></div><button type="button" className="sshIconButton" onClick={onClose}><X size={15} /></button></div>
      {error && <div className="sshInlineError compact">{error}</div>}
      <div className="sshSnippetList">{snippets.map((snippet) => <article key={snippet.id} className="sshSnippetCard"><div><strong>{snippet.name}</strong><span>{snippet.tags?.join(" · ")}</span></div><code>{snippet.command}</code><p>{snippet.description}</p><div><button type="button" className="secondaryButton" onClick={() => send(snippet.command)} disabled={!sessionId}><TerminalIcon size={13} />发送</button><button type="button" className="sshIconButton" onClick={() => remove(snippet)}><Trash2 size={13} /></button></div></article>)}</div>
      <form className="sshSnippetForm" onSubmit={save}><strong>新增片段</strong><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="片段名称" /><textarea value={form.command} onChange={(event) => setForm((current) => ({ ...current, command: event.target.value }))} placeholder="要发送到终端的命令" rows={3} /><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="说明（可选）" /><button type="submit" className="primaryButton" disabled={busy}>保存片段</button></form>
    </aside>
  );
}

function SessionTabs({ tabs, activeKey, onActivate, onClose }) {
  if (!tabs.length) return null;
  return (
    <div className="sshSessionTabs">
      <div className="sshSessionTabsScroll">{tabs.map((tab) => <button type="button" key={tab.key} className={`sshSessionTab ${activeKey === tab.key ? "active" : ""}`} onClick={() => onActivate(tab.key)}><span className={`sshStatusDot ${tab.status}`} /><span>{tab.name}</span><small>{tab.host}</small><span className="sshTabClose" role="button" tabIndex={0} onClick={(event) => { event.stopPropagation(); onClose(tab); }} onKeyDown={(event) => { if (event.key === "Enter") onClose(tab); }}><X size={12} /></span></button>)}</div>
      <button type="button" className="sshNewTabButton" onClick={() => onActivate("")} title="新建连接"><Plus size={15} /></button>
    </div>
  );
}

function HostDashboard({ profiles, groups, history, sessions, groupFilter, onGroupFilter, onConnect, onEdit, onDelete, onNew, onImport, onOpenConfig, loading }) {
  const visibleGroups = useMemo(() => groupFilter === "全部" ? groups : groups.filter(([name]) => name === groupFilter), [groups, groupFilter]);
  const recent = history.slice(0, 6);
  return (
    <div className="sshDashboard">
      <header className="sshDashboardHeader"><div><span>SSH CLIENT</span><h2>主机与连接</h2><p>终端、SFTP、端口转发和远程状态都在同一工作台内完成。</p></div><div><button type="button" className="secondaryButton" onClick={onImport}><Download size={15} /><span>导入 OpenSSH</span></button><button type="button" className="primaryButton" onClick={onNew}><Plus size={15} /><span>新增主机</span></button></div></header>
      <div className="sshOverviewCards">
        <article><span><Server size={17} />主机</span><strong>{profiles.length}</strong><small>{groups.length} 个分组</small></article>
        <article><span><Activity size={17} />活动会话</span><strong>{sessions.filter((session) => session.status === "connected").length}</strong><small>{sessions.length} 个标签</small></article>
        <article><span><ShieldCheck size={17} />已信任指纹</span><strong>本机</strong><small>应用独立 known_hosts</small></article>
        <article className="accent"><span><KeyRound size={17} />密钥与配置</span><button type="button" onClick={onOpenConfig}>管理 <ChevronRight size={14} /></button><small>Key、~/.ssh/config</small></article>
      </div>
      <div className="sshDashboardBody">
        <div className="sshHostsArea">
          <div className="sshDashboardToolbar"><div className="sshGroupFilters"><button type="button" className={groupFilter === "全部" ? "active" : ""} onClick={() => onGroupFilter("全部")}>全部</button>{groups.map(([name, items]) => <button type="button" key={name} className={groupFilter === name ? "active" : ""} onClick={() => onGroupFilter(name)}>{name}<span>{items.length}</span></button>)}</div><span>{profiles.length} 台主机</span></div>
          {loading && <div className="sshPanelLoading"><LoaderCircle size={18} className="spin" /> 正在读取主机</div>}
          {!loading && !profiles.length && <div className="sshHostEmpty"><span><TerminalIcon size={25} /></span><h3>从第一台主机开始</h3><p>新增一台服务器，或直接导入现有的 OpenSSH Host 配置。应用不会启动或依赖 Motty 进程。</p><div><button type="button" className="primaryButton" onClick={onNew}><Plus size={15} />新增主机</button><button type="button" className="secondaryButton" onClick={onImport}><Download size={15} />导入配置</button></div></div>}
          {visibleGroups.map(([groupName, items]) => <section className="sshHostGroup" key={groupName}><div className="sshHostGroupHeader"><div><ChevronDown size={15} /><strong>{groupName}</strong><span>{items.length}</span></div><button type="button" className="sshIconButton" onClick={onNew} title="新增主机"><Plus size={14} /></button></div><div className="sshHostGrid">{items.map((profile) => <article className="sshHostCard" key={profile.id} style={{ "--host-color": profile.color || "#2f7e68" }}><div className="sshHostCardTop"><SshHostAvatar profile={profile} /><div><strong>{profile.name}</strong><span>{profile.username || "默认用户"}@{profile.host}</span></div><span className="sshHostPort">{profile.port}</span></div><div className="sshHostTags">{(profile.tags || []).slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}{!profile.tags?.length && <span className="muted">{AUTH_LABELS[profile.authMethod]}</span>}</div><div className="sshHostMeta"><span><KeyRound size={12} />{AUTH_LABELS[profile.authMethod]}</span><span><Clock3 size={12} />{profile.lastConnectedAt ? formatDate(profile.lastConnectedAt) : "尚未连接"}</span></div><div className="sshHostCardActions"><button type="button" className="secondaryButton" onClick={() => onEdit(profile)}><Settings2 size={13} />设置</button><button type="button" className="sshIconButton" onClick={() => onDelete(profile)} title="删除"><Trash2 size={14} /></button><button type="button" className="sshConnectButton" onClick={() => onConnect(profile)}><TerminalIcon size={15} /><span>连接</span></button></div></article>)}</div></section>)}
        </div>
        <aside className="sshDashboardAside">
          <section><div className="sshAsideTitle"><Clock3 size={15} /><strong>最近连接</strong></div>{recent.length ? recent.map((item) => <button type="button" className="sshRecentItem" key={item.id} onClick={() => { const profile = profiles.find((entry) => entry.id === item.profileId); if (profile) onConnect(profile); }}><span className="sshRecentDot" /><div><strong>{item.name}</strong><small>{item.username}@{item.host}:{item.port}</small></div><time>{formatDate(item.connectedAt)}</time></button>) : <div className="sshAsideEmpty">连接过的主机会出现在这里。</div>}</section>
          <section className="sshTipCard"><span><ShieldCheck size={16} />会话边界</span><strong>凭据不落盘</strong><p>密码与私钥口令只留在本次连接。主机指纹单独保存，首次连接必须确认。</p></section>
          <section><div className="sshAsideTitle"><TerminalIcon size={15} /><strong>快捷操作</strong></div><button type="button" className="sshQuickAction" onClick={onNew}><Plus size={14} /><span>添加新主机</span><ChevronRight size={14} /></button><button type="button" className="sshQuickAction" onClick={onOpenConfig}><KeyRound size={14} /><span>生成或查看 SSH Key</span><ChevronRight size={14} /></button><button type="button" className="sshQuickAction" onClick={onImport}><Download size={14} /><span>导入 ~/.ssh/config</span><ChevronRight size={14} /></button></section>
        </aside>
      </div>
    </div>
  );
}

export default function SshClientWorkspace({ onOpenConfig }) {
  const [state, setState] = useState(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tabs, setTabs] = useState([]);
  const [activeTabKey, setActiveTabKey] = useState("");
  const [panel, setPanel] = useState(null);
  const [connectProfile, setConnectProfile] = useState(null);
  const [hostEditor, setHostEditor] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [groupFilter, setGroupFilter] = useState("全部");
  const [search, setSearch] = useState("");

  async function load({ silent = false } = {}) {
    if (!silent) setLoading(true);
    try {
      const next = await clientApi.get("/api/ssh-client/state");
      setState(next);
      setTabs((current) => current.map((tab) => {
        const live = next.sessions.find((session) => session.id === tab.sessionId);
        return live ? { ...tab, status: live.status, error: live.error || tab.error, processName: live.processName || tab.processName } : tab;
      }));
    } catch (loadError) {
      if (!silent) setError(loadError.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(() => load({ silent: true }), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const profiles = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return state.profiles;
    return state.profiles.filter((profile) => [profile.name, profile.host, profile.username, profile.group, ...(profile.tags || [])].some((value) => String(value || "").toLowerCase().includes(query)));
  }, [state.profiles, search]);
  const groups = useMemo(() => groupProfiles(profiles), [profiles]);
  const activeTab = tabs.find((tab) => tab.key === activeTabKey) || null;
  const activeLiveSession = activeTab ? state.sessions.find((session) => session.id === activeTab.sessionId) || activeTab : null;

  function selectHostFilter(value) {
    setGroupFilter(value);
    setActiveTabKey("");
  }

  function openConnect(profile) {
    setConnectProfile(profile);
    setError("");
    setNotice("");
  }

  async function startSession(credentials) {
    const profile = connectProfile;
    if (!profile) return;
    const summary = await clientApi.post("/api/ssh-client/sessions", {
      profileId: profile.id,
      password: credentials.password,
      passphrase: credentials.passphrase,
      cols: 120,
      rows: 32
    });
    const tab = { key: summary.id, sessionId: summary.id, profileId: profile.id, name: profile.name, host: profile.host, port: profile.port, username: profile.username, status: "connecting", error: "" };
    setTabs((current) => [...current, tab]);
    setActiveTabKey(tab.key);
    setConnectProfile(null);
    setPanel(null);
    setNotice(`正在连接 ${profile.name}`);
    load({ silent: true });
  }

  function updateTabStatus(sessionId, status, message = "", processName = "") {
    if (status === "connected") setNotice("");
    if (status === "error") setError(message);
    setTabs((current) => current.map((tab) => tab.sessionId === sessionId ? { ...tab, status: status === "authenticating" ? "connecting" : status, error: status === "error" ? message : tab.error, processName: processName || tab.processName } : tab));
  }

  async function closeTab(tab) {
    if (!tab) return;
    setTabs((current) => current.filter((item) => item.key !== tab.key));
    if (activeTabKey === tab.key) {
      const remaining = tabs.filter((item) => item.key !== tab.key);
      setActiveTabKey(remaining.at(-1)?.key || "");
    }
    await clientApi.delete(`/api/ssh-client/sessions/${encodeURIComponent(tab.sessionId)}`, { reason: "用户关闭标签" }).catch(() => {});
    load({ silent: true });
  }

  async function deleteProfile(profile) {
    if (!window.confirm(`删除主机「${profile.name}」？如果跳板机或转发规则正在使用，它会从相关配置中移除。`)) return;
    try {
      await clientApi.delete(`/api/ssh-client/profiles/${encodeURIComponent(profile.id)}`);
      setNotice(`已删除 ${profile.name}`);
      await load({ silent: true });
    } catch (deleteError) {
      setError(deleteError.message);
    }
  }

  async function importHosts() {
    try {
      const result = await clientApi.post("/api/ssh-client/import-openssh");
      setNotice(result.imported ? `已从 ~/.ssh/config 导入 ${result.imported} 台主机` : "没有新的 OpenSSH 主机可导入");
      await load({ silent: true });
    } catch (importError) {
      setError(importError.message);
    }
  }

  async function decideHostKey(request, trusted) {
    await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(request.sessionId)}/host-key`, { requestId: request.requestId, trusted });
    setPrompt(null);
  }

  async function answerPrompt(request, answers) {
    await clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(request.sessionId)}/auth-prompt`, { promptId: request.promptId, answers });
    setPrompt(null);
  }

  const activeSessionForPanel = activeLiveSession?.status === "connected" ? {
    sessionId: activeLiveSession.id,
    profileId: activeLiveSession.profileId,
    name: activeLiveSession.name
  } : null;

  return (
    <section className="sshWorkbench">
      <aside className="sshClientRail">
        <div className="sshRailBrand"><span><TerminalIcon size={19} /></span><div><strong>SSH</strong><small>远程工作台</small></div><button type="button" onClick={() => setHostEditor({ mode: "new" })}><Plus size={15} /></button></div>
        <label className="sshRailSearch"><Search size={14} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索主机、用户、标签" />{search && <button type="button" onClick={() => setSearch("")}><X size={12} /></button>}</label>
        <nav className="sshRailNav">
          <button type="button" className={!activeTab && groupFilter === "全部" ? "active" : ""} onClick={() => selectHostFilter("全部")}><Server size={16} /><span>全部主机</span><small>{state.profiles.length}</small></button>
          <button type="button" onClick={importHosts}><Download size={16} /><span>导入 OpenSSH</span></button>
          <button type="button" onClick={onOpenConfig}><KeyRound size={16} /><span>密钥与配置</span></button>
        </nav>
        <div className="sshRailSectionTitle"><span>分组</span><span>{state.profiles.length}</span></div>
        <div className="sshRailGroups">{groups.map(([name, items], index) => <button type="button" key={name} className={groupFilter === name && !activeTab ? "active" : ""} onClick={() => selectHostFilter(name)}><i style={{ background: GROUP_COLORS[index % GROUP_COLORS.length] }} /><span>{name}</span><small>{items.length}</small></button>)}</div>
        <div className="sshRailFooter"><button type="button" onClick={() => setHostEditor({ mode: "new" })}><Plus size={15} /><span>新增主机</span></button><div><span className="sshStatusDot connected" /><span>{state.sessions.filter((session) => session.status === "connected").length} 个活动会话</span></div><small>{state.knownHostCount} 个已信任指纹</small></div>
      </aside>

      <main className="sshClientMain">
        {tabs.length > 0 && <SessionTabs tabs={tabs} activeKey={activeTabKey} onActivate={(key) => { if (!key) { setActiveTabKey(""); setPanel(null); } else setActiveTabKey(key); }} onClose={closeTab} />}
        {activeTab ? (
          <div className="sshSessionWorkspace">
            <div className="sshTerminalArea">
              {tabs.map((tab) => <TerminalTabPane key={tab.key} tab={tab} active={tab.key === activeTabKey} onStatus={updateTabStatus} onPrompt={setPrompt} onClose={closeTab} panel={panel} setPanel={setPanel} snippets={state.snippets} onRefresh={() => load({ silent: true })} />)}
            </div>
            {panel === "sftp" && activeSessionForPanel && <SftpPanel sessionId={activeSessionForPanel.sessionId} onClose={() => setPanel(null)} />}
            {panel === "monitor" && activeSessionForPanel && <MonitorPanel sessionId={activeSessionForPanel.sessionId} onClose={() => setPanel(null)} />}
            {panel === "forwards" && <ForwardPanel rules={state.forwards} profiles={state.profiles} activeSession={activeSessionForPanel} onClose={() => setPanel(null)} onChanged={() => load({ silent: true })} />}
            {panel === "snippets" && <SnippetPanel snippets={state.snippets} sessionId={activeSessionForPanel?.sessionId || ""} onClose={() => setPanel(null)} onChanged={() => load({ silent: true })} />}
          </div>
        ) : (
          <HostDashboard profiles={profiles} groups={groups} history={state.history} sessions={state.sessions} groupFilter={groupFilter} onGroupFilter={setGroupFilter} onConnect={openConnect} onEdit={(profile) => setHostEditor({ mode: "edit", profile })} onDelete={deleteProfile} onNew={() => setHostEditor({ mode: "new" })} onImport={importHosts} onOpenConfig={onOpenConfig} loading={loading} />
        )}
      </main>

      {error && <div className="sshGlobalToast error" role="alert"><Circle size={12} /><span>{error}</span><button type="button" onClick={() => setError("")}><X size={13} /></button></div>}
      {notice && <div className="sshGlobalToast" role="status"><Check size={12} /><span>{notice}</span><button type="button" onClick={() => setNotice("")}><X size={13} /></button></div>}
      {hostEditor && <HostEditorModal profile={hostEditor.profile} profiles={state.profiles} onClose={() => setHostEditor(null)} onSaved={async (_saved, editing) => { setHostEditor(null); setNotice(editing ? "主机配置已更新" : "主机已添加"); await load({ silent: true }); }} />}
      {connectProfile && <CredentialsModal profile={connectProfile} onClose={() => setConnectProfile(null)} onConnect={startSession} />}
      {prompt?.kind === "host-key" && <TrustHostModal request={prompt} onClose={() => { if (prompt.requestId) clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(prompt.sessionId)}/host-key`, { requestId: prompt.requestId, trusted: false }).catch(() => {}); setPrompt(null); }} onDecision={decideHostKey} />}
      {prompt?.kind === "host-key-changed" && <TrustHostModal request={prompt} onClose={() => setPrompt(null)} onDecision={decideHostKey} />}
      {prompt?.kind === "auth-prompt" && <AuthPromptModal prompt={prompt} onClose={() => { clientApi.post(`/api/ssh-client/sessions/${encodeURIComponent(prompt.sessionId)}/auth-prompt`, { promptId: prompt.promptId, answers: [] }).catch(() => {}); setPrompt(null); }} onSubmit={answerPrompt} />}
    </section>
  );
}
