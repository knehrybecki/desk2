// One HTTP/2 request over a TCP socket of the Worker.
//
// Apple takes notifications only over HTTP/2. Cloudflare does not promise it for `fetch()`
// (github.com/cloudflare/workerd/issues/4841), so this speaks the little of it that one short
// request needs. Apple accepts it without ALPN, which `connect()` cannot set.
import { connect } from "cloudflare:sockets";

const DATA = 0, HEADERS = 1, RESET = 3, SETTINGS = 4, PING = 6, GOAWAY = 7, CONTINUATION = 9;
const END_STREAM = 1, ACK = 1, END_HEADERS = 4, PADDED = 8, PRIORITY = 32;
/** Without SETTINGS that say otherwise, neither side may send a longer frame. */
const MAX_FRAME = 16384;
const MAX_ANSWER = 64 * 1024;
const encoder = new TextEncoder();

function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function frame(type, flags, stream, body = new Uint8Array()) {
  const n = body.length;
  return join([new Uint8Array([n >> 16, n >> 8, n, type, flags, stream >>> 24, stream >> 16, stream >> 8, stream]), body]);
}

/** A header text: its length (7 bits, then groups of 7) and plain bytes, no Huffman. */
function text(value) {
  const bytes = encoder.encode(value);
  const size = [];
  if (bytes.length < 127) size.push(bytes.length);
  else {
    size.push(127);
    let left = bytes.length - 127;
    for (; left >= 128; left >>= 7) size.push((left & 127) | 128);
    size.push(left);
  }
  return join([new Uint8Array(size), bytes]);
}

/** Every header is "literal, not remembered, new name". */
const headerBlock = (headers) => join(headers.flatMap(([name, value]) => [new Uint8Array([0]), text(name), text(value)]));

/** Digits in the Huffman code of HPACK: 0-2 have five bits, 3-9 have six. */
function huffmanDigits(bytes) {
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("");
  let out = "";
  for (let at = 0; out.length < 3; ) {
    const five = parseInt(bits.slice(at, at + 5), 2);
    if (five <= 2) { out += five; at += 5; continue; }
    const six = parseInt(bits.slice(at, at + 6), 2);
    if (!(six >= 25 && six <= 31)) return "";
    out += six - 22;
    at += 6;
  }
  return out;
}

/** `:status` always comes first; the other headers are not needed. */
export function statusOf(block) {
  let at = 0;
  while ((block[at] & 0xe0) === 0x20) {
    // A new size of the header table.
    if ((block[at++] & 31) === 31) while (block[at++] & 128);
  }
  const known = { 0x88: 200, 0x89: 204, 0x8a: 206, 0x8b: 304, 0x8c: 400, 0x8d: 404, 0x8e: 500 }[block[at]];
  if (known) return known;
  const first = block[at];
  const byName = (first & 0xc0) === 0x40 ? first & 63 : first & 15;
  if (first >= 0x80 || byName < 8 || byName > 14) return 0;
  const size = block[at + 1] & 127;
  const raw = block.subarray(at + 2, at + 2 + size);
  return Number(block[at + 1] & 128 ? huffmanDigits(raw) : new TextDecoder().decode(raw)) || 0;
}

/** Takes the padding and the priority out of a HEADERS or DATA frame. */
function content(type, flags, body) {
  let from = 0, to = body.length;
  if (flags & PADDED) { from = 1; to -= body[0]; }
  if (type === HEADERS && flags & PRIORITY) from += 5;
  return body.subarray(from, to);
}

async function exchange(socket, host, path, headers, body) {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const block = headerBlock([[":method", "POST"], [":scheme", "https"], [":authority", host], [":path", path], ...headers]);
  const payload = encoder.encode(body);
  if (block.length > MAX_FRAME || payload.length > MAX_FRAME) throw new Error("request too long");
  await writer.write(join([
    encoder.encode("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"),
    // No remembered headers (1 = 0) and no server push (2 = 0).
    frame(SETTINGS, 0, 0, new Uint8Array([0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0])),
    frame(HEADERS, END_HEADERS, 1, block),
    frame(DATA, END_STREAM, 1, payload),
  ]));

  let buffer = new Uint8Array(), received = 0;
  const head = [], answer = [];
  let ended = false, whole = false;
  for (;;) {
    while (buffer.length < 9 || buffer.length < 9 + ((buffer[0] << 16) | (buffer[1] << 8) | buffer[2])) {
      const { value, done } = await reader.read();
      if (done) throw new Error("connection closed");
      received += value.byteLength;
      if (received > MAX_ANSWER) throw new Error("answer too long");
      buffer = join([buffer, new Uint8Array(value)]);
    }
    const size = (buffer[0] << 16) | (buffer[1] << 8) | buffer[2];
    const [type, flags] = [buffer[3], buffer[4]];
    const stream = ((buffer[5] & 127) << 24) | (buffer[6] << 16) | (buffer[7] << 8) | buffer[8];
    const part = buffer.slice(9, 9 + size);
    buffer = buffer.slice(9 + size);
    if (type === SETTINGS && !(flags & ACK)) await writer.write(frame(SETTINGS, ACK, 0));
    else if (type === PING && !(flags & ACK)) await writer.write(frame(PING, ACK, 0, part));
    else if (type === GOAWAY) {
      // It names the last request it still answers. Ours may be that one: Apple says goodbye this way
      // to a connection it will not use again, and trying once more would show the notice twice.
      if ((((part[0] & 127) << 24) | (part[1] << 16) | (part[2] << 8) | part[3]) < 1) throw new Error("connection refused");
    } else if (stream !== 1) continue;
    else if (type === RESET) throw new Error("request refused");
    else if (type === HEADERS) head.push(content(type, flags, part));
    else if (type === CONTINUATION) head.push(part);
    else if (type === DATA) answer.push(content(type, flags, part));
    if (stream !== 1) continue;
    // Long headers come in several frames, and the first of them may already end the stream.
    if ((type === HEADERS || type === DATA) && flags & END_STREAM) ended = true;
    if ((type === HEADERS || type === CONTINUATION) && flags & END_HEADERS) whole = true;
    if (ended && whole) return { status: statusOf(join(head)), body: new TextDecoder().decode(join(answer)) };
  }
}

/** `address.plain` is for tests only: a pretend Apple on this computer has no trusted certificate. */
export async function post(address, path, headers, body, timeoutMs = 6000) {
  const socket = connect({ hostname: address.host, port: address.port }, { secureTransport: address.plain ? "off" : "on" });
  // Rejects again what the reads below already report.
  socket.closed.catch(() => {});
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); });
  try {
    return await Promise.race([exchange(socket, address.host, path, headers, body), late]);
  } finally {
    clearTimeout(timer);
    socket.close().catch(() => {});
  }
}
