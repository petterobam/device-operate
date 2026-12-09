import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AppWindow,
  Archive,
  ArrowLeft,
  BarChart3,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Download,
  FileText,
  FolderOpen,
  Gauge,
  TimerReset,
  Focus,
  PanelsTopLeft,
  ShieldBan,
  History,
  Info,
  Layers3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Tag,
  Trash2,
  TrendingUp,
  Zap
} from "lucide-react";
import "./trace-workspace.css";

const COLORS = ["#2f76b7", "#2d8a72", "#7a62c2", "#d28a2e", "#c95668", "#4c8b9d", "#927543", "#8b64a8"];


function pad(value) {
  return String(value).padStart(2, "0");
}

function dayKey(value = new Date()) {
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatDuration(value) {
  const seconds = Math.max(0, Math.round(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours}小时${minutes ? `${minutes}分` : ""}`;
  if (minutes) return `${minutes}分`;
  return `${seconds}秒`;
}

function formatTime(value) {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function formatDateTime(value) {
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function tagColor(tag) {
  return COLORS[(tag?.colorIndex || 0) % COLORS.length];
}

function eventItem(event) {
  return event.item?.label || event.title || event.appName;
}

function shiftDay(value, delta) {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + delta);
  return dayKey(date);
}

function TagPill({ tag }) {
  if (!tag) return <span className="tracePill untagged"><span className="traceDot" />未归类</span>;
  return <span className="tracePill"><span className="traceDot" style={{ background: tagColor(tag) }} />{tag.name}</span>;
}

function EmptyState({ icon: Icon = Activity, title, note, action }) {
  return (
    <div className="traceEmpty">
      <div className="traceEmptyIcon"><Icon size={22} /></div>
      <strong>{title}</strong>
      <p>{note}</p>
      {action}
    </div>
  );
}

function StatCard({ label, value, note, icon: Icon, accent }) {
  return (
    <div className="traceStatCard">
      <span className="traceStatIcon" style={accent ? { background: `${accent}18`, color: accent } : undefined}>{Icon && <Icon size={17} />}</span>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
      </div>
    </div>
  );
}

function TagBars({ items, total }) {
  if (!items?.length) return <EmptyState title="还没有标签数据" note="保持应用运行，几秒后就会开始记录；也可以先加载演示数据看看界面。" />;
  return (
    <div className="traceTagBars">
      {items.map((entry) => (
        <div className="traceTagBar" key={entry.tag?.id || 0}>
          <div className="traceTagBarHead">
            <TagPill tag={entry.tag} />
            <strong>{formatDuration(entry.seconds)}</strong>
          </div>
          <div className="traceBarTrack">
            <span style={{ width: `${total ? Math.max(2, (entry.seconds / total) * 100) : 0}%`, background: tagColor(entry.tag) }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function HourChart({ summary }) {
  const colors = new Map();
  for (const entry of summary?.byTag || []) {
    if (entry.tag) colors.set(entry.tag.id, tagColor(entry.tag));
  }
  return (
    <div className="traceHourChart" aria-label="按小时使用情况">
      {Array.from({ length: 24 }, (_, hour) => {
        const entries = (summary?.hourly || []).filter((entry) => entry.hour === hour);
        const total = entries.reduce((sum, entry) => sum + entry.seconds, 0);
        return (
          <div className="traceHourCell" key={hour} title={`${pad(hour)}:00 · ${formatDuration(total)}`}>
            <div className="traceHourStack">
              {entries.map((entry) => (
                <span
                  key={`${hour}-${entry.tag?.id || 0}`}
                  style={{
                    height: `${Math.min(100, (entry.seconds / 3600) * 100)}%`,
                    background: entry.tag ? colors.get(entry.tag.id) : "#aab3bd"
                  }}
                />
              ))}
            </div>
            <small>{hour % 4 === 0 ? pad(hour) : ""}</small>
          </div>
        );
      })}
    </div>
  );
}

function OverviewView({ data, onView }) {
  const { summary, focus, appRuns, blocks } = data;
  const topApp = summary.byApp?.[0];
  return (
    <div className="traceOverview">
      <div className="traceOverviewHero">
        <div className="traceHeroAmount">
          <span>今天已记录</span>
          <strong>{formatDuration(summary.total)}</strong>
          <small>{summary.first && summary.last ? `${formatTime(summary.first)} — ${formatTime(summary.last)}` : "等待新的活动"}</small>
        </div>
        <div className="traceHeroRing" style={{ "--trace-score": `${focus.score * 3.6}deg` }}>
          <div><strong>{focus.score}</strong><span>专注度</span></div>
        </div>
        <div className="traceHeroFacts">
          <div><span>深度工作</span><strong>{formatDuration(focus.deepSeconds)}</strong></div>
          <div><span>应用切换</span><strong>{focus.switches} 次</strong></div>
          <div><span>最常用</span><strong>{topApp?.appName || "暂无"}</strong></div>
        </div>
      </div>

      <div className="traceStatGrid">
        <StatCard label="有效记录" value={summary.total ? formatDuration(summary.total) : "0秒"} note={`${data.events.length} 条停留记录`} icon={TimerReset} accent="#2f76b7" />
        <StatCard label="专注时间" value={formatDuration(focus.focusSeconds)} note={`深度工作 ${formatDuration(focus.deepSeconds)}`} icon={Focus} accent="#2d8a72" />
        <StatCard label="应用数量" value={`${summary.byApp.length} 个`} note={topApp ? `${topApp.appName} 最常使用` : "暂无应用记录"} icon={PanelsTopLeft} accent="#7a62c2" />
        <StatCard label="分心时间" value={formatDuration(focus.distractionSeconds)} note={`每小时 ${focus.switchesPerHour.toFixed(1)} 次切换`} icon={ShieldBan} accent="#c95668" />
      </div>

      <div className="traceTwoColumn">
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>时间分布</h3><p>今天每个小时的活动密度</p></div><button className="traceTextButton" onClick={() => onView("lanes")}>查看轨迹 <ChevronRight size={14} /></button></div>
          <HourChart summary={summary} />
        </section>
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>标签占比</h3><p>按规则与手动时段实时计算</p></div></div>
          <TagBars items={summary.byTag} total={summary.total} />
        </section>
      </div>

      <div className="traceTwoColumn wideLeft">
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>应用分布</h3><p>只统计前台应用</p></div><button className="traceTextButton" onClick={() => onView("by-app")}>全部应用 <ChevronRight size={14} /></button></div>
          <div className="traceAppList">
            {(summary.byApp || []).slice(0, 8).map((entry) => (
              <div className="traceAppRow" key={entry.bundleID}>
                <div className="traceAppBadge">{entry.appName.slice(0, 1).toUpperCase()}</div>
                <div className="traceAppMeta"><strong>{entry.appName}</strong><span><TagPill tag={entry.tag} /></span></div>
                <div className="traceAppMeter"><span style={{ width: `${summary.byApp[0]?.seconds ? (entry.seconds / summary.byApp[0].seconds) * 100 : 0}%`, background: tagColor(entry.tag) }} /></div>
                <em>{formatDuration(entry.seconds)}</em>
              </div>
            ))}
            {!summary.byApp?.length && <EmptyState title="还没有应用记录" note="确认辅助功能权限后保持应用运行，采集器会自动记录前台应用。" />}
          </div>
        </section>
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>最近时段</h3><p>相关记录自动合并为一段</p></div><button className="traceTextButton" onClick={() => onView("records")}>逐条查看 <ChevronRight size={14} /></button></div>
          <div className="traceRecentList">
            {(blocks || []).slice(-7).reverse().map((block) => (
              <div className="traceRecentRow" key={block.id}>
                <span className="traceRecentDot" style={{ background: tagColor(block.tag) }} />
                <div><strong>{block.title || "活动"}</strong><span>{formatTime(block.start)} — {formatTime(block.end)}</span></div>
                <em>{formatDuration(block.seconds)}</em>
              </div>
            ))}
            {!blocks?.length && <EmptyState title="还没有时间段" note="记录出现后会按标签整理成可回看的时间段。" />}
          </div>
        </section>
      </div>
    </div>
  );
}

function LaneRow({ row, range, open }) {
  const dayMs = range.end - range.start;
  return (
    <div className={`traceLaneRow ${open ? "openLane" : ""}`}>
      <div className="traceLaneLabel">
        <span className="traceDot" style={{ background: row.tag ? tagColor(row.tag) : (open ? "#89939e" : "#aab3bd") }} />
        <span title={row.label}>{row.label}</span>
        <em>{formatDuration(row.seconds)}</em>
      </div>
      <div className="traceLaneTrack">
        {(row.bars || []).map((bar, index) => (
          <span
            className={`traceLaneBar ${bar.faint ? "faint" : ""}`}
            key={`${bar.start}-${index}`}
            title={`${bar.appName || row.label} · ${formatTime(bar.start)} – ${formatTime(bar.end)}`}
            style={{
              left: `${Math.max(0, ((bar.start - range.start) / dayMs) * 100)}%`,
              width: `${Math.max(0.18, ((bar.end - bar.start) / dayMs) * 100)}%`,
              background: tagColor(bar.tag)
            }}
          />
        ))}
      </div>
    </div>
  );
}

function LanesView({ data }) {
  const { lanes, summary } = data;
  const empty = !lanes.front.length && !lanes.open.length;
  return (
    <section className="traceCard traceLanesCard">
      <div className="traceCardHeader">
        <div><h3>一天的并行轨迹</h3><p>上方只统计前台活动，下方浅色轨迹表示应用仍在运行</p></div>
        <span className="traceMutedBadge">{formatDuration(summary.total)} · {data.events.length} 条记录</span>
      </div>
      {empty ? <EmptyState title="还没有轨迹" note="开始记录后，每个标签会占据一条时间轨道。" /> : (
        <div className="traceLanes">
          <div className="traceHourAxis">
            {[0, 4, 8, 12, 16, 20, 24].map((hour) => <span key={hour} style={{ left: `${(hour / 24) * 100}%` }}>{pad(hour)}:00</span>)}
          </div>
          {lanes.front.map((row) => <LaneRow row={row} range={data.range} key={row.id} />)}
          {!!lanes.media?.length && <div className="traceLaneDivider"><span>声音与通话</span></div>}
          {(lanes.media || []).map((row) => <LaneRow row={row} range={data.range} key={row.id} />)}
          {!!lanes.open.length && <div className="traceLaneDivider"><span>打开的应用</span></div>}
          {lanes.open.map((row) => <LaneRow row={row} range={data.range} key={row.id} open />)}
        </div>
      )}
    </section>
  );
}

function TreeNode({ node, level = 0, expanded, onToggle }) {
  const open = expanded.has(node.id);
  return (
    <>
      <button className={`traceTreeRow level-${level}`} onClick={() => node.children?.length && onToggle(node.id)}>
        {node.children?.length ? (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <span className="traceTreeSpacer" />}
        {node.kind === "tag" && <TagPill tag={node.tag} />}
        {node.kind === "app" && <AppWindow size={14} />}
        {node.kind === "file" && <FileText size={14} />}
        {node.kind === "web" && <Archive size={14} />}
        {node.kind === "window" && <Layers3 size={14} />}
        {node.kind === "project" && <FolderOpen size={14} />}
        {node.kind === "page" && <FileText size={14} />}
        <span className="traceTreeLabel" title={node.label}>{node.label}</span>
        <span className="traceTreeBar"><i style={{ width: `${Math.max(2, (node.seconds / (node.rootSeconds || node.seconds || 1)) * 100)}%`, background: tagColor(node.tag) }} /></span>
        <strong>{formatDuration(node.seconds)}</strong>
      </button>
      {open && node.children?.map((child) => <TreeNode node={{ ...child, rootSeconds: node.rootSeconds || node.seconds }} level={level + 1} expanded={expanded} onToggle={onToggle} key={child.id} />)}
    </>
  );
}

function DayColumn({ events, range }) {
  const dayMs = range.end - range.start;
  return (
    <div className="traceDayColumn">
      <div className="traceDayColumnHead"><strong>当日时间线</strong><span>{events.length} 段</span></div>
      <div className="traceDayColumnTrack">
        {[0, 6, 12, 18, 24].map((hour) => <span className="traceDayHour" key={hour} style={{ top: `${(hour / 24) * 100}%` }}><i>{pad(hour)}</i></span>)}
        {[...events].reverse().map((event) => (
          <span
            className="traceDayBlock"
            key={event.id}
            title={`${event.appName} · ${eventItem(event)}\n${formatTime(event.start)} – ${formatTime(event.end)} · ${formatDuration(event.seconds)}`}
            style={{
              top: `${Math.max(0, ((event.start - range.start) / dayMs) * 100)}%`,
              height: `${Math.max(0.22, ((event.end - event.start) / dayMs) * 100)}%`,
              background: tagColor(event.primaryTag)
            }}
          />
        ))}
      </div>
    </div>
  );
}

function TimelineView({ data, mode }) {
  const treeKey = mode === "timeline" ? "by-tag" : mode;
  const nodes = data.trees[treeKey] || [];
  const [expanded, setExpanded] = useState(() => new Set(nodes.slice(0, 8).map((node) => node.id)));
  useEffect(() => {
    setExpanded(new Set(nodes.slice(0, 8).map((node) => node.id)));
  }, [mode, data.date]);
  const toggle = (id) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  if (!data.events.length) return <EmptyState icon={Clock3} title="还没有活动记录" note="保持“我的轨迹”运行，前台应用、窗口、文件和网页会在这里逐层展开。" />;
  return (
    <div className="traceTimelineLayout">
      <section className="traceCard traceTreeCard">
        <div className="traceCardHeader"><div><h3>{mode === "projects" ? "按项目展开" : mode === "by-app" ? "按应用展开" : "按标签展开"}</h3><p>点击每一层展开更细的记录</p></div><span className="traceMutedBadge">{formatDuration(data.summary.total)}</span></div>
        <div className="traceTreeHead"><span>层级</span><span>时间占比</span><span>时长</span></div>
        {nodes.map((node) => <TreeNode node={{ ...node, rootSeconds: node.seconds }} expanded={expanded} onToggle={toggle} key={node.id} />)}
      </section>
      <DayColumn events={data.events} range={data.range} />
    </div>
  );
}

function RecordsView({ data, api, onChanged }) {
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setSelected((current) => current ? data.events.find((event) => event.id === current.id) || null : data.events[0] || null);
  }, [data.date, data.events.length]);
  async function toggleTag(tag) {
    if (!selected) return;
    const active = selected.tags.some((entry) => entry.id === tag.id) || selected.sessionTagID === tag.id;
    setBusy(true);
    try {
      await api.post(`/api/trace/events/${selected.id}/tags`, { tagID: tag.id, action: active ? "remove" : "add" });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }
  async function removeEvent() {
    if (!selected || !window.confirm("确认删除这一条停留记录？")) return;
    await api.delete(`/api/trace/events/${selected.id}`);
    setSelected(null);
    await onChanged();
  }
  return (
    <div className="traceRecordsLayout">
      <section className="traceCard traceRecordList">
        <div className="traceCardHeader"><div><h3>逐条记录</h3><p>相关停留按时间段分组</p></div><span className="traceMutedBadge">{data.events.length} 条</span></div>
        <div className="traceBlocks">
          {(data.blocks || []).slice().reverse().map((block) => (
            <div className="traceBlock" key={block.id}>
              <div className="traceBlockHead"><span className="traceBlockDot" style={{ background: tagColor(block.tag) }} /><strong>{block.title || "活动"}</strong><span>{formatTime(block.start)} — {formatTime(block.end)}</span><em>{formatDuration(block.seconds)}</em></div>
              {block.events.map((event) => (
                <button className={`traceRecordRow ${selected?.id === event.id ? "selected" : ""}`} key={event.id} onClick={() => setSelected(event)}>
                  <span className="traceRecordTime">{formatTime(event.start)}</span>
                  <span className="traceRecordMain"><strong>{event.appName}</strong><span>{eventItem(event)}</span></span>
                  <span className="traceRecordDuration">{formatDuration(event.seconds)}</span>
                </button>
              ))}
            </div>
          ))}
          {!data.blocks?.length && <EmptyState title="没有逐条记录" note="记录产生后，这里会按停留顺序展示应用、窗口、文件和网页。" />}
        </div>
      </section>
      <aside className="traceCard traceInspector">
        {!selected ? <EmptyState icon={FileText} title="选择一条记录" note="查看完整路径、网址、时间与手动标签。" /> : (
          <>
            <div className="traceInspectorHead"><div className="traceAppBadge large">{selected.appName.slice(0, 1)}</div><div><h3>{selected.appName}</h3><p>{formatDateTime(selected.start)} — {formatTime(selected.end)}</p></div></div>
            <dl className="traceFacts">
              <div><dt>停留时长</dt><dd>{formatDuration(selected.seconds)}</dd></div>
              <div><dt>窗口标题</dt><dd>{selected.title || "未记录"}</dd></div>
              {selected.path && <div><dt>文件</dt><dd className="mono">{selected.path}</dd></div>}
              {selected.url && <div><dt>网址</dt><dd className="mono">{selected.url}</dd></div>}
              {selected.project && <div><dt>项目</dt><dd>{selected.project.name}</dd></div>}
            </dl>
            <div className="traceInspectorSection"><span>标签</span><div className="traceTagChooser">{data.tags.map((tag) => {
              const active = selected.tags.some((entry) => entry.id === tag.id) || selected.sessionTagID === tag.id;
              return <button className={active ? "active" : ""} key={tag.id} disabled={busy} onClick={() => toggleTag(tag)}><span className="traceDot" style={{ background: tagColor(tag) }} />{tag.name}{active && <Check size={12} />}</button>;
            })}</div></div>
            <button className="traceDangerText" onClick={removeEvent}><Trash2 size={14} />删除这条记录</button>
          </>
        )}
      </aside>
    </div>
  );
}

function FocusView({ data, api, onChanged }) {
  const [tagID, setTagID] = useState(data.tags[0]?.id || "");
  const [minutes, setMinutes] = useState(0);
  const [goalTag, setGoalTag] = useState(data.tags[0]?.id || "");
  const [goalKind, setGoalKind] = useState("atLeast");
  const [goalMinutes, setGoalMinutes] = useState(60);
  const [from, setFrom] = useState(() => new Date(Date.now() - 3_600_000).toISOString().slice(0, 16));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 16));
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!data.runningSession) return undefined;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [data.runningSession?.id]);
  const runningTag = data.tags.find((tag) => tag.id === data.runningSession?.tagID);
  const elapsed = data.runningSession ? (Date.now() - data.runningSession.start) / 1000 : 0;
  async function start() {
    await api.post("/api/trace/focus/start", { tagID: Number(tagID), minutes: minutes || null });
    await onChanged();
  }
  async function stop() {
    await api.post("/api/trace/focus/stop", {});
    await onChanged();
  }
  async function saveGoal() {
    await api.put(`/api/trace/goals/${Number(goalTag)}`, { kind: goalKind, minutes: Number(goalMinutes) });
    await onChanged();
  }
  async function saveManual() {
    await api.post("/api/trace/focus/manual", { tagID: Number(tagID), from, to });
    await onChanged();
  }
  return (
    <div className="traceFocusLayout">
      <section className="traceFocusHero">
        <div className="traceFocusClock">
          <span>{data.runningSession ? "正在专注" : "开始一个专注时段"}</span>
          <strong>{data.runningSession ? formatDuration(elapsed) : formatDuration(data.focus.focusSeconds)}</strong>
          <small>{data.runningSession ? `${runningTag?.name || "标签"} · ${data.runningSession.targetMinutes ? `${data.runningSession.targetMinutes} 分钟目标` : "不限时"}` : "开始后，期间做的所有事都算到这个标签"}</small>
        </div>
        {data.runningSession ? <button className="traceFocusStop" onClick={stop}><Square size={16} />结束时段</button> : (
          <div className="traceFocusStart">
            <select value={tagID} onChange={(event) => setTagID(event.target.value)}>{data.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select>
            <select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}><option value={0}>不限时</option><option value={25}>25 分钟</option><option value={50}>50 分钟</option><option value={60}>1 小时</option><option value={120}>2 小时</option></select>
            <button onClick={start}><Play size={15} />开始</button>
          </div>
        )}
      </section>

      <div className="traceStatGrid">
        <StatCard label="深度工作" value={formatDuration(data.focus.deepSeconds)} note="连续专注 25 分钟以上" icon={Focus} accent="#2d8a72" />
        <StatCard label="专注占比" value={`${data.focus.score}%`} note="标签角色决定计算方式" icon={Gauge} accent="#2f76b7" />
        <StatCard label="应用切换" value={`${data.focus.switches} 次`} note={`每小时 ${data.focus.switchesPerHour.toFixed(1)} 次`} icon={Activity} accent="#d28a2e" />
        <StatCard label="手动时段" value={`${data.sessions.length} 个`} note={data.runningSession ? "1 个正在运行" : "没有运行中的时段"} icon={TimerReset} accent="#7a62c2" />
      </div>

      <div className="traceTwoColumn">
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>每日目标</h3><p>至少完成或控制在预算内</p></div></div>
          <div className="traceGoalList">{data.goals.map((goal) => {
            const tag = data.tags.find((entry) => entry.id === goal.tagID);
            const seconds = goal.spent;
            const target = goal.minutes * 60;
            const percent = target ? Math.min(100, (seconds / target) * 100) : 0;
            return <div className="traceGoalRow" key={goal.tagID}><div className="traceGoalRing" style={{ "--value": `${percent * 3.6}deg`, "--ring": tagColor(tag) }}><strong>{Math.round(percent)}%</strong></div><div><strong>{tag?.name}</strong><span>{goal.kind === "atLeast" ? "至少" : "最多"} {goal.minutes} 分钟 · 已记录 {formatDuration(seconds)}</span></div><button onClick={() => api.delete(`/api/trace/goals/${goal.tagID}`).then(onChanged)}><Trash2 size={13} /></button></div>;
          })}{!data.goals.length && <EmptyState title="还没有目标" note="给标签设一个每日时长目标，再回来查看进度。" />}</div>
          <div className="traceInlineForm"><select value={goalTag} onChange={(event) => setGoalTag(event.target.value)}>{data.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select><select value={goalKind} onChange={(event) => setGoalKind(event.target.value)}><option value="atLeast">至少</option><option value="atMost">最多</option></select><input type="number" min="1" value={goalMinutes} onChange={(event) => setGoalMinutes(event.target.value)} /><button className="primaryButton" onClick={saveGoal}>保存目标</button></div>
        </section>
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>补记一个时段</h3><p>忘记开始时，可以把过去的一段时间归到一个标签</p></div></div>
          <div className="traceManualForm">
            <label>标签<select value={tagID} onChange={(event) => setTagID(event.target.value)}>{data.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label>
            <label>开始<input type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label>结束<input type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} /></label>
            <button className="primaryButton" onClick={saveManual}>补记时段</button>
          </div>
          <div className="traceSessionList">{data.sessions.slice(0, 8).map((session) => {
            const tag = data.tags.find((entry) => entry.id === session.tagID);
            return <div key={session.id}><span className="traceDot" style={{ background: tagColor(tag) }} /><div><strong>{tag?.name || "标签"}</strong><span>{formatDateTime(session.start)} — {session.end ? formatTime(session.end) : "进行中"}</span></div><em>{formatDuration(((session.end || Date.now()) - session.start) / 1000)}</em><button onClick={() => api.delete(`/api/trace/focus/${session.id}`).then(onChanged)}><Trash2 size={13} /></button></div>;
          })}</div>
        </section>
      </div>
    </div>
  );
}

function ReportsView({ reportData, period, setPeriod, loading, onExport }) {
  const report = reportData?.report;
  const review = reportData?.review;
  const dayMap = new Map((report?.days || []).map((day) => [day.key, day]));
  const days = useMemo(() => {
    if (!reportData?.range) return [];
    const start = new Date(reportData.range.start);
    const end = new Date(reportData.range.end);
    const result = [];
    for (let cursor = new Date(start); cursor < end; cursor.setDate(cursor.getDate() + 1)) {
      const key = dayKey(cursor);
      result.push(dayMap.get(key) || { key, start: new Date(cursor).getTime(), total: 0, byTag: [] });
    }
    return result;
  }, [reportData?.range?.start, reportData?.range?.end, reportData?.report]);
  const maxDay = Math.max(1, ...days.map((day) => day.total));
  const heat = new Map((report?.heat || []).map((entry) => [`${entry.weekday}-${entry.hour}`, entry.seconds]));
  return (
    <div className="traceReport">
      <div className="traceReportToolbar">
        <div className="traceSegmented">{["week", "month", "year"].map((value) => <button key={value} className={period === value ? "selected" : ""} onClick={() => setPeriod(value)}>{value === "week" ? "本周" : value === "month" ? "本月" : "今年"}</button>)}</div>
        <button className="secondaryButton" onClick={onExport} disabled={loading}><Download size={14} />导出 CSV</button>
      </div>
      {!report ? <EmptyState icon={TrendingUp} title="正在生成报告" note="读取所选周期的本地轨迹。" /> : (
        <>
          <div className="traceStatGrid reportStats">
            <StatCard label="总记录时间" value={formatDuration(report.total)} note={review?.previousTotal ? `上期 ${formatDuration(review.previousTotal)}` : "没有上期数据"} icon={Clock3} accent="#2f76b7" />
            <StatCard label="最常用标签" value={review?.topTag?.tag?.name || "暂无"} note={review?.topTag ? formatDuration(review.topTag.seconds) : "记录后自动计算"} icon={Tag} accent="#2d8a72" />
            <StatCard label="最忙的一天" value={review?.busiest ? formatDateTime(review.busiest.start) : "暂无"} note={review?.busiest ? formatDuration(review.busiest.total) : ""} icon={CalendarDays} accent="#d28a2e" />
            <StatCard label="深度工作" value={formatDuration(review?.focus?.deepSeconds || 0)} note={`专注度 ${review?.focus?.score || 0}%`} icon={Zap} accent="#7a62c2" />
          </div>
          <section className="traceCard">
            <div className="traceCardHeader"><div><h3>每日时长</h3><p>颜色表示主要标签</p></div></div>
            <div className="traceDailyChart">{days.map((day) => {
              const top = day.byTag?.[0];
              return <div className="traceDailyBar" key={day.key} title={`${day.key} · ${formatDuration(day.total)}`}><div><span style={{ height: `${Math.max(day.total ? 3 : 0, (day.total / maxDay) * 100)}%`, background: tagColor(top?.tag) }} /></div><small>{period === "year" ? "" : day.key.slice(5)}</small></div>;
            })}</div>
          </section>
          <div className="traceTwoColumn">
            <section className="traceCard">
              <div className="traceCardHeader"><div><h3>活跃热力</h3><p>周一至周日 × 24 小时</p></div></div>
              <div className="traceHeatmap"><div className="traceHeatLabels">{["一", "二", "三", "四", "五", "六", "日"].map((day) => <span key={day}>{day}</span>)}</div><div className="traceHeatGrid">{Array.from({ length: 7 * 24 }, (_, index) => { const seconds = heat.get(`${Math.floor(index / 24)}-${index % 24}`) || 0; return <span key={index} title={`${formatDuration(seconds)}`} style={{ opacity: Math.min(1, 0.08 + seconds / 3600) }} />; })}</div></div>
            </section>
            <section className="traceCard">
              <div className="traceCardHeader"><div><h3>上期变化</h3><p>增长和减少最多的标签</p></div></div>
              <div className="traceChangeList">{(review?.risers || []).slice(0, 3).map((entry) => <div className="up" key={`r-${entry.tag?.id || 0}`}><TagPill tag={entry.tag} /><strong>+{formatDuration(entry.delta)}</strong></div>)}{(review?.fallers || []).slice(0, 3).map((entry) => <div className="down" key={`f-${entry.tag?.id || 0}`}><TagPill tag={entry.tag} /><strong>−{formatDuration(Math.abs(entry.delta))}</strong></div>)}{!review?.risers?.length && !review?.fallers?.length && <p className="traceMuted">上期数据不足，暂时无法比较。</p>}</div>
            </section>
          </div>
          <div className="traceThreeColumn">
            {[{ title: "主要项目", items: report.projects }, { title: "主要网站", items: report.sites }, { title: "主要文件", items: report.files }].map((group) => <section className="traceCard" key={group.title}><div className="traceCardHeader"><div><h3>{group.title}</h3></div></div><div className="traceRankList">{group.items.slice(0, 8).map((item, index) => <div key={item.label}><span>{index + 1}</span><strong title={item.label}>{item.label}</strong><em>{formatDuration(item.seconds)}</em></div>)}{!group.items.length && <p className="traceMuted">暂无数据</p>}</div></section>)}
          </div>
        </>
      )}
    </div>
  );
}

function TagsView({ data, api, onChanged }) {
  const [name, setName] = useState("");
  const [colorIndex, setColorIndex] = useState(0);
  const [role, setRole] = useState("neutral");
  const [ruleField, setRuleField] = useState("app");
  const [ruleValue, setRuleValue] = useState("");
  async function createTag() {
    if (!name.trim()) return;
    await api.post("/api/trace/tags", { name: name.trim(), colorIndex, role, rule: ruleValue.trim() ? { field: ruleField, op: ruleField === "app" ? "equals" : "contains", value: ruleValue.trim() } : null });
    setName(""); setRuleValue("");
    await onChanged();
  }
  return (
    <div className="traceManageLayout">
      <section className="traceCard">
        <div className="traceCardHeader"><div><h3>标签</h3><p>规则在读取时实时应用，修改后全部历史会随之更新</p></div><span className="traceMutedBadge">{data.tags.length} 个</span></div>
        <div className="traceTagManageList">{data.tags.map((tag) => {
          const seconds = data.summary.byTag.find((entry) => entry.tag?.id === tag.id)?.seconds || 0;
          const rules = data.rules.filter((rule) => rule.tagID === tag.id);
          return <div className={`traceTagManageRow ${tag.enabled ? "" : "disabled"}`} key={tag.id}><span className="traceColorSwatch" style={{ background: tagColor(tag) }} /><div><strong>{tag.name}</strong><span>{formatDuration(seconds)} · {rules.length} 条规则 · {tag.role === "focus" ? "专注" : tag.role === "distraction" ? "分心" : "中性"}</span></div><select value={tag.role} onChange={(event) => api.patch(`/api/trace/tags/${tag.id}`, { role: event.target.value }).then(onChanged)}><option value="focus">专注</option><option value="neutral">中性</option><option value="distraction">分心</option></select><button className={`traceToggle ${tag.enabled ? "on" : ""}`} onClick={() => api.patch(`/api/trace/tags/${tag.id}`, { enabled: !tag.enabled }).then(onChanged)}><span /></button><button className="traceIconDanger" onClick={() => window.confirm(`删除标签“${tag.name}”？`) && api.delete(`/api/trace/tags/${tag.id}`).then(onChanged)}><Trash2 size={13} /></button></div>;
        })}</div>
      </section>
      <section className="traceCard traceAddCard">
        <div className="traceCardHeader"><div><h3>新建标签</h3><p>可同时创建第一条自动归类规则</p></div></div>
        <div className="traceFormGrid"><label>名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：写作" /></label><label>角色<select value={role} onChange={(event) => setRole(event.target.value)}><option value="focus">专注</option><option value="neutral">中性</option><option value="distraction">分心</option></select></label><label>颜色<select value={colorIndex} onChange={(event) => setColorIndex(Number(event.target.value))}>{COLORS.map((color, index) => <option key={color} value={index}>{`颜色 ${index + 1}`}</option>)}</select></label><label>规则字段<select value={ruleField} onChange={(event) => setRuleField(event.target.value)}><option value="app">应用</option><option value="path">文件路径</option><option value="url">网址</option><option value="title">窗口标题</option><option value="category">应用类别</option></select></label><label className="wide">规则值<input value={ruleValue} onChange={(event) => setRuleValue(event.target.value)} placeholder="应用 Bundle ID、路径片段、域名或标题关键词" /></label></div>
        <button className="primaryButton" onClick={createTag}><Plus size={14} />创建标签</button>
      </section>
    </div>
  );
}

function RuleLabel({ rule }) {
  const fields = { app: "应用", category: "类别", path: "路径", url: "网址", title: "标题" };
  const ops = { equals: "等于", contains: "包含", startsWith: "开头是", endsWith: "结尾是" };
  return <span>{fields[rule.field] || rule.field} {ops[rule.op] || rule.op} <code>{rule.value}</code></span>;
}

function RulesView({ data, api, onChanged }) {
  const [tagID, setTagID] = useState(data.tags[0]?.id || "");
  const [field, setField] = useState("app");
  const [op, setOp] = useState("equals");
  const [value, setValue] = useState("");
  async function addRule() {
    if (!value.trim()) return;
    await api.post("/api/trace/rules", { tagID: Number(tagID), field, op, value: value.trim() });
    setValue("");
    await onChanged();
  }
  return (
    <div className="traceManageLayout">
      <section className="traceCard">
        <div className="traceCardHeader"><div><h3>自动归类规则</h3><p>规则越靠前越先成为主标签</p></div><span className="traceMutedBadge">{data.rules.length} 条</span></div>
        <div className="traceRuleGroups">{data.tags.map((tag) => {
          const rules = data.rules.filter((rule) => rule.tagID === tag.id);
          if (!rules.length) return null;
          return <div className="traceRuleGroup" key={tag.id}><div className="traceRuleTag"><TagPill tag={tag} /><span>{rules.length} 条</span></div>{rules.map((rule) => <div className="traceRuleRow" key={rule.id}><RuleLabel rule={rule} /><button onClick={() => api.delete(`/api/trace/rules/${rule.id}`).then(onChanged)}><Trash2 size={13} /></button></div>)}</div>;
        })}</div>
      </section>
      <section className="traceCard traceAddCard">
        <div className="traceCardHeader"><div><h3>新增规则</h3><p>规则只读取本地活动字段，不上传任何内容</p></div></div>
        <div className="traceFormGrid"><label>标签<select value={tagID} onChange={(event) => setTagID(event.target.value)}>{data.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label><label>字段<select value={field} onChange={(event) => setField(event.target.value)}><option value="app">应用</option><option value="path">文件路径</option><option value="url">网址</option><option value="title">标题</option><option value="category">类别</option></select></label><label>条件<select value={op} onChange={(event) => setOp(event.target.value)}><option value="equals">等于</option><option value="contains">包含</option><option value="startsWith">开头是</option><option value="endsWith">结尾是</option></select></label><label className="wide">匹配内容<input value={value} onChange={(event) => setValue(event.target.value)} placeholder="例如 com.apple.Terminal 或 github.com" /></label></div>
        <button className="primaryButton" onClick={addRule}><Plus size={14} />新增规则</button>
      </section>
    </div>
  );
}

function SettingsView({ data, status, api, onChanged, notify }) {
  const [excluded, setExcluded] = useState((status?.settings?.excludedApps || []).join("\n"));
  useEffect(() => setExcluded((status?.settings?.excludedApps || []).join("\n")), [status?.settings?.excludedApps?.join("\n")]);
  async function patch(payload) {
    await api.patch("/api/trace/settings", payload);
    await onChanged();
  }
  async function requestAccess() {
    await api.post("/api/trace/accessibility", {});
    notify("已打开辅助功能授权提示");
  }
  async function importLegacy() {
    const result = await api.post("/api/trace/import-legacy", {});
    notify(result.missing ? "没有找到旧的 Trace 数据库" : `已导入 ${result.imported} 条记录`);
    await onChanged();
  }
  async function loadDemo() {
    await api.post("/api/trace/demo", {});
    notify("已加载今天的演示数据");
    await onChanged();
  }
  async function exportData() {
    const response = await fetch(`/api/trace/export?from=${data.date}&to=${data.date}`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `my-trace-${data.date}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  async function erase() {
    const value = window.prompt("这会删除本应用中的全部轨迹记录。输入 ERASE 确认：");
    if (value !== "ERASE") return;
    await api.post("/api/trace/erase", { confirm: value });
    notify("轨迹记录已清除");
    await onChanged();
  }
  const settings = status?.settings || data.settings;
  return (
    <div className="traceSettingsLayout">
      <section className="traceCard traceCaptureCard">
        <div className="traceCaptureStatus"><span className={`traceLiveDot ${status?.captureRunning ? "live" : ""}`} /><div><h3>{status?.captureRunning ? "正在记录" : "采集器未运行"}</h3><p>{status?.current?.appName ? `当前：${status.current.appName}${status.current.title ? ` · ${status.current.title}` : ""}` : "保持应用运行即可自动记录前台活动"}</p></div><button className="secondaryButton" onClick={() => onChanged()}><RefreshCw size={14} />刷新</button></div>
        <div className="traceSettingsStats"><div><span>事件数</span><strong>{status?.eventCount || 0}</strong></div><div><span>辅助功能</span><strong>{status?.trusted ? "已授权" : "未授权"}</strong></div><div><span>空闲阈值</span><strong>{settings.idleMinutes} 分钟</strong></div><div><span>数据库</span><strong>{data.events.length} 条今日记录</strong></div></div>
        {!status?.trusted && <div className="tracePermissionNotice"><ShieldAlert size={18} /><div><strong>需要辅助功能权限</strong><p>不授权时仍能记录前台应用；授权后才能读取窗口标题、文件路径和网页地址。</p><button className="primaryButton" onClick={requestAccess}>打开授权设置</button></div></div>}
      </section>

      <div className="traceTwoColumn">
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>采集范围</h3><p>随时开关，不需要重启应用</p></div></div>
          <div className="traceSettingRows">
            {[
              ["paused", "暂停记录", "暂停后不会写入新的停留记录"],
              ["captureTitles", "窗口标题", "记录当前窗口标题"],
              ["captureFiles", "文件路径", "记录文档类应用打开的文件"],
              ["captureUrls", "网页地址", "记录浏览器当前页面的域名与路径（不含查询参数）"],
              ["captureOpenApps", "打开的应用", "记录同时开着但不在前台的应用轨迹"],
              ["captureBackground", "声音与通话", "记录哪些应用正在播放声音或使用麦克风，不记录内容"]
            ].map(([key, label, note]) => <div className="traceSettingRow" key={key}><div><strong>{label}</strong><span>{note}</span></div><button className={`traceToggle ${settings[key] ? "on" : ""}`} onClick={() => patch({ [key]: !settings[key] })}><span /></button></div>)}
            <div className="traceSettingRow"><div><strong>空闲判定</strong><span>没有键鼠操作超过这个时间就不计入</span></div><input className="traceNumberInput" type="number" min="1" max="60" value={settings.idleMinutes} onChange={(event) => patch({ idleMinutes: Number(event.target.value) })} /><em>分钟</em></div>
          </div>
        </section>
        <section className="traceCard">
          <div className="traceCardHeader"><div><h3>排除应用</h3><p>每行一个 Bundle ID，不记录窗口、路径和应用停留</p></div></div>
          <textarea className="traceTextarea" value={excluded} onChange={(event) => setExcluded(event.target.value)} placeholder="com.example.private-app" />
          <button className="primaryButton" onClick={() => patch({ excludedApps: excluded.split(/\n|,/).map((value) => value.trim()).filter(Boolean) })}>保存排除列表</button>
          <div className="traceDataActions"><button className="secondaryButton" onClick={importLegacy}><History size={14} />导入旧 Trace 记录</button><button className="secondaryButton" onClick={loadDemo}><Sparkles size={14} />加载演示数据</button><button className="secondaryButton" onClick={exportData}><Download size={14} />导出今日 CSV</button></div>
        </section>
      </div>

      <section className="traceCard traceDangerZone">
        <div><h3>本地数据</h3><p>{status?.databasePath || "轨迹数据库保存在本机，不上传。"}</p></div>
        <div><button className="dangerButton" onClick={erase}><Trash2 size={14} />清除全部轨迹</button></div>
      </section>
    </div>
  );
}

export function TraceWorkspace({ view, api, onView, tabs = [] }) {
  const [date, setDate] = useState(dayKey());
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [period, setPeriod] = useState("week");
  const [reportData, setReportData] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput), 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  async function loadDay({ silent = false } = {}) {
    const requestID = ++requestRef.current;
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ date });
      if (search) params.set("query", search);
      const next = await api.get(`/api/trace/day?${params}`);
      if (requestID === requestRef.current) {
        setData(next);
        setError("");
      }
    } catch (err) {
      if (requestID === requestRef.current) setError(err.message);
    } finally {
      if (!silent && requestID === requestRef.current) setLoading(false);
    }
  }

  async function loadStatus() {
    try {
      setStatus(await api.get("/api/trace/status"));
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadReport() {
    setReportLoading(true);
    try {
      setReportData(await api.get(`/api/trace/report?period=${period}&anchor=${date}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setReportLoading(false);
    }
  }

  useEffect(() => {
    loadDay();
  }, [date, search]);

  useEffect(() => {
    loadStatus();
    const timer = setInterval(() => {
      loadStatus();
      if (!document.hidden) loadDay({ silent: true });
    }, 5000);
    return () => clearInterval(timer);
  }, [date, search]);

  useEffect(() => {
    if (view === "reports") loadReport();
  }, [view, period, date]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 3500);
    return () => clearTimeout(timer);
  }, [message]);

  const showSearch = ["timeline", "by-tag", "by-app", "projects", "records"].includes(view);
  const showDate = !["tags", "rules", "settings"].includes(view);
  const notify = (text) => setMessage(text);
  const refresh = async () => {
    await Promise.all([loadDay(), loadStatus(), view === "reports" ? loadReport() : Promise.resolve()]);
  };
  const exportReport = async () => {
    if (!reportData?.range) return;
    const from = dayKey(reportData.range.start);
    const to = dayKey(reportData.range.end - 1);
    const response = await fetch(`/api/trace/export?from=${from}&to=${to}`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `my-trace-${from}-${to}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="traceWorkspace">
      <nav className="traceViewTabs" role="tablist" aria-label="我的轨迹页面">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`traceViewTab ${view === id ? "active" : ""}`}
            onClick={() => onView(id)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="traceWorkspaceToolbar traceWorkspaceControlsBar">
        <div className="traceToolbarControls">
          {showDate && <div className="traceDateControl"><button onClick={() => setDate(shiftDay(date, -1))} title="前一天"><ChevronLeft size={14} /></button><label><CalendarDays size={14} /><input type="date" value={date} max={dayKey()} onChange={(event) => setDate(event.target.value)} /></label><button onClick={() => setDate(shiftDay(date, 1))} disabled={date >= dayKey()} title="后一天"><ChevronRight size={14} /></button><button className="traceTodayButton" onClick={() => setDate(dayKey())}>今天</button></div>}
          {showSearch && <label className="traceSearch"><Search size={14} /><input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="搜索应用、标题、路径或网址" /></label>}
          <span className={`traceCaptureChip ${status?.captureRunning ? "live" : ""}`}><span />{status?.captureRunning ? (status.settings?.paused ? "已暂停" : "正在记录") : "采集未运行"}</span>
          <button className="traceRefreshButton" onClick={refresh} disabled={loading} title="刷新"><RefreshCw size={15} className={loading ? "spin" : ""} /></button>
        </div>
      </div>
      {error && <div className="error traceMessage" role="alert">{error}</div>}
      {message && <div className="notice traceMessage" role="status">{message}</div>}
      {!status?.helperAvailable && <div className="traceInlineNotice"><Info size={16} /><div><strong>采集组件尚未构建</strong><span>运行 npm run build:native，或重新打包应用后再打开“我的轨迹”。</span></div></div>}
      {!data ? <div className="traceLoading"><RefreshCw size={18} className="spin" />正在读取本机轨迹…</div> : (
        <>
          {(view === "overview") && <OverviewView data={data} onView={onView} />}
          {(view === "lanes") && <LanesView data={data} />}
          {(["timeline", "by-tag", "by-app", "projects"].includes(view)) && <TimelineView data={data} mode={view} />}
          {view === "records" && <RecordsView data={data} api={api} onChanged={refresh} />}
          {view === "focus" && <FocusView data={data} api={api} onChanged={refresh} />}
          {view === "reports" && <ReportsView reportData={reportData} period={period} setPeriod={setPeriod} loading={reportLoading} onExport={exportReport} />}
          {view === "tags" && <TagsView data={data} api={api} onChanged={refresh} />}
          {view === "rules" && <RulesView data={data} api={api} onChanged={refresh} />}
          {view === "settings" && <SettingsView data={data} status={status} api={api} onChanged={refresh} notify={notify} />}
        </>
      )}
    </section>
  );
}
