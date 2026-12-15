// Process / application row builders for the 进程管理 workspace.
// Pure functions only: the React layer renders them, node:test covers them.

const PROCESS_SORT_KEYS = [
  "processName",
  "applicationName",
  "user",
  "pid",
  "memoryMb",
  "memoryPercent",
  "cpu",
  "threads",
  "elapsedSeconds",
  "command"
];

function round1(value) {
  return Number((Number(value) || 0).toFixed(1));
}

function normalizeQuery(query) {
  return String(query || "").trim().toLowerCase();
}

function numeric(value) {
  return Number(value) || 0;
}

export function processMatchesQuery(processInfo, query) {
  if (!query) return true;
  return [processInfo.processName, processInfo.applicationName, processInfo.command, processInfo.user, processInfo.pid]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(query);
}

export function compareProcesses(first, second, sort) {
  const firstValue = first[sort.key];
  const secondValue = second[sort.key];
  let result;
  if (typeof firstValue === "number" && typeof secondValue === "number") result = firstValue - secondValue;
  else result = String(firstValue || "").localeCompare(String(secondValue || ""), "zh-CN");
  return (sort.direction === "asc" ? result : -result) || first.pid - second.pid;
}

function ownRow(processInfo) {
  const cpu = round1(processInfo.cpu);
  const memoryMb = round1(processInfo.memoryMb);
  const memoryPercent = round1(processInfo.memoryPercent);
  const threads = numeric(processInfo.threads);
  return {
    ...processInfo,
    kind: "process",
    depth: 0,
    ownCpu: cpu,
    ownMemoryMb: memoryMb,
    ownMemoryPercent: memoryPercent,
    cpu,
    memoryMb,
    memoryPercent,
    childProcessCount: 0,
    subtreeProcessCount: 1,
    subtreeThreads: threads,
    hasChildren: false
  };
}

/**
 * Build the flat, virtualisable row list for the 进程 view.
 * viewMode=tree keeps the parent/child hierarchy and accumulates each node's
 * own usage with every descendant, so a root row shows the subtree total.
 */
export function buildProcessRows(processes, query, sort, viewMode) {
  const items = processes || [];
  const normalizedQuery = normalizeQuery(query);
  if (viewMode === "list") {
    return items
      .filter((processInfo) => processMatchesQuery(processInfo, normalizedQuery))
      .sort((first, second) => compareProcesses(first, second, sort))
      .map((processInfo) => ownRow(processInfo));
  }

  const byPid = new Map(items.map((processInfo) => [processInfo.pid, processInfo]));
  const included = normalizedQuery
    ? new Set(items.filter((processInfo) => processMatchesQuery(processInfo, normalizedQuery)).map((processInfo) => processInfo.pid))
    : new Set(byPid.keys());
  if (normalizedQuery) {
    for (const pid of [...included]) {
      let current = byPid.get(pid);
      const ancestors = new Set();
      while (current && byPid.has(current.parentPid) && !ancestors.has(current.parentPid)) {
        ancestors.add(current.parentPid);
        included.add(current.parentPid);
        current = byPid.get(current.parentPid);
      }
    }
  }

  const childrenOf = new Map();
  const roots = [];
  for (const processInfo of items) {
    if (!included.has(processInfo.pid)) continue;
    if (included.has(processInfo.parentPid) && processInfo.parentPid !== processInfo.pid) {
      const siblings = childrenOf.get(processInfo.parentPid) || [];
      siblings.push(processInfo);
      childrenOf.set(processInfo.parentPid, siblings);
    } else {
      roots.push(processInfo);
    }
  }

  const totals = new Map();
  const pending = new Set();
  const totalsFor = (pid) => {
    const cached = totals.get(pid);
    if (cached) return cached;
    // A malformed parent chain must not hang the sampler-driven page.
    if (pending.has(pid)) return null;
    const processInfo = byPid.get(pid);
    if (!processInfo) return null;
    pending.add(pid);
    let cpu = numeric(processInfo.cpu);
    let memoryMb = numeric(processInfo.memoryMb);
    let memoryPercent = numeric(processInfo.memoryPercent);
    let threads = numeric(processInfo.threads);
    let processCount = 1;
    for (const child of childrenOf.get(pid) || []) {
      const childTotals = totalsFor(child.pid);
      if (!childTotals) continue;
      cpu += childTotals.cpu;
      memoryMb += childTotals.memoryMb;
      memoryPercent += childTotals.memoryPercent;
      threads += childTotals.threads;
      processCount += childTotals.processCount;
    }
    pending.delete(pid);
    const value = {
      cpu: round1(cpu),
      memoryMb: round1(memoryMb),
      memoryPercent: round1(memoryPercent),
      threads,
      processCount
    };
    totals.set(pid, value);
    return value;
  };

  // Sorting must see subtree totals, otherwise a small parent with huge
  // children would sort as if it were idle.
  const aggregateView = (processInfo) => {
    const value = totalsFor(processInfo.pid);
    if (!value) return processInfo;
    return {
      ...processInfo,
      cpu: value.cpu,
      memoryMb: value.memoryMb,
      memoryPercent: value.memoryPercent,
      threads: value.threads
    };
  };
  const sortSiblings = (siblings) => siblings
    .slice()
    .sort((first, second) => compareProcesses(aggregateView(first), aggregateView(second), sort));

  const ordered = [];
  const visited = new Set();
  const visit = (processInfo, depth) => {
    if (visited.has(processInfo.pid)) return;
    visited.add(processInfo.pid);
    const value = totalsFor(processInfo.pid) || { cpu: numeric(processInfo.cpu), memoryMb: numeric(processInfo.memoryMb), memoryPercent: numeric(processInfo.memoryPercent), threads: numeric(processInfo.threads), processCount: 1 };
    const children = sortSiblings(childrenOf.get(processInfo.pid) || []);
    ordered.push({
      ...processInfo,
      kind: "process",
      depth,
      ownCpu: round1(processInfo.cpu),
      ownMemoryMb: round1(processInfo.memoryMb),
      ownMemoryPercent: round1(processInfo.memoryPercent),
      cpu: value.cpu,
      memoryMb: value.memoryMb,
      memoryPercent: value.memoryPercent,
      childProcessCount: children.length,
      subtreeProcessCount: value.processCount,
      subtreeThreads: value.threads,
      hasChildren: children.length > 0
    });
    for (const child of children) visit(child, depth + 1);
  };

  for (const root of sortSiblings(roots)) visit(root, 0);
  for (const processInfo of items) {
    if (included.has(processInfo.pid) && !visited.has(processInfo.pid)) visit(processInfo, 0);
  }
  return ordered;
}

/**
 * Group processes by owning application bundle, accumulating CPU, memory,
 * threads and process count for the 应用 view root rows.
 */
export function aggregateApplications(processes) {
  const groups = new Map();
  for (const processInfo of processes || []) {
    const applicationName = processInfo.applicationName || "系统进程";
    const applicationPath = processInfo.applicationPath || "";
    const id = applicationPath || `name:${applicationName}`;
    let application = groups.get(id);
    if (!application) {
      application = {
        id,
        kind: "application",
        applicationName,
        applicationPath,
        processCount: 0,
        threadCount: 0,
        cpu: 0,
        memoryMb: 0,
        memoryPercent: 0,
        elapsedSeconds: 0,
        elapsed: "",
        users: [],
        processes: []
      };
      groups.set(id, application);
    }
    application.cpu += numeric(processInfo.cpu);
    application.memoryMb += numeric(processInfo.memoryMb);
    application.memoryPercent += numeric(processInfo.memoryPercent);
    application.processCount += 1;
    application.threadCount += numeric(processInfo.threads);
    application.processes.push(processInfo);
    const elapsedSeconds = numeric(processInfo.elapsedSeconds);
    if (elapsedSeconds >= application.elapsedSeconds) {
      application.elapsedSeconds = elapsedSeconds;
      application.elapsed = processInfo.elapsed || application.elapsed;
    }
    if (processInfo.user && !application.users.includes(processInfo.user)) application.users.push(processInfo.user);
  }

  return [...groups.values()].map((application) => {
    const processes = application.processes
      .slice()
      .sort((first, second) => numeric(second.cpu) - numeric(first.cpu)
        || numeric(second.memoryMb) - numeric(first.memoryMb)
        || first.pid - second.pid);
    return {
      ...application,
      processes,
      topProcess: processes[0] || null,
      cpu: round1(application.cpu),
      memoryMb: round1(application.memoryMb),
      memoryPercent: round1(application.memoryPercent),
      userLabel: application.users.length > 1
        ? `${application.users[0]} 等 ${application.users.length} 个用户`
        : (application.users[0] || "—"),
      system: !application.applicationPath,
      searchText: [
        application.applicationName,
        application.applicationPath,
        ...processes.map((processInfo) => [processInfo.processName, processInfo.command, processInfo.user, processInfo.pid].filter(Boolean).join(" "))
      ].join(" ").toLowerCase()
    };
  });
}

export function applicationMatchesQuery(application, normalizedQuery) {
  if (!normalizedQuery) return true;
  return application.searchText.includes(normalizedQuery);
}

export function compareApplications(first, second, sort) {
  const firstValue = first[sort.key];
  const secondValue = second[sort.key];
  let result;
  if (typeof firstValue === "number" && typeof secondValue === "number") result = firstValue - secondValue;
  else result = String(firstValue || "").localeCompare(String(secondValue || ""), "zh-CN");
  return (sort.direction === "asc" ? result : -result) || String(first.id).localeCompare(String(second.id));
}

function compareApplicationProcesses(first, second, sort) {
  const fallback = PROCESS_SORT_KEYS.includes(sort.key) ? sort : { key: "memoryMb", direction: "desc" };
  return compareProcesses(first, second, fallback);
}

/**
 * Flatten applications into virtualisable rows: one root row per application
 * (accumulated) followed by its processes when the group is expanded.
 * A search term always expands the applications it matched.
 */
export function buildApplicationRows(applications, query, sort, expandedIds) {
  const normalizedQuery = normalizeQuery(query);
  const expanded = new Set(expandedIds || []);
  const matched = (applications || []).filter((application) => applicationMatchesQuery(application, normalizedQuery));
  if (normalizedQuery) matched.forEach((application) => expanded.add(application.id));

  const rows = [];
  for (const application of matched.slice().sort((first, second) => compareApplications(first, second, sort))) {
    const isExpanded = expanded.has(application.id);
    rows.push({ ...application, depth: 0, expanded: isExpanded });
    if (!isExpanded) continue;
    for (const processInfo of application.processes.slice().sort((first, second) => compareApplicationProcesses(first, second, sort))) {
      rows.push({
        ...ownRow(processInfo),
        depth: 1,
        applicationId: application.id,
        applicationName: application.applicationName
      });
    }
  }
  return rows;
}
