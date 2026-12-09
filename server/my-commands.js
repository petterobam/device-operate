// Local command memory for the “我的命令” workbench.
//
// The app keeps a small, user-owned index of executed commands. Imported shell
// history is useful for cold start, while the generated zsh integration records
// the two attributes that matter most for reuse: the command and its cwd.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const STATE_VERSION = 1;
const MAX_COMMANDS = 60_000;
const MAX_SAVED_COMMANDS_PER_GROUP = 200;
const MAX_GROUPS = 80;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const GROUP_COLORS = ["#e56a45", "#277d68", "#4977a8", "#a16b37", "#8a557f", "#6c7337"];
const TRIVIAL_COMMANDS = new Set(["cd", "pwd", "clear", "exit", "logout", "history", "fc", "jobs", "fg", "bg"]);

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cleanOneLine(value, max = 500) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

function cleanCommand(value, max = 8192) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function normalizeTags(value) {
  const tags = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(tags.map((item) => cleanOneLine(item, 28)).filter(Boolean))].slice(0, 12);
}

function expandHome(value, homeDir) {
  const text = String(value || "").trim();
  if (text === "~") return homeDir;
  if (text.startsWith("~/")) return path.join(homeDir, text.slice(2));
  return text;
}

function normalizeCwd(value, homeDir) {
  const expanded = expandHome(value, homeDir);
  if (!expanded) return "";
  if (!path.isAbsolute(expanded)) throw serviceError("目录必须是绝对路径或以 ~ 开头");
  return path.normalize(expanded);
}

function normalizeId(value) {
  return SAFE_ID.test(String(value || "")) ? String(value) : crypto.randomUUID();
}

function commandFingerprint(source, command, cwd, timestamp) {
  return crypto.createHash("sha256").update(`${source}\0${command}\0${cwd}\0${timestamp}`).digest("hex").slice(0, 24);
}

function isTrivialCommand(command) {
  const text = String(command || "").trim();
  if (!text) return true;
  if (text.startsWith("#")) return true;
  const first = text.split(/\s+/)[0];
  if (TRIVIAL_COMMANDS.has(first)) return !/[;&|]/.test(text);
  return false;
}

function timestampFromSeconds(value, fallback = Date.now()) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return new Date(fallback).toISOString();
  return new Date(seconds * 1000).toISOString();
}

export function parseZshHistory(content, { fallbackTime = Date.now() } = {}) {
  const lines = String(content || "").split(/\r?\n/);
  const records = [];
  let pending = null;

  function flush() {
    if (!pending) return;
    const command = cleanCommand(pending.command);
    if (command) records.push({ command, timestamp: pending.timestamp });
    pending = null;
  }

  for (const line of lines) {
    const extended = line.match(/^: (\d+):(\d+);(.*)$/);
    if (extended) {
      flush();
      pending = { timestamp: timestampFromSeconds(extended[1], fallbackTime), command: extended[3] };
      continue;
    }
    if (pending) {
      pending.command += `\n${line}`;
      if (!line.endsWith("\\")) flush();
      continue;
    }
    if (line.trim()) records.push({ command: cleanCommand(line), timestamp: new Date(fallbackTime - (lines.length - records.length) * 60_000).toISOString() });
  }
  flush();
  return records;
}

export function parseBashHistory(content, { fallbackTime = Date.now() } = {}) {
  const lines = String(content || "").split(/\r?\n/).filter((line) => line.trim());
  return lines.map((command, index) => ({
    command: cleanCommand(command),
    timestamp: new Date(fallbackTime - (lines.length - index) * 60_000).toISOString()
  }));
}

export function parseFishHistory(content, { fallbackTime = Date.now() } = {}) {
  const records = [];
  let current = null;
  for (const line of String(content || "").split(/\r?\n/)) {
    const command = line.match(/^- cmd:\s?(.*)$/);
    if (command) {
      if (current) records.push(current);
      current = { command: command[1].replace(/\\n/g, "\n"), timestamp: new Date(fallbackTime).toISOString() };
      continue;
    }
    const when = line.match(/^\s+when:\s*(\d+)/);
    if (when && current) current.timestamp = timestampFromSeconds(when[1], fallbackTime);
  }
  if (current) records.push(current);
  return records.map((item) => ({ ...item, command: cleanCommand(item.command) })).filter((item) => item.command);
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

function defaultState() {
  return {
    version: STATE_VERSION,
    initializedAt: "",
    lastImportAt: "",
    commandLogOffset: 0,
    histories: {},
    commands: [],
    groups: [],
    directories: []
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    version: STATE_VERSION,
    commandLogOffset: Math.max(0, Number(raw.commandLogOffset) || 0),
    histories: raw.histories && typeof raw.histories === "object" ? raw.histories : {},
    commands: Array.isArray(raw.commands) ? raw.commands : [],
    groups: Array.isArray(raw.groups) ? raw.groups : [],
    directories: Array.isArray(raw.directories) ? raw.directories : []
  };
}

function normalizeSavedCommand(input = {}, previous = {}, homeDir) {
  const command = cleanCommand(input.command ?? previous.command);
  if (!command) throw serviceError("命令不能为空");
  const cwd = normalizeCwd(input.cwd ?? previous.cwd, homeDir);
  const now = new Date().toISOString();
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    name: cleanOneLine(input.name ?? previous.name ?? command.split(/\s+/).slice(0, 3).join(" "), 100) || "未命名命令",
    command,
    cwd,
    description: cleanOneLine(input.description ?? previous.description ?? "", 240),
    tags: normalizeTags(input.tags ?? previous.tags),
    createdAt: previous.createdAt || now,
    updatedAt: now,
    lastRunAt: previous.lastRunAt || "",
    runCount: Math.max(0, Number(previous.runCount) || 0)
  };
}

function normalizeGroup(input = {}, previous = {}) {
  const name = cleanOneLine(input.name ?? previous.name, 80);
  if (!name) throw serviceError("分组名称不能为空");
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    name,
    description: cleanOneLine(input.description ?? previous.description ?? "", 180),
    color: /^#[0-9a-fA-F]{6}$/.test(input.color || "") ? input.color : previous.color || GROUP_COLORS[0],
    commands: Array.isArray(previous.commands) ? previous.commands : [],
    createdAt: previous.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function normalizeDirectory(input = {}, previous = {}, homeDir) {
  const cwd = normalizeCwd(input.path ?? previous.path, homeDir);
  if (!cwd) throw serviceError("目录不能为空");
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    path: cwd,
    label: cleanOneLine(input.label ?? previous.label ?? (path.basename(cwd) || cwd), 80),
    color: /^#[0-9a-fA-F]{6}$/.test(input.color || "") ? input.color : previous.color || GROUP_COLORS[1],
    createdAt: previous.createdAt || new Date().toISOString()
  };
}

export function createMyCommandService({ configDir, homeDir = os.homedir(), env = process.env } = {}) {
  if (!configDir) throw new Error("configDir is required");
  const rootDir = path.join(configDir, "my-commands");
  const statePath = path.join(rootDir, "state.json");
  const commandLogPath = path.join(rootDir, "commands.log");
  const shellDir = path.join(rootDir, "shell");
  const cwdDir = path.join(shellDir, "cwd");
  const globalIntegrationPath = path.join(shellDir, "global-zsh.zsh");
  const zshrcPath = path.join(homeDir, ".zshrc");
  const zshrcBackupPath = `${zshrcPath}.device-operate-backup`;
  const globalBlockStart = "# >>> device-operate command memory >>>";
  const globalBlockEnd = "# <<< device-operate command memory <<<";
  let mutationQueue = Promise.resolve();

  function mutate(operation) {
    const run = () => operation();
    const result = mutationQueue.then(run, run);
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function readState() {
    return normalizeState(await readJson(statePath, defaultState()));
  }

  async function writeState(state) {
    await writeJson(statePath, state);
    return state;
  }

  async function resolveWriteTarget(filePath) {
    try {
      const info = await fs.lstat(filePath);
      if (info.isSymbolicLink()) return await fs.realpath(filePath);
    } catch {
      // A missing rc file is valid; install will create it.
    }
    return filePath;
  }

  function removeManagedBlock(content) {
    let inside = false;
    return String(content || "")
      .split("\n")
      .filter((line) => {
        const trimmed = line.trim();
        if (trimmed === globalBlockStart) {
          inside = true;
          return false;
        }
        if (trimmed === globalBlockEnd) {
          inside = false;
          return false;
        }
        return !inside;
      })
      .join("\n");
  }

  async function writeTextAtomic(filePath, content, mode = 0o600) {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, content, { mode });
    await fs.rename(temporary, filePath);
  }

  async function ensureShellIntegration() {
    await fs.mkdir(shellDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(cwdDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(rootDir, { recursive: true, mode: 0o700 });
    const integrationPath = path.join(shellDir, "command-integration.zsh");
    const integration = `# Generated by 我的 macOS. Records command + cwd without changing cwd.\n_device_operate_track_cwd() {\n  [[ -n "$DEVICE_OPERATE_CWD_FILE" ]] || return 0\n  builtin printf '%s\\n' "$PWD" > "$DEVICE_OPERATE_CWD_FILE" 2>/dev/null\n}\n_device_operate_log_command() {\n  emulate -L zsh\n  _device_operate_track_cwd\n  [[ -n "$DEVICE_OPERATE_COMMAND_LOG" ]] || return 0\n  local command="$1"\n  [[ -n "$command" ]] || return 0\n  local cwd_b64 command_b64 session_b64 source_b64 timestamp\n  cwd_b64=$(builtin printf '%s' "$PWD" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  command_b64=$(builtin printf '%s' "$command" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  session_b64=$(builtin printf '%s' "$DEVICE_OPERATE_SESSION_ID" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  source_b64=$(builtin printf '%s' "\${DEVICE_OPERATE_SOURCE:-terminal}" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  timestamp=$(/bin/date +%s)\n  builtin printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$timestamp" "$cwd_b64" "$command_b64" "$session_b64" "$source_b64" >> "$DEVICE_OPERATE_COMMAND_LOG" 2>/dev/null\n}\nautoload -Uz add-zsh-hook 2>/dev/null || return 0\nadd-zsh-hook -d preexec _device_operate_log_command 2>/dev/null || true\nif [[ "\${DEVICE_OPERATE_GLOBAL_INTEGRATION:-0}" != "1" ]]; then\n  add-zsh-hook preexec _device_operate_log_command 2>/dev/null || true\nfi\nadd-zsh-hook -d chpwd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook -d precmd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook chpwd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook precmd _device_operate_track_cwd 2>/dev/null || true\n_device_operate_track_cwd\n`;
    await fs.writeFile(integrationPath, integration, { mode: 0o600 });

    const globalIntegration = `# Generated by 我的 macOS. Global zsh command + cwd listener.\ntypeset -g DEVICE_OPERATE_GLOBAL_INTEGRATION=1\n_device_operate_track_cwd() {\n  [[ -n "$DEVICE_OPERATE_CWD_FILE" ]] || return 0\n  builtin printf '%s\\n' "$PWD" > "$DEVICE_OPERATE_CWD_FILE" 2>/dev/null\n}\n_device_operate_global_log_command() {\n  emulate -L zsh\n  _device_operate_track_cwd\n  local command="$1"\n  [[ -n "$command" ]] || return 0\n  local log_file="\${DEVICE_OPERATE_COMMAND_LOG:-${commandLogPath}}"\n  local source_name="\${DEVICE_OPERATE_SOURCE:-global-zsh}"\n  local cwd_b64 command_b64 session_b64 source_b64 timestamp\n  cwd_b64=$(builtin printf '%s' "$PWD" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  command_b64=$(builtin printf '%s' "$command" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  session_b64=$(builtin printf '%s' "\${DEVICE_OPERATE_SESSION_ID:-global}" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  source_b64=$(builtin printf '%s' "$source_name" | /usr/bin/base64 | /usr/bin/tr -d '\\n')\n  timestamp=$(/bin/date +%s)\n  builtin printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$timestamp" "$cwd_b64" "$command_b64" "$session_b64" "$source_b64" >> "$log_file" 2>/dev/null\n}\nautoload -Uz add-zsh-hook 2>/dev/null || return 0\nadd-zsh-hook -d preexec _device_operate_global_log_command 2>/dev/null || true\nadd-zsh-hook -d chpwd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook -d precmd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook preexec _device_operate_global_log_command 2>/dev/null || true\nadd-zsh-hook chpwd _device_operate_track_cwd 2>/dev/null || true\nadd-zsh-hook precmd _device_operate_track_cwd 2>/dev/null || true\n_device_operate_track_cwd\n`;
    await fs.writeFile(globalIntegrationPath, globalIntegration, { mode: 0o600 });

    const wrappers = {
      ".zshenv": `if [[ -r "$HOME/.zshenv" ]]; then source "$HOME/.zshenv"; fi\nexport ZDOTDIR=${JSON.stringify(shellDir)}\n`,
      ".zprofile": `if [[ -r "$HOME/.zprofile" ]]; then source "$HOME/.zprofile"; fi\nexport ZDOTDIR=${JSON.stringify(shellDir)}\n`,
      ".zshrc": `if [[ -r "$HOME/.zshrc" ]]; then source "$HOME/.zshrc"; fi\nexport ZDOTDIR=${JSON.stringify(shellDir)}\nif [[ -r ${JSON.stringify(integrationPath)} ]]; then source ${JSON.stringify(integrationPath)}; fi\n`,
      ".zlogin": `if [[ -r "$HOME/.zlogin" ]]; then source "$HOME/.zlogin"; fi\nexport ZDOTDIR=${JSON.stringify(shellDir)}\n`,
      ".zlogout": `if [[ -r "$HOME/.zlogout" ]]; then source "$HOME/.zlogout"; fi\n`
    };
    await Promise.all(Object.entries(wrappers).map(([name, content]) => fs.writeFile(path.join(shellDir, name), content, { mode: 0o600 })));
    await fs.writeFile(commandLogPath, "", { flag: "a", mode: 0o600 });
    return { shellDir, integrationPath, globalIntegrationPath, commandLogPath };
  }

  async function getGlobalIntegrationStatus() {
    const targetPath = await resolveWriteTarget(zshrcPath);
    let content = "";
    try {
      content = await fs.readFile(targetPath, "utf8");
    } catch {
      // Status must remain readable before installation.
    }
    const blockPresent = content.includes(globalBlockStart) && content.includes(globalBlockEnd);
    let integrationPresent = false;
    try {
      integrationPresent = (await fs.stat(globalIntegrationPath)).isFile();
    } catch {
      // Missing integration file means the managed block needs repair.
    }
    let backupPresent = false;
    try {
      backupPresent = (await fs.stat(zshrcBackupPath)).isFile();
    } catch {
      // Backups are optional until the first install.
    }
    return {
      supported: true,
      shell: "zsh",
      installed: blockPresent && integrationPresent,
      blockPresent,
      integrationPresent,
      repairNeeded: blockPresent && !integrationPresent,
      rcPath: targetPath,
      sourcePath: globalIntegrationPath,
      logPath: commandLogPath,
      backupPath: zshrcBackupPath,
      backupPresent,
      requiresReload: blockPresent && integrationPresent
    };
  }

  async function installGlobalIntegrationUnlocked() {
    const shell = await ensureShellIntegration();
    const targetPath = await resolveWriteTarget(zshrcPath);
    let existing = "";
    let existed = false;
    try {
      existing = await fs.readFile(targetPath, "utf8");
      existed = true;
    } catch {
      // Create ~/.zshrc when the user does not have one yet.
    }
    if (existed && !existing.includes(globalBlockStart)) {
      try {
        await fs.access(zshrcBackupPath);
      } catch {
        await writeTextAtomic(zshrcBackupPath, existing);
      }
    }
    const base = removeManagedBlock(existing).replace(/[ \t]+$/gm, "").replace(/\s*$/, "");
    const block = `${globalBlockStart}\nif [[ -r ${JSON.stringify(shell.globalIntegrationPath)} ]]; then source ${JSON.stringify(shell.globalIntegrationPath)}; fi\n${globalBlockEnd}\n`;
    await writeTextAtomic(targetPath, `${base}${base ? "\n\n" : ""}${block}`);
    return { ...(await getGlobalIntegrationStatus()), installedNow: true };
  }

  async function installGlobalIntegration() {
    return mutate(installGlobalIntegrationUnlocked);
  }

  async function uninstallGlobalIntegration() {
    return mutate(async () => {
      const targetPath = await resolveWriteTarget(zshrcPath);
      let existing = "";
      try {
        existing = await fs.readFile(targetPath, "utf8");
      } catch {
        return getGlobalIntegrationStatus();
      }
      if (!existing.includes(globalBlockStart)) return getGlobalIntegrationStatus();
      const next = removeManagedBlock(existing).replace(/\s*$/, "");
      await writeTextAtomic(targetPath, next ? `${next}\n` : "");
      return { ...(await getGlobalIntegrationStatus()), removedNow: true };
    });
  }

  function addCommandRecord(state, record, seen) {
    const command = cleanCommand(record.command);
    if (!command || isTrivialCommand(command)) return false;
    const cwd = record.cwd ? normalizeCwd(record.cwd, homeDir) : "";
    const timestamp = record.timestamp || new Date().toISOString();
    const source = cleanOneLine(record.source || "unknown", 40);
    const fingerprint = record.fingerprint || commandFingerprint(source, command, cwd, timestamp);
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    state.commands.push({
      id: normalizeId(record.id),
      fingerprint,
      command,
      cwd,
      timestamp,
      source,
      sessionId: cleanOneLine(record.sessionId || "", 128)
    });
    return true;
  }

  async function importHistories(state, seen) {
    const candidates = [
      { path: env.HISTFILE || path.join(homeDir, ".zsh_history"), kind: "zsh" },
      { path: path.join(homeDir, ".bash_history"), kind: "bash" },
      { path: path.join(homeDir, ".local", "share", "fish", "fish_history"), kind: "fish" }
    ];
    const seenPaths = new Set();
    let imported = 0;
    let totalFound = 0;
    for (const candidate of candidates) {
      const filePath = path.resolve(expandHome(candidate.path, homeDir));
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);
      let stat;
      let content;
      try {
        stat = await fs.stat(filePath);
        if (!stat.isFile() || stat.size > 20 * 1024 * 1024) continue;
        content = await fs.readFile(filePath, "utf8");
      } catch {
        continue;
      }
      const parse = candidate.kind === "bash" ? parseBashHistory : candidate.kind === "fish" ? parseFishHistory : parseZshHistory;
      const records = parse(content, { fallbackTime: stat.mtimeMs || Date.now() });
      totalFound += records.length;
      records.forEach((record, index) => {
        const timestamp = record.timestamp || new Date(stat.mtimeMs - index * 1000).toISOString();
        const fingerprint = commandFingerprint(`history:${filePath}`, record.command, "", timestamp);
        if (addCommandRecord(state, { ...record, timestamp, source: `history-${candidate.kind}`, fingerprint }, seen)) imported += 1;
      });
      state.histories[filePath] = { importedAt: new Date().toISOString(), size: stat.size, mtimeMs: stat.mtimeMs, total: records.length };
    }
    state.lastImportAt = new Date().toISOString();
    return { imported, totalFound };
  }

  async function ingestCommandLog(state, seen) {
    let handle;
    try {
      handle = await fs.open(commandLogPath, "r");
      const stat = await handle.stat();
      let offset = Math.min(state.commandLogOffset, stat.size);
      if (offset < 0) offset = 0;
      if (offset === stat.size) return { ingested: 0, bytes: 0 };
      const length = Math.min(stat.size - offset, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const text = buffer.subarray(0, bytesRead).toString("utf8");
      const lastNewline = text.lastIndexOf("\n");
      if (lastNewline < 0) return { ingested: 0, bytes: 0 };
      const complete = text.slice(0, lastNewline + 1);
      let ingested = 0;
      for (const line of complete.split("\n")) {
        if (!line.trim()) continue;
        const [timestamp, cwdEncoded, commandEncoded, sessionEncoded, sourceEncoded] = line.split("\t");
        try {
          const command = Buffer.from(commandEncoded || "", "base64").toString("utf8");
          const cwd = Buffer.from(cwdEncoded || "", "base64").toString("utf8");
          const sessionId = Buffer.from(sessionEncoded || "", "base64").toString("utf8");
          const source = Buffer.from(sourceEncoded || "", "base64").toString("utf8") || "terminal";
          if (addCommandRecord(state, { command, cwd, sessionId, source, timestamp: timestampFromSeconds(timestamp) }, seen)) ingested += 1;
        } catch {
          // A malformed integration line must not block later command records.
        }
      }
      state.commandLogOffset = offset + Buffer.byteLength(complete, "utf8");
      return { ingested, bytes: Buffer.byteLength(complete, "utf8") };
    } catch {
      return { ingested: 0, bytes: 0 };
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  function commandSeenSet(state) {
    return new Set(state.commands.map((item) => item.fingerprint || commandFingerprint(item.source, item.command, item.cwd, item.timestamp)));
  }

  function trimCommands(state) {
    if (state.commands.length <= MAX_COMMANDS) return;
    state.commands.sort((left, right) => String(left.timestamp).localeCompare(String(right.timestamp)));
    state.commands = state.commands.slice(-MAX_COMMANDS);
  }

  async function collect() {
    return mutate(async () => {
      const state = await readState();
      const seen = commandSeenSet(state);
      await ingestCommandLog(state, seen);
      trimCommands(state);
      await writeState(state);
      return state;
    });
  }

  async function initialize({ importHistory = true, installGlobal = true } = {}) {
    return mutate(async () => {
      const state = await readState();
      const seen = commandSeenSet(state);
      const shell = await ensureShellIntegration();
      if (installGlobal) await installGlobalIntegrationUnlocked();
      await ingestCommandLog(state, seen);
      const imported = importHistory ? await importHistories(state, seen) : { imported: 0, totalFound: 0 };
      state.initializedAt = state.initializedAt || new Date().toISOString();
      state.lastImportAt = new Date().toISOString();
      trimCommands(state);
      await writeState(state);
      return {
        imported: imported.imported,
        historyRecords: imported.totalFound,
        commandCount: state.commands.length,
        shellIntegration: {
          kind: "zsh",
          active: true,
          shellDir: shell.shellDir,
          logPath: shell.commandLogPath
        },
        globalIntegration: await getGlobalIntegrationStatus()
      };
    });
  }

  function periodStart(periodDays) {
    const days = Number(periodDays);
    if (!Number.isFinite(days) || days <= 0) return 0;
    return Date.now() - Math.max(1, Math.min(3650, days)) * 86_400_000;
  }

  function aggregateStatistics(state, { query = "", periodDays = 30, limit = 80 } = {}) {
    const text = String(query || "").trim().toLowerCase();
    const start = periodStart(periodDays);
    const commands = state.commands.filter((item) => {
      if (start && new Date(item.timestamp).getTime() < start) return false;
      if (!text) return true;
      return `${item.command}\n${item.cwd}`.toLowerCase().includes(text);
    });
    const recent = [...commands].sort((left, right) => String(right.timestamp).localeCompare(String(left.timestamp))).slice(0, Math.max(10, Math.min(200, Number(limit) || 80)));
    const aggregateMap = new Map();
    const directoryMap = new Map();
    for (const item of commands) {
      const key = `${item.cwd}\0${item.command}`;
      const current = aggregateMap.get(key) || {
        key,
        command: item.command,
        cwd: item.cwd,
        count: 0,
        lastAt: item.timestamp,
        firstAt: item.timestamp,
        sources: new Set()
      };
      current.count += 1;
      current.sources.add(item.source);
      if (String(item.timestamp) > String(current.lastAt)) current.lastAt = item.timestamp;
      if (String(item.timestamp) < String(current.firstAt)) current.firstAt = item.timestamp;
      aggregateMap.set(key, current);
      const cwdKey = item.cwd || "";
      const dir = directoryMap.get(cwdKey) || { cwd: item.cwd, count: 0, unique: new Set(), lastAt: item.timestamp };
      dir.count += 1;
      dir.unique.add(item.command);
      if (String(item.timestamp) > String(dir.lastAt)) dir.lastAt = item.timestamp;
      directoryMap.set(cwdKey, dir);
    }
    const frequent = [...aggregateMap.values()]
      .map((item) => ({ ...item, sources: [...item.sources] }))
      .sort((left, right) => right.count - left.count || String(right.lastAt).localeCompare(String(left.lastAt)))
      .slice(0, Math.max(10, Math.min(120, Number(limit) || 60)));
    const directories = [...directoryMap.values()]
      .map((item) => ({ cwd: item.cwd, count: item.count, uniqueCommands: item.unique.size, lastAt: item.lastAt, label: item.cwd ? path.basename(item.cwd) || item.cwd : "未记录目录" }))
      .sort((left, right) => right.count - left.count)
      .slice(0, 30);
    return {
      recent,
      frequent,
      directories,
      totals: {
        executions: commands.length,
        uniqueCommands: aggregateMap.size,
        uniqueDirectories: [...directoryMap.keys()].filter(Boolean).length,
        savedGroups: state.groups.length,
        savedCommands: state.groups.reduce((sum, group) => sum + (group.commands?.length || 0), 0)
      }
    };
  }

  async function getState(options = {}) {
    const state = await collect();
    const globalIntegration = await getGlobalIntegrationStatus();
    return {
      initialized: Boolean(state.initializedAt),
      initializedAt: state.initializedAt,
      lastImportAt: state.lastImportAt,
      groups: state.groups,
      savedDirectories: state.directories,
      histories: Object.entries(state.histories).map(([filePath, meta]) => ({ filePath, ...meta })),
      shellIntegration: {
        kind: "zsh",
        active: true,
        shellDir,
        logPath: commandLogPath
      },
      globalIntegration,
      metrics: aggregateStatistics(state, { ...options, limit: 1 }).totals,
      ...aggregateStatistics(state, options)
    };
  }

  async function importHistory() {
    return mutate(async () => {
      const state = await readState();
      const seen = commandSeenSet(state);
      const result = await importHistories(state, seen);
      trimCommands(state);
      await writeState(state);
      return { ...result, commandCount: state.commands.length };
    });
  }

  async function createGroup(input) {
    return mutate(async () => {
      const state = await readState();
      if (state.groups.length >= MAX_GROUPS) throw serviceError("分组数量已达上限", 409);
      const group = normalizeGroup({ ...input, color: input?.color || GROUP_COLORS[state.groups.length % GROUP_COLORS.length] });
      state.groups.push(group);
      await writeState(state);
      return group;
    });
  }

  async function updateGroup(id, input) {
    return mutate(async () => {
      const state = await readState();
      const index = state.groups.findIndex((item) => item.id === id);
      if (index < 0) throw serviceError("分组不存在", 404);
      state.groups[index] = normalizeGroup({ ...input, id, name: input?.name ?? state.groups[index].name }, state.groups[index]);
      await writeState(state);
      return state.groups[index];
    });
  }

  async function deleteGroup(id) {
    return mutate(async () => {
      const state = await readState();
      const index = state.groups.findIndex((item) => item.id === id);
      if (index < 0) throw serviceError("分组不存在", 404);
      state.groups.splice(index, 1);
      await writeState(state);
      return { deleted: true };
    });
  }

  async function addSavedCommand(groupId, input) {
    return mutate(async () => {
      const state = await readState();
      const group = state.groups.find((item) => item.id === groupId);
      if (!group) throw serviceError("分组不存在", 404);
      const normalized = normalizeSavedCommand(input, {}, homeDir);
      const duplicate = group.commands.find((item) => item.command === normalized.command && item.cwd === normalized.cwd);
      if (duplicate) return { command: duplicate, duplicate: true };
      if (group.commands.length >= MAX_SAVED_COMMANDS_PER_GROUP) throw serviceError("分组内的命令数量已达上限", 409);
      group.commands.push(normalized);
      group.updatedAt = new Date().toISOString();
      if (normalized.cwd) {
        const existingDirectory = state.directories.find((item) => item.path === normalized.cwd);
        if (existingDirectory) {
          existingDirectory.lastUsedAt = new Date().toISOString();
        } else if (state.directories.length < 200) {
          state.directories.push({
            ...normalizeDirectory({ path: normalized.cwd, label: path.basename(normalized.cwd) || normalized.cwd }, {}, homeDir),
            lastUsedAt: new Date().toISOString()
          });
        }
      }
      await writeState(state);
      return { command: normalized, duplicate: false };
    });
  }

  async function updateSavedCommand(groupId, commandId, input) {
    return mutate(async () => {
      const state = await readState();
      const group = state.groups.find((item) => item.id === groupId);
      if (!group) throw serviceError("分组不存在", 404);
      const index = group.commands.findIndex((item) => item.id === commandId);
      if (index < 0) throw serviceError("命令不存在", 404);
      group.commands[index] = normalizeSavedCommand(input, group.commands[index], homeDir);
      group.updatedAt = new Date().toISOString();
      await writeState(state);
      return group.commands[index];
    });
  }

  async function updateSavedCommandById(commandId, input = {}) {
    return mutate(async () => {
      const state = await readState();
      let sourceGroup = null;
      let commandIndex = -1;
      for (const group of state.groups) {
        const index = Array.isArray(group.commands) ? group.commands.findIndex((item) => item.id === commandId) : -1;
        if (index >= 0) {
          sourceGroup = group;
          commandIndex = index;
          break;
        }
      }
      if (!sourceGroup) throw serviceError("命令不存在", 404);
      const targetGroupId = cleanOneLine(input.groupId || sourceGroup.id, 128);
      const targetGroup = state.groups.find((group) => group.id === targetGroupId);
      if (!targetGroup) throw serviceError("目标分组不存在", 404);
      const updated = normalizeSavedCommand(input, sourceGroup.commands[commandIndex], homeDir);
      if (targetGroup.id !== sourceGroup.id) {
        sourceGroup.commands.splice(commandIndex, 1);
        sourceGroup.updatedAt = new Date().toISOString();
      }
      const targetIndex = targetGroup.commands.findIndex((item) => item.id === commandId);
      if (targetIndex >= 0) targetGroup.commands[targetIndex] = updated;
      else targetGroup.commands.push(updated);
      targetGroup.updatedAt = new Date().toISOString();
      if (updated.cwd) {
        const existingDirectory = state.directories.find((item) => item.path === updated.cwd);
        if (existingDirectory) existingDirectory.lastUsedAt = new Date().toISOString();
        else if (state.directories.length < 200) state.directories.push({ ...normalizeDirectory({ path: updated.cwd, label: path.basename(updated.cwd) || updated.cwd }, {}, homeDir), lastUsedAt: new Date().toISOString() });
      }
      await writeState(state);
      return updated;
    });
  }

  async function deleteSavedCommand(groupId, commandId) {
    return mutate(async () => {
      const state = await readState();
      const group = state.groups.find((item) => item.id === groupId);
      if (!group) throw serviceError("分组不存在", 404);
      group.commands = group.commands.filter((item) => item.id !== commandId);
      group.updatedAt = new Date().toISOString();
      await writeState(state);
      return { deleted: true };
    });
  }

  async function markSavedCommandRun(groupId, commandId) {
    return mutate(async () => {
      const state = await readState();
      const group = state.groups.find((item) => item.id === groupId);
      const command = group?.commands?.find((item) => item.id === commandId);
      if (!command) return { updated: false };
      command.runCount = (Number(command.runCount) || 0) + 1;
      command.lastRunAt = new Date().toISOString();
      group.updatedAt = command.lastRunAt;
      await writeState(state);
      return { updated: true, command };
    });
  }

  async function saveDirectory(input) {
    return mutate(async () => {
      const state = await readState();
      const pathValue = normalizeCwd(input?.path, homeDir);
      const existing = state.directories.find((item) => item.path === pathValue);
      if (existing) {
        Object.assign(existing, normalizeDirectory(input, existing, homeDir));
        await writeState(state);
        return existing;
      }
      if (state.directories.length >= 200) throw serviceError("目录数量已达上限", 409);
      const directory = { ...normalizeDirectory(input, {}, homeDir), lastUsedAt: new Date().toISOString() };
      state.directories.push(directory);
      await writeState(state);
      return directory;
    });
  }

  async function deleteDirectory(id) {
    return mutate(async () => {
      const state = await readState();
      state.directories = state.directories.filter((item) => item.id !== id);
      await writeState(state);
      return { deleted: true };
    });
  }

  async function recordCommand(input) {
    return mutate(async () => {
      const state = await readState();
      const seen = commandSeenSet(state);
      const added = addCommandRecord(state, {
        command: input?.command,
        cwd: normalizeCwd(input?.cwd, homeDir),
        source: input?.source || "manual",
        sessionId: input?.sessionId,
        timestamp: input?.timestamp || new Date().toISOString(),
        fingerprint: input?.fingerprint
      }, seen);
      trimCommands(state);
      await writeState(state);
      return { added, commandCount: state.commands.length };
    });
  }

  async function clearStatistics() {
    return mutate(async () => {
      const state = await readState();
      state.commands = [];
      state.histories = {};
      state.commandLogOffset = 0;
      await writeState(state);
      return { cleared: true };
    });
  }

  function terminalEnvironment(sessionId) {
    const safeSessionId = String(sessionId || "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128) || crypto.randomUUID();
    return {
      ZDOTDIR: shellDir,
      DEVICE_OPERATE_COMMAND_LOG: commandLogPath,
      DEVICE_OPERATE_SESSION_ID: safeSessionId,
      DEVICE_OPERATE_SOURCE: "terminal",
      DEVICE_OPERATE_CONFIG_DIR: configDir,
      DEVICE_OPERATE_CWD_FILE: path.join(cwdDir, `${safeSessionId}.cwd`)
    };
  }

  function normalizeWorkingDirectory(value) {
    return normalizeCwd(value || homeDir, homeDir);
  }

  return {
    paths: { rootDir, statePath, commandLogPath, shellDir, cwdDir },
    initialize,
    getState,
    importHistory,
    createGroup,
    updateGroup,
    deleteGroup,
    addSavedCommand,
    updateSavedCommand,
    updateSavedCommandById,
    deleteSavedCommand,
    markSavedCommandRun,
    saveDirectory,
    deleteDirectory,
    recordCommand,
    clearStatistics,
    ensureShellIntegration,
    installGlobalIntegration,
    uninstallGlobalIntegration,
    getGlobalIntegrationStatus,
    terminalEnvironment,
    normalizeWorkingDirectory
  };
}

export const myCommandInternals = { isTrivialCommand, commandFingerprint, normalizeSavedCommand };
