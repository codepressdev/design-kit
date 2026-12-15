/**
 * A WebSocket (RFC 6455) of Node built-ins alone, for the canvas server's
 * live simulator relay (ios-live.mjs): the package has no dependencies, and
 * Node 20 has no WebSocket client without a flag, nor any server.
 *
 * - `acceptWebSocket` answers an `upgrade` the server got, as a server: its
 *   frames go out unmasked and must come in masked.
 * - `connectWebSocket` opens one to another server over `node:http`, as a
 *   client: its frames go out masked.
 *
 * Both give a `WebSocketConnection`: `message` (data, isBinary) and `close`
 * (code, reason) events, `send` and `close`. Text and binary messages,
 * fragments, ping and pong, and the closing handshake are handled; there are
 * no extensions (no compression is offered or accepted).
 */
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { request as httpRequest } from "node:http";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

/** The `Sec-WebSocket-Accept` a server answers for `key`. */
export function acceptKey(key) {
  return createHash("sha1")
    .update(String(key) + GUID)
    .digest("base64");
}

/** The subprotocols a request offers, in its order. */
export function offeredProtocols(headers) {
  const value = headers?.["sec-websocket-protocol"];
  const text = Array.isArray(value) ? value.join(",") : value;
  return typeof text === "string"
    ? text
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : [];
}

/** One frame's bytes; masked (a client's) when `mask` is true. */
export function encodeFrame(
  opcode,
  payload,
  { mask = false, fin = true } = {},
) {
  const data = Buffer.isBuffer(payload)
    ? payload
    : Buffer.from(payload ?? "", "utf8");
  const length = data.length;
  const extra = length < 126 ? 0 : length < 65536 ? 2 : 8;
  const head = Buffer.alloc(2 + extra + (mask ? 4 : 0));
  head[0] = (fin ? 0x80 : 0) | opcode;
  head[1] =
    (mask ? 0x80 : 0) | (extra === 0 ? length : extra === 2 ? 126 : 127);
  if (extra === 2) head.writeUInt16BE(length, 2);
  else if (extra === 8) head.writeBigUInt64BE(BigInt(length), 2);
  if (!mask) return Buffer.concat([head, data]);
  const key = randomBytes(4);
  key.copy(head, 2 + extra);
  const out = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 1) out[i] = data[i] ^ key[i & 3];
  return Buffer.concat([head, out]);
}

/**
 * Either end of an open WebSocket over `socket`.
 *
 * @param {import("node:stream").Duplex} socket
 * @param {{ client: boolean, maxPayload?: number, protocol?: string }} options
 *   `client`: this end masks what it sends and takes only unmasked frames;
 *   a server the reverse. `maxPayload`: the largest message taken; a bigger
 *   one closes with 1009.
 */
export class WebSocketConnection extends EventEmitter {
  constructor(
    socket,
    { client, maxPayload = 16 * 1024 * 1024, protocol = "", head = null },
  ) {
    super();
    this.socket = socket;
    this.client = client;
    this.maxPayload = maxPayload;
    this.protocol = protocol;
    this.readyState = "open";
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentSize = 0;
    this.closeSent = false;
    this.closeEmitted = false;
    socket.setNoDelay?.(true);
    // Bytes already read (`head`), then the socket's, once the caller has
    // added its listeners: the socket stays paused until then.
    setImmediate(() => {
      if (head?.length) this.receive(head);
      socket.on("data", (chunk) => this.receive(chunk));
    });
    socket.on("end", () => this.finish(1006, ""));
    socket.on("close", () => this.finish(1006, ""));
    socket.on("error", () => this.finish(1006, ""));
  }

  /** Bytes queued on the socket and not yet written. */
  get bufferedAmount() {
    return this.socket.writableLength ?? 0;
  }

  send(data, { binary = Buffer.isBuffer(data) } = {}) {
    if (this.readyState !== "open") return false;
    return this.write(
      encodeFrame(binary ? OP_BINARY : OP_TEXT, data, {
        mask: this.client,
      }),
    );
  }

  /** Starts the closing handshake; the socket ends once the other end answers. */
  close(code = 1000, reason = "") {
    if (this.readyState === "closed") return;
    if (!this.closeSent) {
      this.closeSent = true;
      const words = Buffer.from(String(reason).slice(0, 120), "utf8");
      const body = Buffer.alloc(2 + words.length);
      body.writeUInt16BE(validCloseCode(code) ? code : 1000, 0);
      words.copy(body, 2);
      this.write(encodeFrame(OP_CLOSE, body, { mask: this.client }));
    }
    this.readyState = "closing";
    // An end that never answers is let go of.
    const timer = setTimeout(() => this.destroy(), 2_000);
    timer.unref?.();
  }

  /** Ends at once, without a closing handshake. */
  destroy() {
    this.socket.destroy();
    this.finish(1006, "");
  }

  write(bytes) {
    if (this.socket.destroyed || !this.socket.writable) return false;
    try {
      this.socket.write(bytes);
      return true;
    } catch {
      return false;
    }
  }

  finish(code, reason) {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.readyState = "closed";
    if (!this.socket.destroyed) this.socket.destroy();
    this.emit("close", code, reason);
  }

  fail(code, reason) {
    this.close(code, reason);
    this.socket.end();
    this.finish(code, reason);
  }

  receive(chunk) {
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.readyState !== "closed") {
      const frame = this.parse();
      if (!frame) return;
      this.onFrame(frame);
    }
  }

  /** The next whole frame in the buffer, taken out of it, or null. */
  parse() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const rsv = buf[0] & 0x70;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let length = buf[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) return null;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(this.maxPayload)) {
        this.fail(1009, "message too big");
        return null;
      }
      length = Number(big);
      offset = 10;
    }
    if (rsv) {
      this.fail(1002, "no extensions");
      return null;
    }
    // A server takes only masked frames, a client only unmasked ones.
    if (masked === this.client) {
      this.fail(1002, masked ? "masked frame" : "unmasked frame");
      return null;
    }
    if (length > this.maxPayload) {
      this.fail(1009, "message too big");
      return null;
    }
    const keyAt = offset;
    if (masked) offset += 4;
    if (buf.length < offset + length) return null;
    let payload = buf.subarray(offset, offset + length);
    if (masked) {
      const key = buf.subarray(keyAt, keyAt + 4);
      const out = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i += 1) out[i] = payload[i] ^ key[i & 3];
      payload = out;
    } else payload = Buffer.from(payload);
    this.buffer = buf.subarray(offset + length);
    return { fin, opcode, payload };
  }

  onFrame({ fin, opcode, payload }) {
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125)
        return this.fail(1002, "bad control frame");
      if (opcode === OP_PING)
        return void this.write(
          encodeFrame(OP_PONG, payload, { mask: this.client }),
        );
      if (opcode === OP_PONG) return undefined;
      if (opcode === OP_CLOSE) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason =
          payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        if (!this.closeSent) {
          this.closeSent = true;
          const body =
            payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0);
          this.write(encodeFrame(OP_CLOSE, body, { mask: this.client }));
        }
        this.socket.end();
        return this.finish(code, reason);
      }
      return this.fail(1002, "unknown opcode");
    }
    if (opcode === OP_CONTINUATION) {
      if (!this.fragmentOpcode) return this.fail(1002, "stray continuation");
    } else if (opcode === OP_TEXT || opcode === OP_BINARY) {
      if (this.fragmentOpcode) return this.fail(1002, "unfinished message");
      this.fragmentOpcode = opcode;
    } else return this.fail(1002, "unknown opcode");
    this.fragmentSize += payload.length;
    if (this.fragmentSize > this.maxPayload)
      return this.fail(1009, "message too big");
    this.fragments.push(payload);
    if (!fin) return undefined;
    const data =
      this.fragments.length === 1
        ? this.fragments[0]
        : Buffer.concat(this.fragments);
    const isBinary = this.fragmentOpcode === OP_BINARY;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentSize = 0;
    if (this.readyState === "open") this.emit("message", data, isBinary);
    return undefined;
  }
}

function validCloseCode(code) {
  return (
    Number.isInteger(code) &&
    ((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
      (code >= 3000 && code <= 4999))
  );
}

/**
 * Answers an HTTP upgrade as a WebSocket server, choosing `protocol` (which
 * the caller has checked the request offers). Resolves nothing: returns the
 * connection at once, with `head` (bytes already read) fed to it.
 */
export function acceptWebSocket(
  request,
  socket,
  head,
  { protocol, maxPayload } = {},
) {
  const key = request.headers["sec-websocket-key"];
  const version = request.headers["sec-websocket-version"];
  if (
    String(request.headers.upgrade ?? "").toLowerCase() !== "websocket" ||
    typeof key !== "string" ||
    !key ||
    version !== "13"
  ) {
    socket.end(
      "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
    return null;
  }
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${acceptKey(key)}`,
      ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
      "",
      "",
    ].join("\r\n"),
  );
  const connection = new WebSocketConnection(socket, {
    client: false,
    maxPayload,
    protocol,
    head,
  });
  return connection;
}

/** Refuses an upgrade with an HTTP status, e.g. "403 Forbidden". */
export function refuseUpgrade(socket, status = "403 Forbidden") {
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/**
 * Opens a WebSocket to `url` (`ws://`) as a client. Rejects with an error
 * whose `status` is the HTTP status a refusal answered, or 0 when the server
 * could not be reached or did not answer within `timeoutMs`.
 *
 * @param {string} url
 * @param {{ protocols?: string[], headers?: Record<string, string>,
 *   timeoutMs?: number, maxPayload?: number,
 *   request?: typeof import("node:http").request }} [options]
 *   `headers` go on the upgrade request as they are; no `Origin` is sent
 *   unless one is given.
 */
export function connectWebSocket(
  url,
  {
    protocols = [],
    headers = {},
    timeoutMs = 15_000,
    maxPayload,
    request = httpRequest,
  } = {},
) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== "ws:")
      return reject(
        Object.assign(new Error("only ws:// is supported"), { status: 0 }),
      );
    const key = randomBytes(16).toString("base64");
    let settled = false;
    const done = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const req = request({
      host: target.hostname.replace(/^\[|\]$/g, ""),
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: {
        Host: target.host,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        ...(protocols.length
          ? { "Sec-WebSocket-Protocol": protocols.join(", ") }
          : {}),
        ...headers,
      },
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(
        Object.assign(new Error("the WebSocket did not open in time"), {
          status: 0,
        }),
      );
    }, timeoutMs);
    timer.unref?.();
    req.on("upgrade", (response, socket, head) => {
      const chosen = String(response.headers["sec-websocket-protocol"] ?? "");
      if (
        response.headers["sec-websocket-accept"] !== acceptKey(key) ||
        (chosen && !protocols.includes(chosen))
      ) {
        socket.destroy();
        return done(
          Object.assign(new Error("bad WebSocket handshake"), { status: 0 }),
        );
      }
      const connection = new WebSocketConnection(socket, {
        client: true,
        maxPayload,
        protocol: chosen,
        head,
      });
      done(null, connection);
    });
    req.on("response", (response) => {
      response.resume();
      done(
        Object.assign(
          new Error(`the WebSocket was refused (HTTP ${response.statusCode})`),
          { status: response.statusCode ?? 0 },
        ),
      );
    });
    req.on("error", (error) =>
      done(
        Object.assign(new Error(error?.message ?? String(error)), {
          status: 0,
        }),
      ),
    );
    req.end();
  });
}
