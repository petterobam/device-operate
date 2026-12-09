import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPacketCaptureService, normalizeCaptureFilter, normalizeDisplayFilter, parseHelperJsonLines } from "../server/packet-capture.js";
import { decodePacket, formatPacketDetails, parseDnsMessage, parseHttpMessages } from "../server/packet-dissector.js";
import { evaluatePacketFilter } from "../server/packet-filter.js";
import { PACKET_CAPTURE_MENUS } from "../shared/packet-capture-menus.js";

function ipv4(source, destination, protocol, payload) {
  const header = Buffer.alloc(20);
  header[0] = 0x45;
  header.writeUInt16BE(20 + payload.length, 2);
  header.writeUInt16BE(1, 4);
  header[8] = 64;
  header[9] = protocol;
  source.split(".").forEach((part, index) => { header[12 + index] = Number(part); });
  destination.split(".").forEach((part, index) => { header[16 + index] = Number(part); });
  return Buffer.concat([header, payload]);
}

function tcpPacket() {
  const tcp = Buffer.alloc(20);
  tcp.writeUInt16BE(52100, 0);
  tcp.writeUInt16BE(443, 2);
  tcp.writeUInt32BE(1, 4);
  tcp[12] = 0x50;
  tcp.writeUInt16BE(0x0002, 12);
  tcp.writeUInt16BE(64240, 14);
  const ethernet = Buffer.concat([
    Buffer.from("112233445566aabbccddeeff0800", "hex"),
    ipv4("10.0.0.2", "1.1.1.1", 6, tcp)
  ]);
  return ethernet;
}

function dnsQueryPacket() {
  const dns = Buffer.concat([
    Buffer.from([0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x07]), Buffer.from("example"), Buffer.from([0x03]), Buffer.from("com"), Buffer.from([0x00]),
    Buffer.from([0x00, 0x01, 0x00, 0x01])
  ]);
  const udp = Buffer.alloc(8);
  udp.writeUInt16BE(53000, 0);
  udp.writeUInt16BE(53, 2);
  udp.writeUInt16BE(8 + dns.length, 4);
  const ethernet = Buffer.concat([
    Buffer.from("112233445566aabbccddeeff0800", "hex"),
    ipv4("10.0.0.2", "1.1.1.1", 17, Buffer.concat([udp, dns]))
  ]);
  return ethernet;
}


function tcpSegment({ source = "10.0.0.2", destination = "1.1.1.1", sourcePort = 50000, destinationPort = 80, sequence = 1, acknowledge = 1, flags = 0x18, payload = Buffer.alloc(0) } = {}) {
  const tcp = Buffer.alloc(20);
  tcp.writeUInt16BE(sourcePort, 0);
  tcp.writeUInt16BE(destinationPort, 2);
  tcp.writeUInt32BE(sequence >>> 0, 4);
  tcp.writeUInt32BE(acknowledge >>> 0, 8);
  tcp[12] = 0x50;
  tcp.writeUInt16BE(flags, 12);
  tcp.writeUInt16BE(64240, 14);
  return Buffer.concat([
    Buffer.from("112233445566aabbccddeeff0800", "hex"),
    ipv4(source, destination, 6, Buffer.concat([tcp, payload]))
  ]);
}

function tlsClientHello(name = "example.com") {
  const nameBytes = Buffer.from(name);
  const sniBody = Buffer.alloc(5 + nameBytes.length);
  sniBody.writeUInt16BE(3 + nameBytes.length, 0);
  sniBody[2] = 0;
  sniBody.writeUInt16BE(nameBytes.length, 3);
  nameBytes.copy(sniBody, 5);
  const alpnValue = Buffer.from("h2");
  const alpnBody = Buffer.concat([Buffer.from([0, 3, 2]), alpnValue]);
  const extensions = Buffer.concat([
    Buffer.from([0x00, 0x00]), Buffer.from([(sniBody.length >> 8) & 0xff, sniBody.length & 0xff]), sniBody,
    Buffer.from([0x00, 0x10]), Buffer.from([(alpnBody.length >> 8) & 0xff, alpnBody.length & 0xff]), alpnBody
  ]);
  const hello = Buffer.alloc(2 + 32 + 1 + 2 + 2 + 1 + 1 + 2);
  hello[0] = 0x03;
  hello[1] = 0x03;
  let cursor = 34;
  hello[cursor++] = 0;
  hello.writeUInt16BE(2, cursor);
  cursor += 2;
  hello.writeUInt16BE(0x002f, cursor);
  cursor += 2;
  hello[cursor++] = 1;
  hello[cursor++] = 0;
  hello.writeUInt16BE(extensions.length, cursor);
  cursor += 2;
  const handshake = Buffer.concat([Buffer.from([1, 0, 0, 0]), hello, extensions]);
  handshake.writeUInt32BE(handshake.length - 4, 1);
  const record = Buffer.alloc(5);
  record[0] = 22;
  record[1] = 3;
  record[2] = 1;
  record.writeUInt16BE(handshake.length, 3);
  return Buffer.concat([record, handshake]);
}

function writePcap(frames) {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(0xa1b2c3d4, 0);
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(4, 6);
  header.writeUInt32LE(65535, 16);
  header.writeUInt32LE(1, 20);
  const records = frames.map((frame, index) => {
    const record = Buffer.alloc(16);
    record.writeUInt32LE(1_700_000_000 + index, 0);
    record.writeUInt32LE(123_456, 4);
    record.writeUInt32LE(frame.length, 8);
    record.writeUInt32LE(frame.length, 12);
    return Buffer.concat([record, frame]);
  });
  return Buffer.concat([header, ...records]);
}

test("packet menu contract keeps the reference top-level and core actions", () => {
  assert.deepEqual(
    PACKET_CAPTURE_MENUS.map((menu) => menu.sourceLabel),
    ["File", "Edit", "View", "Go", "Capture", "Analyze", "Statistics", "Telephony", "Wireless", "Tools", "Help"]
  );
  assert.ok(PACKET_CAPTURE_MENUS.find((menu) => menu.id === "statistics").actions.some((item) => item.label === "Protocol Hierarchy"));
});

test("helper JSON lines are parsed without treating logs as JSON", () => {
  const events = parseHelperJsonLines('{"type":"interface","id":1,"name":"en0"}\nlog line\n{"type":"complete"}');
  assert.deepEqual(events, [{ type: "interface", id: 1, name: "en0" }, { type: "complete" }]);
});

test("built-in Ethernet/IPv4/TCP dissector produces packet fields", () => {
  const raw = tcpPacket();
  const packet = decodePacket({ index: 1, tsSec: 1_700_000_000, tsUsec: 123456, capturedLength: raw.length, length: raw.length, datalink: 1, data: raw });
  assert.equal(packet.protocol, "TCP");
  assert.equal(packet.source, "10.0.0.2");
  assert.equal(packet.destination, "1.1.1.1");
  assert.equal(packet.tcp.sourcePort, 52100);
  assert.equal(packet.tcp.destinationPort, 443);
  assert.deepEqual(packet.tcp.flags, ["SYN"]);
  assert.equal(packet.fields["ip.addr"][0], "10.0.0.2");
  assert.match(formatPacketDetails(packet), /Transmission Control Protocol/);
});

test("DNS and display-filter evaluation work without tshark", () => {
  const raw = dnsQueryPacket();
  const packet = decodePacket({ index: 2, tsSec: 1_700_000_001, tsUsec: 0, capturedLength: raw.length, length: raw.length, datalink: 1, data: raw });
  assert.equal(packet.protocol, "DNS");
  assert.equal(packet.dns.questions[0].name, "example.com");
  assert.equal(packet.dns.questions[0].typeName, "A");
  assert.equal(evaluatePacketFilter(packet, "dns and dns.qry.name == example.com"), true);
  assert.equal(evaluatePacketFilter(packet, "dns.qry.name eq example.com"), true);
  assert.equal(evaluatePacketFilter(packet, "tcp.port == 443"), false);
  assert.equal(evaluatePacketFilter(packet, "!tcp"), true);
  assert.equal(parseDnsMessage(Buffer.from("not dns")), null);
});

test("HTTP messages and TLS ClientHello are decoded by built-in dissectors", () => {
  const http = Buffer.from("GET /file HTTP/1.1\r\nHost: example.com\r\nContent-Length: 5\r\n\r\nhello");
  const httpMessages = parseHttpMessages(http);
  assert.equal(httpMessages.length, 1);
  assert.equal(httpMessages[0].request.method, "GET");
  assert.equal(httpMessages[0].body.toString(), "hello");

  const tlsPayload = tlsClientHello("secure.example");
  const raw = Buffer.concat([
    Buffer.from("112233445566aabbccddeeff0800", "hex"),
    ipv4("10.0.0.2", "1.1.1.1", 6, Buffer.concat([(() => {
      const tcp = Buffer.alloc(20);
      tcp.writeUInt16BE(50000, 0);
      tcp.writeUInt16BE(443, 2);
      tcp.writeUInt32BE(1, 4);
      tcp[12] = 0x50;
      tcp.writeUInt16BE(0x18, 12);
      return tcp;
    })(), tlsPayload]))
  ]);
  const packet = decodePacket({ index: 3, tsSec: 1_700_000_002, tsUsec: 0, capturedLength: raw.length, length: raw.length, datalink: 1, data: raw });
  assert.equal(packet.protocol, "TLS");
  assert.equal(packet.tls.handshakeName, "Client Hello");
  assert.equal(packet.tls.sni, "secure.example");
  assert.deepEqual(packet.tls.alpn, ["h2"]);
});

test("filters reject line breaks and NUL bytes", () => {
  assert.equal(normalizeDisplayFilter(" tcp.port == 443 "), "tcp.port == 443");
  assert.equal(normalizeCaptureFilter("udp port 53"), "udp port 53");
  assert.throws(() => normalizeDisplayFilter("tcp\nudp"), /非法字符/);
  assert.throws(() => normalizeCaptureFilter("tcp\0udp"), /非法字符/);
});

test("built-in service reads pcap, filters, counts and exports without external tools", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "packet-capture-test-"));
  const capturePath = path.join(home, "sample.pcap");
  await fs.writeFile(capturePath, writePcap([tcpPacket(), dnsQueryPacket()]));
  const service = createPacketCaptureService({
    projectRoot: path.join(home, "project"),
    homeDir: home,
    resourcesPath: "",
    helperPath: path.join(process.cwd(), "server/bin/packet-capture"),
    platform: "darwin"
  });
  const opened = await service.openCapture({ filePath: capturePath });
  assert.equal(opened.packets.length, 2);
  assert.equal(opened.packets[0].protocol, "TCP");
  const request = Buffer.from("GET /file HTTP/1.1\r\nHost: example.com\r\n\r\n");
  const responseHead = Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Type: text/plain\r\n\r\n");
  const responseBody = Buffer.from("hello");
  const streamCapture = path.join(home, "http.pcap");
  await fs.writeFile(streamCapture, writePcap([
    tcpSegment({ sequence: 1001, payload: request }),
    tcpSegment({ source: "1.1.1.1", destination: "10.0.0.2", sourcePort: 80, destinationPort: 50000, sequence: 9001, payload: responseHead }),
    tcpSegment({ source: "1.1.1.1", destination: "10.0.0.2", sourcePort: 80, destinationPort: 50000, sequence: 9001 + responseHead.length, payload: responseBody })
  ]));
  await service.openCapture({ filePath: streamCapture, remember: false });
  const followed = await service.followStream({ protocol: "tcp", stream: 0, mode: "ascii" });
  assert.match(followed.text, /GET \/file HTTP\/1.1/);
  assert.match(followed.text, /HTTP\/1.1 200 OK/);
  const objects = await service.exportObjects();
  assert.equal(objects.files.length, 1);
  assert.equal(await fs.readFile(path.join(objects.directory, objects.files[0]), "utf8"), "hello");
  await service.openCapture({ filePath: capturePath, remember: false });
  const filtered = await service.readPackets({ displayFilter: "dns", limit: 100 });
  assert.equal(filtered.packets.length, 1);
  assert.equal(filtered.packets[0].protocol, "DNS");
  const conversations = await service.analyze({ kind: "conversations" });
  assert.ok(conversations.rows.length >= 2);
  const detail = await service.packetDetail({ number: 1 });
  assert.match(detail.text, /Transmission Control Protocol/);
  const bytes = await service.packetBytes({ number: 1 });
  assert.equal(bytes.bytes, tcpPacket().length);
  const exported = await service.exportDissection({ format: "json", displayFilter: "dns" });
  const exportedPackets = JSON.parse(await fs.readFile(exported.filePath, "utf8"));
  assert.equal(exportedPackets.length, 1);
  assert.equal(exportedPackets[0].dns.questions[0].name, "example.com");
  await service.dispose();
});
