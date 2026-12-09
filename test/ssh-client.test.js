import assert from "node:assert/strict";
import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import {
  createSshClientService,
  fingerprintFromDigestHex,
  linkOpenSshProxyJumps,
  normalizeForward,
  normalizeProfile,
  profileToOpenSsh,
  proxyJumpAlias
} from "../server/ssh-client.js";

const { Server } = ssh2;
const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp;

test("normalizeProfile applies safe defaults and trims metadata", () => {
  const profile = normalizeProfile({
    name: "  Production Web  ",
    host: "10.0.0.8",
    port: "2222",
    username: " deploy ",
    tags: ["web", " web ", "prod"],
    keepaliveSeconds: 45,
    authMethod: "key",
    privateKeyPath: "~/.ssh/id_ed25519"
  });
  assert.equal(profile.name, "Production Web");
  assert.equal(profile.port, 2222);
  assert.equal(profile.username, "deploy");
  assert.deepEqual(profile.tags, ["web", "prod"]);
  assert.equal(profile.authMethod, "key");
  assert.equal(profile.keepaliveSeconds, 45);
  assert.match(profile.id, /^[a-zA-Z0-9-]+$/);
});

test("normalizeProfile rejects malformed host and port values", () => {
  assert.throws(() => normalizeProfile({ name: "bad", host: "has space" }), /主机地址/);
  assert.throws(() => normalizeProfile({ name: "bad", host: "example.com", port: 70000 }), /端口/);
});

test("profileToOpenSsh imports HostName, User, Port and IdentityFile", () => {
  const profile = profileToOpenSsh({
    host: "production-web",
    patterns: ["production-web"],
    options: [
      { key: "HostName", value: "web.internal.example" },
      { key: "User", value: "deploy" },
      { key: "Port", value: "2202" },
      { key: "IdentityFile", value: "~/.ssh/prod_ed25519" },
      { key: "ServerAliveInterval", value: "30" }
    ]
  });
  assert.equal(profile.name, "production-web");
  assert.equal(profile.host, "web.internal.example");
  assert.equal(profile.port, 2202);
  assert.equal(profile.username, "deploy");
  assert.equal(profile.authMethod, "key");
  assert.match(profile.privateKeyPath, /\.ssh\/prod_ed25519$/);
  assert.equal(profile.keepaliveSeconds, 30);
  assert.equal(profile.source, "openssh");
});

test("OpenSSH hosts without IdentityFile fall back to auto authentication", () => {
  const profile = profileToOpenSsh({
    host: "jump",
    patterns: ["jump"],
    options: [
      { key: "HostName", value: "120.26.150.249" },
      { key: "User", value: "jump" },
      { key: "Port", value: "59316" }
    ]
  });
  assert.equal(profile.authMethod, "auto");
});

test("ProxyJump aliases accept user, port and bracketed IPv6 forms", () => {
  assert.equal(proxyJumpAlias("jump"), "jump");
  assert.equal(proxyJumpAlias("ops@jump:2222"), "jump");
  assert.equal(proxyJumpAlias("[2001:db8::1]:2222"), "2001:db8::1");
  assert.equal(proxyJumpAlias("jump,backup"), "jump");
  assert.equal(proxyJumpAlias("none"), "");
});

test("OpenSSH import resolves ProxyJump aliases to saved profile ids", () => {
  const jump = profileToOpenSsh({
    host: "jump",
    patterns: ["jump"],
    options: [
      { key: "HostName", value: "120.26.150.249" },
      { key: "User", value: "jump" }
    ]
  });
  const target = profileToOpenSsh({
    host: "huace-tuiliji_jump_inner",
    patterns: ["huace-tuiliji_jump_inner"],
    options: [
      { key: "HostName", value: "192.168.1.5" },
      { key: "User", value: "root" },
      { key: "ProxyJump", value: "jump" }
    ]
  });
  assert.equal(target.proxyJump, "jump");
  const linked = linkOpenSshProxyJumps([jump, target], [
    {
      host: "huace-tuiliji_jump_inner",
      patterns: ["huace-tuiliji_jump_inner"],
      options: [{ key: "ProxyJump", value: "jump" }]
    }
  ]);
  const linkedTarget = linked.profiles.find((profile) => profile.name === "huace-tuiliji_jump_inner");
  const linkedJump = linked.profiles.find((profile) => profile.name === "jump");
  assert.equal(linked.changed, true);
  assert.equal(linkedTarget.jumpProfileId, linkedJump.id);
});

test("forward normalization validates endpoint fields", () => {
  const rule = normalizeForward({
    name: "Database",
    type: "local",
    profileId: "profile-1",
    listenPort: 15432,
    remoteHost: "127.0.0.1",
    remotePort: 5432
  });
  assert.equal(rule.type, "local");
  assert.equal(rule.listenPort, 15432);
  assert.throws(() => normalizeForward({ name: "bad", profileId: "p", type: "local", listenPort: 8080 }), /目标端口/);
});

test("fingerprint conversion uses the OpenSSH SHA256 representation", () => {
  const digest = crypto.createHash("sha256").update("host-key").digest("hex");
  const fingerprint = fingerprintFromDigestHex(digest);
  assert.match(fingerprint, /^SHA256:[A-Za-z0-9+/]+$/);
  assert.equal(fingerprint.endsWith("="), false);
});

test("SSH service negotiates a host key and opens an interactive shell", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-ssh-test-"));
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const echoServer = net.createServer((socket) => socket.pipe(socket));
  await new Promise((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
  const echoPort = echoServer.address().port;
  const server = new Server({ hostKeys: [keyPair.privateKey] }, (client) => {
    client.on("authentication", (context) => {
      if (context.method === "password" && context.password === "secret") context.accept();
      else context.reject(["password"]);
    });
    client.on("ready", () => {
      client.on("tcpip", (accept, reject, info) => {
        const stream = accept();
        const target = net.createConnection(info.destPort, info.destIP);
        target.on("error", () => stream.end());
        stream.pipe(target).pipe(stream);
      });
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (acceptPty) => acceptPty?.());
        session.on("shell", (acceptShell) => {
          const stream = acceptShell();
          stream.write("ready-shell\r\n");
          stream.on("data", (chunk) => stream.write(chunk));
        });
        session.on("sftp", (acceptSftp) => {
          const sftp = acceptSftp();
          let readdirSent = false;
          sftp.on("REALPATH", (reqId, remotePath) => {
            const name = remotePath === "/" ? "/" : remotePath;
            sftp.name(reqId, [{ filename: name, longname: name, attrs: { mode: fsConstants.S_IFDIR | 0o755 } }]);
          });
          sftp.on("OPENDIR", (reqId) => sftp.handle(reqId, Buffer.from([1])));
          sftp.on("READDIR", (reqId) => {
            if (readdirSent) return sftp.status(reqId, STATUS_CODE.EOF);
            readdirSent = true;
            sftp.name(reqId, [
              { filename: "readme.txt", longname: "-rw-r--r-- 1 tester tester 12 Jan 1 00:00 readme.txt", attrs: { size: 12, mode: fsConstants.S_IFREG | 0o644, mtime: Math.floor(Date.now() / 1000) } }
            ]);
          });
          sftp.on("STAT", (reqId, remotePath) => {
            const directory = remotePath === "/";
            sftp.attrs(reqId, {
              mode: (directory ? fsConstants.S_IFDIR | 0o755 : fsConstants.S_IFREG | 0o644),
              uid: 501,
              gid: 20,
              size: directory ? 0 : 12,
              atime: Math.floor(Date.now() / 1000),
              mtime: Math.floor(Date.now() / 1000)
            });
          });
          sftp.on("OPEN", (reqId, _filename, flags) => {
            if (!(flags & OPEN_MODE.READ)) return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
            sftp.handle(reqId, Buffer.from([2]));
          });
          sftp.on("READ", (reqId, _handle, offset) => {
            if (offset > 0) return sftp.status(reqId, STATUS_CODE.EOF);
            sftp.data(reqId, Buffer.from("hello remote"));
          });
          sftp.on("CLOSE", (reqId) => sftp.status(reqId, STATUS_CODE.OK));
        });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const service = createSshClientService({ configDir: tempDir });
  t.after(async () => {
    service.dispose();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => echoServer.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const profile = await service.createProfile({
    name: "Local test",
    host: "127.0.0.1",
    port,
    username: "tester",
    authMethod: "password",
    sessionLog: false
  });
  const session = await service.startSession({ profileId: profile.id, password: "secret", cols: 100, rows: 30 });
  let output = "";
  let ready = false;
  let hostKeyRequest = null;
  const detached = service.attachSession(session.id, {
    send(event, data) {
      if (event === "host-key") hostKeyRequest = data;
      if (event === "ready") ready = true;
      if (event === "data") output += Buffer.from(data.data, "base64").toString("utf8");
    },
    close() {}
  });
  const deadline = Date.now() + 8000;
  while (!hostKeyRequest && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(hostKeyRequest, "expected a host key confirmation event");
  await service.trustHostKey(session.id, hostKeyRequest.requestId, true);
  while (!ready && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ready, true);
  while (!output.includes("ready-shell") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(output, /ready-shell/);
  service.sendInput(session.id, "echo-ok\r");
  while (!output.includes("echo-ok") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(output, /echo-ok/);
  const listing = await service.listRemote(session.id, "/");
  assert.equal(listing.entries[0].name, "readme.txt");
  assert.equal(listing.entries[0].type, "file");
  const remoteText = await service.readRemoteText(session.id, "/readme.txt");
  assert.equal(remoteText.content, "hello remote");
  const listenPort = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
  const rule = await service.saveForward({
    name: "Echo tunnel",
    type: "local",
    profileId: profile.id,
    listenHost: "127.0.0.1",
    listenPort,
    remoteHost: "127.0.0.1",
    remotePort: echoPort
  });
  await service.startForward(rule.id, session.id);
  const echoed = await new Promise((resolve, reject) => {
    const socket = net.createConnection(listenPort, "127.0.0.1");
    let data = "";
    socket.setTimeout(4000, () => reject(new Error("forward timeout")));
    socket.on("connect", () => socket.write("through-tunnel"));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.length >= "through-tunnel".length) {
        socket.end();
        resolve(data);
      }
    });
    socket.on("error", reject);
  });
  assert.equal(echoed, "through-tunnel");
  await service.stopForward(rule.id);
  service.closeSession(session.id);
  detached();
});


test("auto authentication discovers the default OpenSSH identity", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "device-operate-ssh-default-key-"));
  const homeDir = path.join(root, "home");
  const configDir = path.join(root, "config");
  await fs.mkdir(path.join(homeDir, ".ssh"), { recursive: true });
  const clientKey = ssh2.utils.generateKeyPairSync("ed25519");
  await fs.writeFile(path.join(homeDir, ".ssh", "id_ed25519"), clientKey.private, { mode: 0o600 });
  const serverKey = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const server = new Server({ hostKeys: [serverKey.privateKey] }, (client) => {
    client.on("authentication", (context) => {
      if (context.method === "publickey") context.accept();
      else context.reject(["publickey"]);
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (acceptPty) => acceptPty?.());
        session.on("shell", (acceptShell) => {
          const stream = acceptShell();
          stream.write("default-key-ready\r\n");
        });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const service = createSshClientService({ configDir, homeDir });
  t.after(async () => {
    service.dispose();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const profile = await service.createProfile({
    name: "Default key host",
    host: "127.0.0.1",
    port,
    username: "keyuser",
    authMethod: "auto",
    source: "openssh",
    sourceHost: "default-key-host"
  });
  const session = await service.startSession({ profileId: profile.id, cols: 100, rows: 30 });
  let hostKeyRequest = null;
  let ready = false;
  let error = "";
  const detached = service.attachSession(session.id, {
    send(event, data) {
      if (event === "host-key") hostKeyRequest = data;
      if (event === "ready") ready = true;
      if (event === "error") error = data.message;
    },
    close() {}
  });
  const deadline = Date.now() + 6000;
  while (!ready && !error && Date.now() < deadline) {
    if (hostKeyRequest) {
      await service.trustHostKey(session.id, hostKeyRequest.requestId, true);
      hostKeyRequest = null;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(error, "");
  assert.equal(ready, true);
  service.closeSession(session.id);
  detached();
});
