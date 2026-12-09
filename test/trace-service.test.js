import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTraceService, TRACE_VIEWS } from "../server/trace-service.js";

async function tempService(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-trace-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return createTraceService({ configDir: root, projectRoot: process.cwd(), autoStart: false });
}

test("trace workspace exposes the reference app views", () => {
  assert.deepEqual(TRACE_VIEWS, [
    "overview", "lanes", "timeline", "by-tag", "by-app", "projects", "records",
    "focus", "reports", "tags", "rules", "settings"
  ]);
});

test("demo activity is tagged, summarised and grouped into lanes", async (t) => {
  const service = await tempService(t);
  await service.demoData();
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const day = await service.dayData(key);
  assert.equal(day.events.length, 6);
  assert.ok(day.summary.total > 0);
  assert.ok(day.summary.byTag.some((entry) => entry.tag?.key === "dev"));
  assert.ok(day.lanes.front.length >= 3);
  assert.ok(day.trees["by-tag"].some((node) => node.label === "开发"));
  assert.ok(day.blocks.length > 0);
});

test("reports include every day in the selected period and CSV export", async (t) => {
  const service = await tempService(t);
  await service.demoData();
  const report = service.reportData("week");
  assert.equal(report.report.days.length, 7);
  assert.ok(report.report.total > 0);
  assert.ok(report.review.topTag);
  const csv = await service.exportCsv();
  assert.match(csv, /^start,end,app,title,path,url,tags,seconds/);
});

test("goals and manual focus sessions are stored and applied", async (t) => {
  const service = await tempService(t);
  await service.demoData();
  const tags = service.getTags();
  const dev = tags.find((tag) => tag.key === "dev");
  service.setGoal(dev.id, "atLeast", 30);
  const today = new Date();
  today.setHours(9, 0, 0, 0);
  const from = new Date(today);
  const to = new Date(today.getTime() + 30 * 60_000);
  const session = service.manualSession(dev.id, from.toISOString(), to.toISOString());
  assert.equal(session.tagID, dev.id);
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const day = await service.dayData(key);
  assert.ok(day.goals.some((goal) => goal.tagID === dev.id));
  assert.ok(day.sessions.some((entry) => entry.id === session.id));
});

test("custom tags and rules are persisted", async (t) => {
  const service = await tempService(t);
  const tag = service.addTag({
    name: "写作",
    colorIndex: 2,
    role: "focus",
    rule: { field: "app", op: "equals", value: "com.example.Writer" }
  });
  assert.equal(tag.name, "写作");
  const rules = service.getRules().filter((rule) => rule.tagID === tag.id);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].value, "com.example.Writer");
});
