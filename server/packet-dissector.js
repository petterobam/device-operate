// Native packet dissectors for the built-in capture workspace.
//
// The application intentionally does not call Wireshark or tshark for protocol
// decoding. These parsers cover the link/network/transport layers and the most
// common application protocols used by desktop diagnostics.

const ETHERTYPES = new Map([
  [0x0800, "IPv4"],
  [0x0806, "ARP"],
  [0x86dd, "IPv6"],
  [0x8100, "VLAN"],
  [0x88a8, "QinQ"],
  [0x8847, "MPLS"],
  [0x8863, "PPPoE Discovery"],
  [0x8864, "PPPoE Session"],
  [0x88cc, "LLDP"]
]);

const IP_PROTOCOLS = new Map([
  [1, "ICMP"],
  [2, "IGMP"],
  [6, "TCP"],
  [17, "UDP"],
  [41, "IPv6"],
  [47, "GRE"],
  [50, "ESP"],
  [51, "AH"],
  [58, "ICMPv6"],
  [89, "OSPF"],
  [132, "SCTP"]
]);

const TCP_FLAGS = [
  [0x100, "NS"],
  [0x080, "CWR"],
  [0x040, "ECE"],
  [0x020, "URG"],
  [0x010, "ACK"],
  [0x008, "PSH"],
  [0x004, "RST"],
  [0x002, "SYN"],
  [0x001, "FIN"]
];

const DHCP_MESSAGE_TYPES = new Map([
  [1, "Discover"],
  [2, "Offer"],
  [3, "Request"],
  [4, "Decline"],
  [5, "ACK"],
  [6, "NAK"],
  [7, "Release"],
  [8, "Inform"],
  [9, "Force Renew"],
  [10, "Lease Query"],
  [11, "Lease Unassigned"],
  [12, "Lease Unknown"],
  [13, "Lease Active"]
]);

const DNS_TYPES = new Map([
  [1, "A"],
  [2, "NS"],
  [5, "CNAME"],
  [6, "SOA"],
  [12, "PTR"],
  [15, "MX"],
  [16, "TXT"],
  [28, "AAAA"],
  [33, "SRV"],
  [41, "OPT"],
  [43, "DS"],
  [46, "RRSIG"],
  [47, "NSEC"],
  [48, "DNSKEY"],
  [64, "SVCB"],
  [65, "HTTPS"],
  [255, "ANY"]
]);

function readUInt16(buffer, offset) {
  return offset + 2 <= buffer.length ? buffer.readUInt16BE(offset) : null;
}

function readUInt32(buffer, offset) {
  return offset + 4 <= buffer.length ? buffer.readUInt32BE(offset) : null;
}

function formatMac(buffer, offset = 0) {
  if (offset + 6 > buffer.length) return "";
  return [...buffer.subarray(offset, offset + 6)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join(":");
}

export function formatIPv4(value) {
  if (!Number.isFinite(value)) return "";
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff].join(".");
}

export function formatIPv6(buffer, offset = 0) {
  if (offset + 16 > buffer.length) return "";
  const words = [];
  for (let index = 0; index < 8; index += 1) words.push(buffer.readUInt16BE(offset + index * 2));
  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < words.length;) {
    if (words[index] !== 0) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < words.length && words[end] === 0) end += 1;
    if (end - index > bestLength) {
      bestStart = index;
      bestLength = end - index;
    }
    index = end;
  }
  if (bestLength < 2) return words.map((word) => word.toString(16)).join(":");
  const left = words.slice(0, bestStart).map((word) => word.toString(16)).join(":");
  const right = words.slice(bestStart + bestLength).map((word) => word.toString(16)).join(":");
  return `${left}::${right}`;
}

function tcpFlags(value) {
  return TCP_FLAGS.filter(([mask]) => value & mask).map(([, name]) => name);
}

function hex(value, width = 2) {
  return Number(value).toString(16).padStart(width, "0");
}

function printableAscii(buffer, limit = 120) {
  let result = "";
  for (const byte of buffer.subarray(0, limit)) {
    result += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".";
  }
  return result;
}

export function hexDump(buffer, width = 16) {
  if (!Buffer.isBuffer(buffer)) return "";
  const lines = [];
  for (let offset = 0; offset < buffer.length; offset += width) {
    const chunk = buffer.subarray(offset, offset + width);
    const hexPart = [...chunk].map((byte) => byte.toString(16).padStart(2, "0")).join(" ").padEnd(width * 3 - 1);
    lines.push(`${offset.toString(16).padStart(4, "0")}  ${hexPart}  ${printableAscii(chunk, width)}`);
  }
  return lines.join("\n");
}

function basePacket(meta) {
  return {
    number: Number(meta.index) || 0,
    timestamp: Number(meta.tsSec || 0) + Number(meta.tsUsec || 0) / 1_000_000,
    relativeTime: null,
    source: "",
    destination: "",
    protocol: "DATA",
    length: Number(meta.length || meta.capturedLength || 0),
    capturedLength: Number(meta.capturedLength || 0),
    info: "",
    stream: null,
    protocols: ["frame"],
    ipSource: "",
    ipDestination: "",
    ethernetSource: "",
    ethernetDestination: "",
    sourcePort: null,
    destinationPort: null,
    fields: {},
    layers: [],
    raw: Buffer.isBuffer(meta.data) ? meta.data : Buffer.alloc(0)
  };
}

function addLayer(packet, name, summary, fields = {}) {
  packet.layers.push({ name, summary, fields });
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (!packet.protocols.includes(key)) packet.protocols.push(key);
}

function setField(packet, key, value) {
  if (value === undefined || value === null || value === "") return;
  packet.fields[key] = value;
}

function parseDnsName(buffer, startOffset, depth = 0) {
  if (depth > 16) return { name: "<loop>", offset: startOffset };
  const labels = [];
  let offset = startOffset;
  let nextOffset = startOffset;
  let jumped = false;
  while (offset < buffer.length) {
    const length = buffer[offset];
    if (length === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= buffer.length) break;
      const pointer = ((length & 0x3f) << 8) | buffer[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      jumped = true;
      const pointed = parseDnsName(buffer, pointer, depth + 1);
      if (pointed.name) labels.push(pointed.name);
      break;
    }
    if (offset + 1 + length > buffer.length) break;
    labels.push(buffer.subarray(offset + 1, offset + 1 + length).toString("utf8"));
    offset += length + 1;
    if (!jumped) nextOffset = offset;
  }
  return { name: labels.filter(Boolean).join("."), offset: nextOffset };
}

export function parseDnsMessage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  const id = buffer.readUInt16BE(0);
  const flags = buffer.readUInt16BE(2);
  const qdcount = buffer.readUInt16BE(4);
  const ancount = buffer.readUInt16BE(6);
  const nscount = buffer.readUInt16BE(8);
  const arcount = buffer.readUInt16BE(10);
  let offset = 12;
  const questions = [];
  for (let index = 0; index < qdcount && offset < buffer.length; index += 1) {
    const parsed = parseDnsName(buffer, offset);
    offset = parsed.offset;
    if (offset + 4 > buffer.length) break;
    const type = buffer.readUInt16BE(offset);
    const klass = buffer.readUInt16BE(offset + 2);
    offset += 4;
    questions.push({ name: parsed.name, type, typeName: DNS_TYPES.get(type) || `TYPE${type}`, class: klass });
  }
  const readRecord = () => {
    const parsed = parseDnsName(buffer, offset);
    offset = parsed.offset;
    if (offset + 10 > buffer.length) return null;
    const type = buffer.readUInt16BE(offset);
    const klass = buffer.readUInt16BE(offset + 2);
    const ttl = buffer.readUInt32BE(offset + 4);
    const length = buffer.readUInt16BE(offset + 8);
    offset += 10;
    if (offset + length > buffer.length) return null;
    const rdata = buffer.subarray(offset, offset + length);
    offset += length;
    let value = "";
    if (type === 1 && rdata.length >= 4) value = [...rdata.subarray(0, 4)].join(".");
    else if (type === 28 && rdata.length >= 16) value = formatIPv6(rdata, 0);
    else if ([2, 5, 12].includes(type)) value = parseDnsName(buffer, offset - length).name;
    else if (type === 15 && rdata.length >= 3) {
      const preference = rdata.readUInt16BE(0);
      const exchange = parseDnsName(buffer, offset - length + 2).name;
      value = `${preference} ${exchange}`;
    } else if (type === 16) {
      const parts = [];
      let cursor = 0;
      while (cursor < rdata.length) {
        const partLength = rdata[cursor++];
        if (cursor + partLength > rdata.length) break;
        parts.push(rdata.subarray(cursor, cursor + partLength).toString("utf8"));
        cursor += partLength;
      }
      value = parts.join(" ");
    } else if (type === 33 && rdata.length >= 6) {
      const priority = rdata.readUInt16BE(0);
      const weight = rdata.readUInt16BE(2);
      const port = rdata.readUInt16BE(4);
      const target = parseDnsName(buffer, offset - length + 6).name;
      value = `${priority} ${weight} ${port} ${target}`;
    } else if (type === 41) {
      value = `OPT ${length} bytes`;
    } else {
      value = `${length} bytes`;
    }
    return {
      name: parsed.name,
      type,
      typeName: DNS_TYPES.get(type) || `TYPE${type}`,
      class: klass,
      ttl,
      value
    };
  };
  const answers = [];
  const authority = [];
  const additional = [];
  for (let index = 0; index < ancount; index += 1) {
    const record = readRecord();
    if (!record) break;
    answers.push(record);
  }
  for (let index = 0; index < nscount; index += 1) {
    const record = readRecord();
    if (!record) break;
    authority.push(record);
  }
  for (let index = 0; index < arcount; index += 1) {
    const record = readRecord();
    if (!record) break;
    additional.push(record);
  }
  return {
    id,
    isResponse: Boolean(flags & 0x8000),
    opcode: (flags >> 11) & 0xf,
    authoritative: Boolean(flags & 0x0400),
    truncated: Boolean(flags & 0x0200),
    recursionDesired: Boolean(flags & 0x0100),
    recursionAvailable: Boolean(flags & 0x0080),
    rcode: flags & 0xf,
    questions,
    answers,
    authority,
    additional
  };
}

function dnsInfo(dns, port) {
  const question = dns.questions[0];
  const prefix = dns.isResponse ? "Standard query response" : "Standard query";
  const label = port === 5353 ? "mDNS" : prefix;
  const base = `${label} 0x${hex(dns.id, 4)}${question ? ` ${question.typeName} ${question.name}` : ""}`;
  if (dns.answers.length) {
    return `${base} ${dns.answers.map((record) => `${record.typeName} ${record.value}`).join(", ")}`;
  }
  return base;
}

export function parseDhcpMessage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 240) return null;
  const operation = buffer[0] === 1 ? "Boot Request" : buffer[0] === 2 ? "Boot Reply" : `op ${buffer[0]}`;
  const hardwareType = buffer[1];
  const hardwareLength = buffer[2];
  const xid = buffer.readUInt32BE(4);
  const flags = buffer.readUInt16BE(10);
  const clientIp = formatIPv4(buffer.readUInt32BE(12));
  const yourIp = formatIPv4(buffer.readUInt32BE(16));
  const serverIp = formatIPv4(buffer.readUInt32BE(20));
  const clientMac = buffer.length >= 34 + hardwareLength ? formatMac(buffer, 28) : "";
  const options = [];
  if (buffer[236] === 0x63 && buffer[237] === 0x82 && buffer[238] === 0x53 && buffer[239] === 0x63) {
    let offset = 240;
    while (offset < buffer.length) {
      const code = buffer[offset++];
      if (code === 0) continue;
      if (code === 255) break;
      if (offset >= buffer.length) break;
      const length = buffer[offset++];
      if (offset + length > buffer.length) break;
      const value = buffer.subarray(offset, offset + length);
      options.push({ code, length, value });
      offset += length;
    }
  }
  const messageTypeCode = options.find((option) => option.code === 53)?.value?.[0];
  return {
    operation,
    hardwareType,
    hardwareLength,
    xid,
    flags,
    clientIp,
    yourIp,
    serverIp,
    clientMac,
    messageType: messageTypeCode,
    messageTypeName: DHCP_MESSAGE_TYPES.get(messageTypeCode) || `Type ${messageTypeCode ?? "?"}`,
    options: options.map((option) => ({ code: option.code, length: option.length, hex: option.value.toString("hex") }))
  };
}

export function parseHttpMessages(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return [];
  const messages = [];
  let cursor = 0;
  let guard = 0;
  while (cursor < buffer.length && guard++ < 50) {
    while (cursor < buffer.length && (buffer[cursor] === 13 || buffer[cursor] === 10)) cursor += 1;
    if (cursor >= buffer.length) break;
    const remaining = buffer.subarray(cursor);
    const headerEnd = remaining.indexOf(Buffer.from("\r\n\r\n"));
    const lineBreak = remaining.indexOf(Buffer.from("\n\n"));
    const separatorLength = headerEnd >= 0 ? 4 : lineBreak >= 0 ? 2 : -1;
    if (separatorLength < 0) break;
    const headerText = remaining.subarray(0, headerEnd >= 0 ? headerEnd : lineBreak).toString("latin1");
    const lines = headerText.split(/\r?\n/);
    const first = lines[0] || "";
    let request = null;
    let response = null;
    const matchRequest = first.match(/^([A-Z]{3,12})\s+(\S+)\s+HTTP\/(\d\.\d)$/);
    const matchResponse = first.match(/^HTTP\/(\d\.\d)\s+(\d{3})\s*(.*)$/);
    if (matchRequest) request = { method: matchRequest[1], target: matchRequest[2], version: matchRequest[3] };
    else if (matchResponse) response = { version: matchResponse[1], status: Number(matchResponse[2]), reason: matchResponse[3] };
    else break;
    const headers = {};
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (!headers[name]) headers[name] = value;
      else headers[name] = `${headers[name]}, ${value}`;
    }
    const bodyStart = cursor + (headerEnd >= 0 ? headerEnd + 4 : lineBreak + 2);
    const contentLength = Number(headers["content-length"]);
    const chunked = /\bchunked\b/i.test(headers["transfer-encoding"] || "");
    let body = Buffer.alloc(0);
    let messageEnd = bodyStart;
    if (chunked) {
      const chunks = [];
      let chunkCursor = bodyStart;
      while (chunkCursor < buffer.length) {
        const lineEnd = buffer.indexOf(Buffer.from("\r\n"), chunkCursor);
        if (lineEnd < 0) break;
        const sizeText = buffer.subarray(chunkCursor, lineEnd).toString("ascii").split(";")[0].trim();
        const size = Number.parseInt(sizeText, 16);
        if (!Number.isFinite(size)) break;
        const chunkStart = lineEnd + 2;
        if (size === 0) {
          const trailerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), chunkStart);
          messageEnd = trailerEnd >= 0 ? trailerEnd + 4 : Math.min(buffer.length, chunkStart + 2);
          break;
        }
        if (chunkStart + size > buffer.length) {
          chunks.push(buffer.subarray(chunkStart));
          messageEnd = buffer.length;
          break;
        }
        chunks.push(buffer.subarray(chunkStart, chunkStart + size));
        chunkCursor = chunkStart + size + 2;
        messageEnd = chunkCursor;
      }
      body = Buffer.concat(chunks);
    } else if (Number.isFinite(contentLength) && contentLength >= 0) {
      const available = Math.min(contentLength, Math.max(0, buffer.length - bodyStart));
      body = buffer.subarray(bodyStart, bodyStart + available);
      messageEnd = Math.min(buffer.length, bodyStart + contentLength);
    } else if (response && ![204, 304].includes(response.status)) {
      body = buffer.subarray(bodyStart);
      messageEnd = buffer.length;
    } else {
      messageEnd = bodyStart;
    }
    const info = request
      ? `${request.method} ${request.target}${headers.host ? ` Host: ${headers.host}` : ""}`
      : `HTTP ${response.status} ${response.reason || ""}`.trim();
    messages.push({
      request,
      response,
      headers,
      body,
      info,
      start: cursor,
      end: messageEnd
    });
    if (messageEnd <= cursor || messageEnd >= buffer.length) break;
    cursor = messageEnd;
  }
  return messages;
}

function parseHttpPayload(buffer) {
  const messages = parseHttpMessages(buffer);
  const message = messages[0];
  if (!message) return null;
  return message;
}

export function parseTlsClientHello(payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 5) return null;
  const contentType = payload[0];
  const recordVersion = payload.length >= 3 ? `${payload[1]}.${payload[2]}` : "";
  const recordLength = payload.length >= 5 ? payload.readUInt16BE(3) : 0;
  if (![20, 21, 22, 23].includes(contentType) || recordLength > payload.length - 5) return null;
  const result = {
    contentType,
    recordVersion,
    recordLength,
    handshakeType: null,
    handshakeName: "",
    version: "",
    sni: "",
    alpn: [],
    cipherSuites: 0
  };
  if (contentType !== 22 || recordLength < 4) return result;
  const handshake = payload.subarray(5, 5 + recordLength);
  const handshakeType = handshake[0];
  result.handshakeType = handshakeType;
  result.handshakeName = handshakeType === 1 ? "Client Hello" : handshakeType === 2 ? "Server Hello" : `Handshake ${handshakeType}`;
  if (handshakeType !== 1 || handshake.length < 42) return result;
  const versionMajor = handshake[4];
  const versionMinor = handshake[5];
  result.version = `${versionMajor}.${versionMinor}`;
  let offset = 4 + 2 + 32;
  if (offset >= handshake.length) return result;
  const sessionLength = handshake[offset];
  offset += 1 + sessionLength;
  if (offset + 2 > handshake.length) return result;
  const cipherLength = handshake.readUInt16BE(offset);
  offset += 2;
  result.cipherSuites = Math.floor(cipherLength / 2);
  offset += cipherLength;
  if (offset >= handshake.length) return result;
  const compressionLength = handshake[offset];
  offset += 1 + compressionLength;
  if (offset + 2 > handshake.length) return result;
  const extensionsLength = handshake.readUInt16BE(offset);
  offset += 2;
  const end = Math.min(handshake.length, offset + extensionsLength);
  while (offset + 4 <= end) {
    const extensionType = handshake.readUInt16BE(offset);
    const extensionLength = handshake.readUInt16BE(offset + 2);
    offset += 4;
    if (offset + extensionLength > end) break;
    const extension = handshake.subarray(offset, offset + extensionLength);
    if (extensionType === 0 && extension.length >= 5) {
      let cursor = 2;
      while (cursor + 3 <= extension.length) {
        const nameType = extension[cursor++];
        const nameLength = extension.readUInt16BE(cursor);
        cursor += 2;
        if (cursor + nameLength > extension.length) break;
        if (nameType === 0) result.sni = extension.subarray(cursor, cursor + nameLength).toString("utf8");
        cursor += nameLength;
      }
    } else if (extensionType === 16 && extension.length >= 2) {
      let cursor = 2;
      while (cursor < extension.length) {
        const length = extension[cursor++];
        if (cursor + length > extension.length) break;
        result.alpn.push(extension.subarray(cursor, cursor + length).toString("utf8"));
        cursor += length;
      }
    }
    offset += extensionLength;
  }
  return result;
}

function addDnsLayer(packet, payload, port, source, destination) {
  const dns = parseDnsMessage(payload);
  if (!dns) return false;
  const name = port === 5353 ? "Multicast DNS" : "Domain Name System";
  addLayer(packet, name, dnsInfo(dns, port), {
    id: `0x${hex(dns.id, 4)}`,
    response: dns.isResponse,
    questions: dns.questions,
    answers: dns.answers
  });
  packet.dns = dns;
  packet.protocol = port === 5353 ? "MDNS" : "DNS";
  packet.info = dnsInfo(dns, port);
  setField(packet, "dns.id", dns.id);
  setField(packet, "dns.flags.response", dns.isResponse ? 1 : 0);
  if (dns.questions[0]) setField(packet, "dns.qry.name", dns.questions[0].name);
  if (dns.answers.length) setField(packet, "dns.a", dns.answers.find((record) => record.type === 1)?.value || "");
  return true;
}

function addTlsLayer(packet, payload, port) {
  const tls = parseTlsClientHello(payload);
  if (!tls) return false;
  addLayer(packet, "Transport Layer Security", tls.handshakeName || `TLS Record ${tls.contentType}`, tls);
  packet.tls = tls;
  packet.protocol = "TLS";
  packet.info = tls.handshakeName
    ? `${tls.handshakeName}${tls.sni ? ` SNI=${tls.sni}` : ""}${tls.alpn.length ? ` ALPN=${tls.alpn.join(",")}` : ""}`
    : `TLS ${tls.contentType === 23 ? "Application Data" : `Record ${tls.contentType}`}`;
  setField(packet, "tls.record.content_type", tls.contentType);
  setField(packet, "tls.handshake.type", tls.handshakeType);
  setField(packet, "tls.handshake.extensions_server_name", tls.sni);
  setField(packet, "tls.record.version", tls.recordVersion);
  return true;
}

function addDhcpLayer(packet, payload, sourcePort, destinationPort) {
  const dhcp = parseDhcpMessage(payload);
  if (!dhcp) return false;
  addLayer(packet, "Dynamic Host Configuration Protocol", `${dhcp.messageTypeName} xid=0x${hex(dhcp.xid, 8)}`, dhcp);
  packet.dhcp = dhcp;
  packet.protocol = "DHCP";
  packet.info = `${dhcp.messageTypeName}${dhcp.clientMac ? ` ${dhcp.clientMac}` : ""}${dhcp.yourIp !== "0.0.0.0" ? ` ${dhcp.yourIp}` : ""}`;
  setField(packet, "dhcp.option.dhcp", dhcp.messageType);
  setField(packet, "dhcp.hw.mac_addr", dhcp.clientMac);
  setField(packet, "dhcp.ip.your", dhcp.yourIp);
  return true;
}

function addHttpLayer(packet, payload, port) {
  const http = parseHttpPayload(payload);
  if (!http) return false;
  addLayer(packet, "Hypertext Transfer Protocol", http.info, {
    request: http.request,
    response: http.response,
    headers: http.headers,
    bodyLength: http.body.length
  });
  packet.http = http;
  packet.protocol = "HTTP";
  packet.info = http.info;
  if (http.request) {
    setField(packet, "http.request", 1);
    setField(packet, "http.request.method", http.request.method);
    setField(packet, "http.request.uri", http.request.target);
  } else {
    setField(packet, "http.response", 1);
    setField(packet, "http.response.code", http.response.status);
  }
  setField(packet, "http.host", http.headers.host || "");
  setField(packet, "http.content_type", http.headers["content-type"] || "");
  return true;
}

function addSshLayer(packet, payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 4 || !payload.subarray(0, 4).equals(Buffer.from("SSH-"))) return false;
  const banner = payload.subarray(0, Math.min(payload.length, 256)).toString("ascii").split(/\r?\n/)[0];
  addLayer(packet, "Secure Shell", banner, { banner });
  packet.protocol = "SSH";
  packet.info = banner;
  setField(packet, "ssh.protocol", banner);
  return true;
}

function addArp(packet, buffer, offset) {
  if (offset + 8 > buffer.length) return;
  const hardwareType = buffer.readUInt16BE(offset);
  const protocolType = buffer.readUInt16BE(offset + 2);
  const hardwareLength = buffer[offset + 4];
  const protocolLength = buffer[offset + 5];
  const operation = buffer.readUInt16BE(offset + 6);
  const base = offset + 8;
  const senderMac = formatMac(buffer, base);
  const senderIp = protocolLength === 4 ? formatIPv4(readUInt32(buffer, base + hardwareLength)) : "";
  const targetMac = formatMac(buffer, base + hardwareLength + protocolLength);
  const targetIp = protocolLength === 4 ? formatIPv4(readUInt32(buffer, base + hardwareLength * 2 + protocolLength)) : "";
  packet.source = senderIp || senderMac;
  packet.destination = targetIp || targetMac;
  packet.ethernetSource = senderMac;
  packet.ethernetDestination = targetMac;
  packet.protocol = "ARP";
  packet.info = `${operation === 1 ? "Who has" : operation === 2 ? "is at" : `op ${operation}`} ${targetIp}${targetMac ? `? Tell ${senderIp}` : ""}`;
  addLayer(packet, "Address Resolution Protocol", packet.info, {
    hardwareType,
    protocolType,
    operation,
    senderMac,
    senderIp,
    targetMac,
    targetIp
  });
  packet.arp = { hardwareType, protocolType, operation, senderMac, senderIp, targetMac, targetIp };
  setField(packet, "arp.opcode", operation);
  setField(packet, "arp.src.proto_ipv4", senderIp);
  setField(packet, "arp.dst.proto_ipv4", targetIp);
}

function addIpv4(packet, buffer, offset) {
  if (offset + 20 > buffer.length) return null;
  const version = buffer[offset] >> 4;
  const ihl = (buffer[offset] & 0x0f) * 4;
  if (version !== 4 || ihl < 20 || offset + ihl > buffer.length) return null;
  const totalLength = buffer.readUInt16BE(offset + 2);
  const identification = buffer.readUInt16BE(offset + 4);
  const flagsAndOffset = buffer.readUInt16BE(offset + 6);
  const ttl = buffer[offset + 8];
  const protocolNumber = buffer[offset + 9];
  const source = formatIPv4(buffer.readUInt32BE(offset + 12));
  const destination = formatIPv4(buffer.readUInt32BE(offset + 16));
  const flags = flagsAndOffset >> 13;
  const fragmentOffset = flagsAndOffset & 0x1fff;
  const protocolName = IP_PROTOCOLS.get(protocolNumber) || `IP ${protocolNumber}`;
  packet.source = source;
  packet.destination = destination;
  packet.ipSource = source;
  packet.ipDestination = destination;
  packet.protocol = protocolName;
  packet.info = `${source} → ${destination}`;
  addLayer(packet, "Internet Protocol Version 4", `${source} → ${destination}`, {
    version,
    headerLength: ihl,
    totalLength,
    identification: `0x${hex(identification, 4)}`,
    ttl,
    protocol: protocolNumber,
    source,
    destination,
    fragmentOffset,
    flags
  });
  setField(packet, "ip.version", 4);
  setField(packet, "ip.src", source);
  setField(packet, "ip.dst", destination);
  setField(packet, "ip.addr", [source, destination]);
  setField(packet, "ip.proto", protocolNumber);
  setField(packet, "ip.ttl", ttl);
  setField(packet, "frame.protocols", packet.protocols.join(":"));
  return {
    protocolNumber,
    source,
    destination,
    offset: offset + ihl,
    length: Math.max(0, Math.min(totalLength, buffer.length - offset) - ihl),
    fragmented: fragmentOffset > 0
  };
}

function addIpv6(packet, buffer, offset) {
  if (offset + 40 > buffer.length) return null;
  const version = buffer[offset] >> 4;
  if (version !== 6) return null;
  const payloadLength = buffer.readUInt16BE(offset + 4);
  let nextHeader = buffer[offset + 6];
  const hopLimit = buffer[offset + 7];
  const source = formatIPv6(buffer, offset + 8);
  const destination = formatIPv6(buffer, offset + 24);
  packet.source = source;
  packet.destination = destination;
  packet.ipSource = source;
  packet.ipDestination = destination;
  let cursor = offset + 40;
  const extensionHeaders = [];
  while ([0, 43, 44, 51, 60].includes(nextHeader) && cursor + 2 <= buffer.length) {
    const extensionType = nextHeader;
    const extensionNext = buffer[cursor];
    const extensionLength = extensionType === 44 ? 8 : (buffer[cursor + 1] + 1) * 8;
    extensionHeaders.push({ type: extensionType, next: extensionNext, length: extensionLength });
    nextHeader = extensionNext;
    cursor += extensionLength;
    if (extensionLength <= 0) break;
  }
  const protocolName = IP_PROTOCOLS.get(nextHeader) || `IPv6 ${nextHeader}`;
  packet.protocol = protocolName;
  packet.info = `${source} → ${destination}`;
  addLayer(packet, "Internet Protocol Version 6", `${source} → ${destination}`, {
    version,
    payloadLength,
    nextHeader,
    hopLimit,
    source,
    destination,
    extensionHeaders
  });
  setField(packet, "ip.version", 6);
  setField(packet, "ipv6.src", source);
  setField(packet, "ipv6.dst", destination);
  setField(packet, "ip.addr", [source, destination]);
  setField(packet, "ip.proto", nextHeader);
  setField(packet, "ipv6.hlim", hopLimit);
  return {
    protocolNumber: nextHeader,
    source,
    destination,
    offset: cursor,
    length: Math.max(0, Math.min(payloadLength, buffer.length - offset - 40) - (cursor - offset - 40)),
    fragmented: false
  };
}

function addTcp(packet, payload, ip) {
  if (payload.length < 20) return false;
  const sourcePort = payload.readUInt16BE(0);
  const destinationPort = payload.readUInt16BE(2);
  const sequence = payload.readUInt32BE(4);
  const acknowledgement = payload.readUInt32BE(8);
  const dataOffset = (payload[12] >> 4) * 4;
  const flagValue = payload.readUInt16BE(12) & 0x01ff;
  const window = payload.readUInt16BE(14);
  const checksum = payload.readUInt16BE(16);
  const urgentPointer = payload.readUInt16BE(18);
  const flags = tcpFlags(flagValue);
  const tcpPayload = payload.subarray(Math.max(20, dataOffset));
  packet.sourcePort = sourcePort;
  packet.destinationPort = destinationPort;
  packet.protocol = "TCP";
  packet.info = `${sourcePort} → ${destinationPort} [${flags.join(", ")}] Seq=${sequence} Ack=${acknowledgement} Win=${window} Len=${tcpPayload.length}`;
  addLayer(packet, "Transmission Control Protocol", `${sourcePort} → ${destinationPort} [${flags.join(", ")}]`, {
    sourcePort,
    destinationPort,
    sequence,
    acknowledgement,
    dataOffset,
    flags,
    window,
    checksum: `0x${hex(checksum, 4)}`,
    urgentPointer,
    payloadLength: tcpPayload.length
  });
  packet.tcp = { sourcePort, destinationPort, sequence, acknowledgement, flags, window, payloadLength: tcpPayload.length };
  packet._payload = tcpPayload;
  setField(packet, "tcp.srcport", sourcePort);
  setField(packet, "tcp.dstport", destinationPort);
  setField(packet, "tcp.port", [sourcePort, destinationPort]);
  setField(packet, "tcp.seq", sequence);
  setField(packet, "tcp.ack", acknowledgement);
  setField(packet, "tcp.window_size_value", window);
  for (const flag of flags) setField(packet, `tcp.flags.${flag.toLowerCase()}`, 1);
  return { payload: tcpPayload, sourcePort, destinationPort };
}

function addUdp(packet, payload, ip) {
  if (payload.length < 8) return false;
  const sourcePort = payload.readUInt16BE(0);
  const destinationPort = payload.readUInt16BE(2);
  const length = payload.readUInt16BE(4);
  const checksum = payload.readUInt16BE(6);
  const udpPayload = payload.subarray(8, Math.min(payload.length, length || payload.length));
  packet.sourcePort = sourcePort;
  packet.destinationPort = destinationPort;
  packet.protocol = "UDP";
  packet.info = `${sourcePort} → ${destinationPort} Len=${udpPayload.length}`;
  addLayer(packet, "User Datagram Protocol", `${sourcePort} → ${destinationPort} Len=${udpPayload.length}`, {
    sourcePort,
    destinationPort,
    length,
    checksum: `0x${hex(checksum, 4)}`,
    payloadLength: udpPayload.length
  });
  packet.udp = { sourcePort, destinationPort, length, payloadLength: udpPayload.length };
  packet._payload = udpPayload;
  setField(packet, "udp.srcport", sourcePort);
  setField(packet, "udp.dstport", destinationPort);
  setField(packet, "udp.port", [sourcePort, destinationPort]);
  setField(packet, "udp.length", length);
  return { payload: udpPayload, sourcePort, destinationPort };
}

function icmpInfo(type, code) {
  const names = {
    0: "Echo (ping) reply",
    3: "Destination unreachable",
    4: "Source quench",
    5: "Redirect",
    8: "Echo (ping) request",
    9: "Router advertisement",
    10: "Router solicitation",
    11: "Time-to-live exceeded",
    12: "Parameter problem",
    13: "Timestamp request",
    14: "Timestamp reply"
  };
  return `${names[type] || `Type ${type}`}${code ? ` code ${code}` : ""}`;
}

function addIcmp(packet, payload, version = 4) {
  if (payload.length < 4) return;
  const type = payload[0];
  const code = payload[1];
  const checksum = payload.readUInt16BE(2);
  const info = version === 6
    ? `${type === 128 ? "Echo (ping) request" : type === 129 ? "Echo (ping) reply" : `ICMPv6 type ${type}`}${code ? ` code ${code}` : ""}`
    : icmpInfo(type, code);
  packet.protocol = version === 6 ? "ICMPv6" : "ICMP";
  packet.info = info;
  addLayer(packet, version === 6 ? "Internet Control Message Protocol v6" : "Internet Control Message Protocol", info, {
    type,
    code,
    checksum: `0x${hex(checksum, 4)}`
  });
  setField(packet, "icmp.type", type);
  setField(packet, "icmp.code", code);
}

function applyDecodeAs(packet, payload, sourcePort, destinationPort, transport, decodeAs) {
  const rule = String(decodeAs || "").trim();
  if (!rule) return false;
  const match = rule.match(/^(tcp|udp)\.port\s*==\s*(\d+)\s*,\s*([a-z0-9_]+)$/i);
  let protocol = "";
  if (match) {
    if (match[1].toLowerCase() !== transport) return false;
    const port = Number(match[2]);
    if (sourcePort !== port && destinationPort !== port) return false;
    protocol = match[3].toLowerCase();
  } else {
    protocol = rule.toLowerCase().replace(/^.*,/, "");
  }
  if (protocol === "http" || protocol === "http2") return addHttpLayer(packet, payload, destinationPort);
  if (protocol === "tls" || protocol === "ssl") return addTlsLayer(packet, payload, destinationPort);
  if (protocol === "dns" || protocol === "mdns") return addDnsLayer(packet, payload, protocol === "mdns" ? 5353 : 53, packet.ipSource, packet.ipDestination);
  return false;
}

function addTransportAndApplication(packet, transportData, ip, decodeAs = "") {
  const ipPayload = transportData.payload ?? transportData;
  const protocolNumber = ip.protocolNumber;
  if (protocolNumber === 6) {
    const tcp = addTcp(packet, transportData, ip);
    if (!tcp) return;
    const payload = tcp.payload;
    if (payload.length && (tcp.sourcePort === 53 || tcp.destinationPort === 53 || tcp.sourcePort === 5353 || tcp.destinationPort === 5353)) {
      const dnsPayload = payload.length >= 2 && payload.readUInt16BE(0) + 2 <= payload.length ? payload.subarray(2, 2 + payload.readUInt16BE(0)) : payload;
      if (addDnsLayer(packet, dnsPayload, tcp.sourcePort === 5353 || tcp.destinationPort === 5353 ? 5353 : 53, ip.source, ip.destination)) return;
    }
    if (payload.length && addHttpLayer(packet, payload, tcp.destinationPort)) return;
    if (payload.length && addTlsLayer(packet, payload, tcp.destinationPort)) return;
    if (payload.length && addSshLayer(packet, payload)) return;
    if (payload.length && applyDecodeAs(packet, payload, tcp.sourcePort, tcp.destinationPort, "tcp", decodeAs)) return;
    if (payload.length) {
      packet.protocol = "TCP";
      packet.info = `${tcp.sourcePort} → ${tcp.destinationPort} [${packet.tcp.flags.join(", ")}] Len=${payload.length}`;
    }
    return;
  }
  if (protocolNumber === 17) {
    const udp = addUdp(packet, transportData, ip);
    if (!udp) return;
    const payload = udp.payload;
    if ((udp.sourcePort === 53 || udp.destinationPort === 53 || udp.sourcePort === 5353 || udp.destinationPort === 5353) && payload.length) {
      addDnsLayer(packet, payload, udp.sourcePort === 5353 || udp.destinationPort === 5353 ? 5353 : 53, ip.source, ip.destination);
      return;
    }
    if ((udp.sourcePort === 67 || udp.destinationPort === 67 || udp.sourcePort === 68 || udp.destinationPort === 68) && payload.length) {
      addDhcpLayer(packet, payload, udp.sourcePort, udp.destinationPort);
      return;
    }
    if (payload.length && addTlsLayer(packet, payload, udp.destinationPort)) return;
    if (payload.length && applyDecodeAs(packet, payload, udp.sourcePort, udp.destinationPort, "udp", decodeAs)) return;
    if (payload.length && (udp.sourcePort === 443 || udp.destinationPort === 443) && payload[0] >= 0x80) {
      packet.protocol = "QUIC";
      packet.info = `QUIC ${payload.length} bytes`;
      addLayer(packet, "QUIC", packet.info, { payloadLength: payload.length });
      return;
    }
    if (payload.length) {
      packet.protocol = "UDP";
      packet.info = `${udp.sourcePort} → ${udp.destinationPort} Len=${payload.length}`;
    }
    return;
  }
  if (protocolNumber === 1 || protocolNumber === 58) {
    addIcmp(packet, ipPayload, protocolNumber === 58 ? 6 : 4);
    return;
  }
  packet.info = `${packet.info}${ipPayload.length ? ` · ${ipPayload.length} bytes` : ""}`;
}

export function decodePacket(meta) {
  const raw = Buffer.isBuffer(meta.data) ? meta.data : Buffer.alloc(0);
  const packet = basePacket({ ...meta, data: raw });
  addLayer(packet, "Frame", `${packet.length} bytes on wire, ${packet.capturedLength} bytes captured`, {
    number: packet.number,
    capturedLength: packet.capturedLength,
    length: packet.length
  });
  setField(packet, "frame.number", packet.number);
  setField(packet, "frame.len", packet.length);
  setField(packet, "frame.cap_len", packet.capturedLength);
  const datalink = Number(meta.datalink);
  let networkOffset = 0;
  if (datalink === 1) {
    if (raw.length < 14) return packet;
    packet.ethernetDestination = formatMac(raw, 0);
    packet.ethernetSource = formatMac(raw, 6);
    let etherType = raw.readUInt16BE(12);
    let offset = 14;
    const vlanTags = [];
    while ((etherType === 0x8100 || etherType === 0x88a8) && offset + 4 <= raw.length) {
      const tci = raw.readUInt16BE(offset);
      vlanTags.push({ id: tci & 0x0fff, priority: tci >> 13, dei: Boolean(tci & 0x1000) });
      etherType = raw.readUInt16BE(offset + 2);
      offset += 4;
    }
    const etherName = ETHERTYPES.get(etherType) || `Ethernet 0x${hex(etherType, 4)}`;
    addLayer(packet, "Ethernet II", `${packet.ethernetSource} → ${packet.ethernetDestination} (${etherName})`, {
      destination: packet.ethernetDestination,
      source: packet.ethernetSource,
      etherType: `0x${hex(etherType, 4)}`,
      vlanTags
    });
    setField(packet, "eth.dst", packet.ethernetDestination);
    setField(packet, "eth.src", packet.ethernetSource);
    setField(packet, "eth.type", etherType);
    networkOffset = offset;
    if (etherType === 0x0806) {
      addArp(packet, raw, networkOffset);
      return packet;
    }
    if (etherType === 0x86dd) {
      const ip = addIpv6(packet, raw, networkOffset);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
      return packet;
    }
    if (etherType === 0x0800) {
      const ip = addIpv4(packet, raw, networkOffset);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
      return packet;
    }
    if (etherType !== 0x0800) {
      packet.source = packet.ethernetSource;
      packet.destination = packet.ethernetDestination;
      packet.protocol = etherName;
      packet.info = `${etherName} ${Math.max(0, raw.length - networkOffset)} bytes`;
      return packet;
    }
  } else if (datalink === 0 || datalink === 108) {
    if (raw.length < 4) return packet;
    const family = datalink === 108 ? raw.readUInt32BE(0) : raw.readUInt32LE(0);
    const etherType = family === 2 || family === 28 || family === 30 ? 0x0800
      : family === 10 || family === 23 || family === 24 ? 0x86dd
        : 0;
    addLayer(packet, "Null/Loopback", `Family ${family}`, { family });
    networkOffset = 4;
    if (etherType === 0x0800) {
      const ip = addIpv4(packet, raw, networkOffset);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
      return packet;
    }
    if (etherType === 0x86dd) {
      const ip = addIpv6(packet, raw, networkOffset);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
      return packet;
    }
    packet.info = `Loopback family ${family}`;
    return packet;
  } else if (datalink === 12) {
    networkOffset = 0;
  } else if (datalink === 113 && raw.length >= 16) {
    const packetType = raw.readUInt16BE(0);
    const addressType = raw.readUInt16BE(2);
    const addressLength = raw.readUInt16BE(4);
    const address = addressLength === 6 ? formatMac(raw, 6) : `<${addressLength} bytes>`;
    const etherType = raw.readUInt16BE(14);
    addLayer(packet, "Linux cooked capture", `Type ${packetType} ${address}`, { packetType, addressType, address, etherType });
    setField(packet, "sll.pkttype", packetType);
    if (etherType === 0x0800) {
      const ip = addIpv4(packet, raw, 16);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
    } else if (etherType === 0x86dd) {
      const ip = addIpv6(packet, raw, 16);
      if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
    }
    return packet;
  } else {
    addLayer(packet, `Link type ${datalink}`, `${raw.length} bytes`, { datalink });
    packet.info = `Unsupported link type ${datalink}`;
    return packet;
  }

  if (raw.length >= 1 && (raw[0] >> 4) === 4) {
    const ip = addIpv4(packet, raw, networkOffset);
    if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
  } else if (raw.length >= 1 && (raw[0] >> 4) === 6) {
    const ip = addIpv6(packet, raw, networkOffset);
    if (ip && !ip.fragmented) addTransportAndApplication(packet, raw.subarray(ip.offset, ip.offset + ip.length), ip, meta.decodeAs);
  } else {
    packet.protocol = "Raw";
    packet.info = `${raw.length} bytes`;
  }
  return packet;
}

export function assignStreams(packets) {
  const tcpStreams = new Map();
  const udpStreams = new Map();
  for (const packet of packets) {
    if (packet.tcp) {
      const a = `${packet.ipSource}:${packet.tcp.sourcePort}`;
      const b = `${packet.ipDestination}:${packet.tcp.destinationPort}`;
      const key = [a, b].sort().join("|");
      if (!tcpStreams.has(key)) tcpStreams.set(key, tcpStreams.size);
      packet.stream = tcpStreams.get(key);
      packet.fields["tcp.stream"] = packet.stream;
    } else if (packet.udp) {
      const a = `${packet.ipSource}:${packet.udp.sourcePort}`;
      const b = `${packet.ipDestination}:${packet.udp.destinationPort}`;
      const key = [a, b].sort().join("|");
      if (!udpStreams.has(key)) udpStreams.set(key, udpStreams.size);
      packet.stream = udpStreams.get(key);
      packet.fields["udp.stream"] = packet.stream;
    }
  }
  return packets;
}

export function publicPacket(packet) {
  if (!packet) return null;
  const { raw, tcp, udp, dns, http, tls, dhcp, arp, layers, fields, ...rest } = packet;
  return {
    ...rest,
    fields: { ...fields },
    layers: layers.map((layer) => ({ ...layer, fields: { ...layer.fields } }))
  };
}

export function formatPacketDetails(packet) {
  if (!packet) return "";
  const lines = [];
  for (const layer of packet.layers) {
    lines.push(layer.name);
    if (layer.summary) lines.push(`    ${layer.summary}`);
    for (const [key, value] of Object.entries(layer.fields || {})) {
      if (value === undefined || value === null || value === "") continue;
      const display = typeof value === "object" ? JSON.stringify(value) : String(value);
      lines.push(`        ${key}: ${display}`);
    }
  }
  lines.push("", "Packet bytes", hexDump(packet.raw));
  return lines.join("\n");
}

export function packetPayload(packet) {
  return Buffer.isBuffer(packet?._payload) ? packet._payload : Buffer.alloc(0);
}
