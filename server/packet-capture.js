// Built-in packet capture and analysis service.
//
// The workspace no longer depends on Wireshark, tshark, dumpcap or tcpdump.
// A small signed helper uses libpcap only for the BPF capture boundary and for
// reading pcap/pcapng containers. Protocol decoding, display filtering,
// statistics, follow-stream, export and UI-facing records are implemented by
// this application in JavaScript.

import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { promisify } from "node:util";
import { PACKET_CAPTURE_HELP_LINKS, PACKET_CAPTURE_MENUS } from "../shared/packet-capture-menus.js";
import { assignStreams, decodePacket, formatPacketDetails, hexDump, packetPayload, parseHttpMessages, parseTlsClientHello, publicPacket } from "./packet-dissector.js";
import { compilePacketFilter, evaluatePacketFilter } from "./packet-filter.js";
import { buildTcpStreams, buildUdpStreams } from "./packet-streams.js";

const execFileAsync = promisify(execFile);
const MAX_FILTER_LENGTH = 2048;
const MAX_PACKET_LIMIT = 2000;
const MAX_SCAN_PACKETS = 50_000;
const CAPTURE_EXTENSIONS = new Set([".pcap", ".pcapng", ".cap", ".erf", ".snoop"]);
const EXPORT_FORMATS = new Set(["csv", "json", "pdml", "psml", "text", "pcap"]);
const FOLLOW_PROTOCOLS = new Set(["tcp", "udp", "tls", "http2"]);
const FOLLOW_MODES = new Set(["ascii", "hex", "raw"]);
const ENGINE_VERSION = "Device Operate Packet Engine 1.0";

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function firstLine(value = "") {
  return String(value).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
}

export function normalizeDisplayFilter(value) {
  const filter = String(value || "").trim();
  if (filter.length > MAX_FILTER_LENGTH) throw serviceError("显示过滤器过长");
  if (filter.includes("\0") || /[\r\n]/.test(filter)) throw serviceError("显示过滤器包含非法字符");
  return filter;
}

export function normalizeCaptureFilter(value) {
  const filter = String(value || "").trim();
  if (filter.length > MAX_FILTER_LENGTH) throw serviceError("捕获过滤器过长");
  if (filter.includes("\0") || /[\r\n]/.test(filter)) throw serviceError("捕获过滤器包含非法字符");
  return filter;
}

export function parseHelperJsonLines(output = "") {
  const events = [];
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A partial final line can occur while a live helper is still flushing.
    }
  }
  return events;
}

function numeric(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeBaseName(value, fallback = "capture") {
  const base = path.basename(String(value || fallback))
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  return base || fallback;
}

function timestampName(prefix) {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

function resolveSafePath(value, baseDir) {
  const text = String(value || "").trim();
  if (!text || text.includes("\0")) throw serviceError("请提供有效的抓包文件路径");
  return path.isAbsolute(text) ? path.normalize(text) : path.resolve(baseDir, text);
}

function ensureOutputExtension(filePath, fallback = ".pcap") {
  const extension = path.extname(filePath).toLowerCase();
  if (CAPTURE_EXTENSIONS.has(extension)) return filePath;
  if (!extension) return `${filePath}${fallback}`;
  throw serviceError("抓包文件必须使用 .pcap、.pcapng、.cap、.erf 或 .snoop 扩展名");
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    engine: job.engine,
    interfaceId: job.interfaceId,
    interfaceName: job.interfaceName,
    filePath: job.filePath,
    captureFilter: job.captureFilter,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationSeconds: job.durationSeconds,
    maxPackets: job.maxPackets,
    bytes: job.bytes,
    packetCount: job.packetCount,
    stderr: job.stderr.slice(-12000),
    error: job.error || null
  };
}

function packetEndpoint(packet) {
  return `${packet.ipSource || packet.source || "?"}${packet.sourcePort ? `:${packet.sourcePort}` : ""}`;
}

function packetDestination(packet) {
  return `${packet.ipDestination || packet.destination || "?"}${packet.destinationPort ? `:${packet.destinationPort}` : ""}`;
}

function filteredPackets(packets, filter) {
  const normalized = normalizeDisplayFilter(filter);
  if (!normalized) return packets;
  const predicate = compilePacketFilter(normalized);
  return packets.filter((packet) => {
    try {
      return predicate(packet);
    } catch {
      return false;
    }
  });
}

function statsRows(packets, kind) {
  if (kind === "protocol-hierarchy") {
    const groups = new Map();
    let totalBytes = 0;
    for (const packet of packets) {
      totalBytes += packet.length || 0;
      for (let index = 0; index < packet.layers.length; index += 1) {
        const layer = packet.layers[index];
        const key = `${index}|${layer.name}`;
        const entry = groups.get(key) || { layer: index, protocol: layer.name, packets: 0, bytes: 0, share: "0%" };
        entry.packets += 1;
        entry.bytes += packet.length || 0;
        groups.set(key, entry);
      }
    }
    const rows = [...groups.values()]
      .sort((a, b) => a.layer - b.layer || b.packets - a.packets)
      .map((entry) => ({ ...entry, share: `${totalBytes ? ((entry.bytes / totalBytes) * 100).toFixed(1) : 0}%` }));
    return { columns: ["Protocol", "Packets", "Bytes", "Share"], rows };
  }
  if (kind === "conversations") {
    const groups = new Map();
    for (const packet of packets) {
      const endpoints = [packetEndpoint(packet), packetDestination(packet)].sort();
      const key = `${packet.protocol}|${endpoints[0]}|${endpoints[1]}`;
      const entry = groups.get(key) || { protocol: packet.protocol, endpointA: endpoints[0], endpointB: endpoints[1], packets: 0, bytes: 0 };
      entry.packets += 1;
      entry.bytes += packet.length || 0;
      groups.set(key, entry);
    }
    return { columns: ["Protocol", "Endpoint A", "Endpoint B", "Packets", "Bytes"], rows: [...groups.values()].sort((a, b) => b.bytes - a.bytes) };
  }
  if (kind === "endpoints" || kind === "resolved-addresses") {
    const groups = new Map();
    for (const packet of packets) {
      for (const endpoint of [packetEndpoint(packet), packetDestination(packet)]) {
        if (!endpoint || endpoint === "?:0") continue;
        const entry = groups.get(endpoint) || { endpoint, packets: 0, bytes: 0 };
        entry.packets += 1;
        entry.bytes += packet.length || 0;
        groups.set(endpoint, entry);
      }
    }
    return { columns: ["Endpoint", "Packets", "Bytes"], rows: [...groups.values()].sort((a, b) => b.bytes - a.bytes) };
  }
  if (kind === "packet-lengths") {
    const bins = [0, 64, 128, 256, 512, 1024, 1518, 9000, Infinity];
    const rows = bins.slice(0, -1).map((start, index) => ({
      range: `${start}-${Number.isFinite(bins[index + 1]) ? bins[index + 1] : "∞"}`,
      packets: packets.filter((packet) => (packet.length || 0) > start && (packet.length || 0) <= bins[index + 1]).length
    }));
    return { columns: ["Range", "Packets"], rows };
  }
  if (kind === "distribution") {
    const groups = new Map();
    for (const packet of packets) groups.set(packet.protocol, (groups.get(packet.protocol) || 0) + 1);
    return { columns: ["Protocol", "Packets"], rows: [...groups.entries()].map(([protocol, packets]) => ({ protocol, packets })) };
  }
  return null;
}

function rowsText(rows) {
  if (!rows?.length) return "";
  const columns = Object.keys(rows[0]);
  return [columns.join("\t"), ...rows.map((row) => columns.map((column) => row[column] ?? "").join("\t"))].join("\n");
}

export function createPacketCaptureService({
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
  resourcesPath = process.resourcesPath,
  run = execFileAsync,
  spawn = nodeSpawn,
  now = () => new Date(),
  platform = process.platform,
  env = process.env,
  helperPath: injectedHelperPath = ""
} = {}) {
  const configDir = path.join(homeDir, ".config", "device-operate");
  const preferencesPath = path.join(configDir, "packet-capture.json");
  const capturesDir = path.join(configDir, "captures");
  let preferencesPromise = null;
  let interfaceCache = null;
  let currentCapture = null;
  let packetCache = null;
  let activeJob = null;

  async function ensureDirs() {
    await fs.mkdir(capturesDir, { recursive: true });
  }

  async function pathStat(filePath) {
    try {
      return await fs.stat(filePath);
    } catch {
      return null;
    }
  }

  async function isExecutable(filePath) {
    if (!filePath) return false;
    try {
      await fs.access(filePath, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  function helperCandidates() {
    const serverBin = projectRoot ? path.join(projectRoot, "server", "bin", "packet-capture") : "";
    return [
      injectedHelperPath,
      resourcesPath ? path.join(resourcesPath, "packet-capture") : "",
      serverBin ? serverBin.replace("app.asar", "app.asar.unpacked") : "",
      projectRoot ? path.join(projectRoot, "server", "bin", "packet-capture") : "",
      path.join("/Applications", "我的macOS.app", "Contents", "Resources", "app.asar.unpacked", "server", "bin", "packet-capture")
    ].filter(Boolean);
  }

  async function findHelper() {
    for (const candidate of helperCandidates()) {
      if (await isExecutable(candidate)) return candidate;
    }
    return null;
  }

  async function requireHelper() {
    const helper = await findHelper();
    if (!helper) throw serviceError("内置抓包引擎尚未构建，请先运行 npm run build:native", 503);
    return helper;
  }

  async function helperRun(args, options = {}) {
    const helper = await requireHelper();
    try {
      const result = await run(helper, args, {
        timeout: options.timeout || 120_000,
        maxBuffer: options.maxBuffer || 128 * 1024 * 1024
      });
      return { stdout: String(result.stdout || ""), stderr: String(result.stderr || "") };
    } catch (error) {
      const events = parseHelperJsonLines(error.stdout || "");
      const helperError = events.find((event) => event.type === "error");
      throw serviceError(helperError?.message || firstLine(error.stderr || error.stdout || error.message), error.code === "ENOENT" ? 503 : 422);
    }
  }

  async function preferences() {
    if (preferencesPromise) return preferencesPromise;
    preferencesPromise = (async () => {
      const defaults = {
        interfaceId: "",
        interfaceName: "",
        captureFilter: "",
        displayFilter: "",
        durationSeconds: 60,
        maxPackets: 1000,
        nameResolution: false,
        decodeAs: "",
        recent: [],
        updatedAt: null
      };
      try {
        const parsed = JSON.parse(await fs.readFile(preferencesPath, "utf8"));
        return { ...defaults, ...parsed, recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, 12) : [] };
      } catch {
        return defaults;
      }
    })();
    return preferencesPromise;
  }

  async function savePreferences(patch = {}) {
    const current = await preferences();
    const next = { ...current, ...patch, updatedAt: now().toISOString() };
    next.recent = Array.isArray(next.recent) ? next.recent.slice(0, 12) : [];
    await fs.mkdir(configDir, { recursive: true });
    const tmp = `${preferencesPath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tmp, preferencesPath);
    preferencesPromise = Promise.resolve(next);
    return next;
  }

  async function rememberCapture(filePath) {
    const current = await preferences();
    const next = [
      { filePath, openedAt: now().toISOString() },
      ...current.recent.filter((entry) => (typeof entry === "string" ? entry : entry.filePath) !== filePath)
    ].slice(0, 12);
    await savePreferences({ recent: next });
  }

  async function recentCaptures() {
    const current = await preferences();
    const entries = [];
    for (const entry of current.recent || []) {
      const filePath = typeof entry === "string" ? entry : entry.filePath;
      const stat = await pathStat(filePath);
      if (!stat?.isFile()) continue;
      entries.push({ filePath, bytes: stat.size, modifiedAt: stat.mtime.toISOString(), openedAt: typeof entry === "object" ? entry.openedAt || null : null });
    }
    return entries;
  }

  async function bpfAccess() {
    if (platform !== "darwin") return { available: false, device: null, reason: "内置实时抓包当前面向 macOS BPF 设备。" };
    for (const device of ["/dev/bpf0", "/dev/bpf1", "/dev/bpf2", "/dev/bpf3"]) {
      try {
        await fs.access(device, fsConstants.R_OK | fsConstants.W_OK);
        return { available: true, device, reason: null };
      } catch {
        // Check the next OS-created BPF node before asking for permission.
      }
    }
    return {
      available: false,
      device: null,
      reason: "当前用户还不能读写 /dev/bpf*。请点击“启用内置抓包权限”完成一次管理员授权。"
    };
  }

  async function interfaces({ force = false } = {}) {
    if (!force && interfaceCache && Date.now() - interfaceCache.at < 15_000) return interfaceCache.value;
    const helper = await findHelper();
    if (!helper) return { engine: "builtin", toolPath: null, interfaces: [] };
    const { stdout } = await helperRun(["interfaces"], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    const events = parseHelperJsonLines(stdout);
    const error = events.find((event) => event.type === "error");
    if (error) throw serviceError(error.message || "读取网络接口失败", 500);
    const list = events.filter((event) => event.type === "interface").map((entry) => ({
      id: entry.id,
      name: entry.name,
      description: entry.description || entry.name,
      flags: [
        entry.up ? "Up" : "Down",
        entry.running ? "Running" : "Stopped",
        entry.wireless ? "Wireless" : null,
        entry.loopback ? "Loopback" : null
      ].filter(Boolean),
      loopback: Boolean(entry.loopback),
      wireless: Boolean(entry.wireless)
    }));
    const value = { engine: "builtin", toolPath: helper, interfaces: list };
    interfaceCache = { at: Date.now(), value };
    return value;
  }

  async function status({ force = false } = {}) {
    await ensureDirs();
    const [helper, bpf, prefs, recent, ifaceResult] = await Promise.all([
      findHelper(),
      bpfAccess(),
      preferences(),
      recentCaptures(),
      interfaces({ force }).catch((error) => ({ error: error.message, engine: "builtin", interfaces: [] }))
    ]);
    let readiness = "ready";
    if (!helper) readiness = "engine-missing";
    else if (!bpf.available) readiness = "privilege-required";
    return {
      readiness,
      engineMode: "builtin",
      engines: {
        builtin: { name: "builtin", available: Boolean(helper), path: helper, version: ENGINE_VERSION, error: helper ? null : "内置抓包 helper 未构建" },
        libpcap: { name: "libpcap", available: Boolean(helper), path: helper, version: "macOS system libpcap", error: null },
        dissector: { name: "dissector", available: true, path: null, version: "Device Operate native dissectors", error: null }
      },
      bpf,
      analysisEngine: "builtin",
      interfaces: ifaceResult,
      preferences: prefs,
      recent,
      currentCapture,
      job: publicJob(activeJob),
      capturesDir,
      menus: PACKET_CAPTURE_MENUS,
      checkedAt: now().toISOString(),
      sourceReference: {
        repository: "git@github.com:wireshark/wireshark.git",
        checkout: "refs/wireshark",
        commit: "f64a1c8bb9c0367bc60f56175f2bbb36aa584b71",
        usage: "menu and feature reference only; no runtime dependency"
      }
    };
  }

  async function validateOpenPath(value) {
    const filePath = resolveSafePath(value, homeDir);
    const stat = await pathStat(filePath);
    if (!stat?.isFile()) throw serviceError("找不到抓包文件", 404);
    if (stat.size > 4 * 1024 * 1024 * 1024) throw serviceError("抓包文件超过 4 GiB", 413);
    return { filePath, stat };
  }

  async function readCaptureFile(filePath, { force = false } = {}) {
    const stat = await pathStat(filePath);
    if (!stat?.isFile()) throw serviceError("找不到抓包文件", 404);
    const decodeAs = currentCapture?.filePath === filePath ? currentCapture.decodeAs : "";
    if (!force && packetCache?.filePath === filePath && packetCache.mtimeMs === stat.mtimeMs && packetCache.decodeAs === decodeAs) return packetCache;
    const { stdout } = await helperRun(["read", "--input", filePath, "--max-packets", String(MAX_SCAN_PACKETS)], {
      timeout: 180_000,
      maxBuffer: 128 * 1024 * 1024
    });
    const events = parseHelperJsonLines(stdout);
    const error = events.find((event) => event.type === "error");
    if (error) throw serviceError(error.message || "读取抓包文件失败", 422);
    const meta = events.find((event) => event.type === "meta");
    const packets = events
      .filter((event) => event.type === "packet")
      .map((event) => {
        const raw = Buffer.from(event.data || "", "base64");
        return decodePacket({
          index: event.index,
          tsSec: event.tsSec,
          tsUsec: event.tsUsec,
          capturedLength: event.capturedLength,
          length: event.length,
          datalink: meta?.datalink,
          decodeAs,
          data: raw
        });
      });
    assignStreams(packets);
    const firstTimestamp = packets[0]?.timestamp || 0;
    for (const packet of packets) packet.relativeTime = packet.timestamp - firstTimestamp;
    const complete = events.find((event) => event.type === "complete");
    packetCache = {
      filePath,
      mtimeMs: stat.mtimeMs,
      packets,
      datalink: meta?.datalink ?? null,
      linktypeName: meta?.linktypeName || null,
      decodeAs,
      truncated: packets.length >= MAX_SCAN_PACKETS || Number(complete?.count || 0) >= MAX_SCAN_PACKETS,
      bytes: stat.size,
      modifiedAt: stat.mtime.toISOString()
    };
    return packetCache;
  }

  async function readPackets({ displayFilter = "", limit = 500, offset = 0 } = {}) {
    if (!currentCapture) throw serviceError("请先打开或创建抓包文件", 409);
    const filter = normalizeDisplayFilter(displayFilter);
    const pageLimit = Math.max(1, Math.min(MAX_PACKET_LIMIT, Number(limit) || 500));
    const pageOffset = Math.max(0, Math.min(100_000, Number(offset) || 0));
    const cache = await readCaptureFile(currentCapture.filePath);
    let filtered;
    try {
      filtered = filteredPackets(cache.packets, filter);
    } catch (error) {
      throw serviceError(error.message || "显示过滤器不合法", 422);
    }
    return {
      filePath: currentCapture.filePath,
      filter,
      offset: pageOffset,
      limit: pageLimit,
      packets: filtered.slice(pageOffset, pageOffset + pageLimit).map(publicPacket),
      matchedLoaded: filtered.length,
      scanned: cache.packets.length,
      truncated: cache.truncated
    };
  }

  async function openCapture({ filePath, displayFilter = "", decodeAs = "", remember = true } = {}) {
    const resolved = await validateOpenPath(filePath);
    currentCapture = {
      filePath: resolved.filePath,
      bytes: resolved.stat.size,
      modifiedAt: resolved.stat.mtime.toISOString(),
      openedAt: now().toISOString(),
      displayFilter: normalizeDisplayFilter(displayFilter),
      decodeAs: String(decodeAs || "").trim()
    };
    packetCache = null;
    await readCaptureFile(resolved.filePath, { force: true });
    if (remember) {
      await rememberCapture(resolved.filePath);
      await savePreferences({ displayFilter: currentCapture.displayFilter, decodeAs: currentCapture.decodeAs });
    }
    const result = await readPackets({ displayFilter: currentCapture.displayFilter, limit: 500, offset: 0 });
    return { capture: currentCapture, ...result };
  }

  async function chooseCaptureFile() {
    const script = 'POSIX path of (choose file with prompt "选择抓包文件" of type {"public.data"})';
    try {
      const result = await run("osascript", ["-e", script], { timeout: 120_000, maxBuffer: 1024 * 1024 });
      return { filePath: String(result.stdout || "").trim(), cancelled: false };
    } catch (error) {
      const message = String(error.stderr || error.message || "");
      if (/User canceled|(-128)/i.test(message)) return { filePath: null, cancelled: true };
      throw serviceError(`无法打开文件选择器：${firstLine(message)}`, 500);
    }
  }

  async function packetById(number) {
    const cache = currentCapture ? await readCaptureFile(currentCapture.filePath) : null;
    let packet = cache?.packets.find((entry) => entry.number === Number(number));
    if (packet) return packet;
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    const packetNumber = Number(number);
    if (!Number.isInteger(packetNumber) || packetNumber < 1) throw serviceError("数据包序号不合法");
    const { stdout } = await helperRun(["read", "--input", currentCapture.filePath, "--offset", String(packetNumber - 1), "--max-packets", "1"], {
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024
    });
    const events = parseHelperJsonLines(stdout);
    const meta = events.find((event) => event.type === "meta");
    const event = events.find((entry) => entry.type === "packet");
    if (!event) throw serviceError("找不到指定数据包", 404);
    const decoded = decodePacket({
      index: event.index,
      tsSec: event.tsSec,
      tsUsec: event.tsUsec,
      capturedLength: event.capturedLength,
      length: event.length,
      datalink: meta?.datalink,
      decodeAs: currentCapture.decodeAs,
      data: Buffer.from(event.data || "", "base64")
    });
    assignStreams([decoded]);
    return decoded;
  }

  async function packetDetail({ number } = {}) {
    const packet = await packetById(number);
    return { number: packet.number, text: formatPacketDetails(packet), engine: "builtin" };
  }

  async function captureProperties() {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    const cache = await readCaptureFile(currentCapture.filePath);
    const first = cache.packets[0];
    const last = cache.packets.at(-1);
    return {
      filePath: currentCapture.filePath,
      packetCount: cache.packets.length,
      fileSize: `${cache.bytes} bytes`,
      fileType: cache.linktypeName || `link type ${cache.datalink}`,
      durationSeconds: first && last ? first.timestamp - last.timestamp : null,
      startTime: first ? new Date(first.timestamp * 1000).toISOString() : null,
      endTime: last ? new Date(last.timestamp * 1000).toISOString() : null,
      truncated: cache.truncated
    };
  }

  async function analyze({ kind = "protocol-hierarchy", displayFilter = "", limit = 5000 } = {}) {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    const cache = await readCaptureFile(currentCapture.filePath);
    let packets;
    try {
      packets = filteredPackets(cache.packets, displayFilter);
    } catch (error) {
      throw serviceError(error.message || "显示过滤器不合法", 422);
    }
    const normalized = String(kind || "");
    if (normalized === "properties") return { kind: normalized, data: await captureProperties() };
    if (normalized === "io-graph") {
      const buckets = new Map();
      for (const packet of packets.slice(0, Math.min(MAX_PACKET_LIMIT, Math.max(1, Number(limit) || 1000)))) {
        const second = Math.floor(packet.timestamp || packet.number);
        const entry = buckets.get(second) || { second, packets: 0, bytes: 0 };
        entry.packets += 1;
        entry.bytes += packet.length || 0;
        buckets.set(second, entry);
      }
      return { kind: normalized, data: [...buckets.values()].sort((a, b) => a.second - b.second), packets: packets.length };
    }
    if (normalized === "expert") {
      const findings = [];
      for (const packet of packets) {
        if (packet.tcp?.flags?.includes("RST")) findings.push({ packet: packet.number, severity: "warning", message: "TCP RST" });
        if (packet.length && packet.capturedLength && packet.length > packet.capturedLength) findings.push({ packet: packet.number, severity: "note", message: "抓包被截断" });
      }
      for (const stream of buildTcpStreams(packets)) {
        for (const direction of stream.directions) {
          if (direction.gaps.length) findings.push({ packet: `stream ${stream.id}`, severity: "warning", message: `${direction.from} → ${direction.to} 有 ${direction.gaps.length} 个字节缺口` });
          if (direction.retransmissions) findings.push({ packet: `stream ${stream.id}`, severity: "note", message: `${direction.from} → ${direction.to} 检测到 ${direction.retransmissions} 个重叠/重传片段` });
        }
      }
      return { kind: normalized, title: "Expert Information", text: findings.length ? findings.map((item) => `#${item.packet} ${item.severity}: ${item.message}`).join("\n") : "没有发现内置解析器可识别的明显异常。" };
    }
    if (normalized === "dns-tree") {
      const rows = packets.filter((packet) => packet.dns).map((packet) => ({
        query: packet.dns.questions?.[0]?.name || "",
        answer: packet.dns.answers?.map((answer) => answer.value).join(", ") || "",
        packets: 1
      }));
      return { kind: normalized, title: "DNS", columns: ["Query", "Answer", "Packets"], rows, text: rowsText(rows) };
    }
    if (normalized === "http-tree") {
      const rows = [];
      for (const stream of buildTcpStreams(packets)) {
        for (const direction of stream.directions) {
          for (const message of parseHttpMessages(direction.data)) {
            rows.push({
              method: message.request?.method || "Response",
              host: message.headers.host || "",
              uri: message.request?.target || "",
              status: message.response?.status || "",
              packets: stream.packets
            });
          }
        }
      }
      return { kind: normalized, title: "HTTP", columns: ["Method", "Host", "URI", "Status", "Packets"], rows, text: rowsText(rows) };
    }
    if (normalized === "http2-tree") {
      return analyze({ kind: "http-tree", displayFilter, limit });
    }
    if (normalized === "tls-tree") {
      const rows = [];
      for (const stream of buildTcpStreams(packets)) {
        for (const direction of stream.directions) {
          const tls = parseTlsClientHello(direction.data);
          if (tls) rows.push({
            handshake: tls.handshakeName || `Record ${tls.contentType}`,
            sni: tls.sni || "",
            alpn: tls.alpn?.join(",") || "",
            packets: stream.packets
          });
        }
      }
      return { kind: normalized, title: "TLS", columns: ["Handshake", "SNI", "ALPN", "Packets"], rows, text: rowsText(rows) };
    }
    if (["conversations", "endpoints", "protocol-hierarchy", "packet-lengths", "distribution", "resolved-addresses"].includes(normalized)) {
      const summary = statsRows(packets, normalized);
      return { kind: normalized, title: normalized, ...summary, text: rowsText(summary.rows), engine: "builtin" };
    }
    if (normalized === "flow-graph") {
      const rows = statsRows(packets, "conversations").rows;
      return { kind: normalized, title: "Flow Graph", text: rows.map((row) => `${row.endpointA} <-> ${row.endpointB} (${row.protocol}, ${row.packets} packets, ${row.bytes} bytes)`).join("\n"), rows };
    }
    if (normalized === "voip-calls" || normalized === "rtp-streams") {
      const rows = [];
      for (const packet of packets) {
        const payload = packetPayload(packet);
        if (payload.length >= 12 && (payload[0] >> 6) === 2 && packet.udp) {
          rows.push({ endpointA: packetEndpoint(packet), endpointB: packetDestination(packet), packets: 1, bytes: payload.length });
        }
      }
      const aggregate = new Map();
      for (const row of rows) {
        const key = `${row.endpointA}|${row.endpointB}`;
        const entry = aggregate.get(key) || { ...row };
        entry.packets += 0;
        aggregate.set(key, entry);
      }
      const result = [...aggregate.values()].map((row) => ({ ...row, packets: rows.filter((item) => `${item.endpointA}|${item.endpointB}` === `${row.endpointA}|${row.endpointB}`).length }));
      return { kind: normalized, title: normalized === "voip-calls" ? "VoIP Calls" : "RTP Streams", columns: ["Endpoint A", "Endpoint B", "Packets", "Bytes"], rows: result, text: rowsText(result) };
    }
    if (normalized === "wlan-traffic" || normalized === "wireless") {
      const rows = statsRows(packets, "distribution").rows.filter((row) => /wlan|802|radiotap/i.test(row.protocol));
      return { kind: normalized, title: "WLAN Traffic", columns: ["Protocol", "Packets"], rows, text: rowsText(rows) };
    }
    if (normalized === "credentials") {
      return { kind: normalized, title: "Credentials", text: "内置解析器不会自动展示凭据；只分析协议元数据。" };
    }
    throw serviceError("当前内置解析器没有该统计项", 409);
  }

  async function followStream({ protocol = "tcp", stream, mode = "ascii" } = {}) {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    const normalizedProtocol = String(protocol).toLowerCase();
    const normalizedMode = String(mode).toLowerCase();
    if (!FOLLOW_PROTOCOLS.has(normalizedProtocol)) throw serviceError("不支持该协议的流跟随");
    if (!FOLLOW_MODES.has(normalizedMode)) throw serviceError("不支持的流显示格式");
    const streamId = Number(stream);
    if (!Number.isInteger(streamId) || streamId < 0) throw serviceError("流序号不合法");
    const cache = await readCaptureFile(currentCapture.filePath);
    const useTcp = normalizedProtocol !== "udp";
    const streams = useTcp ? buildTcpStreams(cache.packets) : buildUdpStreams(cache.packets);
    const reassembled = streams.find((entry) => entry.id === streamId);
    if (!reassembled) throw serviceError("找不到指定流", 404);
    const sections = [];
    for (const direction of reassembled.directions) {
      sections.push(`=== ${direction.from} → ${direction.to} ===`);
      if (direction.gaps.length) sections.push(`[缺失字节：${direction.gaps.map((gap) => `${gap.offset}+${gap.length}`).join(", ")}]`);
      if (normalizedMode === "hex") sections.push(hexDump(direction.data));
      else if (normalizedMode === "raw") sections.push(direction.data.toString("latin1"));
      else sections.push(direction.data.toString("utf8").replace(/[^\x09\x0a\x0d\x20-\x7e]/g, "."));
    }
    return {
      protocol: normalizedProtocol,
      stream: streamId,
      mode: normalizedMode,
      packets: reassembled.packets,
      bytes: reassembled.bytes,
      gaps: reassembled.directions.flatMap((direction) => direction.gaps),
      text: sections.join("\n\n").slice(0, 4 * 1024 * 1024)
    };
  }

  async function packetBytes({ number } = {}) {
    const packet = await packetById(number);
    return { number: packet.number, hex: hexDump(packet.raw), bytes: packet.raw.length };
  }

  async function exportDissection({ format = "json", displayFilter = "" } = {}) {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    const normalizedFormat = String(format).toLowerCase();
    if (!EXPORT_FORMATS.has(normalizedFormat)) throw serviceError("不支持的导出格式");
    await ensureDirs();
    const baseName = safeBaseName(path.basename(currentCapture.filePath, path.extname(currentCapture.filePath)));
    const outputPath = path.join(capturesDir, `${baseName}-${timestampName(normalizedFormat)}${normalizedFormat === "pcap" ? ".pcap" : `.${normalizedFormat}`}`);
    if (normalizedFormat === "pcap") {
      await fs.copyFile(currentCapture.filePath, outputPath);
      return { format: normalizedFormat, filePath: outputPath };
    }
    const cache = await readCaptureFile(currentCapture.filePath);
    let packets;
    try {
      packets = filteredPackets(cache.packets, displayFilter);
    } catch (error) {
      throw serviceError(error.message || "显示过滤器不合法", 422);
    }
    let content;
    if (normalizedFormat === "csv") {
      const columns = ["number", "timestamp", "source", "destination", "protocol", "length", "info"];
      const escape = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
      content = [columns.join(","), ...packets.map((packet) => columns.map((column) => escape(packet[column])).join(","))].join("\n");
    } else if (normalizedFormat === "json") {
      content = JSON.stringify(packets.map((packet) => ({
        ...publicPacket(packet),
        dns: packet.dns,
        http: packet.http ? {
          request: packet.http.request,
          response: packet.http.response,
          headers: packet.http.headers,
          bodyLength: packet.http.body.length
        } : undefined,
        tls: packet.tls,
        dhcp: packet.dhcp,
        arp: packet.arp
      })), null, 2);
    } else if (normalizedFormat === "text") {
      content = packets.map(formatPacketDetails).join("\n\n");
    } else if (normalizedFormat === "pdml") {
      const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      content = `<?xml version="1.0" encoding="UTF-8"?>\n<pdml version="0"><packet>` + packets.map((packet) => `<proto name="${escape(packet.protocol)}" showname="${escape(packet.info)}" size="${packet.length}"/>`).join("") + "</packet></pdml>";
    } else {
      const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      content = `<?xml version="1.0" encoding="UTF-8"?>\n<psml><packet>` + packets.map((packet) => `<section name="${escape(packet.protocol)}"><field name="Info" show="${escape(packet.info)}"/></section>`).join("") + "</packet></psml>";
    }
    await fs.writeFile(outputPath, content);
    return { format: normalizedFormat, filePath: outputPath, bytes: Buffer.byteLength(content) };
  }

  async function exportObjects({ protocol = "http" } = {}) {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    if (String(protocol).toLowerCase() !== "http") throw serviceError("当前内置导出支持 HTTP 对象");
    const cache = await readCaptureFile(currentCapture.filePath);
    await ensureDirs();
    const outputDir = path.join(capturesDir, timestampName("objects-http"));
    await fs.mkdir(outputDir, { recursive: true });
    const files = [];
    let sequence = 0;
    const extensions = {
      "text/html": ".html",
      "text/plain": ".txt",
      "application/json": ".json",
      "application/javascript": ".js",
      "text/css": ".css",
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/gif": ".gif",
      "image/svg+xml": ".svg"
    };
    for (const stream of buildTcpStreams(cache.packets)) {
      for (const direction of stream.directions) {
        for (const message of parseHttpMessages(direction.data)) {
          if (!message.body.length) continue;
          sequence += 1;
          const target = message.request?.target || "";
          const base = target ? path.basename(target.split("?")[0]) : `stream-${stream.id}-${sequence}`;
          const contentType = (message.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
          const extension = extensions[contentType] || path.extname(base) || ".bin";
          const name = `${stream.id}-${sequence}-${safeBaseName(path.basename(base, path.extname(base)), "body")}${extension}`;
          await fs.writeFile(path.join(outputDir, name), message.body, { mode: 0o600 });
          files.push(name);
        }
      }
    }
    return { protocol: "http", directory: outputDir, files, text: `已导出 ${files.length} 个 HTTP 对象` };
  }

  async function saveAs({ filePath } = {}) {
    if (!currentCapture) throw serviceError("请先打开抓包文件", 409);
    if (!filePath) throw serviceError("请提供另存路径");
    const target = ensureOutputExtension(resolveSafePath(filePath, capturesDir));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(currentCapture.filePath, target);
    return { filePath: target };
  }

  async function mergeCaptures({ filePaths = [], filePath } = {}) {
    const inputs = Array.isArray(filePaths) ? filePaths : [];
    if (inputs.length < 2) throw serviceError("合并至少需要两个抓包文件");
    const resolved = await Promise.all(inputs.map((entry) => validateOpenPath(entry)));
    const target = ensureOutputExtension(resolveSafePath(filePath || path.join(capturesDir, `${timestampName("merged")}.pcap`), capturesDir));
    await fs.mkdir(path.dirname(target), { recursive: true });
    const args = ["merge", "--output", target, ...resolved.flatMap((entry) => ["--input", entry.filePath])];
    await helperRun(args, { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    return { filePath: target };
  }

  async function startCapture({ interfaceId, interfaceName, filePath, captureFilter = "", durationSeconds = 60, maxPackets = 1000 } = {}) {
    if (activeJob && ["starting", "running", "stopping"].includes(activeJob.status)) throw serviceError("已有抓包任务正在运行", 409);
    const bpf = await bpfAccess();
    if (!bpf.available) throw serviceError(bpf.reason || "当前用户没有 BPF 抓包权限", 409);
    await ensureDirs();
    const discovered = await interfaces();
    const selected = discovered.interfaces.find((entry) => String(entry.id) === String(interfaceId) || entry.name === interfaceName)
      || (!interfaceId && !interfaceName ? discovered.interfaces.find((entry) => entry.name === "en0") : null);
    if (!selected) throw serviceError("请选择有效的网络接口");
    const duration = Math.max(1, Math.min(3600, Number(durationSeconds) || 60));
    const packets = Math.max(1, Math.min(100_000, Number(maxPackets) || 1000));
    const filter = normalizeCaptureFilter(captureFilter);
    const helper = await requireHelper();
    const outputPath = filePath
      ? ensureOutputExtension(resolveSafePath(filePath, capturesDir))
      : path.join(capturesDir, `${timestampName("capture")}.pcap`);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const job = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: "starting",
      engine: "builtin",
      interfaceId: selected.id,
      interfaceName: selected.name,
      filePath: outputPath,
      captureFilter: filter,
      startedAt: now().toISOString(),
      finishedAt: null,
      durationSeconds: duration,
      maxPackets: packets,
      bytes: 0,
      packetCount: null,
      stderr: "",
      error: null,
      process: null
    };
    activeJob = job;
    const args = ["capture", "--interface", selected.name, "--output", outputPath, "--duration", String(duration), "--max-packets", String(packets), "--snaplen", "262144", "--promisc", "1"];
    if (filter) args.push("--filter", filter);
    try {
      const child = spawn(helper, args, { stdio: ["ignore", "pipe", "pipe"], env });
      job.process = child;
      const consume = (chunk) => {
        const text = chunk.toString();
        job.stderr = `${job.stderr}${text}`.slice(-60_000);
        for (const event of parseHelperJsonLines(text)) {
          if (event.type === "started") job.status = "running";
          if (event.type === "progress") job.packetCount = event.packets;
          if (event.type === "completed") {
            job.packetCount = event.packets;
            job.bytes = event.bytes;
          }
          if (event.type === "error") job.error = event.message;
        }
      };
      child.stdout?.on("data", consume);
      child.stderr?.on("data", (chunk) => { job.stderr = `${job.stderr}${chunk.toString()}`.slice(-60_000); });
      child.once("error", (error) => {
        job.status = "failed";
        job.error = firstLine(error.message);
        job.finishedAt = now().toISOString();
        job.process = null;
      });
      child.once("close", async (code, signal) => {
        const stat = await pathStat(outputPath);
        job.bytes = stat?.size || 0;
        job.finishedAt = now().toISOString();
        job.process = null;
        if (!job.error && (code === 0 || signal === "SIGINT")) {
          job.status = "completed";
          currentCapture = {
            filePath: outputPath,
            bytes: job.bytes,
            modifiedAt: stat?.mtime.toISOString() || job.finishedAt,
            openedAt: job.finishedAt,
            displayFilter: "",
            decodeAs: ""
          };
          packetCache = null;
          await rememberCapture(outputPath);
          try {
            packetCache = await readCaptureFile(outputPath, { force: true });
            job.packetCount = packetCache.packets.length;
          } catch {
            // The file remains available even if the immediate preview fails.
          }
        } else if (job.status !== "failed") {
          job.status = "failed";
          job.error = job.stderr.split(/\r?\n/).filter((line) => line.trim()).slice(-1)[0] || `抓包进程退出（code ${code ?? "?"}）`;
        }
      });
      const timer = setInterval(async () => {
        const stat = await pathStat(outputPath);
        if (stat) job.bytes = stat.size;
      }, 1000);
      timer.unref?.();
      child.once("close", () => clearInterval(timer));
      return publicJob(job);
    } catch (error) {
      job.status = "failed";
      job.error = firstLine(error.message);
      job.finishedAt = now().toISOString();
      throw serviceError(`无法启动内置抓包：${job.error}`, 500);
    }
  }

  async function stopCapture({ jobId } = {}) {
    if (!activeJob || activeJob.status !== "running") throw serviceError("当前没有运行中的抓包任务", 409);
    if (jobId && activeJob.id !== jobId) throw serviceError("抓包任务不匹配", 409);
    activeJob.status = "stopping";
    activeJob.process?.kill("SIGINT");
    const stopping = activeJob;
    setTimeout(() => {
      if (stopping.status === "stopping") stopping.process?.kill("SIGTERM");
    }, 3000).unref?.();
    return publicJob(activeJob);
  }

  async function installBpfAccess() {
    const candidates = [
      resourcesPath ? path.join(resourcesPath, "install_bpf_access.sh") : "",
      path.join(projectRoot, "scripts", "install_bpf_access.sh")
    ].filter(Boolean);
    let scriptPath = null;
    for (const candidate of candidates) {
      if (await pathStat(candidate)) {
        scriptPath = candidate;
        break;
      }
    }
    if (!scriptPath) throw serviceError("找不到 BPF 权限安装脚本", 503);
    const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
    const command = `/bin/bash ${shellQuote(scriptPath)}`;
    const appleScript = `do shell script ${JSON.stringify(command)} with administrator privileges`;
    try {
      const result = await run("osascript", ["-e", appleScript], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
      interfaceCache = null;
      return { configured: true, message: firstLine(result.stdout) || "BPF 权限已配置", bpf: await bpfAccess() };
    } catch (error) {
      const message = firstLine(error.stderr || error.stdout || error.message);
      if (/User canceled|(-128)/i.test(message)) throw serviceError("已取消管理员授权", 409);
      throw serviceError(`配置 BPF 权限失败：${message}`, 500);
    }
  }

  async function reveal({ filePath } = {}) {
    const target = filePath || currentCapture?.filePath;
    if (!target) throw serviceError("没有可显示的文件", 409);
    await run("open", ["-R", target], { timeout: 15_000, maxBuffer: 1024 * 1024 });
    return { filePath: target };
  }

  async function helpLink({ feature } = {}) {
    const url = PACKET_CAPTURE_HELP_LINKS[String(feature || "")];
    if (!url) throw serviceError("未知的帮助链接");
    await run("open", [url], { timeout: 15_000, maxBuffer: 1024 * 1024 });
    return { url };
  }

  async function saveUploadedCapture(filename, buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw serviceError("上传文件为空");
    if (buffer.length > 250 * 1024 * 1024) throw serviceError("抓包文件超过 250 MiB 上传限制", 413);
    await ensureDirs();
    const target = path.join(capturesDir, `${timestampName("upload")}-${safeBaseName(filename, "capture.pcap")}`);
    await fs.writeFile(target, buffer, { mode: 0o600 });
    return openCapture({ filePath: target, remember: true });
  }

  async function updatePreferences(patch = {}) {
    const allowed = {};
    if ("interfaceId" in patch) allowed.interfaceId = String(patch.interfaceId || "");
    if ("interfaceName" in patch) allowed.interfaceName = String(patch.interfaceName || "");
    if ("captureFilter" in patch) allowed.captureFilter = normalizeCaptureFilter(patch.captureFilter);
    if ("displayFilter" in patch) allowed.displayFilter = normalizeDisplayFilter(patch.displayFilter);
    if ("durationSeconds" in patch) allowed.durationSeconds = Math.max(1, Math.min(3600, Number(patch.durationSeconds) || 60));
    if ("maxPackets" in patch) allowed.maxPackets = Math.max(1, Math.min(100_000, Number(patch.maxPackets) || 1000));
    if ("nameResolution" in patch) allowed.nameResolution = Boolean(patch.nameResolution);
    if ("decodeAs" in patch) {
      const decode = String(patch.decodeAs || "").trim();
      if (decode.includes("\0") || /[\r\n]/.test(decode)) throw serviceError("Decode As 参数不合法");
      allowed.decodeAs = decode;
    }
    const next = await savePreferences(allowed);
    if (currentCapture && ("displayFilter" in allowed || "decodeAs" in allowed)) {
      currentCapture.displayFilter = next.displayFilter || "";
      if (currentCapture.decodeAs !== (next.decodeAs || "")) packetCache = null;
      currentCapture.decodeAs = next.decodeAs || "";
    }
    return next;
  }

  function closeCapture() {
    currentCapture = null;
    packetCache = null;
    return { closed: true };
  }

  async function dispose() {
    if (activeJob?.process) {
      activeJob.status = "stopping";
      activeJob.process.kill("SIGINT");
    }
  }

  return {
    status,
    interfaces,
    openCapture,
    chooseCaptureFile,
    startCapture,
    stopCapture,
    readPackets,
    packetDetail,
    captureProperties,
    analyze,
    followStream,
    exportDissection,
    exportObjects,
    packetBytes,
    saveAs,
    mergeCaptures,
    reveal,
    helpLink,
    saveUploadedCapture,
    updatePreferences,
    closeCapture,
    recentCaptures,
    installBpfAccess,
    dispose
  };
}
