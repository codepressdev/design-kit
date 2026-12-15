/**
 * A stand-in for CodePress Terminal's live simulator routes
 * (`/api/terminal/simulator/live/*`, apps/terminal/server/simulator-live-routes.ts)
 * for the canvas's live tiles (#31100): the same answers and refusals,
 * including the gate's (a request with an Origin header, or without the
 * host secret, is refused), and a stream of frames out and input in.
 */
import { createServer } from "node:http";

import {
  acceptWebSocket,
  offeredProtocols,
  refuseUpgrade,
} from "../../src/canvas/ws.mjs";
import { makePng } from "../helpers/kit-fixture.mjs";

const BASE = "/api/terminal/simulator/live";
const SECRET_PREFIX = "codepress.host-secret.";
const TICKET_PREFIX = "codepress.simulator-live-ticket.";

/** A JPEG's first bytes: enough for a viewer to take as a frame. */
export const FRAME = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
]);

export async function startFakeTerminalPool({
  secret = "host-secret-value-0123456789",
  devices = [
    {
      id: "SIM-1",
      name: "iPhone 16 Pro",
      state: "booted",
      heldBy: null,
      bootedByTerminal: true,
      warm: true,
    },
  ],
  maxBooted = 4,
  platform = "darwin",
  enabled = true,
  snapshotPng = () => makePng(60, 130, { background: [255, 0, 0] }),
  /** The frame each stream gets (a browser test gives a real picture). */
  frame = FRAME,
} = {}) {
  const state = {
    requests: [],
    upgrades: [],
    inputs: [],
    sessions: new Map(),
    agentLeases: [],
    busy: null,
    /** A promise the next attach waits on before Terminal answers it: a
     *  test holds an attach (or a retarget) in flight. One attach takes it. */
    hold: null,
    enabled,
    sockets: new Set(),
    tickets: new Map(),
    nextId: 1,
  };
  /** Waiters for `when`: each is checked after every request and input. */
  const waiters = new Set();
  const changed = () => {
    for (const waiter of waiters) if (waiter.check()) waiter.done();
  };

  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const pool = () => ({
    enabled: state.enabled,
    usable: state.enabled && devices.length > 0,
    platform,
    maxBooted,
    activeLeases: [
      ...[...state.sessions.values()].map((session) => ({
        leaseId: session.sessionId,
        deviceId: session.deviceId,
        deviceName: "iPhone 16 Pro",
        ownerKind: "canvas",
        ...(session.screenId ? { screenId: session.screenId } : {}),
      })),
      ...state.agentLeases,
    ],
    devices,
  });

  const view = (session, retargeted) => {
    const ticket = `ticket-${session.sessionId}-${state.nextId++}`;
    state.tickets.set(ticket, session.sessionId);
    return {
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      deviceName: "iPhone 16 Pro",
      width: 1179,
      height: 2556,
      fps: 4,
      theme: session.theme ?? null,
      screenId: session.screenId ?? null,
      bootedHere: false,
      retargeted,
      warnings: [],
      wsPath: `${BASE}/${session.sessionId}/stream`,
      streamProtocol: "codepress.simulator-live.v1",
      streamTicket: ticket,
      streamTicketExpiresInMs: 60_000,
    };
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text ? JSON.parse(text) : undefined;
      const url = new URL(req.url, "http://127.0.0.1");
      state.requests.push({
        method: req.method,
        path: url.pathname,
        headers: req.headers,
        body,
      });
      queueMicrotask(changed);
      // Terminal's gate: a browser's Origin from another port, or no secret.
      if (req.headers.origin)
        return json(res, 403, { error: "origin", code: "origin_not_allowed" });
      if (req.headers["x-codepress-host-secret"] !== secret)
        return json(res, 403, { error: "secret", code: "not_authenticated" });
      if (req.method === "GET" && url.pathname === `${BASE}/pool`)
        return json(res, 200, pool());
      if (req.method === "POST" && url.pathname === `${BASE}/attach`) {
        if (state.hold) {
          const gate = state.hold;
          state.hold = null;
          void gate.then(() => answerAttach(res, body));
          return;
        }
        return answerAttach(res, body);
      }
      const match = new RegExp(`^${BASE}/([^/]+)/(navigate|detach)$`).exec(
        url.pathname,
      );
      if (req.method === "POST" && match) {
        return answerSession(res, body, match);
      }
      json(res, 404, { error: "no route", code: "not_found" });
    });
  });

  /** Terminal's POST attach: a new session, or a retarget with `sessionId`. */
  function answerAttach(res, body) {
    if (!state.enabled)
      return json(res, 403, {
        error: "Simulators are off",
        code: "simulator_disabled",
      });
    if (body?.sessionId) {
      const session = state.sessions.get(body.sessionId);
      if (!session) return json(res, 404, { error: "gone", code: "not_found" });
      Object.assign(session, {
        theme: body.theme ?? session.theme,
        screenId: body.screenId ?? session.screenId,
        url: body.url ?? session.url,
        bundleId: body.bundleId ?? session.bundleId,
      });
      return json(res, 200, view(session, true));
    }
    if (state.busy) return json(res, 409, state.busy);
    const sessionId = `sess-${state.nextId++}`;
    const session = {
      sessionId,
      deviceId: body?.deviceId ?? "SIM-1",
      theme: body?.theme,
      screenId: body?.screenId,
      url: body?.url,
      bundleId: body?.bundleId,
    };
    state.sessions.set(sessionId, session);
    return json(res, 200, view(session, false));
  }

  /** Terminal's POST <session>/navigate and <session>/detach. */
  function answerSession(res, body, match) {
    const session = state.sessions.get(match[1]);
    if (!session) return json(res, 404, { error: "gone", code: "not_found" });
    if (match[2] === "navigate") {
      Object.assign(session, {
        theme: body?.theme ?? session.theme,
        screenId: body?.screenId ?? session.screenId,
        url: body?.url ?? session.url,
      });
      const { streamTicket, ...rest } = view(session, true);
      state.tickets.delete(streamTicket);
      return json(res, 200, rest);
    }
    state.sessions.delete(session.sessionId);
    for (const socket of state.sockets)
      if (socket.sessionId === session.sessionId)
        socket.close(4000, "detached");
    if (!body?.snapBack) return json(res, 200, {});
    return json(res, 200, {
      snapshot: {
        pngBase64: snapshotPng().toString("base64"),
        elements: [
          {
            AXLabel: "Snapped Button",
            role: "Button",
            frame: { x: 10, y: 20, width: 100, height: 40 },
          },
        ],
        width: 1179,
        height: 2556,
        theme: session.theme ?? "light",
      },
    });
  }

  server.on("upgrade", (req, socket, head) => {
    const offered = offeredProtocols(req.headers);
    state.upgrades.push({
      path: req.url,
      headers: req.headers,
      protocols: offered,
    });
    const match = new RegExp(`^${BASE}/([^/]+)/stream$`).exec(
      new URL(req.url, "http://x").pathname,
    );
    const sessionId = match?.[1];
    const ticket = offered
      .find((name) => name.startsWith(TICKET_PREFIX))
      ?.slice(TICKET_PREFIX.length);
    const ticketOk = ticket && state.tickets.get(ticket) === sessionId;
    if (ticket) state.tickets.delete(ticket);
    const secretOk = offered.includes(`${SECRET_PREFIX}${secret}`);
    if (req.headers.origin || !(secretOk || ticketOk))
      return refuseUpgrade(socket);
    if (!state.sessions.has(sessionId))
      return refuseUpgrade(socket, "404 Not Found");
    const ws = acceptWebSocket(req, socket, head, {
      protocol: "codepress.simulator-live.v1",
    });
    ws.sessionId = sessionId;
    state.sockets.add(ws);
    ws.on("close", () => state.sockets.delete(ws));
    ws.on("message", (data, isBinary) => {
      if (!isBinary) {
        state.inputs.push({
          sessionId,
          message: JSON.parse(data.toString("utf8")),
        });
        changed();
      }
    });
    ws.send(
      JSON.stringify({
        type: "state",
        state: "streaming",
        fps: 4,
        width: 1179,
        height: 2556,
        mime: "image/jpeg",
      }),
    );
    ws.send(frame, { binary: true });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    secret,
    state,
    /** Resolves once `check()` holds, looked at after every request and
     *  input the pool receives (and now). */
    when(check) {
      return new Promise((resolve) => {
        const waiter = {
          check,
          done: () => {
            waiters.delete(waiter);
            resolve();
          },
        };
        if (check()) resolve();
        else waiters.add(waiter);
      });
    },
    /** Sends every open stream one more frame. */
    frame() {
      for (const ws of state.sockets) ws.send(frame, { binary: true });
    },
    close: () =>
      new Promise((resolve) => {
        for (const ws of state.sockets) ws.destroy();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
