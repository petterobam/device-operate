import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { createMyCommandService, parseZshHistory } from "../server/my-commands.js";
import { createLocalTerminalService } from "../server/local-terminal.js";

async function makeService(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-commands-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const historyPath = path.join(root, ".zsh_history");
  await fs.writeFile(historyPath, [
    ": 1760000000:0;git status",
    ": 1760000060:0;npm test",
    ": 1760000120:0;npm test",
    ": 1760000180:0;git status"
  ].join("\n"));
  const service = createMyCommandService({
    configDir: path.join(root, "config"),
    homeDir: root,
    env: { HISTFILE: historyPath }
  });
  return { root, historyPath, service };
}

test("zsh history parser preserves extended timestamps and multiline commands", () => {
  const records = parseZshHistory(": 1760000000:0;printf 'one\\ntwo' \\\n  | wc -l\n: 1760000100:0;git status");
  assert.equal(records.length, 2);
  assert.match(records[0].command, /wc -l/);
  assert.equal(records[1].command, "git status");
  assert.equal(records[1].timestamp, new Date(1760000100 * 1000).toISOString());
});

test("command service imports history, aggregates command+cwd, and manages groups", async (t) => {
  const { root, service } = await makeService(t);
  const initialized = await service.initialize();
  assert.equal(initialized.imported, 4);
  assert.equal(initialized.globalIntegration.installed, true);

  const state = await service.getState({ periodDays: 0, limit: 20 });
  assert.equal(state.metrics.executions, 4);
  assert.equal(state.metrics.uniqueCommands, 2);
  assert.equal(state.frequent[0].command, "git status");
  assert.equal(state.frequent[0].count, 2);

  const group = await service.createGroup({ name: "仓库维护", color: "#e56a45" });
  const first = await service.addSavedCommand(group.id, {
    name: "查看状态",
    command: "git status",
    cwd: root,
    tags: ["git", "日常"]
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.command.cwd, root);

  const duplicate = await service.addSavedCommand(group.id, {
    name: "再次添加",
    command: "git status",
    cwd: root
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.command.id, first.command.id);

  const updatedState = await service.getState({ periodDays: 0, limit: 20 });
  assert.equal(updatedState.savedDirectories[0].path, root);
  assert.equal(updatedState.metrics.savedCommands, 1);
});

test("terminal integration logs are ingested with their cwd", async (t) => {
  const { root, service } = await makeService(t);
  await service.initialize({ importHistory: false });
  const group = await service.createGroup({ name: "本机" });
  await service.addSavedCommand(group.id, { name: "测试", command: "npm test", cwd: root });
  const line = [
    Math.floor(Date.now() / 1000),
    Buffer.from(root).toString("base64"),
    Buffer.from("npm test").toString("base64"),
    Buffer.from("session-test").toString("base64")
  ].join("\t");
  await fs.appendFile(service.paths.commandLogPath, `${line}\n`);
  const state = await service.getState({ periodDays: 0, limit: 20 });
  assert.equal(state.recent[0].command, "npm test");
  assert.equal(state.recent[0].cwd, root);
  assert.equal(state.metrics.uniqueDirectories, 1);
});

test("saved command can be edited and moved by command id", async (t) => {
  const { root, service } = await makeService(t);
  await service.initialize({ importHistory: false, installGlobal: false });
  const source = await service.createGroup({ name: "源分组" });
  const target = await service.createGroup({ name: "目标分组" });
  const added = await service.addSavedCommand(source.id, { name: "构建", command: "npm run build", cwd: root });
  const updated = await service.updateSavedCommandById(added.command.id, {
    groupId: target.id,
    name: "构建并测试",
    command: "npm run build && npm test",
    cwd: root,
    tags: ["build"]
  });
  assert.equal(updated.id, added.command.id);
  assert.equal(updated.name, "构建并测试");
  const state = await service.getState({ periodDays: 0 });
  assert.equal(state.groups.find((group) => group.id === source.id).commands.length, 0);
  const moved = state.groups.find((group) => group.id === target.id).commands;
  assert.equal(moved.length, 1);
  assert.equal(moved[0].id, added.command.id);
  assert.equal(moved[0].command, "npm run build && npm test");
});

test("global zsh integration is idempotent, records cwd and can be removed", async (t) => {
  const { root, service } = await makeService(t);
  const rcPath = path.join(root, ".zshrc");
  await fs.writeFile(rcPath, "export EXISTING_SETTING=1\n", "utf8");

  const installed = await service.installGlobalIntegration();
  assert.equal(installed.installed, true);
  assert.equal(installed.repairNeeded, false);
  assert.equal(installed.rcPath, rcPath);
  assert.equal((await fs.stat(path.join(root, ".zshrc.device-operate-backup"))).isFile(), true);
  let rc = await fs.readFile(rcPath, "utf8");
  assert.match(rc, /export EXISTING_SETTING=1/);
  assert.equal((rc.match(/# >>> device-operate command memory >>>/g) || []).length, 1);

  const repeated = await service.installGlobalIntegration();
  assert.equal(repeated.installed, true);
  rc = await fs.readFile(rcPath, "utf8");
  assert.equal((rc.match(/# >>> device-operate command memory >>>/g) || []).length, 1);

  const line = [
    Math.floor(Date.now() / 1000),
    Buffer.from(root).toString("base64"),
    Buffer.from("make build").toString("base64"),
    Buffer.from("global-session").toString("base64"),
    Buffer.from("global-zsh").toString("base64")
  ].join("\t");
  await fs.appendFile(service.paths.commandLogPath, `${line}\n`);
  const state = await service.getState({ periodDays: 0, limit: 20 });
  assert.equal(state.recent[0].command, "make build");
  assert.equal(state.recent[0].cwd, root);
  assert.equal(state.recent[0].source, "global-zsh");

  const removed = await service.uninstallGlobalIntegration();
  assert.equal(removed.installed, false);
  rc = await fs.readFile(rcPath, "utf8");
  assert.doesNotMatch(rc, /device-operate command memory/);
  assert.match(rc, /export EXISTING_SETTING=1/);
});

test("global zsh listener captures commands from a shell outside the app", async (t) => {
  const { root, service } = await makeService(t);
  await fs.writeFile(path.join(root, ".zshrc"), "setopt no_beep\n", "utf8");
  await fs.mkdir(path.join(root, "workspace"));
  await service.installGlobalIntegration();
  const child = spawn("python3", [path.resolve("server/bin/local-terminal-pty.py")], {
    cwd: root,
    env: {
      ...process.env,
      HOME: root,
      ZDOTDIR: root,
      DEVICE_OPERATE_SHELL: "/bin/zsh",
      DEVICE_OPERATE_CWD: root,
      DEVICE_OPERATE_COLS: "100",
      DEVICE_OPERATE_ROWS: "24",
      DEVICE_OPERATE_COMMAND_LOG: "",
      DEVICE_OPERATE_SESSION_ID: "",
      DEVICE_OPERATE_SOURCE: ""
    },
    stdio: ["pipe", "pipe", "pipe"]
  });
  t.after(() => {
    try { child.kill("SIGTERM"); } catch {}
  });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  child.stdin.write(`${JSON.stringify({ t: "d", d: Buffer.from("cd workspace\r").toString("base64") })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  child.stdin.write(`${JSON.stringify({ t: "d", d: Buffer.from("printf EXTERNAL_GLOBAL_OK\r").toString("base64") })}\n`);
  let captured = null;
  for (let attempt = 0; attempt < 40 && !captured; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const state = await service.getState({ periodDays: 0, limit: 20 });
    captured = state.recent.find((item) => item.command.includes("EXTERNAL_GLOBAL_OK"));
  }
  assert.ok(captured, "global preexec should capture an external interactive zsh command");
  assert.equal(captured.cwd, await fs.realpath(path.join(root, "workspace")));
  assert.equal(captured.source, "global-zsh");
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", resolve);
  });
});

test("local terminal service runs a real PTY and streams output", async (t) => {
  const { root, service } = await makeService(t);
  await service.initialize({ importHistory: false });
  const terminal = createLocalTerminalService({
    commandService: service,
    projectRoot: path.resolve("."),
    shellPath: "/bin/sh"
  });
  t.after(() => terminal.dispose());
  const session = await terminal.startSession({ cwd: root, cols: 100, rows: 24, terminalGroupId: "group-test", paneId: "pane-test" });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`terminal output timeout: ${output}`)), 5000);
    terminal.attachSession(session.id, {
      send(event, data) {
        if (event === "data") output += Buffer.from(data.data, "base64").toString("utf8");
        if (output.includes("PTY_TEST_OK")) {
          clearTimeout(timer);
          resolve();
        }
      },
      close() {}
    });
    terminal.sendInput(session.id, "printf PTY_TEST_OK\\r");
  });
  assert.match(output, /PTY_TEST_OK/);
  const liveSession = terminal.getState().sessions.find((item) => item.id === session.id);
  assert.equal(liveSession.terminalGroupId, "group-test");
  assert.equal(liveSession.paneId, "pane-test");
  const history = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("terminal history timeout")), 1000);
    terminal.attachSession(session.id, {
      send(event, data) {
        if (event === "history") {
          clearTimeout(timer);
          resolve(Buffer.from(data.data, "base64").toString("utf8"));
        }
      },
      close() {}
    });
  });
  assert.match(history, /PTY_TEST_OK/);
  const resized = terminal.resizeSession(session.id, 120, 30);
  assert.deepEqual(resized, { cols: 120, rows: 30 });
  terminal.closeSession(session.id);
});

test("local terminal supervisor restores the same live session after the shell exits", async (t) => {
  const { root, service } = await makeService(t);
  await service.initialize({ importHistory: false });
  const workspace = path.join(root, "workspace");
  await fs.mkdir(workspace);
  const workspaceReal = await fs.realpath(workspace);
  const terminal = createLocalTerminalService({
    commandService: service,
    projectRoot: path.resolve("."),
    shellPath: "/bin/zsh",
    shellEnv: { ...process.env, HOME: root }
  });
  t.after(() => terminal.dispose());
  const session = await terminal.startSession({ cwd: root, cols: 100, rows: 24, terminalGroupId: "restart-group", paneId: "restart-pane" });
  let output = "";
  let restarted = false;
  let connectedAgain = false;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`terminal restart timeout: ${output}`)), 10_000);
    terminal.attachSession(session.id, {
      send(event, data) {
        if (event === "data" || event === "stderr") output += Buffer.from(data.data, "base64").toString("utf8");
        if (event === "status" && data.status === "restarting") restarted = true;
        if (event === "status" && data.status === "connected" && restarted) {
          connectedAgain = true;
          terminal.sendInput(session.id, "printf '\\nRESTART_OK:%s\\n' \"$PWD\"\r");
        }
        if (connectedAgain && output.includes("RESTART_OK:/")) {
          clearTimeout(timer);
          resolve();
        }
      },
      close() {}
    });
    setTimeout(() => terminal.sendInput(session.id, "cd workspace\r"), 500);
    setTimeout(() => terminal.sendInput(session.id, "exit\r"), 800);
  });
  assert.match(output, /terminal shell 已退出|终端 shell 已退出/i);
  assert.match(output, /RESTART_OK:\/.*\/workspace/);
  const live = terminal.getState().sessions.find((item) => item.id === session.id);
  assert.equal(live.status, "connected");
  assert.equal(live.generation, 2);
  terminal.closeSession(session.id);
});

test("activating a historical pane seeds the new PTY session with persisted scrollback", async (t) => {
  const { root, service } = await makeService(t);
  await service.initialize({ importHistory: false });
  const terminal = createLocalTerminalService({
    commandService: service,
    projectRoot: path.resolve("."),
    shellPath: "/bin/sh",
    historyStore: {
      readHistory: async () => ({
        panes: { "pane-history": { data: Buffer.from("RESTORED_HISTORY_OK\r\n").toString("base64"), truncated: false } }
      }),
      appendOutput: async () => {}
    }
  });
  t.after(() => terminal.dispose());
  const session = await terminal.startSession({
    cwd: root,
    cols: 100,
    rows: 24,
    terminalGroupId: "history-group",
    paneId: "pane-history"
  });
  const history = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("restored history timeout")), 3000);
    terminal.attachSession(session.id, {
      send(event, data) {
        if (event === "history") {
          clearTimeout(timer);
          resolve(Buffer.from(data.data, "base64").toString("utf8"));
        }
      },
      close() {}
    });
  });
  assert.match(history, /RESTORED_HISTORY_OK/);
  terminal.closeSession(session.id);
});
