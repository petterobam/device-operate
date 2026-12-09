// Native macOS database workspace inspired by the Locus reference client.
//
// Locus itself is a Windows GPUI application, so the Electron app keeps the
// product model (spaces, connections, query tabs, objects, history and guarded
// writes) and implements the macOS-side bridge with Node database drivers.

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import mysql from "mysql2/promise";
import { createClient as createRedisClient } from "redis";

const execFileAsync = promisify(execFile);
const { Client: PostgresClient } = pg;

export const DATABASE_DRIVERS = Object.freeze([
  { id: "sqlite", label: "SQLite", kind: "embedded", defaultPort: null },
  { id: "postgres", label: "PostgreSQL", kind: "server", defaultPort: 5432 },
  { id: "mysql", label: "MySQL / MariaDB", kind: "server", defaultPort: 3306 },
  { id: "redis", label: "Redis", kind: "server", defaultPort: 6379 }
]);

export const DATABASE_VIEWS = Object.freeze([
  { id: "overview", label: "概览" },
  { id: "connections", label: "连接" },
  { id: "query", label: "查询" },
  { id: "objects", label: "对象" },
  { id: "history", label: "历史与收藏" },
  { id: "transfer", label: "导入导出" },
  { id: "administration", label: "服务器管理" },
  { id: "settings", label: "设置" }
]);

const DRIVER_IDS = new Set(DATABASE_DRIVERS.map((driver) => driver.id));
const VIEW_IDS = new Set(DATABASE_VIEWS.map((view) => view.id));
const DEFAULT_SETTINGS = Object.freeze({
  maxRows: 500,
  queryTimeoutMs: 30_000,
  confirmProductionWrites: true,
  historyLimit: 200
});
const DEFAULT_CONNECTION_ID = "local-sqlite";
const KEYCHAIN_SERVICE = "com.device-operate.database";

function serviceError(message, status = 400, code = "database_error") {
  return Object.assign(new Error(message), { status, code });
}

export function normalizeDatabaseView(value) {
  const view = String(value || "").trim().toLowerCase();
  if (!VIEW_IDS.has(view)) throw serviceError("未知的数据库视图", 400, "unknown_view");
  return view;
}

export function normalizeDriver(value) {
  const driver = String(value || "").trim().toLowerCase();
  if (!DRIVER_IDS.has(driver)) throw serviceError("不支持这个数据库类型", 400, "unsupported_driver");
  return driver;
}

export function isReadOnlyStatement(statement) {
  const text = String(statement || "").replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*/g, "").trim();
  if (!text) return true;
  if (/^explain\s+analyze\b/i.test(text)) return false;
  if (/^with\b/i.test(text)) {
    return !/\b(insert|update|delete|merge|create|drop|alter|replace|truncate|grant|revoke)\b/i.test(text);
  }
  if (/^pragma\b/i.test(text)) return !/=/.test(text);
  return /^(select|show|describe|desc|explain|values)\b/i.test(text);
}

export function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let quote = null;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < String(sql || "").length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];

    if (lineComment) {
      current += char;
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      current += char;
      if (char === "*" && next === "/") {
        current += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) {
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "-" && next === "-") {
      current += char + next;
      index += 1;
      lineComment = true;
      continue;
    }
    if (char === "/" && next === "*") {
      current += char + next;
      index += 1;
      blockComment = true;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      current += char;
      quote = char;
      continue;
    }
    if (char === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

export function classifySql(sql) {
  const statements = splitSqlStatements(sql);
  if (!statements.length) throw serviceError("请输入要执行的语句", 400, "empty_sql");
  const writes = statements.filter((statement) => !isReadOnlyStatement(statement));
  return {
    statements,
    mode: writes.length ? "write" : "read",
    writeStatementCount: writes.length
  };
}

const REDIS_READ_COMMANDS = new Set([
  "PING", "ECHO", "INFO", "DBSIZE", "TIME", "TYPE", "TTL", "PTTL", "EXISTS", "SCAN", "KEYS",
  "GET", "MGET", "STRLEN", "HGET", "HMGET", "HGETALL", "HKEYS", "HVALS", "HLEN", "HEXISTS",
  "LRANGE", "LLEN", "LINDEX", "SMEMBERS", "SCARD", "SISMEMBER", "ZRANGE", "ZREVRANGE", "ZCARD",
  "ZSCORE", "XRANGE", "XREVRANGE", "XLEN", "COMMAND"
]);

export function classifyDatabaseCommand(sql, driver) {
  if (driver === "redis") {
    const command = String(parseRedisCommand(sql)[0] || "").toUpperCase();
    return REDIS_READ_COMMANDS.has(command)
      ? { statements: [sql], mode: "read", writeStatementCount: 0 }
      : { statements: [sql], mode: "write", writeStatementCount: 1 };
  }
  return classifySql(sql);
}

export function quoteIdentifier(value) {
  return `"${String(value || "").replaceAll('"', '""')}"`;
}

export function parseCsv(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  if (!source.trim()) throw serviceError("CSV 文件为空", 400, "empty_csv");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((value) => value !== "")) rows.push(row);
  }
  if (rows.length < 2) throw serviceError("CSV 至少需要一行表头和一行数据", 400, "csv_headers_required");

  const columns = rows[0].map((value, index) => value.trim() || `column_${index + 1}`);
  if (new Set(columns).size !== columns.length) throw serviceError("CSV 表头不能重复", 400, "duplicate_csv_headers");
  const data = rows.slice(1).map((values, rowIndex) => {
    if (values.length !== columns.length) {
      throw serviceError(`CSV 第 ${rowIndex + 2} 行列数与表头不一致`, 400, "csv_column_mismatch");
    }
    return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
  });
  return { columns, rows: data, rowCount: data.length };
}

function toJsonValue(value) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `0x${value.toString("hex")}`;
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toJsonValue(entry)]));
  }
  return value;
}

function plainRow(value) {
  return Object.fromEntries(Object.entries(value || {}).map(([key, entry]) => [key, toJsonValue(entry)]));
}

function normalizeResult(columns, rows, extra = {}) {
  return {
    columns: columns.map((column, index) => typeof column === "string" ? column : column?.name || `column_${index + 1}`),
    rows: rows.map(plainRow),
    affectedRows: extra.affectedRows ?? null,
    message: extra.message || null,
    statementCount: extra.statementCount ?? 1,
    truncated: false
  };
}
export function normalizeMysqlQueryResult(result, fields, maxRows = 500) {
  const nestedResult = Array.isArray(result) && result.length > 0 && result.every((entry) => (
    Array.isArray(entry) || (entry && typeof entry === "object" && "affectedRows" in entry)
  ));
  const selected = nestedResult ? result.at(-1) : result;
  const selectedFields = nestedResult && Array.isArray(fields) ? fields.at(-1) : fields;
  const statementCount = nestedResult ? result.length : 1;
  if (Array.isArray(selected)) {
    return normalizeResult((selectedFields || []).map((field) => field.name), selected.slice(0, maxRows), {
      statementCount
    });
  }
  return normalizeResult([], [], {
    affectedRows: selected?.affectedRows ?? null,
    message: selected?.info || "执行完成",
    statementCount
  });
}


function decodeXml(value) {
  return String(value || "")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseXmlAttributes(text) {
  const attributes = {};
  for (const match of String(text || "").matchAll(/([A-Za-z_][\w:-]*)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]] = decodeXml(match[2]);
  }
  return attributes;
}

function xmlText(block, tag) {
  const match = String(block || "").match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? decodeXml(match[1].trim()) : "";
}

function parseJdbcMysqlUrl(value) {
  const match = String(value || "").match(/^jdbc:mysql:\/\/([^/:]+):(\d+)\/([^?]+)/i);
  if (!match) return null;
  return { host: match[1], port: Number(match[2]), database: decodeURIComponent(match[3]) };
}

function parseDataGripSources(dataSourcesXml, localXml = "") {
  const localByName = new Map();
  for (const match of String(localXml || "").matchAll(/<data-source\b([^>]*)>([\s\S]*?)<\/data-source>/g)) {
    const attributes = parseXmlAttributes(match[1]);
    const block = match[2];
    const user = xmlText(block, "user-name");
    const sshBlock = block.match(/<ssh-properties>([\s\S]*?)<\/ssh-properties>/i)?.[1] || "";
    localByName.set(attributes.uuid || attributes.name, {
      user,
      secretStorage: xmlText(block, "secret-storage"),
      sshEnabled: xmlText(sshBlock, "enabled").toLowerCase() === "true"
    });
  }

  const sources = [];
  for (const match of String(dataSourcesXml || "").matchAll(/<data-source\b([^>]*)>([\s\S]*?)<\/data-source>/g)) {
    const attributes = parseXmlAttributes(match[1]);
    const block = match[2];
    const jdbcUrl = xmlText(block, "jdbc-url");
    const parsedUrl = parseJdbcMysqlUrl(jdbcUrl);
    if (!parsedUrl) continue;
    const local = localByName.get(attributes.uuid || attributes.name) || {};
    const sourceName = attributes.name || `${parsedUrl.host}/${parsedUrl.database}`;
    sources.push({
      id: `datagrip-${attributes.uuid || sourceName}`,
      uuid: attributes.uuid || "",
      name: sourceName,
      driver: "mysql",
      driverRef: xmlText(block, "driver-ref") || "mysql.8",
      jdbcUrl,
      host: parsedUrl.host,
      port: parsedUrl.port,
      database: parsedUrl.database,
      user: local.user || "",
      secretStorage: local.secretStorage || "",
      hasStoredPassword: local.secretStorage === "master_key",
      sshEnabled: Boolean(local.sshEnabled)
    });
  }
  return sources;
}

function resolveHomePath(filePath, homeDir) {
  const value = String(filePath || "").trim();
  if (!value) return "";
  if (value === "~") return homeDir;
  if (value.startsWith("~/")) return path.join(homeDir, value.slice(2));
  return path.isAbsolute(value) ? value : path.resolve(homeDir, value);
}

function normalizeConnectionInput(input = {}, existing = null) {
  const driver = normalizeDriver(input.driver ?? existing?.driver);
  const environment = ["local", "development", "production"].includes(input.environment ?? existing?.environment)
    ? (input.environment ?? existing?.environment)
    : "local";
  const name = String(input.name ?? existing?.name ?? "").trim();
  if (!name) throw serviceError("连接名称不能为空", 400, "connection_name_required");

  const requestedReadOnly = Boolean(input.readOnly ?? existing?.readOnly ?? environment === "production");
  const connection = {
    id: existing?.id || input.id || `db_${crypto.randomUUID()}`,
    name,
    driver,
    environment,
    readOnly: environment === "production" ? true : requestedReadOnly,
    color: String(input.color ?? existing?.color ?? "#4f8cff"),
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  if (driver === "sqlite") {
    connection.filePath = String(input.filePath ?? existing?.filePath ?? "").trim();
    if (!connection.filePath) throw serviceError("请选择 SQLite 文件", 400, "sqlite_path_required");
    connection.host = "";
    connection.port = null;
    connection.database = "";
    connection.user = "";
  } else {
    connection.host = String(input.host ?? existing?.host ?? "").trim();
    connection.port = Number(input.port ?? existing?.port ?? DATABASE_DRIVERS.find((item) => item.id === driver)?.defaultPort);
    connection.database = String(input.database ?? existing?.database ?? "").trim();
    connection.user = String(input.user ?? existing?.user ?? "").trim();
    connection.ssl = Boolean(input.ssl ?? existing?.ssl ?? false);
    if (!connection.host) throw serviceError("主机地址不能为空", 400, "host_required");
    if (!Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) {
      throw serviceError("端口必须在 1 到 65535 之间", 400, "invalid_port");
    }
    if (driver !== "redis" && !connection.database) throw serviceError("数据库名称不能为空", 400, "database_required");
  }
  return connection;
}

function publicConnection(connection, unlocked = false) {
  const { secretKey: _secretKey, ...publicValue } = connection;
  return { ...publicValue, hasPassword: Boolean(connection.secretKey), unlocked };
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

async function writeJsonLinesAtomic(filePath, values) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const text = values.map((value) => JSON.stringify(value)).join("\n");
  await fs.writeFile(temporary, text ? `${text}\n` : "", { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

async function appendJsonLine(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

async function readJsonLines(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return text.split("\n").filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function redisUrl(connection) {
  const protocol = connection.ssl ? "rediss" : "redis";
  const user = connection.user ? `${encodeURIComponent(connection.user)}:` : "";
  return `${protocol}://${user}${encodeURIComponent(connection.password || "")}@${connection.host}:${connection.port}/${encodeURIComponent(connection.database || "0")}`;
}

function parseRedisCommand(text) {
  const source = String(text || "").trim();
  if (!source) throw serviceError("请输入 Redis 命令", 400, "empty_redis_command");
  const args = [];
  let current = "";
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\" && source[index + 1]) {
        current += source[index + 1];
        index += 1;
      } else if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current) args.push(current);
  if (!args.length) throw serviceError("请输入 Redis 命令", 400, "empty_redis_command");
  return args;
}

function redisReplyResult(reply) {
  if (Array.isArray(reply) && reply.every((entry) => Array.isArray(entry) && entry.length === 2)) {
    const columns = ["key", "value"];
    return normalizeResult(columns, reply.map(([key, value]) => ({ key, value })));
  }
  if (Array.isArray(reply)) {
    return normalizeResult(["value"], reply.map((value) => ({ value })));
  }
  if (reply && typeof reply === "object") {
    return normalizeResult(Object.keys(reply), [reply]);
  }
  return normalizeResult(["value"], [{ value: reply ?? null }]);
}

export function createKeychainSecretStore({ run = execFileAsync, service = KEYCHAIN_SERVICE } = {}) {
  return {
    async get(id) {
      try {
        const { stdout = "" } = await run("security", ["find-generic-password", "-s", service, "-a", String(id), "-w"], {
          timeout: 10_000,
          maxBuffer: 1024 * 1024
        });
        return stdout.replace(/\n$/, "");
      } catch {
        return null;
      }
    },
    async set(id, password) {
      try {
        await run("security", ["add-generic-password", "-U", "-s", service, "-a", String(id), "-w", String(password)], {
          timeout: 10_000,
          maxBuffer: 1024 * 1024
        });
        return true;
      } catch {
        throw serviceError("无法把密码写入 macOS 钥匙串", 500, "keychain_write_failed");
      }
    },
    async delete(id) {
      try {
        await run("security", ["delete-generic-password", "-s", service, "-a", String(id)], {
          timeout: 10_000,
          maxBuffer: 1024 * 1024
        });
      } catch {
        // Deleting a missing keychain item is idempotent.
      }
    }
  };
}

export function createDatabaseService({
  configDir = path.join(os.homedir(), ".config", "device-operate"),
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
  secretStore = createKeychainSecretStore(),
  now = () => new Date(),
  mysqlModule = mysql,
  postgresModule = pg,
  redisFactory = createRedisClient
} = {}) {
  const connectionsPath = path.join(configDir, "database-connections.json");
  const historyPath = path.join(configDir, "database-history.jsonl");
  const auditPath = path.join(configDir, "database-audit.jsonl");
  const savedPath = path.join(configDir, "database-saved-queries.json");
  const settingsPath = path.join(configDir, "database-settings.json");
  const defaultDatabasePath = path.join(configDir, "my-database.sqlite");
  const unlockedUntil = new Map();
  let connectionState = null;
  let savedState = null;
  let settingsState = null;
  let writeQueue = Promise.resolve();

  function defaultConnection() {
    return {
      id: DEFAULT_CONNECTION_ID,
      name: "本机数据库",
      driver: "sqlite",
      environment: "local",
      readOnly: false,
      color: "#4f8cff",
      filePath: defaultDatabasePath,
      host: "",
      port: null,
      database: "",
      user: "",
      createdAt: now().toISOString(),
      updatedAt: now().toISOString()
    };
  }

  async function loadConnections() {
    if (connectionState) return connectionState;
    const stored = await readJson(connectionsPath, { version: 1, connections: [] });
    const connections = Array.isArray(stored.connections) ? stored.connections : [];
    if (!connections.some((connection) => connection.id === DEFAULT_CONNECTION_ID)) {
      connections.unshift(defaultConnection());
      await writeJsonAtomic(connectionsPath, { version: 1, connections });
    }
    connectionState = connections;
    return connectionState;
  }

  async function saveConnections() {
    await writeJsonAtomic(connectionsPath, { version: 1, connections: connectionState || [] });
  }

  async function loadSettings() {
    if (settingsState) return settingsState;
    settingsState = { ...DEFAULT_SETTINGS, ...(await readJson(settingsPath, {})) };
    return settingsState;
  }

  async function loadSaved() {
    if (savedState) return savedState;
    const stored = await readJson(savedPath, { version: 1, queries: [] });
    savedState = Array.isArray(stored.queries) ? stored.queries : [];
    return savedState;
  }

  function isUnlocked(connection) {
    const until = unlockedUntil.get(connection.id);
    if (!until) return false;
    if (Date.parse(until) <= now().getTime()) {
      unlockedUntil.delete(connection.id);
      return false;
    }
    return true;
  }

  function isProtected(connection) {
    return Boolean(connection.readOnly);
  }

  async function ensureDefaultDatabase() {
    await fs.mkdir(configDir, { recursive: true });
    if (!(await pathExists(defaultDatabasePath))) {
      const database = new DatabaseSync(defaultDatabasePath);
      database.exec(
        "CREATE TABLE IF NOT EXISTS _device_operate_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n" +
        "INSERT OR REPLACE INTO _device_operate_meta (key, value) VALUES ('schema_version', '1');"
      );
      database.close();
    }
  }

  async function findConnection(id) {
    const connections = await loadConnections();
    const connection = connections.find((entry) => entry.id === id || entry.name === id);
    if (!connection) throw serviceError("找不到数据库连接", 404, "connection_not_found");
    return connection;
  }

  async function passwordFor(connection) {
    if (connection.driver === "sqlite") return "";
    return (await secretStore.get(connection.secretKey || connection.id)) || "";
  }

  async function runSqlite(connection, sql, settings) {
    const filePath = resolveHomePath(connection.filePath, homeDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const database = new DatabaseSync(filePath);
    const statements = splitSqlStatements(sql);
    let last = normalizeResult([], []);
    try {
      for (const statement of statements) {
        const prepared = database.prepare(statement);
        const columns = prepared.columns().map((column, index) => column.name || `column_${index + 1}`);
        if (columns.length) {
          const rows = prepared.all().slice(0, Number(settings.maxRows) || DEFAULT_SETTINGS.maxRows);
          last = normalizeResult(columns, rows, { statementCount: statements.length });
        } else {
          const run = prepared.run();
          last = normalizeResult([], [], {
            affectedRows: Number(run.changes || 0),
            message: `执行完成，影响 ${Number(run.changes || 0)} 行`,
            statementCount: statements.length
          });
        }
      }
      return last;
    } finally {
      database.close();
    }
  }

  async function runPostgres(connection, password, sql, settings) {
    const client = new postgresModule.Client({
      host: connection.host,
      port: connection.port,
      database: connection.database,
      user: connection.user,
      password,
      ssl: connection.ssl ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: Math.min(settings.queryTimeoutMs, 15_000)
    });
    try {
      await client.connect();
      await client.query(`SET statement_timeout = ${Math.max(1, Number(settings.queryTimeoutMs) || DEFAULT_SETTINGS.queryTimeoutMs)}`);
      const result = await client.query(sql);
      const selected = Array.isArray(result) ? result.at(-1) : result;
      const columns = (selected.fields || []).map((field) => field.name);
      const rows = (selected.rows || []).slice(0, settings.maxRows);
      if (columns.length) return normalizeResult(columns, rows, { statementCount: Array.isArray(result) ? result.length : 1 });
      return normalizeResult([], [], {
        affectedRows: selected.rowCount ?? null,
        message: selected.command ? `${selected.command} 执行完成` : "执行完成",
        statementCount: Array.isArray(result) ? result.length : 1
      });
    } finally {
      await client.end().catch(() => {});
    }
  }

  async function runMysql(connection, password, sql, settings) {
    const client = await mysqlModule.createConnection({
      host: connection.host,
      port: connection.port,
      database: connection.database || undefined,
      user: connection.user,
      password,
      ssl: connection.ssl ? {} : undefined,
      connectTimeout: Math.min(settings.queryTimeoutMs, 15_000),
      multipleStatements: true
    });
    try {
      const [result, fields] = await client.query({ sql, timeout: settings.queryTimeoutMs });
      return normalizeMysqlQueryResult(result, fields, settings.maxRows);
    } finally {
      await client.end().catch(() => {});
    }
  }

  async function runRedis(connection, password, sql) {
    const client = redisFactory({
      url: redisUrl({ ...connection, password }),
      socket: {
        connectTimeout: 10_000,
        reconnectStrategy: false
      }
    });
    client.on?.("error", () => {});
    try {
      await client.connect();
      const reply = await client.sendCommand(parseRedisCommand(sql));
      return redisReplyResult(reply);
    } finally {
      await client.quit().catch(() => client.disconnect?.());
    }
  }

  async function runDirect(connection, sql, settings, passwordOverride = undefined) {
    const password = passwordOverride !== undefined ? passwordOverride : await passwordFor(connection);
    if (connection.driver === "sqlite") return runSqlite(connection, sql, settings);
    if (connection.driver === "postgres") return runPostgres(connection, password, sql, settings);
    if (connection.driver === "mysql") return runMysql(connection, password, sql, settings);
    if (connection.driver === "redis") return runRedis(connection, password, sql);
    throw serviceError("不支持这个数据库类型", 400, "unsupported_driver");
  }

  async function listConnections() {
    const connections = await loadConnections();
    return connections.map((connection) => publicConnection(connection, isUnlocked(connection)));
  }

  async function saveConnection(input = {}) {
    const connections = await loadConnections();
    const existing = input.id ? connections.find((entry) => entry.id === input.id) : null;
    if (input.id && !existing) throw serviceError("找不到要更新的连接", 404, "connection_not_found");
    const connection = normalizeConnectionInput(input, existing);
    if (existing?.secretKey) connection.secretKey = existing.secretKey;

    if (typeof input.password === "string" && input.password.length) {
      await secretStore.set(connection.secretKey || connection.id, input.password);
      connection.secretKey = connection.secretKey || connection.id;
    } else if (input.copyFromId && !existing) {
      const source = connections.find((entry) => entry.id === input.copyFromId);
      if (source && source.driver === connection.driver) {
        const copiedPassword = await secretStore.get(source.secretKey || source.id);
        if (copiedPassword) {
          await secretStore.set(connection.id, copiedPassword);
          connection.secretKey = connection.id;
        }
      }
    } else if (input.clearPassword) {
      await secretStore.delete(connection.secretKey || connection.id);
      delete connection.secretKey;
    }

    if (existing) Object.assign(existing, connection);
    else connections.push(connection);
    await saveConnections();
    return publicConnection(connection, isUnlocked(connection));
  }

  async function deleteConnection(id) {
    const connections = await loadConnections();
    const index = connections.findIndex((entry) => entry.id === id);
    if (index < 0) throw serviceError("找不到要删除的连接", 404, "connection_not_found");
    if (id === DEFAULT_CONNECTION_ID) throw serviceError("内置本机数据库不能删除", 400, "default_connection_protected");
    const [connection] = connections.splice(index, 1);
    await secretStore.delete(connection.secretKey || connection.id);
    unlockedUntil.delete(id);
    await saveConnections();
    return { deleted: true, id };
  }

  async function discoverDataGripSources({ projectPath } = {}) {
    const root = path.join(homeDir, "DataGripProjects");
    const entries = projectPath
      ? [{ name: path.basename(projectPath), path: projectPath }]
      : (await fs.readdir(root, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({ name: entry.name, path: path.join(root, entry.name) }));

    const projects = [];
    for (const entry of entries) {
      const ideaDir = path.join(entry.path, ".idea");
      const dataSourcesPath = path.join(ideaDir, "dataSources.xml");
      if (!(await pathExists(dataSourcesPath))) continue;
      const localPath = path.join(ideaDir, "dataSources.local.xml");
      const [dataSourcesXml, localXml] = await Promise.all([
        fs.readFile(dataSourcesPath, "utf8"),
        fs.readFile(localPath, "utf8").catch(() => "")
      ]);
      const sources = parseDataGripSources(dataSourcesXml, localXml);
      if (sources.length) {
        projects.push({
          name: entry.name,
          path: entry.path,
          dataSourcesPath,
          sources
        });
      }
    }
    return projects;
  }

  function dataGripEnvironment(source) {
    if (/测试|test|dev/i.test(source.name)) return "development";
    if (/正式|线上|prod/i.test(source.name) || /(?:^|\.)8\.149\.|rds\.aliyuncs\.com/i.test(source.host)) return "production";
    return "local";
  }

  async function importDataGripSources({ projectPath } = {}) {
    const projects = await discoverDataGripSources({ projectPath });
    if (!projects.length) throw serviceError("没有找到可导入的 DataGrip 数据源", 404, "datagrip_sources_not_found");
    const connections = await loadConnections();
    const importedAt = now().toISOString();
    const imported = [];

    for (const project of projects) {
      for (const source of project.sources) {
        const id = source.id;
        const existing = connections.find((entry) => entry.id === id || (source.uuid && entry.dataGripUuid === source.uuid));
        const next = {
          id,
          name: source.name,
          driver: "mysql",
          environment: dataGripEnvironment(source),
          readOnly: true,
          color: "#4478e8",
          host: source.host,
          port: source.port,
          database: source.database,
          user: source.user,
          ssl: false,
          dataGripUuid: source.uuid,
          dataGripProject: project.name,
          dataGripProjectPath: project.path,
          dataGripDriver: source.driverRef,
          dataGripHasStoredPassword: source.hasStoredPassword,
          dataGripSshEnabled: source.sshEnabled,
          source: "datagrip",
          importedAt,
          createdAt: existing?.createdAt || importedAt,
          updatedAt: importedAt
        };
        if (existing) {
          if (existing.secretKey) next.secretKey = existing.secretKey;
          Object.assign(existing, next);
        } else {
          connections.push(next);
        }
        unlockedUntil.delete(id);
        imported.push({ id, name: source.name, environment: next.environment, readOnly: true, hasStoredPassword: source.hasStoredPassword, sshEnabled: source.sshEnabled });
      }
    }

    await saveConnections();
    await appendJsonLine(auditPath, {
      at: importedAt,
      action: "import_datagrip_sources",
      count: imported.length,
      projects: projects.map((project) => project.name)
    });
    return {
      imported,
      count: imported.length,
      projects: projects.map(({ name, path: projectPathValue, sources }) => ({ name, path: projectPathValue, count: sources.length }))
    };
  }

  async function probeConnection(connection, passwordOverride) {
    const started = performance.now();
    const settings = { ...DEFAULT_SETTINGS, maxRows: 5 };
    const result = connection.driver === "redis"
      ? await runDirect(connection, "PING", settings, passwordOverride)
      : await runDirect(connection, connection.driver === "sqlite" ? "SELECT sqlite_version() AS version" : "SELECT 1 AS ok", settings, passwordOverride);
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - started),
      driver: connection.driver,
      sample: result
    };
  }

  async function testConnectionDraft(input = {}) {
    const connections = await loadConnections();
    const existing = input.id ? connections.find((entry) => entry.id === input.id) : null;
    if (input.id && !existing) throw serviceError("找不到要测试的连接", 404, "connection_not_found");
    const connection = normalizeConnectionInput(input, existing);
    if (existing?.secretKey) connection.secretKey = existing.secretKey;
    let passwordOverride;
    if (typeof input.password === "string" && input.password.length) {
      passwordOverride = input.password;
    } else if (input.copyFromId) {
      const source = connections.find((entry) => entry.id === input.copyFromId);
      if (source) passwordOverride = (await secretStore.get(source.secretKey || source.id)) || "";
    } else if (existing) {
      passwordOverride = await passwordFor(existing);
    } else {
      passwordOverride = "";
    }
    return probeConnection(connection, passwordOverride);
  }

  async function testConnection(id) {
    return testConnectionDraft({ id });
  }

  async function unlockWrites(id, minutes = 15) {
    const connection = await findConnection(id);
    const duration = Math.max(1, Math.min(60, Number(minutes) || 15));
    const until = new Date(now().getTime() + duration * 60_000).toISOString();
    unlockedUntil.set(connection.id, until);
    await appendJsonLine(auditPath, {
      at: now().toISOString(),
      action: "unlock_writes",
      connectionId: connection.id,
      connectionName: connection.name,
      minutes: duration,
      until
    });
    return { id: connection.id, unlocked: true, until };
  }

  async function lockWrites(id) {
    const connection = await findConnection(id);
    unlockedUntil.delete(connection.id);
    return { id: connection.id, unlocked: false, until: null };
  }

  async function execute({ connectionId, sql, maxRows } = {}) {
    const connection = await findConnection(connectionId);
    const settings = await loadSettings();
    const classified = classifyDatabaseCommand(sql, connection.driver);
    const unlocked = isUnlocked(connection);
    if (classified.mode === "write" && isProtected(connection) && !unlocked) {
      throw serviceError("这是受保护的连接。请先解锁写入，再执行修改语句。", 423, "write_protected");
    }

    const startedAt = now();
    const started = performance.now();
    const effectiveSettings = {
      ...settings,
      maxRows: Math.max(1, Math.min(5_000, Number(maxRows) || settings.maxRows))
    };
    try {
      const result = await runDirect(connection, sql, effectiveSettings);
      const durationMs = Math.round(performance.now() - started);
      const record = {
        id: `history_${crypto.randomUUID()}`,
        at: startedAt.toISOString(),
        connectionId: connection.id,
        connectionName: connection.name,
        driver: connection.driver,
        sql,
        mode: classified.mode,
        durationMs,
        rowCount: result.rows.length,
        columns: result.columns,
        success: true
      };
      await appendHistory(record);
      if (classified.mode === "write") {
        await appendJsonLine(auditPath, {
          at: now().toISOString(),
          action: "write_query",
          connectionId: connection.id,
          connectionName: connection.name,
          durationMs,
          affectedRows: result.affectedRows,
          sql
        });
      }
      return {
        ...result,
        mode: classified.mode,
        durationMs,
        connection: publicConnection(connection, unlocked),
        executedAt: record.at
      };
    } catch (error) {
      const durationMs = Math.round(performance.now() - started);
      await appendHistory({
        id: `history_${crypto.randomUUID()}`,
        at: startedAt.toISOString(),
        connectionId: connection.id,
        connectionName: connection.name,
        driver: connection.driver,
        sql,
        mode: classified.mode,
        durationMs,
        rowCount: 0,
        columns: [],
        success: false,
        error: error.message
      }).catch(() => {});
      throw serviceError(error.message || "数据库执行失败", 500, "query_failed");
    }
  }

  async function appendHistory(record) {
    const settings = await loadSettings();
    const records = await readJsonLines(historyPath);
    records.push(record);
    const kept = records.slice(-Math.max(20, Math.min(1_000, Number(settings.historyLimit) || DEFAULT_SETTINGS.historyLimit)));
    await writeJsonLinesAtomic(historyPath, kept);
  }

  async function history({ limit = 100 } = {}) {
    const records = await readJsonLines(historyPath);
    return records.slice(-Math.max(1, Math.min(1_000, Number(limit) || 100))).reverse();
  }

  async function clearHistory() {
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(historyPath, "", { mode: 0o600 });
    return { cleared: true };
  }

  async function listSaved() {
    return [...(await loadSaved())].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async function saveQuery(input = {}) {
    const queries = await loadSaved();
    const existing = input.id ? queries.find((entry) => entry.id === input.id) : null;
    const sql = String(input.sql || "").trim();
    const name = String(input.name || "").trim();
    if (!name) throw serviceError("收藏名称不能为空", 400, "saved_name_required");
    if (!sql) throw serviceError("查询内容不能为空", 400, "saved_sql_required");
    const query = {
      id: existing?.id || `saved_${crypto.randomUUID()}`,
      name,
      sql,
      connectionId: input.connectionId || existing?.connectionId || null,
      createdAt: existing?.createdAt || now().toISOString(),
      updatedAt: now().toISOString()
    };
    if (existing) Object.assign(existing, query);
    else queries.push(query);
    savedState = queries;
    await writeJsonAtomic(savedPath, { version: 1, queries });
    return query;
  }

  async function deleteSaved(id) {
    const queries = await loadSaved();
    const index = queries.findIndex((entry) => entry.id === id);
    if (index < 0) throw serviceError("找不到这个收藏", 404, "saved_not_found");
    const [removed] = queries.splice(index, 1);
    savedState = queries;
    await writeJsonAtomic(savedPath, { version: 1, queries });
    return { deleted: true, id: removed.id };
  }

  async function settings() {
    return { ...(await loadSettings()) };
  }

  async function updateSettings(input = {}) {
    const current = await loadSettings();
    const next = {
      ...current,
      maxRows: Math.max(1, Math.min(5_000, Number(input.maxRows ?? current.maxRows))),
      queryTimeoutMs: Math.max(1_000, Math.min(300_000, Number(input.queryTimeoutMs ?? current.queryTimeoutMs))),
      confirmProductionWrites: input.confirmProductionWrites ?? current.confirmProductionWrites,
      historyLimit: Math.max(20, Math.min(1_000, Number(input.historyLimit ?? current.historyLimit)))
    };
    settingsState = next;
    await writeJsonAtomic(settingsPath, next);
    return next;
  }

  async function schema(connectionId) {
    const connection = await findConnection(connectionId);
    if (connection.driver === "sqlite") {
      const database = new DatabaseSync(resolveHomePath(connection.filePath, homeDir), { readOnly: true });
      try {
        const tables = database.prepare(
          "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).all().map((table) => {
          const columns = database.prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`).all().map((column) => ({
            name: column.name,
            type: column.type || "",
            nullable: !column.notnull,
            primaryKey: Boolean(column.pk)
          }));
          return {
            schema: "main",
            name: table.name,
            type: table.type,
            columns
          };
        });
        return { driver: connection.driver, tables };
      } finally {
        database.close();
      }
    }

    const password = await passwordFor(connection);
    if (connection.driver === "postgres") {
      const client = new postgresModule.Client({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? { rejectUnauthorized: false } : false
      });
      try {
        await client.connect();
        const result = await client.query(
          "SELECT table_schema AS schema, table_name AS name, column_name AS column_name, data_type AS data_type, " +
          "is_nullable AS is_nullable FROM information_schema.columns " +
          "WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position"
        );
        const byTable = new Map();
        for (const row of result.rows) {
          const key = `${row.schema}.${row.name}`;
          if (!byTable.has(key)) byTable.set(key, { schema: row.schema, name: row.name, type: "table", columns: [] });
          byTable.get(key).columns.push({ name: row.column_name, type: row.data_type, nullable: row.is_nullable === "YES", primaryKey: false });
        }
        return { driver: connection.driver, tables: [...byTable.values()] };
      } finally {
        await client.end().catch(() => {});
      }
    }

    if (connection.driver === "mysql") {
      const client = await mysqlModule.createConnection({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? {} : undefined
      });
      try {
        const [rows] = await client.query(
          "SELECT table_schema AS `schema`, table_name AS name, column_name AS column_name, column_type AS data_type, " +
          "is_nullable AS is_nullable FROM information_schema.columns " +
          "WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') " +
          "ORDER BY table_schema, table_name, ordinal_position"
        );
        const byTable = new Map();
        for (const row of rows) {
          const key = `${row.schema}.${row.name}`;
          if (!byTable.has(key)) byTable.set(key, { schema: row.schema, name: row.name, type: "table", columns: [] });
          byTable.get(key).columns.push({ name: row.column_name, type: row.data_type, nullable: row.is_nullable === "YES", primaryKey: false });
        }
        return { driver: connection.driver, tables: [...byTable.values()] };
      } finally {
        await client.end().catch(() => {});
      }
    }

    return { driver: connection.driver, tables: [] };
  }

  async function objects(connectionId, query = "") {
    const connection = await findConnection(connectionId);
    const like = `%${String(query || "").trim()}%`;
    if (connection.driver === "sqlite") {
      const database = new DatabaseSync(resolveHomePath(connection.filePath, homeDir), { readOnly: true });
      try {
        return database.prepare(
          "SELECT name, type, sql FROM sqlite_master " +
          "WHERE type IN ('table','view','index','trigger') AND name NOT LIKE 'sqlite_%' " +
          "AND (? = '%%' OR name LIKE ?) ORDER BY type, name LIMIT 500"
        ).all(like, like).map((row) => ({ name: row.name, schema: "main", type: row.type, definition: row.sql }));
      } finally {
        database.close();
      }
    }

    const password = await passwordFor(connection);
    if (connection.driver === "postgres") {
      const client = new postgresModule.Client({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? { rejectUnauthorized: false } : false
      });
      try {
        await client.connect();
        const result = await client.query(
          "SELECT table_schema AS schema, table_name AS name, table_type AS type " +
          "FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') " +
          "AND ($1 = '%%' OR table_name ILIKE $1) ORDER BY table_schema, table_name LIMIT 500",
          [like]
        );
        return result.rows.map((row) => ({ ...row, definition: null }));
      } finally {
        await client.end().catch(() => {});
      }
    }

    if (connection.driver === "mysql") {
      const client = await mysqlModule.createConnection({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? {} : undefined
      });
      try {
        const [rows] = await client.query(
          "SELECT table_schema AS `schema`, table_name AS name, table_type AS type " +
          "FROM information_schema.tables WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') " +
          "AND (? = '%%' OR table_name LIKE ?) ORDER BY table_schema, table_name LIMIT 500",
          [like, like]
        );
        return rows.map((row) => ({ ...row, definition: null }));
      } finally {
        await client.end().catch(() => {});
      }
    }

    const client = redisFactory({
      url: redisUrl({ ...connection, password }),
      socket: { connectTimeout: 10_000, reconnectStrategy: false }
    });
    client.on?.("error", () => {});
    try {
      await client.connect();
      const found = [];
      for await (const key of client.scanIterator({ MATCH: query ? `*${query}*` : "*", COUNT: 200 })) {
        found.push({ name: key, schema: "0", type: await client.type(key), definition: null });
        if (found.length >= 500) break;
      }
      return found;
    } finally {
      await client.quit().catch(() => {});
    }
  }

  async function objectDetail(connectionId, name) {
    if (!String(name || "").trim()) throw serviceError("对象名称不能为空", 400, "object_name_required");
    const connection = await findConnection(connectionId);
    if (connection.driver === "sqlite") {
      const database = new DatabaseSync(resolveHomePath(connection.filePath, homeDir), { readOnly: true });
      try {
        const quoted = quoteIdentifier(name);
        const columns = database.prepare(`PRAGMA table_info(${quoted})`).all();
        const indexes = database.prepare(`PRAGMA index_list(${quoted})`).all();
        const foreignKeys = database.prepare(`PRAGMA foreign_key_list(${quoted})`).all();
        const definition = database.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name)?.sql || null;
        return { name, columns, indexes, foreignKeys, definition };
      } finally {
        database.close();
      }
    }

    const password = await passwordFor(connection);
    if (connection.driver === "postgres") {
      const client = new postgresModule.Client({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? { rejectUnauthorized: false } : false
      });
      try {
        await client.connect();
        const columns = await client.query(
          "SELECT column_name AS name, data_type AS type, is_nullable AS nullable, column_default AS default_value " +
          "FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position",
          [name]
        );
        const indexes = await client.query(
          "SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE tablename = $1 ORDER BY indexname",
          [name]
        );
        return { name, columns: columns.rows, indexes: indexes.rows, foreignKeys: [], definition: null };
      } finally {
        await client.end().catch(() => {});
      }
    }

    if (connection.driver === "mysql") {
      const client = await mysqlModule.createConnection({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? {} : undefined
      });
      try {
        const [columns] = await client.query(
          "SELECT column_name AS name, column_type AS type, is_nullable AS nullable, column_default AS default_value " +
          "FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
          [connection.database, name]
        );
        const [indexes] = await client.query(
          "SELECT index_name AS name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns, non_unique AS non_unique " +
          "FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? GROUP BY index_name, non_unique",
          [connection.database, name]
        );
        return { name, columns, indexes, foreignKeys: [], definition: null };
      } finally {
        await client.end().catch(() => {});
      }
    }

    const client = redisFactory({
      url: redisUrl({ ...connection, password }),
      socket: { connectTimeout: 10_000, reconnectStrategy: false }
    });
    client.on?.("error", () => {});
    try {
      await client.connect();
      const type = await client.type(name);
      const ttl = await client.ttl(name);
      let value = null;
      if (type === "string") value = await client.get(name);
      else if (type === "list") value = await client.lRange(name, 0, 99);
      else if (type === "set") value = await client.sMembers(name);
      else if (type === "hash") value = await client.hGetAll(name);
      else if (type === "zset") value = await client.zRangeWithScores(name, 0, 99);
      else value = await client.xRange(name, "-", "+");
      return { name, type, ttl, value };
    } finally {
      await client.quit().catch(() => {});
    }
  }

  async function administration(connectionId) {
    const connection = await findConnection(connectionId);
    const password = await passwordFor(connection);
    if (connection.driver === "sqlite") {
      const filePath = resolveHomePath(connection.filePath, homeDir);
      const database = new DatabaseSync(filePath, { readOnly: true });
      try {
        const databaseList = database.prepare("PRAGMA database_list").all();
        const pageCount = database.prepare("PRAGMA page_count").get()?.page_count || 0;
        const pageSize = database.prepare("PRAGMA page_size").get()?.page_size || 0;
        return {
          connection: publicConnection(connection, isUnlocked(connection)),
          version: database.prepare("SELECT sqlite_version() AS version").get()?.version,
          filePath,
          databaseList,
          sessions: [{ id: "local", state: "open", detail: "SQLite embedded database" }],
          variables: [
            { name: "page_size", value: pageSize },
            { name: "page_count", value: pageCount },
            { name: "journal_mode", value: database.prepare("PRAGMA journal_mode").get()?.journal_mode },
            { name: "foreign_keys", value: database.prepare("PRAGMA foreign_keys").get()?.foreign_keys }
          ]
        };
      } finally {
        database.close();
      }
    }

    if (connection.driver === "postgres") {
      const client = new postgresModule.Client({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? { rejectUnauthorized: false } : false
      });
      try {
        await client.connect();
        const version = await client.query("SHOW server_version");
        const sessions = await client.query(
          "SELECT pid AS id, usename AS user, datname AS database, client_addr AS client, state, " +
          "ROUND(EXTRACT(EPOCH FROM (now() - query_start))::numeric, 1) AS duration_seconds, query " +
          "FROM pg_stat_activity WHERE pid <> pg_backend_pid() ORDER BY query_start DESC LIMIT 100"
        );
        return {
          connection: publicConnection(connection, isUnlocked(connection)),
          version: version.rows[0]?.server_version,
          sessions: sessions.rows,
          variables: []
        };
      } finally {
        await client.end().catch(() => {});
      }
    }

    if (connection.driver === "mysql") {
      const client = await mysqlModule.createConnection({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? {} : undefined
      });
      try {
        const [[version]] = await client.query("SELECT VERSION() AS version");
        const [sessions] = await client.query(
          "SELECT id, user, host, db AS `database`, command, time AS duration_seconds, state, info AS query FROM information_schema.processlist ORDER BY time DESC"
        );
        return {
          connection: publicConnection(connection, isUnlocked(connection)),
          version: version?.version,
          sessions,
          variables: []
        };
      } finally {
        await client.end().catch(() => {});
      }
    }

    const client = redisFactory({
      url: redisUrl({ ...connection, password }),
      socket: { connectTimeout: 10_000, reconnectStrategy: false }
    });
    client.on?.("error", () => {});
    try {
      await client.connect();
      const info = await client.info();
      return {
        connection: publicConnection(connection, isUnlocked(connection)),
        version: info.match(/redis_version:([^\r\n]+)/)?.[1] || null,
        sessions: [],
        variables: info.split("\n").filter((line) => line && !line.startsWith("#")).slice(0, 200).map((line) => {
          const separator = line.indexOf(":");
          return { name: line.slice(0, separator), value: line.slice(separator + 1) };
        })
      };
    } finally {
      await client.quit().catch(() => {});
    }
  }

  async function insertCsvRows(connection, table, parsed, password) {
    const identifier = quoteIdentifier(table);
    const columns = parsed.columns.map(quoteIdentifier);
    if (connection.driver === "sqlite") {
      const filePath = resolveHomePath(connection.filePath, homeDir);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const database = new DatabaseSync(filePath);
      try {
        database.exec(`CREATE TABLE IF NOT EXISTS ${identifier} (${columns.map((column) => `${column} TEXT`).join(", ")})`);
        database.exec("BEGIN");
        const statement = database.prepare(
          `INSERT INTO ${identifier} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
        );
        for (const row of parsed.rows) statement.run(...parsed.columns.map((column) => row[column] ?? null));
        database.exec("COMMIT");
      } catch (error) {
        try { database.exec("ROLLBACK"); } catch {}
        throw error;
      } finally {
        database.close();
      }
      return;
    }

    if (connection.driver === "postgres") {
      const client = new postgresModule.Client({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? { rejectUnauthorized: false } : false
      });
      try {
        await client.connect();
        await client.query(`CREATE TABLE IF NOT EXISTS ${identifier} (${columns.map((column) => `${column} TEXT`).join(", ")})`);
        await client.query("BEGIN");
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
        for (const row of parsed.rows) {
          await client.query(
            `INSERT INTO ${identifier} (${columns.join(", ")}) VALUES (${placeholders})`,
            parsed.columns.map((column) => row[column] ?? null)
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        await client.end().catch(() => {});
      }
      return;
    }

    if (connection.driver === "mysql") {
      const client = await mysqlModule.createConnection({
        host: connection.host,
        port: connection.port,
        database: connection.database,
        user: connection.user,
        password,
        ssl: connection.ssl ? {} : undefined
      });
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS ${identifier} (${columns.map((column) => `${column} TEXT`).join(", ")})`);
        await client.beginTransaction();
        const placeholders = columns.map(() => "?").join(", ");
        for (const row of parsed.rows) {
          await client.query(
            `INSERT INTO ${identifier} (${columns.join(", ")}) VALUES (${placeholders})`,
            parsed.columns.map((column) => row[column] ?? null)
          );
        }
        await client.commit();
      } catch (error) {
        await client.rollback().catch(() => {});
        throw error;
      } finally {
        await client.end().catch(() => {});
      }
      return;
    }

    throw serviceError("Redis 不支持 CSV 表导入", 400, "csv_import_unsupported");
  }

  async function importCsv({ connectionId, table, csv } = {}) {
    const connection = await findConnection(connectionId);
    const tableName = String(table || "").trim();
    if (!tableName) throw serviceError("请输入目标表名", 400, "table_name_required");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) {
      throw serviceError("表名只能包含字母、数字和下划线，且不能以数字开头", 400, "invalid_table_name");
    }
    if (isProtected(connection) && !isUnlocked(connection)) {
      throw serviceError("这是受保护的连接。请先解锁写入，再导入 CSV。", 423, "write_protected");
    }
    const parsed = parseCsv(csv);
    await insertCsvRows(connection, tableName, parsed, await passwordFor(connection));
    await appendJsonLine(auditPath, {
      at: now().toISOString(),
      action: "import_csv",
      connectionId: connection.id,
      connectionName: connection.name,
      table: tableName,
      rows: parsed.rowCount
    });
    return { table: tableName, columns: parsed.columns, rows: parsed.rowCount };
  }

  async function referenceInfo() {
    let version = null;
    try {
      const cargo = await fs.readFile(path.join(projectRoot, "refs", "locus", "Cargo.toml"), "utf8");
      version = cargo.match(/\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/)?.[1] || null;
    } catch {
      // Packaged builds can run without the reference checkout.
    }
    return {
      name: "Locus",
      repository: "https://github.com/sao-coding/locus",
      version,
      checkout: "refs/locus",
      platformReference: "Windows · Rust + GPUI",
      note: "在 macOS 中复用其工作区、连接、查询、对象、历史、导入导出与受保护写入模型。"
    };
  }

  async function overview() {
    await loadConnections();
    await ensureDefaultDatabase();
    const [connections, recent, saved] = await Promise.all([listConnections(), history({ limit: 12 }), listSaved()]);
    const reference = await referenceInfo();
    return {
      summary: {
        connections: connections.length,
        savedQueries: saved.length,
        recentQueries: recent.length,
        protectedConnections: connections.filter((connection) => connection.readOnly).length
      },
      connections,
      recent,
      saved: saved.slice(0, 5),
      reference,
      views: DATABASE_VIEWS,
      drivers: DATABASE_DRIVERS
    };
  }

  return {
    overview,
    listConnections,
    saveConnection,
    discoverDataGripSources,
    importDataGripSources,
    deleteConnection,
    testConnection,
    testConnectionDraft,
    unlockWrites,
    lockWrites,
    execute,
    history,
    clearHistory,
    listSaved,
    saveQuery,
    deleteSaved,
    settings,
    updateSettings,
    schema,
    objects,
    objectDetail,
    administration,
    importCsv,
    referenceInfo,
    defaultDatabasePath
  };
}
