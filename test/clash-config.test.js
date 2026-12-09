import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  applyManagedConfig,
  createClashConfigService,
  extractWhitelist,
  matchRoute,
  normalizeWhitelist,
  parseRule,
  replaceWhitelistRules
} from "../server/clash-config.js";

test("clash whitelist replaces direct rules without disturbing proxy rules", () => {
  const existing = [
    "DOMAIN-SUFFIX,old.example,DIRECT",
    "DOMAIN-SUFFIX,google.com,PROXY",
    "GEOIP,CN,DIRECT",
    "MATCH,DIRECT"
  ];
  const result = replaceWhitelistRules(existing, [
    { type: "DOMAIN", value: "api.example.com" },
    { type: "IP-CIDR", value: "10.0.0.0/8", noResolve: true }
  ]);
  assert.deepEqual(result, [
    "DOMAIN,api.example.com,DIRECT",
    "DOMAIN-SUFFIX,google.com,PROXY",
    "GEOIP,CN,DIRECT",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "MATCH,DIRECT"
  ]);
});

test("clash rule parser and whitelist extraction ignore complex rules", () => {
  assert.deepEqual(parseRule("DOMAIN-SUFFIX,example.com,DIRECT,no-resolve"), {
    raw: "DOMAIN-SUFFIX,example.com,DIRECT,no-resolve",
    type: "DOMAIN-SUFFIX",
    value: "example.com",
    target: "DIRECT",
    options: ["no-resolve"]
  });
  assert.deepEqual(extractWhitelist([
    "DOMAIN,example.com,DIRECT",
    "AND,((DOMAIN,a.com),(NETWORK,tcp)),PROXY",
    "MATCH,DIRECT"
  ]), [
    { type: "DOMAIN", value: "example.com", target: "DIRECT", noResolve: false }
  ]);
});

test("clash whitelist validates CIDR and deduplicates", () => {
  assert.deepEqual(normalizeWhitelist([
    { type: "domain", value: "Example.com" },
    { type: "DOMAIN", value: "example.com" },
    { type: "IP-CIDR", value: "192.168.0.0/16", noResolve: true }
  ]), [
    { type: "DOMAIN", value: "Example.com", target: "DIRECT", noResolve: false },
    { type: "IP-CIDR", value: "192.168.0.0/16", target: "DIRECT", noResolve: true }
  ]);
  assert.throws(() => normalizeWhitelist([{ type: "IP-CIDR", value: "999.1.1.1/24" }]), /有效的 IPv4 CIDR/);
});

test("clash route preview follows ordered rules", () => {
  const route = matchRoute([
    "DOMAIN-SUFFIX,example.com,DIRECT",
    "DOMAIN-KEYWORD,google,PROXY",
    "MATCH,REJECT"
  ], "https://docs.example.com/path");
  assert.equal(route.matched.type, "DOMAIN-SUFFIX");
  assert.equal(route.matched.target, "DIRECT");
  const fallback = matchRoute(["DOMAIN-SUFFIX,example.com,DIRECT", "MATCH,REJECT"], "other.test");
  assert.equal(fallback.matched.type, "MATCH");
  assert.equal(fallback.matched.target, "REJECT");
});

test("clash managed config updates core settings and preserves secret locally", () => {
  const document = applyManagedConfig({
    secret: "keep-me",
    "external-controller": "127.0.0.1:9090",
    dns: { nameserver: ["1.1.1.1"] },
    tun: { stack: "gvisor" },
    rules: ["GEOIP,CN,DIRECT", "MATCH,PROXY"]
  }, {
    mixedPort: 7897,
    mode: "rule",
    logLevel: "warning",
    allowLan: true,
    dnsEnabled: true,
    tunEnabled: true
  }, [{ type: "DOMAIN-SUFFIX", value: "corp.example" }]);
  assert.equal(document["mixed-port"], 7897);
  assert.equal(document["allow-lan"], true);
  assert.deepEqual(document.dns, { nameserver: ["1.1.1.1"], enable: true });
  assert.deepEqual(document.tun, { stack: "gvisor", enable: true });
  assert.deepEqual(document.rules, ["GEOIP,CN,DIRECT", "DOMAIN-SUFFIX,corp.example,DIRECT", "MATCH,PROXY"]);
  assert.equal(document.secret, "keep-me");
});

test("clash config service saves atomically with a backup and hides secret from preview", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-clash-"));
  const configDirectory = path.join(home, ".config", "mihomo");
  const configPath = path.join(configDirectory, "config.yaml");
  await fs.mkdir(configDirectory, { recursive: true });
  await fs.writeFile(configPath, [
    "mixed-port: 7890",
    "mode: rule",
    "secret: do-not-return",
    "proxies: []",
    "rules:",
    "  - DOMAIN-SUFFIX,old.example,DIRECT",
    "  - MATCH,PROXY",
    ""
  ].join("\n"));
  const service = createClashConfigService({ homeDir: home, run: async () => ({ stdout: "" }) });
  const state = await service.getState();
  assert.equal(state.configExists, true);
  assert.equal(state.settings.mixedPort, 7890);
  assert.equal(state.whitelist.length, 1);

  const preview = await service.preview({
    configId: state.configId,
    settings: { ...state.settings, mixedPort: 7897 },
    whitelist: [{ type: "DOMAIN-SUFFIX", value: "new.example" }],
    sampleHost: "new.example"
  });
  assert.match(preview.yaml, /mixed-port: 7897/);
  assert.doesNotMatch(preview.yaml, /do-not-return/);
  assert.equal(preview.route.matched.target, "DIRECT");

  const saved = await service.save({
    configId: state.configId,
    settings: { ...state.settings, mixedPort: 7897 },
    whitelist: [{ type: "DOMAIN-SUFFIX", value: "new.example" }]
  });
  const content = await fs.readFile(configPath, "utf8");
  assert.match(content, /mixed-port: 7897/);
  assert.match(content, /new\.example/);
  assert.match(content, /secret: do-not-return/);
  assert.equal(saved.backupPath, `${configPath}.device-operate.bak`);
  assert.match(await fs.readFile(saved.backupPath, "utf8"), /old\.example/);
});
