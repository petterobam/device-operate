import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock3,
  Command,
  Copy,
  Folder,
  FolderOpen,
  History,
  LayoutGrid,
  ListFilter,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Tags,
  Trash2,
  X,
  Zap
} from "lucide-react";
import TerminalWorkspace from "./TerminalWorkspace.jsx";
import "./my-commands.css";

const EMPTY_STATE = {
  initialized: false,
  initializedAt: "",
  lastImportAt: "",
  groups: [],
  savedDirectories: [],
  histories: [],
  recent: [],
  frequent: [],
  directories: [],
  globalIntegration: {
    supported: true,
    shell: "zsh",
    installed: false,
    blockPresent: false,
    integrationPresent: false,
    repairNeeded: false,
    rcPath: "",
    sourcePath: "",
    logPath: "",
    backupPath: "",
    requiresReload: false
  },
  metrics: { executions: 0, uniqueCommands: 0, uniqueDirectories: 0, savedGroups: 0, savedCommands: 0 }
};

const GROUP_COLORS = ["#e56a45", "#277d68", "#4977a8", "#a16b37", "#8a557f", "#6c7337"];
const PERIODS = [
  { value: 7, label: "7 天" },
  { value: 30, label: "30 天" },
  { value: 90, label: "90 天" },
  { value: 0, label: "全部" }
];

async function requestJson(method, url, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(url, options);
  const text = await response.text();
  if (!text) throw new Error(response.ok ? "服务没有返回数据" : `请求失败（HTTP ${response.status}）`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(response.ok ? "服务返回了无法解析的数据" : `请求失败（HTTP ${response.status}）`);
  }
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

const api = {
  get: (url) => requestJson("GET", url),
  post: (url, payload = {}) => requestJson("POST", url, payload),
  patch: (url, payload = {}) => requestJson("PATCH", url, payload),
  delete: (url, payload) => requestJson("DELETE", url, payload)
};

function formatRelative(value) {
  if (!value) return "尚未记录";
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "尚未记录";
  const delta = Date.now() - time;
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.max(1, Math.floor(delta / 60_000))} 分钟前`;
  if (delta < 86_400_000) return `${Math.max(1, Math.floor(delta / 3_600_000))} 小时前`;
  if (delta < 7 * 86_400_000) return `${Math.max(1, Math.floor(delta / 86_400_000))} 天前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(new Date(time));
}

function basename(value) {
  if (!value) return "未记录目录";
  const parts = String(value).replace(/\/+$/, "").split("/");
  return parts.at(-1) || "/";
}

function shortCwd(value, max = 46) {
  if (!value) return "目录未记录";
  const home = value.replace(/^\/Users\/[^/]+/, "~");
  if (home.length <= max) return home;
  return `…${home.slice(-(max - 1))}`;
}

function sourceLabel(source) {
  return ({ terminal: "应用终端", "global-zsh": "全局终端", "history-zsh": "zsh 历史", "history-bash": "bash 历史", "history-fish": "fish 历史", manual: "手动记录" })[source] || source || "本机记录";
}

function ModalShell({ title, eyebrow, icon: Icon, children, onClose, wide = false }) {
  return (
    <div className="mcModalBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`mcModal ${wide ? "wide" : ""}`}>
        <div className="mcModalHeader">
          <span className="mcModalGlyph"><Icon size={19} /></span>
          <div><span>{eyebrow}</span><h3>{title}</h3></div>
          <button type="button" className="mcIconButton" onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function GroupModal({ group, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    name: group?.name || "",
    description: group?.description || "",
    color: group?.color || GROUP_COLORS[0]
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const saved = group
        ? await api.patch(`/api/my-commands/groups/${encodeURIComponent(group.id)}`, form)
        : await api.post("/api/my-commands/groups", form);
      await onSaved(saved, Boolean(group));
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }

  return (
    <ModalShell title={group ? "编辑命令分组" : "创建命令分组"} eyebrow="COMMAND GROUP" icon={BookMarked} onClose={onClose}>
      <form className="mcModalForm" onSubmit={submit}>
        <label><span>分组名称</span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="例如：发布、仓库维护、日志排查" autoFocus /></label>
        <label><span>一句话说明</span><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="这个分组适合什么场景？" /></label>
        <div className="mcColorField"><span>识别色</span><div>{GROUP_COLORS.map((color) => <button type="button" key={color} className={form.color === color ? "selected" : ""} style={{ "--swatch": color }} onClick={() => setForm((current) => ({ ...current, color }))} aria-label={`选择颜色 ${color}`} />)}</div></div>
        {error && <div className="mcInlineError">{error}</div>}
        <div className="mcModalActions"><button type="button" className="mcButton secondary" onClick={onClose}>取消</button><button type="submit" className="mcButton primary" disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}<span>{busy ? "保存中" : "保存分组"}</span></button></div>
      </form>
    </ModalShell>
  );
}

function CommandModal({ groups, command, defaultGroupId, sourceGroupId, saved = false, suggestions, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    groupId: defaultGroupId || groups[0]?.id || "",
    name: command?.name || command?.command?.split(/\s+/).slice(0, 4).join(" ") || "",
    command: command?.command || "",
    cwd: command?.cwd || "",
    description: command?.description || "",
    tags: Array.isArray(command?.tags) ? command.tags.join(", ") : command?.tags || ""
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editing = Boolean(saved && command?.id);

  async function submit(event) {
    event.preventDefault();
    if (!form.groupId) {
      setError("请先创建一个分组");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const payload = {
        name: form.name,
        command: form.command,
        cwd: form.cwd,
        description: form.description,
        tags: form.tags
      };
      const saved = editing
        ? await api.patch(`/api/my-commands/commands/${encodeURIComponent(command.id)}`, { ...payload, groupId: form.groupId })
        : await api.post(`/api/my-commands/groups/${encodeURIComponent(form.groupId)}/commands`, payload);
      await onSaved(saved, form.groupId, editing);
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }

  return (
    <ModalShell title={editing ? "编辑常用命令" : "收进我的命令"} eyebrow="COMMAND CARD" icon={Command} onClose={onClose} wide>
      <form className="mcModalForm commandForm" onSubmit={submit}>
        <div className="mcFormTwoCol">
          <label><span>名称</span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="给命令一个容易识别的名字" autoFocus /></label>
          <label><span>所属分组</span><select value={form.groupId} onChange={(event) => setForm((current) => ({ ...current, groupId: event.target.value }))}>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
        </div>
        <label><span>命令内容</span><textarea className="mcCodeInput" value={form.command} onChange={(event) => setForm((current) => ({ ...current, command: event.target.value }))} placeholder="例如：npm run build && npm test" spellCheck="false" required /></label>
        <label><span>执行目录</span><input list="mc-directory-suggestions" value={form.cwd} onChange={(event) => setForm((current) => ({ ...current, cwd: event.target.value }))} placeholder="绝对路径，例如 /Users/you/project" /><datalist id="mc-directory-suggestions">{suggestions.map((directory) => <option key={directory} value={directory} />)}</datalist></label>
        <div className="mcRecentDirectoryPicks"><span>最近目录</span>{suggestions.slice(0, 4).map((directory) => <button type="button" key={directory} onClick={() => setForm((current) => ({ ...current, cwd: directory }))}>{shortCwd(directory, 26)}</button>)}{!suggestions.length && <small>初始化历史后可从这里快速选择目录</small>}</div>
        <label><span>备注</span><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="为什么保留它？执行前要确认什么？" /></label>
        <label><span>标签</span><input value={form.tags} onChange={(event) => setForm((current) => ({ ...current, tags: event.target.value }))} placeholder="部署, 仓库, 日常" /></label>
        {error && <div className="mcInlineError">{error}</div>}
        <div className="mcModalActions"><button type="button" className="mcButton secondary" onClick={onClose}>取消</button><button type="submit" className="mcButton primary" disabled={busy || !form.command.trim()}><BookMarked size={14} /><span>{busy ? "保存中" : editing ? "保存修改" : "加入分组"}</span></button></div>
      </form>
    </ModalShell>
  );
}

function BatchTerminalModal({ group, items, onClose, onLaunch, busy }) {
  const [mode, setMode] = useState("split");
  const [name, setName] = useState(() => `${group?.name || "命令"} · ${new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date())}`);
  const chunks = Math.ceil(items.length / 4);
  return (
    <ModalShell title="创建终端组" eyebrow="MULTI-COMMAND LAUNCH" icon={SquareTerminal} onClose={onClose} wide>
      <div className="mcBatchModalBody">
        <div className="mcBatchSummary"><span><Command size={18} /></span><div><strong>{items.length} 条命令已选中</strong><p>每条命令都会携带自己的执行目录，在新终端组里同时运行。</p></div></div>
        <label className="mcBatchName"><span>终端组名称</span><input value={name} onChange={(event) => setName(event.target.value)} autoFocus /></label>
        <div className="mcBatchMode"><span>执行方式</span><div><button type="button" className={mode === "split" ? "active" : ""} onClick={() => setMode("split")}><span className="mcModeDiagram split"><i /><i /><i /><i /></span><strong>分栏同时运行</strong><small>{items.length <= 4 ? `${items.length} 个窗格在一个 Tab 中` : `自动拆成 ${chunks} 个 Tab，每个最多 4 窗格`}</small></button><button type="button" className={mode === "tabs" ? "active" : ""} onClick={() => setMode("tabs")}><span className="mcModeDiagram tabs"><i /><i /><i /></span><strong>每个命令一个 Tab</strong><small>例如构建、测试、日志各占一个终端标签</small></button></div></div>
        <div className="mcBatchPreview"><span>将执行的命令</span>{items.map((item, index) => <div key={item.id || `${item.command}-${index}`}><b>{String(index + 1).padStart(2, "0")}</b><code>{item.command}</code><small>{shortCwd(item.cwd, 42)}</small></div>)}</div>
        <div className="mcModalActions"><button type="button" className="mcButton secondary" onClick={onClose}>取消</button><button type="button" className="mcButton primary" disabled={Boolean(busy) || !name.trim()} onClick={() => onLaunch({ name: name.trim(), mode, items })}>{busy ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}<span>{busy ? "正在创建" : "创建并运行"}</span></button></div>
      </div>
    </ModalShell>
  );
}

function DirectoryModal({ directory, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({ label: directory?.label || "", path: directory?.path || "" }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSaved(await api.post("/api/my-commands/directories", form));
    } catch (submitError) {
      setError(submitError.message);
      setBusy(false);
    }
  }
  return (
    <ModalShell title="记录目录坐标" eyebrow="DIRECTORY BOOKMARK" icon={FolderOpen} onClose={onClose}>
      <form className="mcModalForm" onSubmit={submit}>
        <label><span>显示名称</span><input value={form.label} onChange={(event) => setForm((current) => ({ ...current, label: event.target.value }))} placeholder="例如：主站仓库" /></label>
        <label><span>目录路径</span><input value={form.path} onChange={(event) => setForm((current) => ({ ...current, path: event.target.value }))} placeholder="绝对路径或以 ~ 开头" autoFocus /></label>
        {error && <div className="mcInlineError">{error}</div>}
        <div className="mcModalActions"><button type="button" className="mcButton secondary" onClick={onClose}>取消</button><button type="submit" className="mcButton primary" disabled={busy}><Folder size={14} /><span>{busy ? "保存中" : "保存目录"}</span></button></div>
      </form>
    </ModalShell>
  );
}

function GlobalListenerModal({ status, busy, error, onInstall, onUninstall, onClose }) {
  const installed = Boolean(status?.installed);
  const repairNeeded = Boolean(status?.repairNeeded);
  return (
    <ModalShell title="全局命令监听" eyebrow="GLOBAL SHELL HOOK" icon={Radio} onClose={onClose} wide>
      <div className="mcGlobalModalBody">
        <div className={`mcGlobalHero ${installed ? "installed" : ""}`}>
          <span className="mcGlobalHeroIcon"><Radio size={20} /></span>
          <div><strong>{installed ? "所有新的 zsh 终端都在监听" : repairNeeded ? "监听脚本需要修复" : "目前只记录应用内终端"}</strong><p>{installed ? "Terminal、Warp、iTerm、VS Code 等终端只要加载 ~/.zshrc，就会记录命令与执行前目录。" : "安装一个可随时卸载的 zsh 管理块后，外部终端执行的命令也会进入同一套统计。"}</p></div>
          <span className={`mcGlobalState ${installed ? "on" : ""}`}>{installed ? "ACTIVE" : "OFF"}</span>
        </div>
        <div className="mcGlobalFacts">
          <div><span>监听 Shell</span><strong>zsh interactive</strong></div>
          <div><span>记录字段</span><strong>命令 · PWD · 时间 · 来源</strong></div>
          <div><span>新终端生效</span><strong>{installed ? "已启用" : "安装后"}</strong></div>
        </div>
        <div className="mcGlobalPaths">
          <span>注入入口</span><code>{status?.rcPath || "~/.zshrc"}</code>
          <span>监听脚本</span><code>{status?.sourcePath || "等待安装"}</code>
          <span>命令日志</span><code>{status?.logPath || "等待安装"}</code>
        </div>
        <div className="mcGlobalSafety"><ShieldCheck size={16} /><p>只追加上下文标记包围的管理块，不改写原有配置；安装前保留一次 `~/.zshrc` 备份。监听只记录命令、执行前目录、时间与来源，不修改、不代理命令执行，也不会上传。</p></div>
        {status?.backupPresent && <div className="mcGlobalBackup">原配置备份：<code>{status.backupPath}</code></div>}
        {error && <div className="mcInlineError">{error}</div>}
        <div className="mcModalActions mcGlobalModalActions">
          <button type="button" className="mcButton secondary" onClick={onClose}>关闭</button>
          {installed && <button type="button" className="mcButton secondary dangerText" onClick={onUninstall} disabled={Boolean(busy)}><Trash2 size={14} /><span>{busy === "global-uninstall" ? "卸载中" : "卸载监听"}</span></button>}
          <button type="button" className="mcButton primary" onClick={onInstall} disabled={Boolean(busy)}>{busy === "global-install" ? <LoaderCircle size={14} className="spin" /> : <Radio size={14} />}<span>{installed ? "重新安装 / 修复" : "安装全局监听"}</span></button>
        </div>
        <small className="mcGlobalReloadNote">已经打开的 shell 不会自动热加载。请新开终端，或在当前终端执行 <code>source ~/.zshrc</code>。</small>
      </div>
    </ModalShell>
  );
}

function CommandRow({ item, index, kind, selected, selectable, checked, onToggleSelect, onClick, onRun, onSave, onEdit, onDelete }) {
  const isSaved = kind === "saved";
  const count = isSaved ? item.runCount || 0 : item.count || 1;
  const sourceText = item.sources?.length ? item.sources.map(sourceLabel).join(" / ") : sourceLabel(item.source);
  return (
    <div className={`mcCommandRow ${selected ? "selected" : ""} ${isSaved ? "saved" : ""} ${selectable ? "selectable" : ""}`} role="button" tabIndex={0} onClick={onClick} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onClick(); }}>
      {selectable && <label className="mcCheckCell" onClick={(event) => event.stopPropagation()}><input type="checkbox" checked={checked} onChange={() => onToggleSelect?.(item)} aria-label={`选择 ${item.name}`} /></label>}
      <span className="mcRank">{kind === "frequent" ? String(index + 1).padStart(2, "0") : isSaved ? <BookMarked size={13} /> : <Clock3 size={13} />}</span>
      <span className="mcCommandBody">
        <span className="mcCommandLine"><code>{item.command}</code><span className="mcSourceChip">{isSaved ? item.name : sourceText}</span></span>
        <span className="mcCommandMeta"><span><Folder size={11} />{shortCwd(item.cwd, 54)}</span><span>{isSaved ? `${item.runCount || 0} 次复用` : kind === "frequent" ? `${count} 次执行` : formatRelative(item.timestamp)}</span></span>
        {isSaved && (item.description || item.tags?.length > 0) && <span className="mcCommandContext">
          {item.description && <span className="mcCommandNote" title={item.description}><b>备注</b>{item.description}</span>}
          {item.tags?.length > 0 && <span className="mcCommandTags" aria-label="命令标签">{item.tags.map((tag) => <span className="mcCommandTag" key={tag}><Tags size={9} />{tag}</span>)}</span>}
        </span>}
      </span>
      <span className="mcRowActions">
        <button type="button" className="mcRowAction primary" onClick={(event) => { event.stopPropagation(); onRun(item); }} title="在终端运行"><Play size={12} /></button>
        <button type="button" className="mcRowAction" onClick={(event) => { event.stopPropagation(); isSaved ? onEdit(item) : onSave(item); }} title={isSaved ? "编辑" : "加入分组"}>{isSaved ? <Pencil size={12} /> : <Plus size={12} />}</button>
        {isSaved && <button type="button" className="mcRowAction danger" onClick={(event) => { event.stopPropagation(); onDelete(item); }} title="删除"><Trash2 size={12} /></button>}
      </span>
    </div>
  );
}

export default function MyCommandsWorkspace() {
  const [data, setData] = useState(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [periodDays, setPeriodDays] = useState(30);
  const [view, setView] = useState({ kind: "frequent" });
  const [selectedKey, setSelectedKey] = useState("");
  const [groupModal, setGroupModal] = useState(null);
  const [commandModal, setCommandModal] = useState(null);
  const [directoryModal, setDirectoryModal] = useState(false);
  const [globalModal, setGlobalModal] = useState(false);
  const [selectedCommandIds, setSelectedCommandIds] = useState(() => new Set());
  const [batchModal, setBatchModal] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState("commands");
  const [terminalLaunchRequest, setTerminalLaunchRequest] = useState(null);
  const [terminalGroups, setTerminalGroups] = useState([]);
  const [selectedTerminalGroupId, setSelectedTerminalGroupId] = useState("");
  const searchTimerRef = useRef(null);
  const activeTerminalSessionRef = useRef(null);

  const activeGroup = view.kind === "group" ? data.groups.find((group) => group.id === view.groupId) : null;
  const terminalGroupsBySource = useMemo(() => {
    const groups = new Map();
    for (const group of terminalGroups) {
      const sourceGroupId = group.sourceGroupId || "";
      if (!groups.has(sourceGroupId)) groups.set(sourceGroupId, []);
      groups.get(sourceGroupId).push(group);
    }
    return groups;
  }, [terminalGroups]);
  const unassignedTerminalGroups = terminalGroupsBySource.get("") || [];
  const directorySuggestions = useMemo(() => {
    const values = [...data.directories.map((item) => item.cwd), ...data.savedDirectories.map((item) => item.path)].filter(Boolean);
    return [...new Set(values)];
  }, [data.directories, data.savedDirectories]);

  const activeRows = useMemo(() => {
    if (view.kind === "group") {
      const text = query.trim().toLowerCase();
      return (activeGroup?.commands || [])
        .filter((item) => !text || `${item.name}\n${item.command}\n${item.cwd}\n${item.description}\n${(item.tags || []).join(" ")}`.toLowerCase().includes(text))
        .map((item) => ({ ...item, rowKey: `saved:${item.id}` }));
    }
    if (view.kind === "directory") {
      const seen = new Set();
      return [...data.frequent, ...data.recent]
        .filter((item) => item.cwd === view.cwd)
        .filter((item) => {
          const key = `${item.cwd}\0${item.command}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((item, index) => ({ ...item, count: item.count || data.recent.filter((entry) => entry.cwd === item.cwd && entry.command === item.command).length || 1, rowKey: `dir:${view.cwd}:${index}:${item.command}` }));
    }
    const rows = view.kind === "recent" ? data.recent : data.frequent;
    return rows.map((item, index) => ({ ...item, rowKey: `stat:${item.cwd}:${item.command}:${index}` }));
  }, [activeGroup, data.frequent, data.recent, query, view]);

  const selectedItem = useMemo(() => activeRows.find((item) => item.rowKey === selectedKey) || null, [activeRows, selectedKey]);
  const selectedCommands = useMemo(() => (activeGroup?.commands || []).filter((item) => selectedCommandIds.has(item.id)), [activeGroup, selectedCommandIds]);
  const allCommandsSelected = Boolean(activeRows.length) && activeRows.every((item) => selectedCommandIds.has(item.id));
  const globalIntegration = data.globalIntegration || EMPTY_STATE.globalIntegration;

  const viewTitle = activeGroup?.name || (view.kind === "recent" ? "最近执行" : view.kind === "directory" ? basename(view.cwd) : "高频命令");
  const viewDescription = activeGroup?.description || (view.kind === "recent" ? "按时间回看最近做过什么，并保留命令发生时的目录。" : view.kind === "directory" ? shortCwd(view.cwd, 80) : "相似命令与目录会合并计数。频率不是重点，可复用才是。");

  async function load({ silent = false } = {}) {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const params = new URLSearchParams({ periodDays: String(periodDays), limit: "100" });
      if (query.trim()) params.set("query", query.trim());
      const [next, nextTerminalGroups] = await Promise.all([
        api.get(`/api/my-commands/state?${params.toString()}`),
        api.get("/api/terminal-groups")
      ]);
      setData(next);
      setTerminalGroups(nextTerminalGroups);
      setError("");
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    load();
  }, [periodDays]);

  useEffect(() => {
    if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
    searchTimerRef.current = window.setTimeout(() => load({ silent: true }), 220);
    return () => window.clearTimeout(searchTimerRef.current);
  }, [query]);

  useEffect(() => {
    const timer = window.setInterval(() => load({ silent: true }), 8000);
    return () => window.clearInterval(timer);
  }, [periodDays, query]);

  useEffect(() => {
    setSelectedCommandIds(new Set());
    setBatchModal(false);
  }, [view.kind, view.groupId]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function initialize(importHistory = true, installGlobal = true) {
    setBusy(importHistory ? "initialize-history" : "initialize-terminal");
    setError("");
    try {
      const result = await api.post("/api/my-commands/initialize", { importHistory, installGlobal });
      await load({ silent: true });
      if (installGlobal && result.globalIntegration?.installed) {
        setNotice(importHistory ? `全局监听已开启，读取 ${result.historyRecords} 条 shell 历史` : "全局 zsh 监听已开启");
      } else {
        setNotice(importHistory ? `索引已建立，读取 ${result.historyRecords} 条 shell 历史` : "应用内终端采集已启用");
      }
    } catch (initializeError) {
      setError(initializeError.message);
    } finally {
      setBusy("");
    }
  }

  async function installGlobalListener() {
    setBusy("global-install");
    setError("");
    try {
      const status = await api.post("/api/my-commands/integration/install");
      await load({ silent: true });
      setNotice(status.repairNeeded ? "全局监听已重新安装" : "全局 zsh 监听已开启");
    } catch (installError) {
      setError(installError.message);
    } finally {
      setBusy("");
    }
  }

  async function uninstallGlobalListener() {
    if (!window.confirm("卸载全局 zsh 命令监听？已经记录的数据不会删除，之后只记录应用内终端。")) return;
    setBusy("global-uninstall");
    setError("");
    try {
      await api.post("/api/my-commands/integration/uninstall");
      await load({ silent: true });
      setNotice("全局命令监听已卸载");
    } catch (uninstallError) {
      setError(uninstallError.message);
    } finally {
      setBusy("");
    }
  }

  async function importHistory() {
    setBusy("import");
    try {
      const result = await api.post("/api/my-commands/import-history");
      await load({ silent: true });
      setNotice(`已补充 ${result.imported} 条历史命令`);
    } catch (importError) {
      setError(importError.message);
    } finally {
      setBusy("");
    }
  }

  async function ensureDefaultGroup() {
    if (data.groups[0]) return data.groups[0];
    const group = await api.post("/api/my-commands/groups", { name: "常用命令", description: "从命令统计中收进来的可复用操作", color: GROUP_COLORS[0] });
    setData((current) => ({ ...current, groups: [...current.groups, group] }));
    return group;
  }

  async function openCommandModal(item = null, groupId = "", { saved = false } = {}) {
    try {
      const ownerGroup = saved && item?.id ? data.groups.find((group) => group.commands.some((command) => command.id === item.id)) : null;
      const sourceGroupId = groupId || ownerGroup?.id || activeGroup?.id || "";
      const group = sourceGroupId || (item ? (await ensureDefaultGroup()).id : "");
      if (!item && !data.groups.length) await ensureDefaultGroup();
      setCommandModal({ item, groupId: group, sourceGroupId, saved });
    } catch (modalError) {
      setError(modalError.message);
    }
  }

  async function saveGroup(saved, editing) {
    setGroupModal(null);
    await load({ silent: true });
    setView({ kind: "group", groupId: saved.id });
    setNotice(editing ? "分组已更新" : "分组已创建");
  }

  async function saveCommand(_saved, groupId, editing) {
    setCommandModal(null);
    await load({ silent: true });
    setView({ kind: "group", groupId });
    setNotice(editing ? "命令已更新" : "命令已加入分组");
  }

  async function deleteGroup(group) {
    if (!window.confirm(`删除分组「${group.name}」及其中的常用命令？统计历史不会被删除。`)) return;
    try {
      await api.delete(`/api/my-commands/groups/${encodeURIComponent(group.id)}`);
      await load({ silent: true });
      setView({ kind: "frequent" });
      setNotice("分组已删除");
    } catch (deleteError) {
      setError(deleteError.message);
    }
  }

  async function deleteCommand(item) {
    if (!activeGroup) return;
    if (!window.confirm(`从「${activeGroup.name}」移除「${item.name}」？`)) return;
    try {
      await api.delete(`/api/my-commands/groups/${encodeURIComponent(activeGroup.id)}/commands/${encodeURIComponent(item.id)}`);
      await load({ silent: true });
      setNotice("命令已移出分组");
    } catch (deleteError) {
      setError(deleteError.message);
    }
  }

  async function saveDirectory(directory) {
    setDirectoryModal(false);
    await load({ silent: true });
    setNotice(`目录「${directory.label}」已记录`);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已复制到剪贴板");
    } catch {
      setError("无法访问剪贴板");
    }
  }

  function launchTerminal(request) {
    setTerminalLaunchRequest({ ...request, nonce: `${Date.now()}-${Math.random().toString(16).slice(2)}` });
    setWorkspaceMode("terminals");
  }

  function runCommand(item, { saved = false } = {}) {
    const name = saved && activeGroup ? `快速执行 · ${item.name || item.command}` : `命令 · ${item.command.slice(0, 30)}`;
    const sourceGroupId = saved ? activeGroup?.id || "" : "";
    const currentSession = activeTerminalSessionRef.current;
    const targetSessionId = currentSession && currentSession.businessGroupId === sourceGroupId ? currentSession.sessionId : "";
    launchTerminal({
      name,
      description: "从“我的命令”快速执行",
      mode: "tabs",
      reuseExisting: true,
      targetSessionId,
      sourceGroupId,
      items: [{
        ...item,
        name: item.name || basename(item.cwd) || "命令",
        sourceGroupId,
        sourceCommandId: saved ? item.id : ""
      }]
    });
  }

  function toggleCommandSelection(item) {
    setSelectedCommandIds((current) => {
      const next = new Set(current);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedCommandIds(allCommandsSelected ? new Set() : new Set(activeRows.map((item) => item.id)));
  }

  function launchSelectedCommands({ name, mode, items }) {
    launchTerminal({
      name,
      description: activeGroup ? `由「${activeGroup.name}」批量创建` : "从我的命令批量创建",
      mode,
      sourceGroupId: activeGroup?.id || "",
      items: items.map((item) => ({
        ...item,
        name: item.name || item.command.slice(0, 36),
        sourceGroupId: activeGroup?.id || "",
        sourceCommandId: item.id
      }))
    });
    setBatchModal(false);
    setSelectedCommandIds(new Set());
  }

  const selectedIsSaved = view.kind === "group" && selectedItem;
  const canRunSelected = Boolean(selectedItem?.command);

  return (
    <section className="mcWorkbench">
      <aside className="mcRail">
        <div className="mcRailBrand">
          <span className="mcBrandGlyph"><Command size={19} /></span>
          <div><strong>Command Atlas</strong><small>我的命令 · 本地索引</small></div>
          <button type="button" onClick={() => load({ silent: true })} title="刷新命令索引"><RefreshCw size={14} className={refreshing ? "spin" : ""} /></button>
        </div>
        <label className="mcRailSearch"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索命令或目录" />{query && <button type="button" onClick={() => setQuery("")}><X size={12} /></button>}</label>
        <nav className="mcRailNav">
          <button type="button" className={view.kind === "frequent" ? "active" : ""} onClick={() => { setWorkspaceMode("commands"); setView({ kind: "frequent" }); }}><Zap size={15} /><span>高频命令</span><small>{data.frequent.length}</small></button>
          <button type="button" className={view.kind === "recent" ? "active" : ""} onClick={() => { setWorkspaceMode("commands"); setView({ kind: "recent" }); }}><History size={15} /><span>最近执行</span><small>{data.recent.length}</small></button>
        </nav>
        <div className="mcRailSectionHead"><span>分组</span><button type="button" onClick={() => setGroupModal({})} title="新建分组"><Plus size={13} /></button></div>
        <div className="mcGroupList">
          {data.groups.map((group) => {
            const groupTerminals = terminalGroupsBySource.get(group.id) || [];
            const expanded = view.kind === "group" && view.groupId === group.id;
            return <div className={`mcGroupBlock ${expanded ? "expanded" : ""}`} key={group.id}>
              <button type="button" className={`mcGroupRow ${expanded ? "active" : ""}`} aria-expanded={expanded} onClick={() => { setWorkspaceMode("commands"); setView({ kind: "group", groupId: group.id }); }}>
                <i style={{ background: group.color }} />
                <span>{group.name}</span>
                <span className="mcGroupMeta"><small>{group.commands.length}</small><ChevronDown size={12} /></span>
              </button>
              {expanded && <div className="mcTerminalSubnav mcGroupTerminals">
                <div className="mcGroupTerminalLabel"><span>终端组</span><small>{groupTerminals.length}</small></div>
                {groupTerminals.map((terminalGroup) => <button type="button" key={terminalGroup.id} className={workspaceMode === "terminals" && selectedTerminalGroupId === terminalGroup.id ? "active" : ""} onClick={() => { setSelectedTerminalGroupId(terminalGroup.id); setWorkspaceMode("terminals"); }}><span className={`mcTerminalDot ${terminalGroup.lastOpenedAt ? "used" : ""}`} /><span>{terminalGroup.name}</span><small>{terminalGroup.mode === "split" ? "分栏" : "Tab"}</small></button>)}
                {!groupTerminals.length && <div className="mcTerminalSubempty">这个分组还没有终端组</div>}
              </div>}
            </div>;
          })}
          {unassignedTerminalGroups.length > 0 && <div className="mcGroupBlock mcUnassignedTerminals">
            <div className="mcGroupRow mcGroupRowStatic"><i className="unassigned" /><span>未归属终端组</span><span className="mcGroupMeta"><small>{unassignedTerminalGroups.length}</small></span></div>
            <div className="mcTerminalSubnav mcGroupTerminals">{unassignedTerminalGroups.map((terminalGroup) => <button type="button" key={terminalGroup.id} className={workspaceMode === "terminals" && selectedTerminalGroupId === terminalGroup.id ? "active" : ""} onClick={() => { setSelectedTerminalGroupId(terminalGroup.id); setView({ kind: "frequent" }); setWorkspaceMode("terminals"); }}><span className={`mcTerminalDot ${terminalGroup.lastOpenedAt ? "used" : ""}`} /><span>{terminalGroup.name}</span><small>{terminalGroup.mode === "split" ? "分栏" : "Tab"}</small></button>)}</div>
          </div>}
          {!data.groups.length && !unassignedTerminalGroups.length && <div className="mcRailEmpty">把常用命令收进一个分组，之后就能从终端台直接复用。</div>}
        </div>
        <div className="mcRailSectionHead"><span>目录坐标</span><button type="button" onClick={() => setDirectoryModal(true)} title="记录目录"><Folder size={13} /></button></div>
        <div className="mcDirectoryList">
          {data.savedDirectories.slice(0, 5).map((directory) => <button type="button" key={directory.id} className={view.kind === "directory" && view.cwd === directory.path ? "active" : ""} onClick={() => { setWorkspaceMode("commands"); setView({ kind: "directory", cwd: directory.path }); }}><i style={{ background: directory.color }} /><span>{directory.label}</span><small>{data.directories.find((item) => item.cwd === directory.path)?.count || 0}</small></button>)}
          {data.directories.filter((item) => item.cwd).slice(0, 5).map((directory) => !data.savedDirectories.some((saved) => saved.path === directory.cwd) && <button type="button" key={directory.cwd} className={view.kind === "directory" && view.cwd === directory.cwd ? "active" : ""} onClick={() => { setWorkspaceMode("commands"); setView({ kind: "directory", cwd: directory.cwd }); }}><i className="historyDot" /><span>{directory.label}</span><small>{directory.count}</small></button>)}
          {!data.directories.some((item) => item.cwd) && <div className="mcRailEmpty">目录由历史记录和终端执行自动积累，也可以手动记录。</div>}
        </div>
        <div className="mcRailFooter">
          <div className={`mcCaptureState ${data.initialized ? "ready" : ""}`}><span /><div><strong>{data.initialized ? "索引已启用" : "等待初始化"}</strong><small>{data.initialized ? (globalIntegration.installed ? "全局 zsh + 应用终端采集" : "当前仅应用终端采集") : "导入历史 + 采集目录"}</small></div></div>
          <div className="mcPrivacyNote"><Sparkles size={12} /><span>只写本机，不上传</span></div>
        </div>
      </aside>

      <main className="mcMain">
        {workspaceMode === "terminals" ? (
          <TerminalWorkspace
            embedded
            launchRequest={terminalLaunchRequest}
            onConsumeLaunch={() => setTerminalLaunchRequest(null)}
            businessGroupId={activeGroup?.id || ""}
            focusGroupId={selectedTerminalGroupId}
            onGroupsChange={setTerminalGroups}
            onActiveGroupChange={setSelectedTerminalGroupId}
            onActiveSessionChange={(session) => { activeTerminalSessionRef.current = session; }}
            onExit={() => setWorkspaceMode("commands")}
          />
        ) : (
        <section className="mcLibraryStage">
          <div className="mcLibraryTop">
            <header className="mcLibraryHeader">
              <div>
                <span className="mcEyebrow">COMMAND MEMORY / {periodDays ? `${periodDays} DAYS` : "ALL TIME"}</span>
                <h2>{viewTitle}</h2>
                <p>{viewDescription}</p>
              </div>
              <div className="mcHeaderActions">
                {activeGroup && <><button type="button" className="mcIconButton bordered" onClick={() => setGroupModal({ group: activeGroup })} title="编辑分组"><Pencil size={14} /></button><button type="button" className="mcIconButton bordered danger" onClick={() => deleteGroup(activeGroup)} title="删除分组"><Trash2 size={14} /></button></>}
                <button type="button" className={`mcButton mcGlobalButton ${globalIntegration.installed ? "on" : ""}`} onClick={() => setGlobalModal(true)}><Radio size={14} /><span>{globalIntegration.installed ? "全局监听 On" : "启用全局监听"}</span></button>
                <button type="button" className="mcButton secondary" onClick={importHistory} disabled={busy === "import"}>{busy === "import" ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}<span>补充历史</span></button>
                <button type="button" className="mcButton primary" onClick={() => openCommandModal(null)}><Plus size={14} /><span>添加命令</span></button>
              </div>
            </header>

            <div className="mcMetricStrip">
              <article><span>EXECUTIONS</span><strong>{data.metrics.executions.toLocaleString("zh-CN")}</strong><small>当前窗口内的命令发生次数</small><div className="mcMetricBars"><i /><i /><i /><i /><i /></div></article>
              <article><span>UNIQUE</span><strong>{data.metrics.uniqueCommands.toLocaleString("zh-CN")}</strong><small>按命令 × 目录合并后的可复用项</small></article>
              <article><span>DIRECTORIES</span><strong>{data.metrics.uniqueDirectories.toLocaleString("zh-CN")}</strong><small>命令携带的工作目录坐标</small></article>
              <article><span>SAVED</span><strong>{data.metrics.savedCommands.toLocaleString("zh-CN")}</strong><small>已经收进 {data.metrics.savedGroups} 个分组</small></article>
            </div>

            {data.initialized && !globalIntegration.installed && <div className="mcGlobalBanner"><span><Radio size={16} /></span><div><strong>当前只听见应用里的终端</strong><p>安装全局 zsh 监听后，Terminal、Warp、iTerm 等外部终端执行的命令也会带 cwd 进入统计。</p></div><button type="button" className="mcButton secondary" onClick={() => setGlobalModal(true)}>启用全局监听</button></div>}

            <div className="mcListToolbar">
              <div className="mcPeriodSwitch">{PERIODS.map((period) => <button type="button" key={period.value} className={periodDays === period.value ? "active" : ""} onClick={() => setPeriodDays(period.value)}>{period.label}</button>)}</div>
              <div className="mcToolbarRight">
                {view.kind === "group" && activeRows.length > 0 && <><label className="mcSelectAll"><input type="checkbox" checked={allCommandsSelected} onChange={toggleSelectAll} /><span>全选</span></label>{selectedCommands.length > 0 && <button type="button" className="mcBatchLaunchButton" onClick={() => setBatchModal(true)}><SquareTerminal size={13} /><span>创建终端组 ({selectedCommands.length})</span></button>}</>}
                <div className="mcToolbarInfo"><ListFilter size={13} /><span>{view.kind === "group" ? `${activeRows.length} 张命令卡` : `${activeRows.length} 个结果`}</span></div>
              </div>
            </div>
          </div>

          {!data.initialized ? (
            <div className="mcOnboarding">
              <div className="mcOnboardingVisual"><span><Command size={38} /></span><i /><i /><i /><div><code>cd ~/project</code><code>npm test</code></div></div>
              <div className="mcOnboardingCopy">
                <span className="mcEyebrow">FIRST RUN / BUILD THE MEMORY</span>
                <h2>先为命令建立坐标</h2>
                <p>导入 shell 历史可以立刻看到最近与高频命令。应用终端随后会记录每条命令的执行目录，让“命令 + 所在目录”真正可以复用。</p>
                <div className="mcOnboardingSteps">
                  <div><b>01</b><span><strong>读取历史</strong><small>zsh / bash / fish</small></span></div>
                  <div><b>02</b><span><strong>全局监听</strong><small>注入 ~/.zshrc，覆盖所有终端</small></span></div>
                  <div><b>03</b><span><strong>收进分组</strong><small>按任务场景复用</small></span></div>
                </div>
                <div className="mcOnboardingActions">
                  <button type="button" className="mcButton primary large" onClick={() => initialize(true, true)} disabled={Boolean(busy)}>{busy === "initialize-history" ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}<span>安装全局监听并建立索引</span></button>
                  <button type="button" className="mcButton secondary" onClick={() => initialize(false, false)} disabled={Boolean(busy)}>仅启用应用内终端</button>
                </div>
                <small className="mcOnboardingNote">全局监听会向 ~/.zshrc 追加可卸载的管理块；新终端生效。历史文件本身不包含可靠目录，导入项会标记为“目录未记录”。</small>
              </div>
            </div>
          ) : (
            <div className="mcLibraryBody">
              <div className="mcListScroll">
                {loading ? <div className="mcListLoading"><LoaderCircle size={20} className="spin" /><span>正在整理命令索引</span></div> : activeRows.length ? activeRows.map((item, index) => (
                  <CommandRow
                    key={item.rowKey}
                    item={item}
                    index={index}
                    kind={view.kind === "group" ? "saved" : view.kind === "recent" ? "recent" : "frequent"}
                    selected={selectedKey === item.rowKey}
                    selectable={view.kind === "group"}
                    checked={selectedCommandIds.has(item.id)}
                    onToggleSelect={toggleCommandSelection}
                    onClick={() => setSelectedKey(item.rowKey)}
                    onRun={(row) => runCommand(row, { saved: view.kind === "group" })}
                    onSave={(row) => openCommandModal(row, "", { saved: false })}
                    onEdit={(row) => openCommandModal(row, activeGroup?.id, { saved: true })}
                    onDelete={deleteCommand}
                  />
                )) : (
                  <div className="mcListEmpty"><span><SquareTerminal size={24} /></span><strong>{query ? "没有匹配的命令" : view.kind === "group" ? "这个分组还是空的" : "还没有可复用的命令"}</strong><p>{query ? "换一个命令或目录关键词试试。" : view.kind === "group" ? "从高频命令里收进来，或手动添加一张命令卡。" : "执行一次命令，或者从 shell 历史补充索引。"}</p>{view.kind === "group" && <button type="button" className="mcButton primary" onClick={() => openCommandModal(null, activeGroup?.id, { saved: false })}><Plus size={14} /><span>添加第一条命令</span></button>}</div>
                )}
              </div>
              <aside className="mcDetailPanel">
                {selectedItem ? (
                  <div className="mcDetailContent">
                    <div className="mcDetailKicker"><span>COMMAND CARD</span><span>{selectedIsSaved ? "SAVED" : "OBSERVED"}</span></div>
                    <div className="mcDetailGlyph"><Command size={18} /></div>
                    <h3>{selectedIsSaved ? selectedItem.name : "命令详情"}</h3>
                    <pre>{selectedItem.command}</pre>
                    <div className="mcDetailMeta">
                      <div><span><Folder size={12} />执行目录</span><code title={selectedItem.cwd}>{selectedItem.cwd || "未记录"}</code></div>
                      <div><span><History size={12} />使用记录</span><strong>{selectedIsSaved ? `${selectedItem.runCount || 0} 次复用` : `${selectedItem.count || 1} 次执行`}</strong></div>
                      <div><span><Clock3 size={12} />最近一次</span><strong>{formatRelative(selectedIsSaved ? selectedItem.lastRunAt : selectedItem.lastAt || selectedItem.timestamp)}</strong></div>
                      <div><span><Tags size={12} />来源</span><strong>{selectedIsSaved ? (selectedItem.tags?.join(" · ") || "手动收藏") : selectedItem.sources?.length ? selectedItem.sources.map(sourceLabel).join(" · ") : sourceLabel(selectedItem.source)}</strong></div>
                    </div>
                    {selectedItem.description && <p className="mcDetailDescription">{selectedItem.description}</p>}
                    <div className="mcDetailActions">
                      <button type="button" className="mcButton primary" onClick={() => runCommand(selectedItem, { saved: selectedIsSaved })} disabled={!canRunSelected || busy === `run:${selectedItem.rowKey || selectedItem.id}`}><Play size={14} /><span>{busy === `run:${selectedItem.rowKey || selectedItem.id}` ? "正在发送" : "运行到终端"}</span></button>
                      {selectedIsSaved ? <button type="button" className="mcButton secondary" onClick={() => openCommandModal(selectedItem, activeGroup?.id, { saved: true })}><Pencil size={14} /><span>编辑</span></button> : <button type="button" className="mcButton secondary" onClick={() => openCommandModal(selectedItem, "", { saved: false })}><BookMarked size={14} /><span>加入分组</span></button>}
                    </div>
                    <button type="button" className="mcCopyCommand" onClick={() => copyText(selectedItem.command)}><Copy size={13} /><span>复制命令</span><ArrowUpRight size={13} /></button>
                  </div>
                ) : (
                  <div className="mcDetailEmpty">
                    <span className="mcDetailOrbit"><Command size={25} /><i /><i /><i /></span>
                    <strong>选择一条命令</strong>
                    <p>查看它携带的目录、使用频率与来源，再决定是否收进分组。</p>
                    <div className="mcDetailHint"><code>命令</code><span>+</span><code>目录</code><span>=</span><strong>可复用动作</strong></div>
                  </div>
                )}
              </aside>
            </div>
          )}
        </section>
        )}
      </main>

      {error && <div className="mcToast error" role="alert"><Circle size={11} /><span>{error}</span><button type="button" onClick={() => setError("")}><X size={12} /></button></div>}
      {notice && <div className="mcToast" role="status"><Check size={11} /><span>{notice}</span><button type="button" onClick={() => setNotice("")}><X size={12} /></button></div>}
      {groupModal && <GroupModal group={groupModal.group} onClose={() => setGroupModal(null)} onSaved={saveGroup} />}
      {commandModal && <CommandModal groups={data.groups} command={commandModal.item} defaultGroupId={commandModal.groupId} sourceGroupId={commandModal.sourceGroupId} saved={commandModal.saved} suggestions={directorySuggestions} onClose={() => setCommandModal(null)} onSaved={saveCommand} />}
      {directoryModal && <DirectoryModal onClose={() => setDirectoryModal(false)} onSaved={saveDirectory} />}
      {batchModal && activeGroup && <BatchTerminalModal group={activeGroup} items={selectedCommands} onClose={() => setBatchModal(false)} onLaunch={launchSelectedCommands} busy={busy} />}
      {globalModal && <GlobalListenerModal status={globalIntegration} busy={busy} error={error} onInstall={installGlobalListener} onUninstall={uninstallGlobalListener} onClose={() => setGlobalModal(false)} />}
    </section>
  );
}
