import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTerminalGroupService } from "../server/terminal-groups.js";

async function makeService(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-terminal-groups-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createTerminalGroupService({ configDir: path.join(root, "config"), homeDir: root });
  return { root, service };
}

test("terminal groups persist tabs, panes, cwd and commands", async (t) => {
  const { root, service } = await makeService(t);
  const group = await service.create({
    name: "本地开发",
    sourceGroupId: "business-group-1",
    mode: "split",
    tabs: [{
      title: "构建与测试",
      layout: "columns",
      panes: [
        { title: "构建", cwd: root, command: "npm run build" },
        { title: "测试", cwd: root, command: "npm test" }
      ]
    }]
  });
  assert.equal(group.name, "本地开发");
  assert.equal(group.sourceGroupId, "business-group-1");
  assert.equal(group.tabs[0].panes.length, 2);
  assert.equal(group.tabs[0].panes[0].command, "npm run build");
  assert.equal((await service.list()).length, 1);
  const reopened = await service.markOpened(group.id);
  assert.equal(reopened.runCount, 1);
  assert.ok(reopened.lastOpenedAt);
  await service.appendOutput(group.id, group.tabs[0].panes[0].id, Buffer.from("HISTORY_LINE\r\n"));
  const history = await service.readHistory(group.id);
  assert.match(Buffer.from(history.panes[group.tabs[0].panes[0].id].data, "base64").toString("utf8"), /HISTORY_LINE/);
});

test("terminal group definitions can be updated and removed", async (t) => {
  const { root, service } = await makeService(t);
  const group = await service.create({ name: "临时", mode: "tabs", tabs: [{ panes: [{ cwd: root }] }] });
  const updated = await service.update(group.id, {
    name: "发布",
    mode: "tabs",
    tabs: [
      { title: "前端", panes: [{ cwd: root, command: "npm run build" }] },
      { title: "后端", panes: [{ cwd: root, command: "npm test" }] }
    ]
  });
  assert.equal(updated.name, "发布");
  assert.equal(updated.tabs.length, 2);
  assert.equal(updated.tabs[1].panes[0].command, "npm test");
  const renamed = await service.update(group.id, { name: "发布（改名）", description: "更新说明" });
  assert.equal(renamed.name, "发布（改名）");
  assert.equal(renamed.description, "更新说明");
  assert.equal(renamed.tabs.length, 2);
  assert.equal(renamed.tabs[1].panes[0].command, "npm test");
  assert.equal(renamed.createdAt, group.createdAt);
  await service.appendOutput(group.id, group.tabs[0].panes[0].id, Buffer.from("TEMPORARY_HISTORY\n"));
  await service.remove(group.id);
  assert.equal((await service.list()).length, 0);
  assert.deepEqual((await service.readHistory(group.id)).panes, {});
});
