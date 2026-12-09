// Internal "My Trace" service.
//
// The native capture helper only samples the frontmost app/window through
// macOS Accessibility APIs. This service owns storage, tagging, sessions,
// goals, analysis and reports, so every Trace-like screen renders inside the
// host Electron application.

import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const DAY_MS = 86_400_000;
const SAMPLE_PULSE_MS = 12_000;
const HOST_BUNDLE_ID = "com.device-operate.my-macos";
const LEGACY_TRACE_DB = path.join(os.homedir(), "Library", "Application Support", "Trace", "trace.sqlite");

export const TRACE_VIEWS = Object.freeze([
  "overview",
  "lanes",
  "timeline",
  "by-tag",
  "by-app",
  "projects",
  "records",
  "focus",
  "reports",
  "tags",
  "rules",
  "settings"
]);

export const TRACE_TAG_COLORS = Object.freeze([
  "#2f76b7", "#2d8a72", "#7a62c2", "#d28a2e", "#c95668", "#4c8b9d", "#927543", "#8b64a8"
]);

const TAG_VIEWS = new Set(TRACE_VIEWS);
const RULE_FIELDS = new Set(["app", "category", "path", "url", "title"]);
const RULE_OPS = new Set(["equals", "contains", "startsWith", "endsWith"]);
const GOAL_KINDS = new Set(["atLeast", "atMost"]);

const DEFAULT_SETTINGS = Object.freeze({
  paused: false,
  idleMinutes: 3,
  captureTitles: true,
  captureFiles: true,
  captureUrls: true,
  captureOpenApps: true,
  captureBackground: true,
  excludedApps: [HOST_BUNDLE_ID]
});

const PRESET_TAGS = Object.freeze([
  {
    key: "dev",
    name: "开发",
    colorIndex: 0,
    role: "focus",
    rules: [
      ["category", "equals", "public.app-category.developer-tools"],
      ["app", "equals", "com.apple.Terminal"],
      ["app", "equals", "com.googlecode.iterm2"],
      ["app", "equals", "dev.warp.Warp-Stable"],
      ["app", "equals", "com.microsoft.VSCode"],
      ["app", "contains", "Xcode"],
      ["app", "equals", "com.openai.codex"],
      ["url", "contains", "github.com"]
    ]
  },
  {
    key: "office",
    name: "办公",
    colorIndex: 5,
    role: "focus",
    rules: [
      ["category", "equals", "public.app-category.productivity"],
      ["category", "equals", "public.app-category.business"],
      ["app", "equals", "com.apple.iWork.Pages"],
      ["app", "equals", "com.microsoft.Word"],
      ["app", "equals", "com.microsoft.Excel"],
      ["app", "equals", "com.microsoft.Powerpoint"],
      ["app", "equals", "com.kingsoft.wpsoffice.mac"],
      ["url", "contains", "notion.so"],
      ["url", "contains", "docs.google.com"]
    ]
  },
  {
    key: "study",
    name: "学习",
    colorIndex: 2,
    role: "focus",
    rules: [
      ["category", "equals", "public.app-category.education"],
      ["app", "equals", "com.apple.iBooksX"],
      ["app", "equals", "com.apple.QuickTimePlayerX"],
      ["app", "equals", "md.obsidian"],
      ["url", "contains", "coursera.org"],
      ["url", "contains", "bilibili.com/video"]
    ]
  },
  {
    key: "communication",
    name: "沟通",
    colorIndex: 1,
    role: "neutral",
    rules: [
      ["category", "equals", "public.app-category.social-networking"],
      ["app", "equals", "com.bytedance.macos.feishu"],
      ["app", "equals", "com.tencent.xinWeChat"],
      ["app", "equals", "ru.keepcoder.Telegram"],
      ["app", "equals", "com.tencent.qq"],
      ["app", "equals", "com.hnc.Discord"],
      ["url", "contains", "meet.google.com"],
      ["url", "contains", "teams.microsoft.com"]
    ]
  },
  {
    key: "fun",
    name: "娱乐",
    colorIndex: 4,
    role: "distraction",
    rules: [
      ["category", "equals", "public.app-category.entertainment"],
      ["category", "equals", "public.app-category.music"],
      ["category", "equals", "public.app-category.video"],
      ["app", "equals", "com.spotify.client"],
      ["app", "equals", "com.apple.Music"],
      ["app", "equals", "com.colliderli.iina"],
      ["url", "contains", "youtube.com"],
      ["url", "contains", "netflix.com"],
      ["url", "contains", "douyin.com"]
    ]
  },
  {
    key: "games",
    name: "游戏",
    colorIndex: 6,
    role: "distraction",
    rules: [
      ["category", "contains", "games"],
      ["app", "equals", "com.valvesoftware.steam"],
      ["url", "contains", "store.steampowered.com"]
    ]
  },
  {
    key: "design",
    name: "设计",
    colorIndex: 7,
    role: "focus",
    rules: [
      ["category", "equals", "public.app-category.graphics-design"],
      ["category", "equals", "public.app-category.photography"],
      ["app", "equals", "com.figma.Desktop"],
      ["app", "equals", "com.bohemiancoding.sketch3"],
      ["app", "equals", "com.adobe.Photoshop"],
      ["url", "contains", "figma.com"]
    ]
  },
  {
    key: "browse",
    name: "浏览",
    colorIndex: 3,
    role: "neutral",
    rules: [
      ["app", "equals", "com.apple.Safari"],
      ["app", "equals", "com.google.Chrome"],
      ["app", "equals", "company.thebrowser.Browser"],
      ["app", "equals", "org.mozilla.firefox"],
      ["app", "equals", "com.microsoft.edgemac"],
      ["app", "equals", "com.brave.Browser"]
    ]
  }
]);

function serviceError(message, status = 400, code = "trace_error") {
  return Object.assign(new Error(message), { status, code });
}

function nowMs() {
  return Date.now();
}

function iso(value) {
  return new Date(Number(value)).toISOString();
}

function normalizeView(value) {
  const view = String(value || "").trim().toLowerCase();
  if (!TAG_VIEWS.has(view)) throw serviceError("未知的轨迹视图", 400, "unknown_view");
  return view;
}

function localDayRange(dateValue) {
  const date = dateValue ? new Date(`${dateValue}T00:00:00`) : new Date();
  if (Number.isNaN(date.getTime())) throw serviceError("日期格式不正确");
  date.setHours(0, 0, 0, 0);
  return { start: date.getTime(), end: date.getTime() + DAY_MS, date };
}

function dateKey(ms) {
  const date = new Date(Number(ms));
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfWeek(date) {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  const offset = (value.getDay() + 6) % 7;
  value.setDate(value.getDate() - offset);
  return value;
}

function safeJson(value) {
  return JSON.parse(JSON.stringify(value, (_key, entry) => typeof entry === "bigint" ? Number(entry) : entry));
}

function clip(event, start, end) {
  const clippedStart = Math.max(event.start, start);
  const clippedEnd = Math.min(event.end, end);
  return clippedEnd > clippedStart ? { start: clippedStart, end: clippedEnd, seconds: (clippedEnd - clippedStart) / 1000 } : null;
}

function eventHost(url) {
  if (!url) return "";
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function shortPath(filePath) {
  if (!filePath) return "";
  const home = os.homedir();
  return filePath.startsWith(home) ? `~${filePath.slice(home.length)}` : filePath;
}

function projectForPath(filePath) {
  if (!filePath) return null;
  const parts = filePath.split(path.sep).filter(Boolean);
  const anchors = new Set(["Documents", "Desktop", "Downloads", "Developer", "Projects", "projects", "Code", "code", "GitHub", "work", "Workspace", "workspace"]);
  let index = parts.findIndex((part) => anchors.has(part));
  if (index < 0) return null;
  while (index + 1 < parts.length && anchors.has(parts[index + 1])) index += 1;
  const name = parts[index + 1];
  if (!name) return null;
  return {
    id: parts.slice(0, index + 2).join("/"),
    name,
    path: `${path.sep}${parts.slice(0, index + 2).join(path.sep)}`
  };
}

function itemForEvent(event) {
  if (event.path) return { kind: "file", label: shortPath(event.path), shortLabel: path.basename(event.path), page: null };
  const host = eventHost(event.url);
  if (host) return { kind: "web", label: host, shortLabel: host, page: event.title || null };
  if (event.title && event.title !== event.appName) return { kind: "window", label: event.title, shortLabel: event.title, page: null };
  return null;
}

function lower(value) {
  return String(value || "").toLowerCase();
}

function ruleMatches(event, rule) {
  const fieldValue = {
    app: `${event.bundleID} ${event.appName}`,
    category: event.category,
    path: event.path,
    url: event.url,
    title: event.title
  }[rule.field] || "";
  const needle = lower(rule.value);
  const haystack = lower(fieldValue);
  if (!needle) return false;
  if (rule.op === "equals") return fieldValue === rule.value || event.bundleID === rule.value;
  if (rule.op === "startsWith") return haystack.startsWith(needle);
  if (rule.op === "endsWith") return haystack.endsWith(needle);
  return haystack.includes(needle);
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}小时${minutes ? `${minutes}分` : ""}`;
  if (minutes) return `${minutes}分`;
  return `${total}秒`;
}

function createDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      start INTEGER NOT NULL,
      end INTEGER NOT NULL,
      bundleID TEXT NOT NULL,
      appName TEXT NOT NULL,
      category TEXT,
      title TEXT NOT NULL DEFAULT '',
      path TEXT,
      url TEXT,
      layer INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS event_time ON event(start, end);
    CREATE INDEX IF NOT EXISTS event_layer_bundle ON event(layer, bundleID, end);
    CREATE TABLE IF NOT EXISTS tag (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE,
      name TEXT NOT NULL,
      colorIndex INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'neutral'
    );
    CREATE TABLE IF NOT EXISTS rule (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tagID INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
      field TEXT NOT NULL,
      op TEXT NOT NULL,
      value TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS rule_tag ON rule(tagID, sortOrder);
    CREATE TABLE IF NOT EXISTS eventTag (
      eventID INTEGER NOT NULL REFERENCES event(id) ON DELETE CASCADE,
      tagID INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
      removed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(eventID, tagID)
    );
    CREATE TABLE IF NOT EXISTS session (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tagID INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
      start INTEGER NOT NULL,
      end INTEGER,
      targetMinutes INTEGER
    );
    CREATE INDEX IF NOT EXISTS session_time ON session(start, end);
    CREATE TABLE IF NOT EXISTS goal (
      tagID INTEGER PRIMARY KEY REFERENCES tag(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      minutes INTEGER NOT NULL
    );
  `);
  return db;
}

function seedTags(db) {
  const count = Number(db.prepare("SELECT COUNT(*) AS count FROM tag").get().count);
  if (count > 0) return;
  const insertTag = db.prepare("INSERT INTO tag(key,name,colorIndex,enabled,sortOrder,role) VALUES (?,?,?,?,?,?)");
  const insertRule = db.prepare("INSERT INTO rule(tagID,field,op,value,sortOrder) VALUES (?,?,?,?,?)");
  PRESET_TAGS.forEach((tag, index) => {
    const result = insertTag.run(tag.key, tag.name, tag.colorIndex, 1, index, tag.role);
    const tagID = Number(result.lastInsertRowid);
    tag.rules.forEach(([field, op, value], ruleIndex) => insertRule.run(tagID, field, op, value, ruleIndex));
  });
}

function rows(db, sql, params = []) {
  return db.prepare(sql).all(...params).map((row) => ({ ...row }));
}

function getTags(db) {
  return rows(db, "SELECT id,key,name,colorIndex,enabled,sortOrder,role FROM tag ORDER BY sortOrder,id")
    .map((tag) => ({ ...tag, id: Number(tag.id), colorIndex: Number(tag.colorIndex), enabled: Boolean(tag.enabled), sortOrder: Number(tag.sortOrder) }));
}

function getRules(db) {
  return rows(db, "SELECT id,tagID,field,op,value,sortOrder FROM rule ORDER BY tagID,sortOrder,id")
    .map((rule) => ({ ...rule, id: Number(rule.id), tagID: Number(rule.tagID), sortOrder: Number(rule.sortOrder) }));
}

function getSessions(db) {
  return rows(db, "SELECT id,tagID,start,end,targetMinutes FROM session ORDER BY start DESC,id DESC")
    .map((session) => ({
      ...session,
      id: Number(session.id),
      tagID: Number(session.tagID),
      start: Number(session.start),
      end: session.end == null ? null : Number(session.end),
      targetMinutes: session.targetMinutes == null ? null : Number(session.targetMinutes)
    }));
}

function getGoals(db) {
  return rows(db, "SELECT tagID,kind,minutes FROM goal ORDER BY tagID")
    .map((goal) => ({ tagID: Number(goal.tagID), kind: goal.kind, minutes: Number(goal.minutes) }));
}

function getManualTags(db, eventIDs = null) {
  const sql = eventIDs?.length
    ? `SELECT eventID,tagID,removed FROM eventTag WHERE eventID IN (${eventIDs.map(() => "?").join(",")})`
    : "SELECT eventID,tagID,removed FROM eventTag";
  return rows(db, sql, eventIDs || []).map((row) => ({ eventID: Number(row.eventID), tagID: Number(row.tagID), removed: Boolean(row.removed) }));
}

function serializeEvent(row) {
  return {
    id: Number(row.id),
    start: Number(row.start),
    end: Number(row.end),
    startAt: iso(row.start),
    endAt: iso(row.end),
    seconds: Math.max(0, (Number(row.end) - Number(row.start)) / 1000),
    bundleID: row.bundleID,
    appName: row.appName,
    category: row.category || "",
    title: row.title || "",
    path: row.path || "",
    url: row.url || "",
    layer: Number(row.layer || 0)
  };
}

function annotateEvents(events, tags, rules, sessions, manual, now) {
  const enabled = tags.filter((tag) => tag.enabled);
  const byID = new Map(tags.map((tag) => [tag.id, tag]));
  const rulesByTag = new Map();
  for (const rule of rules) {
    const list = rulesByTag.get(rule.tagID) || [];
    list.push(rule);
    rulesByTag.set(rule.tagID, list);
  }
  const manualByEvent = new Map();
  for (const item of manual) {
    const entry = manualByEvent.get(item.eventID) || { add: new Set(), remove: new Set() };
    if (item.removed) entry.remove.add(item.tagID); else entry.add.add(item.tagID);
    manualByEvent.set(item.eventID, entry);
  }
  const runningSessions = sessions.filter((session) => session.start <= now && (session.end == null || session.end >= now));
  return events.map((event) => {
    const manualEntry = manualByEvent.get(event.id);
    const session = sessions.find((entry) => event.start >= entry.start && event.start <= (entry.end ?? now));
    const matched = enabled.filter((tag) => (rulesByTag.get(tag.id) || []).some((rule) => ruleMatches(event, rule)));
    const tagSet = new Set();
    if (manualEntry) {
      for (const tagID of manualEntry.add) tagSet.add(tagID);
    } else if (session) {
      tagSet.add(session.tagID);
    }
    for (const tag of matched) tagSet.add(tag.id);
    if (manualEntry) {
      for (const tagID of manualEntry.remove) tagSet.delete(tagID);
    }
    const eventTags = enabled.filter((tag) => tagSet.has(tag.id));
    const item = itemForEvent(event);
    const project = projectForPath(event.path);
    return {
      ...event,
      tags: eventTags,
      primaryTag: eventTags[0] || null,
      sessionTagID: session?.tagID || null,
      item,
      host: eventHost(event.url),
      project,
      manual: Boolean(manualEntry)
    };
  });
}

function summarize(events, start, end) {
  const byTag = new Map();
  const byApp = new Map();
  const hourly = new Map();
  let total = 0;
  let first = null;
  let last = null;
  for (const event of events) {
    const span = clip(event, start, end);
    if (!span) continue;
    total += span.seconds;
    first = first == null ? span.start : Math.min(first, span.start);
    last = last == null ? span.end : Math.max(last, span.end);
    const tagID = event.primaryTag?.id || 0;
    const tagEntry = byTag.get(tagID) || { tag: event.primaryTag, seconds: 0 };
    tagEntry.seconds += span.seconds;
    byTag.set(tagID, tagEntry);
    const appEntry = byApp.get(event.bundleID) || { bundleID: event.bundleID, appName: event.appName, tag: event.primaryTag, seconds: 0 };
    appEntry.seconds += span.seconds;
    byApp.set(event.bundleID, appEntry);
    let cursor = span.start;
    while (cursor < span.end) {
      const date = new Date(cursor);
      const hour = date.getHours();
      const hourEnd = new Date(date);
      hourEnd.setMinutes(60, 0, 0);
      const next = Math.min(span.end, hourEnd.getTime());
      const key = `${hour}:${tagID}`;
      const entry = hourly.get(key) || { hour, tag: event.primaryTag, seconds: 0 };
      entry.seconds += (next - cursor) / 1000;
      hourly.set(key, entry);
      cursor = next;
    }
  }
  return {
    total,
    first: first == null ? null : iso(first),
    last: last == null ? null : iso(last),
    byTag: [...byTag.values()].sort((a, b) => b.seconds - a.seconds),
    byApp: [...byApp.values()].sort((a, b) => b.seconds - a.seconds),
    hourly: [...hourly.values()].sort((a, b) => a.hour - b.hour || (a.tag?.sortOrder ?? 999) - (b.tag?.sortOrder ?? 999))
  };
}

function appRuns(events, start, end) {
  const result = [];
  for (const event of events) {
    const span = clip(event, start, end);
    if (!span) continue;
    const last = result.at(-1);
    if (last && last.bundleID === event.bundleID && last.tag?.id === event.primaryTag?.id && span.start - last.end <= 30_000) {
      last.end = Math.max(last.end, span.end);
    } else {
      result.push({
        start: span.start,
        end: span.end,
        bundleID: event.bundleID,
        appName: event.appName,
        tag: event.primaryTag
      });
    }
  }
  return result;
}

function blocks(events, start, end) {
  const result = [];
  for (const event of events) {
    const span = clip(event, start, end);
    if (!span) continue;
    const last = result.at(-1);
    if (last && last.tag?.id === event.primaryTag?.id && span.start - last.end <= 120_000) {
      last.end = Math.max(last.end, span.end);
      last.events.push({ ...event, start: span.start, end: span.end, seconds: span.seconds });
    } else {
      result.push({
        id: `${event.id}-${span.start}`,
        start: span.start,
        end: span.end,
        tag: event.primaryTag,
        events: [{ ...event, start: span.start, end: span.end, seconds: span.seconds }]
      });
    }
  }
  return result.map((block) => {
    const apps = new Map();
    const items = new Map();
    for (const event of block.events) {
      apps.set(event.appName, (apps.get(event.appName) || 0) + event.seconds);
      if (event.item) {
        const key = `${event.appName}·${event.item.shortLabel}`;
        items.set(key, (items.get(key) || 0) + event.seconds);
      }
    }
    const topApp = [...apps.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    const topItem = [...items.entries()].filter(([key]) => key.startsWith(`${topApp}·`)).sort((a, b) => b[1] - a[1])[0]?.[0];
    return {
      ...block,
      seconds: (block.end - block.start) / 1000,
      title: topItem ? topItem.replace("·", " · ") : topApp
    };
  });
}

function buildTree(events, mode) {
  const leaves = events.map((event) => ({
    tag: event.primaryTag,
    bundleID: event.bundleID,
    appName: event.appName,
    item: event.item,
    project: mode === "projects" ? event.project : null,
    seconds: event.seconds
  }));
  const total = (items) => items.reduce((sum, item) => sum + item.seconds, 0);
  const group = (items, keyFn) => {
    const map = new Map();
    for (const item of items) {
      const key = keyFn(item);
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.values()].sort((a, b) => total(b) - total(a));
  };
  function itemNodes(items, prefix, tag) {
    const withItems = items.filter((item) => item.item);
    if (!withItems.length) return null;
    return group(withItems, (item) => item.item.label).map((items2) => {
      const item = items2[0].item;
      let children = null;
      if (item.kind === "web") {
        const pages = group(items2.filter((entry) => entry.item.page), (entry) => entry.item.page);
        children = pages.length
          ? pages.map((pageGroup) => ({
              id: `${prefix}/${pageGroup[0].item.label}/${pageGroup[0].item.page}`,
              kind: "page",
              label: pageGroup[0].item.page,
              seconds: total(pageGroup),
              tag,
              children: null
            }))
          : null;
      }
      return {
        id: `${prefix}/${item.label}`,
        kind: item.kind,
        label: item.label,
        seconds: total(items2),
        tag,
        children
      };
    });
  }
  function appNodes(items, prefix, tag) {
    return group(items, (item) => item.bundleID).map((items2) => {
      const nodeTag = tag || items2.sort((a, b) => b.seconds - a.seconds)[0]?.tag || null;
      const id = `${prefix}/${items2[0].bundleID}`;
      return {
        id,
        kind: "app",
        label: items2[0].appName,
        seconds: total(items2),
        tag: nodeTag,
        children: itemNodes(items2, id, nodeTag)
      };
    });
  }
  if (mode === "projects") {
    return group(leaves.filter((leaf) => leaf.project), (leaf) => leaf.project.id).map((items) => {
      const project = items[0].project;
      const id = `project-${project.id}`;
      return {
        id,
        kind: "project",
        label: project.name,
        seconds: total(items),
        tag: items.sort((a, b) => b.seconds - a.seconds)[0]?.tag || null,
        children: appNodes(items, id, null)
      };
    });
  }
  if (mode === "by-app") return appNodes(leaves, "app", null);
  return group(leaves, (leaf) => leaf.tag?.id || 0).map((items) => {
    const tag = items[0].tag;
    const id = `tag-${tag?.id || 0}`;
    return {
      id,
      kind: "tag",
      label: tag?.name || "未归类",
      seconds: total(items),
      tag,
      children: appNodes(items, id, tag)
    };
  });
}

function buildLanes(events, background, start, end) {
  const rows = new Map();
  for (const event of events) {
    const span = clip(event, start, end);
    if (!span) continue;
    const key = `tag-${event.primaryTag?.id || 0}`;
    const row = rows.get(key) || { id: key, label: event.primaryTag?.name || "未归类", tag: event.primaryTag, seconds: 0, bars: [] };
    row.seconds += span.seconds;
    row.bars.push({ start: span.start, end: span.end, appName: event.appName, title: event.title, tag: event.primaryTag });
    rows.set(key, row);
  }
  const openRows = new Map();
  for (const event of background.filter((entry) => entry.layer === 4)) {
    const span = clip(event, start, end);
    if (!span) continue;
    const row = openRows.get(event.bundleID) || { id: `open-${event.bundleID}`, label: event.appName, seconds: 0, bars: [] };
    row.seconds += span.seconds;
    row.bars.push({ start: span.start, end: span.end, appName: event.appName, tag: event.primaryTag, faint: true });
    openRows.set(event.bundleID, row);
  }
  const media = [];
  for (const [layer, id, label] of [[1, "audio", "声音"], [2, "mic", "通话与麦克风"]]) {
    const mediaRows = new Map();
    for (const event of background.filter((entry) => entry.layer === layer)) {
      const span = clip(event, start, end);
      if (!span) continue;
      const row = mediaRows.get(event.bundleID) || { id: `media-${id}-${event.bundleID}`, label: `${label} · ${event.appName}`, tag: event.primaryTag, seconds: 0, bars: [] };
      row.seconds += span.seconds;
      row.bars.push({ start: span.start, end: span.end, appName: event.appName, tag: event.primaryTag });
      mediaRows.set(event.bundleID, row);
    }
    media.push(...[...mediaRows.values()].filter((row) => row.seconds >= 20));
  }
  return {
    front: [...rows.values()].sort((a, b) => b.seconds - a.seconds),
    media: media.sort((a, b) => b.seconds - a.seconds),
    open: [...openRows.values()].filter((row) => row.seconds >= 60).sort((a, b) => b.seconds - a.seconds).slice(0, 18)
  };
}

function focusMetrics(events, tags, start, end) {
  const focusIDs = new Set(tags.filter((tag) => tag.role === "focus").map((tag) => tag.id));
  const distractionIDs = new Set(tags.filter((tag) => tag.role === "distraction").map((tag) => tag.id));
  const ordered = [...events].sort((a, b) => a.start - b.start);
  let deepSeconds = 0;
  let focusSeconds = 0;
  let distractionSeconds = 0;
  let switches = 0;
  let runStart = null;
  let previousBundle = null;
  for (const event of ordered) {
    const span = clip(event, start, end);
    if (!span) continue;
    if (previousBundle && previousBundle !== event.bundleID) switches += 1;
    previousBundle = event.bundleID;
    if (focusIDs.has(event.primaryTag?.id)) {
      focusSeconds += span.seconds;
      runStart = runStart == null ? span.start : runStart;
      if ((span.end - runStart) / 60000 >= 25) deepSeconds += span.seconds;
    } else {
      runStart = null;
      if (distractionIDs.has(event.primaryTag?.id)) distractionSeconds += span.seconds;
    }
  }
  const hours = Math.max(1 / 60, (end - start) / 3_600_000);
  return {
    deepSeconds,
    focusSeconds,
    distractionSeconds,
    switches,
    switchesPerHour: switches / hours,
    score: focusSeconds + distractionSeconds > 0 ? Math.round((focusSeconds / (focusSeconds + distractionSeconds)) * 100) : 0
  };
}

function buildReport(events, range, tags) {
  const days = [];
  const heat = new Map();
  const sites = new Map();
  const files = new Map();
  const projects = new Map();
  let total = 0;
  for (const event of events) {
    const span = clip(event, range.start, range.end);
    if (!span) continue;
    total += span.seconds;
    if (event.host) sites.set(event.host, (sites.get(event.host) || 0) + span.seconds);
    if (event.path) files.set(event.path, (files.get(event.path) || 0) + span.seconds);
    if (event.project) projects.set(event.project.name, (projects.get(event.project.name) || 0) + span.seconds);
    let cursor = span.start;
    while (cursor < span.end) {
      const date = new Date(cursor);
      const hourEnd = new Date(date);
      hourEnd.setMinutes(60, 0, 0);
      const next = Math.min(span.end, hourEnd.getTime());
      const dayStart = new Date(date);
      dayStart.setHours(0, 0, 0, 0);
      let day = days.find((entry) => entry.start === dayStart.getTime());
      if (!day) {
        day = { start: dayStart.getTime(), key: dateKey(dayStart.getTime()), total: 0, byTag: new Map() };
        days.push(day);
      }
      day.total += (next - cursor) / 1000;
      const tagEntry = day.byTag.get(event.primaryTag?.id || 0) || { tag: event.primaryTag, seconds: 0 };
      tagEntry.seconds += (next - cursor) / 1000;
      day.byTag.set(event.primaryTag?.id || 0, tagEntry);
      const weekday = (date.getDay() + 6) % 7;
      const key = weekday * 24 + date.getHours();
      heat.set(key, (heat.get(key) || 0) + (next - cursor) / 1000);
      cursor = next;
    }
  }
  days.sort((a, b) => a.start - b.start);
  return {
    total,
    days: days.map((day) => ({ start: day.start, key: day.key, total: day.total, byTag: [...day.byTag.values()].sort((a, b) => b.seconds - a.seconds) })),
    heat: [...heat.entries()].map(([key, seconds]) => ({ weekday: Math.floor(key / 24), hour: key % 24, seconds })),
    sites: [...sites.entries()].map(([label, seconds]) => ({ label, seconds })).sort((a, b) => b.seconds - a.seconds).slice(0, 20),
    files: [...files.entries()].map(([label, seconds]) => ({ label: shortPath(label), path: label, seconds })).sort((a, b) => b.seconds - a.seconds).slice(0, 20),
    projects: [...projects.entries()].map(([label, seconds]) => ({ label, seconds })).sort((a, b) => b.seconds - a.seconds).slice(0, 20)
  };
}

function rangesForPeriod(period, anchorValue) {
  const anchor = anchorValue ? new Date(`${anchorValue}T12:00:00`) : new Date();
  if (Number.isNaN(anchor.getTime())) throw serviceError("日期格式不正确");
  if (period === "month") {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);
    const previous = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1);
    return { start: start.getTime(), end: end.getTime(), previousStart: previous.getTime(), previousEnd: start.getTime() };
  }
  if (period === "year") {
    const start = new Date(anchor.getFullYear(), 0, 1);
    const end = new Date(anchor.getFullYear() + 1, 0, 1);
    const previous = new Date(anchor.getFullYear() - 1, 0, 1);
    return { start: start.getTime(), end: end.getTime(), previousStart: previous.getTime(), previousEnd: start.getTime() };
  }
  const start = startOfWeek(anchor);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const previous = new Date(start);
  previous.setDate(previous.getDate() - 7);
  return { start: start.getTime(), end: end.getTime(), previousStart: previous.getTime(), previousEnd: start.getTime() };
}

export function createTraceService({
  homeDir = os.homedir(),
  configDir = path.join(os.homedir(), ".config", "device-operate"),
  projectRoot = process.cwd(),
  resourcesPath = process.resourcesPath,
  helperPath,
  autoStart = true
} = {}) {
  const databasePath = path.join(configDir, "trace.sqlite");
  const settingsPath = path.join(configDir, "trace-settings.json");
  fsSync.mkdirSync(configDir, { recursive: true });
  if (!fsSync.existsSync(settingsPath)) {
    fsSync.writeFileSync(settingsPath, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, "utf8");
  }
  const db = createDatabase(databasePath);
  seedTags(db);
  let captureProcess = null;
  let captureBuffer = "";
  let stopped = false;
  let restartTimer = null;
  let lastCapture = null;
  let lastSample = null;

  async function ensureConfigDir() {
    await fs.mkdir(configDir, { recursive: true });
  }

  async function readSettings() {
    try {
      const parsed = JSON.parse(await fs.readFile(settingsPath, "utf8"));
      return { ...DEFAULT_SETTINGS, ...parsed, excludedApps: Array.isArray(parsed.excludedApps) ? parsed.excludedApps : DEFAULT_SETTINGS.excludedApps };
    } catch {
      return { ...DEFAULT_SETTINGS, excludedApps: [...DEFAULT_SETTINGS.excludedApps] };
    }
  }

  async function writeSettings(patch) {
    const current = await readSettings();
    const next = { ...current };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (patch[key] !== undefined) next[key] = patch[key];
    }
    next.idleMinutes = Math.max(1, Math.min(60, Number(next.idleMinutes) || 3));
    next.excludedApps = [...new Set((next.excludedApps || []).map(String).filter(Boolean))];
    await ensureConfigDir();
    await fs.writeFile(settingsPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    return next;
  }

  function helperCandidates() {
    return [
      helperPath,
      resourcesPath ? path.join(resourcesPath, "trace-capture") : "",
      path.join(projectRoot, "build", "trace-capture")
    ].filter(Boolean);
  }

  async function findHelper() {
    for (const candidate of helperCandidates()) {
      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) return candidate;
      } catch {
        // Keep looking.
      }
    }
    return null;
  }

  async function requestAccessibility() {
    const helper = await findHelper();
    if (!helper) throw serviceError("轨迹采集组件尚未构建", 409);
    const child = spawn(helper, ["--request-accessibility"], { stdio: "ignore" });
    child.unref();
    return { requested: true };
  }

  function trimLast(to) {
    const last = db.prepare("SELECT id,start,end FROM event WHERE layer=0 ORDER BY id DESC LIMIT 1").get();
    if (!last || Number(last.end) <= to) return;
    db.prepare("UPDATE event SET end=? WHERE id=?").run(Math.max(Number(last.start), Number(to)), Number(last.id));
  }

  function heartbeat(sample, at, forceNew = false) {
    const last = db.prepare("SELECT id,start,end,bundleID,title,path,url FROM event WHERE layer=0 ORDER BY id DESC LIMIT 1").get();
    const same = last && last.bundleID === sample.bundleID
      && (last.title || "") === (sample.title || "")
      && (last.path || "") === (sample.path || "")
      && (last.url || "") === (sample.url || "");
    if (!forceNew && same && at >= Number(last.end) && at - Number(last.end) <= SAMPLE_PULSE_MS) {
      db.prepare("UPDATE event SET end=? WHERE id=?").run(at, Number(last.id));
      return Number(last.id);
    }
    const result = db.prepare("INSERT INTO event(start,end,bundleID,appName,category,title,path,url,layer) VALUES (?,?,?,?,?,?,?,?,0)")
      .run(at, at, sample.bundleID, sample.appName, sample.category || null, sample.title || "", sample.path || null, sample.url || null);
    return Number(result.lastInsertRowid);
  }

  function layerHeartbeat(items, at, layer) {
    for (const app of items) {
      if (!app.bundleID || app.bundleID === "com.apple.loginwindow") continue;
      const last = db.prepare("SELECT id,end FROM event WHERE layer=? AND bundleID=? ORDER BY id DESC LIMIT 1").get(layer, app.bundleID);
      if (last && at >= Number(last.end) && at - Number(last.end) <= SAMPLE_PULSE_MS) {
        db.prepare("UPDATE event SET end=? WHERE id=?").run(at, Number(last.id));
      } else {
        db.prepare("INSERT INTO event(start,end,bundleID,appName,category,title,path,url,layer) VALUES (?,?,?,?,?,'',NULL,NULL,?)")
          .run(at, at, app.bundleID, app.appName || app.bundleID, null, layer);
      }
    }
  }

  function backgroundHeartbeat(openApps, at) {
    layerHeartbeat(openApps, at, 4);
  }

  async function handleSample(line) {
    lastCapture = { ...line, receivedAt: Date.now() };
    lastSample = line.sample;
    if (line.paused || !line.sample) {
      if (line.idleSeconds >= (await readSettings()).idleMinutes * 60) {
        trimLast(Date.now() - line.idleSeconds * 1000);
      }
      return;
    }
    const at = Number(line.at);
    heartbeat(line.sample, at);
    if (Array.isArray(line.openApps)) backgroundHeartbeat(line.openApps, at);
    if (Array.isArray(line.background)) {
      layerHeartbeat(line.background.filter((entry) => entry.layer === 1), at, 1);
      layerHeartbeat(line.background.filter((entry) => entry.layer === 2), at, 2);
    }
  }

  async function startCapture() {
    if (captureProcess) return false;
    const helper = await findHelper();
    if (!helper) return false;
    await ensureConfigDir();
    const child = spawn(helper, ["--config", settingsPath], { stdio: ["ignore", "pipe", "pipe"] });
    captureProcess = child;
    captureBuffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      captureBuffer += chunk;
      const lines = captureBuffer.split("\n");
      captureBuffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          handleSample(parsed).catch(() => {});
        } catch {
          // Ignore partial or diagnostic output.
        }
      }
    });
    child.on("exit", () => {
      captureProcess = null;
      if (!stopped) {
        restartTimer = setTimeout(() => startCapture().catch(() => {}), 2_000);
        restartTimer.unref?.();
      }
    });
    return true;
  }

  function stopCapture() {
    stopped = true;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    captureProcess?.kill("SIGTERM");
    captureProcess = null;
  }

  async function status() {
    const helper = await findHelper();
    const eventCount = Number(db.prepare("SELECT COUNT(*) AS count FROM event").get().count);
    const last = db.prepare("SELECT * FROM event WHERE layer=0 ORDER BY end DESC LIMIT 1").get();
    const settings = await readSettings();
    return {
      helperAvailable: Boolean(helper),
      captureRunning: Boolean(captureProcess),
      trusted: lastCapture?.trusted ?? false,
      paused: settings.paused,
      current: lastSample,
      idleSeconds: lastCapture?.idleSeconds ?? 0,
      eventCount,
      databasePath,
      settingsPath,
      lastEvent: last ? serializeEvent(last) : null,
      settings
    };
  }

  async function dayData(dateValue, query = "") {
    await ensureConfigDir();
    const settings = await readSettings();
    const { start, end } = localDayRange(dateValue);
    const rawFront = rows(db, "SELECT * FROM event WHERE layer=0 AND end>? AND start<? ORDER BY start,id", [start, end]).map(serializeEvent);
    const rawBackground = rows(db, "SELECT * FROM event WHERE layer>0 AND end>? AND start<? ORDER BY start,id", [start, end]).map(serializeEvent);
    const tags = getTags(db);
    const rules = getRules(db);
    const sessions = getSessions(db);
    const goals = getGoals(db);
    const manual = getManualTags(db, rawFront.map((event) => event.id));
    const annotated = annotateEvents(rawFront, tags, rules, sessions, manual, nowMs());
    const needle = String(query || "").trim().toLowerCase();
    const events = needle
      ? annotated.filter((event) => [event.appName, event.title, event.path, event.url].join(" ").toLowerCase().includes(needle))
      : annotated;
    const background = annotateEvents(rawBackground, tags, rules, sessions, [], nowMs());
    const summary = summarize(events, start, end);
    const sessionsRunning = sessions.find((session) => session.end == null) || null;
    return ({
      date: dateKey(start),
      range: { start, end },
      events: events.reverse().map(event => ({ ...event, rangeStart: start, rangeEnd: end })),
      background,
      tags,
      rules,
      sessions,
      runningSession: sessionsRunning,
      goals: goals.map((goal) => {
        const spent = summary.byTag.find((entry) => entry.tag?.id === goal.tagID)?.seconds || 0;
        return { ...goal, spent, progress: goal.minutes > 0 ? spent / (goal.minutes * 60) : 0 };
      }),
      summary,
      blocks: blocks(events, start, end),
      appRuns: appRuns(events, start, end),
      lanes: buildLanes(events, background, start, end),
      trees: {
        "by-tag": buildTree(events, "by-tag"),
        "by-app": buildTree(events, "by-app"),
        projects: buildTree(events, "projects")
      },
      focus: focusMetrics(events, tags, start, end),
      settings
    });
  }

  function reportData(period = "week", anchor = "") {
    const range = rangesForPeriod(period, anchor);
    const tags = getTags(db);
    const rules = getRules(db);
    const sessions = getSessions(db);
    const raw = rows(db, "SELECT * FROM event WHERE layer=0 AND end>? AND start<? ORDER BY start,id", [range.start, range.end]).map(serializeEvent);
    const previousRaw = rows(db, "SELECT * FROM event WHERE layer=0 AND end>? AND start<? ORDER BY start,id", [range.previousStart, range.previousEnd]).map(serializeEvent);
    const events = annotateEvents(raw, tags, rules, sessions, getManualTags(db, raw.map((event) => event.id)), nowMs());
    const previous = annotateEvents(previousRaw, tags, rules, sessions, getManualTags(db, previousRaw.map((event) => event.id)), nowMs());
    const currentReport = buildReport(events, range, tags);
    const previousReport = buildReport(previous, { start: range.previousStart, end: range.previousEnd }, tags);
    const knownDays = new Map(currentReport.days.map((day) => [day.key, day]));
    const filledDays = [];
    for (let cursor = new Date(range.start); cursor.getTime() < range.end; cursor.setDate(cursor.getDate() + 1)) {
      const key = dateKey(cursor);
      filledDays.push(knownDays.get(key) || { start: new Date(cursor).getTime(), key, total: 0, byTag: [] });
    }
    currentReport.days = filledDays;
    const previousTags = new Map(previousReport.days.flatMap((day) => day.byTag).reduce((map, entry) => {
      map.set(entry.tag?.id || 0, (map.get(entry.tag?.id || 0) || 0) + entry.seconds);
      return map;
    }, new Map()));
    const currentTags = new Map(currentReport.days.flatMap((day) => day.byTag).reduce((map, entry) => {
      map.set(entry.tag?.id || 0, (map.get(entry.tag?.id || 0) || 0) + entry.seconds);
      return map;
    }, new Map()));
    const changes = [...currentTags.entries()].map(([id, seconds]) => {
      const tag = tags.find((entry) => entry.id === id) || null;
      return { tag, delta: seconds - (previousTags.get(id) || 0) };
    }).filter((entry) => Math.abs(entry.delta) >= 60).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    return {
      period,
      range,
      report: currentReport,
      previousTotal: previousReport.total,
      review: {
        total: currentReport.total,
        previousTotal: previousReport.total,
        topTag: [...currentTags.entries()].map(([id, seconds]) => ({ tag: tags.find((tag) => tag.id === id) || null, seconds })).sort((a, b) => b.seconds - a.seconds)[0] || null,
        risers: changes.filter((entry) => entry.delta > 0),
        fallers: changes.filter((entry) => entry.delta < 0),
        busiest: [...currentReport.days].sort((a, b) => b.total - a.total)[0] || null,
        focus: focusMetrics(events, tags, range.start, range.end),
        topProject: currentReport.projects[0] || null
      }
    };
  }

  function addManualTag(eventID, tagID, removed) {
    db.prepare("INSERT INTO eventTag(eventID,tagID,removed) VALUES (?,?,?) ON CONFLICT(eventID,tagID) DO UPDATE SET removed=excluded.removed")
      .run(eventID, tagID, removed ? 1 : 0);
  }

  function startSession(tagID, minutes) {
    const running = db.prepare("SELECT id FROM session WHERE end IS NULL LIMIT 1").get();
    if (running) throw serviceError("已有一个专注时段正在运行", 409);
    const tag = db.prepare("SELECT id FROM tag WHERE id=?").get(tagID);
    if (!tag) throw serviceError("标签不存在", 404);
    const at = nowMs();
    const result = db.prepare("INSERT INTO session(tagID,start,end,targetMinutes) VALUES (?,?,NULL,?)")
      .run(tagID, at, minutes ? Math.max(1, Number(minutes)) : null);
    return getSessions(db).find((session) => session.id === Number(result.lastInsertRowid));
  }

  function stopSession() {
    const running = db.prepare("SELECT id,start FROM session WHERE end IS NULL ORDER BY id DESC LIMIT 1").get();
    if (!running) return null;
    db.prepare("UPDATE session SET end=? WHERE id=?").run(Math.max(nowMs(), Number(running.start)), Number(running.id));
    return getSessions(db).find((session) => session.id === Number(running.id));
  }

  function expireSessions() {
    const running = db.prepare("SELECT id,start,targetMinutes FROM session WHERE end IS NULL AND targetMinutes IS NOT NULL").all();
    for (const session of running) {
      const end = Number(session.start) + Number(session.targetMinutes) * 60_000;
      if (Date.now() >= end) db.prepare("UPDATE session SET end=? WHERE id=?").run(end, Number(session.id));
    }
  }

  function manualSession(tagID, from, to) {
    const start = new Date(from).getTime();
    const end = new Date(to).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw serviceError("时段起止时间不正确");
    const tag = db.prepare("SELECT id FROM tag WHERE id=?").get(tagID);
    if (!tag) throw serviceError("标签不存在", 404);
    const result = db.prepare("INSERT INTO session(tagID,start,end) VALUES (?,?,?)").run(tagID, start, end);
    return getSessions(db).find((session) => session.id === Number(result.lastInsertRowid));
  }

  async function updateSettings(patch) {
    const next = await writeSettings(patch);
    return next;
  }

  async function importLegacyData() {
    try {
      const existing = Number(db.prepare("SELECT COUNT(*) AS count FROM event").get().count);
      if (existing > 0) return { imported: 0, skipped: true, source: LEGACY_TRACE_DB };
      const legacy = new DatabaseSync(LEGACY_TRACE_DB, { readOnly: true });
      const legacyEvents = legacy.prepare("SELECT start,end,bundleID,appName,category,title,path,url,layer FROM event").all();
      const insert = db.prepare("INSERT INTO event(start,end,bundleID,appName,category,title,path,url,layer) VALUES (?,?,?,?,?,?,?,?,?)");
      let imported = 0;
      for (const event of legacyEvents) {
        const start = new Date(event.start).getTime();
        const end = new Date(event.end).getTime();
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
        insert.run(start, end, event.bundleID, event.appName, event.category || null, event.title || "", event.path || null, event.url || null, Number(event.layer || 0));
        imported += 1;
      }
      legacy.close();
      return { imported, source: LEGACY_TRACE_DB };
    } catch (error) {
      if (error.code === "ENOENT") return { imported: 0, source: LEGACY_TRACE_DB, missing: true };
      throw serviceError(`导入参考记录失败：${error.message}`, 500);
    }
  }

  async function exportCsv(from, to) {
    const start = from ? new Date(`${from}T00:00:00`).getTime() : localDayRange().start;
    const end = to ? new Date(`${to}T23:59:59`).getTime() : start + DAY_MS;
    const tags = getTags(db);
    const rules = getRules(db);
    const sessions = getSessions(db);
    const raw = rows(db, "SELECT * FROM event WHERE layer=0 AND end>? AND start<? ORDER BY start,id", [start, end]).map(serializeEvent);
    const events = annotateEvents(raw, tags, rules, sessions, getManualTags(db, raw.map((event) => event.id)), nowMs());
    const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const lines = ["start,end,app,title,path,url,tags,seconds"];
    for (const event of events) {
      lines.push([event.startAt, event.endAt, event.appName, event.title, event.path, event.url, event.tags.map((tag) => tag.name).join("|"), Math.round(event.seconds)].map(escape).join(","));
    }
    return lines.join("\n");
  }

  async function eraseAll(confirm) {
    if (confirm !== "ERASE") throw serviceError("请输入 ERASE 以确认清除所有轨迹记录");
    db.exec("DELETE FROM event; DELETE FROM eventTag; DELETE FROM session; DELETE FROM goal;");
    return { erased: true };
  }

  async function demoData() {
    const { start } = localDayRange();
    const tags = getTags(db);
    const tagsByKey = new Map(tags.map((tag) => [tag.key, tag]));
    const insert = db.prepare("INSERT INTO event(start,end,bundleID,appName,category,title,path,url,layer) VALUES (?,?,?,?,?,?,?,?,0)");
    const demos = [
      ["dev", 9, 10.5, "com.openai.codex", "ChatGPT", "public.app-category.developer-tools", "实现本机轨迹存储", `${os.homedir()}/.openclaw/workspace/github/device-operate/server/trace-service.js`, null],
      ["office", 10.5, 11.2, "com.bytedance.macos.feishu", "飞书", "public.app-category.productivity", "产品讨论", null, null],
      ["browse", 11.2, 11.5, "com.google.Chrome", "Google Chrome", "public.app-category.productivity", "GitHub · Trace", null, "https://github.com/lxyeternal/Trace"],
      ["dev", 13.2, 15.4, "com.openai.codex", "ChatGPT", "public.app-category.developer-tools", "轨迹分析接口", `${os.homedir()}/.openclaw/workspace/github/device-operate/server/trace-service.js`, null],
      ["communication", 15.4, 15.8, "com.tencent.xinWeChat", "微信", "public.app-category.social-networking", "沟通", null, null],
      ["design", 16.2, 17.1, "com.figma.Desktop", "Figma", "public.app-category.graphics-design", "轨迹视觉稿", null, "https://figma.com/file/demo"]
    ];
    for (const [key, from, to, bundleID, appName, category, title, filePath, url] of demos) {
      if (!tagsByKey.has(key)) continue;
      insert.run(start + from * 3_600_000, start + to * 3_600_000, bundleID, appName, category, title, filePath, url);
    }
    return { inserted: demos.length };
  }

  if (autoStart) {
    startCapture().catch(() => {});
    const timer = setInterval(expireSessions, 30_000);
    timer.unref?.();
  }

  return {
    status,
    dayData,
    reportData,
    startCapture,
    stopCapture,
    requestAccessibility,
    updateSettings,
    addManualTag,
    startSession,
    stopSession,
    manualSession,
    expireSessions,
    importLegacyData,
    exportCsv,
    eraseAll,
    demoData,
    getTags: () => getTags(db),
    getRules: () => getRules(db),
    getSessions: () => getSessions(db),
    deleteSession: (id) => db.prepare("DELETE FROM session WHERE id=?").run(Number(id)),
    setGoal: (tagID, kind, minutes) => {
      if (!GOAL_KINDS.has(kind)) throw serviceError("目标类型不正确");
      db.prepare("INSERT INTO goal(tagID,kind,minutes) VALUES (?,?,?) ON CONFLICT(tagID) DO UPDATE SET kind=excluded.kind,minutes=excluded.minutes")
        .run(Number(tagID), kind, Math.max(1, Number(minutes) || 1));
    },
    deleteGoal: (tagID) => db.prepare("DELETE FROM goal WHERE tagID=?").run(Number(tagID)),
    deleteEvent: (id) => db.prepare("DELETE FROM event WHERE id=?").run(Number(id)),
    addTag: (payload) => {
      const name = String(payload.name || "").trim();
      if (!name) throw serviceError("标签名称不能为空");
      const colorIndex = Math.max(0, Math.min(7, Number(payload.colorIndex) || 0));
      const role = ["neutral", "focus", "distraction"].includes(payload.role) ? payload.role : "neutral";
      const result = db.prepare("INSERT INTO tag(name,colorIndex,enabled,sortOrder,role) VALUES (?,?,1,?,?)")
        .run(name, colorIndex, getTags(db).length, role);
      const tagID = Number(result.lastInsertRowid);
      if (payload.rule && RULE_FIELDS.has(payload.rule.field) && RULE_OPS.has(payload.rule.op) && payload.rule.value) {
        db.prepare("INSERT INTO rule(tagID,field,op,value,sortOrder) VALUES (?,?,?,?,0)")
          .run(tagID, payload.rule.field, payload.rule.op, String(payload.rule.value));
      }
      return getTags(db).find((tag) => tag.id === tagID);
    },
    updateTag: (id, payload) => {
      const tag = getTags(db).find((entry) => entry.id === Number(id));
      if (!tag) throw serviceError("标签不存在", 404);
      db.prepare("UPDATE tag SET name=?, colorIndex=?, enabled=?, role=?, sortOrder=? WHERE id=?")
        .run(payload.name ?? tag.name, payload.colorIndex ?? tag.colorIndex, payload.enabled === undefined ? (tag.enabled ? 1 : 0) : (payload.enabled ? 1 : 0), payload.role ?? tag.role, payload.sortOrder ?? tag.sortOrder, tag.id);
      return getTags(db).find((entry) => entry.id === tag.id);
    },
    deleteTag: (id) => {
      db.prepare("DELETE FROM tag WHERE id=?").run(Number(id));
    },
    addRule: (payload) => {
      const tagID = Number(payload.tagID);
      if (!getTags(db).some((tag) => tag.id === tagID)) throw serviceError("标签不存在", 404);
      if (!RULE_FIELDS.has(payload.field) || !RULE_OPS.has(payload.op) || !String(payload.value || "").trim()) throw serviceError("规则内容不完整");
      const result = db.prepare("INSERT INTO rule(tagID,field,op,value,sortOrder) VALUES (?,?,?,?,?)")
        .run(tagID, payload.field, payload.op, String(payload.value).trim(), getRules(db).filter((rule) => rule.tagID === tagID).length);
      return getRules(db).find((rule) => rule.id === Number(result.lastInsertRowid));
    },
    deleteRule: (id) => db.prepare("DELETE FROM rule WHERE id=?").run(Number(id)),
    normalizeView,
    formatDuration
  };
}
