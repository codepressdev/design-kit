/**
 * Live iOS tiles on the kit canvas (#31100) in a real browser, against a
 * stand-in for Terminal's live simulator pool:
 *
 * - a 20-screen iOS kit: every screen a Static Twin with a ▶ Live button,
 *   and no stream open at rest;
 * - ▶ Live: the status pill over the Static Twin, then the simulator's
 *   frame over it, `Simulators: 1/4`; a click is a tap in fractions of the
 *   frame; Dark and a Global State follow onto the simulator; Stop draws the
 *   card's Static Twin again from the last picture, and the pool is empty;
 * - device_busy: the Static Twin stays, with a notice naming the holder;
 * - `canvas build --kit`: no Live button, and nothing asked of /_canvas/ios-live.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { canvasCommand } from "../../src/canvas/cli.mjs";
import { makeIosKit, makePng } from "../helpers/kit-fixture.mjs";
import { startFakeTerminalPool } from "../support/fake-terminal-pool.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-ios-live-browser-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));
const kitDir = makeIosKit(join(scratch, "kit"));

let browser;
before(async () => {
  await buildViewer({ outdir: viewerDir });
  browser = await chromium.launch();
});
after(() => browser?.close());

async function liveCanvas(poolOptions = {}) {
  const pool = await startFakeTerminalPool({
    frame: makePng(40, 86, { accent: [52, 199, 89] }),
    snapshotPng: () => makePng(40, 86, { accent: [255, 59, 48] }),
    ...poolOptions,
  });
  let server;
  await canvasCommand(["--kit", kitDir, "--port", "0"], {
    out: () => {},
    err: () => {},
    viewerDir,
    waitForExit: false,
    iosLive: {
      discover: () => ({ baseUrl: pool.baseUrl, hostSecret: pool.secret }),
    },
    onServer: (s, kit) => {
      server = s;
      after(async () => {
        await s.close();
        kit?.close();
        await pool.close();
      });
    },
  });
  return { pool, server };
}

test("click-to-live: Static Twins at rest, a live tile over one, input, theme and state, Stop snaps back", async () => {
  const { pool, server } = await liveCanvas();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  const sockets = [];
  page.on("websocket", (socket) => sockets.push(socket.url()));
  try {
    await page.goto(server.url);
    await page.locator("[data-testid=ios-sim-count]").waitFor();
    // Every screen is on the canvas with a Live button; no stream is open.
    await page.waitForFunction(
      () =>
        document.querySelectorAll("[data-testid=plan-canvas-page]").length ===
        20,
    );
    assert.equal(
      await page.locator("[data-testid=ios-live-toggle]").count(),
      20,
    );
    assert.equal(
      await page.locator("[data-testid=ios-sim-count]").textContent(),
      "0/4",
    );
    assert.equal(sockets.length, 0);
    assert.equal(await page.locator("[data-testid=ios-live-tile]").count(), 0);

    await page.locator("[data-testid=ios-live-toggle]").first().click();
    // Its Static Twin's frame stays under the tile while it starts.
    const tile = page.locator("[data-testid=ios-live-tile]");
    await tile.waitFor();
    assert.equal(
      await tile
        .locator('[data-testid=canvas-frame][data-key="screens/screen-01@393"]')
        .count(),
      1,
    );
    await page.locator("[data-testid=ios-live-tile][data-streaming]").waitFor();
    assert.equal(
      await page.locator("[data-testid=ios-sim-count]").textContent(),
      "1/4",
    );
    // With a mouse, Home is in the tile's bar only, not the card's menu.
    assert.equal(
      await page.locator("[data-testid=ios-live-menu-home]").isVisible(),
      false,
    );
    // Live: one bar, its device in words and Home and Stop as named icons;
    // nothing drawn over it once frames arrive.
    const bar = page.locator("[data-testid=ios-live-bar]");
    assert.match(await bar.getAttribute("title"), /^Live · iPhone 16 Pro/);
    assert.equal(
      await page.locator("[data-testid=ios-live-status]").count(),
      0,
    );
    assert.equal(
      await page
        .locator("[data-testid=ios-live-stop]")
        .getAttribute("aria-label"),
      "Stop the live simulator",
    );
    assert.equal(sockets.length, 1);
    assert.match(sockets[0], /\/_canvas\/ios-live\/stream\/sess-/);
    assert.equal(
      await page
        .locator("[data-testid=ios-live-toggle]")
        .first()
        .getAttribute("aria-pressed"),
      "true",
    );

    // A click at a quarter of the way down the frame is a tap there.
    const surface = await page
      .locator("[data-testid=ios-live-surface]")
      .boundingBox();
    await page.mouse.click(
      surface.x + surface.width / 2,
      surface.y + surface.height / 4,
    );
    await pool.when(() => pool.state.inputs.length > 0);
    const tap = pool.state.inputs[0].message;
    assert.equal(tap.type, "tap");
    assert.ok(
      Math.abs(tap.x - 0.5) < 0.02 && Math.abs(tap.y - 0.25) < 0.02,
      JSON.stringify(tap),
    );
    await page.locator("[data-testid=ios-live-home]").click();
    await pool.when(() =>
      pool.state.inputs.some((each) => each.message.type === "button"),
    );

    // Dark, then Loading: the simulator follows.
    await page
      .locator("[data-testid=kit-theme] button", { hasText: "Dark" })
      .click();
    await pool.when(() =>
      pool.state.requests.some(
        (each) =>
          each.path.endsWith("/navigate") && each.body?.theme === "dark",
      ),
    );
    await page
      .locator("[data-testid=kit-state] button", { hasText: "Loading" })
      .click();
    await pool.when(() =>
      pool.state.requests.some(
        (each) =>
          each.path.endsWith("/navigate") &&
          each.body?.url === "wallet://screen-01?state=loading",
      ),
    );
    await page.locator("[data-testid=ios-live-tile][data-streaming]").waitFor();

    // Stop: the card's Static Twin again, from the simulator's last picture.
    // The server also tells every window, and each reads it again. Refused
    // here, so this checks what Stop's own answer draws.
    await page.route(/\/_canvas\/ios-live\/twin\?/, (route) => route.abort());
    await page.locator("[data-testid=ios-live-stop]").click();
    await tile.waitFor({ state: "detached" });
    // (Snapped back in Loading and Dark, it shows while those are chosen.)
    const snapback = page
      .locator("[data-testid=canvas-frame][data-snapback]")
      .first();
    await snapback.waitFor({ state: "attached" });
    // On a dark page's paper (`planPagePaper`), not none and not white.
    assert.equal(
      await snapback.evaluate((frame) => frame.style.backgroundColor),
      "var(--cpc-background, transparent)",
    );
    assert.equal(pool.state.sessions.size, 0);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-testid=ios-sim-count]")?.textContent ===
        "0/4",
    );
    assert.equal(server.iosLive.counts().sessions, 0);
    const detach = pool.state.requests.find((each) =>
      each.path.endsWith("/detach"),
    );
    assert.equal(detach.body.snapBack, true);
  } finally {
    await page.close();
  }
});

test("on a touch screen Home is also in the card's menu, and reaches the simulator", async () => {
  const { pool, server } = await liveCanvas();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    await page.goto(server.url);
    await page.locator("[data-testid=ios-sim-count]").waitFor();
    // The card's toolbar is its "⋯" menu on a touch screen. Every card's
    // closed menu stays in the page, and an open one is raised over the
    // frames (#31247), so the toggle is the one in the open menu.
    const more = page.getByRole("button", { name: "Home Feed · iOS actions" });
    const menu = page.locator(
      "[data-testid=plan-canvas-toolbar-actions][data-open=true]:has([data-testid=ios-live-toggle])",
    );
    await more.click();
    await menu.locator("[data-testid=ios-live-toggle]").click();
    await page.locator("[data-testid=ios-live-tile][data-streaming]").waitFor();
    // Home sits in the menu beside Stop live, at the menu's touch size.
    await more.click();
    const home = page.locator("[data-testid=ios-live-menu-home]");
    await home.waitFor();
    await home.click();
    await pool.when(() =>
      pool.state.inputs.some(
        (each) =>
          each.message.type === "button" && each.message.button === "home",
      ),
    );
  } finally {
    await context.close();
  }
});

test("device_busy keeps the Static Twin and names the holder; a full pool says so", async () => {
  const { pool, server } = await liveCanvas();
  pool.state.agentLeases = [1, 2, 3, 4].map((n) => ({
    leaseId: `agent-${n}`,
    deviceId: `SIM-${n}`,
    deviceName: "iPhone 16 Pro",
    ownerKind: "agent",
    tabId: `tab-${n}`,
  }));
  pool.state.busy = {
    error: 'Every iOS simulator is in use by an agent in tab "QA run".',
    code: "device_busy",
    holder: { kind: "agent", tabId: "tab-1", tab: "QA run" },
    active: 4,
    max: 4,
  };
  const page = await browser.newPage({
    viewport: { width: 1024, height: 800 },
  });
  try {
    await page.goto(server.url);
    await page.locator("[data-testid=ios-pool-full]").waitFor();
    assert.match(
      await page.locator("[data-testid=ios-pool-full]").textContent(),
      /Simulator pool full \(4\/4\): 4 leased by agent tabs/,
    );
    assert.equal(
      await page.locator("[data-testid=ios-sim-pill]").getAttribute("class"),
      "cpv-sim-pill cpv-sim-pill--full",
    );
    await page.locator("[data-testid=ios-live-toggle]").first().click();
    const notice = page.locator("[data-testid=ios-live-notice]");
    await notice.waitFor();
    assert.match(
      await notice.textContent(),
      /an agent in tab “QA run” holds it/,
    );
    assert.equal(await notice.getAttribute("data-code"), "device_busy");
    // The Static Twin is still the card's frame; no stream was opened.
    assert.equal(
      await page
        .locator(
          '[data-testid=ios-live-tile] [data-testid=canvas-frame][data-key="screens/screen-01@393"]',
        )
        .count(),
      1,
    );
    assert.equal(await page.locator("[data-testid=ios-live-frame]").count(), 0);
    assert.equal(pool.state.sessions.size, 0);
    // View leases opens the pool's popover with each agent's lease.
    await page.locator("[data-testid=ios-pool-view]").click();
    await page.locator("[data-testid=ios-sim-leases]").waitFor();
    assert.equal(
      await page.locator("[data-testid=ios-sim-leases] li").count(),
      4,
    );
  } finally {
    await page.close();
  }
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".js": "text/javascript",
  ".css": "text/css",
};

test("a static export of an iOS kit has no Live button and asks nothing of a live server", async () => {
  const root = join(scratch, "site");
  const code = await canvasCommand(["build", "--kit", kitDir, "--out", root], {
    out: () => {},
    err: () => {},
    viewerDir,
  });
  assert.equal(code, 0);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = normalize(
      join(root, path.endsWith("/") ? `${path}index.html` : path),
    );
    if (!file.startsWith(root + sep) && file !== join(root, "index.html")) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = readFileSync(file);
      res.writeHead(200, {
        "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  after(() => server.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  const asked = [];
  page.on("request", (request) => asked.push(request.url()));
  const sockets = [];
  page.on("websocket", (socket) => sockets.push(socket.url()));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(
      () =>
        document.querySelectorAll("[data-testid=plan-canvas-page]").length ===
        20,
    );
    await page.locator("[data-testid=ios-sim-pill]").waitFor();
    assert.equal(
      await page.locator("[data-testid=ios-sim-pill]").textContent(),
      "Live simulator: local only",
    );
    // Everything the page asks for on load has been asked.
    await page.waitForLoadState("networkidle");
    assert.equal(
      await page.locator("[data-testid=ios-live-toggle]").count(),
      0,
    );
    assert.deepEqual(
      asked.filter((url) => url.includes("/_canvas/")),
      [],
    );
    assert.deepEqual(sockets, []);
  } finally {
    await page.close();
  }
});
