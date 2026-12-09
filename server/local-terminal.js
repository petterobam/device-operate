// In-app local terminal sessions backed by a tiny Python PTY bridge.
//
// The Node service owns the durable session identity, while the Python helper
// owns the real macOS PTY. If a shell exits unexpectedly, the supervisor keeps
// the same session id and SSE stream alive, restores the last working directory
// and starts a fresh shell. This mirrors the supervisor/terminal split used by
// production terminal emulators: the process can die without destroying the
// terminal surface or its scrollback.

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const MAX_EVENT_BYTES = 2 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 32;
const MAX_RAPID_RESTARTS = 6;
const RESTART_WINDOW_MS = 60_000;
const SESSION_RETENTION_MS = 5 * 60_000;

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function encodeControl(message) {
  return `${JSON.stringify(message)}\n`;
}

function shellQuote(value) {
  return `'${String(value ?? "").replace(/'/g, `'\\''`)}'`;
}

async function resolvePython(explicitPath) {
  const candidates = [explicitPath, process.env.DEVICE_OPERATE_PYTHON, process.env.PYTHON, "/usr/bin/python3", "/opt/homebrew/bin/python3", "python3"].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === "python3") return candidate;
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next interpreter.
    }
  }
  return "python3";
}

export function createLocalTerminalService({ commandService, projectRoot, shellPath = process.env.SHELL || "/bin/zsh", pythonPath, historyStore, shellEnv = process.env } = {}) {
  const sessions = new Map();
  const helperPath = path.resolve(projectRoot, "server", "bin", "local-terminal-pty.py");

  function emit(session, event, data) {
    const payload = { at: new Date().toISOString(), ...(data || {}) };
    session.events.push({ event, data: payload });
    session.bufferBytes += Buffer.byteLength(JSON.stringify(payload));
    while (session.bufferBytes > MAX_EVENT_BYTES && session.events.length > 1) {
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

  function appendTranscript(session, chunk) {
    const next = Buffer.concat([session.transcript, chunk]);
    if (next.length > MAX_TRANSCRIPT_BYTES) {
      session.transcript = next.subarray(next.length - MAX_TRANSCRIPT_BYTES);
      session.transcriptTruncated = true;
    } else {
      session.transcript = next;
    }
  }

  function captureOutput(session, chunk) {
    appendTranscript(session, chunk);
    if (historyStore && session.terminalGroupId && session.paneId) {
      historyStore.appendOutput(session.terminalGroupId, session.paneId, chunk).catch(() => {});
    }
  }

  function notice(session, text) {
    const chunk = Buffer.from(`\r\n\x1b[38;5;109m${text}\x1b[0m\r\n`, "utf8");
    captureOutput(session, chunk);
    emit(session, "data", { data: chunk.toString("base64") });
  }

  function summary(session) {
    return {
      id: session.id,
      status: session.status,
      cwd: session.cwd,
      shell: path.basename(session.shell),
      startedAt: session.startedAt,
      lastStartedAt: session.lastStartedAt,
      generation: session.generation,
      cols: session.cols,
      rows: session.rows,
      title: session.title,
      terminalGroupId: session.terminalGroupId,
      paneId: session.paneId
    };
  }

  function sessionOrThrow(id) {
    const session = sessions.get(String(id || ""));
    if (!session) throw serviceError("本地终端会话不存在或已结束", 404);
    return session;
  }

  function attachSession(id, listener) {
    const session = sessionOrThrow(id);
    listener.send("history", {
      data: session.transcript.toString("base64"),
      truncated: session.transcriptTruncated
    });
    for (const item of session.events) {
      if (item.event !== "data" && item.event !== "stderr") listener.send(item.event, item.data);
    }
    session.events = [];
    session.bufferBytes = 0;
    session.listeners.add(listener);
    listener.send("ready", { session: summary(session) });
    return () => session.listeners.delete(listener);
  }

  function clearTimers(session) {
    if (session.restartTimer) clearTimeout(session.restartTimer);
    if (session.restartResetTimer) clearTimeout(session.restartResetTimer);
    if (session.killTimer) clearTimeout(session.killTimer);
    session.restartTimer = null;
    session.restartResetTimer = null;
    session.killTimer = null;
  }

  function finishSession(session, reason = "终端已退出", exitCode = 0) {
    if (session.finished) return;
    session.finished = true;
    session.closing = true;
    session.status = "closed";
    session.child = null;
    clearTimers(session);
    emit(session, "close", { reason, exitCode, session: summary(session) });
    for (const listener of session.listeners) {
      setTimeout(() => listener.close?.(), 60);
    }
    session.listeners.clear();
    if (session.cwdFile) fs.rm(session.cwdFile, { force: true }).catch(() => {});
    setTimeout(() => sessions.delete(session.id), SESSION_RETENTION_MS).unref?.();
  }

  function markSessionError(session, reason, exitCode = 1) {
    session.status = "error";
    session.child = null;
    emit(session, "error", { message: reason, exitCode, session: summary(session) });
    emit(session, "status", { status: "error", message: reason });
  }

  async function resolveResumeCwd(session) {
    const candidates = [];
    if (session.cwdFile) {
      try {
        candidates.push((await fs.readFile(session.cwdFile, "utf8")).trim());
      } catch {
        // The shell may not have reached its first prompt yet.
      }
    }
    candidates.push(session.cwd, commandService.normalizeWorkingDirectory(""));
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        const normalized = commandService.normalizeWorkingDirectory(candidate);
        if ((await fs.stat(normalized)).isDirectory()) return normalized;
      } catch {
        // Fall through to the next candidate.
      }
    }
    return commandService.normalizeWorkingDirectory("");
  }

  async function startBridge(session, { initial = false } = {}) {
    if (session.finished || session.closing) return summary(session);
    const cwd = await resolveResumeCwd(session);
    session.cwd = cwd;
    if (session.cwdFile) await fs.writeFile(session.cwdFile, `${cwd}\n`, { mode: 0o600 }).catch(() => {});
    const env = {
      ...shellEnv,
      ...session.env,
      DEVICE_OPERATE_SHELL: session.shell,
      DEVICE_OPERATE_CWD: cwd,
      DEVICE_OPERATE_COLS: String(session.cols),
      DEVICE_OPERATE_ROWS: String(session.rows),
      TERM: "xterm-256color",
      PYTHONUNBUFFERED: "1"
    };
    const child = spawn(session.python, [helperPath], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    const generation = ++session.generation;
    session.child = child;
    session.status = "connected";
    session.lastStartedAt = new Date().toISOString();
    session.killTimer = null;
    emit(session, "status", { status: "connected", generation, session: summary(session) });
    if (session.restartResetTimer) clearTimeout(session.restartResetTimer);
    session.restartResetTimer = setTimeout(() => {
      session.restartHistory = [];
      session.restartResetTimer = null;
    }, 10_000);
    session.restartResetTimer.unref?.();

    child.stdout.on("data", (chunk) => {
      if (session.child !== child) return;
      captureOutput(session, chunk);
      emit(session, "data", { data: chunk.toString("base64") });
    });
    child.stderr.on("data", (chunk) => {
      if (session.child !== child) return;
      captureOutput(session, chunk);
      emit(session, "stderr", { data: chunk.toString("base64") });
    });
    child.on("error", (error) => {
      if (session.child !== child) return;
      session.child = null;
      if (session.closing) {
        finishSession(session, `本地终端关闭：${error.message}`, 1);
        return;
      }
      scheduleRestart(session, `本地终端启动失败：${error.message}`, 1);
    });
    child.on("exit", (code, signal) => {
      if (session.child !== child) return;
      session.child = null;
      if (session.closing || session.finished) {
        finishSession(session, code === 0 ? "终端已关闭" : `终端已关闭（${signal || code}）`, code ?? 1);
        return;
      }
      scheduleRestart(session, signal ? `终端进程收到 ${signal}` : "终端 shell 已退出", code ?? 1);
    });

    const pending = session.pendingInput;
    session.pendingInput = "";
    if (pending) {
      setTimeout(() => {
        if (session.child === child && child.stdin.writable) writeData(session, pending);
      }, 60).unref?.();
    }
    if (initial && session.initialCommand) {
      setTimeout(() => {
        if (session.child !== child || session.finished || session.closing) return;
        runCommand(session.id, {
          command: session.initialCommand,
          cwd,
          groupId: session.initialGroupId,
          commandId: session.initialCommandId
        }).catch(() => {});
      }, 220).unref?.();
    }
    return summary(session);
  }

  function scheduleRestart(session, reason, exitCode = 1) {
    if (session.finished || session.closing || session.restartTimer) return;
    const now = Date.now();
    session.restartHistory = session.restartHistory.filter((at) => now - at < RESTART_WINDOW_MS);
    session.restartHistory.push(now);
    if (session.restartHistory.length > MAX_RAPID_RESTARTS) {
      markSessionError(session, `${reason}；连续恢复失败，请点击“唤醒终端”或重新运行终端组`, exitCode);
      return;
    }
    session.status = "restarting";
    emit(session, "status", { status: "restarting", message: reason });
    notice(session, "终端 shell 已退出，正在恢复会话、目录和历史…");
    const delay = Math.min(1600, 120 * (2 ** Math.max(0, session.restartHistory.length - 1)));
    session.restartTimer = setTimeout(() => {
      session.restartTimer = null;
      startBridge(session).catch((error) => scheduleRestart(session, `终端恢复失败：${error.message}`, 1));
    }, delay);
    session.restartTimer.unref?.();
  }

  async function startSession(input = {}) {
    await commandService.ensureShellIntegration();
    const cwd = commandService.normalizeWorkingDirectory(input.cwd);
    const sessionId = crypto.randomUUID();
    const cols = Math.max(20, Math.min(400, Number(input.cols) || DEFAULT_COLS));
    const rows = Math.max(5, Math.min(200, Number(input.rows) || DEFAULT_ROWS));
    const shell = String(shellPath || "/bin/zsh");
    const python = await resolvePython(pythonPath);
    const terminalEnv = commandService.terminalEnvironment(sessionId);
    const session = {
      id: sessionId,
      child: null,
      status: "starting",
      cwd,
      shell,
      python,
      env: terminalEnv,
      cwdFile: terminalEnv.DEVICE_OPERATE_CWD_FILE || "",
      title: String(input.title || path.basename(cwd) || "本机终端").slice(0, 100),
      terminalGroupId: String(input.terminalGroupId || "").slice(0, 128),
      paneId: String(input.paneId || "").slice(0, 128),
      startedAt: new Date().toISOString(),
      lastStartedAt: "",
      generation: 0,
      cols,
      rows,
      finished: false,
      closing: false,
      pendingInput: "",
      restartTimer: null,
      restartResetTimer: null,
      killTimer: null,
      restartHistory: [],
      initialCommand: String(input.initialCommand || ""),
      initialGroupId: String(input.groupId || ""),
      initialCommandId: String(input.commandId || ""),
      listeners: new Set(),
      events: [],
      bufferBytes: 0,
      transcript: Buffer.alloc(0),
      transcriptTruncated: false
    };
    if (session.cwdFile) await fs.writeFile(session.cwdFile, `${cwd}\n`, { mode: 0o600 }).catch(() => {});
    if (historyStore && session.terminalGroupId && session.paneId) {
      try {
        const persisted = await historyStore.readHistory(session.terminalGroupId);
        const paneHistory = persisted.panes?.[session.paneId];
        if (paneHistory?.data) {
          const transcript = Buffer.from(paneHistory.data, "base64");
          session.transcript = transcript.length > MAX_TRANSCRIPT_BYTES
            ? transcript.subarray(transcript.length - MAX_TRANSCRIPT_BYTES)
            : transcript;
          session.transcriptTruncated = Boolean(paneHistory.truncated) || transcript.length > MAX_TRANSCRIPT_BYTES;
        }
      } catch {
        // A missing or unreadable history file must not prevent a new shell.
      }
    }
    sessions.set(sessionId, session);
    await startBridge(session, { initial: true });
    return summary(session);
  }

  function writeData(session, text) {
    if (session.finished) throw serviceError("本地终端已关闭", 409);
    if (session.child?.stdin?.writable && session.status === "connected") {
      session.child.stdin.write(encodeControl({ t: "d", d: Buffer.from(String(text ?? ""), "utf8").toString("base64") }));
      return false;
    }
    session.pendingInput += String(text ?? "");
    if (session.status !== "restarting") scheduleRestart(session, "终端连接已断开", 1);
    return true;
  }

  function resizeSession(id, cols, rows) {
    const session = sessionOrThrow(id);
    session.cols = Math.max(20, Math.min(400, Number(cols) || session.cols));
    session.rows = Math.max(5, Math.min(200, Number(rows) || session.rows));
    if (session.child?.stdin?.writable) session.child.stdin.write(encodeControl({ t: "r", c: session.cols, r: session.rows }));
    return { cols: session.cols, rows: session.rows };
  }

  function sendInput(id, data) {
    const session = sessionOrThrow(id);
    const text = String(data ?? "");
    if (Buffer.byteLength(text) > 256 * 1024) throw serviceError("单次终端输入过大", 413);
    const queued = writeData(session, text);
    return { written: queued ? 0 : Buffer.byteLength(text), queued };
  }

  async function runCommand(id, { cwd = "", command = "", groupId = "", commandId = "" } = {}) {
    const session = sessionOrThrow(id);
    const text = String(command || "").trim();
    if (!text) throw serviceError("命令不能为空");
    const targetCwd = cwd ? commandService.normalizeWorkingDirectory(cwd) : "";
    const prefix = targetCwd ? `cd -- ${shellQuote(targetCwd)}\r` : "";
    const queued = writeData(session, `${prefix}${text}\r`);
    if (groupId && commandId) await commandService.markSavedCommandRun(groupId, commandId).catch(() => {});
    return { sent: true, queued, cwd: targetCwd || session.cwd };
  }

  async function restartSession(id) {
    const session = sessionOrThrow(id);
    if (session.finished || session.closing) throw serviceError("终端的关闭流程尚未完成", 409);
    clearTimers(session);
    if (session.child) {
      const oldChild = session.child;
      session.child = null;
      try { oldChild.kill("SIGTERM"); } catch {}
    }
    session.restartHistory = [];
    session.status = "restarting";
    emit(session, "status", { status: "restarting", message: "正在唤醒终端" });
    return startBridge(session);
  }

  function closeSession(id, reason = "已关闭终端") {
    const session = sessionOrThrow(id);
    if (!session.finished) {
      session.closing = true;
      session.status = "closing";
      clearTimers(session);
      emit(session, "status", { status: "closing", message: reason });
      try {
        if (session.child?.stdin?.writable) session.child.stdin.write(encodeControl({ t: "q" }));
      } catch {}
      session.killTimer = setTimeout(() => {
        try { session.child?.kill("SIGTERM"); } catch {}
        finishSession(session, reason, 0);
      }, 800);
      session.killTimer.unref?.();
    }
    return { closed: true };
  }

  function getState() {
    return {
      sessions: [...sessions.values()].filter((session) => !session.finished).map(summary),
      shell: path.basename(shellPath || "/bin/zsh"),
      helperAvailable: true
    };
  }

  function dispose() {
    for (const session of sessions.values()) {
      session.closing = true;
      clearTimers(session);
      try { session.child?.kill("SIGTERM"); } catch {}
      if (session.cwdFile) fs.rm(session.cwdFile, { force: true }).catch(() => {});
    }
    sessions.clear();
  }

  return {
    startSession,
    attachSession,
    sendInput,
    resizeSession,
    runCommand,
    restartSession,
    closeSession,
    getState,
    dispose,
    paths: { helperPath }
  };
}

export const localTerminalInternals = { shellQuote, encodeControl };
