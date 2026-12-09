import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Archive,
  BarChart3,
  Braces,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  Database,
  Download,
  Eye,
  FileCode2,
  FileInput,
  FileText,
  Filter,
  FolderOpen,
  HardDrive,
  History,
  KeyRound,
  Lock,
  MoreHorizontal,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Settings2,
  SlidersHorizontal,
  ShieldCheck,
  Table2,
  Trash2,
  Unlock,
  Upload,
  X
} from "lucide-react";
import locusMark from "./assets/locus-mark.svg";

async function databaseRequest(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers
  });
  const body = await response.json().catch(() => ({ ok: false, error: "服务返回了无法解析的响应" }));
  if (!response.ok || !body.ok) {
    const error = new Error(body.error || "数据库请求失败");
    error.code = body.code || "database_error";
    error.status = response.status;
    throw error;
  }
  return body.data;
}

function formatDateTime(value) {
  if (!value) return "-";
  try {
    return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
  } catch {
    return value;
  }
}

function formatDuration(value) {
  const ms = Number(value || 0);
  if (ms < 1_000) return `${ms} ms`;
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function displayValue(value) {
  if (value === null) return "NULL";
  if (value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function csvCell(value) {
  const text = displayValue(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function downloadText(filename, text, type = "text/plain;charset=utf-8") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function exportRows(result, format) {
  if (!result?.columns?.length) throw new Error("当前结果没有可导出的列");
  if (format === "csv") {
    return [
      result.columns.map(csvCell).join(","),
      ...result.rows.map((row) => result.columns.map((column) => csvCell(row[column])).join(","))
    ].join("\n");
  }
  if (format === "json") return JSON.stringify(result.rows, null, 2);
  if (format === "markdown") {
    const escape = (value) => displayValue(value).replaceAll("|", "\\|").replaceAll("\n", "<br>");
    return [
      `| ${result.columns.map(escape).join(" | ")} |`,
      `| ${result.columns.map(() => "---").join(" | ")} |`,
      ...result.rows.map((row) => `| ${result.columns.map((column) => escape(row[column])).join(" | ")} |`)
    ].join("\n");
  }
  if (format === "sql") {
    const table = result.table || "query_result";
    return result.rows.map((row) => {
      const values = result.columns.map((column) => {
        const value = row[column];
        if (value === null || value === undefined) return "NULL";
        if (typeof value === "number") return String(value);
        return `'${String(value).replaceAll("'", "''")}'`;
      });
      return `INSERT INTO ${table} (${result.columns.join(", ")}) VALUES (${values.join(", ")});`;
    }).join("\n");
  }
  return "";
}

function EmptyDatabaseState({ icon: Icon = Database, title, children, action }) {
  return (
    <div className="databaseEmpty">
      <span><Icon size={24} /></span>
      <strong>{title}</strong>
      <p>{children}</p>
      {action}
    </div>
  );
}

function DriverBadge({ driver }) {
  const label = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL", redis: "Redis" }[driver] || driver;
  return <span className={`databaseDriverBadge driver-${driver}`}>{label}</span>;
}

function ErrorNotice({ error }) {
  return error ? <div className="error databaseNotice" role="alert">{error}</div> : null;
}

function SuccessNotice({ message }) {
  return message ? <div className="notice databaseNotice" role="status">{message}</div> : null;
}

const LOCUS_VIEW_TITLES = {
  overview: "我的空间",
  connections: "连接",
  query: "未命名查询",
  objects: "对象",
  history: "历史与收藏",
  transfer: "导入导出",
  administration: "服务器管理",
  settings: "设置"
};

function driverShort(driver) {
  return { sqlite: "SQ", postgres: "PG", mysql: "MY", redis: "RD" }[driver] || "DB";
}

function environmentLabel(environment) {
  return { local: "本地", development: "开发", production: "生产" }[environment] || "本地";
}

let locusTabSequence = 0;
function createLocusTabId(prefix = "query") {
  locusTabSequence += 1;
  return `${prefix}:${Date.now()}:${locusTabSequence}`;
}

function queryTabLabel(tab) {
  if (tab.title && tab.title !== "未命名查询") return tab.title;
  const snippet = String(tab.sql || "").trim().replace(/\s+/g, " ");
  return snippet ? snippet.slice(0, 46) : "未命名查询";
}

const PUBLIC_DATABASE_VIEWS = new Set(["overview", "connections", "history"]);

function defaultSqlForConnection(connection) {
  return connection?.driver === "redis" ? "PING" : "SELECT 1;";
}

function createConnectionOperationTabs(connection) {
  return [
    { id: `view:${connection.id}:objects`, type: "view", view: "objects", connectionId: connection.id, title: "对象", pinned: true },
    { id: `view:${connection.id}:transfer`, type: "view", view: "transfer", connectionId: connection.id, title: "导入导出", pinned: true },
    { id: `view:${connection.id}:administration`, type: "view", view: "administration", connectionId: connection.id, title: "服务器管理", pinned: true },
    { id: `view:${connection.id}:settings`, type: "view", view: "settings", connectionId: connection.id, title: "设置", pinned: true }
  ];
}

function createWorkspaceTabs(connection) {
  const queryId = createLocusTabId(`query:${connection.id}`);
  return [
    {
      id: queryId,
      type: "query",
      view: "query",
      connectionId: connection.id,
      sql: defaultSqlForConnection(connection),
      title: "未命名查询",
      pinned: false
    },
    ...createConnectionOperationTabs(connection)
  ];
}

export default function DatabaseManager({ view, onNavigate }) {
  const initialWorkspaceRef = useRef(null);
  if (!initialWorkspaceRef.current) {
    initialWorkspaceRef.current = createWorkspaceTabs({ id: "local-sqlite", driver: "sqlite" });
  }
  const initialQueryTab = initialWorkspaceRef.current[0];
  const [connections, setConnections] = useState([]);
  const [history, setHistory] = useState([]);
  const [saved, setSaved] = useState([]);
  const [settings, setSettings] = useState({ maxRows: 500, queryTimeoutMs: 30_000 });
  const [tabsByConnection, setTabsByConnection] = useState(() => ({ "local-sqlite": initialWorkspaceRef.current }));
  const [activeTabByConnection, setActiveTabByConnection] = useState(() => ({ "local-sqlite": initialQueryTab.id }));
  const [selectedConnectionId, setSelectedConnectionId] = useState("local-sqlite");
  const [draft, setDraft] = useState({
    tabId: initialQueryTab.id,
    connectionId: "local-sqlite",
    sql: initialQueryTab.sql,
    title: "未命名查询",
    nonce: Date.now()
  });
  const [refreshing, setRefreshing] = useState(false);
  const [navigatorCollapsed, setNavigatorCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("device-operate:locus-navigator-collapsed") === "1";
    } catch {
      return false;
    }
  });

  const isPublicView = PUBLIC_DATABASE_VIEWS.has(view);
  const activeConnection = connections.find((entry) => entry.id === selectedConnectionId) || connections[0] || null;
  const workspaceTabs = tabsByConnection[selectedConnectionId] || [];
  const activeWorkspaceTabId = activeTabByConnection[selectedConnectionId] || workspaceTabs[0]?.id || null;
  const publicTab = { id: `public:${view}`, type: "public", view, title: LOCUS_VIEW_TITLES[view] || view, pinned: true };
  const visibleTabs = isPublicView ? [publicTab] : workspaceTabs;
  const visibleActiveTabId = isPublicView ? publicTab.id : activeWorkspaceTabId;

  const refreshMeta = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextConnections, nextHistory, nextSaved, nextSettings] = await Promise.all([
        databaseRequest("/api/database/connections"),
        databaseRequest("/api/database/history?limit=40"),
        databaseRequest("/api/database/saved"),
        databaseRequest("/api/database/settings")
      ]);
      setConnections(nextConnections);
      setHistory(nextHistory);
      setSaved(nextSaved);
      setSettings(nextSettings);
      if (!nextConnections.some((entry) => entry.id === selectedConnectionId) && nextConnections[0]) {
        setSelectedConnectionId(nextConnections[0].id);
      }
    } catch {
      // The dedicated page shows its own actionable error.
    } finally {
      setRefreshing(false);
    }
  }, [selectedConnectionId]);

  useEffect(() => { refreshMeta(); }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("device-operate:locus-navigator-collapsed", navigatorCollapsed ? "1" : "0");
    } catch {
      // Navigator preference is cosmetic.
    }
  }, [navigatorCollapsed]);

  useEffect(() => {
    setTabsByConnection((current) => {
      const workspace = current[draft.connectionId] || [];
      if (!workspace.some((tab) => tab.id === draft.tabId && tab.type === "query")) return current;
      return {
        ...current,
        [draft.connectionId]: workspace.map((tab) => (
          tab.id === draft.tabId && tab.type === "query"
            ? { ...tab, sql: draft.sql, title: draft.title || "未命名查询" }
            : tab
        ))
      };
    });
  }, [draft.tabId, draft.connectionId, draft.sql, draft.title]);

  useEffect(() => {
    if (!connections.length) return;
    const connection = connections.find((entry) => entry.id === selectedConnectionId) || connections[0];
    if (connection.id !== selectedConnectionId) setSelectedConnectionId(connection.id);
    ensureWorkspaceTabs(connection);
  }, [connections.length]);

  useEffect(() => {
    if (!connections.length || isPublicView) return;
    const connection = activeConnection || connections[0];
    if (!connection) return;
    const workspace = ensureWorkspaceTabs(connection);
    const tab = workspace.find((entry) => entry.view === view) || workspace[0];
    if (!tab) return;
    if (activeTabByConnection[connection.id] !== tab.id) {
      setActiveTabByConnection((current) => ({ ...current, [connection.id]: tab.id }));
    }
    if (tab.type === "query") {
      setDraft({
        tabId: tab.id,
        connectionId: connection.id,
        sql: tab.sql,
        title: tab.title,
        nonce: Date.now()
      });
    }
  }, [view, selectedConnectionId, connections.length]);

  function ensureWorkspaceTabs(connection) {
    if (!connection) return [];
    const existing = tabsByConnection[connection.id] || [];
    const operationTabs = createConnectionOperationTabs(connection);
    const missingOperations = operationTabs.filter((operation) => !existing.some((tab) => tab.id === operation.id));
    let workspace = [...existing, ...missingOperations];
    if (!workspace.some((tab) => tab.type === "query")) {
      workspace = [createWorkspaceTabs(connection)[0], ...workspace];
    }
    if (missingOperations.length || workspace.length !== existing.length) {
      setTabsByConnection((current) => {
        const currentWorkspace = current[connection.id] || [];
        const nextWorkspace = [...currentWorkspace];
        for (const tab of workspace) {
          if (!nextWorkspace.some((entry) => entry.id === tab.id)) nextWorkspace.push(tab);
        }
        return { ...current, [connection.id]: nextWorkspace };
      });
    }
    const preferredTab = workspace.find((tab) => tab.type === "query") || workspace[0];
    setActiveTabByConnection((current) => ({
      ...current,
      [connection.id]: current[connection.id] || preferredTab?.id
    }));
    return workspace;
  }

  function selectConnection(connection) {
    if (!connection) return;
    setSelectedConnectionId(connection.id);
    const workspace = ensureWorkspaceTabs(connection);
    const activeId = activeTabByConnection[connection.id];
    const tab = workspace.find((entry) => entry.id === activeId) || workspace.find((entry) => entry.type === "query") || workspace[0];
    if (!tab) return;
    setActiveTabByConnection((current) => ({ ...current, [connection.id]: tab.id }));
    if (tab.type === "query") {
      setDraft({ tabId: tab.id, connectionId: connection.id, sql: tab.sql, title: tab.title, nonce: Date.now() });
    }
    onNavigate?.(tab.view);
  }

  function activateTab(tab) {
    if (!tab || tab.type === "public") return;
    setSelectedConnectionId(tab.connectionId);
    setActiveTabByConnection((current) => ({ ...current, [tab.connectionId]: tab.id }));
    if (tab.type === "query") {
      setDraft({ tabId: tab.id, connectionId: tab.connectionId, sql: tab.sql, title: tab.title, nonce: Date.now() });
    }
    onNavigate?.(tab.view);
  }

  function newConnectionQuery(connectionOrId = activeConnection) {
    const connection = typeof connectionOrId === "string"
      ? connections.find((entry) => entry.id === connectionOrId) || activeConnection
      : connectionOrId || activeConnection;
    if (!connection) return;
    const workspace = ensureWorkspaceTabs(connection);
    const tab = {
      id: createLocusTabId(`query:${connection.id}`),
      type: "query",
      view: "query",
      connectionId: connection.id,
      sql: defaultSqlForConnection(connection),
      title: "未命名查询",
      pinned: false
    };
    setTabsByConnection((current) => ({ ...current, [connection.id]: [...(current[connection.id] || workspace), tab] }));
    setSelectedConnectionId(connection.id);
    setActiveTabByConnection((current) => ({ ...current, [connection.id]: tab.id }));
    setDraft({ tabId: tab.id, connectionId: connection.id, sql: tab.sql, title: tab.title, nonce: Date.now() });
    onNavigate?.("query");
    return { operation: "new", workspace, tab };
  }

  function openQuery(query = {}) {
    const connection = connections.find((entry) => entry.id === query.connectionId) || activeConnection || connections[0];
    if (!connection) return;
    ensureWorkspaceTabs(connection);
    const tab = {
      id: createLocusTabId(`query:${connection.id}`),
      type: "query",
      view: "query",
      connectionId: connection.id,
      sql: query.sql || defaultSqlForConnection(connection),
      title: query.title || "未命名查询",
      pinned: false
    };
    setTabsByConnection((current) => ({ ...current, [connection.id]: [...(current[connection.id] || []), tab] }));
    setSelectedConnectionId(connection.id);
    setActiveTabByConnection((current) => ({ ...current, [connection.id]: tab.id }));
    setDraft({ tabId: tab.id, connectionId: connection.id, sql: tab.sql, title: tab.title, nonce: Date.now() });
    onNavigate?.("query");
  }

  function closeTab(tabId) {
    const connectionTabs = tabsByConnection[selectedConnectionId] || [];
    const target = connectionTabs.find((tab) => tab.id === tabId);
    if (!target || target.pinned) return;
    const closingIndex = connectionTabs.findIndex((tab) => tab.id === tabId);
    const nextConnectionTabs = connectionTabs.filter((tab) => tab.id !== tabId);
    setTabsByConnection((current) => ({ ...current, [selectedConnectionId]: nextConnectionTabs }));
    if (activeTabByConnection[target.connectionId] !== tabId) return;
    const nextActive = nextConnectionTabs[Math.max(0, closingIndex - 1)] || nextConnectionTabs[0];
    if (!nextActive) return;
    setActiveTabByConnection((current) => ({ ...current, [target.connectionId]: nextActive.id }));
    if (nextActive.type === "query") {
      setDraft({ tabId: nextActive.id, connectionId: nextActive.connectionId, sql: nextActive.sql, title: nextActive.title, nonce: Date.now() });
    }
    onNavigate?.(nextActive.view);
  }

  function updateDraft(patch) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  return (
    <div className={`locusShell ${navigatorCollapsed ? "navigatorCollapsed" : ""}`}>
      <LocusNavigator
        view={view}
        connections={connections}
        selectedConnectionId={selectedConnectionId}
        draft={draft}
        activeConnection={activeConnection}
        refreshing={refreshing}
        onRefresh={refreshMeta}
        onNavigate={onNavigate}
        onSelectConnection={selectConnection}
        onOpenQuery={openQuery}
        onNewQuery={newConnectionQuery}
      />
      <section className="locusStage">
        <LocusTabBar
          tabs={visibleTabs}
          activeTabId={visibleActiveTabId}
          connections={connections}
          navigatorCollapsed={navigatorCollapsed}
          onToggleNavigator={() => setNavigatorCollapsed((collapsed) => !collapsed)}
          onActivateTab={activateTab}
          onCloseTab={closeTab}
          onNewQuery={() => newConnectionQuery(activeConnection)}
          activeConnection={activeConnection}
          publicView={isPublicView}
        />
        <div className={`locusPageBody ${view === "query" ? "isQuery" : ""}`}>
          {view === "query" ? (
            <QueryView
              draft={draft}
              connections={connections}
              settings={settings}
              onDraftChange={updateDraft}
              onMetaRefresh={refreshMeta}
              onNavigate={onNavigate}
              onToggleNavigator={() => setNavigatorCollapsed((collapsed) => !collapsed)}
            />
          ) : view === "connections" ? (
            <ConnectionsView onRefresh={refreshMeta} />
          ) : view === "objects" ? (
            <ObjectsView connection={activeConnection} onOpenQuery={openQuery} />
          ) : view === "history" ? (
            <HistoryView onOpenQuery={openQuery} onNavigate={onNavigate} />
          ) : view === "transfer" ? (
            <TransferView connection={activeConnection} onOpenQuery={openQuery} />
          ) : view === "administration" ? (
            <AdministrationView connection={activeConnection} />
          ) : view === "settings" ? (
            <DatabaseSettingsView />
          ) : (
            <DatabaseOverview
              connections={connections}
              history={history}
              saved={saved}
              activeConnection={activeConnection}
              onNavigate={onNavigate}
              onOpenQuery={openQuery}
              onNewQuery={newConnectionQuery}
            />
          )}
        </div>
        <LocusStatusBar activeConnection={activeConnection} settings={settings} view={view} />
      </section>
    </div>
  );
}

function LocusNavigator({ view, connections, selectedConnectionId, draft, activeConnection, refreshing, onRefresh, onNavigate, onSelectConnection, onOpenQuery, onNewQuery }) {
  const [search, setSearch] = useState("");
  const normalized = search.trim().toLowerCase();
  const filteredConnections = connections.filter((entry) => !normalized || `${entry.name} ${entry.host} ${entry.database} ${entry.driver}`.toLowerCase().includes(normalized));
  const isPublicView = PUBLIC_DATABASE_VIEWS.has(view);

  return (
    <aside className="locusNavigator">
      <div className="locusNavigatorTop">
        <img className="locusMark" src={locusMark} alt="Locus" />
        <span className="locusSpacePill">我的空间</span>
        <button className="locusIconButton" onClick={onRefresh} title="刷新工作区">
          <RefreshCw size={14} className={refreshing ? "spin" : ""} />
        </button>
      </div>
      <label className="locusNavigatorSearch">
        <Search size={14} />
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索…" />
        <kbd>⌘ K</kbd>
      </label>

      <nav className="locusPublicNav" aria-label="公共页面">
        <button className={view === "overview" ? "active" : ""} onClick={() => onNavigate?.("overview")}><Database size={14} /><span>概览</span></button>
        <button className={view === "connections" ? "active" : ""} onClick={() => onNavigate?.("connections")}><Server size={14} /><span>连接</span></button>
        <button className={view === "history" ? "active" : ""} onClick={() => onNavigate?.("history")}><History size={14} /><span>历史与收藏</span></button>
      </nav>

      <section className="locusNavigatorSection">
        <header>
          <button onClick={() => onNavigate?.("connections")}><ChevronDown size={12} /> 连接 <span>{connections.length}</span></button>
          <button onClick={() => onNavigate?.("connections")} title="新建连接"><Plus size={14} /></button>
        </header>
        <div className="locusConnectionList">
          {filteredConnections.map((connection, index) => (
            <button
              key={connection.id}
              className={`locusConnectionRow ${!isPublicView && selectedConnectionId === connection.id ? "selected" : ""}`}
              onClick={() => onSelectConnection(connection)}
              title={`${connection.name} · ${connection.driver}`}
            >
              <span className={`locusDriverTile driver-${connection.driver}`}>{driverShort(connection.driver)}</span>
              <span className="locusConnectionCopy">
                <strong>{connection.name}</strong>
                <small>{connection.driver === "sqlite" ? connection.filePath : `${connection.host}:${connection.port}`}</small>
              </span>
              <span className="locusEnvironment">{environmentLabel(connection.environment)}</span>
              <i className={`locusConnectionDot ${!isPublicView && selectedConnectionId === connection.id ? "active" : "idle"}`} />
            </button>
          ))}
          {!filteredConnections.length && <span className="locusNavigatorEmpty">暂无连接</span>}
        </div>
      </section>

      <div className="locusNavigatorRule" />
      <button className="locusNewQuery" onClick={() => onNewQuery(activeConnection?.id)}>
        <Plus size={15} />
        <span>新建查询</span>
        <kbd>⌘ T</kbd>
      </button>

      <div className="locusNavigatorSpacer" />

    </aside>
  );
}

function LocusTabBar({ tabs, activeTabId, connections, navigatorCollapsed, onToggleNavigator, onActivateTab, onCloseTab, onNewQuery, activeConnection, publicView }) {
  const icons = { overview: Database, connections: Server, objects: Table2, history: History, transfer: FileInput, administration: Activity, settings: Settings2 };
  const flexibleTabs = publicView ? tabs : tabs.filter((tab) => !tab.pinned);
  const pinnedTabs = publicView ? [] : tabs.filter((tab) => tab.pinned);

  function renderTab(tab) {
    const connection = connections.find((entry) => entry.id === tab.connectionId);
    const Icon = icons[tab.view] || FileCode2;
    return (
      <div key={tab.id} className={`locusQueryTab ${tab.id === activeTabId ? "active" : ""}`}>
        <button className="locusQueryTabMain" onClick={() => onActivateTab(tab)} title={tab.title}>
          {tab.type === "query"
            ? <span className={`locusTabType driver-${connection?.driver || "sqlite"}`}>{driverShort(connection?.driver)}</span>
            : <span className="locusTabType viewTab"><Icon size={11} /></span>}
          <span>{tab.type === "query" ? queryTabLabel(tab) : tab.title}</span>
          {tab.type === "query" && <small>{connection?.name || "未连接"}</small>}
        </button>
        {!tab.pinned && (
          <button className="locusTabClose" onClick={() => onCloseTab(tab.id)} title="关闭页签" aria-label={`关闭页签：${tab.title}`}>
            <X size={11} />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="locusTabBar">
      <button
        className="locusNavigatorToggle"
        type="button"
        onClick={onToggleNavigator}
        title={navigatorCollapsed ? "展开数据库导航" : "收起数据库导航"}
        aria-label={navigatorCollapsed ? "展开数据库导航" : "收起数据库导航"}
      >
        {navigatorCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
      </button>
      <div className="locusTabScroller">
        {flexibleTabs.map(renderTab)}
        {!publicView && <button className="locusTabAdd" onClick={() => onNewQuery(activeConnection?.id)} title="新建查询"><Plus size={14} /></button>}
      </div>
      {pinnedTabs.length > 0 && <div className="locusPinnedTabs">{pinnedTabs.map(renderTab)}</div>}
    </div>
  );
}

function LocusStatusBar({ activeConnection, settings, view }) {
  return (
    <footer className="locusStatusBar">
      <span className="locusStatusConnected"><i />{activeConnection ? "已连接" : "未连接"}</span>
      <span>{activeConnection?.driver || "-"}</span>
      <span>{activeConnection?.database || activeConnection?.filePath || "local"}</span>
      <span className="locusStatusGrow" />
      <span>{view === "query" ? "UTF-8" : environmentLabel(activeConnection?.environment)}</span>
      <span>上限 {settings.maxRows}</span>
      <span className="locusStatusSpace"><i />我的空间</span>
    </footer>
  );
}

function DatabaseOverview({ connections, history, saved, activeConnection, onNavigate, onOpenQuery, onNewQuery }) {
  return (
    <section className="locusSubview locusOverview">
      <header className="locusSubviewHeader">
        <div>
          <span className="locusEyebrow">我的空间</span>
          <h2>我的空间</h2>
          <p>连接、已保存查询和当前数据库工作区。</p>
        </div>
        <button className="locusRunButton compact" onClick={() => onNewQuery(activeConnection?.id)}><Play size={14} fill="currentColor" /> 新建查询</button>
      </header>
      <div className="locusOverviewGrid">
        <article className="locusSurface">
          <header className="locusSurfaceHeader">
            <div><ChevronDown size={13} /><strong>连接</strong><span>{connections.length}</span></div>
            <button onClick={() => onNavigate?.("connections")}><Plus size={14} /></button>
          </header>
          <div className="locusOverviewConnections">
            {connections.map((connection) => (
              <button key={connection.id} onClick={() => onOpenQuery({ connectionId: connection.id, title: "未命名查询" })}>
                <span className={`locusDriverTile driver-${connection.driver}`}>{driverShort(connection.driver)}</span>
                <span><strong>{connection.name}</strong><small>{connection.driver === "sqlite" ? connection.filePath : `${connection.host}:${connection.port} / ${connection.database}`}</small></span>
                <em>{environmentLabel(connection.environment)}</em>
                <i className="locusConnectionDot connected" />
              </button>
            ))}
          </div>
        </article>
        <article className="locusSurface">
          <header className="locusSurfaceHeader">
            <div><FileCode2 size={14} /><strong>最近页签</strong><span>{history.length + saved.length}</span></div>
            <button onClick={() => onNavigate?.("history")}><History size={14} /></button>
          </header>
          <div className="locusOverviewTabs">
            {[...history, ...saved].slice(0, 10).map((entry) => (
              <button key={entry.id} onClick={() => onOpenQuery({ connectionId: entry.connectionId, sql: entry.sql, title: entry.name || entry.connectionName || "Query" })}>
                <span className="locusTabType">{entry.success === false ? "!" : "SQL"}</span>
                <span><strong>{entry.name || entry.connectionName || "Query"}</strong><small>{entry.sql}</small></span>
              </button>
            ))}
            {!history.length && !saved.length && <div className="locusEmptyBlock"><FileCode2 size={20} /><span>还没有查询页签</span><small>运行查询后会在这里出现。</small></div>}
          </div>
        </article>
      </div>
      <div className="locusOverviewHint">
        <img src={locusMark} alt="" />
        <div><strong>Locus 工作区</strong><span>通过左侧切换连接、打开最近页签并运行 SQL 或 Redis 命令。</span></div>
        <button className="locusSecondaryButton" onClick={() => onNavigate?.("connections")}><Database size={14} /> 连接</button>
      </div>
    </section>
  );
}

function ConnectionModal({ connection, onClose, onSaved }) {
  const copying = Boolean(connection?.copyFromId);
  const editing = Boolean(connection?.id) && !copying;
  const [form, setForm] = useState(() => ({
    copyFromId: connection?.copyFromId || "",
    driver: connection?.driver || "sqlite",
    name: connection?.name || "",
    environment: connection?.environment || "local",
    readOnly: connection?.readOnly ?? false,
    filePath: connection?.filePath || "",
    host: connection?.host || "127.0.0.1",
    port: connection?.port || 5432,
    database: connection?.database || "",
    user: connection?.user || "",
    password: "",
    ssl: connection?.ssl || false,
    clearPassword: false
  }));
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [error, setError] = useState("");

  function update(key, value) {
    setTestResult(null);
    setForm((current) => {
      const next = { ...current, [key]: value };
      if (key === "driver") {
        next.port = { postgres: 5432, mysql: 3306, redis: 6379, sqlite: null }[value];
        next.readOnly = current.environment === "production" ? true : value === "sqlite" ? false : current.readOnly;
      }
      if (key === "environment") next.readOnly = value === "production";
      return next;
    });
  }

  async function testFormConnection() {
    setTesting(true);
    setTestResult(null);
    setError("");
    try {
      const result = await databaseRequest("/api/database/connections/test", {
        method: "POST",
        body: JSON.stringify(form)
      });
      setTestResult(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setTesting(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const saved = await databaseRequest(editing ? `/api/database/connections/${connection.id}` : "/api/database/connections", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(form)
      });
      onSaved?.(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="databaseModalBackdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="databaseModal" role="dialog" aria-modal="true" aria-labelledby="database-connection-title">
        <header className="databaseModalHeader">
          <div>
            <span><Server size={17} /></span>
            <h2 id="database-connection-title">{copying ? "复制连接" : editing ? "编辑连接" : "新建连接"}</h2>
          </div>
          <button className="iconButton" onClick={onClose} disabled={busy} aria-label="关闭"><X size={17} /></button>
        </header>
        <form onSubmit={submit}>
          <div className="databaseFormGrid">
            <label>
              <span>类型</span>
              <select value={form.driver} onChange={(event) => update("driver", event.target.value)}>
                <option value="sqlite">SQLite</option>
                <option value="postgres">PostgreSQL</option>
                <option value="mysql">MySQL / MariaDB</option>
                <option value="redis">Redis</option>
              </select>
            </label>
            <label>
              <span>名称</span>
              <input value={form.name} onChange={(event) => update("name", event.target.value)} placeholder="例如：本地项目库" autoFocus />
            </label>
            <label>
              <span>环境</span>
              <select value={form.environment} onChange={(event) => update("environment", event.target.value)}>
                <option value="local">本地</option>
                <option value="development">开发</option>
                <option value="production">生产</option>
              </select>
            </label>
            <label className="databaseCheckField">
              <input type="checkbox" checked={form.readOnly} disabled={form.environment === "production"} onChange={(event) => update("readOnly", event.target.checked)} />
              <span>{form.environment === "production" ? "生产连接始终只读，写入前需要临时解锁" : "默认只读，写入前需要临时解锁"}</span>
            </label>
          </div>

          {form.driver === "sqlite" ? (
            <label className="databasePathField">
              <span>SQLite 文件</span>
              <div>
                <input value={form.filePath} onChange={(event) => update("filePath", event.target.value)} placeholder="~/data/my.sqlite" />
                <FolderOpen size={16} />
              </div>
            </label>
          ) : (
            <>
              <div className="databaseFormGrid serverFields">
                <label>
                  <span>主机</span>
                  <input value={form.host} onChange={(event) => update("host", event.target.value)} placeholder="127.0.0.1" />
                </label>
                <label>
                  <span>端口</span>
                  <input type="number" value={form.port} onChange={(event) => update("port", event.target.value)} />
                </label>
                <label>
                  <span>{form.driver === "redis" ? "数据库编号" : "数据库"}</span>
                  <input value={form.database} onChange={(event) => update("database", event.target.value)} placeholder={form.driver === "redis" ? "0" : "database_name"} />
                </label>
                <label>
                  <span>用户名</span>
                  <input value={form.user} onChange={(event) => update("user", event.target.value)} placeholder="可选" />
                </label>
              </div>
              <div className="databaseFormGrid passwordFields">
                <label>
                  <span>密码</span>
                  <input type="password" value={form.password} onChange={(event) => update("password", event.target.value)} placeholder={copying && connection?.hasPassword ? "留空将复用原连接密码" : connection?.hasPassword ? "已保存，留空则不修改" : "保存到 macOS 钥匙串"} />
                </label>
                <label className="databaseCheckField">
                  <input type="checkbox" checked={form.ssl} onChange={(event) => update("ssl", event.target.checked)} />
                  <span>启用 TLS / SSL</span>
                </label>
                {connection?.hasPassword && !copying && (
                  <label className="databaseCheckField">
                    <input type="checkbox" checked={form.clearPassword} onChange={(event) => update("clearPassword", event.target.checked)} />
                    <span>清除已保存密码</span>
                  </label>
                )}
              </div>
            </>
          )}

          {form.environment === "production" && (
            <div className="databaseProductionWarning">
              <Lock size={16} />
              <span>生产连接默认会阻止修改语句；每次写入前需要手动解锁，并写入本机审计日志。</span>
            </div>
          )}
          {testResult && (
            <div className="databaseTestResult" role="status">
              <Check size={15} />
              <span>连接成功 · {testResult.latencyMs} ms · {testResult.driver}</span>
            </div>
          )}
          <ErrorNotice error={error} />
          <footer className="databaseModalFooter">
            <button type="button" className="secondaryButton databaseTestButton" onClick={testFormConnection} disabled={busy || testing}>
              <Activity size={15} /><span>{testing ? "测试中…" : "测试连接"}</span>
            </button>
            <div>
              <button type="button" className="secondaryButton" onClick={onClose} disabled={busy}>取消</button>
              <button className="primaryButton" disabled={busy}>
                <Save size={15} /><span>{busy ? "保存中…" : copying ? "保存副本" : "保存连接"}</span>
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}

function ConnectionsView({ onRefresh }) {
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    setLoading(true);
    try {
      setConnections(await databaseRequest("/api/database/connections"));
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function importFromDataGrip() {
    setImporting(true);
    setError("");
    setMessage("");
    try {
      const projects = await databaseRequest("/api/database/datagrip/sources");
      const count = projects.reduce((sum, project) => sum + project.sources.length, 0);
      if (!count) throw new Error("没有发现 DataGrip 数据源");
      if (!window.confirm(`发现 ${count} 个 DataGrip 数据源。全部导入并标记为只读保护？`)) return;
      const result = await databaseRequest("/api/database/datagrip/import", {
        method: "POST",
        body: JSON.stringify({})
      });
      setMessage(`已从 DataGrip 导入 ${result.count} 个数据源，全部为只读保护`);
      await load();
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function test(connection) {
    setBusyId(connection.id);
    setMessage("");
    setError("");
    try {
      const result = await databaseRequest(`/api/database/connections/${connection.id}/test`, { method: "POST" });
      setMessage(`${connection.name} 连接成功 · ${result.latencyMs} ms`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  async function toggleProtection(connection) {
    setBusyId(connection.id);
    setMessage("");
    setError("");
    try {
      if (connection.unlocked) {
        await databaseRequest(`/api/database/connections/${connection.id}/lock`, { method: "POST" });
        setMessage(`${connection.name} 已重新锁定`);
      } else {
        if (!window.confirm(`临时解锁「${connection.name}」的写入 15 分钟？`)) return;
        await databaseRequest(`/api/database/connections/${connection.id}/unlock`, {
          method: "POST",
          body: JSON.stringify({ minutes: 15 })
        });
        setMessage(`${connection.name} 已解锁写入 15 分钟`);
      }
      await load();
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  async function remove(connection) {
    if (!window.confirm(`删除连接「${connection.name}」？数据库本身不会被删除。`)) return;
    setBusyId(connection.id);
    try {
      await databaseRequest(`/api/database/connections/${connection.id}`, { method: "DELETE" });
      setConnections((current) => current.filter((entry) => entry.id !== connection.id));
      setMessage(`已删除连接「${connection.name}」`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  function openCreate() {
    setEditing(null);
    setShowModal(true);
  }

  function openEdit(connection) {
    setEditing(connection);
    setShowModal(true);
  }

  function openCopy(connection) {
    const { id, ...copy } = connection;
    setEditing({
      ...copy,
      name: `${connection.name} 副本`,
      copyFromId: id
    });
    setShowModal(true);
  }

  return (
    <section className="databaseConnections">
      <div className="databaseViewToolbar">
        <div>
          <span className="databaseToolbarEyebrow">连接</span>
          <strong>{connections.length} 个连接</strong>
        </div>
        <div>
          <button className="secondaryButton" onClick={importFromDataGrip} disabled={importing}><Download size={15} /><span>{importing ? "导入中…" : "导入 DataGrip"}</span></button>
          <button className="secondaryButton" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : ""} /><span>刷新</span></button>
          <button className="primaryButton" onClick={openCreate}><Plus size={15} /><span>新建连接</span></button>
        </div>
      </div>

      <ErrorNotice error={error} />
      <SuccessNotice message={message} />

      <div className="databaseConnectionGrid">
        {connections.map((connection) => (
          <article key={connection.id} className={`databaseConnectionCard ${connection.readOnly ? "protected" : ""}`}>
            <header>
              <span className="databaseConnectionIcon"><Database size={19} /></span>
              <span className="databaseConnectionTitle">
                <strong>{connection.name}</strong>
                <small>{connection.id === "local-sqlite" ? "内置本机数据库" : connection.environment === "production" ? "生产环境" : connection.environment === "development" ? "开发环境" : "本地连接"}</small>
              </span>
              <DriverBadge driver={connection.driver} />
            </header>
            <div className="databaseConnectionMeta">
              {connection.driver === "sqlite" ? (
                <span><HardDrive size={14} /><code>{connection.filePath}</code></span>
              ) : (
                <span><Server size={14} /><code>{connection.host}:{connection.port}{connection.database ? ` / ${connection.database}` : ""}</code></span>
              )}
              <span><KeyRound size={14} />{connection.driver === "sqlite" ? "无需密码" : connection.hasPassword ? "密码已存入钥匙串" : "尚未保存密码"}</span>
            </div>
            <div className="databaseConnectionState">
              {connection.readOnly ? (
                <span className={connection.unlocked ? "databaseStateChip unlocked" : "databaseStateChip locked"}>
                  {connection.unlocked ? <Unlock size={13} /> : <Lock size={13} />}
                  {connection.unlocked ? "写入已临时解锁" : "受保护 · 只读"}
                </span>
              ) : (
                <span className="databaseStateChip writable"><ShieldCheck size={13} />可直接写入</span>
              )}
            </div>
            <footer>
              <button className="secondaryButton" onClick={() => test(connection)} disabled={busyId === connection.id}>
                <Activity size={14} /><span>{busyId === connection.id ? "检查中…" : "测试连接"}</span>
              </button>
              {connection.readOnly && (
                <button className="secondaryButton" onClick={() => toggleProtection(connection)} disabled={busyId === connection.id}>
                  {connection.unlocked ? <Lock size={14} /> : <Unlock size={14} />}
                  <span>{connection.unlocked ? "重新锁定" : "临时解锁"}</span>
                </button>
              )}
              <button className="iconButton" onClick={() => openCopy(connection)} title="复制连接"><Copy size={15} /></button>
              <button className="iconButton" onClick={() => openEdit(connection)} title="编辑连接"><Settings2 size={15} /></button>
              {connection.id !== "local-sqlite" && (
                <button className="iconButton dangerIcon" onClick={() => remove(connection)} title="删除连接" disabled={busyId === connection.id}><Trash2 size={15} /></button>
              )}
            </footer>
          </article>
        ))}
        {!loading && !connections.length && (
          <EmptyDatabaseState icon={Server} title="还没有连接" action={<button className="primaryButton" onClick={openCreate}><Plus size={15} /><span>新建连接</span></button>}>
            添加 SQLite 文件或远程数据库连接。
          </EmptyDatabaseState>
        )}
      </div>

      {showModal && (
        <ConnectionModal
          connection={editing}
          onClose={() => setShowModal(false)}
          onSaved={async () => {
            setShowModal(false);
            setMessage("连接已保存");
            await load();
            await onRefresh?.();
          }}
        />
      )}
    </section>
  );
}

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "JOIN",
  "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "ON", "AS", "AND", "OR", "NOT",
  "NULL", "IS", "IN", "LIKE", "BETWEEN", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END",
  "DISTINCT", "UNION", "ALL", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "CREATE", "TABLE", "VIEW", "INDEX", "ALTER", "DROP", "WITH", "RECURSIVE", "ASC", "DESC",
  "TRUE", "FALSE", "PRAGMA", "EXPLAIN", "QUERY", "PLAN"
]);

const SQL_FUNCTIONS = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "IFNULL", "NULLIF", "LOWER", "UPPER",
  "LENGTH", "SUBSTR", "SUBSTRING", "TRIM", "ROUND", "ABS", "DATE", "DATETIME", "STRFTIME",
  "JULIANDAY", "ROW_NUMBER", "RANK", "DENSE_RANK", "OVER", "CAST", "JSON_EXTRACT", "JSON_OBJECT"
]);

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function tokenizeSql(sql) {
  const pattern = /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_$]*|\s+|.)/g;
  return String(sql || "").match(pattern) || [];
}

function schemaInfo(schema) {
  const tables = schema?.tables || [];
  const tableNames = new Set(tables.map((table) => String(table.name).toLowerCase()));
  const columnsByTable = new Map();
  const allColumns = new Map();
  for (const table of tables) {
    const tableKey = String(table.name).toLowerCase();
    const columns = table.columns || [];
    columnsByTable.set(tableKey, columns);
    for (const column of columns) {
      const key = String(column.name).toLowerCase();
      if (!allColumns.has(key)) allColumns.set(key, []);
      allColumns.get(key).push({ ...column, table: table.name, schema: table.schema });
    }
  }
  return { tables, tableNames, columnsByTable, allColumns };
}

function collectSqlAliases(sql) {
  const aliases = new Set();
  const text = String(sql || "");
  for (const match of text.matchAll(/\bAS\s+([A-Za-z_][A-Za-z0-9_$]*)/gi)) aliases.add(match[1].toLowerCase());
  for (const match of text.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][A-Za-z0-9_$.]*)\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_$]*)/gi)) {
    if (!SQL_KEYWORDS.has(match[2].toUpperCase())) aliases.add(match[2].toLowerCase());
  }
  for (const match of text.matchAll(/\b(?:WITH|,)\s*([A-Za-z_][A-Za-z0-9_$]*)\s+AS\s*\(/gi)) aliases.add(match[1].toLowerCase());
  return aliases;
}

function referencedSchemaTables(sql, schema) {
  const info = schemaInfo(schema);
  const text = String(sql || "").toLowerCase();
  return info.tables.filter((table) => new RegExp(`\\b${String(table.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text));
}

function currentSqlClause(sql, cursorPosition) {
  const before = String(sql || "").slice(0, cursorPosition);
  const matcher = /\b(SELECT|FROM|JOIN|WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|ON|SET|VALUES|LIMIT)\b/gi;
  let last = "";
  for (const match of before.matchAll(matcher)) last = match[1].toUpperCase().replace(/\s+/g, " ");
  return last;
}

function buildSqlSuggestions(sql, cursorPosition, schema) {
  const info = schemaInfo(schema);
  const before = String(sql || "").slice(0, cursorPosition);
  const dotted = before.match(/([A-Za-z_][A-Za-z0-9_$]*)\.([A-Za-z_][A-Za-z0-9_$]*)?$/);
  const wordMatch = before.match(/([A-Za-z_][A-Za-z0-9_$]*)$/);
  const prefix = wordMatch?.[1]?.toLowerCase() || "";
  const prefixStart = wordMatch ? cursorPosition - wordMatch[1].length : cursorPosition;
  const clause = currentSqlClause(sql, cursorPosition);
  const referenced = referencedSchemaTables(sql, schema);
  const items = [];
  const push = (label, type, detail, insertText = label) => {
    const key = `${type}:${label}:${detail || ""}`;
    if (items.some((item) => item.key === key)) return;
    items.push({ key, label, type, detail, insertText, prefixStart });
  };

  if (dotted) {
    const table = info.tables.find((entry) => entry.name.toLowerCase() === dotted[1].toLowerCase());
    for (const column of table?.columns || []) push(column.name, "column", `${table.name} · ${column.type || "字段"}`);
  } else if (["FROM", "JOIN", "UPDATE", "INTO"].includes(clause)) {
    for (const table of info.tables) push(table.name, "table", `${table.schema || "main"} · ${table.columns?.length || 0} 个字段`);
    for (const keyword of ["WHERE", "JOIN", "LEFT JOIN", "INNER JOIN", "GROUP BY", "ORDER BY", "LIMIT"]) push(keyword, "keyword", "SQL 关键字");
  } else if (["SELECT", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "ON", "SET"].includes(clause)) {
    const targetTables = referenced.length ? referenced : info.tables;
    for (const table of targetTables) {
      for (const column of table.columns || []) push(column.name, "column", `${table.name} · ${column.type || "字段"}`);
    }
    for (const fn of SQL_FUNCTIONS) push(fn, "function", "SQL 函数");
    for (const keyword of ["AS", "AND", "OR", "NOT", "NULL", "IS", "IN", "LIKE", "BETWEEN", "CASE", "WHEN", "THEN", "ELSE", "END", "DISTINCT", "ASC", "DESC"]) push(keyword, "keyword", "SQL 关键字");
    for (const table of info.tables) push(table.name, "table", `${table.schema || "main"} · 表`);
  } else {
    for (const keyword of SQL_KEYWORDS) push(keyword, "keyword", "SQL 关键字");
    for (const table of info.tables) push(table.name, "table", `${table.schema || "main"} · 表`);
  }

  const normalized = prefix.toLowerCase();
  const tableContext = ["FROM", "JOIN", "UPDATE", "INTO"].includes(clause);
  const priorities = tableContext
    ? { table: 0, keyword: 1, function: 2, column: 3 }
    : { column: 0, function: 1, table: 2, keyword: 3 };
  return items
    .filter((item) => !normalized || item.label.toLowerCase().startsWith(normalized) || item.label.toLowerCase().includes(normalized))
    .sort((a, b) => {
      const aStarts = a.label.toLowerCase().startsWith(normalized) ? 0 : 1;
      const bStarts = b.label.toLowerCase().startsWith(normalized) ? 0 : 1;
      return aStarts - bStarts
        || (priorities[a.type] ?? 9) - (priorities[b.type] ?? 9)
        || a.label.localeCompare(b.label);
    })
    .slice(0, 40);
}

function shouldShowSqlCompletions(before, prefix) {
  if (prefix.length >= 1 || /\.$/.test(before)) return true;
  return /(?:^|\s)(SELECT|FROM|WHERE|JOIN|ON|GROUP\s+BY|ORDER\s+BY|HAVING|SET|AND|OR)\s+$/i.test(before);
}

function getCaretCoordinates(textarea, position, editorElement) {
  if (!textarea || !editorElement) return { left: 38, top: 42 };
  const mirror = document.createElement("div");
  const style = window.getComputedStyle(textarea);
  for (const property of ["boxSizing", "width", "height", "overflowX", "overflowY", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontFamily", "lineHeight", "letterSpacing", "textTransform", "textIndent", "textRendering", "tabSize", "whiteSpace", "wordBreak"]) {
    mirror.style[property] = style[property];
  }
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.textContent = String(textarea.value || "").slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const lineHeight = parseFloat(style.lineHeight) || 16;
  const coordinates = {
    left: marker.offsetLeft - textarea.scrollLeft + 34,
    top: marker.offsetTop - textarea.scrollTop + lineHeight
  };
  document.body.removeChild(mirror);
  return coordinates;
}

function highlightSql(sql, schema) {
  const info = schemaInfo(schema);
  const aliases = collectSqlAliases(sql);
  const tokens = tokenizeSql(sql);
  let clause = "";
  let previousWord = "";
  let pendingByClause = "";
  return tokens.map((token, index) => {
    const upper = token.toUpperCase();
    if (upper === "GROUP") pendingByClause = "GROUP BY";
    else if (upper === "ORDER") pendingByClause = "ORDER BY";
    if (upper === "BY" && pendingByClause) {
      clause = pendingByClause;
      pendingByClause = "";
    } else if (["SELECT", "FROM", "JOIN", "WHERE", "HAVING", "ON", "SET", "VALUES", "LIMIT"].includes(upper)) {
      clause = upper;
    }

    let className = "";
    if (/^--|^\/\*/.test(token)) className = "sql-comment";
    else if (/^'|^"|^`/.test(token)) className = "sql-string";
    else if (/^\d/.test(token)) className = "sql-number";
    else if (/^[A-Za-z_]/.test(token)) {
      const next = tokens.slice(index + 1).find((item) => item.trim());
      const isFunction = next === "(" || SQL_FUNCTIONS.has(upper);
      const isAlias = previousWord === "AS" || aliases.has(token.toLowerCase());
      const isKnownTable = info.tableNames.has(token.toLowerCase());
      const isKnownColumn = info.allColumns.has(token.toLowerCase());
      const expressionClause = ["SELECT", "WHERE", "HAVING", "ON", "GROUP", "GROUP BY", "ORDER", "ORDER BY", "SET"].includes(clause);
      if (SQL_KEYWORDS.has(upper)) className = "sql-keyword";
      else if (isFunction) className = "sql-function";
      else if (isAlias) className = "sql-alias";
      else if (isKnownTable) className = "sql-table";
      else if (isKnownColumn) className = "sql-column";
      else if (expressionClause) className = "sql-unknown";
      previousWord = upper;
    } else if (!/^\s+$/.test(token)) {
      previousWord = token;
    }
    if (/^\s+$/.test(token) || /^[(),.;*+\-/%=<>!|]+$/.test(token)) return escapeHtml(token);
    return className ? `<span class="${className}">${escapeHtml(token)}</span>` : escapeHtml(token);
  }).join("");
}

function estimateColumnWidth(column, rows) {
  const lengths = [String(column).length, ...rows.slice(0, 120).map((row) => displayValue(row[column]).length)];
  return Math.min(360, Math.max(140, Math.max(...lengths) * 7.2 + 26));
}

function CellValueModal({ value, column, onClose }) {
  const text = typeof value === "object" && value !== null ? JSON.stringify(value, null, 2) : displayValue(value);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    function onKeyDown(event) { if (event.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  async function copy() {
    await navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }
  return (
    <div className="databaseModalBackdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="locusCellModal" role="dialog" aria-modal="true" aria-labelledby="cell-detail-title">
        <header>
          <div><strong id="cell-detail-title">{column}</strong><small>单元格详细内容</small></div>
          <div><button onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "已复制" : "复制"}</button><button onClick={onClose} aria-label="关闭"><X size={15} /></button></div>
        </header>
        <pre>{text}</pre>
      </section>
    </div>
  );
}

function QueryView({ draft, connections, settings, onDraftChange, onMetaRefresh, onNavigate, onToggleNavigator }) {
  const [dataResult, setDataResult] = useState(null);
  const [planResult, setPlanResult] = useState(null);
  const [latestResult, setLatestResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [resultTab, setResultTab] = useState("data");
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [schema, setSchema] = useState({ tables: [] });
  const [cellDetail, setCellDetail] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [suggestionPosition, setSuggestionPosition] = useState({ left: 38, top: 42 });
  const [completionContext, setCompletionContext] = useState(null);
  const textareaRef = useRef(null);
  const highlightRef = useRef(null);
  const lineNumbersRef = useRef(null);
  const editorRef = useRef(null);

  const connection = connections.find((entry) => entry.id === draft.connectionId) || connections[0] || null;
  const driver = connection?.driver || "sqlite";
  const readOnly = Boolean(connection?.readOnly && !connection.unlocked);
  const lines = String(draft.sql || "").split("\n");
  const activeResult = resultTab === "plan" ? planResult : dataResult;
  const filteredRows = useMemo(() => {
    const rows = activeResult?.rows || [];
    const term = filter.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => Object.values(row).some((value) => displayValue(value).toLowerCase().includes(term)));
  }, [activeResult, filter]);
  const highlightedSql = useMemo(() => highlightSql(draft.sql, schema), [draft.sql, schema]);
  const columnWidths = useMemo(() => {
    const columns = activeResult?.columns || [];
    return columns.map((column) => estimateColumnWidth(column, activeResult?.rows || []));
  }, [activeResult]);

  useEffect(() => {
    setDataResult(null);
    setPlanResult(null);
    setLatestResult(null);
    setError("");
    setNeedsUnlock(false);
    setResultTab("data");
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [draft.nonce]);

  useEffect(() => {
    let cancelled = false;
    if (!connection?.id) {
      setSchema({ tables: [] });
      return undefined;
    }
    databaseRequest(`/api/database/schema?connectionId=${encodeURIComponent(connection.id)}`)
      .then((next) => { if (!cancelled) setSchema(next); })
      .catch(() => { if (!cancelled) setSchema({ tables: [] }); });
    return () => { cancelled = true; };
  }, [connection?.id]);

  function syncHighlightScroll(event) {
    if (!highlightRef.current) return;
    highlightRef.current.scrollTop = event.currentTarget.scrollTop;
    highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
  }

  function updateCursor(event, { refreshCompletions = false } = {}) {
    const textarea = event.currentTarget;
    const position = textarea.selectionStart || 0;
    const before = String(draft.sql || "").slice(0, position);
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    setCursor({ line, column });
    if (refreshCompletions) {
      const nextSuggestions = buildSqlSuggestions(textarea.value, position, schema);
      const prefix = textarea.value.slice(0, position).match(/([A-Za-z_][A-Za-z0-9_$]*)$/)?.[1] || "";
      if (nextSuggestions.length && shouldShowSqlCompletions(textarea.value.slice(0, position), prefix)) {
        setSuggestions(nextSuggestions);
        setSuggestionIndex(0);
        setCompletionContext({ prefixStart: nextSuggestions[0].prefixStart });
        setSuggestionPosition(getCaretCoordinates(textarea, position, editorRef.current));
      } else {
        setSuggestions([]);
        setCompletionContext(null);
      }
    }
  }

  function onChangeSql(event) {
    const value = event.target.value;
    const position = event.target.selectionStart || value.length;
    onDraftChange?.({ sql: value });
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const nextSuggestions = buildSqlSuggestions(value, position, schema);
      const prefix = value.slice(0, position).match(/([A-Za-z_][A-Za-z0-9_$]*)$/)?.[1] || "";
      if (nextSuggestions.length && shouldShowSqlCompletions(value.slice(0, position), prefix)) {
        setSuggestions(nextSuggestions);
        setSuggestionIndex(0);
        setCompletionContext({ prefixStart: nextSuggestions[0].prefixStart });
        setSuggestionPosition(getCaretCoordinates(textarea, position, editorRef.current));
      } else {
        setSuggestions([]);
        setCompletionContext(null);
      }
    });
  }

  function acceptSuggestion(item = suggestions[suggestionIndex]) {
    if (!item || !textareaRef.current) return;
    const textarea = textareaRef.current;
    const start = completionContext?.prefixStart ?? textarea.selectionStart;
    const end = textarea.selectionStart;
    const nextSql = `${draft.sql.slice(0, start)}${item.insertText}${draft.sql.slice(end)}`;
    onDraftChange?.({ sql: nextSql });
    setSuggestions([]);
    setCompletionContext(null);
    requestAnimationFrame(() => {
      const nextPosition = start + item.insertText.length;
      textarea.focus();
      textarea.setSelectionRange(nextPosition, nextPosition);
    });
  }

  async function runQuery(explain = false) {
    if (!connection?.id || !String(draft.sql || "").trim()) return;
    const sql = explain
      ? driver === "redis"
        ? "INFO"
        : driver === "sqlite"
          ? `EXPLAIN QUERY PLAN ${draft.sql}`
          : `EXPLAIN ${draft.sql}`
      : draft.sql;
    setRunning(true);
    setError("");
    setNeedsUnlock(false);
    try {
      const next = await databaseRequest("/api/database/query", {
        method: "POST",
        body: JSON.stringify({ connectionId: connection.id, sql, maxRows: settings.maxRows })
      });
      setLatestResult(next);
      if (explain) setPlanResult(next);
      else setDataResult(next);
      setResultTab(explain ? "plan" : "data");
      await onMetaRefresh?.();
    } catch (err) {
      setError(err.message);
      setNeedsUnlock(err.code === "write_protected");
      setResultTab("messages");
    } finally {
      setRunning(false);
    }
  }

  async function unlockWrites() {
    if (!window.confirm("临时解锁写入 15 分钟？解锁期间的所有写入都会记录到本机审计日志。")) return;
    try {
      await databaseRequest(`/api/database/connections/${connection.id}/unlock`, {
        method: "POST",
        body: JSON.stringify({ minutes: 15 })
      });
      setNeedsUnlock(false);
      await onMetaRefresh?.();
    } catch (err) {
      setError(err.message);
    }
  }

  async function saveCurrentQuery() {
    const name = window.prompt("收藏这条查询，名称：", draft.title === "未命名查询" ? "" : draft.title);
    if (!name?.trim()) return;
    try {
      await databaseRequest("/api/database/saved", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), sql: draft.sql, connectionId: connection?.id })
      });
      onDraftChange?.({ title: name.trim() });
      await onMetaRefresh?.();
    } catch (err) {
      setError(err.message);
    }
  }

  function exportResult(format) {
    try {
      const extension = { csv: "csv", json: "json", markdown: "md", sql: "sql" }[format];
      downloadText(`locus-result-${Date.now()}.${extension}`, exportRows(activeResult, format), format === "json" ? "application/json" : "text/plain;charset=utf-8");
    } catch (err) {
      setError(err.message);
    }
  }

  function handleKeyDown(event) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      runQuery(false);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === " ") {
      event.preventDefault();
      const textarea = event.currentTarget;
      const position = textarea.selectionStart || 0;
      const nextSuggestions = buildSqlSuggestions(textarea.value, position, schema);
      if (nextSuggestions.length) {
        setSuggestions(nextSuggestions);
        setSuggestionIndex(0);
        setCompletionContext({ prefixStart: nextSuggestions[0].prefixStart });
        setSuggestionPosition(getCaretCoordinates(textarea, position, editorRef.current));
      }
      return;
    }
    if (suggestions.length) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSuggestionIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSuggestionIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        acceptSuggestion();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSuggestions([]);
        setCompletionContext(null);
      }
    }
  }

  function scrollEditor(event) {
    syncHighlightScroll(event);
    if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop;
  }

  const resultColumns = activeResult?.columns || [];
  const resultRows = resultTab === "plan" ? planResult?.rows || [] : filteredRows;

  return (
    <section className="locusQueryPage">
      <div className="locusQueryToolbar">
        <div className="locusQueryToolbarLeft">
          <button className="locusToolbarIcon" title="收起/展开数据库导航" onClick={onToggleNavigator}><PanelLeft size={16} /></button>
          <span className={`locusDriverTile toolbar driver-${driver}`}>{driverShort(driver)}</span>
          <span className="locusBreadcrumb"><strong>{connection?.name || "未连接"}</strong><ChevronRight size={12} /><span>{draft.title || "未命名查询"}</span></span>
          <span className={`locusModeChip ${readOnly ? "readonly" : ""}`}>{readOnly ? "只读" : "读写"}</span>
          <span className="locusAutoCommit">自动提交</span>
          <span className="locusConnected"><i />已连接</span>
        </div>
        <div className="locusQueryToolbarActions">
          <button className="locusRunButton" onClick={() => runQuery(false)} disabled={running || !connection}>
            <Play size={14} fill="currentColor" /><span>{running ? "执行中" : "运行"}</span><kbd>⌘ Enter</kbd>
          </button>
          <button className="locusToolbarButton" onClick={() => runQuery(true)} disabled={running || !connection}><Braces size={14} /><span>解释</span></button>
          <button className="locusToolbarIcon" onClick={saveCurrentQuery} title="保存查询"><Save size={15} /></button>
          <button className="locusToolbarIcon" onClick={() => textareaRef.current?.focus()} title="查找"><Search size={15} /></button>
          <button className="locusToolbarIcon" onClick={() => navigator.clipboard?.writeText(draft.sql)} title="复制 SQL"><Copy size={15} /></button>
          <button className="locusToolbarIcon" title="更多"><MoreHorizontal size={16} /></button>
        </div>
      </div>

      {error && (
        <div className="locusInlineError">
          <CircleAlert size={15} />
          <span>{error}</span>
          {needsUnlock && <button onClick={unlockWrites}><Unlock size={13} /> 解锁</button>}
          <button className="close" onClick={() => setError("")}><X size={13} /></button>
        </div>
      )}

      <div className="locusQuerySplit">
        <div className="locusEditorPane" ref={editorRef}>
          <div className="locusLineNumbers" aria-hidden="true" ref={lineNumbersRef}>
            {lines.map((_, index) => <span key={index}>{index + 1}</span>)}
          </div>
          <pre ref={highlightRef} className="locusSqlHighlight" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `${highlightedSql}\n` }} />
          <textarea
            ref={textareaRef}
            className="locusSqlInput withHighlight"
            value={draft.sql}
            onChange={onChangeSql}
            onSelect={(event) => updateCursor(event)}
            onKeyUp={(event) => updateCursor(event, { refreshCompletions: ["Backspace", "Delete"].includes(event.key) })}
            onClick={(event) => updateCursor(event, { refreshCompletions: true })}
            onScroll={scrollEditor}
            onKeyDown={handleKeyDown}
            onBlur={() => setTimeout(() => setSuggestions([]), 120)}
            spellCheck={false}
            placeholder={driver === "redis" ? "PING" : "输入 SQL…"}
          />
          {suggestions.length > 0 && (
            <div className="locusAutocomplete" style={{ left: suggestionPosition.left, top: suggestionPosition.top }}>
              <header><span>{suggestions[suggestionIndex]?.type === "table" ? "表" : suggestions[suggestionIndex]?.type === "column" ? "字段" : suggestions[suggestionIndex]?.type === "function" ? "函数" : "关键字"}</span><small>↑↓ 选择 · Enter 补全 · Esc 关闭</small></header>
              {suggestions.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  className={index === suggestionIndex ? "active" : ""}
                  onMouseDown={(event) => { event.preventDefault(); acceptSuggestion(item); }}
                  onMouseEnter={() => setSuggestionIndex(index)}
                >
                  <span className="locusSuggestionKind">{item.type === "table" ? "表" : item.type === "column" ? "字段" : item.type === "function" ? "函数" : "SQL"}</span>
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                </button>
              ))}
            </div>
          )}
          <div className="locusEditorFloating"><span>{driver === "redis" ? "Redis 命令行" : "SQL"}</span><span>{settings.maxRows} 行上限</span></div>
        </div>

        <div className="locusResultPane">
          <div className="locusResultTabs">
            {[
              ["data", "数据", dataResult?.rows?.length || 0],
              ["plan", "执行计划", planResult?.rows?.length || 0],
              ["messages", "消息", error ? 1 : 0],
              ["statistics", "统计", 0]
            ].map(([id, label, count]) => (
              <button key={id} className={resultTab === id ? "active" : ""} onClick={() => setResultTab(id)}>
                {label}{count > 0 && <span>{count}</span>}
              </button>
            ))}
            <span className="locusResultTabSpacer" />
            <label className="locusFilterInput">
              <Filter size={13} />
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选结果，例如 status = 'paid'" />
            </label>
            <button className="locusResultAction" disabled title="关系图"><Braces size={13} /> 关系</button>
            <button className="locusResultAction" onClick={() => navigator.clipboard?.writeText(JSON.stringify(activeResult?.rows || [], null, 2))} disabled={!activeResult}><Copy size={13} /> 复制</button>
            <button className="locusResultAction" onClick={() => exportResult("csv")} disabled={!activeResult?.rows?.length}><Download size={13} /> 导出</button>
          </div>

          <div className="locusResultContent">
            {resultTab === "data" || resultTab === "plan" ? (
              activeResult && resultColumns.length ? (
                <div className="locusDataGridWrap">
                  <table className="locusDataGrid" style={{ minWidth: `${Math.max(720, columnWidths.reduce((sum, width) => sum + width, 0))}px` }}>
                    <colgroup>{resultColumns.map((column, index) => <col key={column} style={{ width: `${columnWidths[index]}px` }} />)}</colgroup>
                    <thead><tr>{resultColumns.map((column) => <th key={column}><span>{column}</span><small>{resultTab === "plan" ? "计划" : "值"}</small></th>)}</tr></thead>
                    <tbody>
                      {resultRows.map((row, index) => (
                        <tr key={index}>
                          {resultColumns.map((column) => (
                            <td
                              key={column}
                              className={row[column] === null ? "null" : ""}
                              title={displayValue(row[column])}
                              onDoubleClick={() => setCellDetail({ column, value: row[column] })}
                            >
                              {displayValue(row[column])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="locusResultEmpty">
                  <Table2 size={22} />
                  <strong>{resultTab === "plan" ? "暂无执行计划" : "运行查询后，结果会显示在这里。"}</strong>
                  <span>{resultTab === "plan" ? "使用“解释”查看执行计划。" : "⌘ + Enter 运行"}</span>
                </div>
              )
            ) : resultTab === "messages" ? (
              <div className="locusMessages">
                {error ? <div className="failed">{error}</div> : latestResult ? <div><Check size={15} /> 查询完成，用时 {formatDuration(latestResult.durationMs)} · {latestResult.rows.length} 行{latestResult.affectedRows !== null ? ` · 影响 ${latestResult.affectedRows} 行` : ""}</div> : <div>暂无消息</div>}
              </div>
            ) : (
              <div className="locusStatistics">
                <div><span>执行时间</span><strong>{latestResult ? formatDuration(latestResult.durationMs) : "-"}</strong></div>
                <div><span>行数</span><strong>{latestResult?.rows?.length ?? "-"}</strong></div>
                <div><span>列数</span><strong>{latestResult?.columns?.length ?? "-"}</strong></div>
                <div><span>模式</span><strong>{latestResult?.mode || "-"}</strong></div>
                <div><span>影响行数</span><strong>{latestResult?.affectedRows ?? "-"}</strong></div>
                <div><span>上限</span><strong>{settings.maxRows}</strong></div>
              </div>
            )}
          </div>

          <div className="locusResultFooter">
            <span>{activeResult ? `第 1–${filteredRows.length} 行，共 ${activeResult.rows.length} 行` : "无结果"}</span>
            <span>{activeResult?.truncated ? "还有更多结果" : "就绪"}</span>
            <span className="locusResultFooterGrow" />
            <span>第 {cursor.line} 行，第 {cursor.column} 列</span>
            <span>UTF-8</span>
          </div>
        </div>
      </div>
      {cellDetail && <CellValueModal column={cellDetail.column} value={cellDetail.value} onClose={() => setCellDetail(null)} />}
    </section>
  );
}

function ObjectsView({ connection, onOpenQuery }) {
  const connectionId = connection?.id || "";
  const [objects, setObjects] = useState([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const loadObjects = useCallback(async () => {
    if (!connectionId) return;
    setLoading(true);
    setError("");
    try {
      const items = await databaseRequest(`/api/database/objects?connectionId=${encodeURIComponent(connectionId)}&q=${encodeURIComponent(query)}`);
      setObjects(items);
      setSelected(null);
      setDetail(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [connectionId, query]);

  useEffect(() => {
    const timer = setTimeout(loadObjects, 220);
    return () => clearTimeout(timer);
  }, [loadObjects]);

  async function openObject(object) {
    setSelected(object);
    setDetail(null);
    try {
      setDetail(await databaseRequest(`/api/database/object?connectionId=${encodeURIComponent(connectionId)}&name=${encodeURIComponent(object.name)}`));
    } catch (err) {
      setError(err.message);
    }
  }

  function queryObject(object) {
    const qualified = object.schema && object.schema !== "main" && object.schema !== "0" ? `${object.schema}.${object.name}` : object.name;
    const sql = object.type === "key"
      ? `TYPE ${object.name}`
      : `SELECT * FROM "${String(qualified).replaceAll('"', '""')}" LIMIT 100`;
    onOpenQuery?.({ connectionId, sql });
  }

  return (
    <section className="databaseObjectsView">
      <div className="databaseObjectsToolbar">
        <div className="databaseScopedConnection"><Database size={15} /><strong>{connection?.name || "未连接"}</strong><span>{connection?.driver || "-"}</span></div>
        <label className="databaseSearchField">
          <Search size={15} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索表、视图、索引或 Redis 键" />
        </label>
        <button className="secondaryButton" onClick={loadObjects} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : ""} /><span>刷新</span></button>
      </div>
      <ErrorNotice error={error} />
      <div className="databaseObjectsLayout">
        <div className="databaseObjectList">
          <header><span>对象</span><small>{objects.length}</small></header>
          {objects.map((object) => (
            <button key={`${object.schema}-${object.name}-${object.type}`} className={selected?.name === object.name ? "selected" : ""} onClick={() => openObject(object)}>
              <span className={`databaseObjectType type-${object.type?.toLowerCase()}`}>{object.type?.slice(0, 3).toUpperCase()}</span>
              <span><strong>{object.name}</strong><small>{object.schema || "main"}</small></span>
              <ChevronRight size={14} />
            </button>
          ))}
          {!loading && !objects.length && <span className="databaseAsideEmpty">没有匹配的对象</span>}
        </div>
        <div className="databaseObjectDetail">
          {selected ? (
            <>
              <header>
                <div><span className="databaseObjectType large">{selected.type?.slice(0, 3).toUpperCase()}</span><div><h3>{selected.name}</h3><p>{selected.schema || "main"} · {selected.type}</p></div></div>
                <button className="secondaryButton" onClick={() => queryObject(selected)}><FileCode2 size={15} /><span>打开查询</span></button>
              </header>
              {!detail && !error && <div className="databaseLoadingBlock"><RefreshCw size={18} className="spin" /><span>读取对象结构…</span></div>}
              {detail?.columns?.length > 0 && (
                <div className="databaseObjectSection">
                  <h4>字段</h4>
                  <div className="databaseObjectTableWrap">
                    <table className="databaseObjectTable">
                      <thead><tr><th>名称</th><th>类型</th><th>可空</th><th>默认值</th></tr></thead>
                      <tbody>
                        {detail.columns.map((column, index) => (
                          <tr key={`${column.name}-${index}`}>
                            <td><code>{column.name}</code></td><td>{column.type || "-"}</td><td>{String(column.nullable ?? column.notnull === 0)}</td><td>{displayValue(column.default_value ?? column.dflt_value)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {detail?.indexes?.length > 0 && (
                <div className="databaseObjectSection">
                  <h4>索引</h4>
                  <div className="databaseIndexList">
                    {detail.indexes.map((index, position) => (
                      <div key={`${index.name}-${position}`}><strong>{index.name}</strong><span>{index.columns || (index.unique ? "唯一索引" : "索引")}</span></div>
                    ))}
                  </div>
                </div>
              )}
              {(detail?.definition || detail?.type) && (
                <div className="databaseObjectSection">
                  <h4>{detail.type ? "Redis 值预览" : "定义"}</h4>
                  <pre className="databaseDefinition">{detail.definition || JSON.stringify({ type: detail.type, ttl: detail.ttl, value: detail.value }, null, 2)}</pre>
                </div>
              )}
            </>
          ) : (
            <EmptyDatabaseState icon={Table2} title="选择一个对象">查看字段、索引和定义，或直接生成查询。</EmptyDatabaseState>
          )}
        </div>
      </div>
    </section>
  );
}

function HistoryView({ onOpenQuery, onNavigate }) {
  const [tab, setTab] = useState("history");
  const [history, setHistory] = useState([]);
  const [saved, setSaved] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const [nextHistory, nextSaved] = await Promise.all([
        databaseRequest("/api/database/history?limit=200"),
        databaseRequest("/api/database/saved")
      ]);
      setHistory(nextHistory);
      setSaved(nextSaved);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function clear() {
    if (!window.confirm("清空全部查询历史？收藏不会被删除。")) return;
    try {
      await databaseRequest("/api/database/history", { method: "DELETE" });
      setHistory([]);
    } catch (err) {
      setError(err.message);
    }
  }

  async function removeSaved(id) {
    try {
      await databaseRequest(`/api/database/saved/${id}`, { method: "DELETE" });
      setSaved((current) => current.filter((entry) => entry.id !== id));
    } catch (err) {
      setError(err.message);
    }
  }

  const entries = tab === "history" ? history : saved;

  return (
    <section className="databaseHistoryView">
      <div className="databaseViewToolbar">
        <div className="databaseSegmented">
          <button className={tab === "history" ? "selected" : ""} onClick={() => setTab("history")}><History size={14} />历史</button>
          <button className={tab === "saved" ? "selected" : ""} onClick={() => setTab("saved")}><Save size={14} />收藏</button>
        </div>
        <div>
          <button className="secondaryButton" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : ""} /><span>刷新</span></button>
          {tab === "history" && <button className="secondaryButton dangerButton" onClick={clear}><Trash2 size={15} /><span>清空历史</span></button>}
          <button className="primaryButton" onClick={() => onNavigate?.("query")}><FileCode2 size={15} /><span>打开查询</span></button>
        </div>
      </div>
      <ErrorNotice error={error} />
      <div className="databaseHistoryList">
        {entries.map((entry) => (
          <article key={entry.id} className={entry.success === false ? "failed" : ""}>
            <header>
              <span className="databaseHistoryIcon">{tab === "saved" ? <Save size={16} /> : <Clock3 size={16} />}</span>
              <div>
                <strong>{entry.name || entry.connectionName}</strong>
                <small>{tab === "saved" ? `更新于 ${formatDateTime(entry.updatedAt)}` : `${formatDateTime(entry.at)} · ${entry.driver} · ${formatDuration(entry.durationMs)}`}</small>
              </div>
              {tab === "history" && <span className={entry.success ? "databaseHistoryBadge success" : "databaseHistoryBadge failed"}>{entry.success ? `${entry.rowCount} 行` : "失败"}</span>}
            </header>
            <pre>{entry.sql}</pre>
            {entry.error && <p>{entry.error}</p>}
            <footer>
              <button className="secondaryButton" onClick={() => onOpenQuery?.({ connectionId: entry.connectionId, sql: entry.sql })}><FileCode2 size={14} /><span>载入查询</span></button>
              <button className="iconButton" onClick={() => navigator.clipboard?.writeText(entry.sql)} title="复制 SQL"><Copy size={14} /></button>
              {tab === "saved" && <button className="iconButton dangerIcon" onClick={() => removeSaved(entry.id)} title="删除收藏"><Trash2 size={14} /></button>}
            </footer>
          </article>
        ))}
        {!loading && !entries.length && (
          <EmptyDatabaseState icon={tab === "history" ? History : Save} title={tab === "history" ? "还没有查询历史" : "还没有收藏查询"}>
            {tab === "history" ? "查询后会自动记录语句、耗时与结果行数。" : "在查询页保存常用语句，它们会出现在这里。"}
          </EmptyDatabaseState>
        )}
      </div>
    </section>
  );
}

function TransferView({ connection, onOpenQuery }) {
  const connectionId = connection?.id || "";
  const [table, setTable] = useState("");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [format, setFormat] = useState("csv");
  const [exportSql, setExportSql] = useState("SELECT * FROM _device_operate_meta;");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function chooseFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
    if (!table) setTable(file.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_]/g, "_"));
  }

  async function importFile() {
    setBusy("import");
    setError("");
    setMessage("");
    try {
      const result = await databaseRequest("/api/database/import-csv", {
        method: "POST",
        body: JSON.stringify({ connectionId, table, csv })
      });
      setMessage(`已导入 ${result.rows} 行到 ${result.table}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function exportQuery() {
    setBusy("export");
    setError("");
    setMessage("");
    try {
      const result = await databaseRequest("/api/database/query", {
        method: "POST",
        body: JSON.stringify({ connectionId, sql: exportSql })
      });
      if (!result.columns.length) throw new Error("这条语句没有返回可导出的表格");
      const extension = { csv: "csv", json: "json", markdown: "md", sql: "sql" }[format];
      downloadText(`database-export-${Date.now()}.${extension}`, exportRows(result, format), format === "json" ? "application/json" : "text/plain;charset=utf-8");
      setMessage(`已导出 ${result.rows.length} 行 · ${format.toUpperCase()}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="databaseTransferView">
      <div className="databaseViewToolbar">
        <div className="databaseScopedConnection"><FileInput size={15} /><strong>{connection?.name || "未连接"}</strong><span>{connection?.driver || "-"}</span></div>
      </div>
      <ErrorNotice error={error} />
      <SuccessNotice message={message} />
      <div className="databaseTransferGrid">
        <article className="databasePanel databaseTransferCard">
          <header>
            <span className="databaseTransferIcon"><Upload size={19} /></span>
            <div><h3>导入 CSV</h3><p>第一行作为表头；首版会创建或追加到同名表，字段类型为 TEXT。</p></div>
          </header>
          <label className="databaseField">
            <span>目标表名</span>
            <input value={table} onChange={(event) => setTable(event.target.value)} placeholder="imported_data" />
          </label>
          <label className="databaseFileDrop">
            <input type="file" accept=".csv,text/csv" onChange={chooseFile} />
            <FileInput size={22} />
            <strong>{fileName || "选择 CSV 文件"}</strong>
            <span>{csv ? `${csv.split(/\r?\n/).filter(Boolean).length - 1} 行预览` : "点击选择，文件只在本机读取"}</span>
          </label>
          {connection?.driver === "redis" && <div className="databaseProductionWarning"><CircleAlert size={16} /><span>Redis 不支持 CSV 表导入，请切换到 SQL 连接。</span></div>}
          <footer>
            <button className="primaryButton" onClick={importFile} disabled={busy === "import" || !csv || !table || connection?.driver === "redis"}>
              <Upload size={15} /><span>{busy === "import" ? "导入中…" : "导入 CSV"}</span>
            </button>
          </footer>
        </article>

        <article className="databasePanel databaseTransferCard">
          <header>
            <span className="databaseTransferIcon"><Download size={19} /></span>
            <div><h3>导出查询结果</h3><p>运行一条只读查询，并导出当前结果。大结果受设置里的行数上限约束。</p></div>
          </header>
          <label className="databaseField">
            <span>格式</span>
            <select value={format} onChange={(event) => setFormat(event.target.value)}>
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
              <option value="markdown">Markdown</option>
              <option value="sql">SQL INSERT</option>
            </select>
          </label>
          <label className="databaseField">
            <span>查询</span>
            <textarea className="databaseExportEditor" value={exportSql} onChange={(event) => setExportSql(event.target.value)} spellCheck={false} />
          </label>
          <footer>
            <button className="secondaryButton" onClick={() => onOpenQuery?.({ connectionId, sql: exportSql })}><FileCode2 size={15} /><span>在查询页打开</span></button>
            <button className="primaryButton" onClick={exportQuery} disabled={busy === "export" || !connectionId || !exportSql.trim()}>
              <Download size={15} /><span>{busy === "export" ? "导出中…" : `导出 ${format.toUpperCase()}`}</span>
            </button>
          </footer>
        </article>
      </div>
    </section>
  );
}

function AdministrationView({ connection }) {
  const connectionId = connection?.id || "";
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!connectionId) return;
    setLoading(true);
    try {
      setData(await databaseRequest(`/api/database/administration?connectionId=${encodeURIComponent(connectionId)}`));
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [connectionId]);

  useEffect(() => { load(); }, [load]);

  const sessionColumns = useMemo(() => {
    if (!data?.sessions?.length) return [];
    return Object.keys(data.sessions[0]);
  }, [data]);

  return (
    <section className="databaseAdministrationView">
      <div className="databaseViewToolbar">
        <div className="databaseScopedConnection"><Server size={15} /><strong>{connection?.name || "未连接"}</strong><span>{connection?.driver || "-"}</span></div>
        <button className="secondaryButton" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : ""} /><span>刷新</span></button>
      </div>
      <ErrorNotice error={error} />
      <div className="databaseAdminStats">
        <div><span>驱动</span><strong>{data?.connection?.driver || "-"}</strong></div>
        <div><span>版本</span><strong>{data?.version || "-"}</strong></div>
        <div><span>会话</span><strong>{data?.sessions?.length ?? 0}</strong></div>
      </div>
      <div className="databaseAdminGrid">
        <div className="databasePanel">
          <div className="databasePanelHeader"><div><h3>会话</h3><p>当前服务器连接与执行状态。</p></div></div>
          {data?.sessions?.length ? (
            <div className="databaseAdminTableWrap">
              <table className="databaseAdminTable">
                <thead><tr>{sessionColumns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
                <tbody>{data.sessions.map((session, index) => <tr key={session.id ?? index}>{sessionColumns.map((column) => <td key={column}>{displayValue(session[column])}</td>)}</tr>)}</tbody>
              </table>
            </div>
          ) : <EmptyDatabaseState icon={Activity} title="没有可显示的会话">Redis 或嵌入式数据库可能不提供会话列表。</EmptyDatabaseState>}
        </div>
        <div className="databasePanel">
          <div className="databasePanelHeader"><div><h3>变量与状态</h3><p>驱动的运行参数与服务器信息。</p></div></div>
          <div className="databaseVariableList">
            {(data?.variables || []).map((variable, index) => (
              <div key={`${variable.name}-${index}`}><strong>{variable.name}</strong><code>{displayValue(variable.value)}</code></div>
            ))}
            {!data?.variables?.length && <span className="databaseAsideEmpty">没有返回额外变量</span>}
          </div>
          {data?.filePath && <div className="databaseFilePath"><HardDrive size={15} /><code>{data.filePath}</code></div>}
        </div>
      </div>
    </section>
  );
}

function DatabaseSettingsView() {
  const [settings, setSettings] = useState({ maxRows: 500, queryTimeoutMs: 30_000, confirmProductionWrites: true, historyLimit: 200 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    databaseRequest("/api/database/settings").then(setSettings).catch((err) => setError(err.message));
  }, []);

  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSettings(await databaseRequest("/api/database/settings", { method: "PATCH", body: JSON.stringify(settings) }));
      setMessage("数据库设置已保存");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="databaseSettingsView">
      <ErrorNotice error={error} />
      <SuccessNotice message={message} />
      <div className="databaseSettingsGrid">
        <div className="databasePanel databaseSettingsPanel">
          <div className="databasePanelHeader"><div><h3>查询</h3><p>控制每次返回的行数和远程查询超时。</p></div></div>
          <label className="databaseField">
            <span>最大返回行数</span>
            <input type="number" min="1" max="5000" value={settings.maxRows} onChange={(event) => setSettings((current) => ({ ...current, maxRows: Number(event.target.value) }))} />
            <small>结果超出时只显示前 N 行，避免一次性占用过多内存。</small>
          </label>
          <label className="databaseField">
            <span>查询超时（毫秒）</span>
            <input type="number" min="1000" max="300000" step="1000" value={settings.queryTimeoutMs} onChange={(event) => setSettings((current) => ({ ...current, queryTimeoutMs: Number(event.target.value) }))} />
            <small>PostgreSQL 会设置 statement_timeout；MySQL 使用驱动超时。</small>
          </label>
          <label className="databaseField">
            <span>历史保留条数</span>
            <input type="number" min="20" max="1000" value={settings.historyLimit} onChange={(event) => setSettings((current) => ({ ...current, historyLimit: Number(event.target.value) }))} />
          </label>
          <label className="databaseToggleField">
            <input type="checkbox" checked={settings.confirmProductionWrites} onChange={(event) => setSettings((current) => ({ ...current, confirmProductionWrites: event.target.checked }))} />
            <span><strong>生产连接写入前确认</strong><small>保持开启时，生产环境连接即使关闭只读也需要临时解锁。</small></span>
          </label>
          <button className="primaryButton" onClick={save} disabled={busy}><Save size={15} /><span>{busy ? "保存中…" : "保存设置"}</span></button>
        </div>

        <div className="databasePanel databasePrivacyPanel">
          <div className="databasePanelHeader"><div><h3>安全与数据位置</h3><p>参考 Locus 的生产保护，但适配 macOS。</p></div></div>
          <div className="databasePrivacyItem"><ShieldCheck size={18} /><div><strong>密码</strong><p>远程连接密码通过 macOS 钥匙串保存。API 只返回是否已保存，不返回密码本身。</p></div></div>
          <div className="databasePrivacyItem"><Lock size={18} /><div><strong>只读保护</strong><p>标记为受保护的连接会阻止修改语句，直到你临时解锁。每次解锁和写入都会追加本机审计日志。</p></div></div>
          <div className="databasePrivacyItem"><HardDrive size={18} /><div><strong>本机文件</strong><p>连接配置、收藏、历史和审计日志位于 ~/.config/device-operate。内置数据库文件也保存在这里。</p></div></div>
          <div className="databasePrivacyItem"><Archive size={18} /><div><strong>参考来源</strong><p>产品模型来自 refs/locus 的 Locus 参考实现；本工具是 macOS 原生桥接，不运行 Windows 二进制。</p></div></div>
        </div>
      </div>
    </section>
  );
}
