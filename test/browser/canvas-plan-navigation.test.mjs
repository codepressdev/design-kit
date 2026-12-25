/**
 * #30681: a plan page's own links never take its frame off the plan, in
 * Chromium, with the canvas served from localhost and each page's frame
 * loaded by URL from a plan route, as Terminal draws them. The server
 * answers `/dashboard/*` as Terminal's loopback origin guard answers a
 * sandboxed frame's request: 403 ORIGIN_NOT_ALLOWED.
 *
 * - a click on a captured route's `<a href="/dashboard/...">` in a live frame,
 *   and on an SVG `<a xlink:href="/dashboard/...">`;
 * - a tap on a Static Twin over one, made again in its frame
 *   (`cp-plan-replay-tap`);
 *
 * each leaves the frame on its plan URL with no request to `/dashboard/*`,
 * while a `data-kit-set` link still switches its state and a `#cp-page:`
 * link still focuses its page.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { compose, loadKit } from "../../src/kit.mjs";
import { loadCanvas } from "../helpers/canvas.mjs";
import { reachPage } from "../helpers/reach-page.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-plan-navigation-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const { injectPlanBridge } = await loadCanvas();

// The kit's own behaviour layer, as compose writes it into a page.
const kit = loadKit(fileURLToPath(new URL("../fixtures/kit", import.meta.url)));
const BEHAVIOURS = /<script data-kit-behaviours>[\s\S]*?<\/script>/.exec(
  compose(kit, {
    frame: "route:orchestrator@1280",
    slots: [{ name: "main", content: '<a data-kit-set="x:y">x</a>' }],
  }),
)[0];

/** A plan page with a captured route's links: each row is 60 px tall, then
 *  an SVG link. */
const PLAN = `<!doctype html><html><head><style>
body{margin:0;font:16px sans-serif;background:#fff}
a,p{display:block;height:60px;margin:0;line-height:60px;padding-left:20px}
[hidden]{display:none}
</style></head><body>
<a id="nav" href="/dashboard/test-org/apps">Apps</a>
<a id="kit" href="/dashboard/test-org/apps" data-kit-set="view:open">Open</a>
<a id="other" href="#cp-page:other">Other page</a>
<p id="closed" data-kit-state="view:closed">Closed</p>
<p id="opened" data-kit-state="view:open" hidden>Opened</p>
<svg width="200" height="50"><a id="svg-nav" xlink:href="/dashboard/test-org/svg"><rect width="200" height="50" fill="#09f"/></a></svg>
${BEHAVIOURS}
</body></html>`;

const PLAN_PATH = "/api/orchestrator/local/projects/p1/plan-artifact/html";
const DENIED = JSON.stringify({
  error: "Browser origin is not allowed for local control",
  code: "ORIGIN_NOT_ALLOWED",
});

const ENTRY = `
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};

function Host({ config }) {
  const view = usePlanCanvasView();
  window.__view = view;
  // Runs once the view is on screen, where a test may read a page's place.
  useLayoutEffect(() => {
    window.__drawn = view.view;
  }, [view.view]);
  const pages = config.pages.map((page) => ({
    ...page,
    render: (frame) => (
      <iframe
        ref={frame.ref}
        title={page.key}
        src={${JSON.stringify(PLAN_PATH)} + "?page=" + page.key}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ ...frame.style, ...frame.reveal }}
        onLoad={frame.onLoad}
      />
    ),
  }));
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas
        pages={pages}
        view={view}
        onPressPage={(id) => window.__presses.push(id)}
        desktopLivePool={config.pool}
        coarsePointer={config.touch}
        touchLiveBudget={config.budget}
        touchLowZoomBudget={config.budget}
        fallbackMs={2000}
      />
    </div>
  );
}

let app = null;
window.__mount = (config) => {
  app?.unmount();
  app = createRoot(document.getElementById("app"));
  app.render(<Host config={config} />);
};
`;

let server;
let origin;
before(async () => {
  const { build } = await import("esbuild");
  const entry = join(scratch, "entry.jsx");
  writeFileSync(entry, ENTRY);
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [join(root, "node_modules")],
    absWorkingDir: root,
  });
  const css = readFileSync(join(root, "canvas/src/canvas.css"), "utf8");
  const index = `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
  server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(index);
    } else if (url.pathname === PLAN_PATH) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(injectPlanBridge(PLAN));
    } else if (url.pathname.startsWith("/dashboard/")) {
      // Terminal's loopback origin guard, for a sandboxed frame's request.
      response.writeHead(403, { "content-type": "application/json" });
      response.end(DENIED);
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://localhost:${server.address().port}`;
});
after(() => new Promise((done) => (server ? server.close(done) : done())));

/** A browser context that keeps every request and the bridges' messages. */
async function open(browser, options) {
  const context = await browser.newContext(options);
  const requests = [];
  const responses = [];
  context.on("request", (request) => requests.push(request.url()));
  // "403 http://localhost:…/dashboard/… {"code":"ORIGIN_NOT_ALLOWED",…}"
  context.on("response", async (response) => {
    const body = await response.text().catch(() => "");
    responses.push(
      `${response.status()} ${response.url()} ${body.slice(0, 120)}`,
    );
  });
  await context.addInitScript(() => {
    if (window !== window.top) return;
    window.__presses = [];
    window.__messages = [];
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data && typeof data.type === "string" && data.type !== "cp-plan-dom")
        window.__messages.push({ type: data.type, page: data.page });
    });
  });
  const page = await context.newPage();
  return { context, page, requests, responses };
}

async function mount(page, config) {
  await page.goto(origin + "/");
  await page.evaluate((c) => window.__mount(c), config);
  await page.waitForSelector('[data-testid="plan-canvas"]');
  await page.evaluate(() =>
    window.__view.update(() => ({ fit: false, scale: 1, x: 0, y: 0 })),
  );
  await page.waitForSelector('[data-testid="plan-canvas"][data-scale="1"]');
  await page.waitForFunction(() => window.__drawn?.fit === false);
}

// The page's HTML is what its twin is drawn from; its frame loads the route.
const page300 = (key, y) => ({
  key,
  title: key,
  html: PLAN,
  viewport: { width: 300, height: 300 },
  placement: { x: 0, y },
});

/** The frame of the page `key`: in its page, or (touch) in the frames' layer. */
async function frameOf(page, key) {
  const handle = await page.waitForSelector(
    `[data-page-key="${key}"] iframe, [data-frame-key="${key}"] iframe`,
  );
  return handle.contentFrame();
}

/** Messages the bridges posted of `type`. */
const messages = (page, type) =>
  page.evaluate((t) => window.__messages.filter((m) => m.type === t), type);

/**
 * The page `key`'s frame is still on its plan, and nothing asked for the
 * dashboard. A `#cp-page:` click in it first makes the frame answer after
 * whatever it did before, and shows that link still focuses its page.
 */
async function stillOnPlan(page, key, requests, responses) {
  const frame = await frameOf(page, key);
  const focused = (await messages(page, "cp-plan-focus-page")).length;
  let answered = true;
  try {
    await frame.locator("#other").click({ timeout: 5_000 });
    await page.waitForFunction(
      (n) =>
        window.__messages.filter((m) => m.type === "cp-plan-focus-page")
          .length > n,
      focused,
      { timeout: 5_000 },
    );
  } catch {
    answered = false;
  }
  const dashboard = (list) =>
    list.filter((line) => / http:\/\/[^/]+\/dashboard\//.test(" " + line));
  assert.deepEqual(dashboard(responses), [], "answers from /dashboard/*");
  assert.deepEqual(dashboard(requests), [], "requests to /dashboard/*");
  assert.equal(new URL(frame.url()).pathname, PLAN_PATH, "the frame's URL");
  assert.ok(answered, "the plan's #cp-page: link answered");
  assert.deepEqual((await messages(page, "cp-plan-focus-page")).at(-1), {
    type: "cp-plan-focus-page",
    page: "other",
  });
  assert.doesNotMatch(
    await frame.locator("body").innerText(),
    /ORIGIN_NOT_ALLOWED/,
  );
}

test("Chromium: a click on a live plan frame's /dashboard link keeps the frame on the plan and asks nothing of /dashboard; a data-kit-set link still switches its state (#30681)", async () => {
  const browser = await chromium.launch();
  try {
    const { page, requests, responses } = await open(browser, {
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, { pool: 2, pages: [page300("plan", 0)] });
    await reachPage(page, "plan");
    const frame = await frameOf(page, "plan");
    await frame.locator("#nav").click();
    await stillOnPlan(page, "plan", requests, responses);

    // An SVG link by its old xlink:href, which the parser puts in the XLink
    // namespace (no plain href): held too.
    assert.deepEqual(
      await frame
        .locator("#svg-nav")
        .evaluate((a) => [
          a.getAttribute("href"),
          a.getAttributeNS("http://www.w3.org/1999/xlink", "href"),
        ]),
      [null, "/dashboard/test-org/svg"],
    );
    await frame.locator("#svg-nav").click();
    await stillOnPlan(page, "plan", requests, responses);

    await frame.locator("#kit").click();
    await frame.locator("#opened").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#closed").isVisible(), false);
    await stillOnPlan(page, "plan", requests, responses);
  } finally {
    await browser.close();
  }
});

test("Chromium: a wheel latch delivers one click to a scrolled live page before its next snapshot", async () => {
  const browser = await chromium.launch();
  try {
    const { page } = await open(browser, {
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, {
      pool: 2,
      pages: [page300("plan", 0), page300("other", 1000)],
    });
    await reachPage(page, "plan");
    const frame = await frameOf(page, "plan");
    // Hold both the scroll snapshot debounce and the wheel latch.
    await page.clock.install({ time: new Date("2026-06-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-06-01T00:00:05Z"));
    assert.equal(
      await frame.evaluate(() => {
        document.documentElement.style.overflow = "auto";
        document.body.style.height = "2000px";
        // A click can land on a vector icon inside the control.
        const kit = document.querySelector("#kit");
        kit.innerHTML =
          '<svg width="80" height="40"><rect width="80" height="40"/></svg>';
        window.__clicks = 0;
        kit.addEventListener("click", () => window.__clicks++);
        window.scrollTo(0, 60);
        return window.scrollY;
      }),
      60,
    );
    await page.evaluate(() => {
      document.querySelector('[data-testid="plan-canvas"]').dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: 10,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.clock.runFor(17);
    const target = await frame.locator("#kit rect").boundingBox();
    assert.ok(target);
    const x = target.x + target.width / 2,
      y = target.y + target.height / 2;
    assert.equal(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.dataset.testid,
        [x, y],
      ),
      "plan-canvas-page",
    );
    await page.mouse.click(x, y);
    await page.clock.resume();
    await page.waitForFunction(
      () =>
        window.__messages.some(
          (message) => message.type === "cp-plan-replayed",
        ),
      null,
      { timeout: 5000 },
    );
    assert.equal(await frame.locator("#opened").isVisible(), true);
    assert.equal(await frame.evaluate(() => window.__clicks), 1);
    assert.deepEqual(await page.evaluate(() => window.__presses), ["plan"]);
  } finally {
    await browser.close();
  }
});

test("Chromium touch: a tap on a Static Twin over a /dashboard link, made again in its frame, keeps the frame on the plan and asks nothing of /dashboard; over a data-kit-set link it switches the state (#30681)", async () => {
  const browser = await chromium.launch();
  try {
    const { page, requests, responses } = await open(browser, {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    // One frame at a time: "a" is live, "b" a twin.
    await mount(page, {
      touch: true,
      budget: 1,
      pages: [page300("a", 0), page300("b", 500)],
    });
    const twin = (key) =>
      `[data-page-key="${key}"] [data-testid="plan-canvas-twin"]`;
    await page.waitForSelector(twin("b"));
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');

    // The tap lands on b's twin over its data-kit-set link (60–120 px).
    const boxB = await page.locator(twin("b")).boundingBox();
    await page.touchscreen.tap(boxB.x + 100, boxB.y + 90);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frameB = await frameOf(page, "b");
    await frameB.locator("#opened").waitFor({ state: "visible" });
    await stillOnPlan(page, "b", requests, responses);

    // "a" is let go; a tap on its twin over the plain /dashboard link
    // (0–60 px) promotes it and makes the tap again in its frame.
    await page.waitForSelector(twin("a"));
    const replayed = (await messages(page, "cp-plan-replayed")).length;
    const boxA = await page.locator(twin("a")).boundingBox();
    await page.touchscreen.tap(boxA.x + 60, boxA.y + 30);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]', {
      timeout: 10_000,
    });
    await page.waitForFunction(
      (n) =>
        window.__messages.filter((m) => m.type === "cp-plan-replayed").length >
        n,
      replayed,
      { timeout: 10_000 },
    );
    await stillOnPlan(page, "a", requests, responses);
  } finally {
    await browser.close();
  }
});
