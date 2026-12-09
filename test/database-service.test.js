import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyDatabaseCommand,
  classifySql,
  createDatabaseService,
  isReadOnlyStatement,
  normalizeMysqlQueryResult,
  parseCsv,
  splitSqlStatements
} from "../server/database-service.js";

function memorySecretStore() {
  const values = new Map();
  return {
    async get(id) { return values.get(id) || null; },
    async set(id, value) { values.set(id, value); },
    async delete(id) { values.delete(id); }
  };
}

async function makeService(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-database-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const secretStore = memorySecretStore();
  const service = createDatabaseService({
    configDir: path.join(root, "config"),
    homeDir: root,
    projectRoot: path.resolve("."),
    secretStore
  });
  return { root, service, secretStore };
}

test("SQL statement helpers distinguish reads, writes and quoted semicolons", () => {
  assert.equal(isReadOnlyStatement("select * from notes"), true);
  assert.equal(isReadOnlyStatement("PRAGMA table_info(notes)"), true);
  assert.equal(isReadOnlyStatement("PRAGMA journal_mode = WAL"), false);
  assert.equal(isReadOnlyStatement("with x as (select 1) select * from x"), true);
  assert.equal(isReadOnlyStatement("with x as (delete from notes returning *) select * from x"), false);
  assert.equal(isReadOnlyStatement("EXPLAIN ANALYZE update notes set body = 'x'"), false);

  const statements = splitSqlStatements("select ';' as value; -- keep ;\n update notes set body = 'ok';");
  assert.equal(statements.length, 2);
  assert.equal(classifySql(statements.join(";")).mode, "write");
  assert.equal(classifyDatabaseCommand("GET my-key", "redis").mode, "read");
  assert.equal(classifyDatabaseCommand("PING", "redis").mode, "read");
  assert.equal(classifyDatabaseCommand("SET my-key value", "redis").mode, "write");
});

test("CSV parser supports quotes, escaped quotes and CRLF", () => {
  const parsed = parseCsv('name,note\r\nA,"hello, world"\r\nB,"say ""hi"""\r\n');
  assert.deepEqual(parsed.columns, ["name", "note"]);
  assert.equal(parsed.rowCount, 2);
  assert.equal(parsed.rows[1].note, 'say "hi"');
});

test("database service creates the local database, queries it, and records history", async (t) => {
  const { root, service } = await makeService(t);
  const overview = await service.overview();
  assert.equal(overview.connections[0].id, "local-sqlite");
  assert.equal(overview.reference.name, "Locus");
  assert.ok(await fs.stat(path.join(root, "config", "my-database.sqlite")));

  const created = await service.execute({
    connectionId: "local-sqlite",
    sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)"
  });
  assert.equal(created.mode, "write");

  await service.execute({
    connectionId: "local-sqlite",
    sql: "INSERT INTO notes (body) VALUES ('hello'), ('world')"
  });
  const selected = await service.execute({
    connectionId: "local-sqlite",
    sql: "SELECT id, body FROM notes ORDER BY id"
  });
  assert.equal(selected.mode, "read");
  assert.deepEqual(selected.columns, ["id", "body"]);
  assert.equal(selected.rows.length, 2);
  assert.equal(selected.rows[1].body, "world");

  const schema = await service.schema("local-sqlite");
  const notesTable = schema.tables.find((table) => table.name === "notes");
  assert.equal(notesTable.columns.some((column) => column.name === "body"), true);

  const items = await service.objects("local-sqlite", "notes");
  assert.equal(items.some((item) => item.name === "notes"), true);
  const detail = await service.objectDetail("local-sqlite", "notes");
  assert.equal(detail.columns.some((column) => column.name === "body"), true);

  const history = await service.history();
  assert.equal(history[0].success, true);
  assert.match(history[0].sql, /SELECT id, body/);
});

test("protected connections require an explicit write unlock", async (t) => {
  const { service } = await makeService(t);
  await service.overview();
  await service.saveConnection({
    id: "local-sqlite",
    name: "本机数据库",
    driver: "sqlite",
    environment: "production",
    readOnly: true,
    filePath: service.defaultDatabasePath
  });

  await assert.rejects(
    service.execute({ connectionId: "local-sqlite", sql: "CREATE TABLE guarded (id INTEGER)" }),
    (error) => error.code === "write_protected" && error.status === 423
  );

  const unlock = await service.unlockWrites("local-sqlite", 5);
  assert.equal(unlock.unlocked, true);
  await service.execute({ connectionId: "local-sqlite", sql: "CREATE TABLE guarded (id INTEGER)" });
  await service.lockWrites("local-sqlite");
  await assert.rejects(
    service.execute({ connectionId: "local-sqlite", sql: "DROP TABLE guarded" }),
    /受保护的连接/
  );
});

test("saved queries and CSV import round-trip through the service", async (t) => {
  const { service } = await makeService(t);
  await service.overview();
  const saved = await service.saveQuery({
    name: "全部笔记",
    sql: "SELECT * FROM imported_notes",
    connectionId: "local-sqlite"
  });
  assert.equal((await service.listSaved())[0].name, "全部笔记");
  await service.deleteSaved(saved.id);
  assert.equal((await service.listSaved()).length, 0);

  const imported = await service.importCsv({
    connectionId: "local-sqlite",
    table: "imported_notes",
    csv: "name,note\nA,hello\nB,world\n"
  });
  assert.equal(imported.rows, 2);
  const result = await service.execute({ connectionId: "local-sqlite", sql: "SELECT * FROM imported_notes ORDER BY name" });
  assert.deepEqual(result.rows.map((row) => row.name), ["A", "B"]);
});

test("DataGrip sources import as read-only connection definitions", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-datagrip-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ideaDir = path.join(root, "DataGripProjects", "AIGC数据库", ".idea");
  await fs.mkdir(ideaDir, { recursive: true });
  await fs.writeFile(path.join(ideaDir, "dataSources.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="DataSourceManagerImpl" format="xml" multifile-model="true">
    <data-source source="LOCAL" name="aigc_auth@测试" uuid="test-auth-uuid">
      <driver-ref>mysql.8</driver-ref>
      <jdbc-driver>com.mysql.cj.jdbc.Driver</jdbc-driver>
      <jdbc-url>jdbc:mysql://127.0.0.1:33307/aigc_auth</jdbc-url>
    </data-source>
    <data-source source="LOCAL" name="aigc_auth@正式" uuid="prod-auth-uuid">
      <driver-ref>mysql.8</driver-ref>
      <jdbc-driver>com.mysql.cj.jdbc.Driver</jdbc-driver>
      <jdbc-url>jdbc:mysql://192.168.191.82:3307/aigc_auth</jdbc-url>
    </data-source>
  </component>
</project>`);
  await fs.writeFile(path.join(ideaDir, "dataSources.local.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="dataSourceStorageLocal">
    <data-source name="aigc_auth@测试" uuid="test-auth-uuid">
      <secret-storage>master_key</secret-storage>
      <user-name>root</user-name>
    </data-source>
    <data-source name="aigc_auth@正式" uuid="prod-auth-uuid">
      <secret-storage>master_key</secret-storage>
      <user-name>aigc_root</user-name>
    </data-source>
  </component>
</project>`);

  const service = createDatabaseService({
    configDir: path.join(root, "config"),
    homeDir: root,
    projectRoot: path.resolve("."),
    secretStore: memorySecretStore()
  });
  const projects = await service.discoverDataGripSources();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].sources.length, 2);

  const imported = await service.importDataGripSources();
  assert.equal(imported.count, 2);
  const connections = await service.listConnections();
  const testSource = connections.find((connection) => connection.dataGripUuid === "test-auth-uuid");
  const prodSource = connections.find((connection) => connection.dataGripUuid === "prod-auth-uuid");
  assert.equal(testSource.readOnly, true);
  assert.equal(testSource.environment, "development");
  assert.equal(testSource.user, "root");
  assert.equal(testSource.host, "127.0.0.1");
  assert.equal(testSource.port, 33307);
  assert.equal(prodSource.readOnly, true);
  assert.equal(prodSource.environment, "production");
  assert.equal(prodSource.user, "aigc_root");
});

test("connection drafts can be tested and duplicated with a copied keychain password", async (t) => {
  const { root, service, secretStore } = await makeService(t);
  const sqlitePath = path.join(root, "draft.sqlite");
  const tested = await service.testConnectionDraft({ name: "草稿库", driver: "sqlite", environment: "local", filePath: sqlitePath });
  assert.equal(tested.ok, true);
  assert.equal(tested.driver, "sqlite");

  const source = await service.saveConnection({
    name: "源连接",
    driver: "mysql",
    environment: "development",
    host: "127.0.0.1",
    port: 3306,
    database: "source_db",
    user: "root",
    password: "secret-value"
  });
  const copy = await service.saveConnection({
    name: "源连接副本",
    driver: "mysql",
    environment: "development",
    host: "127.0.0.1",
    port: 3306,
    database: "source_db",
    user: "root",
    copyFromId: source.id
  });
  assert.equal(copy.id === source.id, false);
  assert.equal(await secretStore.get(copy.id), "secret-value");
  assert.equal(copy.hasPassword, true);
});

test("MySQL single and multi statement results keep select rows", () => {
  const single = normalizeMysqlQueryResult([[{ total: 5205 }]], [[{ name: "total" }]], 100);
  assert.deepEqual(single.columns, ["total"]);
  assert.deepEqual(single.rows, [{ total: 5205 }]);
  assert.equal(single.statementCount, 1);

  const multiple = normalizeMysqlQueryResult(
    [[{ first: 1 }], [{ second: 2 }]],
    [[{ name: "first" }], [{ name: "second" }]],
    100
  );
  assert.deepEqual(multiple.columns, ["second"]);
  assert.deepEqual(multiple.rows, [{ second: 2 }]);
  assert.equal(multiple.statementCount, 2);
});
