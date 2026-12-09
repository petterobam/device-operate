// Small, safe display-filter evaluator for the built-in packet workspace.
// It intentionally implements a bounded subset of Wireshark display-filter
// syntax instead of evaluating arbitrary JavaScript.

const MAX_FILTER_LENGTH = 2048;

export class PacketFilterError extends Error {
  constructor(message) {
    super(message);
    this.name = "PacketFilterError";
    this.status = 400;
  }
}

function tokenize(input) {
  const tokens = [];
  let index = 0;
  const source = String(input || "");
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ type: char, value: char });
      index += 1;
      continue;
    }
    const logicalOperator = source.slice(index).match(/^(&&|\|\|)/);
    if (logicalOperator) {
      tokens.push({ type: "boolean", value: logicalOperator[1] === "&&" ? "and" : "or" });
      index += 2;
      continue;
    }
    if (char === "!") {
      tokens.push({ type: "boolean", value: "not" });
      index += 1;
      continue;
    }
    const operator = source.slice(index).match(/^(==|!=|>=|<=|>|<)/);
    if (operator) {
      tokens.push({ type: "operator", value: operator[1] });
      index += operator[1].length;
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      let value = "";
      index += 1;
      let closed = false;
      while (index < source.length) {
        const current = source[index++];
        if (current === "\\" && index < source.length) {
          const escaped = source[index++];
          value += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
        } else if (current === quote) {
          closed = true;
          break;
        } else {
          value += current;
        }
      }
      if (!closed) throw new PacketFilterError("显示过滤器中的字符串没有闭合");
      tokens.push({ type: "value", value });
      continue;
    }
    const word = source.slice(index).match(/^[A-Za-z0-9_.:/+\-*]+/);
    if (!word) throw new PacketFilterError(`无法识别过滤器字符：${char}`);
    const value = word[0];
    const lower = value.toLowerCase();
    if (lower === "and" || lower === "or" || lower === "not") tokens.push({ type: "boolean", value: lower });
    else if (lower === "contains" || lower === "matches") tokens.push({ type: "operator", value: lower });
    else if (["eq", "ne", "gt", "lt", "ge", "le"].includes(lower)) tokens.push({
      type: "operator",
      value: { eq: "==", ne: "!=", gt: ">", lt: "<", ge: ">=", le: "<=" }[lower]
    });
    else if (/^\d+(?:\.\d+)?$/.test(value)) tokens.push({ type: "number", value: Number(value), raw: value });
    else tokens.push({ type: "identifier", value });
    index += value.length;
  }
  return tokens;
}

function valuesFor(packet, field) {
  const value = packet?.fields?.[field];
  if (value !== undefined && value !== null) return Array.isArray(value) ? value : [value];
  const protocol = String(packet?.protocol || "").toLowerCase();
  const protocols = (packet?.protocols || []).map((entry) => String(entry).toLowerCase());
  const lowerField = field.toLowerCase();
  if (lowerField === protocol || protocols.includes(lowerField)) return [true];
  const computed = {
    "frame.number": packet?.number,
    "frame.len": packet?.length,
    "frame.cap_len": packet?.capturedLength,
    "tcp.stream": packet?.stream,
    "udp.stream": packet?.stream,
    "tcp.flags.syn": packet?.tcp?.flags?.includes("SYN") ? 1 : 0,
    "tcp.flags.ack": packet?.tcp?.flags?.includes("ACK") ? 1 : 0,
    "tcp.flags.fin": packet?.tcp?.flags?.includes("FIN") ? 1 : 0,
    "tcp.flags.reset": packet?.tcp?.flags?.includes("RST") ? 1 : 0,
    "http.request": Boolean(packet?.http?.request),
    "http.response": Boolean(packet?.http?.response),
    "http.request.method": packet?.http?.request?.method,
    "http.request.uri": packet?.http?.request?.target,
    "http.host": packet?.http?.headers?.host,
    "http.response.code": packet?.http?.response?.status,
    "tls.handshake.type": packet?.tls?.handshakeType,
    "tls.handshake.extensions_server_name": packet?.tls?.sni,
    "dns.qry.name": packet?.dns?.questions?.[0]?.name,
    "dns.flags.response": packet?.dns?.isResponse ? 1 : 0,
    "ip.src": packet?.ipSource,
    "ip.dst": packet?.ipDestination,
    "ip.addr": packet?.ipSource && packet?.ipDestination ? [packet.ipSource, packet.ipDestination] : packet?.ipSource || packet?.ipDestination,
    "ipv6.src": packet?.ipSource,
    "ipv6.dst": packet?.ipDestination,
    "tcp.srcport": packet?.tcp?.sourcePort,
    "tcp.dstport": packet?.tcp?.destinationPort,
    "tcp.port": packet?.tcp ? [packet.tcp.sourcePort, packet.tcp.destinationPort] : undefined,
    "udp.srcport": packet?.udp?.sourcePort,
    "udp.dstport": packet?.udp?.destinationPort,
    "udp.port": packet?.udp ? [packet.udp.sourcePort, packet.udp.destinationPort] : undefined,
    "eth.src": packet?.ethernetSource,
    "eth.dst": packet?.ethernetDestination,
    frame: packet?.raw ? packet.raw.toString("latin1") : "",
    data: packet?._payload ? packet._payload.toString("latin1") : "",
    "tcp.payload": packet?._payload && packet.tcp ? packet._payload.toString("latin1") : undefined,
    "udp.payload": packet?._payload && packet.udp ? packet._payload.toString("latin1") : undefined
  };
  const computedValue = computed[field];
  if (computedValue !== undefined && computedValue !== null) return Array.isArray(computedValue) ? computedValue : [computedValue];
  return [];
}

function compareValue(actual, operator, expected) {
  if (Array.isArray(actual)) {
    if (operator === "!=") return actual.every((entry) => compareValue(entry, operator, expected));
    return actual.some((entry) => compareValue(entry, operator, expected));
  }
  if (operator === "contains") return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
  if (operator === "matches") {
    try {
      return new RegExp(String(expected), "i").test(String(actual ?? ""));
    } catch {
      throw new PacketFilterError("matches 正则表达式不合法");
    }
  }
  const numericActual = typeof actual === "number" ? actual : Number(actual);
  const numericExpected = typeof expected === "number" ? expected : Number(expected);
  const bothNumeric = Number.isFinite(numericActual) && Number.isFinite(numericExpected) && String(actual).trim() !== "" && String(expected).trim() !== "";
  if (operator === "==") return bothNumeric ? numericActual === numericExpected : String(actual).toLowerCase() === String(expected).toLowerCase();
  if (operator === "!=") return bothNumeric ? numericActual !== numericExpected : String(actual).toLowerCase() !== String(expected).toLowerCase();
  if (bothNumeric && operator === ">") return numericActual > numericExpected;
  if (bothNumeric && operator === "<") return numericActual < numericExpected;
  if (bothNumeric && operator === ">=") return numericActual >= numericExpected;
  if (bothNumeric && operator === "<=") return numericActual <= numericExpected;
  return false;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.index = 0;
  }

  peek() {
    return this.tokens[this.index] || null;
  }

  consume() {
    const token = this.peek();
    if (token) this.index += 1;
    return token;
  }

  match(type, value) {
    const token = this.peek();
    if (!token || token.type !== type) return false;
    if (value !== undefined && token.value !== value) return false;
    this.index += 1;
    return true;
  }

  parse() {
    if (!this.tokens.length) return () => true;
    const expression = this.parseOr();
    if (this.peek()) throw new PacketFilterError(`过滤器在“${this.peek().value}”附近无法解析`);
    return expression;
  }

  parseOr() {
    let left = this.parseAnd();
    while (this.match("boolean", "or")) {
      const right = this.parseAnd();
      const previous = left;
      left = (packet) => previous(packet) || right(packet);
    }
    return left;
  }

  parseAnd() {
    let left = this.parseUnary();
    while (true) {
      if (this.match("boolean", "and")) {
        const right = this.parseUnary();
        const previous = left;
        left = (packet) => previous(packet) && right(packet);
        continue;
      }
      const token = this.peek();
      if (token && (token.type === "identifier" || token.type === "(" || (token.type === "boolean" && token.value === "not"))) {
        const right = this.parseUnary();
        const previous = left;
        left = (packet) => previous(packet) && right(packet);
        continue;
      }
      break;
    }
    return left;
  }

  parseUnary() {
    if (this.match("boolean", "not")) {
      const expression = this.parseUnary();
      return (packet) => !expression(packet);
    }
    if (this.match("(")) {
      const expression = this.parseOr();
      if (!this.match(")")) throw new PacketFilterError("过滤器缺少右括号");
      return expression;
    }
    return this.parsePredicate();
  }

  parsePredicate() {
    const field = this.consume();
    if (!field || field.type !== "identifier") throw new PacketFilterError(`过滤器需要字段名，实际为“${field?.value || "结尾"}”`);
    const operator = this.peek();
    if (!operator || operator.type !== "operator") {
      return (packet) => valuesFor(packet, field.value).some((value) => Boolean(value));
    }
    this.consume();
    const expected = this.consume();
    if (!expected || !["identifier", "number", "value"].includes(expected.type)) {
      throw new PacketFilterError(`字段 ${field.value} 后缺少比较值`);
    }
    const expectedValue = expected.type === "number" ? expected.value : expected.value;
    return (packet) => valuesFor(packet, field.value).some((actual) => compareValue(actual, operator.value, expectedValue));
  }
}

export function compilePacketFilter(filter) {
  const source = String(filter || "").trim();
  if (source.length > MAX_FILTER_LENGTH) throw new PacketFilterError("显示过滤器过长");
  return new Parser(tokenize(source)).parse();
}

export function evaluatePacketFilter(packet, filter) {
  return compilePacketFilter(filter)(packet);
}
