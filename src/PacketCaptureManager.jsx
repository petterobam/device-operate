import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cable,
  ChartLine,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  FileDown,
  FileSearch,
  FileText,
  Filter,
  FolderOpen,
  HardDriveDownload,
  Info as InfoIcon,
  Layers,
  ListFilter,
  Network,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Table2,
  Upload,
  Workflow,
  X
} from "lucide-react";
import "./packet-capture.css";
import {
  PACKET_CAPTURE_HELP_LINKS,
  PACKET_CAPTURE_MENUS,
  PACKET_CAPTURE_MENU_BY_ID
} from "../shared/packet-capture-menus.js";

async function request(method, path, payload, options = {}) {
  const init = { method, ...options };
  if (payload !== undefined) {
    init.headers = { "Content-Type": "application/json", ...(init.headers || {}) };
    init.body = JSON.stringify(payload);
  }
  const response = await fetch(path, init);
  const body = await response.json().catch(() => ({ ok: false, error: "服务返回了无法解析的响应" }));
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatTime(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "-";
  const date = new Date(timestamp * 1000);
  return date.toLocaleTimeString("zh-CN", { hour12: false, fractionalSecondDigits: 3 });
}

function packetProtocolClass(protocol = "") {
  const value = protocol.toLowerCase();
  if (value.includes("tcp") || value.includes("http") || value.includes("tls")) return "tcp";
  if (value.includes("udp") || value.includes("dns")) return "udp";
  if (value.includes("arp")) return "arp";
  if (value.includes("icmp")) return "icmp";
  if (value.includes("wlan") || value.includes("802.11")) return "wireless";
  return "other";
}

const ACTION_ANALYSIS = {
  properties: "properties",
  "resolved-addresses": "resolved-addresses",
  "protocol-hierarchy": "protocol-hierarchy",
  conversations: "conversations",
  endpoints: "endpoints",
  "packet-lengths": "packet-lengths",
  "io-graph": "io-graph",
  plots: "io-graph",
  distribution: "distribution",
  expert: "expert",
  "flow-graph": "flow-graph",
  "voip-calls": "voip-calls",
  iax2: "iax2-stat",
  isup: "isup-messages",
  smpp: "smpp-operations",
  "wlan-traffic": "wlan-traffic",
  "udp-multicast": "udp-multicast",
  credentials: "credentials",
  "stats-ancp": "stats-ancp",
  "stats-collectd": "stats-collectd",
  "stats-hartip": "stats-hartip",
  "stats-hpfeeds": "stats-hpfeeds",
  "stats-http2": "http2-tree",
  "stats-sametime": "stats-sametime",
  f1ap: "stats-f1ap",
  ngap: "stats-ngap",
  e2ap: "stats-e2ap"
};

const STATISTICS_FEATURED = [
  ["properties", "文件属性", "文件格式、包数、起止时间与大小", FileText],
  ["protocol-hierarchy", "协议层级", "按协议栈统计包数与字节占比", Layers],
  ["conversations", "会话", "TCP / UDP 双向会话与流量", Workflow],
  ["endpoints", "端点", "按 IP、TCP、UDP 端点聚合", Network],
  ["packet-lengths", "包长分布", "识别小包、巨帧与长度异常", ChartLine],
  ["io-graph", "I/O 图表", "按秒统计包数与字节吞吐", Activity],
  ["dns-tree", "DNS", "查询名、响应值与解析结果", Network],
  ["http-tree", "HTTP", "请求方法、主机、URI 与响应状态", FileText],
  ["tls-tree", "TLS", "ClientHello、SNI 与 ALPN", ShieldCheck]
];

const HELP_FEATURES = new Set(Object.keys(PACKET_CAPTURE_HELP_LINKS));

function StatusPill({ ok, children }) {
  return <span className={`packetStatusPill ${ok ? "ok" : "warn"}`}><i />{children}</span>;
}

function EngineChip({ name, engine }) {
  return (
    <span className={`packetEngineChip ${engine?.available ? "available" : ""}`} title={engine?.path || engine?.error || ""}>
      {engine?.available ? <Check size={12} /> : <CircleAlert size={12} />}
      <strong>{name}</strong>
      <span>{engine?.available ? engine.version || "可用" : "未检测到"}</span>
    </span>
  );
}

function EmptyPacketState({ onChoose }) {
  return (
    <div className="packetEmptyState">
      <div className="packetEmptyGlyph"><Radio size={30} /></div>
      <strong>还没有打开抓包文件</strong>
      <span>可以从实时接口开始捕获，也可以打开本地 pcap / pcapng 文件。</span>
      <div className="packetEmptyActions">
        <button className="primaryButton" type="button" onClick={onChoose}><FolderOpen size={15} /><span>打开抓包文件</span></button>
      </div>
    </div>
  );
}

function PacketTable({
  packets,
  selectedNumber,
  onSelect,
  marked,
  ignored,
  onToggleMark,
  onToggleIgnore
}) {
  const visiblePackets = packets.filter((packet) => !ignored.has(packet.number));
  return (
    <div className="packetTableWrap">
      <div className="packetTable" role="table" aria-label="数据包列表">
        <div className="packetTableHeader" role="row">
          <span>#</span><span>时间</span><span>源</span><span>目的</span><span>协议</span><span>长度</span><span>Info</span>
        </div>
        <div className="packetTableBody">
          {visiblePackets.map((packet) => (
            <button
              type="button"
              role="row"
              key={packet.number}
              className={`packetRow ${selectedNumber === packet.number ? "selected" : ""} ${marked.has(packet.number) ? "marked" : ""}`}
              onClick={() => onSelect(packet)}
              onDoubleClick={() => onSelect(packet)}
            >
              <span className="packetNumber">{marked.has(packet.number) ? "◆" : packet.number}</span>
              <span className="packetTime">{formatTime(packet.timestamp)}</span>
              <span title={packet.source}>{packet.source || "-"}</span>
              <span title={packet.destination}>{packet.destination || "-"}</span>
              <span><i className={`packetProtocol ${packetProtocolClass(packet.protocol)}`}>{packet.protocol || "DATA"}</i></span>
              <span>{packet.length ?? "-"}</span>
              <span className="packetInfo" title={packet.info}>{packet.info || "-"}</span>
            </button>
          ))}
          {!visiblePackets.length && <div className="packetTableEmpty">当前页没有匹配的数据包</div>}
        </div>
      </div>
      <div className="packetTableHint">点击行查看解析详情；按住行首标记或忽略可在编辑菜单中继续操作。</div>
      <div className="packetRowQuickActions">
        <button className="textButton" type="button" onClick={onToggleMark}>标记/取消标记当前包</button>
        <button className="textButton" type="button" onClick={onToggleIgnore}>忽略/恢复当前包</button>
      </div>
    </div>
  );
}

export default function PacketCaptureManager({ view = "capture", onSelect = () => {} }) {
  const menu = PACKET_CAPTURE_MENU_BY_ID[view] || PACKET_CAPTURE_MENU_BY_ID.capture;
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [packets, setPackets] = useState([]);
  const [readResult, setReadResult] = useState(null);
  const [selectedPacket, setSelectedPacket] = useState(null);
  const [detail, setDetail] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [followResult, setFollowResult] = useState(null);
  const [bytesResult, setBytesResult] = useState(null);
  const [interfaceId, setInterfaceId] = useState("");
  const [captureFilter, setCaptureFilter] = useState("");
  const [displayFilter, setDisplayFilter] = useState("");
  const [decodeAs, setDecodeAs] = useState("");
  const [durationSeconds, setDurationSeconds] = useState(60);
  const [maxPackets, setMaxPackets] = useState(1000);
  const [filePathInput, setFilePathInput] = useState("");
  const [mergePaths, setMergePaths] = useState("");
  const [job, setJob] = useState(null);
  const [pageOffset, setPageOffset] = useState(0);
  const [marked, setMarked] = useState(new Set());
  const [ignored, setIgnored] = useState(new Set());
  const [detailVisible, setDetailVisible] = useState(true);
  const [bytesVisible, setBytesVisible] = useState(true);
  const [showAllActions, setShowAllActions] = useState(true);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const uploadedInput = useRef(null);
  const hydrated = useRef(false);
  const lastJobStatus = useRef("");
  const filterInput = useRef(null);

  const currentCapture = status?.currentCapture;
  const engines = status?.engines || {};
  const availableEngineCount = useMemo(
    () => ["builtin", "libpcap", "dissector"].filter((name) => engines[name]?.available).length,
    [engines]
  );
  const recent = status?.recent || [];
  const interfaceList = status?.interfaces?.interfaces || [];
  const selectedIndex = selectedPacket ? packets.findIndex((packet) => packet.number === selectedPacket.number) : -1;

  function flash(message) {
    setNotice(message);
    setTimeout(() => setNotice((current) => current === message ? "" : current), 5000);
  }

  async function loadStatus({ force = false, announce = false } = {}) {
    if (announce) setLoading("status");
    try {
      const next = await request("GET", `/api/packet-capture/status${force ? "?force=1" : ""}`);
      setStatus(next);
      setJob(next.job || null);
      if (!hydrated.current) {
        hydrated.current = true;
        const prefs = next.preferences || {};
        const defaultInterface = next.interfaces?.interfaces?.find((entry) => entry.name === "en0")
          || next.interfaces?.interfaces?.find((entry) => entry.flags?.includes("Running"))
          || next.interfaces?.interfaces?.[0];
        setInterfaceId(prefs.interfaceId || (defaultInterface ? String(defaultInterface.id) : ""));
        setCaptureFilter(prefs.captureFilter || "");
        setDisplayFilter(prefs.displayFilter || "");
        setDecodeAs(prefs.decodeAs || "");
        setDurationSeconds(prefs.durationSeconds || 60);
        setMaxPackets(prefs.maxPackets || 1000);
        if (next.currentCapture) {
          setReadResult((current) => current || { filePath: next.currentCapture.filePath, packets: [] });
        }
      }
      if (announce) flash("抓包引擎和网络接口已刷新");
      return next;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      if (announce) setLoading("");
    }
  }

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    if (!job || !["starting", "running", "stopping"].includes(job.status)) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const next = await request("GET", "/api/packet-capture/status");
        setStatus(next);
        setJob(next.job || null);
      } catch {
        // Keep the last job status; the next poll can recover.
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.status]);

  useEffect(() => {
    if (!job) return;
    if (["completed", "failed"].includes(job.status) && lastJobStatus.current !== `${job.id}:${job.status}`) {
      lastJobStatus.current = `${job.id}:${job.status}`;
      if (job.status === "completed") {
        setNotice(`抓包完成：${job.filePath}`);
        loadPackets({ filePath: job.filePath, displayFilter, decodeAs }).catch(() => {});
        loadStatus();
      } else {
        setError(job.error || job.stderr || "抓包失败");
      }
    }
  }, [job?.id, job?.status]);

  async function savePreferences(patch) {
    try {
      const next = await request("PATCH", "/api/packet-capture/preferences", patch);
      setStatus((current) => current ? { ...current, preferences: next } : current);
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadPackets({ filePath = currentCapture?.filePath, filter = displayFilter, decode = decodeAs, offset = pageOffset, limit = 500 } = {}) {
    if (!filePath) return;
    setLoading("packets");
    setError("");
    try {
      const result = await request("POST", "/api/packet-capture/read", {
        displayFilter: filter,
        decodeAs: decode,
        offset,
        limit
      });
      setReadResult(result);
      setPackets(result.packets || []);
      setPageOffset(offset);
      setSelectedPacket((current) => {
        if (current && result.packets?.some((packet) => packet.number === current.number)) return current;
        return result.packets?.[0] || null;
      });
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading("");
    }
  }

  async function openCapture(filePath) {
    if (!filePath) return;
    setLoading("open");
    setError("");
    try {
      const result = await request("POST", "/api/packet-capture/open", { filePath, displayFilter, decodeAs });
      setReadResult(result);
      setPackets(result.packets || []);
      setSelectedPacket(result.packets?.[0] || null);
      setPageOffset(0);
      setFilePathInput(result.capture?.filePath || filePath);
      setStatus((current) => current ? { ...current, currentCapture: result.capture } : current);
      flash(`已打开 ${result.capture?.filePath || filePath}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function chooseFile() {
    setError("");
    try {
      const result = await request("POST", "/api/packet-capture/choose-file", {});
      if (!result.cancelled && result.filePath) await openCapture(result.filePath);
    } catch (err) {
      setError(err.message);
    }
  }

  async function uploadFile(file) {
    if (!file) return;
    setLoading("upload");
    setError("");
    try {
      const response = await fetch(`/api/packet-capture/upload?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: await file.arrayBuffer()
      });
      const body = await response.json();
      if (!body.ok) throw new Error(body.error || "上传失败");
      setReadResult(body.data);
      setPackets(body.data.packets || []);
      setSelectedPacket(body.data.packets?.[0] || null);
      setFilePathInput(body.data.capture?.filePath || "");
      setStatus((current) => current ? { ...current, currentCapture: body.data.capture } : current);
      flash(`已导入 ${file.name}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
      if (uploadedInput.current) uploadedInput.current.value = "";
    }
  }

  async function startCapture() {
    setError("");
    setLoading("start");
    try {
      await savePreferences({ interfaceId, captureFilter, durationSeconds, maxPackets, displayFilter, decodeAs });
      const next = await request("POST", "/api/packet-capture/start", {
        interfaceId,
        captureFilter,
        durationSeconds,
        maxPackets
      });
      setJob(next);
      lastJobStatus.current = "";
      flash(`开始抓包：${next.interfaceName} · ${next.durationSeconds}s / ${next.maxPackets} 包`);
      loadStatus();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function stopCapture() {
    if (!job?.id) return;
    setLoading("stop");
    try {
      const next = await request("POST", "/api/packet-capture/stop", { jobId: job.id });
      setJob(next);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function restartCapture() {
    if (job && ["running", "starting", "stopping"].includes(job.status)) {
      await stopCapture();
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    await startCapture();
  }

  async function selectPacket(packet) {
    setSelectedPacket(packet);
    setLoading("detail");
    setError("");
    try {
      const result = await request("GET", `/api/packet-capture/packet/${packet.number}?displayFilter=${encodeURIComponent(displayFilter)}`);
      setDetail(result);
      if (bytesVisible) {
        const bytes = await request("POST", "/api/packet-capture/bytes", { number: packet.number }).catch(() => null);
        if (bytes) setBytesResult(bytes);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function runAnalysis(kind) {
    if (!currentCapture) {
      setError("请先打开抓包文件或完成一次实时抓包");
      return;
    }
    setLoading(`analysis:${kind}`);
    setError("");
    setAnalysis(null);
    try {
      const result = await request("POST", "/api/packet-capture/analyze", { kind, displayFilter });
      setAnalysis(result);
      flash(`已生成统计：${kind}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function followSelectedStream(protocol = "tcp", mode = "ascii") {
    if (!selectedPacket?.stream) {
      setError("当前数据包没有可跟随的 TCP/UDP 流；请选择包含传输层信息的包");
      return;
    }
    setLoading("follow");
    try {
      const result = await request("POST", "/api/packet-capture/follow", {
        protocol,
        mode,
        stream: selectedPacket.stream
      });
      setFollowResult(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function showPacketBytes() {
    if (!selectedPacket) return;
    setLoading("bytes");
    try {
      setBytesResult(await request("POST", "/api/packet-capture/bytes", { number: selectedPacket.number }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function exportCapture(format) {
    if (!currentCapture) {
      setError("请先打开抓包文件");
      return;
    }
    setLoading(`export:${format}`);
    try {
      const result = await request("POST", "/api/packet-capture/export", { format, displayFilter });
      flash(`已导出到 ${result.filePath}`);
      await loadStatus();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function exportObjects() {
    if (!currentCapture) return;
    setLoading("objects");
    try {
      const result = await request("POST", "/api/packet-capture/objects", { protocol: "http" });
      flash(`已导出 ${result.files.length} 个 HTTP 对象到 ${result.directory}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function saveAs() {
    if (!currentCapture) return;
    const target = window.prompt("另存抓包文件到（绝对路径或文件名）", `copy-${Date.now()}.pcapng`);
    if (!target) return;
    try {
      const result = await request("POST", "/api/packet-capture/save-as", { filePath: target });
      flash(`已另存为 ${result.filePath}`);
      await loadStatus();
    } catch (err) {
      setError(err.message);
    }
  }

  async function mergeCaptures() {
    const paths = mergePaths.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (paths.length < 2) {
      setError("请在新窗口文本框中每行填写一个抓包文件路径，至少两个");
      return;
    }
    setLoading("merge");
    try {
      const result = await request("POST", "/api/packet-capture/merge", { filePaths: paths });
      flash(`已合并到 ${result.filePath}`);
      setMergePaths("");
      await openCapture(result.filePath);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function closeCapture() {
    if (!currentCapture) return;
    try {
      await request("POST", "/api/packet-capture/close", {});
      setStatus((current) => current ? { ...current, currentCapture: null } : current);
      setPackets([]);
      setReadResult(null);
      setSelectedPacket(null);
      setDetail(null);
      flash("已关闭当前抓包文件");
    } catch (err) {
      setError(err.message);
    }
  }

  async function installBpfAccess() {
    setLoading("bpf");
    setError("");
    try {
      const result = await request("POST", "/api/packet-capture/install-bpf", {});
      flash(result.message || "内置抓包权限已配置");
      await loadStatus({ force: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading("");
    }
  }

  async function revealFile(filePath = currentCapture?.filePath) {
    if (!filePath) return;
    try {
      await request("POST", "/api/packet-capture/reveal", { filePath });
    } catch (err) {
      setError(err.message);
    }
  }

  async function openHelp(feature) {
    try {
      const result = await request("POST", "/api/packet-capture/help", { feature });
      flash(`已在浏览器打开 ${result.url}`);
    } catch (err) {
      setError(err.message);
    }
  }

  function toggleSet(setter, number) {
    if (!number) return;
    setter((current) => {
      const next = new Set(current);
      if (next.has(number)) next.delete(number);
      else next.add(number);
      return next;
    });
  }

  function navigatePacket(direction) {
    if (!packets.length) return;
    const index = selectedIndex < 0 ? 0 : selectedIndex + direction;
    const bounded = Math.max(0, Math.min(packets.length - 1, index));
    const next = packets[bounded];
    if (next) selectPacket(next);
  }

  function findPacket() {
    const needle = findText.trim().toLowerCase();
    if (!needle) {
      setError("请输入要查找的包号、协议、IP 或 Info 文本");
      return;
    }
    const startIndex = selectedIndex < 0 ? 0 : selectedIndex + 1;
    const ordered = [...packets.slice(startIndex), ...packets.slice(0, startIndex)];
    const found = ordered.find((packet) => [
      packet.number,
      packet.protocol,
      packet.source,
      packet.destination,
      packet.info
    ].join(" ").toLowerCase().includes(needle));
    if (found) selectPacket(found);
    else setError(`当前页没有匹配“${findText}”的数据包`);
  }

  async function setDecodeAsPreference() {
    const value = window.prompt("Decode As，例如 tcp.port==8080,http", decodeAs);
    if (value === null) return;
    setDecodeAs(value);
    await request("PATCH", "/api/packet-capture/preferences", { decodeAs: value }).catch((err) => setError(err.message));
    await loadPackets({ decode: value });
  }

  async function applyDisplayFilter() {
    await savePreferences({ displayFilter });
    await loadPackets({ filter: displayFilter, offset: 0 });
  }

  async function handleAction(item) {
    const feature = item.feature;
    if (!feature) {
      setNotice(`${item.label} 是参考菜单中的嵌套功能项；当前内置版本暂未提供独立入口。`);
      return;
    }
    if (feature === "open") return chooseFile();
    if (feature === "merge") {
      onSelect("file");
      setNotice("请在文件页填写两个以上抓包文件路径后点击“合并”。");
      return;
    }
    if (feature === "close") return closeCapture();
    if (feature === "save") return flash("当前抓包文件已在原位置保存；如需副本请使用“另存为”。");
    if (feature === "save-as") return saveAs();
    if (feature === "export-packets") return exportCapture("pcap");
    if (feature === "export-dissections") return exportCapture("csv");
    if (feature === "export-bytes") return showPacketBytes();
    if (feature === "export-objects") return exportObjects();
    if (feature === "preferences") {
      setPreferencesOpen((value) => !value);
      return;
    }
    if (feature === "find") {
      filterInput.current?.focus();
      setNotice("在下方查找框输入包号、协议、IP 或 Info 后按查找。");
      return;
    }
    if (feature === "find-next" || feature === "find-previous") return findPacket();
    if (feature === "mark") return toggleSet(setMarked, selectedPacket?.number);
    if (feature === "mark-all") {
      setMarked(new Set(packets.map((packet) => packet.number)));
      return;
    }
    if (feature === "unmark-all") {
      setMarked(new Set());
      return;
    }
    if (feature === "ignore") return toggleSet(setIgnored, selectedPacket?.number);
    if (feature === "ignore-all") {
      setIgnored(new Set(packets.map((packet) => packet.number)));
      return;
    }
    if (feature === "unignore-all") {
      setIgnored(new Set());
      return;
    }
    if (feature === "next-packet") return navigatePacket(1);
    if (feature === "previous-packet") return navigatePacket(-1);
    if (feature === "first-packet") return packets[0] && selectPacket(packets[0]);
    if (feature === "last-packet") return packets.at(-1) && selectPacket(packets.at(-1));
    if (feature === "next-conversation" || feature === "previous-conversation") {
      if (!selectedPacket) return;
      const direction = feature === "next-conversation" ? 1 : -1;
      const candidates = packets.filter((packet) => packet.source === selectedPacket.source && packet.destination === selectedPacket.destination);
      const index = candidates.findIndex((packet) => packet.number === selectedPacket.number);
      const next = candidates[index + direction];
      if (next) selectPacket(next);
      return;
    }
    if (feature === "first-conversation") {
      const next = packets.find((packet) => packet.source === selectedPacket?.source && packet.destination === selectedPacket?.destination);
      if (next) selectPacket(next);
      return;
    }
    if (feature === "last-conversation") {
      const next = packets.filter((packet) => packet.source === selectedPacket?.source && packet.destination === selectedPacket?.destination).at(-1);
      if (next) selectPacket(next);
      return;
    }
    if (["toggle-packet-list", "toggle-packet-details", "toggle-packet-bytes"].includes(feature)) {
      if (feature === "toggle-packet-bytes") setBytesVisible((value) => !value);
      else if (feature === "toggle-packet-details") setDetailVisible((value) => !value);
      else setShowAllActions((value) => !value);
      return;
    }
    if (feature === "reset-layout") {
      setDetailVisible(true);
      setBytesVisible(true);
      setShowAllActions(true);
      flash("已恢复默认数据包工作区布局");
      return;
    }
    if (feature === "capture-options" || feature === "capture-filters") {
      onSelect("capture");
      setPreferencesOpen(true);
      return;
    }
    if (feature === "capture-start") return startCapture();
    if (feature === "capture-stop") return stopCapture();
    if (feature === "capture-restart") return restartCapture();
    if (feature === "refresh-interfaces") return loadStatus({ force: true, announce: true });
    if (feature === "display-filters" || feature === "display-filter-expression") {
      onSelect("analyze");
      filterInput.current?.focus();
      return;
    }
    if (feature === "decode-as") return setDecodeAsPreference();
    if (feature === "packet-bytes") return showPacketBytes();
    if (feature === "follow") {
      if (!selectedPacket) return setError("请选择一个数据包后再跟随流");
      return followSelectedStream(selectedPacket.protocol?.toUpperCase() === "UDP" ? "udp" : "tcp");
    }
    if (feature === "packet-new-window") {
      setNotice(detail?.text ? "数据包详情已显示在下方详情窗格。" : "请选择一个数据包。");
      setDetailVisible(true);
      return;
    }
    if (feature === "reload" || feature === "reload-format" || feature === "redissect") {
      await loadPackets({ filter: displayFilter, decode: decodeAs, offset: pageOffset });
      flash("已重新解析当前抓包文件");
      return;
    }
    if (HELP_FEATURES.has(feature)) return openHelp(feature);
    if (ACTION_ANALYSIS[feature]) return runAnalysis(ACTION_ANALYSIS[feature]);
    setNotice(`${item.label} 已在菜单中保留，但当前内置解析器尚未实现这一细分功能。`);
  }

  const primaryCaptureActions = [
    ["open", "打开", FileText, chooseFile],
    ["capture", "实时抓包", Radio, () => onSelect("capture")],
    ["statistics", "统计", ChartLine, () => onSelect("statistics")],
    ["analyze", "分析", Search, () => onSelect("analyze")]
  ];

  return (
    <section className="packetCapturePage">
      <div className="packetMenuStrip" role="tablist" aria-label="抓包功能菜单">
        {PACKET_CAPTURE_MENUS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={view === entry.id}
            className={view === entry.id ? "active" : ""}
            onClick={() => onSelect(entry.id)}
          >
            {entry.label}
            <span>{entry.sourceLabel}</span>
          </button>
        ))}
      </div>

      <div className="packetCaptureHero">
        <div className="packetHeroCopy">
          <span className="packetEyebrow"><Radio size={14} /> 内置抓包与协议解析 · 本地优先</span>
          <h2>{menu.label} · {menu.sourceLabel}</h2>
          <p>{menu.description}</p>
        </div>
        <div className="packetHeroStatus">
          <StatusPill ok={Boolean(status?.readiness === "ready")}>
            {status?.readiness === "ready" ? "内置引擎就绪" : status?.readiness === "engine-missing" ? "内置引擎未构建" : "需要 BPF 权限"}
          </StatusPill>
          <span>{availableEngineCount} 个引擎可用</span>
          {status?.sourceReference && <small title={status.sourceReference.menuContract}>参考源码 {status.sourceReference.commit?.slice(0, 8)}</small>}
        </div>
      </div>

      {error && <div className="error packetError" role="alert"><AlertTriangle size={15} /><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      {notice && <div className="notice packetNotice" role="status"><InfoIcon size={15} /><span>{notice}</span></div>}

      <div className="packetEngineRow">
        <EngineChip name="内置引擎" engine={engines.builtin} />
        <EngineChip name="libpcap" engine={engines.libpcap} />
        <EngineChip name="协议解析" engine={engines.dissector} />
        <button className="packetRefreshButton" type="button" onClick={() => loadStatus({ force: true, announce: true })} disabled={loading === "status"}>
          <RefreshCw size={14} className={loading === "status" ? "spin" : ""} /><span>刷新引擎</span>
        </button>
      </div>

      {status?.readiness === "privilege-required" && (
        <div className="packetPermissionNote">
          <ShieldCheck size={18} />
          <div>
            <strong>内置实时抓包还需要 BPF 权限</strong>
            <p>{status.bpf?.reason || "当前用户不能读取 /dev/bpf*，请启用内置抓包权限。"}</p>
            <code>授权只影响本机 BPF 设备，不安装 Wireshark；打开已有 pcap 文件不需要这项权限。</code>
            <div className="packetPermissionAction">
              <button type="button" onClick={installBpfAccess} disabled={loading === "bpf"}>
                <ShieldCheck size={14} /><span>{loading === "bpf" ? "授权中…" : "启用内置抓包权限"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {status?.readiness === "engine-missing" && (
        <div className="packetPermissionNote danger">
          <CircleAlert size={18} />
          <div>
            <strong>内置抓包 helper 尚未构建</strong>
            <p>运行 `npm run build:native` 会构建本应用的 libpcap helper；运行时不依赖 Wireshark、tshark、dumpcap 或 tcpdump。</p>
          </div>
        </div>
      )}

      <div className="packetQuickActions">
        {primaryCaptureActions.map(([id, label, Icon, handler]) => (
          <button key={id} type="button" onClick={handler}>
            <Icon size={17} /><span>{label}</span>
          </button>
        ))}
        <button type="button" onClick={chooseFile} disabled={loading === "open"}>
          <FolderOpen size={17} /><span>打开文件</span>
        </button>
        <button type="button" onClick={() => uploadedInput.current?.click()} disabled={loading === "upload"}>
          <Upload size={17} /><span>导入抓包</span>
        </button>
        <input
          ref={uploadedInput}
          type="file"
          accept=".pcap,.pcapng,.cap,.erf,.snoop"
          hidden
          onChange={(event) => uploadFile(event.target.files?.[0])}
        />
      </div>

      <div className="packetViewGrid">
        <div className="packetViewMain">
          {view === "capture" && (
            <div className="packetCaptureColumns">
              <div className="packetPanel packetCapturePanel">
                <header>
                  <div><strong>实时抓包</strong><span>选择接口并设置捕获过滤器</span></div>
                  <Radio size={18} />
                </header>
                <div className="packetForm">
                  <label>
                    <span>网络接口</span>
                    <select value={interfaceId} onChange={(event) => setInterfaceId(event.target.value)}>
                      <option value="">自动选择 en0</option>
                      {interfaceList.map((entry) => <option key={`${entry.engine}-${entry.id}`} value={entry.id}>{entry.name} · {entry.description}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>捕获过滤器（BPF）</span>
                    <input value={captureFilter} onChange={(event) => setCaptureFilter(event.target.value)} placeholder="例如 tcp port 443 or udp port 53" />
                  </label>
                  <div className="packetFormRow">
                    <label>
                      <span>时长（秒）</span>
                      <input type="number" min="1" max="3600" value={durationSeconds} onChange={(event) => setDurationSeconds(Number(event.target.value))} />
                    </label>
                    <label>
                      <span>最多数据包</span>
                      <input type="number" min="1" max="100000" value={maxPackets} onChange={(event) => setMaxPackets(Number(event.target.value))} />
                    </label>
                  </div>
                  <div className="packetButtonRow">
                    <button className="primaryButton" type="button" onClick={startCapture} disabled={loading === "start" || ["starting", "running", "stopping"].includes(job?.status)}>
                      <Play size={15} /><span>{loading === "start" ? "启动中" : "开始捕获"}</span>
                    </button>
                    <button className="secondaryButton" type="button" onClick={stopCapture} disabled={!job || job.status !== "running"}>
                      <Square size={14} /><span>停止</span>
                    </button>
                    <button className="secondaryButton" type="button" onClick={restartCapture} disabled={!job || loading === "start"}>
                      <RefreshCw size={14} /><span>重启</span>
                    </button>
                  </div>
                </div>
                {job && (
                  <div className={`packetJobCard ${job.status}`}>
                    <div><strong>{job.status === "running" ? "正在捕获" : job.status === "completed" ? "捕获完成" : job.status === "failed" ? "捕获失败" : "准备中"}</strong><span>{job.interfaceName} · {job.engine}</span></div>
                    <div><span>{formatBytes(job.bytes)}</span><small>{job.finishedAt ? new Date(job.finishedAt).toLocaleTimeString("zh-CN", { hour12: false }) : `${job.durationSeconds}s 上限`}</small></div>
                    {job.error && <p>{job.error}</p>}
                    {job.filePath && <code title={job.filePath}>{job.filePath}</code>}
                  </div>
                )}
              </div>

              <div className="packetPanel packetCurrentPanel">
                <header>
                  <div><strong>当前抓包</strong><span>打开本地文件，或查看刚完成的捕获</span></div>
                  <FileText size={18} />
                </header>
                <div className="packetFileDrop" onClick={chooseFile} role="button" tabIndex="0" onKeyDown={(event) => { if (event.key === "Enter") chooseFile(); }}>
                  <FolderOpen size={26} />
                  <strong>{currentCapture?.filePath ? currentCapture.filePath.split("/").at(-1) : "打开 .pcap / .pcapng"}</strong>
                  <span>{currentCapture ? formatBytes(currentCapture.bytes) : "文件只在本地解析，不会上传"}</span>
                </div>
                <div className="packetInlinePath">
                  <input value={filePathInput} onChange={(event) => setFilePathInput(event.target.value)} placeholder="/path/to/capture.pcapng" />
                  <button type="button" onClick={() => openCapture(filePathInput)} disabled={!filePathInput || loading === "open"}><FolderOpen size={14} /><span>打开</span></button>
                </div>
                <div className="packetRecentList">
                  {recent.slice(0, 4).map((entry) => (
                    <button key={entry.filePath} type="button" onClick={() => openCapture(entry.filePath)} title={entry.filePath}>
                      <FileText size={15} />
                      <span>{entry.filePath.split("/").at(-1)}</span>
                      <small>{formatBytes(entry.bytes)}</small>
                    </button>
                  ))}
                  {!recent.length && <span className="packetMuted">最近打开的抓包文件会出现在这里。</span>}
                </div>
                <div className="packetButtonRow">
                  <button className="secondaryButton" type="button" onClick={() => revealFile()} disabled={!currentCapture}><FolderOpen size={14} /><span>Finder</span></button>
                </div>
              </div>
            </div>
          )}

          {view === "file" && (
            <div className="packetFileView">
              <MenuActionPanel menu={menu} onAction={handleAction} showAllActions={showAllActions} onToggleAll={() => setShowAllActions((value) => !value)} />
              <div className="packetPanel">
                <header><div><strong>文件与导出</strong><span>使用内置解析器处理本地抓包</span></div><Download size={18} /></header>
                <div className="packetExportGrid">
                  {[
                    ["pcap", "复制 pcap", FileDown],
                    ["csv", "导出 CSV", Table2],
                    ["json", "导出 JSON", FileText],
                    ["pdml", "导出 PDML", Layers],
                    ["psml", "导出 PSML", FileText],
                    ["text", "导出文本", FileText]
                  ].map(([format, label, Icon]) => (
                    <button key={format} type="button" onClick={() => exportCapture(format)} disabled={!currentCapture || Boolean(loading)}>
                      <Icon size={16} /><span>{label}</span>
                    </button>
                  ))}
                  <button type="button" onClick={exportObjects} disabled={!currentCapture || Boolean(loading)}><HardDriveDownload size={16} /><span>导出 HTTP 对象</span></button>
                  <button type="button" onClick={saveAs} disabled={!currentCapture || Boolean(loading)}><Download size={16} /><span>另存为</span></button>
                </div>
              </div>
              <div className="packetPanel">
                <header><div><strong>合并抓包文件</strong><span>每行一个本机绝对路径，至少两个文件</span></div><Workflow size={18} /></header>
                <textarea value={mergePaths} onChange={(event) => setMergePaths(event.target.value)} placeholder={"/Users/me/a.pcapng\n/Users/me/b.pcapng"} rows={4} />
                <div className="packetButtonRow"><button className="secondaryButton" type="button" onClick={mergeCaptures} disabled={loading === "merge"}><Workflow size={14} /><span>合并</span></button></div>
              </div>
              <div className="packetRecentPanel">
                <header><strong>最近文件</strong><span>{recent.length} 个</span></header>
                {recent.map((entry) => (
                  <div key={entry.filePath} className="packetRecentRow">
                    <button type="button" onClick={() => openCapture(entry.filePath)}><FileText size={15} /><span>{entry.filePath}</span></button>
                    <span>{formatBytes(entry.bytes)}</span>
                    <button type="button" onClick={() => revealFile(entry.filePath)} title="在 Finder 中显示"><FolderOpen size={14} /></button>
                  </div>
                ))}
                {!recent.length && <div className="packetMuted">还没有最近文件。</div>}
              </div>
            </div>
          )}

          {view === "analyze" && (
            <div className="packetAnalyzeView">
              <div className="packetPanel packetAnalyzeBar">
                <div className="packetFilterBar">
                  <Filter size={16} />
                  <input ref={filterInput} value={displayFilter} onChange={(event) => setDisplayFilter(event.target.value)} placeholder="显示过滤器，例如 http.request or tcp.port == 443" />
                  <button type="button" onClick={applyDisplayFilter} disabled={!currentCapture}>应用</button>
                  <button type="button" onClick={setDecodeAsPreference} disabled={!currentCapture}>Decode As</button>
                </div>
                <div className="packetAnalyzeShortcuts">
                  <button type="button" onClick={() => { setDisplayFilter("tcp.flags.syn == 1 && tcp.flags.ack == 0"); }}>仅 SYN</button>
                  <button type="button" onClick={() => { setDisplayFilter("http.request"); }}>HTTP 请求</button>
                  <button type="button" onClick={() => { setDisplayFilter("dns"); }}>DNS</button>
                  <button type="button" onClick={() => { setDisplayFilter("tls.handshake.type == 1"); }}>TLS ClientHello</button>
                  <button type="button" onClick={() => setDisplayFilter("")}>清除</button>
                </div>
              </div>
              <MenuActionPanel menu={menu} onAction={handleAction} showAllActions={showAllActions} onToggleAll={() => setShowAllActions((value) => !value)} />
              <div className="packetFollowBar">
                <button type="button" onClick={() => followSelectedStream("tcp")} disabled={!selectedPacket}><Workflow size={15} /><span>跟随 TCP 流</span></button>
                <button type="button" onClick={() => followSelectedStream("udp")} disabled={!selectedPacket}><Workflow size={15} /><span>跟随 UDP 流</span></button>
                <button type="button" onClick={() => followSelectedStream("tls")} disabled={!selectedPacket}><ShieldCheck size={15} /><span>跟随 TLS 流</span></button>
                <button type="button" onClick={showPacketBytes} disabled={!selectedPacket}><Table2 size={15} /><span>查看包字节</span></button>
              </div>
              {analysis && <AnalysisResult result={analysis} onClose={() => setAnalysis(null)} />}
            </div>
          )}

          {view === "statistics" && (
            <div className="packetStatisticsView">
              <div className="packetStatisticsGrid">
                {STATISTICS_FEATURED.map(([kind, label, description, Icon]) => (
                  <button key={kind} type="button" className="packetStatCard" onClick={() => runAnalysis(kind)} disabled={!currentCapture || Boolean(loading)}>
                    <span><Icon size={17} /></span>
                    <strong>{label}</strong>
                    <small>{description}</small>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </div>
              <MenuActionPanel menu={menu} onAction={handleAction} showAllActions={showAllActions} onToggleAll={() => setShowAllActions((value) => !value)} />
              {analysis && <AnalysisResult result={analysis} onClose={() => setAnalysis(null)} />}
            </div>
          )}

          {["edit", "view", "go", "telephony", "wireless", "tools", "help"].includes(view) && (
            <div className="packetMenuDetailView">
              <MenuActionPanel menu={menu} onAction={handleAction} showAllActions={showAllActions} onToggleAll={() => setShowAllActions((value) => !value)} />
              {view === "edit" && (
                <div className="packetPanel packetFindPanel">
                  <header><div><strong>查找数据包</strong><span>在当前页的包号、协议、地址和 Info 中查找</span></div><Search size={18} /></header>
                  <div className="packetInlinePath"><input value={findText} onChange={(event) => setFindText(event.target.value)} placeholder="包号、IP、协议或关键字" /><button type="button" onClick={findPacket}><Search size={14} /><span>查找下一个</span></button></div>
                </div>
              )}
              {view === "view" && (
                <div className="packetPanel packetLayoutPanel">
                  <header><div><strong>工作区显示</strong><span>与参考应用的 View 菜单对应</span></div><Layers size={18} /></header>
                  <div className="packetToggleGrid">
                    <button type="button" className={detailVisible ? "on" : ""} onClick={() => setDetailVisible((value) => !value)}><Check size={14} /><span>数据包详情</span></button>
                    <button type="button" className={bytesVisible ? "on" : ""} onClick={() => setBytesVisible((value) => !value)}><Check size={14} /><span>十六进制字节</span></button>
                    <button type="button" className={showAllActions ? "on" : ""} onClick={() => setShowAllActions((value) => !value)}><ListFilter size={14} /><span>显示完整菜单</span></button>
                    <button type="button" onClick={() => { setDetailVisible(true); setBytesVisible(true); setShowAllActions(true); }}><RefreshCw size={14} /><span>恢复布局</span></button>
                  </div>
                </div>
              )}
              {view === "help" && (
                <div className="packetPanel packetHelpPanel">
                  <header><div><strong>参考应用</strong><span>菜单与交互参考 · 运行时不依赖</span></div><ExternalLink size={18} /></header>
                  <dl>
                    <div><dt>仓库</dt><dd>{status?.sourceReference?.repository || "git@github.com:wireshark/wireshark.git"}</dd></div>
                    <div><dt>检出位置</dt><dd>refs/wireshark</dd></div>
                    <div><dt>当前提交</dt><dd>{status?.sourceReference?.commit || "f64a1c8bb9c0367bc60f56175f2bbb36aa584b71"}</dd></div>
                    <div><dt>菜单来源</dt><dd>ui/qt/wireshark_main_window.ui</dd></div>
                  </dl>
                  <p>Wireshark 仅作为菜单和功能组织参考；采集、协议解析、过滤、统计和导出均在本应用内完成，不启动或依赖 Wireshark。</p>
                </div>
              )}
            </div>
          )}
        </div>

        <aside className="packetSideRail">
          <div className="packetSideCard">
            <strong>捕获概览</strong>
            <dl>
              <div><dt>当前文件</dt><dd>{currentCapture?.filePath?.split("/").at(-1) || "未打开"}</dd></div>
              <div><dt>缓冲区</dt><dd>{packets.length} 个包</dd></div>
              <div><dt>过滤条件</dt><dd>{displayFilter || "无"}</dd></div>
              <div><dt>接口</dt><dd>{interfaceList.find((entry) => String(entry.id) === String(interfaceId))?.description || "自动 / en0"}</dd></div>
            </dl>
          </div>
          <div className="packetSideCard">
            <strong>快捷提示</strong>
            <p>File / Edit / View / Go / Capture 等参考菜单对应左侧入口；采集和解析均在应用内完成。</p>
            <p>显示过滤器使用兼容子集；捕获过滤器使用 BPF 语法。</p>
          </div>
          {currentCapture && (
            <div className="packetSideCard packetSideActions">
              <button type="button" onClick={() => exportCapture("pcap")}><FileDown size={14} /><span>复制 pcap</span></button>
              <button type="button" onClick={() => exportCapture("json")}><FileText size={14} /><span>导出 JSON</span></button>
              <button type="button" onClick={closeCapture}><X size={14} /><span>关闭文件</span></button>
            </div>
          )}
        </aside>
      </div>

      {currentCapture && (
        <section className="packetWorkspace">
          <header className="packetWorkspaceHeader">
            <div>
              <span className="packetEyebrow"><Network size={13} /> 数据包工作区</span>
              <strong>{currentCapture.filePath?.split("/").at(-1)}</strong>
              <small>{readResult?.packets?.length ?? packets.length} 个当前页结果 · {formatBytes(currentCapture.bytes)}</small>
            </div>
            <div className="packetWorkspaceActions">
              <button type="button" onClick={() => loadPackets({ offset: Math.max(0, pageOffset - 500) })} disabled={pageOffset === 0 || Boolean(loading)}><ChevronLeft size={14} /><span>上一页</span></button>
              <span>第 {Math.floor(pageOffset / 500) + 1} 页</span>
              <button type="button" onClick={() => loadPackets({ offset: pageOffset + 500 })} disabled={Boolean(loading) || packets.length < 500}><span>下一页</span><ChevronRight size={14} /></button>
              <button type="button" onClick={() => loadPackets({ filter: displayFilter, offset: pageOffset })} disabled={Boolean(loading)}><RefreshCw size={14} className={loading === "packets" ? "spin" : ""} /><span>重新解析</span></button>
            </div>
          </header>
          <div className="packetWorkspaceFilter">
            <Filter size={15} />
            <input value={displayFilter} onChange={(event) => setDisplayFilter(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") applyDisplayFilter(); }} placeholder="显示过滤器，例如 ip.addr == 1.1.1.1" />
            <button type="button" onClick={applyDisplayFilter} disabled={Boolean(loading)}>应用过滤器</button>
            <button type="button" onClick={() => { setDisplayFilter(""); loadPackets({ filter: "", offset: 0 }); }}>清除</button>
          </div>
          <PacketTable
            packets={packets}
            selectedNumber={selectedPacket?.number}
            onSelect={selectPacket}
            marked={marked}
            ignored={ignored}
            onToggleMark={() => toggleSet(setMarked, selectedPacket?.number)}
            onToggleIgnore={() => toggleSet(setIgnored, selectedPacket?.number)}
          />
          {(detailVisible || bytesVisible) && (
            <div className={`packetInspector ${detailVisible && bytesVisible ? "" : "single"}`}>
              {detailVisible && (
                <div className="packetDetailPane">
                  <header><strong>数据包详情</strong><span>{selectedPacket ? `#${selectedPacket.number} · ${selectedPacket.protocol}` : "未选择"}</span></header>
                  <pre>{detail?.text || "选择上方数据包查看树形解析文本。"}</pre>
                </div>
              )}
              {bytesVisible && (
                <div className="packetBytesPane">
                  <header><strong>十六进制 / 字节</strong><span>{bytesResult?.bytes ? `${bytesResult.bytes} bytes` : "未读取"}</span></header>
                  <pre>{bytesResult?.hex || "选择数据包后读取包字节。"}</pre>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {!currentCapture && !job && (
        <EmptyPacketState onChoose={chooseFile} />
      )}

      {preferencesOpen && (
        <div className="packetPanel packetPreferencesPanel">
          <header><div><strong>抓包与解析偏好</strong><span>设置保存在本机，不随抓包内容上传</span></div><button type="button" onClick={() => setPreferencesOpen(false)}><X size={15} /></button></header>
          <div className="packetFormRow">
            <label><span>显示过滤器</span><input value={displayFilter} onChange={(event) => setDisplayFilter(event.target.value)} /></label>
            <label><span>Decode As</span><input value={decodeAs} onChange={(event) => setDecodeAs(event.target.value)} placeholder="tcp.port==8080,http" /></label>
          </div>
          <div className="packetFormRow">
            <label><span>名称解析</span><select value={status?.preferences?.nameResolution ? "on" : "off"} onChange={(event) => savePreferences({ nameResolution: event.target.value === "on" })}><option value="off">关闭（推荐）</option><option value="on">开启网络名称解析</option></select></label>
            <label><span>解码设置保存</span><button className="secondaryButton" type="button" onClick={() => savePreferences({ displayFilter, decodeAs })}><Check size={14} /><span>保存</span></button></label>
          </div>
        </div>
      )}

      {followResult && (
        <div className="packetModalBackdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setFollowResult(null); }}>
          <div className="packetModal" role="dialog" aria-modal="true" aria-label="跟随流">
            <header><div><strong>跟随 {followResult.protocol.toUpperCase()} 流 #{followResult.stream}</strong><span>{followResult.mode} · 本地解析</span></div><button type="button" onClick={() => setFollowResult(null)}><X size={16} /></button></header>
            <pre>{followResult.text}</pre>
          </div>
        </div>
      )}
    </section>
  );
}

function MenuActionPanel({ menu, onAction, showAllActions, onToggleAll }) {
  const visible = menu.actions.filter((item) => showAllActions || item.type !== "separator");
  return (
    <div className="packetPanel packetMenuPanel">
      <header>
        <div><strong>{menu.label}菜单</strong><span>{menu.sourceLabel} · 已与参考应用一级菜单保持一致</span></div>
        <button className="packetTextButton" type="button" onClick={onToggleAll}>{showAllActions ? "收起分隔" : "显示完整"}</button>
      </header>
      <div className="packetActionGrid">
        {visible.map((item, index) => item.type === "separator"
          ? <div key={`sep-${index}`} className="packetActionSeparator" />
          : (
            <button key={`${item.type}-${item.label}-${index}`} type="button" className={item.type === "submenu" ? "submenu" : ""} onClick={() => onAction(item)}>
              {item.type === "submenu" ? <ChevronRight size={13} /> : <span className="packetActionDot" />}
              <span>{item.label}</span>
              {item.feature && <small>已接入</small>}
            </button>
          ))}
      </div>
    </div>
  );
}

function AnalysisResult({ result, onClose }) {
  if (result.kind === "properties") {
    const data = result.data || {};
    return (
      <div className="packetPanel packetAnalysisResult">
        <header><div><strong>Capture File Properties</strong><span>{data.filePath}</span></div><button type="button" onClick={onClose}><X size={15} /></button></header>
        <div className="packetPropertyGrid">
          <div><dt>数据包</dt><dd>{data.packetCount ?? "-"}</dd></div>
          <div><dt>文件大小</dt><dd>{data.fileSize || "-"}</dd></div>
          <div><dt>文件类型</dt><dd>{data.fileType || "-"}</dd></div>
          <div><dt>持续时间</dt><dd>{data.durationSeconds ?? "-"} s</dd></div>
          <div><dt>开始时间</dt><dd>{data.startTime || "-"}</dd></div>
          <div><dt>结束时间</dt><dd>{data.endTime || "-"}</dd></div>
        </div>
        {data.raw && <pre>{data.raw}</pre>}
      </div>
    );
  }
  if (result.kind === "io-graph" && Array.isArray(result.data)) {
    const points = result.data.slice(-120);
    const max = Math.max(1, ...points.map((entry) => entry.bytes || entry.packets || 0));
    return (
      <div className="packetPanel packetAnalysisResult">
        <header><div><strong>I/O Graph</strong><span>最近 {points.length} 个时间桶</span></div><button type="button" onClick={onClose}><X size={15} /></button></header>
        <div className="packetIoGraph">
          {points.map((entry) => <i key={entry.second} style={{ height: `${Math.max(3, ((entry.bytes || entry.packets) / max) * 100)}%` }} title={`${entry.second}s · ${entry.packets} 包 · ${formatBytes(entry.bytes)}`} />)}
        </div>
        <pre>{points.map((entry) => `${entry.second}\t${entry.packets} packets\t${entry.bytes} bytes`).join("\n")}</pre>
      </div>
    );
  }
  return (
    <div className="packetPanel packetAnalysisResult">
      <header><div><strong>{result.title || result.kind}</strong><span>{result.engine || result.fallback || "本地统计"}</span></div><button type="button" onClick={onClose}><X size={15} /></button></header>
      {result.columns && result.rows ? (
        <div className="packetAnalysisTable">
          <div className="packetAnalysisHead">{result.columns.map((column) => <span key={column}>{column}</span>)}</div>
          {result.rows.slice(0, 300).map((row, index) => (
            <div key={index} className="packetAnalysisRow">{result.columns.map((column) => <span key={column}>{String(row[column] ?? row[column.toLowerCase()] ?? "-")}</span>)}</div>
          ))}
        </div>
      ) : <pre>{result.text || "没有可显示的统计结果。"}</pre>}
    </div>
  );
}
