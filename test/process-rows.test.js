import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateApplications,
  buildApplicationRows,
  buildProcessRows,
  buildProcessRows as rowsFor,
  compareProcesses,
  processMatchesQuery
} from "../src/process-rows.js";

function processRow(overrides) {
  return {
    pid: 1,
    parentPid: 0,
    processName: "proc",
    command: "/bin/proc",
    user: "oyjie",
    threads: 2,
    state: "running",
    elapsed: "01:00",
    elapsedSeconds: 60,
    cpu: 0,
    memoryMb: 0,
    memoryPercent: 0,
    canTerminate: true,
    applicationPath: "",
    applicationName: "系统进程",
    ...overrides
  };
}

const memorySort = { key: "memoryMb", direction: "desc" };

test("list mode filters, sorts and marks every row as a leaf", () => {
  const processes = [
    processRow({ pid: 11, processName: "Codex", memoryMb: 322, cpu: 71.3, applicationName: "Codex", applicationPath: "/Applications/Codex.app" }),
    processRow({ pid: 12, processName: "ChatGPT", memoryMb: 59.6, cpu: 1.9, applicationName: "Codex", applicationPath: "/Applications/Codex.app" }),
    processRow({ pid: 13, processName: "kernel_task", memoryMb: 12, cpu: 0.1 })
  ];

  const rows = buildProcessRows(processes, "", memorySort, "list");
  assert.deepEqual(rows.map((row) => row.pid), [11, 12, 13]);
  assert.deepEqual(rows.map((row) => row.kind), ["process", "process", "process"]);
  assert.equal(rows[0].ownMemoryMb, 322);
  assert.equal(rows[0].subtreeProcessCount, 1);
  assert.equal(rows[0].hasChildren, false);

  const filtered = buildProcessRows(processes, "codex", memorySort, "list");
  assert.deepEqual(filtered.map((row) => row.pid), [11, 12]);
  assert.equal(processMatchesQuery(processes[2], "kernel"), true);
});

test("tree mode accumulates descendants into the parent row", () => {
  const processes = [
    processRow({ pid: 1, parentPid: 0, processName: "launchd", cpu: 0.1, memoryMb: 1, threads: 1 }),
    processRow({ pid: 100, parentPid: 1, processName: "Codex", cpu: 1.5, memoryMb: 10, threads: 4 }),
    processRow({ pid: 200, parentPid: 100, processName: "Codex Helper", cpu: 2, memoryMb: 30, threads: 8 }),
    processRow({ pid: 300, parentPid: 200, processName: "Codex Renderer", cpu: 0.5, memoryMb: 5, threads: 2 })
  ];

  const rows = buildProcessRows(processes, "", memorySort, "tree");
  const root = rows.find((row) => row.pid === 1);
  const codex = rows.find((row) => row.pid === 100);
  const helper = rows.find((row) => row.pid === 200);
  const renderer = rows.find((row) => row.pid === 300);

  assert.equal(root.depth, 0);
  assert.equal(root.memoryMb, 46);
  assert.equal(root.ownMemoryMb, 1);
  assert.equal(root.cpu, 4.1);
  assert.equal(root.subtreeProcessCount, 4);
  assert.equal(root.subtreeThreads, 15);
  assert.equal(root.hasChildren, true);

  assert.equal(codex.depth, 1);
  assert.equal(codex.memoryMb, 45);
  assert.equal(codex.ownMemoryMb, 10);
  assert.equal(codex.cpu, 4);
  assert.equal(codex.ownCpu, 1.5);
  assert.equal(codex.subtreeProcessCount, 3);
  assert.equal(codex.childProcessCount, 1);
  assert.equal(codex.subtreeThreads, 14);

  assert.equal(helper.depth, 2);
  assert.equal(helper.memoryMb, 35);
  assert.equal(helper.ownMemoryMb, 30);
  assert.equal(helper.subtreeProcessCount, 2);

  assert.equal(renderer.depth, 3);
  assert.equal(renderer.hasChildren, false);
  assert.equal(renderer.memoryMb, 5);
  assert.deepEqual(rows.map((row) => row.pid), [1, 100, 200, 300]);
});

test("tree mode sorts siblings by subtree usage, not by the parent's own usage", () => {
  const processes = [
    processRow({ pid: 10, parentPid: 1, processName: "Wrapper", cpu: 0.2, memoryMb: 1 }),
    processRow({ pid: 11, parentPid: 10, processName: "Hungry helper", cpu: 5, memoryMb: 60 }),
    processRow({ pid: 20, parentPid: 1, processName: "Heavy app", cpu: 1, memoryMb: 30 })
  ];

  const rows = buildProcessRows(processes, "", memorySort, "tree");
  assert.deepEqual(rows.map((row) => row.pid), [10, 11, 20]);
  assert.equal(rows[0].memoryMb, 61);
});

test("tree mode survives self-parented and cyclic parent chains", () => {
  const processes = [
    processRow({ pid: 1, parentPid: 2, processName: "A", memoryMb: 5 }),
    processRow({ pid: 2, parentPid: 1, processName: "B", memoryMb: 7 }),
    processRow({ pid: 9, parentPid: 9, processName: "Self", memoryMb: 3 })
  ];

  const rows = buildProcessRows(processes, "", memorySort, "tree");
  assert.equal(rows.length, 3);
  const a = rows.find((row) => row.pid === 1);
  const b = rows.find((row) => row.pid === 2);
  const self = rows.find((row) => row.pid === 9);
  assert.equal(a.memoryMb, 12);
  assert.equal(b.memoryMb, 7);
  assert.equal(self.depth, 0);
  const sorted = rowsFor(processes, "", memorySort, "tree").map((row) => row.pid).sort((first, second) => first - second);
  assert.deepEqual(sorted, [1, 2, 9]);
});

test("a search hit keeps its ancestors so the tree stays connected", () => {
  const processes = [
    processRow({ pid: 1, parentPid: 0, processName: "launchd", memoryMb: 1 }),
    processRow({ pid: 40, parentPid: 1, processName: "loginwindow", memoryMb: 4 }),
    processRow({ pid: 41, parentPid: 40, processName: "WindowServer", memoryMb: 900 })
  ];

  const rows = buildProcessRows(processes, "windowserver", memorySort, "tree");
  assert.deepEqual(rows.map((row) => `${row.pid}@${row.depth}`), ["1@0", "40@1", "41@2"]);
  assert.equal(rows[0].memoryMb, 905);
});

test("applications accumulate their processes, threads and top offender", () => {
  const processes = [
    processRow({ pid: 1, processName: "ChatGPT", memoryMb: 59.6, cpu: 1.9, threads: 68, applicationName: "Codex", applicationPath: "/Applications/Codex.app", user: "oyjie" }),
    processRow({ pid: 2, processName: "Codex (Aperitif Renderer)", memoryMb: 322, cpu: 71.3, threads: 25, applicationName: "Codex", applicationPath: "/Applications/Codex.app", user: "oyjie" }),
    processRow({ pid: 3, processName: "kernel_task", memoryMb: 12, cpu: 0.1, applicationName: "系统进程", applicationPath: "", user: "root" }),
    processRow({ pid: 4, processName: "WindowServer", memoryMb: 940, cpu: 3.4, applicationName: "系统进程", applicationPath: "", user: "root" })
  ];

  const applications = aggregateApplications(processes);
  assert.equal(applications.length, 2);

  const codex = applications.find((application) => application.applicationName === "Codex");
  assert.equal(codex.processCount, 2);
  assert.equal(codex.threadCount, 93);
  assert.equal(codex.memoryMb, 381.6);
  assert.equal(codex.cpu, 73.2);
  assert.equal(codex.memoryPercent, 0);
  assert.equal(codex.topProcess.pid, 2);
  assert.equal(codex.userLabel, "oyjie");
  assert.equal(codex.system, false);

  const system = applications.find((application) => application.applicationName === "系统进程");
  assert.equal(system.id, "name:系统进程");
  assert.equal(system.processCount, 2);
  assert.equal(system.memoryMb, 952);
  assert.equal(system.system, true);
  assert.equal(system.userLabel, "root");
});

test("application rows stay collapsed until expanded, and a search expands the match", () => {
  const processes = [
    processRow({ pid: 1, processName: "ChatGPT", memoryMb: 59.6, cpu: 1.9, applicationName: "Codex", applicationPath: "/Applications/Codex.app" }),
    processRow({ pid: 2, processName: "Codex (Aperitif Renderer)", memoryMb: 322, cpu: 71.3, applicationName: "Codex", applicationPath: "/Applications/Codex.app" }),
    processRow({ pid: 3, processName: "WindowServer", memoryMb: 940, cpu: 3.4, applicationName: "系统进程", applicationPath: "" })
  ];
  const applications = aggregateApplications(processes);

  const collapsed = buildApplicationRows(applications, "", memorySort, new Set());
  assert.deepEqual(collapsed.map((row) => [row.kind, row.depth]), [["application", 0], ["application", 0]]);
  assert.deepEqual(collapsed.map((row) => row.id), ["name:系统进程", "/Applications/Codex.app"]);
  assert.equal(collapsed[0].expanded, false);

  const expanded = buildApplicationRows(applications, "", memorySort, new Set(["/Applications/Codex.app"]));
  assert.deepEqual(expanded.map((row) => [row.kind, row.depth]), [["application", 0], ["application", 0], ["process", 1], ["process", 1]]);
  assert.deepEqual(expanded.slice(2).map((row) => row.pid), [2, 1]);
  assert.equal(expanded[2].applicationId, "/Applications/Codex.app");
  assert.equal(expanded[2].ownMemoryMb, 322);

  // A hit expands the owning application so the matching child is visible.
  const searched = buildApplicationRows(applications, "chatgpt", memorySort, new Set());
  assert.deepEqual(searched.map((row) => row.kind), ["application", "process", "process"]);
  assert.equal(searched[0].expanded, true);
  assert.deepEqual(searched.slice(1).map((row) => row.processName), ["Codex (Aperitif Renderer)", "ChatGPT"]);
});

test("application rows sort by the requested aggregate column", () => {
  const processes = [
    processRow({ pid: 1, processName: "A", memoryMb: 10, cpu: 9, applicationName: "Alpha", applicationPath: "/Applications/Alpha.app" }),
    processRow({ pid: 2, processName: "B", memoryMb: 80, cpu: 1, applicationName: "Beta", applicationPath: "/Applications/Beta.app" }),
    processRow({ pid: 3, processName: "C", memoryMb: 20, cpu: 3, applicationName: "Beta", applicationPath: "/Applications/Beta.app" })
  ];
  const applications = aggregateApplications(processes);

  const byCpu = buildApplicationRows(applications, "", { key: "cpu", direction: "desc" }, new Set());
  assert.deepEqual(byCpu.map((row) => row.applicationName), ["Alpha", "Beta"]);

  const byName = buildApplicationRows(applications, "", { key: "applicationName", direction: "asc" }, new Set());
  assert.deepEqual(byName.map((row) => row.applicationName), ["Alpha", "Beta"]);

  const byCount = buildApplicationRows(applications, "", { key: "processCount", direction: "desc" }, new Set());
  assert.deepEqual(byCount.map((row) => row.applicationName), ["Beta", "Alpha"]);

  const beta = applications.find((application) => application.applicationName === "Beta");
  assert.equal(beta.memoryMb, 100);
  assert.equal(beta.processCount, 2);
});

test("process comparator keeps pid as the stable tie breaker", () => {
  const first = processRow({ pid: 5, memoryMb: 12 });
  const second = processRow({ pid: 7, memoryMb: 12 });
  const ascending = compareProcesses(first, second, { key: "memoryMb", direction: "asc" });
  const descending = compareProcesses(first, second, memorySort);
  assert.ok(ascending < 0, `equal usage must fall back to pid order, got ${ascending}`);
  assert.ok(descending < 0, `equal usage must fall back to pid order, got ${descending}`);
});
