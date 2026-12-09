import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import ssh2 from "ssh2";

const { Client, utils } = ssh2;

const MAX_PROFILES = 500;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const DEFAULT_KEEPALIVE_SECONDS = 20;
const DEFAULT_IDENTITY_NAMES = ["id_rsa", "id_ecdsa", "id_ed25519"];
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const HOST_PATTERN = /^[^\s\r\n]+$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const DEFAULT_SNIPPETS = [
  { id: "snippet-disk", name: "磁盘使用", command: "df -h", description: "查看各挂载点容量", tags: ["系统"] },
  { id: "snippet-load", name: "负载与运行时间", command: "uptime", description: "查看负载、运行时间和登录用户", tags: ["系统"] },
  { id: "snippet-process", name: "资源占用前十", command: "ps aux | sort -nrk 3 | head -10", description: "按 CPU 排序查看进程", tags: ["进程"] }
];

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cleanText(value, max = 4096) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function cleanOneLine(value, max = 512) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

function normalizeTags(value) {
  const tags = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(tags.map((item) => cleanOneLine(item, 32)).filter(Boolean))].slice(0, 12);
}

function normalizePort(value, fallback) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw serviceError("端口必须是 0 到 65535 之间的整数");
  }
  return port || fallback;
}

function normalizeName(value, label = "名称") {
  const name = cleanOneLine(value, 80);
  if (!name) throw serviceError(`${label}不能为空`);
  return name;
}

function normalizeProfile(input = {}, previous = {}) {
  const host = cleanOneLine(input.host ?? previous.host, 255);
  if (!HOST_PATTERN.test(host)) throw serviceError("主机地址不能为空且不能包含空格");
  let authMethod = ["agent", "key", "password", "auto"].includes(input.authMethod)
    ? input.authMethod
    : previous.authMethod || "auto";
  if ((input.source || previous.source) === "openssh" && authMethod === "agent" && !(input.privateKeyPath ?? previous.privateKeyPath)) {
    // OpenSSH without an explicit IdentityFile still tries its default keys.
    // Imported hosts must follow that behavior instead of becoming agent-only.
    authMethod = "auto";
  }
  const profile = {
    ...previous,
    id: SAFE_ID.test(input.id || "") ? input.id : previous.id || crypto.randomUUID(),
    name: normalizeName(input.name ?? previous.name ?? host, "主机名称"),
    host,
    port: normalizePort(input.port ?? previous.port ?? 22, 22),
    username: cleanOneLine(input.username ?? previous.username ?? process.env.USER ?? "", 128),
    group: cleanOneLine(input.group ?? previous.group ?? "默认", 64) || "默认",
    color: COLOR_PATTERN.test(input.color || "") ? input.color : previous.color || "#3d8b73",
    tags: normalizeTags(input.tags ?? previous.tags),
    authMethod,
    privateKeyPath: cleanOneLine(input.privateKeyPath ?? previous.privateKeyPath ?? "", 1024),
    terminalType: cleanOneLine(input.terminalType ?? previous.terminalType ?? "xterm-256color", 80) || "xterm-256color",
    startupCommand: cleanOneLine(input.startupCommand ?? previous.startupCommand ?? "", 1024),
    jumpProfileId: cleanOneLine(input.jumpProfileId ?? previous.jumpProfileId ?? "", 128),
    proxyJump: cleanOneLine(input.proxyJump ?? previous.proxyJump ?? "", 512),
    keepaliveSeconds: Math.max(0, Math.min(300, Number(input.keepaliveSeconds ?? previous.keepaliveSeconds ?? DEFAULT_KEEPALIVE_SECONDS) || 0)),
    sessionLog: input.sessionLog === undefined ? Boolean(previous.sessionLog) : Boolean(input.sessionLog),
    source: previous.source || cleanOneLine(input.source, 40) || "manual",
    sourceHost: previous.sourceHost || cleanOneLine(input.sourceHost, 255) || "",
    createdAt: previous.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastConnectedAt: previous.lastConnectedAt || ""
  };
  return profile;
}

function normalizeSnippet(input = {}, previous = {}) {
  return {
    ...previous,
    id: SAFE_ID.test(input.id || "") ? input.id : previous.id || crypto.randomUUID(),
    name: normalizeName(input.name ?? previous.name, "片段名称"),
    command: cleanText(input.command ?? previous.command, 8192),
    description: cleanOneLine(input.description ?? previous.description ?? "", 200),
    tags: normalizeTags(input.tags ?? previous.tags),
    createdAt: previous.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function normalizeForward(input = {}, previous = {}) {
  const type = ["local", "remote", "dynamic"].includes(input.type) ? input.type : previous.type || "local";
  const listenHost = cleanOneLine(input.listenHost ?? previous.listenHost ?? "127.0.0.1", 255) || "127.0.0.1";
  const listenPort = normalizePort(input.listenPort ?? previous.listenPort ?? 0, 0);
  if (!listenPort) throw serviceError("监听端口不能为 0（远端自动分配除外）", 400);
  const result = {
    ...previous,
    id: SAFE_ID.test(input.id || "") ? input.id : previous.id || crypto.randomUUID(),
    name: normalizeName(input.name ?? previous.name ?? `${type} ${listenPort}`, "转发名称"),
    type,
    profileId: cleanOneLine(input.profileId ?? previous.profileId ?? "", 128),
    listenHost,
    listenPort,
    remoteHost: cleanOneLine(input.remoteHost ?? previous.remoteHost ?? "127.0.0.1", 255) || "127.0.0.1",
    remotePort: type === "dynamic" ? 0 : normalizePort(input.remotePort ?? previous.remotePort ?? 0, 0),
    createdAt: previous.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (!result.profileId) throw serviceError("端口转发必须选择主机");
  if (type !== "dynamic" && !result.remotePort) throw serviceError("目标端口不能为空");
  return result;
}

function fingerprintFromDigestHex(digestHex) {
  const compact = String(digestHex || "").trim();
  if (!/^[0-9a-f]+$/i.test(compact) || compact.length % 2) return `SHA256:${compact}`;
  return `SHA256:${Buffer.from(compact, "hex").toString("base64").replace(/=+$/g, "")}`;
}

function profileToOpenSsh(entry) {
  const options = new Map();
  for (const option of entry.options || []) {
    options.set(String(option.key || "").toLowerCase(), String(option.value || "").trim());
  }
  const patterns = Array.isArray(entry.patterns) && entry.patterns.length
    ? entry.patterns
    : String(entry.host || "").split(/\s+/).filter(Boolean);
  if (!patterns.length) return null;
  const concretePattern = patterns.find((item) => !/[!*?]/.test(item)) || patterns[0];
  if (!concretePattern) return null;
  const hasIdentity = Boolean(options.get("identityfile"));
  return normalizeProfile({
    name: concretePattern,
    host: options.get("hostname") || concretePattern,
    port: Number(options.get("port")) || 22,
    username: options.get("user") || "",
    authMethod: hasIdentity ? "key" : "auto",
    privateKeyPath: hasIdentity ? expandHome(options.get("identityfile")) : "",
    keepaliveSeconds: Number(options.get("serveraliveinterval")) || DEFAULT_KEEPALIVE_SECONDS,
    jumpProfileId: "",
    proxyJump: options.get("proxyjump") || "",
    source: "openssh",
    sourceHost: entry.host || patterns.join(" ")
  });
}

function proxyJumpAlias(value) {
  const first = String(value || "").split(",")[0].trim();
  if (!first || first.toLowerCase() === "none") return "";
  const withoutUser = first.includes("@") ? first.slice(first.lastIndexOf("@") + 1) : first;
  if (withoutUser.startsWith("[")) {
    const end = withoutUser.indexOf("]");
    return end > 0 ? withoutUser.slice(1, end) : withoutUser;
  }
  return withoutUser.split(":")[0];
}

function linkOpenSshProxyJumps(profiles, sshHosts) {
  const byAlias = new Map();
  for (const profile of profiles) {
    for (const alias of [profile.sourceHost, profile.name]) {
      if (alias) byAlias.set(String(alias).toLowerCase(), profile);
    }
  }
  const byHost = new Map();
  for (const host of sshHosts || []) {
    const aliases = Array.isArray(host.patterns) && host.patterns.length
      ? host.patterns
      : String(host.host || "").split(/\s+/).filter(Boolean);
    const proxyOption = (host.options || []).find((option) => String(option.key || "").toLowerCase() === "proxyjump");
    const rawProxy = proxyOption?.value || "";
    for (const alias of aliases) byHost.set(alias.toLowerCase(), rawProxy);
  }
  let changed = false;
  const linked = profiles.map((profile) => {
    const rawProxy = profile.proxyJump || byHost.get(String(profile.sourceHost || profile.name || "").toLowerCase()) || "";
    const jumpAlias = proxyJumpAlias(rawProxy);
    const jumpProfile = jumpAlias ? byAlias.get(jumpAlias.toLowerCase()) : null;
    const jumpProfileId = jumpProfile && jumpProfile.id !== profile.id ? jumpProfile.id : "";
    if (profile.proxyJump !== rawProxy || profile.jumpProfileId !== jumpProfileId) {
      changed = true;
      return { ...profile, proxyJump: rawProxy, jumpProfileId, updatedAt: new Date().toISOString() };
    }
    return profile;
  });
  return { profiles: linked, changed };
}

function expandHome(value, homeDir = os.homedir()) {
  const source = String(value || "").trim();
  if (source === "~") return homeDir;
  if (source.startsWith("~/")) return path.join(homeDir, source.slice(2));
  return source;
}

function safeRemotePath(base, name) {
  const target = path.posix.resolve(base || ".", String(name || ""));
  if (!target.startsWith("/") && target.includes("..")) throw serviceError("远端路径不安全");
  return target;
}

function entryFromSftp(item) {
  const attrs = item.attrs || {};
  const mode = Number(attrs.mode || 0);
  return {
    name: item.filename,
    path: item.longname || "",
    size: Number(attrs.size || 0),
    mode,
    permissions: (mode & 0o777).toString(8).padStart(3, "0"),
    modifiedAt: attrs.mtime ? new Date(Number(attrs.mtime) * 1000).toISOString() : "",
    type: (mode & 0o170000) === 0o040000 ? "directory" : (mode & 0o170000) === 0o120000 ? "symlink" : "file"
  };
}

async function readJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) throw serviceError(`配置文件格式损坏：${filePath}`, 500);
    throw error;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

function sessionSummary(session) {
  return {
    id: session.id,
    profileId: session.profile.id,
    name: session.profile.name,
    host: session.profile.host,
    port: session.profile.port,
    username: session.profile.username,
    group: session.profile.group,
    color: session.profile.color,
    status: session.status,
    startedAt: session.startedAt,
    connectedAt: session.connectedAt || "",
    closedAt: session.closedAt || "",
    closeReason: session.closeReason || "",
    error: session.error || "",
    cols: session.cols,
    rows: session.rows,
    processName: session.shellTitle || ""
  };
}

export function createSshClientService({
  configDir = process.env.DEVICE_OPERATE_CONFIG_DIR || path.join(os.homedir(), ".config", "device-operate"),
  homeDir = os.homedir(),
  sshService
} = {}) {
  const statePath = path.join(configDir, "ssh-client.json");
  const knownHostsPath = path.join(configDir, "ssh-known-hosts.json");
  const logDir = path.join(configDir, "ssh-session-logs");
  const sessions = new Map();
  const runningForwards = new Map();

  async function readState() {
    const raw = await readJson(statePath, {});
    let migrated = false;
    const profiles = (Array.isArray(raw.profiles) ? raw.profiles.slice(0, MAX_PROFILES) : []).map((profile) => {
      if (profile.source === "openssh" && profile.authMethod === "agent" && !profile.privateKeyPath) {
        migrated = true;
        return { ...profile, authMethod: "auto", updatedAt: new Date().toISOString() };
      }
      return profile;
    });
    const state = {
      version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : 2,
      profiles,
      snippets: Array.isArray(raw.snippets) ? raw.snippets : DEFAULT_SNIPPETS,
      forwards: Array.isArray(raw.forwards) ? raw.forwards : [],
      history: Array.isArray(raw.history) ? raw.history.slice(0, 100) : [],
      preferences: raw.preferences && typeof raw.preferences === "object" ? raw.preferences : {}
    };
    if (migrated) await writeJson(statePath, state);
    return state;
  }

  async function writeState(state) {
    await writeJson(statePath, state);
    return state;
  }

  async function readKnownHosts() {
    const raw = await readJson(knownHostsPath, { version: 1, hosts: {} });
    return raw?.hosts && typeof raw.hosts === "object" ? raw.hosts : {};
  }

  async function saveKnownHost(host, port, fingerprint) {
    const known = await readKnownHosts();
    const key = `${host.toLowerCase()}:${port}`;
    known[key] = { host, port, fingerprint, trustedAt: new Date().toISOString() };
    await writeJson(knownHostsPath, { version: 1, hosts: known });
  }

  function emit(session, event, data) {
    const payload = { at: new Date().toISOString(), ...(data || {}) };
    session.events.push({ event, data: payload });
    session.bufferBytes += Buffer.byteLength(JSON.stringify(payload));
    while (session.bufferBytes > MAX_BUFFER_BYTES && session.events.length > 1) {
      const removed = session.events.shift();
      session.bufferBytes -= Buffer.byteLength(JSON.stringify(removed.data));
    }
    for (const listener of session.listeners) {
      try {
        listener.send(event, payload);
      } catch {
        session.listeners.delete(listener);
      }
    }
  }

  function sessionOrThrow(id) {
    const session = sessions.get(String(id || ""));
    if (!session) throw serviceError("SSH 会话不存在或已结束", 404);
    return session;
  }

  function requireConnected(session) {
    if (session.status !== "connected" || !session.client) throw serviceError("SSH 会话尚未连接", 409);
    return session;
  }

  function attachSession(id, listener) {
    const session = sessionOrThrow(id);
    for (const item of session.events) listener.send(item.event, item.data);
    session.events = [];
    session.bufferBytes = 0;
    session.listeners.add(listener);
    emit(session, "attached", { session: sessionSummary(session) });
    return () => session.listeners.delete(listener);
  }

  async function readPrivateKey(filePath, { required = false } = {}) {
    const keyPath = expandHome(filePath, homeDir);
    try {
      return await fs.readFile(keyPath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT" && !required) return "";
      if (error.code === "ENOENT") throw serviceError(`找不到私钥文件：${keyPath}`, 404);
      throw serviceError(`读取私钥失败：${error.message}`, 500);
    }
  }

  async function agentAvailable(socketPath) {
    if (!socketPath) return false;
    return new Promise((resolve) => {
      let settled = false;
      let socket;
      const done = (available) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { socket?.destroy(); } catch {}
        resolve(available);
      };
      const timer = setTimeout(() => done(false), 500);
      timer.unref?.();
      try {
        socket = net.createConnection(socketPath);
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
        socket.once("close", () => done(false));
      } catch {
        done(false);
      }
    });
  }

  async function waitForAuthPrompt(session, name, instructions, prompts) {
    const promptId = crypto.randomUUID();
    const questions = prompts.map((prompt, index) => ({
      index,
      prompt: cleanOneLine(prompt.prompt, 512),
      echo: Boolean(prompt.echo)
    }));
    emit(session, "auth-prompt", { promptId, name: cleanOneLine(name, 200), instructions: cleanText(instructions, 2000), questions });
    return new Promise((resolve, reject) => {
      session.pendingPrompt = { promptId, resolve, reject };
    });
  }

  function answerAuthPrompt(id, promptId, answers) {
    const session = sessionOrThrow(id);
    if (!session.pendingPrompt || session.pendingPrompt.promptId !== promptId) {
      throw serviceError("认证提示已失效", 409);
    }
    const values = Array.isArray(answers) ? answers.map((item) => String(item ?? "")) : [];
    const pending = session.pendingPrompt;
    session.pendingPrompt = null;
    pending.resolve(values);
    return { accepted: true };
  }

  function connectionConfig(profile, credentials, session) {
    const config = {
      host: profile.host,
      port: profile.port,
      username: profile.username || process.env.USER,
      readyTimeout: 25_000,
      keepaliveInterval: profile.keepaliveSeconds ? profile.keepaliveSeconds * 1000 : 0,
      keepaliveCountMax: 3,
      hostHash: "sha256",
      hostVerifier: (digest, callback) => verifyHost(digest, callback, session, profile)
    };
    config.tryKeyboard = true;
    return config;
  }

  async function verifyHost(digest, callback, session, profile) {
    const fingerprint = fingerprintFromDigestHex(digest);
    session.hostFingerprint = fingerprint;
    try {
      const known = await readKnownHosts();
      const key = `${profile.host.toLowerCase()}:${profile.port}`;
      const entry = known[key];
      if (entry?.fingerprint === fingerprint) {
        callback(true);
        return;
      }
      if (entry && entry.fingerprint !== fingerprint) {
        session.error = "服务器主机密钥与已保存记录不一致";
        emit(session, "host-key-changed", {
          expected: entry.fingerprint,
          actual: fingerprint,
          host: profile.host,
          port: profile.port
        });
        callback(false);
        return;
      }
      const requestId = crypto.randomUUID();
      session.pendingHostKey = { requestId, fingerprint, callback, profile };
      emit(session, "host-key", {
        requestId,
        host: profile.host,
        port: profile.port,
        fingerprint
      });
    } catch (error) {
      emit(session, "error", { message: `无法验证主机密钥：${error.message}` });
      callback(false);
    }
  }

  async function trustHostKey(id, requestId, trusted) {
    const session = sessionOrThrow(id);
    const pending = session.pendingHostKey;
    if (!pending || pending.requestId !== requestId) throw serviceError("主机密钥确认已失效", 409);
    session.pendingHostKey = null;
    if (!trusted) {
      pending.callback(false);
      return { trusted: false };
    }
    await saveKnownHost(pending.profile.host, pending.profile.port, pending.fingerprint);
    pending.callback(true);
    return { trusted: true, fingerprint: pending.fingerprint };
  }

  async function buildAuth(profile, credentials, session) {
    const username = profile.username || process.env.USER;
    const attempts = [{ type: "none", username }];
    const passphrase = credentials.passphrase ? String(credentials.passphrase) : undefined;
    const addKeyAttempt = (privateKey) => {
      if (privateKey) attempts.push({ type: "publickey", username, key: privateKey, ...(passphrase ? { passphrase } : {}) });
    };

    if (credentials.privateKey) addKeyAttempt(cleanText(credentials.privateKey, 256 * 1024));
    if (profile.authMethod === "key") {
      const key = credentials.privateKey ? "" : await readPrivateKey(profile.privateKeyPath, { required: true });
      addKeyAttempt(key);
      if (!attempts.some((attempt) => attempt.type === "publickey")) throw serviceError("该主机使用密钥认证，但尚未选择私钥文件");
    } else if (profile.authMethod === "auto") {
      if (profile.privateKeyPath) {
        addKeyAttempt(await readPrivateKey(profile.privateKeyPath));
      } else if (!credentials.privateKey) {
        // Match OpenSSH's default identity lookup when no IdentityFile is set.
        for (const name of DEFAULT_IDENTITY_NAMES) {
          const key = await readPrivateKey(path.join(homeDir, ".ssh", name));
          if (key) addKeyAttempt(key);
        }
      }
      if (credentials.password) attempts.push({ type: "password", username, password: String(credentials.password) });
      const agentSocket = process.env.SSH_AUTH_SOCK;
      if (await agentAvailable(agentSocket)) attempts.push({ type: "agent", username, agent: agentSocket });
    } else if (profile.authMethod === "agent") {
      const agentSocket = process.env.SSH_AUTH_SOCK;
      if (!(await agentAvailable(agentSocket))) {
        throw serviceError("SSH Agent 不可用。请在主机设置中选择私钥文件，或先启动 SSH Agent", 409);
      }
      attempts.push({ type: "agent", username, agent: agentSocket });
    } else if (profile.authMethod === "password") {
      if (!credentials.password) throw serviceError("请输入登录密码");
      attempts.push({ type: "password", username, password: String(credentials.password) });
    }

    // keyboard-interactive is handled by the Client event in makeClient().
    attempts.push("keyboard-interactive");
    return { authHandler: attempts, tryKeyboard: true };
  }

  function makeClient(session) {
    const client = new Client();
    client.on("keyboard-interactive", async (_name, instructions, _lang, prompts, finish) => {
      try {
        const answers = await waitForAuthPrompt(session, _name, instructions, prompts);
        finish(answers);
      } catch (error) {
        finish([]);
        client.end();
        if (error?.message) emit(session, "error", { message: error.message });
      }
    });
    return client;
  }

  function connectClient(client, config) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        client.end();
        reject(serviceError("连接 SSH 服务器超时", 504));
      }, 35_000);
      timeout.unref?.();
      client.once("ready", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      });
      client.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(serviceError(`SSH 连接失败：${error.message}`, 502));
      });
      try {
        client.connect(config);
      } catch (error) {
        settled = true;
        clearTimeout(timeout);
        reject(serviceError(`SSH 连接失败：${error.message}`, 502));
      }
    });
  }

  async function openJumpConnection(profile, credentials, session, visited = new Set()) {
    if (!profile.jumpProfileId) return null;
    if (visited.has(profile.id)) throw serviceError("跳板机配置存在循环引用");
    visited.add(profile.id);
    const state = await readState();
    const jumpProfile = state.profiles.find((item) => item.id === profile.jumpProfileId);
    if (!jumpProfile) throw serviceError("找不到跳板机配置", 404);
    const jumpClient = makeClient(session);
    const jumpAuth = await buildAuth(jumpProfile, credentials.jump || credentials, session);
    const jumpConfig = { ...connectionConfig(jumpProfile, credentials, session), ...jumpAuth };
    await connectClient(jumpClient, jumpConfig);
    emit(session, "jump-ready", { host: jumpProfile.host, username: jumpProfile.username });
    return { client: jumpClient, profile: jumpProfile };
  }

  async function openSession(session) {
    try {
      const profile = session.profile;
      session.status = "authenticating";
      emit(session, "status", { status: session.status, message: "正在验证主机密钥并登录" });
      let jump = null;
      if (profile.jumpProfileId) {
        jump = await openJumpConnection(profile, session.credentials, session);
        session.jumpClient = jump.client;
      }
      const client = makeClient(session);
      const auth = await buildAuth(profile, session.credentials, session);
      const config = { ...connectionConfig(profile, session.credentials, session), ...auth };
      if (jump) {
        config.sock = await new Promise((resolve, reject) => {
          jump.client.forwardOut("127.0.0.1", 0, profile.host, profile.port, (error, stream) => error ? reject(error) : resolve(stream));
        });
      }
      session.client = client;
      client.on("tcp connection", (info, accept, reject) => handleRemoteConnection(session, info, accept, reject));
      client.on("close", () => finishSession(session.id, "连接已断开"));
      client.on("error", (error) => {
        session.error = error.message;
        emit(session, "error", { message: error.message });
      });
      await connectClient(client, config);
      session.status = "connected";
      session.connectedAt = new Date().toISOString();
      emit(session, "ready", {
        session: sessionSummary(session),
        fingerprint: session.hostFingerprint || ""
      });
      const shell = await new Promise((resolve, reject) => {
        client.shell({ term: profile.terminalType, cols: session.cols, rows: session.rows }, (error, stream) => error ? reject(error) : resolve(stream));
      });
      session.shell = shell;
      shell.on("data", (chunk) => {
        emit(session, "data", { encoding: "base64", data: Buffer.from(chunk).toString("base64") });
        if (session.logStream) session.logStream.write(chunk);
      });
      shell.stderr?.on("data", (chunk) => emit(session, "stderr", { encoding: "base64", data: Buffer.from(chunk).toString("base64") }));
      shell.on("close", () => finishSession(session.id, "Shell 已退出"));
      if (profile.startupCommand) {
        setTimeout(() => {
          if (session.status === "connected" && session.shell) session.shell.write(`${profile.startupCommand}\r`);
        }, 350);
      }
      await recordConnected(session);
    } catch (error) {
      session.error = error.message;
      session.status = "error";
      emit(session, "error", { message: error.message, status: error.status || 500 });
      emit(session, "close", { reason: error.message });
      session.client?.end();
      session.jumpClient?.end();
    }
  }

  async function recordConnected(session) {
    const state = await readState();
    const index = state.profiles.findIndex((item) => item.id === session.profile.id);
    if (index >= 0) {
      state.profiles[index] = { ...state.profiles[index], lastConnectedAt: session.connectedAt, updatedAt: new Date().toISOString() };
    }
    state.history.unshift({
      id: crypto.randomUUID(),
      profileId: session.profile.id,
      name: session.profile.name,
      host: session.profile.host,
      port: session.profile.port,
      username: session.profile.username,
      connectedAt: session.connectedAt,
      closedAt: "",
      status: "connected"
    });
    state.history = state.history.slice(0, 100);
    await writeState(state);
  }

  async function recordDisconnected(session, reason) {
    try {
      const state = await readState();
      const entry = state.history.find((item) => item.profileId === session.profile.id && item.connectedAt === session.connectedAt && !item.closedAt);
      if (entry) {
        entry.closedAt = new Date().toISOString();
        entry.status = "closed";
        entry.reason = cleanOneLine(reason, 200);
      }
      await writeState(state);
    } catch {
      // Session teardown must not be blocked by history persistence.
    }
  }

  function finishSession(id, reason = "会话已关闭") {
    const session = sessions.get(id);
    if (!session || session.finished) return;
    session.finished = true;
    session.status = "closed";
    session.closedAt = new Date().toISOString();
    session.closeReason = reason;
    for (const forward of session.forwards || []) stopForwardRuntime(forward).catch(() => {});
    session.forwards?.clear();
    session.logStream?.end();
    session.logStream = null;
    emit(session, "close", { reason, session: sessionSummary(session) });
    for (const listener of session.listeners) {
      setTimeout(() => listener.close?.(), 60);
    }
    session.listeners.clear();
    recordDisconnected(session, reason).catch(() => {});
    setTimeout(() => {
      sessions.delete(id);
    }, 5 * 60_000).unref?.();
  }

  async function startSession(input = {}) {
    const state = await readState();
    const profile = state.profiles.find((item) => item.id === input.profileId);
    if (!profile) throw serviceError("主机不存在", 404);
    const session = {
      id: crypto.randomUUID(),
      profile,
      credentials: {
        password: String(input.password || ""),
        passphrase: String(input.passphrase || ""),
        privateKey: String(input.privateKey || ""),
        jump: input.jumpCredentials || null
      },
      status: "connecting",
      startedAt: new Date().toISOString(),
      connectedAt: "",
      cols: Math.max(20, Math.min(400, Number(input.cols) || 120)),
      rows: Math.max(5, Math.min(200, Number(input.rows) || 32)),
      listeners: new Set(),
      events: [],
      bufferBytes: 0,
      forwards: new Map(),
      logStream: null
    };
    if (profile.sessionLog) {
      await fs.mkdir(logDir, { recursive: true });
      const safeName = `${profile.name}-${profile.host}`.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      session.logStream = (await import("node:fs")).createWriteStream(path.join(logDir, `${stamp}-${safeName}.log`), { mode: 0o600 });
    }
    sessions.set(session.id, session);
    openSession(session).catch((error) => {
      session.error = error.message;
      emit(session, "error", { message: error.message });
      finishSession(session.id, error.message);
    });
    return sessionSummary(session);
  }

  function sendInput(id, data) {
    const session = requireConnected(sessionOrThrow(id));
    const text = String(data ?? "");
    if (Buffer.byteLength(text) > 256 * 1024) throw serviceError("单次终端输入过大", 413);
    session.shell.write(text);
    return { written: Buffer.byteLength(text) };
  }

  function resizeSession(id, cols, rows) {
    const session = requireConnected(sessionOrThrow(id));
    session.cols = Math.max(20, Math.min(400, Number(cols) || session.cols));
    session.rows = Math.max(5, Math.min(200, Number(rows) || session.rows));
    session.shell.setWindow(session.rows, session.cols, 0, 0);
    return { cols: session.cols, rows: session.rows };
  }

  function closeSession(id, reason = "用户关闭会话") {
    const session = sessionOrThrow(id);
    if (!session.finished) {
      emit(session, "status", { status: "closing", message: reason });
      try { session.shell?.end(); } catch {}
      try { session.client?.end(); } catch {}
      try { session.jumpClient?.end(); } catch {}
      finishSession(id, reason);
    }
    return { closed: true };
  }

  async function getSftp(session) {
    requireConnected(session);
    if (session.sftp) return session.sftp;
    session.sftp = await new Promise((resolve, reject) => {
      session.client.sftp((error, sftp) => error ? reject(serviceError(`SFTP 不可用：${error.message}`, 502)) : resolve(sftp));
    });
    return session.sftp;
  }

  async function listRemote(id, remotePath = ".") {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    const target = remotePath || ".";
    const entries = await new Promise((resolve, reject) => {
      sftp.readdir(target, (error, list) => error ? reject(serviceError(`读取目录失败：${error.message}`, 502)) : resolve(list));
    });
    return {
      path: target,
      entries: entries
        .map(entryFromSftp)
        .sort((left, right) => left.type === right.type ? left.name.localeCompare(right.name) : left.type === "directory" ? -1 : 1)
    };
  }

  async function statRemote(session, remotePath) {
    const sftp = await getSftp(session);
    return new Promise((resolve, reject) => {
      sftp.stat(remotePath, (error, stat) => error ? reject(serviceError(`读取文件信息失败：${error.message}`, 502)) : resolve(stat));
    });
  }

  async function lstatRemote(session, remotePath) {
    const sftp = await getSftp(session);
    return new Promise((resolve, reject) => {
      sftp.lstat(remotePath, (error, stat) => error ? reject(serviceError(`读取文件信息失败：${error.message}`, 502)) : resolve(stat));
    });
  }

  async function readRemoteText(id, remotePath) {
    const session = sessionOrThrow(id);
    const stat = await statRemote(session, remotePath);
    if (Number(stat.size) > MAX_TEXT_FILE_BYTES) throw serviceError("文件超过 1 MiB，请下载后编辑", 413);
    const sftp = await getSftp(session);
    const content = await new Promise((resolve, reject) => {
      sftp.readFile(remotePath, (error, data) => error ? reject(serviceError(`读取文件失败：${error.message}`, 502)) : resolve(data));
    });
    return {
      path: remotePath,
      content: content.toString("utf8"),
      size: content.length,
      mode: Number(stat.mode || 0),
      modifiedAt: stat.mtime ? new Date(Number(stat.mtime) * 1000).toISOString() : ""
    };
  }

  async function writeRemoteText(id, remotePath, content) {
    const session = sessionOrThrow(id);
    const data = Buffer.from(String(content ?? ""), "utf8");
    if (data.length > MAX_TEXT_FILE_BYTES) throw serviceError("文件超过 1 MiB，无法在应用内保存", 413);
    const sftp = await getSftp(session);
    await new Promise((resolve, reject) => {
      sftp.writeFile(remotePath, data, (error) => error ? reject(serviceError(`保存文件失败：${error.message}`, 502)) : resolve());
    });
    return readRemoteText(id, remotePath);
  }

  async function makeDirectory(id, remotePath) {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    await new Promise((resolve, reject) => {
      sftp.mkdir(remotePath, (error) => error ? reject(serviceError(`创建目录失败：${error.message}`, 502)) : resolve());
    });
    return { path: remotePath };
  }

  async function renameRemote(id, fromPath, toPath) {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    await new Promise((resolve, reject) => {
      sftp.rename(fromPath, toPath, (error) => error ? reject(serviceError(`重命名失败：${error.message}`, 502)) : resolve());
    });
    return { fromPath, toPath };
  }

  async function chmodRemote(id, remotePath, mode) {
    const parsed = Number.parseInt(String(mode || "644"), 8);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0o7777) throw serviceError("文件权限格式不正确");
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    await new Promise((resolve, reject) => {
      sftp.chmod(remotePath, parsed, (error) => error ? reject(serviceError(`修改权限失败：${error.message}`, 502)) : resolve());
    });
    return { path: remotePath, mode: parsed.toString(8) };
  }

  async function removeRemote(id, remotePath, recursive = false) {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    const removeTree = async (target) => {
      // lstat is essential here: stat() follows symlinks and could otherwise
      // recurse into and delete a directory outside the link being removed.
      const stat = await lstatRemote(session, target);
      if ((Number(stat.mode) & 0o170000) !== 0o040000) {
        await new Promise((resolve, reject) => sftp.unlink(target, (error) => error ? reject(serviceError(`删除失败：${error.message}`, 502)) : resolve()));
        return;
      }
      const entries = await new Promise((resolve, reject) => sftp.readdir(target, (error, list) => error ? reject(error) : resolve(list)));
      for (const entry of entries) await removeTree(path.posix.join(target, entry.filename));
      await new Promise((resolve, reject) => sftp.rmdir(target, (error) => error ? reject(serviceError(`删除目录失败：${error.message}`, 502)) : resolve()));
    };
    const stat = await lstatRemote(session, remotePath);
    const directory = (Number(stat.mode) & 0o170000) === 0o040000;
    if (directory && !recursive) throw serviceError("目录删除需要明确选择递归删除", 409);
    if (directory) await removeTree(remotePath);
    else await new Promise((resolve, reject) => sftp.unlink(remotePath, (error) => error ? reject(serviceError(`删除失败：${error.message}`, 502)) : resolve()));
    return { path: remotePath, deleted: true };
  }

  async function openDownload(id, remotePath) {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    const stat = await statRemote(session, remotePath);
    if ((Number(stat.mode) & 0o170000) === 0o040000) throw serviceError("不能直接下载目录", 400);
    return { stream: sftp.createReadStream(remotePath), size: Number(stat.size || 0), name: path.posix.basename(remotePath) };
  }

  async function uploadRemote(id, remotePath, buffer) {
    const session = sessionOrThrow(id);
    const sftp = await getSftp(session);
    if (!Buffer.isBuffer(buffer)) throw serviceError("上传内容为空", 400);
    if (buffer.length > 250 * 1024 * 1024) throw serviceError("单个文件不能超过 250 MiB", 413);
    await new Promise((resolve, reject) => {
      sftp.writeFile(remotePath, buffer, (error) => error ? reject(serviceError(`上传失败：${error.message}`, 502)) : resolve());
    });
    return { path: remotePath, size: buffer.length };
  }

  async function execRemote(id, command, timeoutMs = 15_000) {
    const session = requireConnected(sessionOrThrow(id));
    const source = cleanText(command, 16_000);
    if (!source) throw serviceError("命令不能为空");
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(serviceError("远端命令执行超时", 504));
      }, Math.max(1000, Math.min(120_000, Number(timeoutMs) || 15_000)));
      session.client.exec(source, (error, stream) => {
        if (error) {
          clearTimeout(timer);
          settled = true;
          reject(serviceError(`远端命令启动失败：${error.message}`, 502));
          return;
        }
        stream.on("data", (chunk) => { stdout += chunk.toString("utf8"); if (stdout.length > 512 * 1024) stdout = stdout.slice(0, 512 * 1024); });
        stream.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); if (stderr.length > 256 * 1024) stderr = stderr.slice(0, 256 * 1024); });
        stream.on("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ command: source, code, stdout, stderr });
        });
      });
    });
  }

  function socksReply(socket, code = 0) {
    socket.write(Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
  }

  function handleSocks(session, socket) {
    let phase = "greeting";
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === "greeting") {
        if (buffer.length < 2) return;
        const methods = buffer[1];
        if (buffer.length < 2 + methods) return;
        const accepted = [...buffer.subarray(2, 2 + methods)].includes(0);
        buffer = buffer.subarray(2 + methods);
        if (!accepted) return socket.end(Buffer.from([0x05, 0xff]));
        socket.write(Buffer.from([0x05, 0x00]));
        phase = "request";
      }
      if (phase !== "request" || buffer.length < 7) return;
      const cmd = buffer[1];
      const atyp = buffer[3];
      let offset = 4;
      let targetHost = "";
      if (atyp === 0x01) {
        if (buffer.length < offset + 4 + 2) return;
        targetHost = [...buffer.subarray(offset, offset + 4)].join(".");
        offset += 4;
      } else if (atyp === 0x03) {
        const length = buffer[offset];
        if (buffer.length < offset + 1 + length + 2) return;
        targetHost = buffer.subarray(offset + 1, offset + 1 + length).toString("utf8");
        offset += 1 + length;
      } else if (atyp === 0x04) {
        if (buffer.length < offset + 16 + 2) return;
        const parts = [];
        for (let index = 0; index < 16; index += 2) parts.push(buffer.readUInt16BE(offset + index).toString(16));
        targetHost = parts.join(":");
        offset += 16;
      } else {
        return socket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
      }
      const targetPort = buffer.readUInt16BE(offset);
      if (cmd !== 0x01) return socket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
      phase = "stream";
      session.client.forwardOut("127.0.0.1", 0, targetHost, targetPort, (error, stream) => {
        if (error) return socket.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        socksReply(socket, 0);
        socket.pipe(stream).pipe(socket);
      });
    });
  }

  async function startForwardRuntime(session, rule) {
    if (runningForwards.has(rule.id)) return runningForwards.get(rule.id);
    const runtime = { id: rule.id, sessionId: session.id, rule, server: null, cleanup: null, assignedPort: null, startedAt: new Date().toISOString() };
    if (rule.type === "local" || rule.type === "dynamic") {
      const server = net.createServer((socket) => {
        if (rule.type === "dynamic") return handleSocks(session, socket);
        session.client.forwardOut(socket.remoteAddress || "127.0.0.1", socket.remotePort || 0, rule.remoteHost, rule.remotePort, (error, stream) => {
          if (error) return socket.destroy();
          socket.pipe(stream).pipe(socket);
        });
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(rule.listenPort, rule.listenHost, () => {
          server.off("error", reject);
          resolve();
        });
      });
      runtime.server = server;
    } else {
      await new Promise((resolve, reject) => {
        session.client.forwardIn(rule.listenHost, rule.listenPort, (error, assignedPort) => {
          if (error) reject(serviceError(`远端转发失败：${error.message}`, 502));
          else {
            runtime.assignedPort = assignedPort;
            resolve();
          }
        });
      });
      runtime.cleanup = () => new Promise((resolve) => session.client.unforwardIn(rule.listenHost, runtime.assignedPort || rule.listenPort, resolve));
    }
    runningForwards.set(rule.id, runtime);
    session.forwards.set(rule.id, runtime);
    return runtime;
  }

  function handleRemoteConnection(session, info, accept) {
    for (const runtime of runningForwards.values()) {
      if (runtime.sessionId !== session.id || runtime.rule.type !== "remote") continue;
      if (Number(info.destPort) !== Number(runtime.assignedPort || runtime.rule.listenPort)) continue;
      const stream = accept();
      const target = net.createConnection(runtime.rule.remotePort, runtime.rule.remoteHost);
      target.once("error", () => stream.end());
      stream.pipe(target).pipe(stream);
      return;
    }
    // No configured rule owns this incoming channel.
  }

  async function stopForwardRuntime(runtime) {
    if (!runtime) return;
    if (runtime.server) {
      await new Promise((resolve) => runtime.server.close(() => resolve())).catch(() => {});
    }
    if (runtime.cleanup) await runtime.cleanup().catch(() => {});
    runtime.session?.forwards?.delete(runtime.id);
    runningForwards.delete(runtime.id);
  }

  async function startForward(forwardId, sessionId) {
    const state = await readState();
    const rule = state.forwards.find((item) => item.id === forwardId);
    if (!rule) throw serviceError("端口转发规则不存在", 404);
    const session = requireConnected(sessionOrThrow(sessionId));
    if (rule.profileId !== session.profile.id) throw serviceError("转发规则与当前 SSH 会话的主机不一致", 400);
    const runtime = await startForwardRuntime(session, rule);
    runtime.session = session;
    return {
      id: runtime.id,
      sessionId: runtime.sessionId,
      type: rule.type,
      listenHost: rule.listenHost,
      listenPort: rule.listenPort,
      assignedPort: runtime.assignedPort,
      startedAt: runtime.startedAt
    };
  }

  async function stopForward(forwardId) {
    const runtime = runningForwards.get(forwardId);
    if (!runtime) return { stopped: false };
    await stopForwardRuntime(runtime);
    return { stopped: true };
  }

  async function repairOpenSshJumps(state) {
    if (!sshService) return state;
    const sshState = await sshService.getState();
    const linked = linkOpenSshProxyJumps(state.profiles, sshState.config?.hosts || []);
    return { ...state, profiles: linked.profiles, version: 2 };
  }

  async function getState() {
    let state = await readState();
    if (state.version < 2 && sshService) {
      state = await repairOpenSshJumps(state);
      await writeState(state);
    }
    const known = await readKnownHosts();
    return {
      ...state,
      sessions: [...sessions.values()].filter((item) => !item.finished).map(sessionSummary),
      forwards: state.forwards.map((rule) => {
        const runtime = runningForwards.get(rule.id);
        return {
          ...rule,
          running: Boolean(runtime),
          sessionId: runtime?.sessionId || "",
          assignedPort: runtime?.assignedPort ?? null
        };
      }),
      knownHostCount: Object.keys(known).length,
      dataPath: statePath,
      logDirectory: logDir
    };
  }

  async function createProfile(input) {
    const state = await readState();
    if (state.profiles.length >= MAX_PROFILES) throw serviceError("主机数量已达上限", 409);
    const profile = normalizeProfile(input);
    if (state.profiles.some((item) => item.id === profile.id)) profile.id = crypto.randomUUID();
    state.profiles.push(profile);
    await writeState(state);
    return profile;
  }

  async function updateProfile(id, input) {
    const state = await readState();
    const index = state.profiles.findIndex((item) => item.id === id);
    if (index < 0) throw serviceError("主机不存在", 404);
    state.profiles[index] = normalizeProfile({ ...input, id }, state.profiles[index]);
    await writeState(state);
    return state.profiles[index];
  }

  async function deleteProfile(id) {
    const state = await readState();
    const index = state.profiles.findIndex((item) => item.id === id);
    if (index < 0) throw serviceError("主机不存在", 404);
    const removed = state.profiles.splice(index, 1)[0];
    state.forwards = state.forwards.filter((item) => item.profileId !== id);
    state.profiles.forEach((profile) => {
      if (profile.jumpProfileId === id) profile.jumpProfileId = "";
    });
    await writeState(state);
    return { deleted: removed.id };
  }

  async function importOpenSshHosts() {
    if (!sshService) throw serviceError("SSH 配置服务不可用", 503);
    const current = await sshService.getState();
    const state = await readState();
    let imported = 0;
    for (const host of current.config.hosts || []) {
      const profile = profileToOpenSsh(host);
      if (!profile) continue;
      if (state.profiles.some((item) => item.source === "openssh" && item.sourceHost === profile.sourceHost)) continue;
      state.profiles.push(profile);
      imported += 1;
    }
    state.profiles = linkOpenSshProxyJumps(state.profiles, current.config.hosts || []).profiles;
    state.version = 2;
    await writeState(state);
    return { imported, profiles: state.profiles };
  }

  async function saveSnippet(input) {
    const state = await readState();
    const index = input.id ? state.snippets.findIndex((item) => item.id === input.id) : -1;
    if (index >= 0) state.snippets[index] = normalizeSnippet(input, state.snippets[index]);
    else state.snippets.push(normalizeSnippet(input));
    await writeState(state);
    return index >= 0 ? state.snippets[index] : state.snippets.at(-1);
  }

  async function deleteSnippet(id) {
    const state = await readState();
    state.snippets = state.snippets.filter((item) => item.id !== id);
    await writeState(state);
    return { deleted: true };
  }

  async function saveForward(input) {
    const state = await readState();
    const index = input.id ? state.forwards.findIndex((item) => item.id === input.id) : -1;
    if (index >= 0) state.forwards[index] = normalizeForward(input, state.forwards[index]);
    else state.forwards.push(normalizeForward(input));
    await writeState(state);
    return index >= 0 ? state.forwards[index] : state.forwards.at(-1);
  }

  async function deleteForward(id) {
    await stopForward(id);
    const state = await readState();
    state.forwards = state.forwards.filter((item) => item.id !== id);
    await writeState(state);
    return { deleted: true };
  }

  async function forgetKnownHost(host, port) {
    const known = await readKnownHosts();
    delete known[`${String(host).toLowerCase()}:${Number(port)}`];
    await writeJson(knownHostsPath, { version: 1, hosts: known });
    return { forgotten: true };
  }

  function dispose() {
    for (const runtime of runningForwards.values()) stopForwardRuntime(runtime).catch(() => {});
    for (const session of sessions.values()) {
      try { session.shell?.end(); } catch {}
      try { session.client?.end(); } catch {}
      try { session.jumpClient?.end(); } catch {}
      session.logStream?.end();
    }
    sessions.clear();
    runningForwards.clear();
  }

  return {
    getState,
    startSession,
    attachSession,
    sendInput,
    resizeSession,
    closeSession,
    answerAuthPrompt,
    trustHostKey,
    listRemote,
    readRemoteText,
    writeRemoteText,
    makeDirectory,
    renameRemote,
    chmodRemote,
    removeRemote,
    openDownload,
    uploadRemote,
    execRemote,
    startForward,
    stopForward,
    createProfile,
    updateProfile,
    deleteProfile,
    importOpenSshHosts,
    saveSnippet,
    deleteSnippet,
    saveForward,
    deleteForward,
    forgetKnownHost,
    dispose
  };
}

export {
  DEFAULT_IDENTITY_NAMES,
  DEFAULT_SNIPPETS,
  fingerprintFromDigestHex,
  normalizeForward,
  normalizeProfile,
  normalizeSnippet,
  linkOpenSshProxyJumps,
  profileToOpenSsh,
  proxyJumpAlias,
  safeRemotePath
};
