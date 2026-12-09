import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ClipboardPaste,
  ChevronRight,
  Circle,
  Columns2,
  Command,
  Copy,
  Folder,
  Grid2X2,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rows2,
  Search,
  Settings2,
  SquareTerminal,
  Terminal as TerminalIcon,
  Trash2,
  X
} from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import "./terminal-workspace.css";
import "./terminal-clipboard.css";
import {
  readClipboardText,
  resolveTerminalClipboardAction,
  terminalClipboardShortcutLabel,
  writeClipboardText
} from "./terminal-clipboard.js";
import TerminalClipboardMenu from "./TerminalClipboardMenu.jsx";
import { createTerminalInputQueue } from "./terminal-input-queue.js";

async function requestJson(method, url, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(url, options);
  const text = await response.text();
  if (!text) throw new Error(`请求失败（HTTP ${response.status}）`);
  const body = JSON.parse(text);
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

const api = {
  get: (url) => requestJson("GET", url),
  post: (url, payload = {}) => requestJson("POST", url, payload),
  patch: (url, payload = {}) => requestJson("PATCH", url, payload),
  delete: (url) => requestJson("DELETE", url)
};

function makeId() {
  return crypto.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function decodeBase64(value) {
  const binary = atob(value || "");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function basename(value) {
  if (!value) return "本机";
  const parts = String(value).replace(/\/+$/, "").split("/");
  return parts.at(-1) || "/";
}

function shortPath(value, max = 44) {
  if (!value) return "未指定目录";
  const home = value.replace(/^\/Users\/[^/]+/, "~");
  return home.length <= max ? home : `…${home.slice(-(max - 1))}`;
}

function relativeTime(value) {
  if (!value) return "尚未打开";
  const delta = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(delta)) return "尚未打开";
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(new Date(value));
}

function statusLabel(status) {
  return ({ starting: "启动中", connected: "运行中", restarting: "恢复中", closing: "关闭中", closed: "已退出", error: "异常" })[status] || status;
}

function groupCounts(group) {
  const tabs = group?.tabs || [];
  return {
    tabs: tabs.length,
    panes: tabs.reduce((sum, tab) => sum + (tab.panes?.length || 0), 0),
    commands: tabs.reduce((sum, tab) => sum + (tab.panes || []).filter((pane) => pane.command).length, 0)
  };
}

function definitionFromItems(items, mode, name, description = "", sourceGroupId = "") {
  const panes = items.map((item) => ({
    id: makeId(),
    title: item.name || basename(item.cwd) || "终端",
    cwd: item.cwd || "",
    command: item.command || "",
    sourceGroupId: item.sourceGroupId || item.groupId || "",
    sourceCommandId: item.sourceCommandId || item.id || ""
  }));
  if (!panes.length) panes.push({ id: makeId(), title: "终端", cwd: "", command: "" });
  let tabs;
  if (mode === "split") {
    tabs = [];
    for (let index = 0; index < panes.length; index += 4) {
      const chunk = panes.slice(index, index + 4);
      tabs.push({
        id: makeId(),
        title: chunk.map((pane) => pane.title).join(" · ").slice(0, 100),
        layout: chunk.length >= 3 ? "grid" : chunk.length === 2 ? "columns" : "columns",
        panes: chunk
      });
    }
  } else {
    tabs = panes.map((pane) => ({ id: makeId(), title: pane.title, layout: "columns", panes: [pane] }));
  }
  return { name, description, sourceGroupId, mode, tabs };
}

function NewTerminalGroupModal({ onCreate, onClose, businessGroupId = "" }) {
  const [form, setForm] = useState({ name: "", description: "", cwd: "", command: "", mode: "tabs" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const definition = definitionFromItems([{ name: basename(form.cwd) || "终端", cwd: form.cwd, command: form.command }], form.mode, form.name, form.description, businessGroupId);
      await onCreate(definition);
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }
  return (
    <div className="twModalBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="twModal" onSubmit={submit}>
        <header><span><SquareTerminal size={20} /></span><div><small>TERMINAL GROUP</small><h3>新建终端组</h3></div><button type="button" onClick={onClose}><X size={15} /></button></header>
        <div className="twModalBody">
          <label><span>终端组名称</span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="例如：本地开发、发布检查" autoFocus required /></label>
          <label><span>说明</span><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="这个终端组负责什么？" /></label>
          <label><span>初始目录</span><input value={form.cwd} onChange={(event) => setForm((current) => ({ ...current, cwd: event.target.value }))} placeholder="/Users/you/project 或 ~/project" /></label>
          <label><span>启动命令（可选）</span><input value={form.command} onChange={(event) => setForm((current) => ({ ...current, command: event.target.value }))} placeholder="例如：npm run dev" /></label>
          <div className="twModeField"><span>默认布局</span><div><button type="button" className={form.mode === "tabs" ? "active" : ""} onClick={() => setForm((current) => ({ ...current, mode: "tabs" }))}><SquareTerminal size={16} /><strong>按 Tab</strong><small>每个命令一个标签</small></button><button type="button" className={form.mode === "split" ? "active" : ""} onClick={() => setForm((current) => ({ ...current, mode: "split" }))}><Columns2 size={16} /><strong>按分栏</strong><small>多个窗格同时运行</small></button></div></div>
          {error && <div className="twError">{error}</div>}
          <div className="twModalActions"><button type="button" className="twButton secondary" onClick={onClose}>取消</button><button type="submit" className="twButton primary" disabled={busy || !form.name.trim()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />}<span>{busy ? "创建中" : "创建终端组"}</span></button></div>
        </div>
      </form>
    </div>
  );
}

function EditTerminalGroupModal({ group, onSave, onClose }) {
  const [form, setForm] = useState({ name: group?.name || "", description: group?.description || "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onSave({ name: form.name.trim(), description: form.description.trim() });
      onClose();
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }
  return (
    <div className="twModalBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="twModal" onSubmit={submit}>
        <header><span><Pencil size={20} /></span><div><small>TERMINAL GROUP DETAILS</small><h3>编辑终端组</h3></div><button type="button" onClick={onClose}><X size={15} /></button></header>
        <div className="twModalBody">
          <label><span>终端组名称</span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="例如：本地开发、发布检查" autoFocus required /></label>
          <label><span>说明</span><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="这个终端组负责什么？" /></label>
          <div className="twEditNote"><Pencil size={13} /><span>只修改终端组名称和说明，不会重启当前运行的终端会话或重跑启动命令。</span></div>
          {error && <div className="twError">{error}</div>}
          <div className="twModalActions"><button type="button" className="twButton secondary" onClick={onClose}>取消</button><button type="submit" className="twButton primary" disabled={busy || !form.name.trim()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}<span>{busy ? "保存中" : "保存修改"}</span></button></div>
        </div>
      </form>
    </div>
  );
}

function LiveTerminalPane({ pane, active, focusToken = 0, onActivate, onClose, onSplit, onStatus, onWake }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const fitRef = useRef(null);
  const searchRef = useRef(null);
  const inputQueueRef = useRef(null);
  const clipboardTimerRef = useRef(null);
  const closedRef = useRef(false);
  const [status, setStatus] = useState(pane.status || "connected");
  const [error, setError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [waking, setWaking] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [clipboardMenu, setClipboardMenu] = useState(null);
  const [clipboardFeedback, setClipboardFeedback] = useState("");

  function updateStatus(next, message = "") {
    setStatus(next);
    if (next === "connected") setError("");
    else if (message) setError(message);
    onStatus?.(pane.sessionId, next, message);
  }

  function queueInput(data) {
    inputQueueRef.current?.enqueue(data);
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
    const pane = event.currentTarget.closest(".twTerminalPane");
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
    let disposed = false;
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: '"SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.24,
      scrollback: 12000,
      allowProposedApi: true,
      theme: {
        background: "#0e1512",
        foreground: "#dce9e2",
        cursor: "#f0a56a",
        selectionBackground: "#325c4d",
        black: "#0e1512",
        red: "#ef8f82",
        green: "#95d4ae",
        yellow: "#e8ca82",
        blue: "#92b8e1",
        magenta: "#d3a6d4",
        cyan: "#8bd7cc",
        white: "#edf5f1",
        brightBlack: "#62786e",
        brightRed: "#ffaaa0",
        brightGreen: "#b9edcc",
        brightYellow: "#f6dea0",
        brightBlue: "#bcd3f1",
        brightMagenta: "#e5c1e6",
        brightCyan: "#b5eee7",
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
    const inputQueue = createTerminalInputQueue({
      send: async (data) => {
        await api.post(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}/input`, { data });
      },
      onError: (inputError) => {
        terminalRef.current?.writeln(`\r\n\x1b[31m输入发送失败：${inputError.message}\x1b[0m`);
      }
    });
    inputQueueRef.current = inputQueue;
    const fitAndResize = () => {
      if (disposed) return;
      try {
        fit.fit();
        api.post(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}/resize`, { cols: term.cols, rows: term.rows }).catch(() => {});
      } catch {}
    };
    requestAnimationFrame(fitAndResize);
    term.onData(queueInput);
    term.attachCustomKeyEventHandler((event) => {
      const commandKey = event.metaKey || event.ctrlKey;
      if (commandKey && event.shiftKey && event.key.toLowerCase() === "f") {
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
    const events = new EventSource(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}/events`);
    events.addEventListener("history", (event) => {
      const payload = JSON.parse(event.data || "{}");
      term.reset();
      const history = decodeBase64(payload.data);
      if (history.length) term.write(history);
      if (payload.truncated) term.writeln("\r\n\x1b[38;5;109m[较早的终端输出已截断]\x1b[0m");
    });
    events.addEventListener("ready", () => {
      updateStatus("connected");
      requestAnimationFrame(fitAndResize);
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
      updateStatus("error", payload.message || "终端发生错误");
    });
    events.addEventListener("close", (event) => {
      closedRef.current = true;
      const payload = JSON.parse(event.data || "{}");
      updateStatus("closed", payload.reason || "终端已退出");
    });
    events.onerror = () => {
      if (!closedRef.current) setError("终端数据流暂时不可用");
    };
    const observer = new ResizeObserver(() => {
      if (!active || containerRef.current?.offsetParent === null) return;
      requestAnimationFrame(fitAndResize);
    });
    observer.observe(containerRef.current);
    return () => {
      disposed = true;
      observer.disconnect();
      events.close();
      selectionSubscription.dispose();
      containerRef.current?.removeEventListener("keydown", handleClipboardKey, true);
      containerRef.current?.removeEventListener("paste", handleNativePaste, true);
      containerRef.current?.removeEventListener("copy", handleNativeCopy, true);
      if (clipboardTimerRef.current) window.clearTimeout(clipboardTimerRef.current);
      inputQueue.close().catch(() => {});
      if (inputQueueRef.current === inputQueue) inputQueueRef.current = null;
      if (fitRef.current === fit) fitRef.current = null;
      if (terminalRef.current === term) terminalRef.current = null;
      term.dispose();
    };
  }, [pane.sessionId]);

  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
        terminalRef.current?.focus();
      } catch {}
    });
  }, [active, focusToken]);

  function search(direction) {
    if (!searchText) return;
    if (direction === "previous") searchRef.current?.findPrevious(searchText);
    else searchRef.current?.findNext(searchText);
  }

  async function wakeTerminal() {
    if (waking || !onWake) return;
    setWaking(true);
    try {
      await onWake(pane);
    } finally {
      setWaking(false);
    }
  }

  return (
    <article className={`twTerminalPane ${active ? "active" : ""}`} onMouseDown={() => { setClipboardMenu(null); onActivate?.(); }}>
      <header>
        <div><span className={`twStatusDot ${status}`} /><strong>{pane.title || basename(pane.cwd)}</strong><small title={pane.cwd}>{shortPath(pane.cwd, 42)}</small></div>
        <div className="twPaneActions">
          {searchOpen && <div className="twPaneSearch"><Search size={12} /><input value={searchText} onChange={(event) => setSearchText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(event.shiftKey ? "previous" : "next"); if (event.key === "Escape") setSearchOpen(false); }} autoFocus /><button type="button" onClick={() => search("previous")}><ArrowUp size={11} /></button><button type="button" onClick={() => search("next")}><ArrowDown size={11} /></button></div>}
          <button type="button" onClick={copySelection} disabled={!hasSelection} title={`复制选中内容（${terminalClipboardShortcutLabel("copy")}）`}><Copy size={13} /></button>
          <button type="button" onClick={() => pasteClipboard()} title={`粘贴（${terminalClipboardShortcutLabel("paste")}）`}><ClipboardPaste size={13} /></button>
          <button type="button" onClick={() => setSearchOpen((value) => !value)} title="查找"><Search size={13} /></button>
          <button type="button" onClick={() => onSplit?.("right", pane)} title="向右分栏"><Columns2 size={13} /></button>
          <button type="button" onClick={() => onSplit?.("down", pane)} title="向下分栏"><Rows2 size={13} /></button>
          <button type="button" onClick={() => terminalRef.current?.clear()} title="清屏"><Activity size={13} /></button>
          <button type="button" className="danger" onClick={() => onClose?.(pane)} title="关闭窗格"><X size={13} /></button>
        </div>
      </header>
      <div className="twTerminalCanvas" ref={containerRef} onMouseDown={() => { onActivate?.(); requestAnimationFrame(() => terminalRef.current?.focus()); }} onContextMenu={openClipboardMenu} />
      <TerminalClipboardMenu menu={clipboardMenu} hasSelection={hasSelection} canPaste onCopy={copySelection} onPaste={() => pasteClipboard()} onSelectAll={selectAllTerminal} onClose={() => setClipboardMenu(null)} />
      {(status === "closed" || status === "error") && <div className="twTerminalOverlay"><Circle size={12} /><strong>{status === "closed" ? "终端已退出" : "终端异常"}</strong><span>{error || "会话已经停止，但历史输出仍然保留。"}</span><button type="button" className="twWakeButton" onClick={wakeTerminal} disabled={waking}>{waking ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />}<span>{waking ? "正在唤醒" : "唤醒终端"}</span></button></div>}
      <footer><span><Circle size={6} />{statusLabel(status)}</span><span>{pane.title}</span><span className={clipboardFeedback ? "twClipboardFeedback" : ""}>{clipboardFeedback || "UTF-8"}</span></footer>
    </article>
  );
}

function HistoricalTerminalPane({ pane, history, loading, onActivate, activating = false }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const fitRef = useRef(null);
  const clipboardTimerRef = useRef(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [clipboardMenu, setClipboardMenu] = useState(null);
  const [clipboardFeedback, setClipboardFeedback] = useState("");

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

  function selectAllTerminal() {
    terminalRef.current?.selectAll();
    terminalRef.current?.focus();
    setHasSelection(true);
  }

  function openClipboardMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    const pane = event.currentTarget.closest(".twTerminalPane");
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
    let disposed = false;
    const term = new Terminal({
      cursorBlink: false,
      disableStdin: true,
      fontFamily: '"SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.24,
      scrollback: 12000,
      theme: {
        background: "#0e1512",
        foreground: "#dce9e2",
        selectionBackground: "#325c4d",
        black: "#0e1512",
        red: "#ef8f82",
        green: "#95d4ae",
        yellow: "#e8ca82",
        blue: "#92b8e1",
        magenta: "#d3a6d4",
        cyan: "#8bd7cc",
        white: "#edf5f1",
        brightBlack: "#62786e",
        brightRed: "#ffaaa0",
        brightGreen: "#b9edcc",
        brightYellow: "#f6dea0",
        brightBlue: "#bcd3f1",
        brightMagenta: "#e5c1e6",
        brightCyan: "#b5eee7",
        brightWhite: "#ffffff"
      }
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    terminalRef.current = term;
    fitRef.current = fit;
    const selectionSubscription = term.onSelectionChange(() => setHasSelection(term.hasSelection()));
    const handleClipboardKey = (event) => {
      const action = resolveTerminalClipboardAction(event, term.hasSelection());
      if (!action || action === "paste") return;
      event.preventDefault();
      event.stopPropagation();
      if (action === "copy") copySelection();
      else if (action === "select-all") selectAllTerminal();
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
    containerRef.current.addEventListener("copy", handleNativeCopy, true);
    const draw = () => {
      if (disposed) return;
      try { fit.fit(); } catch {}
      term.reset();
      if (loading) {
        term.writeln("\x1b[38;5;109m正在加载历史记录…\x1b[0m");
        return;
      }
      if (history?.data) {
        term.write(decodeBase64(history.data));
        if (history.truncated) term.writeln("\r\n\x1b[38;5;109m[较早的终端输出已截断]\x1b[0m");
        return;
      }
      const cwd = pane.cwd || "~";
      term.writeln(`\x1b[38;5;109m${cwd}\x1b[0m`);
      term.writeln("\x1b[38;5;60m预览模式 · 尚未运行，历史输出会在运行后保留在这里\x1b[0m");
      term.write(`\r\n${shortPath(cwd, 80)} % `);
    };
    requestAnimationFrame(draw);
    const observer = new ResizeObserver(() => requestAnimationFrame(draw));
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      selectionSubscription.dispose();
      containerRef.current?.removeEventListener("keydown", handleClipboardKey, true);
      containerRef.current?.removeEventListener("copy", handleNativeCopy, true);
      if (clipboardTimerRef.current) window.clearTimeout(clipboardTimerRef.current);
      disposed = true;
      if (fitRef.current === fit) fitRef.current = null;
      if (terminalRef.current === term) terminalRef.current = null;
      term.dispose();
    };
  }, [pane.id, history?.data, history?.truncated, loading]);
  return (
    <article className="twTerminalPane active historyPane" onMouseDown={() => setClipboardMenu(null)}>
      <header>
        <div><span className="twStatusDot closed" /><strong>{pane.title || basename(pane.cwd)}</strong><small title={pane.cwd}>{shortPath(pane.cwd, 42)}</small></div>
        <div className="twPaneActions"><span className="twHistoryBadge">历史记录</span><button type="button" className="twHistoryHeaderButton" onClick={onActivate} disabled={activating}>{activating ? <LoaderCircle size={12} className="spin" /> : <Play size={12} />}<span>{activating ? "正在激活" : "激活终端"}</span></button><button type="button" onClick={copySelection} disabled={!hasSelection} title={`复制选中内容（${terminalClipboardShortcutLabel("copy")}）`}><Copy size={13} /></button></div>
      </header>
      <div className="twTerminalCanvas" ref={containerRef} onContextMenu={openClipboardMenu} />
      <TerminalClipboardMenu menu={clipboardMenu} hasSelection={hasSelection} canPaste={false} onCopy={copySelection} onPaste={() => {}} onSelectAll={selectAllTerminal} onClose={() => setClipboardMenu(null)} />
      <div className="twHistoryContinueBar"><div><strong>这是历史输出，终端尚未运行</strong><span>激活后即可输入字符，并按 ↑ 调用 shell 历史命令。不会重跑终端组的启动命令。</span></div><button type="button" onClick={onActivate} disabled={activating}>{activating ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}<span>{activating ? "正在激活" : "继续使用终端"}</span></button></div>
      <footer><span><Circle size={6} />历史只读 · 可激活</span><span>{pane.title}</span><span className={clipboardFeedback ? "twClipboardFeedback" : ""}>{clipboardFeedback || "UTF-8"}</span></footer>
    </article>
  );
}

function runtimeFromSessions(group, sessions, preferredSessionId = "") {
  const tabs = (group?.tabs || []).map((tab) => {
    const panes = (tab.panes || []).map((pane) => {
      const session = sessions.find((item) => item.paneId === pane.id);
      return session ? {
        sessionId: session.id,
        paneId: pane.id,
        title: pane.title || session.title,
        cwd: pane.cwd || session.cwd,
        command: pane.command,
        sourceGroupId: pane.sourceGroupId,
        sourceCommandId: pane.sourceCommandId,
        status: session.status
      } : null;
    }).filter(Boolean);
    const preferredPane = panes.find((pane) => pane.sessionId === preferredSessionId);
    return {
      key: tab.id,
      title: tab.title || tab.panes?.[0]?.title || "终端",
      layout: tab.layout || "columns",
      panes,
      activeSessionId: (preferredPane || panes[0])?.sessionId || ""
    };
  }).filter((tab) => tab.panes.length);
  const preferredTab = tabs.find((tab) => tab.panes.some((pane) => pane.sessionId === preferredSessionId));
  return {
    groupId: group?.id || "",
    mode: group?.mode,
    tabs,
    activeTabKey: (preferredTab || tabs[0])?.key || ""
  };
}

function selectRuntimeSession(runtime, sessionId) {
  const tab = runtime?.tabs.find((item) => item.panes.some((pane) => pane.sessionId === sessionId));
  if (!tab) return runtime;
  return {
    ...runtime,
    activeTabKey: tab.key,
    tabs: runtime.tabs.map((item) => item.key === tab.key ? { ...item, activeSessionId: sessionId } : item)
  };
}

export default function TerminalWorkspace({ launchRequest, onConsumeLaunch, embedded = false, businessGroupId = "", focusGroupId = "", onGroupsChange, onActiveGroupChange, onActiveSessionChange, onExit }) {
  const [groups, setGroups] = useState([]);
  const [liveSessions, setLiveSessions] = useState([]);
  const [runtimeGroups, setRuntimeGroups] = useState({});
  const [activeGroupId, setActiveGroupIdState] = useState(focusGroupId || "");
  const [previewTabKey, setPreviewTabKey] = useState("");
  const [historyByPane, setHistoryByPane] = useState({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newModal, setNewModal] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState("");
  const [focusRequest, setFocusRequest] = useState(null);
  const launchNonceRef = useRef("");
  const previousFocusGroupRef = useRef(focusGroupId || "");

  const activeGroup = groups.find((group) => group.id === activeGroupId) || null;
  const runtime = runtimeGroups[activeGroupId] || null;
  const activeTab = runtime?.tabs.find((tab) => tab.key === runtime.activeTabKey) || runtime?.tabs[0] || null;
  const activePane = activeTab?.panes.find((pane) => pane.sessionId === activeTab.activeSessionId) || activeTab?.panes[0] || null;
  const previewTab = activeGroup?.tabs?.find((tab) => tab.id === previewTabKey) || activeGroup?.tabs?.[0] || null;
  const displayTab = runtime ? activeTab : previewTab;
  const visibleGroups = useMemo(() => embedded && businessGroupId ? groups.filter((group) => group.sourceGroupId === businessGroupId) : groups, [groups, embedded, businessGroupId]);
  const filteredGroups = useMemo(() => {
    const text = search.trim().toLowerCase();
    if (!text) return visibleGroups;
    return visibleGroups.filter((group) => `${group.name}\n${group.description}`.toLowerCase().includes(text));
  }, [visibleGroups, search]);

  function selectGroup(groupId) {
    const nextGroupId = String(groupId || "");
    setActiveGroupIdState(nextGroupId);
    onActiveGroupChange?.(nextGroupId);
  }

  async function load({ silent = false } = {}) {
    if (!silent) setLoading(true);
    try {
      const [nextGroups, terminalState] = await Promise.all([
        api.get("/api/terminal-groups"),
        api.get("/api/local-terminal/state")
      ]);
      setGroups(nextGroups);
      setLiveSessions(terminalState.sessions || []);
      setRuntimeGroups((current) => {
        const hydrated = { ...current };
        for (const group of nextGroups) {
          if (hydrated[group.id]) {
            const liveIds = new Set((terminalState.sessions || []).map((session) => session.id));
            hydrated[group.id] = {
              ...hydrated[group.id],
              tabs: hydrated[group.id].tabs.map((tab) => ({ ...tab, panes: tab.panes.filter((pane) => liveIds.has(pane.sessionId)) })).filter((tab) => tab.panes.length)
            };
            if (!hydrated[group.id].tabs.length) delete hydrated[group.id];
            continue;
          }
          const sessions = (terminalState.sessions || []).filter((session) => session.terminalGroupId === group.id);
          if (!sessions.length) continue;
          const tabs = group.tabs.map((tab) => ({
            key: tab.id,
            title: tab.title || tab.panes?.[0]?.title || "终端",
            layout: tab.layout || "columns",
            panes: (tab.panes || []).map((pane) => {
              const session = sessions.find((item) => item.paneId === pane.id);
              return session ? { sessionId: session.id, paneId: pane.id, title: pane.title || session.title, cwd: pane.cwd || session.cwd, command: pane.command, sourceGroupId: pane.sourceGroupId, sourceCommandId: pane.sourceCommandId, status: session.status } : null;
            }).filter(Boolean),
            activeSessionId: ""
          })).filter((tab) => tab.panes.length);
          if (tabs.length) hydrated[group.id] = { groupId: group.id, mode: group.mode, tabs: tabs.map((tab) => ({ ...tab, activeSessionId: tab.panes[0]?.sessionId || "" })), activeTabKey: tabs[0].key };
        }
        return hydrated;
      });
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(() => load({ silent: true }), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    onGroupsChange?.(groups);
  }, [groups]);

  useEffect(() => {
    if (loading || focusGroupId === previousFocusGroupRef.current) return;
    previousFocusGroupRef.current = focusGroupId;
    if (!focusGroupId) return;
    const group = groups.find((item) => item.id === focusGroupId);
    if (group) selectGroup(group.id);
  }, [focusGroupId, loading, groups]);

  useEffect(() => {
    if (!activeGroup || !activePane) return;
    onActiveSessionChange?.({
      sessionId: activePane.sessionId,
      terminalGroupId: activeGroup.id,
      businessGroupId: activeGroup.sourceGroupId || ""
    });
  }, [activeGroup?.id, activePane?.sessionId]);

  useEffect(() => {
    setPreviewTabKey(activeGroup?.tabs?.[0]?.id || "");
    if (!activeGroup || runtimeGroups[activeGroup.id]) {
      setHistoryByPane({});
      return;
    }
    let live = true;
    setHistoryLoading(true);
    api.get(`/api/terminal-groups/${encodeURIComponent(activeGroup.id)}/history`)
      .then((result) => { if (live) setHistoryByPane(result.panes || {}); })
      .catch(() => { if (live) setHistoryByPane({}); })
      .finally(() => { if (live) setHistoryLoading(false); });
    return () => { live = false; };
  }, [activeGroupId, runtimeGroups]);

  async function createSession({ cwd, command, terminalGroupId, paneId, title, commandGroupId, commandId }) {
    return api.post("/api/local-terminal/sessions", {
      cwd: cwd || undefined,
      initialCommand: command || undefined,
      terminalGroupId,
      paneId,
      title,
      groupId: commandGroupId || undefined,
      commandId: commandId || undefined,
      cols: 130,
      rows: 34
    });
  }

  async function startGroup(group) {
    setBusy(`open:${group.id}`);
    try {
      await api.post(`/api/terminal-groups/${encodeURIComponent(group.id)}/opened`);
      const tabs = [];
      for (const tab of group.tabs || []) {
        const panes = [];
        for (const pane of tab.panes || []) {
          const session = await createSession({
            cwd: pane.cwd,
            command: pane.command,
            terminalGroupId: group.id,
            paneId: pane.id,
            title: pane.title,
            commandGroupId: pane.sourceGroupId,
            commandId: pane.sourceCommandId
          });
          panes.push({ sessionId: session.id, paneId: pane.id, title: pane.title || session.title, cwd: session.cwd, command: pane.command, sourceGroupId: pane.sourceGroupId, sourceCommandId: pane.sourceCommandId, status: session.status });
        }
        tabs.push({ key: tab.id || makeId(), title: tab.title || panes[0]?.title || "终端", layout: tab.layout || "columns", panes, activeSessionId: panes[0]?.sessionId || "" });
      }
      setRuntimeGroups((current) => ({ ...current, [group.id]: { groupId: group.id, mode: group.mode, tabs, activeTabKey: tabs[0]?.key || "" } }));
      selectGroup(group.id);
      setGroups((current) => current.map((item) => item.id === group.id ? { ...item, lastOpenedAt: new Date().toISOString(), runCount: (item.runCount || 0) + 1 } : item));
      setNotice(`终端组「${group.name}」已启动`);
    } catch (startError) {
      setError(startError.message);
    } finally {
      setBusy("");
    }
  }

  async function activateHistoryGroup(group) {
    if (!group) return false;
    if (runtimeGroups[group.id]) {
      selectGroup(group.id);
      setFocusRequest({ sessionId: runtimeGroups[group.id].tabs[0]?.activeSessionId || "", nonce: Date.now() });
      return true;
    }
    setBusy(`activate:${group.id}`);
    const createdSessions = [];
    try {
      await api.post(`/api/terminal-groups/${encodeURIComponent(group.id)}/opened`);
      for (const tab of group.tabs || []) {
        for (const pane of tab.panes || []) {
          const session = await createSession({
            cwd: pane.cwd,
            terminalGroupId: group.id,
            paneId: pane.id,
            title: pane.title,
            commandGroupId: pane.sourceGroupId,
            commandId: ""
          });
          createdSessions.push(session);
        }
      }
      const nextRuntime = runtimeFromSessions(group, createdSessions);
      if (!nextRuntime.tabs.length) throw new Error("没有可激活的终端窗格");
      setRuntimeGroups((current) => ({ ...current, [group.id]: nextRuntime }));
      setLiveSessions((current) => [...current.filter((session) => !createdSessions.some((created) => created.id === session.id)), ...createdSessions]);
      selectGroup(group.id);
      setFocusRequest({ sessionId: nextRuntime.tabs[0]?.activeSessionId || "", nonce: Date.now() });
      setGroups((current) => current.map((item) => item.id === group.id ? { ...item, lastOpenedAt: new Date().toISOString(), runCount: (item.runCount || 0) + 1 } : item));
      setNotice("终端已激活：历史输出已恢复，可直接输入并使用 ↑ 调用历史命令");
      return true;
    } catch (activateError) {
      await Promise.all(createdSessions.map((session) => api.delete(`/api/local-terminal/sessions/${encodeURIComponent(session.id)}`).catch(() => {})));
      setError(activateError.message);
      return false;
    } finally {
      setBusy("");
    }
  }

  async function reuseCurrentSession(request) {
    if (!request?.reuseExisting || request.items?.length !== 1) return false;
    const terminalState = await api.get("/api/local-terminal/state");
    const sessions = terminalState.sessions || [];
    const groupSessions = request.sourceGroupId
      ? sessions.filter((session) => groups.some((group) => group.id === session.terminalGroupId && group.sourceGroupId === request.sourceGroupId))
      : sessions;
    const ordered = [...groupSessions].sort((left, right) => String(right.lastStartedAt || right.startedAt).localeCompare(String(left.lastStartedAt || left.startedAt)));
    const session = sessions.find((item) => item.id === request.targetSessionId)
      || ordered.find((item) => item.status === "connected")
      || ordered[0];
    if (!session) return false;
    const group = groups.find((item) => item.id === session.terminalGroupId);
    if (!group) return false;
    setRuntimeGroups((current) => {
      const existing = current[group.id];
      return {
        ...current,
        [group.id]: existing ? selectRuntimeSession(existing, session.id) : runtimeFromSessions(group, sessions, session.id)
      };
    });
    selectGroup(group.id);
    setFocusRequest({ sessionId: session.id, nonce: Date.now() });
    const item = request.items[0];
    await api.post(`/api/local-terminal/sessions/${encodeURIComponent(session.id)}/run`, {
      cwd: item.cwd || "",
      command: item.command || "",
      groupId: item.sourceGroupId || "",
      commandId: item.sourceCommandId || ""
    });
    setNotice("命令已发送到当前终端");
    return true;
  }

  function openGroup(group) {
    selectGroup(group.id);
  }

  async function createGroup(definition) {
    setBusy("create-group");
    try {
      const group = await api.post("/api/terminal-groups", definition);
      setGroups((current) => [group, ...current]);
      setNewModal(false);
      selectGroup(group.id);
      setNotice("终端组已创建；点击“运行终端组”后才会执行启动命令");
    } catch (createError) {
      setError(createError.message);
      throw createError;
    } finally {
      setBusy("");
    }
  }

  async function updateGroupDetails(groupId, details) {
    const saved = await api.patch(`/api/terminal-groups/${encodeURIComponent(groupId)}`, details);
    setGroups((current) => current.map((group) => group.id === saved.id ? saved : group));
    setNotice("终端组名称和说明已更新");
    return saved;
  }

  async function saveLayout() {
    if (!activeGroup || !runtime) return;
    setBusy("save-layout");
    try {
      const tabs = runtime.tabs.map((tab) => ({
        id: tab.key,
        title: tab.title,
        layout: tab.layout,
        panes: tab.panes.map((pane) => ({ id: pane.paneId || makeId(), title: pane.title, cwd: pane.cwd, command: pane.command || "", sourceGroupId: pane.sourceGroupId || "", sourceCommandId: pane.sourceCommandId || "" }))
      }));
      const saved = await api.patch(`/api/terminal-groups/${encodeURIComponent(activeGroup.id)}`, {
        name: activeGroup.name,
        description: activeGroup.description,
        mode: activeGroup.mode,
        tabs
      });
      setGroups((current) => current.map((group) => group.id === saved.id ? saved : group));
      setNotice("终端组布局已保存");
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy("");
    }
  }

  async function restartGroup() {
    if (!activeGroup || !runtime) return;
    if (!window.confirm(`重新启动「${activeGroup.name}」？当前终端会话会关闭。`)) return;
    await Promise.all(runtime.tabs.flatMap((tab) => tab.panes.map((pane) => api.delete(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}`).catch(() => {}))));
    setRuntimeGroups((current) => {
      const next = { ...current };
      delete next[activeGroup.id];
      return next;
    });
    await startGroup(activeGroup);
  }

  async function closeRuntime() {
    if (!activeGroup || !runtime) return;
    await Promise.all(runtime.tabs.flatMap((tab) => tab.panes.map((pane) => api.delete(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}`).catch(() => {}))));
    setRuntimeGroups((current) => {
      const next = { ...current };
      delete next[activeGroup.id];
      return next;
    });
    selectGroup("");
  }

  async function deleteGroup(group) {
    if (!window.confirm(`删除终端组「${group.name}」？终端组定义会删除，当前运行中的会话也会关闭。`)) return;
    const live = runtimeGroups[group.id];
    if (live) await Promise.all(live.tabs.flatMap((tab) => tab.panes.map((pane) => api.delete(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}`).catch(() => {}))));
    try {
      await api.delete(`/api/terminal-groups/${encodeURIComponent(group.id)}`);
      setGroups((current) => current.filter((item) => item.id !== group.id));
      setRuntimeGroups((current) => {
        const next = { ...current };
        delete next[group.id];
        return next;
      });
      if (activeGroupId === group.id) selectGroup("");
    } catch (deleteError) {
      setError(deleteError.message);
    }
  }

  async function addTab() {
    if (!activeGroup || !runtime) return;
    setBusy("add-tab");
    try {
      const session = await createSession({ cwd: activePane?.cwd || "", terminalGroupId: activeGroup.id, paneId: makeId(), title: `终端 ${runtime.tabs.length + 1}` });
      setRuntimeGroups((current) => ({
        ...current,
        [activeGroup.id]: {
          ...runtime,
          tabs: [...runtime.tabs, { key: makeId(), title: `终端 ${runtime.tabs.length + 1}`, layout: "columns", panes: [{ sessionId: session.id, paneId: session.paneId, title: session.title, cwd: session.cwd, command: "", sourceGroupId: "", sourceCommandId: "", status: session.status }], activeSessionId: session.id }]
        }
      }));
    } catch (tabError) {
      setError(tabError.message);
    } finally {
      setBusy("");
    }
  }

  async function splitPane(direction, sourcePane) {
    if (!activeGroup || !runtime || !activeTab) return;
    if (activeTab.panes.length >= 4) {
      setError("一个终端标签最多 4 个窗格");
      return;
    }
    setBusy("split");
    try {
      const session = await createSession({ cwd: sourcePane?.cwd || activePane?.cwd || "", terminalGroupId: activeGroup.id, paneId: makeId(), title: sourcePane?.title || "终端" });
      setRuntimeGroups((current) => ({
        ...current,
        [activeGroup.id]: {
          ...runtime,
          tabs: runtime.tabs.map((tab) => {
            if (tab.key !== activeTab.key) return tab;
            const panes = [...tab.panes, { sessionId: session.id, paneId: session.paneId, title: session.title, cwd: session.cwd, command: "", sourceGroupId: "", sourceCommandId: "", status: session.status }];
            return { ...tab, panes, activeSessionId: session.id, layout: panes.length >= 3 ? "grid" : direction === "down" ? "rows" : "columns" };
          })
        }
      }));
    } catch (splitError) {
      setError(splitError.message);
    } finally {
      setBusy("");
    }
  }

  async function wakePane(pane) {
    if (!activeGroup) return false;
    setBusy(`wake:${pane.sessionId}`);
    try {
      let session = null;
      let replacementId = "";
      try {
        session = await api.post(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}/restart`);
      } catch {
        session = await createSession({
          cwd: pane.cwd,
          terminalGroupId: activeGroup.id,
          paneId: pane.paneId,
          title: pane.title,
          commandGroupId: pane.sourceGroupId,
          commandId: ""
        });
        replacementId = session.id;
      }
      const nextSessionId = replacementId || pane.sessionId;
      setRuntimeGroups((current) => {
        const groupRuntime = current[activeGroup.id];
        if (!groupRuntime) return current;
        return {
          ...current,
          [activeGroup.id]: {
            ...groupRuntime,
            tabs: groupRuntime.tabs.map((tab) => ({
              ...tab,
              panes: tab.panes.map((item) => item.sessionId === pane.sessionId ? { ...item, sessionId: nextSessionId, cwd: session.cwd || item.cwd, status: "connected", error: "" } : item),
              activeSessionId: tab.activeSessionId === pane.sessionId ? nextSessionId : tab.activeSessionId
            }))
          }
        };
      });
      setNotice("终端已唤醒，历史输出仍保留在当前窗格");
      return true;
    } catch (wakeError) {
      setError(wakeError.message);
      return false;
    } finally {
      setBusy("");
    }
  }

  async function closePane(pane) {
    if (!activeGroup || !runtime || !activeTab) return;
    await api.delete(`/api/local-terminal/sessions/${encodeURIComponent(pane.sessionId)}`).catch(() => {});
    setRuntimeGroups((current) => ({
      ...current,
      [activeGroup.id]: {
        ...runtime,
        tabs: runtime.tabs.map((tab) => tab.key === activeTab.key ? { ...tab, panes: tab.panes.filter((item) => item.sessionId !== pane.sessionId), activeSessionId: tab.activeSessionId === pane.sessionId ? tab.panes.find((item) => item.sessionId !== pane.sessionId)?.sessionId || "" : tab.activeSessionId } : tab).filter((tab) => tab.panes.length)
      }
    }));
  }

  function updatePaneStatus(sessionId, status, message) {
    setRuntimeGroups((current) => {
      const next = {};
      for (const [groupId, groupRuntime] of Object.entries(current)) {
        next[groupId] = { ...groupRuntime, tabs: groupRuntime.tabs.map((tab) => ({ ...tab, panes: tab.panes.map((pane) => pane.sessionId === sessionId ? { ...pane, status, error: message || pane.error } : pane) })) };
      }
      return next;
    });
  }

  async function handleLaunch(request) {
    if (!request || !request.nonce) return;
    setBusy("launch");
    try {
      if (await reuseCurrentSession(request)) return;
      let group = null;
      if (request.groupId) group = groups.find((item) => item.id === request.groupId);
      if (!group && request.group) group = request.group;
      if (!group && request.items?.length) {
        const definition = definitionFromItems(
          request.items,
          request.mode || "tabs",
          request.name || `终端组 ${new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date())}`,
          request.description || "从我的命令批量创建",
          request.sourceGroupId || businessGroupId
        );
        group = await api.post("/api/terminal-groups", definition);
        setGroups((current) => [group, ...current]);
      }
      if (group) await startGroup(group);
    } catch (launchError) {
      setError(launchError.message);
    } finally {
      setBusy("");
      onConsumeLaunch?.();
    }
  }

  useEffect(() => {
    if (!launchRequest || loading) return;
    if (launchNonceRef.current === launchRequest.nonce) return;
    launchNonceRef.current = launchRequest.nonce;
    handleLaunch(launchRequest);
  }, [launchRequest, loading, groups]);

  return (
    <section className={`twWorkspace ${embedded ? "embedded" : ""}`}>
      {!embedded && <aside className="twRail">
        <div className="twRailBrand"><span><SquareTerminal size={20} /></span><div><strong>Terminal Deck</strong><small>终端台 · 会话组</small></div><button type="button" onClick={() => load({ silent: true })}><RefreshCw size={14} /></button></div>
        <label className="twRailSearch"><Search size={14} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索终端组" /></label>
        <button type="button" className="twNewGroup" onClick={() => setNewModal(true)}><Plus size={15} /><span>新建终端组</span></button>
        <div className="twRailSection"><span>会话组</span><small>{groups.length}</small></div>
        <div className="twGroupList">
          {filteredGroups.map((group) => {
            const counts = groupCounts(group);
            const live = Boolean(runtimeGroups[group.id]);
            return <button type="button" key={group.id} className={`twGroupItem ${activeGroupId === group.id ? "active" : ""}`} onClick={() => openGroup(group)}><span className={`twGroupGlyph ${live ? "live" : ""}`}>{group.mode === "split" ? <Columns2 size={15} /> : <SquareTerminal size={15} />}</span><span className="twGroupCopy"><strong>{group.name}</strong><small>{group.mode === "split" ? "分栏" : "多 Tab"} · {counts.tabs} tabs · {counts.panes} panes</small></span><span className="twGroupMeta">{live ? <i /> : null}<small>{relativeTime(group.lastOpenedAt)}</small></span><span className="twGroupDelete" role="button" tabIndex={0} onClick={(event) => { event.stopPropagation(); deleteGroup(group); }} onKeyDown={(event) => { if (event.key === "Enter") deleteGroup(group); }}><Trash2 size={12} /></span></button>;
          })}
          {!filteredGroups.length && <div className="twRailEmpty">还没有终端组。新建一个，或从“我的命令”多选命令批量创建。</div>}
        </div>
        <div className="twRailFooter"><span className="twLiveDot" /><div><strong>{Object.keys(runtimeGroups).length} 个会话组在运行</strong><small>{liveSessions.length} 个终端窗格</small></div></div>
      </aside>}

      <main className="twMain">
        {embedded && <div className="twEmbeddedNav"><div className="twEmbeddedTitle"><span><SquareTerminal size={14} /></span><div><strong>终端组</strong><small>{businessGroupId ? "当前业务分组" : "全部业务"}</small></div></div><div className="twEmbeddedGroups twEmbeddedGroupHint">{activeGroup ? activeGroup.name : (filteredGroups.length ? `${filteredGroups.length} 个终端组` : "还没有终端组")}</div><button type="button" className="twEmbeddedNew" onClick={() => setNewModal(true)}><Plus size={13} />新建</button>{onExit && <button type="button" className="twEmbeddedExit" onClick={onExit}>返回命令</button>}</div>}
        {activeGroup ? (
          <>
            <header className="twMainHeader">
              <div className="twHeaderIdentity"><span className={`twHeaderGlyph ${runtime ? "live" : ""}`}>{activeGroup.mode === "split" ? <Columns2 size={20} /> : <SquareTerminal size={20} />}</span><div><small>{activeGroup.mode === "split" ? "SPLIT SESSION" : "TAB SESSION"}</small><h2>{activeGroup.name}</h2><p>{activeGroup.description || `${groupCounts(activeGroup).panes} 个窗格 · ${groupCounts(activeGroup).commands} 条启动命令`}</p></div></div>
              <div className="twHeaderActions"><button type="button" className="twButton secondary" onClick={() => setEditingGroupId(activeGroup.id)}><Pencil size={14} /><span>编辑</span></button><button type="button" className="twButton secondary" onClick={() => load({ silent: true })}><RefreshCw size={14} /><span>刷新状态</span></button>{!runtime && <button type="button" className="twButton secondary" onClick={() => activateHistoryGroup(activeGroup)} disabled={busy === `activate:${activeGroup.id}`}>{busy === `activate:${activeGroup.id}` ? <LoaderCircle size={14} className="spin" /> : <TerminalIcon size={14} />}<span>{busy === `activate:${activeGroup.id}` ? "正在激活" : "激活终端"}</span></button>}{runtime && <button type="button" className="twButton secondary" onClick={saveLayout} disabled={busy === "save-layout"}><Check size={14} /><span>保存布局</span></button>}<button type="button" className="twButton primary" onClick={runtime ? restartGroup : () => startGroup(activeGroup)} disabled={busy.startsWith("open:") || busy === `activate:${activeGroup.id}`}><Play size={14} /><span>{runtime ? "重新运行" : "运行终端组"}</span></button><button type="button" className="twIconButton danger" onClick={() => deleteGroup(activeGroup)} title="删除终端组"><Trash2 size={15} /></button>{runtime && <button type="button" className="twIconButton" onClick={closeRuntime} title="关闭当前会话"><X size={15} /></button>}</div>
            </header>
            <div className="twSessionToolbar">
              <div className="twTabsBar">{(runtime?.tabs || activeGroup.tabs).map((tab, index) => { const key = runtime ? tab.key : tab.id; const active = runtime ? key === activeTab?.key : key === previewTab?.id; return <button type="button" key={key} className={active ? "active" : ""} onClick={() => { if (runtime) setRuntimeGroups((current) => ({ ...current, [activeGroup.id]: { ...runtime, activeTabKey: tab.key, tabs: runtime.tabs.map((item) => item.key === tab.key ? { ...item, activeSessionId: item.activeSessionId || item.panes[0]?.sessionId || "" } : item) } })); else setPreviewTabKey(tab.id); }}><span>{String(index + 1).padStart(2, "0")}</span><strong>{tab.title}</strong><small>{tab.panes.length}</small></button>; })}<button type="button" className="twAddTab" onClick={addTab} disabled={!runtime || busy === "add-tab"}><Plus size={13} /></button></div>
              <div className="twLayoutTools">{displayTab && <><button type="button" className={runtime && displayTab.layout === "columns" ? "active" : ""} onClick={() => runtime && setRuntimeGroups((current) => ({ ...current, [activeGroup.id]: { ...runtime, tabs: runtime.tabs.map((tab) => tab.key === activeTab.key ? { ...tab, layout: "columns" } : tab) } }))} title="左右分栏" disabled={!runtime}><Columns2 size={13} /></button><button type="button" className={runtime && displayTab.layout === "rows" ? "active" : ""} onClick={() => runtime && setRuntimeGroups((current) => ({ ...current, [activeGroup.id]: { ...runtime, tabs: runtime.tabs.map((tab) => tab.key === activeTab.key ? { ...tab, layout: "rows" } : tab) } }))} title="上下分栏" disabled={!runtime}><Rows2 size={13} /></button><button type="button" className={runtime && displayTab.layout === "grid" ? "active" : ""} onClick={() => runtime && setRuntimeGroups((current) => ({ ...current, [activeGroup.id]: { ...runtime, tabs: runtime.tabs.map((tab) => tab.key === activeTab.key ? { ...tab, layout: "grid" } : tab) } }))} title="网格布局" disabled={!runtime}><Grid2X2 size={13} /></button></>}</div>
            </div>
            {runtime && activeTab ? <div className={`twTerminalGrid layout-${activeTab.layout} panes-${activeTab.panes.length}`}>{activeTab.panes.map((pane) => <LiveTerminalPane key={pane.sessionId} pane={pane} active={pane.sessionId === activeTab.activeSessionId} focusToken={focusRequest?.sessionId === pane.sessionId ? focusRequest.nonce : 0} onActivate={() => setRuntimeGroups((current) => ({ ...current, [activeGroup.id]: { ...runtime, tabs: runtime.tabs.map((tab) => tab.key === activeTab.key ? { ...tab, activeSessionId: pane.sessionId } : tab) } }))} onClose={closePane} onSplit={splitPane} onStatus={updatePaneStatus} onWake={wakePane} />)}</div> : previewTab ? <div className={`twTerminalGrid layout-${previewTab.layout} panes-${previewTab.panes.length}`}>{previewTab.panes.map((pane) => <HistoricalTerminalPane key={pane.id} pane={pane} history={historyByPane[pane.id]} loading={historyLoading} activating={busy === `activate:${activeGroup.id}`} onActivate={() => activateHistoryGroup(activeGroup)} />)}</div> : null}
          </>
        ) : (
          <div className="twWelcome"><span className="twWelcomeGlyph"><SquareTerminal size={38} /></span><small>LOCAL WORKSPACE / TERMINAL GROUPS</small><h2>把一组终端保存成一个工作现场</h2><p>按任务创建终端组，保存 Tab、分栏、目录和启动命令。之后一键恢复，也可以从“我的命令”多选命令直接生成。</p><div><button type="button" className="twButton primary" onClick={() => setNewModal(true)}><Plus size={15} /><span>新建终端组</span></button>{!embedded && <button type="button" className="twButton secondary" onClick={() => load({ silent: true })}><RefreshCw size={14} /><span>刷新终端组</span></button>}</div></div>
        )}
      </main>
      {newModal && <NewTerminalGroupModal onCreate={createGroup} onClose={() => setNewModal(false)} businessGroupId={businessGroupId} />}
      {editingGroupId && activeGroup?.id === editingGroupId && <EditTerminalGroupModal group={activeGroup} onSave={(details) => updateGroupDetails(editingGroupId, details)} onClose={() => setEditingGroupId("")} />}
      {error && <div className="twToast error"><Circle size={11} /><span>{error}</span><button type="button" onClick={() => setError("")}><X size={12} /></button></div>}
      {notice && <div className="twToast"><Check size={11} /><span>{notice}</span><button type="button" onClick={() => setNotice("")}><X size={12} /></button></div>}
    </section>
  );
}
