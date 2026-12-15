/**
 * Live iOS tiles on a kit canvas (#31100): the local canvas server's bridge
 * to CodePress Terminal's pool of live simulators
 * (`/api/terminal/simulator/live/*`, apps/terminal/server/simulator-live-routes.ts).
 *
 * At rest every iOS screen is its Static Twin (a screenshot with its
 * accessibility elements, ../ios.mjs). ▶ Live on a card asks Terminal for a
 * warm simulator showing that screen; its frames and the person's taps,
 * swipes and typing go through this server; Stop lets the simulator go and
 * draws the card's Static Twin again from its last picture.
 *
 * Terminal answers only this machine's own Terminal window: a loopback
 * request with no Origin of another site and the window's host secret. So
 * the canvas page never talks to Terminal itself. This server does, from
 * Node, with no Origin header; the host secret stays here, and the page
 * reaches it only through these routes, each of which takes the canvas's
 * per-run write token:
 *
 *   GET  /_canvas/ios-live/status → { available, reason?, message?, active,
 *        max, leases, tiles, maxTiles }
 *   POST /_canvas/ios-live/attach { cardId, screenId, width, theme, state,
 *        url?, bundleId?, device? } → { sessionId, cardId, deviceName, width,
 *        height, fps, theme, warnings, replaced?, stream }
 *   POST /_canvas/ios-live/detach { cardId | sessionId, snapBack? }
 *        → { detached, twin?: { cardId, theme, state, rev, html } }
 *   POST /_canvas/ios-live/stop-all → { stopped }
 *   GET  /_canvas/ios-live/twin?card=<cardId> → { cardId, theme, state, rev, html }
 *   WS   /_canvas/ios-live/stream/<sessionId>, subprotocols
 *        "codepress.canvas-live.v1" and "codepress.canvas-token.<write token>":
 *        Terminal's frames and state out, the viewer's input in.
 *
 * Where Terminal is: `CODEPRESS_TERMINAL_SIMULATOR_URL` (and
 * `CODEPRESS_TERMINAL_HOST_SECRET`), else the port and host secret the
 * running Terminal writes in its data folder (`CODEPRESS_DATA_DIR`, else
 * ~/.codepress-terminal): `server-port` and `daemon-secret`. Only a loopback
 * address is ever used. No Terminal, no simulator setting, or a host without
 * simulators (Linux or Windows without x86sim) leaves the canvas on its
 * Static Twins: status says why, and the viewer shows no Live button.
 *
 * A static export (`canvas build --kit`) and a share have none of this.
 */
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import os from "node:os";
import nodePath from "node:path";

import { imageDataUri, IOS_ROUTE_CSS, renderIosScreenHtml } from "../ios.mjs";
import {
  acceptWebSocket,
  connectWebSocket,
  offeredProtocols,
  refuseUpgrade,
} from "./ws.mjs";

export const IOS_LIVE_PATH = "/_canvas/ios-live";
export const IOS_LIVE_STREAM_PREFIX = `${IOS_LIVE_PATH}/stream/`;
/** The subprotocol a viewer's stream speaks. */
export const CANVAS_LIVE_PROTOCOL = "codepress.canvas-live.v1";
/** A browser cannot set a header on a WebSocket: the write token comes as this. */
export const CANVAS_TOKEN_PROTOCOL_PREFIX = "codepress.canvas-token.";

/** Terminal's side of the contract. */
export const TERMINAL_LIVE_PATH = "/api/terminal/simulator/live";
export const TERMINAL_LIVE_PROTOCOL = "codepress.simulator-live.v1";
export const TERMINAL_SECRET_PROTOCOL_PREFIX = "codepress.host-secret.";
export const TERMINAL_TICKET_PROTOCOL_PREFIX =
  "codepress.simulator-live-ticket.";
export const HOST_SECRET_HEADER = "x-codepress-host-secret";

/** Live tiles a canvas holds at once: switching cards moves the one. */
export const DEFAULT_MAX_TILES = 1;
export const MAX_TILES_LIMIT = 8;

/** How long each call to Terminal may take. A first attach boots a
 *  simulator and its first input can take 16–25 s, so attach and navigate
 *  wait long; the pool's status is quick. */
export const TERMINAL_TIMEOUTS = {
  status: 10_000,
  attach: 180_000,
  navigate: 120_000,
  detach: 60_000,
  stream: 15_000,
};
/** Status is read from Terminal at most this often. */
const STATUS_CACHE_MS = 1_500;
/** Snap-back pictures kept, newest last. */
const MAX_TWINS = 64;
/** The most a viewer's socket may have waiting before frames are dropped. */
const MAX_VIEWER_BUFFER = 4 * 1024 * 1024;
/** What a viewer may send Terminal. */
const INPUT_TYPES = new Set([
  "tap",
  "swipe",
  "text",
  "button",
  "open_url",
  "set_theme",
  "set_fps",
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Whether `url` is an http address on this machine. */
export function loopbackHttpUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname))
      return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/**
 * Where Terminal's live pool is: `{ baseUrl, hostSecret, from }`, or
 * `{ reason, message }` when there is none to use.
 */
export function discoverTerminal({
  env = process.env,
  home = os.homedir(),
  readFile = (file) => readFileSync(file, "utf8"),
} = {}) {
  const given = env.CODEPRESS_TERMINAL_SIMULATOR_URL;
  if (given) {
    const baseUrl = loopbackHttpUrl(given);
    if (!baseUrl)
      return {
        reason: "terminal_not_loopback",
        message:
          "CODEPRESS_TERMINAL_SIMULATOR_URL must be an http address on this machine (127.0.0.1 or localhost).",
      };
    const secret = env.CODEPRESS_TERMINAL_HOST_SECRET?.trim();
    return { baseUrl, hostSecret: secret || null, from: "env" };
  }
  const dir =
    env.CODEPRESS_DATA_DIR || nodePath.join(home, ".codepress-terminal");
  let port;
  try {
    port = Number.parseInt(
      readFile(nodePath.join(dir, "server-port")).trim(),
      10,
    );
  } catch {
    port = NaN;
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    return {
      reason: "terminal_not_found",
      message:
        "CodePress Terminal is not running on this machine, so screens stay Static Twins. Open Terminal to use live simulators.",
    };
  let secret = env.CODEPRESS_TERMINAL_HOST_SECRET?.trim() || null;
  if (!secret)
    try {
      secret = readFile(nodePath.join(dir, "daemon-secret")).trim() || null;
    } catch {
      secret = null;
    }
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hostSecret: secret,
    from: "terminal",
  };
}

/**
 * Calls Terminal's live routes from Node: loopback, no Origin, the host
 * secret as its header.
 */
export class TerminalLiveClient {
  constructor({
    baseUrl,
    hostSecret = null,
    request = httpRequest,
    timeouts = TERMINAL_TIMEOUTS,
  }) {
    this.baseUrl = baseUrl;
    this.hostSecret = hostSecret;
    this.request = request;
    this.timeouts = timeouts;
  }

  /** `{ status, body }`; rejects (status 0) when Terminal cannot be reached. */
  call(method, path, body, timeoutMs) {
    const url = new URL(path, this.baseUrl);
    const payload =
      body === undefined ? null : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = this.request({
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          Host: url.host,
          Accept: "application/json",
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(payload.length),
              }
            : {}),
          ...(this.hostSecret ? { [HOST_SECRET_HEADER]: this.hostSecret } : {}),
        },
      });
      const timer = setTimeout(() => {
        req.destroy(
          Object.assign(new Error("Terminal did not answer in time"), {
            status: 0,
            code: "terminal_timeout",
          }),
        );
      }, timeoutMs);
      timer.unref?.();
      req.on("response", (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = null;
          }
          resolve({ status: response.statusCode ?? 0, body: parsed });
        });
        response.on("error", (error) => {
          clearTimeout(timer);
          reject(Object.assign(error, { status: 0 }));
        });
      });
      req.on("error", (error) => {
        clearTimeout(timer);
        reject(
          Object.assign(error, {
            status: 0,
            code: error.code ?? "terminal_unreachable",
          }),
        );
      });
      req.end(payload ?? undefined);
    });
  }

  pool() {
    return this.call(
      "GET",
      `${TERMINAL_LIVE_PATH}/pool`,
      undefined,
      this.timeouts.status,
    );
  }

  attach(body) {
    return this.call(
      "POST",
      `${TERMINAL_LIVE_PATH}/attach`,
      body,
      this.timeouts.attach,
    );
  }

  navigate(sessionId, body) {
    return this.call(
      "POST",
      `${TERMINAL_LIVE_PATH}/${encodeURIComponent(sessionId)}/navigate`,
      body,
      this.timeouts.navigate,
    );
  }

  detach(sessionId, body) {
    return this.call(
      "POST",
      `${TERMINAL_LIVE_PATH}/${encodeURIComponent(sessionId)}/detach`,
      body,
      this.timeouts.detach,
    );
  }

  /** Opens a session's stream: the host secret when there is one, and the
   *  attach's one-use ticket when given. */
  stream(sessionId, { ticket = null } = {}) {
    const url = new URL(
      `${TERMINAL_LIVE_PATH}/${encodeURIComponent(sessionId)}/stream`,
      this.baseUrl,
    );
    url.protocol = "ws:";
    return connectWebSocket(url.href, {
      protocols: [
        TERMINAL_LIVE_PROTOCOL,
        ...(this.hostSecret
          ? [`${TERMINAL_SECRET_PROTOCOL_PREFIX}${this.hostSecret}`]
          : []),
        ...(ticket ? [`${TERMINAL_TICKET_PROTOCOL_PREFIX}${ticket}`] : []),
      ],
      timeoutMs: this.timeouts.stream,
      request: this.request,
    });
  }
}

/** What a refusal from Terminal says, cleaned: never more than these. */
function terminalError(status, body, fallback) {
  const out = {
    error:
      typeof body?.error === "string" && body.error
        ? body.error.slice(0, 400)
        : fallback,
    code:
      typeof body?.code === "string"
        ? body.code.slice(0, 60)
        : "terminal_error",
  };
  if (body?.holder && typeof body.holder === "object") {
    const holder = {};
    for (const key of ["kind", "tabId", "tab", "screenId"])
      if (typeof body.holder[key] === "string")
        holder[key] = body.holder[key].slice(0, 200);
    out.holder = holder;
  }
  if (Number.isFinite(body?.active)) out.active = body.active;
  if (Number.isFinite(body?.max)) out.max = body.max;
  return { status: status >= 400 && status < 600 ? status : 502, body: out };
}

const UNREACHABLE = {
  status: 503,
  body: {
    error:
      "CodePress Terminal could not be reached, so this screen stays a Static Twin. Open Terminal and try again.",
    code: "terminal_unreachable",
  },
};

const isTheme = (value) => value === "light" || value === "dark";
const shortText = (value, max = 200) =>
  typeof value === "string" && value.length > 0 && value.length <= max
    ? value
    : null;

/** Constant-time equality of two strings. */
function sameText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

/** A whole document of an iOS Static Twin snippet, as a kit screen's own. */
export function iosTwinDocument(snippet, { theme = "light" } = {}) {
  const scheme = theme === "dark" ? "dark" : "light";
  return [
    "<!doctype html>",
    `<html lang="en" data-theme="${scheme}" style="color-scheme:${scheme}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${IOS_ROUTE_CSS}</style>`,
    "</head>",
    "<body>",
    snippet.trimEnd(),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * The canvas server's live bridge. `discover` says where Terminal is (tests
 * give a mock pool's address); `kit` is the canvas's `KitSource`, whose
 * index says each iOS screen's bundle, device and deep links; `broadcast`
 * sends the viewer an `ios-live` event.
 *
 * @param {{ discover?: () => object, kit?: { index: object } | null,
 *   maxTiles?: number, broadcast?: (event: object) => void,
 *   log?: (line: string) => void, now?: () => number,
 *   request?: typeof import("node:http").request }} options
 */
export function createIosLiveBridge({
  discover = () => discoverTerminal(),
  kit = null,
  maxTiles = DEFAULT_MAX_TILES,
  broadcast = () => {},
  log = () => {},
  now = Date.now,
  request = httpRequest,
} = {}) {
  const tiles = Math.max(
    1,
    Math.min(MAX_TILES_LIMIT, Math.floor(maxTiles) || 1),
  );
  /** The canvas's sessions, by Terminal's session id. */
  const sessions = new Map();
  /** The last snap-back picture of each card. */
  const twins = new Map();
  /** Viewer sockets and the Terminal sockets they relay through. */
  const relays = new Set();
  let statusCache = null;
  let twinRev = 0;
  let closed = false;
  // Attaches and detaches one at a time, so two clicks never take two slots.
  let queue = Promise.resolve();
  const serial = (work) => {
    const run = queue.then(work, work);
    queue = run.catch(() => {});
    return run;
  };

  const client = () => {
    const found = discover();
    if (!found?.baseUrl)
      return { missing: found ?? { reason: "terminal_not_found" } };
    const baseUrl = loopbackHttpUrl(found.baseUrl);
    if (!baseUrl)
      return {
        missing: {
          reason: "terminal_not_loopback",
          message: "Terminal's address is not on this machine.",
        },
      };
    return {
      client: new TerminalLiveClient({
        baseUrl,
        hostSecret: found.hostSecret ?? null,
        request,
      }),
    };
  };

  const screenOf = (screenId) =>
    (kit?.index?.screens ?? []).find((screen) => screen.id === screenId) ??
    null;

  const tileList = () =>
    [...sessions.values()].map((session) => ({
      cardId: session.cardId,
      sessionId: session.sessionId,
      screenId: session.screenId,
      deviceName: session.deviceName,
      theme: session.theme,
      state: session.state,
    }));

  /** The pool as the viewer sees it: no address, secret or ticket. */
  const readStatus = async () => {
    const found = client();
    const base = {
      active: 0,
      max: 0,
      leases: [],
      tiles: tileList(),
      maxTiles: tiles,
    };
    if (found.missing)
      return {
        ...base,
        available: false,
        reason: found.missing.reason ?? "terminal_not_found",
        message: found.missing.message ?? UNREACHABLE.body.error,
      };
    let answer;
    try {
      answer = await found.client.pool();
    } catch {
      return {
        ...base,
        available: false,
        reason: "terminal_unreachable",
        message: UNREACHABLE.body.error,
      };
    }
    if (answer.status === 403 || answer.status === 401)
      return {
        ...base,
        available: false,
        reason: "terminal_refused",
        message:
          "Terminal refused this canvas: its host secret could not be read. Run design-kit canvas from a Terminal tab, or set CODEPRESS_TERMINAL_HOST_SECRET.",
      };
    if (answer.status !== 200 || !answer.body)
      return {
        ...base,
        available: false,
        reason: "terminal_unreachable",
        message: UNREACHABLE.body.error,
      };
    const pool = answer.body;
    const leases = (
      Array.isArray(pool.activeLeases) ? pool.activeLeases : []
    ).map((lease) => {
      const mine = [...sessions.values()].find(
        (session) => session.sessionId === lease.leaseId,
      );
      return {
        deviceName: String(
          lease.deviceName ?? lease.deviceId ?? "Simulator",
        ).slice(0, 120),
        owner: lease.ownerKind === "canvas" ? "canvas" : "agent",
        ...(typeof lease.screenId === "string"
          ? { screenId: lease.screenId.slice(0, 200) }
          : {}),
        ...(typeof lease.tabId === "string"
          ? { tabId: lease.tabId.slice(0, 120) }
          : {}),
        mine: Boolean(mine),
        ...(mine ? { cardId: mine.cardId } : {}),
      };
    });
    // A session Terminal no longer holds (its viewer left too long ago) is
    // over here too.
    const held = new Set(
      (pool.activeLeases ?? []).map((lease) => lease.leaseId),
    );
    for (const session of [...sessions.values()])
      if (!held.has(session.sessionId) && now() - session.touchedAt > 10_000) {
        sessions.delete(session.sessionId);
        closeRelays(session.sessionId, 4000, "ended");
      }
    const max = Number.isFinite(pool.maxBooted) ? pool.maxBooted : 0;
    const status = {
      available: Boolean(pool.enabled && pool.usable),
      active: leases.length,
      max,
      leases,
      tiles: tileList(),
      maxTiles: tiles,
    };
    if (!pool.enabled) {
      status.reason = "simulator_disabled";
      status.message =
        "Live simulators are off in Terminal's settings, so screens stay Static Twins.";
    } else if (!pool.usable) {
      status.reason = "no_simulator";
      status.message =
        pool.platform === "darwin"
          ? "No iOS simulator is installed for Terminal to use, so screens stay Static Twins."
          : "Live iOS simulators need macOS, or x86sim turned on in Terminal, so screens stay Static Twins.";
    }
    return status;
  };

  const status = async ({ fresh = false } = {}) => {
    if (!fresh && statusCache && now() - statusCache.at < STATUS_CACHE_MS)
      return statusCache.value;
    const value = await readStatus();
    statusCache = { at: now(), value };
    return value;
  };

  const announce = async (extra = {}) => {
    statusCache = null;
    if (closed) return;
    try {
      broadcast({ status: await status({ fresh: true }), ...extra });
    } catch (error) {
      log(`could not read the simulator pool: ${error?.message ?? error}`);
    }
  };

  /** What a card asks for: checked, and its screen's own iOS metadata. */
  const target = (body) => {
    const cardId = shortText(body?.cardId);
    const screenId = shortText(body?.screenId);
    const width = Number(body?.width);
    if (
      !cardId ||
      !screenId ||
      !(Number.isFinite(width) && width > 0 && width < 10_000)
    )
      return { error: "cardId, screenId and width are required" };
    const theme = isTheme(body?.theme) ? body.theme : "light";
    const state = shortText(body?.state, 120) ?? "default";
    const screen = screenOf(screenId);
    if (kit && !screen?.ios)
      return {
        error: `${screenId} is not an iOS screen of this kit`,
        status: 404,
      };
    const ios = screen?.ios ?? {
      bundle_id: shortText(body?.bundleId),
      device: shortText(body?.device) ?? undefined,
      url: shortText(body?.url, 2048) ?? undefined,
    };
    if (!ios.bundle_id) return { error: "bundleId is required" };
    const url =
      (state !== "default" && ios.states_urls?.[state]) || ios.url || undefined;
    const viewport = screen?.viewports?.[String(width)];
    return {
      cardId,
      screenId,
      width,
      height: Number.isFinite(viewport?.height) ? viewport.height : null,
      theme,
      state,
      bundleId: ios.bundle_id,
      device: ios.device ?? null,
      url,
    };
  };

  /** The device to ask for by name: a free, warm one first. */
  const deviceIdFor = async (terminal, name) => {
    if (!name) return undefined;
    try {
      const answer = await terminal.pool();
      const devices = (answer.body?.devices ?? []).filter(
        (device) => device.name === name,
      );
      const best =
        devices.find((device) => !device.heldBy && device.warm) ??
        devices.find(
          (device) =>
            !device.heldBy && String(device.state).toLowerCase() === "booted",
        ) ??
        devices.find((device) => !device.heldBy);
      return best?.id;
    } catch {
      return undefined;
    }
  };

  const viewOf = (session, extra = {}) => ({
    sessionId: session.sessionId,
    cardId: session.cardId,
    screenId: session.screenId,
    deviceName: session.deviceName,
    width: session.frameWidth,
    height: session.frameHeight,
    fps: session.fps,
    theme: session.theme,
    state: session.state,
    warnings: session.warnings,
    stream: `${IOS_LIVE_STREAM_PREFIX}${encodeURIComponent(session.sessionId)}`,
    ...extra,
  });

  /** The canvas closed: nothing more starts. */
  const CLOSED = {
    status: 503,
    body: { error: "The canvas is closing.", code: "closing" },
  };
  /** Gives Terminal back a session that arrived after the canvas closed or
   *  that no tile owns any more, without waiting on it. */
  const letGo = (terminal, sessionId) => {
    void terminal.detach(sessionId, { snapBack: false }).catch(() => {});
  };

  const attach = (body) =>
    serial(async () => {
      if (closed) return CLOSED;
      const want = target(body);
      if (want.error)
        return {
          status: want.status ?? 400,
          body: { error: want.error, code: "invalid_request" },
        };
      const found = client();
      if (found.missing)
        return {
          status: 503,
          body: {
            error: found.missing.message ?? UNREACHABLE.body.error,
            code: found.missing.reason ?? "terminal_not_found",
          },
        };
      const terminal = found.client;
      const ask = {
        bundleId: want.bundleId,
        ...(want.url ? { url: want.url } : {}),
        theme: want.theme,
        screenId: want.screenId,
      };
      const same = [...sessions.values()].find(
        (session) => session.cardId === want.cardId,
      );
      let answer;
      let replaced = null;
      let session = same ?? null;
      try {
        if (same) {
          // The card already live: its theme or Global State changed.
          answer = await terminal.navigate(same.sessionId, ask);
        } else if (sessions.size >= tiles) {
          // The slot moves to this card: the oldest tile's simulator is
          // pointed at this screen instead of booting another. That tile
          // ends first, so no tap of its own lands on the screen moving in.
          const oldest = [...sessions.values()].sort(
            (a, b) => a.touchedAt - b.touchedAt,
          )[0];
          sessions.delete(oldest.sessionId);
          const letStreamsGo = closeRelays(oldest.sessionId, 4001, "moved", {
            holdUpstream: true,
          });
          replaced = oldest.cardId;
          try {
            answer = await terminal.attach({
              sessionId: oldest.sessionId,
              ...ask,
            });
          } catch (error) {
            letGo(terminal, oldest.sessionId);
            throw error;
          } finally {
            letStreamsGo();
          }
          if (answer.status === 404) {
            // Terminal had already let it go: start this card afresh.
            const deviceId = await deviceIdFor(terminal, want.device);
            answer = await terminal.attach({
              ...ask,
              ...(deviceId ? { deviceId } : {}),
            });
          } else if (answer.status !== 200) {
            letGo(terminal, oldest.sessionId);
          }
        } else {
          const deviceId = await deviceIdFor(terminal, want.device);
          answer = await terminal.attach({
            ...ask,
            ...(deviceId ? { deviceId } : {}),
          });
        }
      } catch {
        if (replaced) void announce();
        return UNREACHABLE;
      }
      if (answer.status === 404 && same) {
        // Terminal let it go meanwhile: start afresh.
        sessions.delete(same.sessionId);
        closeRelays(same.sessionId, 4000, "ended");
        return {
          status: 409,
          body: {
            error: "This live simulator ended. Press Live again.",
            code: "not_found",
          },
        };
      }
      if (answer.status !== 200 || (!answer.body?.sessionId && !same)) {
        if (replaced) void announce();
        return terminalError(
          answer.status,
          answer.body,
          "The live simulator could not start.",
        );
      }
      const view = answer.body;
      const sessionId = session?.sessionId ?? String(view.sessionId);
      if (closed) {
        // The canvas closed while Terminal answered: nothing owns the
        // session now, so it goes back.
        letGo(terminal, sessionId);
        return CLOSED;
      }
      const record = {
        ...(session ?? {}),
        sessionId,
        cardId: want.cardId,
        screenId: want.screenId,
        width: want.width,
        height: want.height,
        theme: want.theme,
        state: want.state,
        deviceName: String(
          view.deviceName ?? session?.deviceName ?? "Simulator",
        ).slice(0, 120),
        frameWidth: Number(view.width) || session?.frameWidth || 0,
        frameHeight: Number(view.height) || session?.frameHeight || 0,
        fps: Number(view.fps) || session?.fps || 0,
        warnings: Array.isArray(view.warnings)
          ? view.warnings.map(String).slice(0, 10)
          : [],
        ticket:
          typeof view.streamTicket === "string"
            ? view.streamTicket
            : (session?.ticket ?? null),
        ticketExpires:
          typeof view.streamTicket === "string"
            ? now() + (Number(view.streamTicketExpiresInMs) || 60_000) - 2_000
            : (session?.ticketExpires ?? 0),
        touchedAt: now(),
      };
      sessions.set(sessionId, record);
      void announce();
      return {
        status: 200,
        body: viewOf(record, replaced ? { replaced } : {}),
      };
    });

  /** Lets a session go; with `snapBack`, draws its card's Static Twin again. */
  const release = async (session, snapBack) => {
    sessions.delete(session.sessionId);
    closeRelays(session.sessionId, 4000, "stopped");
    const found = client();
    if (found.missing) return { detached: true };
    let answer;
    try {
      answer = await found.client.detach(session.sessionId, { snapBack });
    } catch {
      return { detached: true };
    }
    const snapshot = answer.status === 200 ? answer.body?.snapshot : null;
    if (!snapBack || !snapshot?.pngBase64) return { detached: true };
    try {
      const picture = Buffer.from(String(snapshot.pngBase64), "base64");
      const width = session.width;
      const height =
        session.height ??
        (snapshot.width > 0 && snapshot.height > 0
          ? Math.round((width * snapshot.height) / snapshot.width)
          : null);
      if (!height) return { detached: true };
      const theme = isTheme(snapshot.theme) ? snapshot.theme : session.theme;
      const html = iosTwinDocument(
        renderIosScreenHtml({
          imageDataUri: imageDataUri(picture),
          width,
          height,
          elements: Array.isArray(snapshot.elements) ? snapshot.elements : [],
          theme,
        }),
        { theme },
      );
      twinRev += 1;
      const twin = {
        cardId: session.cardId,
        theme,
        state: session.state,
        rev: `live-${twinRev}`,
        html,
      };
      twins.delete(session.cardId);
      twins.set(session.cardId, twin);
      while (twins.size > MAX_TWINS) twins.delete(twins.keys().next().value);
      return { detached: true, twin };
    } catch (error) {
      log(
        `could not draw the snap-back of ${session.cardId}: ${error?.message ?? error}`,
      );
      return { detached: true };
    }
  };

  const detach = (body) =>
    serial(async () => {
      const cardId = shortText(body?.cardId);
      const sessionId = shortText(body?.sessionId, 64);
      if (!cardId && !sessionId)
        return {
          status: 400,
          body: {
            error: "cardId or sessionId is required",
            code: "invalid_request",
          },
        };
      const session = [...sessions.values()].find(
        (each) =>
          (sessionId && each.sessionId === sessionId) ||
          (cardId && each.cardId === cardId),
      );
      if (!session) return { status: 200, body: { detached: false } };
      const result = await release(session, body?.snapBack !== false);
      void announce(
        result.twin
          ? {
              twin: {
                cardId: result.twin.cardId,
                theme: result.twin.theme,
                state: result.twin.state,
                rev: result.twin.rev,
              },
            }
          : {},
      );
      return { status: 200, body: result };
    });

  const stopAll = () =>
    serial(async () => {
      const all = [...sessions.values()];
      await Promise.all(all.map((session) => release(session, false)));
      void announce();
      return { status: 200, body: { stopped: all.length } };
    });

  // ── the viewer's streams ──────────────────────────────────────────────

  /**
   * Ends the viewers of a session. With `holdUpstream`, their streams from
   * Terminal stay subscribed (frames go nowhere, no input goes up) until the
   * returned function lets them go: a session being moved to another card
   * keeps a viewer in Terminal's eyes, so its no-viewer grace never ends it
   * while the move is under way.
   */
  function closeRelays(sessionId, code, reason, { holdUpstream = false } = {}) {
    const held = [];
    for (const relay of [...relays])
      if (relay.sessionId === sessionId) {
        if (holdUpstream && relay.upstream) {
          held.push(relay.upstream);
          relay.upstream = null;
        }
        relay.end(code, reason);
      }
    return () => {
      for (const upstream of held) upstream.close(1000, "moved");
    };
  }

  /**
   * A viewer's stream: checked (its Host, its Origin, the write token), then
   * relayed to Terminal's stream of the session.
   */
  const upgrade = (req, socket, head, { allowedHosts, writeToken }) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const host = String(req.headers.host ?? "").toLowerCase();
    if (!allowedHosts.has(host))
      return refuseUpgrade(socket, "421 Misdirected Request");
    // Only the canvas's own page: a browser always sends its Origin.
    const origin = String(req.headers.origin ?? "");
    if (origin !== `http://${host}`) return refuseUpgrade(socket);
    const offered = offeredProtocols(req.headers);
    const token = offered.find((name) =>
      name.startsWith(CANVAS_TOKEN_PROTOCOL_PREFIX),
    );
    if (
      !token ||
      !sameText(token.slice(CANVAS_TOKEN_PROTOCOL_PREFIX.length), writeToken)
    )
      return refuseUpgrade(socket);
    if (!offered.includes(CANVAS_LIVE_PROTOCOL))
      return refuseUpgrade(socket, "400 Bad Request");
    let sessionId;
    try {
      sessionId = decodeURIComponent(
        url.pathname.slice(IOS_LIVE_STREAM_PREFIX.length),
      );
    } catch {
      return refuseUpgrade(socket, "404 Not Found");
    }
    const session = sessions.get(sessionId);
    if (!session) return refuseUpgrade(socket, "404 Not Found");
    const viewer = acceptWebSocket(req, socket, head, {
      protocol: CANVAS_LIVE_PROTOCOL,
      maxPayload: 64 * 1024,
    });
    if (!viewer) return undefined;
    session.touchedAt = now();
    const relay = { sessionId, viewer, upstream: null, ended: false };
    relay.end = (code = 1000, reason = "") => {
      if (relay.ended) return;
      relay.ended = true;
      relays.delete(relay);
      viewer.close(code, reason);
      relay.upstream?.close(1000, "viewer gone");
    };
    relays.add(relay);
    const pending = [];
    viewer.on("message", (data, isBinary) => {
      if (isBinary) return;
      let message;
      try {
        message = JSON.parse(data.toString("utf8"));
      } catch {
        return;
      }
      if (
        !message ||
        typeof message !== "object" ||
        !INPUT_TYPES.has(message.type)
      )
        return;
      const live = sessions.get(sessionId);
      if (live) live.touchedAt = now();
      const text = JSON.stringify(message);
      if (relay.upstream) relay.upstream.send(text);
      else if (pending.length < 32) pending.push(text);
    });
    viewer.on("close", () => relay.end());
    void (async () => {
      const found = client();
      if (found.missing) {
        viewer.send(
          JSON.stringify({
            type: "error",
            code: found.missing.reason,
            message: found.missing.message,
          }),
        );
        return relay.end(4003, "no terminal");
      }
      const terminal = found.client;
      let ticket = null;
      if (session.ticket && session.ticketExpires > now()) {
        // A ticket opens one stream once.
        ticket = session.ticket;
        session.ticket = null;
      } else if (!terminal.hostSecret) {
        // No secret to show and no ticket left: a retarget in place mints one.
        try {
          const answer = await terminal.attach({ sessionId });
          if (
            answer.status === 200 &&
            typeof answer.body?.streamTicket === "string"
          )
            ticket = answer.body.streamTicket;
        } catch {
          // Opening the stream below says so.
        }
      }
      let upstream;
      try {
        upstream = await terminal.stream(sessionId, { ticket });
      } catch (error) {
        viewer.send(
          JSON.stringify({
            type: "error",
            code:
              error?.status === 404
                ? "not_found"
                : error?.status === 403
                  ? "terminal_refused"
                  : "terminal_unreachable",
            message:
              error?.status === 404
                ? "This live simulator ended. Press Live again."
                : "The live simulator's stream could not be opened.",
          }),
        );
        return relay.end(4002, "no stream");
      }
      if (relay.ended) return upstream.close(1000, "viewer gone");
      relay.upstream = upstream;
      for (const text of pending.splice(0)) upstream.send(text);
      upstream.on("message", (data, isBinary) => {
        if (relay.ended) return;
        if (isBinary) {
          // A frame is only the newest picture: a slow viewer skips some.
          if (viewer.bufferedAmount > MAX_VIEWER_BUFFER) return;
          viewer.send(data, { binary: true });
        } else viewer.send(data.toString("utf8"));
      });
      upstream.on("close", (code) => {
        relay.upstream = null;
        if (code === 4000) {
          // Terminal ended the session (it let go of the simulator).
          sessions.delete(sessionId);
          void announce();
        }
        relay.end(code === 4000 ? 4000 : 1011, "simulator stream closed");
      });
    })();
    return undefined;
  };

  const handles = (path) =>
    path === IOS_LIVE_PATH || path.startsWith(`${IOS_LIVE_PATH}/`);

  /**
   * Answers a request under `/_canvas/ios-live/` (the server has checked
   * its Host). `{ status, body }`, or null when no route matches. Every
   * route takes the write token (`x-canvas-token`).
   */
  const route = async ({
    method,
    path,
    searchParams,
    token,
    writeToken,
    readJson,
  }) => {
    if (!sameText(token ?? "", writeToken))
      return { status: 403, body: { error: "Forbidden", code: "forbidden" } };
    if (method === "GET" && path === `${IOS_LIVE_PATH}/status`)
      return { status: 200, body: await status() };
    if (method === "GET" && path === `${IOS_LIVE_PATH}/twin`) {
      const twin = twins.get(searchParams.get("card") ?? "");
      return twin
        ? { status: 200, body: twin }
        : {
            status: 404,
            body: { error: "No snap-back for that card", code: "not_found" },
          };
    }
    if (method !== "POST") return null;
    if (path === `${IOS_LIVE_PATH}/attach`) return attach(await readJson());
    if (path === `${IOS_LIVE_PATH}/detach`) return detach(await readJson());
    if (path === `${IOS_LIVE_PATH}/stop-all`) return stopAll();
    return null;
  };

  return {
    handles,
    route,
    upgrade,
    status,
    /** The canvas's live tiles, for tests. */
    tiles: tileList,
    counts: () => ({
      sessions: sessions.size,
      relays: relays.size,
      twins: twins.size,
    }),
    /** Lets every simulator go (no snap-back) and closes every stream. */
    async close() {
      if (closed) return;
      closed = true;
      for (const relay of [...relays]) relay.end(1001, "closing");
      const all = [...sessions.values()];
      await Promise.race([
        Promise.all(all.map((session) => release(session, false))),
        new Promise((resolve) => setTimeout(resolve, 3_000).unref?.()),
      ]);
    },
  };
}
