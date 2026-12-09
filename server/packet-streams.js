// TCP/UDP stream reassembly for follow-stream, HTTP object export and
// higher-level protocol inspection. Sequence arithmetic is intentionally
// conservative: retransmissions are deduplicated by absolute stream offset,
// gaps are reported, and packet ordering never relies on file order alone.

import { packetPayload } from "./packet-dissector.js";

function endpoint(packet) {
  return `${packet.ipSource || packet.source || "?"}:${packet.tcp?.sourcePort ?? packet.udp?.sourcePort ?? "?"}`;
}

function destination(packet) {
  return `${packet.ipDestination || packet.destination || "?"}:${packet.tcp?.destinationPort ?? packet.udp?.destinationPort ?? "?"}`;
}

function sequenceOffset(sequence, base) {
  const offset = (Number(sequence) - Number(base)) >>> 0;
  return offset > 0x80000000 ? offset - 0x100000000 : offset;
}

function reassembleDirection(segments) {
  const ordered = [...segments].sort((left, right) => sequenceOffset(left.sequence, segments[0].sequence) - sequenceOffset(right.sequence, segments[0].sequence));
  const base = ordered[0]?.sequence || 0;
  const normalized = ordered.map((segment) => ({ ...segment, offset: sequenceOffset(segment.sequence, base) })).filter((segment) => segment.offset >= 0 && segment.data.length);
  if (!normalized.length) return { data: Buffer.alloc(0), gaps: [], segments: 0, bytes: 0 };
  let end = 0;
  for (const segment of normalized) end = Math.max(end, segment.offset + segment.data.length);
  const data = Buffer.alloc(end);
  const covered = new Uint8Array(end);
  const gaps = [];
  let retransmissions = 0;
  for (const segment of normalized) {
    let overlap = 0;
    for (let index = 0; index < segment.data.length; index += 1) {
      const position = segment.offset + index;
      if (!covered[position]) {
        data[position] = segment.data[index];
        covered[position] = 1;
      } else {
        overlap += 1;
      }
    }
    if (overlap > 0) retransmissions += 1;
  }
  let gapStart = -1;
  for (let index = 0; index <= covered.length; index += 1) {
    const missing = index < covered.length && covered[index] === 0;
    if (missing && gapStart < 0) gapStart = index;
    if (!missing && gapStart >= 0) {
      gaps.push({ offset: gapStart, length: index - gapStart });
      gapStart = -1;
    }
  }
  return { data, gaps, segments: normalized.length, bytes: end, retransmissions };
}

export function buildTcpStreams(packets) {
  const streams = new Map();
  for (const packet of packets) {
    if (!packet.tcp || !packet.stream && packet.stream !== 0) continue;
    const payload = packetPayload(packet);
    if (!payload.length) continue;
    const from = endpoint(packet);
    const to = destination(packet);
    const key = `${from} → ${to}`;
    const stream = streams.get(packet.stream) || {
      id: packet.stream,
      protocol: "tcp",
      packets: 0,
      bytes: 0,
      directions: new Map()
    };
    const direction = stream.directions.get(key) || { from, to, segments: [] };
    direction.segments.push({ sequence: packet.tcp.sequence, data: payload, packet: packet.number, timestamp: packet.timestamp });
    stream.directions.set(key, direction);
    stream.packets += 1;
    stream.bytes += payload.length;
    streams.set(packet.stream, stream);
  }
  return [...streams.values()].map((stream) => ({
    id: stream.id,
    protocol: stream.protocol,
    packets: stream.packets,
    bytes: stream.bytes,
    directions: [...stream.directions.values()].map((direction) => ({
      from: direction.from,
      to: direction.to,
      ...reassembleDirection(direction.segments)
    }))
  })).sort((left, right) => left.id - right.id);
}

export function buildUdpStreams(packets) {
  const streams = new Map();
  for (const packet of packets) {
    if (!packet.udp || (!packet.stream && packet.stream !== 0)) continue;
    const payload = packetPayload(packet);
    if (!payload.length) continue;
    const from = endpoint(packet);
    const to = destination(packet);
    const key = `${from} → ${to}`;
    const stream = streams.get(packet.stream) || { id: packet.stream, protocol: "udp", packets: 0, bytes: 0, directions: new Map() };
    const direction = stream.directions.get(key) || { from, to, chunks: [] };
    direction.chunks.push(payload);
    stream.directions.set(key, direction);
    stream.packets += 1;
    stream.bytes += payload.length;
    streams.set(packet.stream, stream);
  }
  return [...streams.values()].map((stream) => ({
    id: stream.id,
    protocol: stream.protocol,
    packets: stream.packets,
    bytes: stream.bytes,
    directions: [...stream.directions.values()].map((direction) => ({
      from: direction.from,
      to: direction.to,
      data: Buffer.concat(direction.chunks),
      gaps: [],
      segments: direction.chunks.length,
      bytes: Buffer.concat(direction.chunks).length,
      retransmissions: 0
    }))
  })).sort((left, right) => left.id - right.id);
}

export function buildStreams(packets) {
  return [...buildTcpStreams(packets), ...buildUdpStreams(packets)].sort((left, right) => left.protocol.localeCompare(right.protocol) || left.id - right.id);
}
