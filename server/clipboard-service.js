// Local clipboard history for the “剪贴板” workspace.
//
// The native helper owns the AppKit pasteboard boundary. This service keeps the
// history index, deduplicates monitor/manual captures, and exposes the exact
// media files that the React preview needs. Nothing is uploaded.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const STATE_VERSION = 1;
const MAX_TEXT_CHARS = 2_000_000;
const MAX_QUERY_LENGTH = 500;
const MAX_DELETE_BATCH = 2_000;
const SAFE_FILE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,220}$/;
const currentFile = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(currentFile), "..");

function serviceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function nowIso() {
  return new Date().toISOString();
}

function cleanString(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

function normalizeSettings(settings = {}) {
  return {
    paused: Boolean(settings.paused)
  };
}

function normalizeAsset(asset = {}) {
  const fileName = cleanString(asset.fileName, 240);
  return {
    fileName: SAFE_FILE_NAME.test(fileName) ? fileName : "",
    kind: cleanString(asset.kind || "attachment", 32),
    sourceType: cleanString(asset.sourceType || "", 180),
    mimeType: cleanString(asset.mimeType || "application/octet-stream", 120),
    bytes: Math.max(0, Number(asset.bytes) || 0),
    width: Math.max(0, Number(asset.width) || 0),
    height: Math.max(0, Number(asset.height) || 0)
  };
}

function normalizeFile(file = {}) {
  return {
    path: cleanString(file.path, 8_192),
    name: cleanString(file.name || path.basename(file.path || ""), 500),
    exists: Boolean(file.exists),
    isDirectory: Boolean(file.isDirectory),
    size: Math.max(0, Number(file.size) || 0)
  };
}

function normalizeType(type = {}) {
  return {
    type: cleanString(type.type, 240),
    size: Math.max(0, Number(type.size) || 0),
    kind: cleanString(type.kind || "data", 24),
    itemIndex: Math.max(0, Number(type.itemIndex) || 0)
  };
}

function normalizeItem(item = {}) {
  const assets = Array.isArray(item.assets) ? item.assets.map(normalizeAsset).filter((entry) => entry.fileName) : [];
  const supportAssets = Array.isArray(item.supportAssets) ? item.supportAssets.map(normalizeAsset).filter((entry) => entry.fileName) : [];
  const files = Array.isArray(item.files) ? item.files.map(normalizeFile) : [];
  const text = String(item.text ?? "").slice(0, MAX_TEXT_CHARS);
  return {
    id: cleanString(item.id, 128),
    fingerprint: cleanString(item.fingerprint, 128),
    capturedAt: cleanString(item.capturedAt || nowIso(), 80),
    changeCount: Number(item.changeCount) || 0,
    kind: classifyClipboardPayload({ text, assets, files, supportAssets }),
    preview: cleanString(item.preview, 600),
    text,
    textLength: Math.max(0, Number(item.textLength) || text.length),
    textTruncated: Boolean(item.textTruncated),
    sourceApp: {
      name: cleanString(item.sourceApp?.name || "", 180),
      bundleId: cleanString(item.sourceApp?.bundleId || "", 240),
      path: cleanString(item.sourceApp?.path || "", 4_096)
    },
    types: Array.isArray(item.types) ? item.types.map(normalizeType) : [],
    files,
    assets,
    supportAssets,
    rawBytes: Math.max(0, Number(item.rawBytes) || 0),
    mediaBytes: assets.concat(supportAssets).reduce((total, asset) => total + asset.bytes, 0),
    mediaClearedAt: cleanString(item.mediaClearedAt || "", 80)
  };
}

function normalizeState(value = {}) {
  return {
    version: STATE_VERSION,
    createdAt: cleanString(value.createdAt || nowIso(), 80),
    updatedAt: cleanString(value.updatedAt || nowIso(), 80),
    settings: normalizeSettings(value.settings),
    items: Array.isArray(value.items) ? value.items.map(normalizeItem).filter((item) => item.id) : []
  };
}

function canonicalTypes(payload = {}) {
  return (Array.isArray(payload.types) ? payload.types : [])
    .map((entry) => `${cleanString(entry?.type, 240)}:${Number(entry?.size) || 0}`)
    .sort();
}

function canonicalAssets(payload = {}) {
  return (Array.isArray(payload.assets) ? payload.assets : [])
    .map((entry) => `${cleanString(entry?.sourceType, 240)}:${Number(entry?.bytes) || 0}:${Number(entry?.width) || 0}x${Number(entry?.height) || 0}`)
    .sort();
}

function canonicalSupport(payload = {}) {
  return (Array.isArray(payload.supportAssets) ? payload.supportAssets : [])
    .map((entry) => `${cleanString(entry?.sourceType, 240)}:${Number(entry?.bytes) || 0}`)
    .sort();
}

export function clipboardFingerprint(payload = {}) {
  const canonical = JSON.stringify({
    text: String(payload.text ?? ""),
    types: canonicalTypes(payload),
    files: (Array.isArray(payload.files) ? payload.files : []).map((file) => `${cleanString(file?.path, 8_192)}:${Number(file?.size) || 0}`).sort(),
    assets: canonicalAssets(payload),
    support: canonicalSupport(payload)
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function classifyClipboardPayload(payload = {}) {
  const hasText = Boolean(String(payload.text ?? "").trim());
  const hasImages = Array.isArray(payload.assets) && payload.assets.length > 0;
  const hasFiles = Array.isArray(payload.files) && payload.files.length > 0;
  const hasSupport = Array.isArray(payload.supportAssets) && payload.supportAssets.length > 0;
  const families = [hasText, hasImages, hasFiles].filter(Boolean).length;
  if (families > 1) return "mixed";
  if (hasText) return "text";
  if (hasImages) return "image";
  if (hasFiles) return "files";
  if (hasSupport) return "media";
  return "text";
}

export function clipboardPreview(payload = {}) {
  const text = String(payload.text ?? "").replace(/\r\n?/g, "\n").trim();
  if (text) {
    const firstLine = text.split("\n").find((line) => line.trim()) || text;
    return firstLine.replace(/\s+/g, " ").trim().slice(0, 240);
  }
  const image = Array.isArray(payload.assets) ? payload.assets[0] : null;
  if (image) {
    const dimensions = image.width && image.height ? ` · ${image.width}×${image.height}` : "";
    return `图片${dimensions}`;
  }
  const files = Array.isArray(payload.files) ? payload.files : [];
  if (files.length) {
    const names = files.slice(0, 3).map((file) => cleanString(file.name || path.basename(file.path || ""), 120)).filter(Boolean);
    return files.length > 3 ? `${names.join("、")} 等 ${files.length} 个文件` : names.join("、");
  }
  const support = Array.isArray(payload.supportAssets) ? payload.supportAssets : [];
  if (support.length) {
    return `${support.length} 个媒体数据 · ${support.map((entry) => entry.kind || "附件").join("、")}`;
  }
  return "空剪贴板";
}

function runProcess(command, args, { input, timeoutMs = 15_000, onStdout, onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      if (!settled) {
        settled = true;
        reject(serviceError("剪贴板采集超时", 504));
      }
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      onStdout?.(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      onStderr?.(text);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        let message = stderr.trim() || stdout.trim() || `剪贴板 helper 退出码 ${code}`;
        try {
          const parsed = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1));
          if (parsed?.message) message = parsed.message;
        } catch {
          // Keep the raw helper output.
        }
        reject(serviceError(message, 500));
        return;
      }
      resolve({ stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

function parseCaptureLine(line) {
  const text = String(line || "").trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed?.type === "error") throw serviceError(parsed.message || "剪贴板 helper 失败", 500);
  if (parsed?.type !== "capture") return null;
  return parsed;
}

function encodeFileName(value) {
  return encodeURIComponent(value);
}

function publicItem(item) {
  return {
    ...item,
    assets: item.assets.map((asset) => ({
      ...asset,
      url: `/api/clipboard/items/${encodeURIComponent(item.id)}/media/${encodeFileName(asset.fileName)}`
    })),
    supportAssets: item.supportAssets.map((asset) => ({
      ...asset,
      url: `/api/clipboard/items/${encodeURIComponent(item.id)}/media/${encodeFileName(asset.fileName)}`
    }))
  };
}

function itemMatches(item, query, filter) {
  const hasText = Boolean(item.text.trim());
  const hasImage = item.assets.length > 0;
  const hasFiles = item.files.length > 0;
  const hasOtherMedia = item.supportAssets.length > 0;
  if (filter === "text" && !hasText) return false;
  if (filter === "image" && !hasImage) return false;
  if (filter === "files" && !hasFiles) return false;
  if (filter === "media" && (!hasOtherMedia || hasText || hasImage || hasFiles)) return false;
  if (filter === "mixed" && [hasText, hasImage, hasFiles].filter(Boolean).length < 2) return false;
  if (!query) return true;
  const haystack = [
    item.preview,
    item.text,
    item.sourceApp.name,
    item.sourceApp.bundleId,
    ...item.files.flatMap((file) => [file.name, file.path]),
    ...item.assets.map((asset) => `${asset.kind} ${asset.sourceType} ${asset.mimeType}`),
    ...item.supportAssets.map((asset) => `${asset.kind} ${asset.sourceType} ${asset.mimeType}`),
    ...item.types.map((type) => type.type)
  ].join("\n").toLowerCase();
  return haystack.includes(query.toLowerCase());
}

export function createClipboardService({
  configDir,
  projectRoot: suppliedProjectRoot = projectRoot,
  resourcesPath = process.resourcesPath,
  helperPath,
  pollIntervalSeconds = 0.45
} = {}) {
  if (!configDir) throw new Error("configDir is required");
  const rootDir = path.join(configDir, "clipboard");
  const statePath = path.join(rootDir, "state.json");
  const mediaDir = path.join(rootDir, "media");
  const resolvedHelperPath = helperPath || [
    resourcesPath ? path.join(resourcesPath, "clipboard-history") : "",
    path.join(suppliedProjectRoot, "build", "clipboard-history")
  ].filter(Boolean).find((candidate, index, all) => all.indexOf(candidate) === index) || "";

  let state = null;
  let loadPromise = null;
  let mutationQueue = Promise.resolve();
  let monitorProcess = null;
  let monitorBuffer = "";
  let monitorError = "";
  let monitorRestartTimer = null;
  let disposed = false;
  let suppressUntil = 0;

  function mutate(operation) {
    const run = () => operation();
    const result = mutationQueue.then(run, run);
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function ensureState() {
    if (state) return state;
    if (!loadPromise) {
      loadPromise = (async () => {
        await fs.mkdir(rootDir, { recursive: true, mode: 0o700 });
        await fs.mkdir(mediaDir, { recursive: true, mode: 0o700 });
        state = normalizeState(await readJson(statePath, {}));
        const referenced = new Set(
          state.items.flatMap((item) => item.assets.concat(item.supportAssets).map((asset) => asset.fileName))
        );
        const entries = await fs.readdir(mediaDir, { withFileTypes: true }).catch(() => []);
        await Promise.all(entries
          .filter((entry) => entry.isFile() && !referenced.has(entry.name))
          .map((entry) => fs.rm(path.join(mediaDir, entry.name), { force: true }).catch(() => {})));
        return state;
      })();
    }
    return loadPromise;
  }

  async function persist() {
    state.updatedAt = nowIso();
    await writeJson(statePath, state);
  }

  async function removePayloadFiles(payload) {
    const names = new Set([
      ...(Array.isArray(payload.assets) ? payload.assets : []),
      ...(Array.isArray(payload.supportAssets) ? payload.supportAssets : [])
    ].map((entry) => cleanString(entry?.fileName, 240)).filter((name) => SAFE_FILE_NAME.test(name)));
    await Promise.all([...names].map((name) => fs.rm(path.join(mediaDir, name), { force: true }).catch(() => {})));
  }

  function toItem(payload, fingerprint) {
    const assets = (Array.isArray(payload.assets) ? payload.assets : []).map(normalizeAsset).filter((asset) => asset.fileName);
    const supportAssets = (Array.isArray(payload.supportAssets) ? payload.supportAssets : []).map(normalizeAsset).filter((asset) => asset.fileName);
    const files = (Array.isArray(payload.files) ? payload.files : []).map(normalizeFile);
    const text = String(payload.text ?? "").slice(0, MAX_TEXT_CHARS);
    const sourceApp = payload.sourceApp || {};
    return normalizeItem({
      id: cleanString(payload.id, 128) || crypto.randomUUID(),
      fingerprint,
      capturedAt: cleanString(payload.capturedAt || nowIso(), 80),
      changeCount: Number(payload.changeCount) || 0,
      kind: classifyClipboardPayload(payload),
      preview: clipboardPreview(payload),
      text,
      textLength: String(payload.text ?? "").length,
      textTruncated: Boolean(payload.textTruncated),
      sourceApp: {
        name: cleanString(sourceApp.name || "未知应用", 180),
        bundleId: cleanString(sourceApp.bundleId, 240),
        path: cleanString(sourceApp.path, 4_096)
      },
      types: Array.isArray(payload.types) ? payload.types : [],
      files,
      assets,
      supportAssets,
      rawBytes: Number(payload.rawBytes) || 0
    });
  }

  async function recordPayload(payload, { initial = false, force = false } = {}) {
    await ensureState();
    return mutate(async () => {
      if (!force && state.settings.paused) {
        await removePayloadFiles(payload);
        return { skipped: true, reason: "paused" };
      }
      if (Date.now() < suppressUntil) {
        await removePayloadFiles(payload);
        return { skipped: true, reason: "self-copy" };
      }
      const fingerprint = clipboardFingerprint(payload);
      const newest = state.items[0];
      const capturedMs = new Date(payload.capturedAt || nowIso()).getTime();
      const newestMs = new Date(newest?.capturedAt || 0).getTime();
      if (
        newest &&
        (
          newest.fingerprint === fingerprint &&
            (initial || Number(payload.changeCount) === newest.changeCount || Math.abs(capturedMs - newestMs) < 1_500)
        )
      ) {
        await removePayloadFiles(payload);
        return { skipped: true, reason: "duplicate", item: newest };
      }
      const item = toItem(payload, fingerprint);
      state.items.unshift(item);
      await persist();
      return { skipped: false, item };
    });
  }

  async function captureOnce() {
    await ensureState();
    if (!resolvedHelperPath) throw serviceError("剪贴板 helper 尚未构建，请运行 npm run build:native", 500);
    await fs.mkdir(mediaDir, { recursive: true, mode: 0o700 });
    const { stdout } = await runProcess(resolvedHelperPath, ["capture", mediaDir], { timeoutMs: 20_000 });
    const payload = parseCaptureLine(stdout.trim().split("\n").filter(Boolean).at(-1));
    if (!payload) throw serviceError("剪贴板 helper 没有返回有效数据", 500);
    const result = await recordPayload(payload, { force: true });
    return { captured: !result.skipped, ...result };
  }

  function scheduleMonitorRestart() {
    if (disposed || state?.settings.paused || monitorRestartTimer) return;
    monitorRestartTimer = setTimeout(() => {
      monitorRestartTimer = null;
      startMonitor();
    }, 1_500);
    monitorRestartTimer.unref?.();
  }

  function startMonitor() {
    if (disposed || monitorProcess || state?.settings.paused || !resolvedHelperPath) return;
    monitorBuffer = "";
    monitorError = "";
    const child = spawn(resolvedHelperPath, ["monitor", mediaDir], { stdio: ["ignore", "pipe", "pipe"] });
    monitorProcess = child;
    child.stdout.on("data", (chunk) => {
      monitorBuffer += chunk.toString("utf8");
      while (monitorBuffer.includes("\n")) {
        const index = monitorBuffer.indexOf("\n");
        const line = monitorBuffer.slice(0, index);
        monitorBuffer = monitorBuffer.slice(index + 1);
        try {
          const payload = parseCaptureLine(line);
          if (payload) {
            const initial = Boolean(payload.initial);
            recordPayload(payload, { initial }).catch((error) => {
              monitorError = error.message;
            });
          }
        } catch (error) {
          monitorError = error.message;
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8").trim();
      if (text) monitorError = text.slice(-1_000);
    });
    child.on("error", (error) => {
      monitorError = error.message;
    });
    child.on("close", () => {
      if (monitorProcess === child) monitorProcess = null;
      if (!disposed) scheduleMonitorRestart();
    });
  }

  function stopMonitor() {
    if (monitorRestartTimer) clearTimeout(monitorRestartTimer);
    monitorRestartTimer = null;
    if (monitorProcess) {
      const child = monitorProcess;
      monitorProcess = null;
      child.kill("SIGTERM");
    }
  }

  async function getState({ query = "", filter = "all", limit = 800, offset = 0 } = {}) {
    await ensureState();
    const normalizedQuery = cleanString(query, MAX_QUERY_LENGTH);
    const normalizedFilter = ["all", "text", "image", "files", "media", "mixed"].includes(filter) ? filter : "all";
    const matched = state.items.filter((item) => itemMatches(item, normalizedQuery, normalizedFilter));
    const start = Math.max(0, Number(offset) || 0);
    const count = Math.min(2_000, Math.max(1, Number(limit) || 800));
    const today = new Date().toDateString();
    const mediaBytes = state.items.reduce((total, item) => total + item.mediaBytes, 0);
    return {
      items: matched.slice(start, start + count).map(publicItem),
      total: matched.length,
      offset: start,
      limit: count,
      settings: { ...state.settings },
      monitor: {
        running: Boolean(monitorProcess),
        error: monitorError,
        helperReady: Boolean(resolvedHelperPath)
      },
      storage: {
        rootDir,
        mediaDir,
        statePath,
        mediaBytes
      },
      stats: {
        total: state.items.length,
        today: state.items.filter((item) => new Date(item.capturedAt).toDateString() === today).length,
        text: state.items.filter((item) => item.text.trim()).length,
        image: state.items.filter((item) => item.assets.length).length,
        files: state.items.filter((item) => item.files.length).length,
        media: state.items.filter((item) => item.supportAssets.length && !item.text.trim() && !item.assets.length && !item.files.length).length,
        mixed: state.items.filter((item) => item.kind === "mixed").length,
        mediaBytes,
        lastCapturedAt: state.items[0]?.capturedAt || ""
      }
    };
  }

  async function setPaused(paused) {
    await ensureState();
    const result = await mutate(async () => {
      state.settings.paused = Boolean(paused);
      await persist();
      return state.settings;
    });
    if (result.paused) stopMonitor();
    else startMonitor();
    return result;
  }

  async function deleteFilesForItems(items) {
    const names = new Set();
    for (const item of items) {
      for (const asset of item.assets.concat(item.supportAssets)) {
        if (SAFE_FILE_NAME.test(asset.fileName)) names.add(asset.fileName);
      }
    }
    await Promise.all([...names].map((name) => fs.rm(path.join(mediaDir, name), { force: true }).catch(() => {})));
  }

  async function deleteItems(ids) {
    await ensureState();
    const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map((id) => cleanString(id, 128)).filter(Boolean));
    if (!wanted.size) throw serviceError("至少选择一条记录", 400);
    if (wanted.size > MAX_DELETE_BATCH) throw serviceError(`一次最多删除 ${MAX_DELETE_BATCH} 条记录`, 400);
    return mutate(async () => {
      const removed = state.items.filter((item) => wanted.has(item.id));
      await deleteFilesForItems(removed);
      state.items = state.items.filter((item) => !wanted.has(item.id));
      await persist();
      return { deleted: removed.length };
    });
  }

  async function clearMedia() {
    await ensureState();
    return mutate(async () => {
      const allAssets = [];
      for (const item of state.items) {
        allAssets.push(...item.assets, ...item.supportAssets);
        if (item.assets.length || item.supportAssets.length) item.mediaClearedAt = nowIso();
        item.assets = [];
        item.supportAssets = [];
        item.mediaBytes = 0;
      }
      await Promise.all(allAssets.map((asset) => fs.rm(path.join(mediaDir, asset.fileName), { force: true }).catch(() => {})));
      await persist();
      return { cleared: allAssets.length };
    });
  }

  async function clearAll() {
    await ensureState();
    return mutate(async () => {
      const mediaEntries = await fs.readdir(mediaDir, { withFileTypes: true }).catch(() => []);
      await Promise.all(mediaEntries.map((entry) => fs.rm(path.join(mediaDir, entry.name), { recursive: true, force: true }).catch(() => {})));
      const deleted = state.items.length;
      state.items = [];
      await persist();
      return { deleted };
    });
  }

  async function findItem(id) {
    await ensureState();
    const item = state.items.find((entry) => entry.id === cleanString(id, 128));
    if (!item) throw serviceError("剪贴板记录不存在", 404);
    return item;
  }

  function mediaPathFor(item, fileName) {
    const normalized = cleanString(fileName, 240);
    if (!SAFE_FILE_NAME.test(normalized)) throw serviceError("无效的媒体文件名", 400);
    if (!item.assets.concat(item.supportAssets).some((asset) => asset.fileName === normalized)) {
      throw serviceError("媒体文件不属于该记录", 403);
    }
    const mediaRoot = path.resolve(mediaDir);
    const filePath = path.resolve(mediaRoot, normalized);
    if (!filePath.startsWith(`${mediaRoot}${path.sep}`)) throw serviceError("无效的媒体路径", 400);
    return filePath;
  }

  async function getMedia(id, fileName) {
    const item = await findItem(id);
    return { item, filePath: mediaPathFor(item, fileName) };
  }

  async function copyItem(id) {
    await ensureState();
    if (!resolvedHelperPath) throw serviceError("剪贴板 helper 尚未构建", 500);
    const item = await findItem(id);
    suppressUntil = Date.now() + 3_000;
    try {
      if (item.files.length) {
        const existing = item.files.filter((file) => file.exists).map((file) => file.path);
        if (existing.length) {
          await runProcess(resolvedHelperPath, ["copy-files", ...existing], { timeoutMs: 10_000 });
          return { copied: "files", count: existing.length };
        }
      }
      if (item.text) {
        await runProcess(resolvedHelperPath, ["copy-text"], { input: item.text, timeoutMs: 10_000 });
        return { copied: "text", characters: item.text.length };
      }
      const image = item.assets.find((asset) => asset.mimeType.startsWith("image/"));
      if (image) {
        const filePath = mediaPathFor(item, image.fileName);
        await runProcess(resolvedHelperPath, ["copy-asset", filePath, image.sourceType || "public.png"], { timeoutMs: 10_000 });
        return { copied: "image", fileName: image.fileName };
      }
      const support = item.supportAssets[0];
      if (support) {
        const filePath = mediaPathFor(item, support.fileName);
        await runProcess(resolvedHelperPath, ["copy-asset", filePath, support.sourceType], { timeoutMs: 10_000 });
        return { copied: "media", fileName: support.fileName };
      }
      throw serviceError("该记录没有可复制的内容", 400);
    } catch (error) {
      suppressUntil = 0;
      throw error;
    }
  }

  async function revealItem(id) {
    const item = await findItem(id);
    const candidate = item.files.find((file) => file.exists)?.path
      || (item.assets[0] ? mediaPathFor(item, item.assets[0].fileName) : "")
      || (item.supportAssets[0] ? mediaPathFor(item, item.supportAssets[0].fileName) : "");
    if (!candidate) throw serviceError("该记录没有可显示的本地文件", 400);
    await runProcess("/usr/bin/open", ["-R", candidate], { timeoutMs: 5_000 });
    return { revealed: candidate };
  }

  async function openOriginalFile(id) {
    const item = await findItem(id);
    const candidate = item.files.find((file) => file.exists && !file.isDirectory)?.path;
    if (!candidate) throw serviceError("该记录没有可打开的本地文件", 400);
    await runProcess("/usr/bin/open", [candidate], { timeoutMs: 5_000 });
    return { opened: candidate };
  }

  async function start() {
    await ensureState();
    if (!state.settings.paused) startMonitor();
    return { running: Boolean(monitorProcess), paused: state.settings.paused };
  }

  function dispose() {
    disposed = true;
    stopMonitor();
  }

  return {
    start,
    dispose,
    getState,
    setPaused,
    captureOnce,
    deleteItems,
    clearMedia,
    clearAll,
    getMedia,
    copyItem,
    revealItem,
    openOriginalFile,
    rootDir,
    mediaDir,
    statePath,
    helperPath: resolvedHelperPath
  };
}
