// Persisted terminal-group definitions for the standalone terminal workspace.
//
// A group is a reusable launch recipe: tabs, pane layouts, working directories
// and optional startup commands. Live PTY sessions remain owned by local-terminal.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const STATE_VERSION = 1;
const MAX_GROUPS = 100;
const MAX_TABS = 12;
const MAX_PANES = 4;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cleanOneLine(value, max = 500) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

function cleanCommand(value, max = 8192) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function normalizeId(value) {
  return SAFE_ID.test(String(value || "")) ? String(value) : crypto.randomUUID();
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
  if (!path.isAbsolute(expanded)) throw serviceError("终端目录必须是绝对路径或以 ~ 开头");
  return path.normalize(expanded);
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

function normalizePane(input = {}, previous = {}, homeDir) {
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    title: cleanOneLine(input.title ?? previous.title ?? "", 100),
    cwd: normalizeCwd(input.cwd ?? previous.cwd ?? "", homeDir),
    command: cleanCommand(input.command ?? previous.command ?? ""),
    sourceGroupId: cleanOneLine(input.sourceGroupId ?? previous.sourceGroupId ?? "", 128),
    sourceCommandId: cleanOneLine(input.sourceCommandId ?? previous.sourceCommandId ?? "", 128)
  };
}

function normalizeTab(input = {}, previous = {}, homeDir) {
  const rawPanes = Array.isArray(input.panes) ? input.panes : previous.panes || [];
  const panes = rawPanes.slice(0, MAX_PANES).map((pane, index) => normalizePane(pane, previous.panes?.[index] || {}, homeDir));
  if (!panes.length) panes.push(normalizePane({}, {}, homeDir));
  const layout = ["columns", "rows", "grid"].includes(input.layout) ? input.layout : previous.layout || (panes.length > 2 ? "grid" : panelsLayout(panes.length));
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    title: cleanOneLine(input.title ?? previous.title ?? "", 100),
    layout,
    panes
  };
}

function panelsLayout(count) {
  return count > 1 ? "columns" : "columns";
}

function normalizeGroup(input = {}, previous = {}, homeDir) {
  const name = cleanOneLine(input.name ?? previous.name, 80);
  if (!name) throw serviceError("终端组名称不能为空");
  const mode = input.mode === "split" || input.mode === "tabs" ? input.mode : previous.mode || "tabs";
  const rawTabs = Array.isArray(input.tabs) ? input.tabs : previous.tabs || [];
  const tabs = rawTabs.slice(0, MAX_TABS).map((tab, index) => normalizeTab(tab, previous.tabs?.[index] || {}, homeDir));
  if (!tabs.length) tabs.push(normalizeTab({}, {}, homeDir));
  const now = new Date().toISOString();
  return {
    ...previous,
    id: previous.id || normalizeId(input.id),
    name,
    description: cleanOneLine(input.description ?? previous.description ?? "", 240),
    sourceGroupId: cleanOneLine(input.sourceGroupId ?? previous.sourceGroupId ?? "", 128),
    mode,
    tabs,
    createdAt: previous.createdAt || now,
    updatedAt: now,
    lastOpenedAt: previous.lastOpenedAt || "",
    runCount: Math.max(0, Number(previous.runCount) || 0)
  };
}

function normalizeState(raw) {
  return {
    version: STATE_VERSION,
    groups: raw && Array.isArray(raw.groups) ? raw.groups : []
  };
}

export function createTerminalGroupService({ configDir, homeDir = os.homedir() } = {}) {
  if (!configDir) throw new Error("configDir is required");
  const statePath = path.join(configDir, "terminal-groups.json");
  const historyRoot = path.join(configDir, "terminal-history");
  const outputQueues = new Map();
  let queue = Promise.resolve();

  function mutate(operation) {
    const result = queue.then(operation, operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function readState() {
    return normalizeState(await readJson(statePath, { version: STATE_VERSION, groups: [] }));
  }

  async function writeState(state) {
    await writeJson(statePath, state);
    return state;
  }

  async function list() {
    return mutate(async () => {
      const state = await readState();
      return [...state.groups].sort((left, right) => String(right.lastOpenedAt || right.updatedAt).localeCompare(String(left.lastOpenedAt || left.updatedAt)));
    });
  }

  async function create(input) {
    return mutate(async () => {
      const state = await readState();
      if (state.groups.length >= MAX_GROUPS) throw serviceError("终端组数量已达上限", 409);
      const group = normalizeGroup(input, {}, homeDir);
      state.groups.push(group);
      await writeState(state);
      return group;
    });
  }

  async function update(id, input) {
    return mutate(async () => {
      const state = await readState();
      const index = state.groups.findIndex((group) => group.id === id);
      if (index < 0) throw serviceError("终端组不存在", 404);
      state.groups[index] = normalizeGroup({ ...input, id }, state.groups[index], homeDir);
      await writeState(state);
      return state.groups[index];
    });
  }

  async function remove(id) {
    return mutate(async () => {
      const state = await readState();
      const index = state.groups.findIndex((group) => group.id === id);
      if (index < 0) throw serviceError("终端组不存在", 404);
      state.groups.splice(index, 1);
      await writeState(state);
      await clearHistory(id);
      return { deleted: true };
    });
  }

  function safeHistoryId(value) {
    if (!SAFE_ID.test(String(value || ""))) throw serviceError("终端组或窗格标识无效", 400);
    return String(value);
  }

  async function appendOutput(groupId, paneId, chunk) {
    const safeGroupId = safeHistoryId(groupId);
    const safePaneId = safeHistoryId(paneId);
    if (!chunk || !chunk.length) return;
    const directory = path.join(historyRoot, safeGroupId);
    const filePath = path.join(directory, `${safePaneId}.log`);
    const previous = outputQueues.get(filePath) || Promise.resolve();
    const next = previous.then(async () => {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.appendFile(filePath, chunk, { mode: 0o600 });
    }).catch(() => {});
    outputQueues.set(filePath, next);
    await next;
    if (outputQueues.get(filePath) === next) outputQueues.delete(filePath);
  }

  async function readHistory(groupId) {
    const safeGroupId = safeHistoryId(groupId);
    const directory = path.join(historyRoot, safeGroupId);
    const panes = {};
    let files = [];
    try {
      files = await fs.readdir(directory);
    } catch {
      return { groupId: safeGroupId, panes };
    }
    for (const file of files) {
      if (!file.endsWith(".log")) continue;
      const paneId = file.slice(0, -4);
      const filePath = path.join(directory, file);
      try {
        const stat = await fs.stat(filePath);
        const length = Math.min(stat.size, MAX_HISTORY_BYTES);
        const handle = await fs.open(filePath, "r");
        try {
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, Math.max(0, stat.size - length));
          panes[paneId] = {
            data: buffer.toString("base64"),
            truncated: stat.size > MAX_HISTORY_BYTES
          };
        } finally {
          await handle.close();
        }
      } catch {
        // Ignore unreadable history files.
      }
    }
    return { groupId: safeGroupId, panes };
  }

  async function clearHistory(groupId) {
    const safeGroupId = safeHistoryId(groupId);
    await fs.rm(path.join(historyRoot, safeGroupId), { recursive: true, force: true });
    return { cleared: true };
  }

  async function markOpened(id) {
    return mutate(async () => {
      const state = await readState();
      const group = state.groups.find((item) => item.id === id);
      if (!group) throw serviceError("终端组不存在", 404);
      group.lastOpenedAt = new Date().toISOString();
      group.runCount = (Number(group.runCount) || 0) + 1;
      group.updatedAt = group.lastOpenedAt;
      await writeState(state);
      return group;
    });
  }

  return { statePath, historyRoot, list, create, update, remove, markOpened, appendOutput, readHistory, clearHistory };
}

export const terminalGroupInternals = { normalizeGroup, normalizePane, normalizeTab };
