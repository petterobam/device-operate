import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import yaml from "js-yaml";

const execFileAsync = promisify(execFile);
const MAX_RULES = 10000;
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;

export const WHITELIST_RULE_TYPES = Object.freeze([
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "IP-CIDR",
  "IP-CIDR6",
  "PROCESS-NAME",
  "PROCESS-PATH",
  "DST-PORT"
]);

const MODES = new Set(["rule", "global", "direct"]);
const LOG_LEVELS = new Set(["silent", "error", "warning", "info", "debug"]);
const ACTION_LABELS = Object.freeze({
  DIRECT: "直连",
  PROXY: "代理",
  REJECT: "拒绝"
});

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizedString(value, fallback = "") {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function toBoolean(value, fallback = false) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return fallback;
}

function toPort(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

function safeRulePart(value, label) {
  const text = String(value ?? "").trim();
  if (!text || /[\r\n,]/.test(text) || text.length > 512) {
    throw serviceError(`${label}格式不正确`);
  }
  return text;
}

function validCidr(value, version) {
  const [address, prefixText] = String(value).split("/");
  if (net.isIP(address) !== version || !/^\d+$/.test(prefixText || "")) return false;
  const prefix = Number(prefixText);
  return prefix >= 0 && prefix <= (version === 4 ? 32 : 128);
}

export function normalizeWhitelist(value = []) {
  if (!Array.isArray(value)) throw serviceError("白名单必须是规则数组");
  if (value.length > MAX_RULES) throw serviceError(`白名单最多 ${MAX_RULES} 条`);
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    const type = String(entry?.type || "").trim().toUpperCase();
    if (!WHITELIST_RULE_TYPES.includes(type)) throw serviceError(`不支持的白名单类型：${type || "空"}`);
    const ruleValue = safeRulePart(entry?.value, "白名单值");
    if ((type === "IP-CIDR" || type === "IP-CIDR6") && !validCidr(ruleValue, type === "IP-CIDR" ? 4 : 6)) {
      throw serviceError(`${type} 需要使用有效的 ${type === "IP-CIDR" ? "IPv4" : "IPv6"} CIDR`);
    }
    if (type === "DST-PORT" && !/^\d{1,5}$/.test(ruleValue)) throw serviceError("目标端口必须是数字");
    const noResolve = ["IP-CIDR", "IP-CIDR6"].includes(type) && Boolean(entry?.noResolve);
    const normalized = { type, value: ruleValue, target: "DIRECT", noResolve };
    const key = `${type}|${ruleValue.toLowerCase()}|${noResolve}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

function ruleString(entry) {
  return [entry.type, entry.value, "DIRECT", ...(entry.noResolve ? ["no-resolve"] : [])].join(",");
}

export function parseRule(rule) {
  if (typeof rule !== "string") return null;
  const parts = rule.split(",").map((part) => part.trim());
  if (parts.length < 2 || !parts[0] || !parts[1]) return null;
  const type = parts[0].toUpperCase();
  if (type === "MATCH") {
    return {
      raw: rule,
      type,
      value: "MATCH",
      target: parts[1].toUpperCase(),
      options: parts.slice(2)
    };
  }
  if (parts.length < 3 || !parts[2]) return null;
  return {
    raw: rule,
    type,
    value: parts[1],
    target: parts[2].toUpperCase(),
    options: parts.slice(3)
  };
}

function isEditableDirectRule(rule) {
  const parsed = parseRule(rule);
  return Boolean(parsed && parsed.target === "DIRECT" && WHITELIST_RULE_TYPES.includes(parsed.type));
}

export function extractWhitelist(rules = []) {
  return rules.flatMap((rule) => {
    const parsed = parseRule(rule);
    if (!parsed || parsed.target !== "DIRECT" || !WHITELIST_RULE_TYPES.includes(parsed.type)) return [];
    return [{
      type: parsed.type,
      value: parsed.value,
      target: "DIRECT",
      noResolve: parsed.options.some((option) => option.toLowerCase() === "no-resolve")
    }];
  });
}

export function replaceWhitelistRules(existingRules = [], whitelist = []) {
  const normalized = normalizeWhitelist(whitelist);
  const additions = normalized.map(ruleString);
  let cursor = 0;
  const result = [];
  for (const rule of Array.isArray(existingRules) ? existingRules : []) {
    if (isEditableDirectRule(rule)) {
      if (cursor < additions.length) result.push(additions[cursor++]);
      continue;
    }
    result.push(rule);
  }
  if (cursor < additions.length) {
    const matchIndex = result.findIndex((rule) => /^MATCH\s*,/i.test(String(rule)));
    const remaining = additions.slice(cursor);
    if (matchIndex >= 0) result.splice(matchIndex, 0, ...remaining);
    else result.push(...remaining);
  }
  return result;
}

function nestedValue(document, keys, fallback) {
  let current = document;
  for (const key of keys) {
    if (!isPlainObject(current) || !(key in current)) return fallback;
    current = current[key];
  }
  return current ?? fallback;
}

export function extractSettings(document = {}) {
  return {
    mixedPort: toPort(document["mixed-port"] ?? document.port, 7890),
    mode: MODES.has(String(document.mode || "").toLowerCase()) ? String(document.mode).toLowerCase() : "rule",
    logLevel: LOG_LEVELS.has(String(document["log-level"] || "").toLowerCase()) ? String(document["log-level"]).toLowerCase() : "info",
    allowLan: toBoolean(document["allow-lan"], false),
    ipv6: toBoolean(document.ipv6, false),
    unifiedDelay: toBoolean(document["unified-delay"], false),
    tcpConcurrent: toBoolean(document["tcp-concurrent"], true),
    externalController: normalizedString(document["external-controller"], "127.0.0.1:9090"),
    secretConfigured: Boolean(normalizedString(document.secret)),
    dnsEnabled: toBoolean(nestedValue(document, ["dns", "enable"], false), false),
    tunEnabled: toBoolean(nestedValue(document, ["tun", "enable"], false), false)
  };
}

export function normalizeSettings(input = {}, fallback = {}) {
  const source = isPlainObject(input) ? input : {};
  const base = extractSettings(fallback);
  const mode = String(source.mode ?? base.mode).toLowerCase();
  const logLevel = String(source.logLevel ?? base.logLevel).toLowerCase();
  if (!MODES.has(mode)) throw serviceError("Clash 模式不正确");
  if (!LOG_LEVELS.has(logLevel)) throw serviceError("Clash 日志等级不正确");
  const externalController = safeRulePart(source.externalController ?? base.externalController, "控制接口");
  if (!/^[^\s:]+:\d{1,5}$/.test(externalController) && externalController !== "127.0.0.1:9090") {
    throw serviceError("控制接口应形如 127.0.0.1:9090");
  }
  return {
    mixedPort: toPort(source.mixedPort ?? base.mixedPort, 7890),
    mode,
    logLevel,
    allowLan: toBoolean(source.allowLan, base.allowLan),
    ipv6: toBoolean(source.ipv6, base.ipv6),
    unifiedDelay: toBoolean(source.unifiedDelay, base.unifiedDelay),
    tcpConcurrent: toBoolean(source.tcpConcurrent, base.tcpConcurrent),
    externalController,
    dnsEnabled: toBoolean(source.dnsEnabled, base.dnsEnabled),
    tunEnabled: toBoolean(source.tunEnabled, base.tunEnabled)
  };
}

export function applyManagedConfig(document, settingsInput, whitelistInput) {
  const source = isPlainObject(document) ? { ...document } : {};
  const settings = normalizeSettings(settingsInput, source);
  source["mixed-port"] = settings.mixedPort;
  source.mode = settings.mode;
  source["log-level"] = settings.logLevel;
  source["allow-lan"] = settings.allowLan;
  source.ipv6 = settings.ipv6;
  source["unified-delay"] = settings.unifiedDelay;
  source["tcp-concurrent"] = settings.tcpConcurrent;
  source["external-controller"] = settings.externalController;
  source.dns = { ...(isPlainObject(source.dns) ? source.dns : {}), enable: settings.dnsEnabled };
  source.tun = { ...(isPlainObject(source.tun) ? source.tun : {}), enable: settings.tunEnabled };
  source.rules = replaceWhitelistRules(source.rules, whitelistInput);
  return source;
}

function previewDocument(settingsInput, whitelistInput) {
  const settings = normalizeSettings(settingsInput);
  const whitelist = normalizeWhitelist(whitelistInput);
  return {
    "mixed-port": settings.mixedPort,
    mode: settings.mode,
    "log-level": settings.logLevel,
    "allow-lan": settings.allowLan,
    ipv6: settings.ipv6,
    "unified-delay": settings.unifiedDelay,
    "tcp-concurrent": settings.tcpConcurrent,
    "external-controller": settings.externalController,
    dns: { enable: settings.dnsEnabled },
    tun: { enable: settings.tunEnabled },
    rules: whitelist.map(ruleString)
  };
}

function yamlText(value) {
  return yaml.dump(value, {
    schema: yaml.JSON_SCHEMA,
    noRefs: true,
    lineWidth: -1,
    noCompatMode: true,
    sortKeys: false,
    quotingType: '"'
  });
}

function cidrContains(ip, cidr) {
  const [network, prefixText] = String(cidr).split("/");
  const version = net.isIP(ip);
  if (!version || net.isIP(network) !== version || !/^\d+$/.test(prefixText || "")) return false;
  const prefix = Number(prefixText);
  if (prefix > (version === 4 ? 32 : 128)) return false;
  try {
    const blockList = new net.BlockList();
    blockList.addSubnet(network, prefix, version === 4 ? "ipv4" : "ipv6");
    return blockList.check(ip, version === 4 ? "ipv4" : "ipv6");
  } catch {
    return false;
  }
}

function hostMatches(rule, host) {
  const value = String(rule.value || "").toLowerCase();
  const sample = host.toLowerCase();
  if (rule.type === "MATCH") return true;
  if (rule.type === "DOMAIN") return sample === value;
  if (rule.type === "DOMAIN-SUFFIX") return sample === value || sample.endsWith(`.${value}`);
  if (rule.type === "DOMAIN-KEYWORD") return sample.includes(value);
  if (rule.type === "IP-CIDR" || rule.type === "IP-CIDR6") return cidrContains(sample, value);
  if (rule.type === "DST-PORT") return sample === value;
  return false;
}

export function matchRoute(rules = [], sampleHost = "") {
  const input = String(sampleHost || "").trim();
  if (!input) return null;
  const host = input.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0].split(":")[0].replace(/^\[|\]$/g, "");
  let skipped = 0;
  for (const rule of rules) {
    const parsed = parseRule(rule);
    if (!parsed) {
      skipped += 1;
      continue;
    }
    if (parsed.type === "MATCH") {
      return {
        host,
        matched: { type: "MATCH", value: "兜底规则", target: parsed.target },
        skipped,
        reason: "没有命中前置白名单，交给最后的 MATCH 规则"
      };
    }
    if (!["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "IP-CIDR", "IP-CIDR6", "DST-PORT"].includes(parsed.type)) {
      skipped += 1;
      continue;
    }
    if (hostMatches(parsed, host)) {
      return {
        host,
        matched: { type: parsed.type, value: parsed.value, target: parsed.target },
        skipped,
        reason: parsed.type === "DOMAIN" ? "精确域名" : parsed.type.startsWith("DOMAIN-SUFFIX") ? "域名后缀" : parsed.type === "DOMAIN-KEYWORD" ? "关键字" : parsed.type.startsWith("IP-") ? "CIDR 网段" : "端口"
      };
    }
  }
  return { host, matched: null, skipped, reason: "没有规则命中" };
}

function summarizeRules(rules = []) {
  const targets = { direct: 0, proxy: 0, reject: 0, other: 0 };
  const types = {};
  for (const rule of rules) {
    const parsed = parseRule(rule);
    if (!parsed) continue;
    if (parsed.target === "DIRECT") targets.direct += 1;
    else if (parsed.target === "REJECT" || parsed.target === "REJECT-DROP") targets.reject += 1;
    else if (parsed.target === "PROXY") targets.proxy += 1;
    else targets.other += 1;
    types[parsed.type] = (types[parsed.type] || 0) + 1;
  }
  return { total: rules.length, ...targets, types };
}

function configIdFor(filePath) {
  return Buffer.from(filePath).toString("base64url");
}

function configPathFromId(id) {
  try {
    return path.resolve(Buffer.from(String(id), "base64url").toString("utf8"));
  } catch {
    throw serviceError("Clash 配置标识不正确");
  }
}

async function statFile(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

async function listProfileFiles(directory, fsImpl) {
  let entries = [];
  try {
    entries = await fsImpl.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const result = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
    const filePath = path.join(directory, entry.name);
    const stat = await statFile(filePath);
    if (stat) result.push({ filePath, stat });
  }
  return result;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

export function createClashConfigService({ homeDir = os.homedir(), fsImpl = fs, run = execFileAsync } = {}) {
  const defaultPath = path.join(homeDir, ".config", "mihomo", "config.yaml");
  const profileRoots = [
    path.join(homeDir, "Library", "Application Support", "io.github.clash-verge-rev.clash-verge-rev", "profiles"),
    path.join(homeDir, "Library", "Application Support", "clash-verge-rev", "profiles"),
    path.join(homeDir, ".config", "clash-verge", "profiles"),
    path.join(homeDir, ".config", "clash-verge-rev", "profiles")
  ];

  async function processConfigPath() {
    try {
      const { stdout } = await run("ps", ["-axo", "command="], { timeout: 2_000, maxBuffer: 512 * 1024 });
      for (const line of String(stdout || "").split("\n")) {
        if (!/(?:^|[\s/])(mihomo|clash)(?:\s|$)/i.test(line)) continue;
        for (const match of line.matchAll(/(?:^|\s)-(?:d|f)\s+(?:"([^"]+)"|'([^']+)'|(.+?)(?=\s+-[A-Za-z][\w-]*(?:\s|$)|$))/g)) {
          const candidate = match[1] || match[2] || match[3];
          const resolved = path.resolve(candidate.replace(/^~(?=\/)/, homeDir));
          const stat = await statFile(resolved);
          if (stat) return { filePath: resolved, stat, live: true };
        }
      }
    } catch {
      // Process probing is optional; explicit and conventional paths still work.
    }
    return null;
  }

  async function discoverCandidates() {
    const results = new Map();
    const add = (filePath, meta = {}) => {
      const resolved = path.resolve(filePath);
      if (!results.has(resolved)) results.set(resolved, { filePath: resolved, ...meta });
    };
    const envPath = process.env.CLASH_CONFIG_FILE;
    if (envPath) add(envPath, { label: "环境变量指定", kind: "env", priority: 0 });
    const live = await processConfigPath();
    if (live) add(live.filePath, { label: "运行中的 Clash 配置", kind: "live", priority: 1, stat: live.stat });

    const conventional = [
      [path.join(homeDir, ".config", "mihomo", "config.yaml"), "Mihomo 主配置", 2],
      [path.join(homeDir, ".config", "clash", "config.yaml"), "Clash 主配置", 3],
      [path.join(homeDir, ".config", "clash", "config.yml"), "Clash 主配置", 3],
      [defaultPath, "Mihomo 默认配置", 4]
    ];
    for (const [filePath, label, priority] of conventional) {
      const stat = await statFile(filePath);
      if (stat) add(filePath, { label, kind: "primary", priority, stat });
      else if (filePath === defaultPath) add(filePath, { label, kind: "primary", priority, stat: null });
    }

    const profiles = [];
    for (const directory of profileRoots) profiles.push(...await listProfileFiles(directory, fsImpl));
    profiles.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    for (const profile of profiles.slice(0, 24)) {
      add(profile.filePath, {
        label: path.basename(profile.filePath, path.extname(profile.filePath)),
        kind: "profile",
        priority: 10,
        stat: profile.stat
      });
    }

    const sorted = [...results.values()].sort((a, b) => {
      const aExists = Boolean(a.stat);
      const bExists = Boolean(b.stat);
      if (aExists !== bExists) return aExists ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return (b.stat?.mtimeMs || 0) - (a.stat?.mtimeMs || 0);
    });
    return sorted.map((candidate) => ({
      ...candidate,
      id: configIdFor(candidate.filePath),
      exists: Boolean(candidate.stat),
      size: candidate.stat?.size || 0,
      sizeLabel: formatBytes(candidate.stat?.size || 0),
      modifiedAt: candidate.stat?.mtime?.toISOString?.() || null
    }));
  }

  async function resolveCandidate(id) {
    const candidates = await discoverCandidates();
    if (!id) return candidates[0];
    const requestedPath = configPathFromId(id);
    const candidate = candidates.find((entry) => entry.filePath === requestedPath);
    if (!candidate) throw serviceError("该 Clash 配置不在允许管理的路径中", 403);
    return candidate;
  }

  async function readDocument(candidate) {
    if (!candidate.exists) return { document: {}, raw: "" };
    const stat = await fsImpl.stat(candidate.filePath);
    if (stat.size > MAX_CONFIG_BYTES) throw serviceError("Clash 配置文件超过 4 MB，暂不支持在界面中编辑", 413);
    let raw = "";
    try {
      raw = await fsImpl.readFile(candidate.filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { document: {}, raw: "" };
      throw error;
    }
    let document;
    try {
      document = yaml.load(raw, { schema: yaml.JSON_SCHEMA });
    } catch (error) {
      throw serviceError(`YAML 解析失败：${error.message}`, 422);
    }
    if (document == null) document = {};
    if (!isPlainObject(document)) throw serviceError("Clash 配置顶层必须是对象", 422);
    return { document, raw };
  }

  async function describe(candidate, document, raw) {
    const rules = Array.isArray(document.rules) ? document.rules : [];
    const settings = extractSettings(document);
    const whitelist = extractWhitelist(rules);
    const preview = yamlText(previewDocument(settings, whitelist));
    return {
      configId: candidate.id,
      configPath: candidate.filePath,
      configExists: candidate.exists,
      configSize: candidate.size,
      configSizeLabel: candidate.sizeLabel,
      modifiedAt: candidate.modifiedAt,
      sourceLabel: candidate.label,
      sourceKind: candidate.kind,
      settings,
      whitelist,
      rules: summarizeRules(rules),
      revision: crypto.createHash("sha256").update(raw || "").digest("hex").slice(0, 12),
      preview,
      proxyGroupCount: Array.isArray(document["proxy-groups"]) ? document["proxy-groups"].length : 0,
      proxyCount: Array.isArray(document.proxies) ? document.proxies.length : 0,
      providerCount: isPlainObject(document["proxy-providers"]) ? Object.keys(document["proxy-providers"]).length : 0
    };
  }

  async function getState(configId) {
    const candidates = await discoverCandidates();
    const candidate = await resolveCandidate(configId);
    const { document, raw } = await readDocument(candidate);
    const state = await describe(candidate, document, raw);
    return {
      ...state,
      candidates: candidates.map(({ stat: _stat, ...entry }) => entry),
      supportedRuleTypes: [...WHITELIST_RULE_TYPES],
      actionLabels: ACTION_LABELS
    };
  }

  async function preview({ configId, settings, whitelist, sampleHost = "" } = {}) {
    const candidate = await resolveCandidate(configId);
    const { document } = await readDocument(candidate);
    const currentWhitelist = extractWhitelist(Array.isArray(document.rules) ? document.rules : []);
    const nextDocument = applyManagedConfig(document, settings, whitelist);
    const nextWhitelist = normalizeWhitelist(whitelist);
    const nextRules = nextDocument.rules;
    const currentKeys = new Set(currentWhitelist.map(ruleString));
    const nextKeys = new Set(nextWhitelist.map(ruleString));
    return {
      yaml: yamlText(previewDocument(settings, nextWhitelist)),
      whitelistCount: nextWhitelist.length,
      addedCount: nextWhitelist.filter((entry) => !currentKeys.has(ruleString(entry))).length,
      removedCount: currentWhitelist.filter((entry) => !nextKeys.has(ruleString(entry))).length,
      rules: summarizeRules(nextRules),
      route: matchRoute(nextRules, sampleHost),
      revision: crypto.createHash("sha256").update(yamlText(nextDocument)).digest("hex").slice(0, 12)
    };
  }

  async function save({ configId, settings, whitelist } = {}) {
    const candidate = await resolveCandidate(configId);
    const { document } = await readDocument(candidate);
    const nextDocument = applyManagedConfig(document, settings, whitelist);
    const output = yamlText(nextDocument);
    await fsImpl.mkdir(path.dirname(candidate.filePath), { recursive: true, mode: 0o700 });
    let backupPath = "";
    if (await statFile(candidate.filePath)) {
      backupPath = `${candidate.filePath}.device-operate.bak`;
      await fsImpl.copyFile(candidate.filePath, backupPath);
      await fsImpl.chmod(backupPath, 0o600).catch(() => {});
    }
    const tempPath = `${candidate.filePath}.device-operate-${process.pid}-${Date.now()}`;
    try {
      await fsImpl.writeFile(tempPath, output, { encoding: "utf8", mode: 0o600 });
      await fsImpl.chmod(tempPath, 0o600).catch(() => {});
      await fsImpl.rename(tempPath, candidate.filePath);
    } finally {
      await fsImpl.rm(tempPath, { force: true }).catch(() => {});
    }
    return {
      ...(await getState(configId)),
      backupPath,
      savedAt: new Date().toISOString(),
      restartRequired: true
    };
  }

  return { getState, preview, save, discoverCandidates };
}

export { configIdFor };
