/**
 * Live iOS tiles on the kit canvas (#31100), against a stand-in for
 * Terminal's live simulator pool:
 *
 * - where Terminal is: its environment variables, else its data folder's
 *   port and host secret; only a loopback address;
 * - `/_canvas/ios-live/*` takes the canvas's write token (403 without it),
 *   reaches Terminal with its host secret and no Origin, and never hands the
 *   secret or a stream ticket to the page;
 * - attach, the same card again (its theme or Global State: a navigate),
 *   another card (the one slot moves), device_busy passed on as it came;
 * - the stream: refused without the token or from another origin; frames
 *   out, input (tap fractions) in, unknown messages dropped;
 * - Stop draws the card's Static Twin again (`renderIosScreenHtml`) from the
 *   last picture; stop-all lets every simulator go;
 * - `canvas build --kit` and `--no-simulators` carry no live tiles.
 */
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { canvasCommand } from "../src/canvas/cli.mjs";
import {
  CANVAS_LIVE_PROTOCOL,
  CANVAS_TOKEN_PROTOCOL_PREFIX,
  discoverTerminal,
  loopbackHttpUrl,
} from "../src/canvas/ios-live.mjs";
import { connectWebSocket } from "../src/canvas/ws.mjs";
import { makeIosKit } from "./helpers/kit-fixture.mjs";
import { startFakeTerminalPool } from "./support/fake-terminal-pool.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-ios-live-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
const viewerDir = join(scratch, "viewer");
mkdirSync(viewerDir, { recursive: true });
writeFileSync(join(viewerDir, "viewer.js"), "");
writeFileSync(join(viewerDir, "viewer.css"), "");
const kitDir = makeIosKit(join(scratch, "kit"), { count: 3 });

function call(url, { method = "GET", token, body, origin } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = request(
      {
        host: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: {
          ...(token ? { "x-canvas-token": token } : {}),
          ...(origin ? { Origin: origin } : {}),
          ...(payload ? { "Content-Type": "application/json" } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.on("error", reject);
    req.end(payload ?? undefined);
  });
}

/** A kit canvas on the iOS kit, its live tiles at `pool`. */
async function startCanvas(pool, extra = []) {
  let server;
  const lines = [];
  await canvasCommand(["--kit", kitDir, "--port", "0", ...extra], {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    viewerDir,
    waitForExit: false,
    iosLive: pool
      ? { discover: () => ({ baseUrl: pool.baseUrl, hostSecret: pool.secret }) }
      : undefined,
    onServer: (s, kit) => {
      server = s;
      after(async () => {
        await s.close();
        kit?.close();
      });
    },
  });
  return { server, lines };
}

/** The canvas page's stream of a session, as a browser opens it. */
function openStream(
  server,
  path,
  { token = server.writeToken, origin = server.url } = {},
) {
  const url = new URL(path, server.url);
  url.protocol = "ws:";
  return connectWebSocket(url.href, {
    protocols: [
      CANVAS_LIVE_PROTOCOL,
      ...(token ? [`${CANVAS_TOKEN_PROTOCOL_PREFIX}${token}`] : []),
    ],
    headers: origin ? { Origin: origin } : {},
  });
}

/** Resolves when `check()` holds, polling the event loop (no clock). */
async function until(check, what) {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const home = (extra = {}) => ({
  cardId: "screens/screen-01@393",
  screenId: "screen-01",
  width: 393,
  theme: "light",
  state: "default",
  ...extra,
});

test("discoverTerminal: the environment, else Terminal's data folder; loopback only", () => {
  assert.deepEqual(
    discoverTerminal({
      env: {
        CODEPRESS_TERMINAL_SIMULATOR_URL: "http://127.0.0.1:5000/x",
        CODEPRESS_TERMINAL_HOST_SECRET: " s ",
      },
    }),
    { baseUrl: "http://127.0.0.1:5000", hostSecret: "s", from: "env" },
  );
  assert.equal(
    discoverTerminal({
      env: { CODEPRESS_TERMINAL_SIMULATOR_URL: "http://example.com:5000" },
    }).reason,
    "terminal_not_loopback",
  );
  const files = { "/d/server-port": "4321\n", "/d/daemon-secret": "abc\n" };
  const readFile = (file) => {
    if (!(file.replace(/\\/g, "/") in files)) throw new Error("ENOENT");
    return files[file.replace(/\\/g, "/")];
  };
  assert.deepEqual(
    discoverTerminal({ env: { CODEPRESS_DATA_DIR: "/d" }, readFile }),
    {
      baseUrl: "http://127.0.0.1:4321",
      hostSecret: "abc",
      from: "terminal",
    },
  );
  assert.equal(
    discoverTerminal({ env: { CODEPRESS_DATA_DIR: "/none" }, readFile }).reason,
    "terminal_not_found",
  );
  assert.equal(loopbackHttpUrl("https://127.0.0.1:1"), null);
  assert.equal(loopbackHttpUrl("http://localhost:9/a"), "http://localhost:9");
});

test("the live routes take the write token, proxy to Terminal with its secret and no Origin, and never leak it", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  const base = `${server.url}/_canvas/ios-live`;

  const page = await call(`${server.url}/`);
  assert.match(page.text, /"iosLive":true/);
  assert.ok(!page.text.includes(pool.secret));

  // No token: refused, and Terminal is never asked.
  for (const [method, path] of [
    ["GET", "status"],
    ["POST", "attach"],
    ["POST", "detach"],
    ["POST", "stop-all"],
    ["GET", "twin?card=x"],
  ]) {
    const answer = await call(`${base}/${path}`, {
      method,
      body: method === "POST" ? home() : undefined,
    });
    assert.equal(answer.status, 403, `${method} ${path}`);
    const wrong = await call(`${base}/${path}`, {
      method,
      token: "nope",
      body: method === "POST" ? home() : undefined,
    });
    assert.equal(wrong.status, 403, `${method} ${path} with a wrong token`);
  }
  assert.equal(pool.state.requests.length, 0);

  const token = server.writeToken;
  const status = await call(`${base}/status`, { token });
  assert.equal(status.status, 200);
  assert.deepEqual(
    {
      available: status.json.available,
      active: status.json.active,
      max: status.json.max,
      tiles: status.json.tiles,
    },
    { available: true, active: 0, max: 4, tiles: [] },
  );

  // The page's own Origin goes to the canvas, never on to Terminal.
  const attached = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: home(),
    origin: server.url,
  });
  assert.equal(attached.status, 200, attached.text);
  assert.equal(attached.json.cardId, "screens/screen-01@393");
  assert.equal(attached.json.deviceName, "iPhone 16 Pro");
  assert.match(attached.json.stream, /^\/_canvas\/ios-live\/stream\/sess-/);
  for (const secret of [pool.secret, "ticket-", "wsPath", "streamTicket"])
    assert.ok(!attached.text.includes(secret), `the page never sees ${secret}`);
  const asked = pool.state.requests.filter((each) =>
    each.path.endsWith("/attach"),
  );
  assert.equal(asked.length, 1);
  assert.equal(asked[0].headers.origin, undefined);
  assert.equal(asked[0].headers["x-codepress-host-secret"], pool.secret);
  assert.equal(asked[0].headers["x-canvas-token"], undefined);
  // The screen's own iOS metadata from the kit, its warm device by name.
  assert.deepEqual(asked[0].body, {
    bundleId: "com.example.wallet",
    url: "wallet://screen-01",
    theme: "light",
    screenId: "screen-01",
    deviceId: "SIM-1",
  });

  const after1 = await call(`${base}/status`, { token });
  assert.equal(after1.json.active, 1);
  assert.equal(after1.json.leases[0].mine, true);
  assert.equal(after1.json.leases[0].cardId, "screens/screen-01@393");
  assert.ok(!after1.text.includes(pool.secret));

  // The stream: refused without the token, or from another page.
  await assert.rejects(
    openStream(server, attached.json.stream, { token: null }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    openStream(server, attached.json.stream, { token: "wrong" }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    openStream(server, attached.json.stream, { origin: "http://evil.example" }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    openStream(server, "/_canvas/ios-live/stream/sess-unknown"),
    (error) => error.status === 404,
  );

  const viewer = await openStream(server, attached.json.stream);
  const got = [];
  viewer.on("message", (data, isBinary) =>
    got.push(isBinary ? "frame" : JSON.parse(data.toString("utf8")).type),
  );
  await until(
    () => got.includes("frame") && got.includes("state"),
    "a frame and the state",
  );
  const upgrade = pool.state.upgrades.at(-1);
  assert.equal(upgrade.headers.origin, undefined);
  assert.ok(upgrade.protocols.includes(`codepress.host-secret.${pool.secret}`));
  assert.ok(
    upgrade.protocols.some((name) =>
      name.startsWith("codepress.simulator-live-ticket."),
    ),
  );
  assert.ok(
    !upgrade.protocols.some((name) =>
      name.startsWith(CANVAS_TOKEN_PROTOCOL_PREFIX),
    ),
  );

  viewer.send(JSON.stringify({ type: "tap", x: 0.5, y: 0.25 }));
  viewer.send(JSON.stringify({ type: "shell", command: "rm -rf /" }));
  viewer.send(JSON.stringify({ type: "button", button: "home" }));
  await until(() => pool.state.inputs.length >= 2, "the input");
  assert.deepEqual(
    pool.state.inputs.map((each) => each.message),
    [
      { type: "tap", x: 0.5, y: 0.25 },
      { type: "button", button: "home" },
    ],
  );
  pool.frame();
  await until(
    () => got.filter((each) => each === "frame").length >= 2,
    "the next frame",
  );

  // The same card in Dark and Loading: the simulator follows (navigate).
  const dark = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: home({ theme: "dark", state: "loading" }),
  });
  assert.equal(dark.status, 200, dark.text);
  const navigate = pool.state.requests.filter((each) =>
    each.path.endsWith("/navigate"),
  );
  assert.equal(navigate.length, 1);
  assert.deepEqual(navigate[0].body, {
    bundleId: "com.example.wallet",
    url: "wallet://screen-01?state=loading",
    theme: "dark",
    screenId: "screen-01",
  });

  // Another card: the one slot moves there (a retarget), and says from where.
  const other = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: {
      cardId: "screens/screen-02@393",
      screenId: "screen-02",
      width: 393,
      theme: "light",
      state: "default",
    },
  });
  assert.equal(other.status, 200, other.text);
  assert.equal(other.json.replaced, "screens/screen-01@393");
  const retarget = pool.state.requests
    .filter((each) => each.path.endsWith("/attach"))
    .at(-1);
  assert.equal(retarget.body.sessionId, attached.json.sessionId);
  assert.equal(retarget.body.url, "wallet://screen-02");
  await until(
    () => viewer.readyState === "closed",
    "the moved tile's stream to close",
  );
  assert.equal(pool.state.sessions.size, 1);

  // Stop: the card's Static Twin again, from the last picture.
  const stopped = await call(`${base}/detach`, {
    method: "POST",
    token,
    body: { cardId: "screens/screen-02@393" },
  });
  assert.equal(stopped.status, 200, stopped.text);
  assert.equal(stopped.json.detached, true);
  const twin = stopped.json.twin;
  assert.equal(twin.cardId, "screens/screen-02@393");
  assert.equal(twin.state, "default");
  assert.match(twin.html, /^<!doctype html>/);
  assert.match(twin.html, /data-kit-slot="main" data-cp-ios-screen=""/);
  assert.match(twin.html, /width:393px;height:852px/);
  assert.match(twin.html, /<img src="data:image\/png;base64,/);
  assert.match(twin.html, /data-cp-ios-label="Snapped Button"/);
  assert.equal(
    pool.state.requests.filter((each) => each.path.endsWith("/detach")).at(-1)
      .body.snapBack,
    true,
  );
  const kept = await call(
    `${base}/twin?card=${encodeURIComponent("screens/screen-02@393")}`,
    { token },
  );
  assert.equal(kept.json.rev, twin.rev);
  assert.equal(pool.state.sessions.size, 0);
  // Stopping again is a no-op.
  const again = await call(`${base}/detach`, {
    method: "POST",
    token,
    body: { cardId: "screens/screen-02@393" },
  });
  assert.deepEqual(again.json, { detached: false });

  // Not an iOS screen of this kit: refused before Terminal is asked.
  const bogus = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: home({ screenId: "nope" }),
  });
  assert.equal(bogus.status, 404);

  // stop-all lets every tile's simulator go.
  await call(`${base}/attach`, { method: "POST", token, body: home() });
  assert.equal(pool.state.sessions.size, 1);
  const all = await call(`${base}/stop-all`, { method: "POST", token });
  assert.deepEqual(all.json, { stopped: 1 });
  assert.equal(pool.state.sessions.size, 0);
  assert.equal(server.iosLive.counts().sessions, 0);
});

test("device_busy from Terminal is passed on with its holder (Terminal owns the hold itself)", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  pool.state.busy = {
    error:
      'Every iOS simulator is in use by an agent in tab "QA run". It is not taken over; try again once it is let go.',
    code: "device_busy",
    holder: { kind: "agent", tabId: "tab-7", tab: "QA run" },
    active: 4,
    max: 4,
  };
  pool.state.agentLeases = [
    {
      leaseId: "agent-1",
      deviceId: "SIM-2",
      deviceName: "iPhone 16 Pro",
      ownerKind: "agent",
      tabId: "tab-7",
    },
  ];
  const busy = await call(`${server.url}/_canvas/ios-live/attach`, {
    method: "POST",
    token: server.writeToken,
    body: home(),
  });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.code, "device_busy");
  assert.deepEqual(busy.json.holder, {
    kind: "agent",
    tabId: "tab-7",
    tab: "QA run",
  });
  assert.equal(busy.json.active, 4);
  assert.equal(busy.json.max, 4);
  assert.match(busy.json.error, /QA run/);
  assert.equal(server.iosLive.counts().sessions, 0);
  const status = await call(`${server.url}/_canvas/ios-live/status`, {
    token: server.writeToken,
  });
  assert.deepEqual(status.json.leases, [
    {
      deviceName: "iPhone 16 Pro",
      owner: "agent",
      tabId: "tab-7",
      mine: false,
    },
  ]);
});

test("no Terminal, simulators off, or a refused secret leave Static Twins and say why", async () => {
  // The default discovery, aimed at an empty data folder.
  const missing = await canvasStatusWith({
    discover: () =>
      discoverTerminal({
        env: { CODEPRESS_DATA_DIR: join(scratch, "no-terminal") },
      }),
  });
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "terminal_not_found");

  const off = await startFakeTerminalPool({ enabled: false });
  after(() => off.close());
  const disabled = await canvasStatusWith({
    discover: () => ({ baseUrl: off.baseUrl, hostSecret: off.secret }),
  });
  assert.equal(disabled.available, false);
  assert.equal(disabled.reason, "simulator_disabled");

  const linux = await startFakeTerminalPool({ devices: [], platform: "linux" });
  after(() => linux.close());
  const none = await canvasStatusWith({
    discover: () => ({ baseUrl: linux.baseUrl, hostSecret: linux.secret }),
  });
  assert.equal(none.reason, "no_simulator");
  assert.match(none.message, /macOS, or x86sim/);

  const refused = await canvasStatusWith({
    discover: () => ({ baseUrl: linux.baseUrl, hostSecret: "wrong" }),
  });
  assert.equal(refused.reason, "terminal_refused");
  assert.ok(!JSON.stringify(refused).includes("wrong"));
});

async function canvasStatusWith(iosLive) {
  let server;
  await canvasCommand(["--kit", kitDir, "--port", "0"], {
    out: () => {},
    err: () => {},
    viewerDir,
    waitForExit: false,
    iosLive,
    onServer: (s, kit) => {
      server = { s, kit };
    },
  });
  try {
    return (
      await call(`${server.s.url}/_canvas/ios-live/status`, {
        token: server.s.writeToken,
      })
    ).json;
  } finally {
    await server.s.close();
    server.kit?.close();
  }
}

test("--no-simulators and a static export carry no live tiles", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool, ["--no-simulators"]);
  const page = await call(`${server.url}/`);
  assert.doesNotMatch(page.text, /iosLive/);
  const status = await call(`${server.url}/_canvas/ios-live/status`, {
    token: server.writeToken,
  });
  assert.equal(status.status, 404);

  const out = join(scratch, "site");
  const code = await canvasCommand(
    ["build", "--kit", kitDir, "--out", out, "--complete-pages"],
    { out: () => {}, err: () => {}, viewerDir },
  );
  assert.equal(code, 0);
  const index = readFileSync(join(out, "index.html"), "utf8");
  assert.doesNotMatch(index, /iosLive/);
  assert.match(index, /"mode":"static"/);
  // Its screens are the Static Twins, whole.
  const screen = readFileSync(
    join(out, "screens", "screen-01@393.html"),
    "utf8",
  );
  assert.match(screen, /data-cp-ios-screen/);
  assert.doesNotMatch(screen, /ios-live/);

  await assert.rejects(
    canvasCommand(["--live-tiles", "2"], { out: () => {}, err: () => {} }),
    /go with --kit/,
  );
  await assert.rejects(
    canvasCommand(["--kit", kitDir, "--live-tiles", "9"], {
      out: () => {},
      err: () => {},
    }),
    /1 to 8/,
  );
});

/** A promise a test settles by hand: Terminal's answer held in flight. */
function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const card = (n) => ({
  cardId: `screens/screen-0${n}@393`,
  screenId: `screen-0${n}`,
  width: 393,
  theme: "light",
  state: "default",
});

test("an attach Terminal answers after the canvas closed gives its simulator back", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  const token = server.writeToken;
  const held = gate();
  pool.state.hold = held.promise;
  const pending = call(`${server.url}/_canvas/ios-live/attach`, {
    method: "POST",
    token,
    body: home(),
  });
  // Terminal has the attach; the canvas closes before it answers.
  await pool.when(() =>
    pool.state.requests.some((each) => each.path.endsWith("/attach")),
  );
  const closing = server.iosLive.close();
  held.open();
  await closing;
  const answer = await pending;
  assert.equal(answer.status, 503, answer.text);
  // The session Terminal started is let go, and the canvas keeps none.
  await pool.when(() => pool.state.sessions.size === 0);
  assert.ok(
    pool.state.requests.some((each) => /\/sess-1\/detach$/.test(each.path)),
  );
  assert.equal(server.iosLive.counts().sessions, 0);
  // Nothing new starts once it is closed.
  const late = await call(`${server.url}/_canvas/ios-live/attach`, {
    method: "POST",
    token,
    body: card(2),
  });
  assert.equal(late.status, 503);
  assert.equal(pool.state.sessions.size, 0);
});

test("a move ends the old tile before its simulator turns to the new card, and a gone session starts afresh", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  const token = server.writeToken;
  const base = `${server.url}/_canvas/ios-live`;
  const first = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: card(1),
  });
  assert.equal(first.status, 200, first.text);
  const viewer = await openStream(server, first.json.stream);
  let closedWith = null;
  viewer.on("close", (code) => {
    closedWith = code;
  });
  await until(() => pool.state.sockets.size === 1, "the relay to Terminal");

  // Card 2 takes the slot; Terminal holds the move in flight.
  const held = gate();
  pool.state.hold = held.promise;
  const moving = call(`${base}/attach`, {
    method: "POST",
    token,
    body: card(2),
  });
  await pool.when(() =>
    pool.state.requests.some(
      (each) => each.path.endsWith("/attach") && each.body?.sessionId,
    ),
  );
  // Before Terminal turns the simulator, card 1's tile is already over:
  // no tap of its own can land on card 2's screen.
  await until(() => closedWith !== null, "card 1's stream to close");
  assert.equal(closedWith, 4001);
  // Its stream from Terminal stays subscribed while the move runs, so
  // Terminal's no-viewer grace cannot end the session mid-move.
  assert.equal(pool.state.sockets.size, 1);
  held.open();
  const moved = await moving;
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.json.replaced, "screens/screen-01@393");
  // Then it lets go: card 2's own stream takes over.
  await until(() => pool.state.sockets.size === 0, "the held stream to close");
  assert.equal(server.iosLive.counts().relays, 0);

  // Terminal lets card 2's session go on its own (its grace ran out): the
  // next card starts a new session instead of failing on the old one.
  pool.state.sessions.clear();
  const third = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: card(3),
  });
  assert.equal(third.status, 200, third.text);
  assert.notEqual(third.json.sessionId, first.json.sessionId);
  assert.equal(third.json.replaced, "screens/screen-02@393");
  assert.equal(server.iosLive.counts().sessions, 1);
  assert.deepEqual(
    server.iosLive.tiles().map((tile) => tile.cardId),
    ["screens/screen-03@393"],
  );
});

test("a move Terminal refuses gives the old simulator back", async () => {
  const pool = await startFakeTerminalPool();
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  const token = server.writeToken;
  const base = `${server.url}/_canvas/ios-live`;
  const first = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: card(1),
  });
  assert.equal(first.status, 200, first.text);
  pool.state.enabled = false;
  const refused = await call(`${base}/attach`, {
    method: "POST",
    token,
    body: card(2),
  });
  assert.equal(refused.status, 403, refused.text);
  // Card 1's tile was told it moved; its session is not left held.
  await pool.when(() =>
    pool.state.requests.some((each) =>
      each.path.endsWith(`/${first.json.sessionId}/detach`),
    ),
  );
  assert.equal(pool.state.sessions.size, 0);
  assert.equal(server.iosLive.counts().sessions, 0);
});

test("a device is asked for booted first, as Terminal spells its states", async () => {
  const pool = await startFakeTerminalPool({
    devices: [
      { id: "SIM-OFF", name: "iPhone 16 Pro", state: "shutdown", heldBy: null },
      { id: "SIM-ON", name: "iPhone 16 Pro", state: "booted", heldBy: null },
    ],
  });
  after(() => pool.close());
  const { server } = await startCanvas(pool);
  const answer = await call(`${server.url}/_canvas/ios-live/attach`, {
    method: "POST",
    token: server.writeToken,
    body: home(),
  });
  assert.equal(answer.status, 200, answer.text);
  const asked = pool.state.requests.find((each) =>
    each.path.endsWith("/attach"),
  );
  assert.equal(asked.body.deviceId, "SIM-ON");
});
