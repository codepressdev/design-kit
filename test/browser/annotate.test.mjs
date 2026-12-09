/**
 * Playwright browser tests for `@codepress/design-kit/annotate`:
 * 1. Multi-state Browse <-> Annotate workflow (Pin #1 on /orders -> Browse
 *    click opens modal & navigates to /orders/42 -> sessionStorage reload
 *    persistence -> Region Box #2 with overlap px + Move Arrow #3 -> Send to
 *    Fix with non-blocking "Open run ↗" toast).
 * 2. Negative, security & 320px corner check: pin at (316, 840) in 320x844
 *    with `]]><script>alert(1)</script>`, `/v1/cap123.456/orders?token=sec&view=all`,
 *    and a cross-origin <img> -> 0px spill within [0, 320], sanitized route,
 *    escaped XML/CDATA, valid PNG without SecurityError.
 * 3. Real iframe postMessage isolation: wrong channelId / wrong source ignored.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import { chromium, webkit } from "@playwright/test";

import {
  formatRedlineXml,
  getAnnotatorRuntimeScript,
  MAX_SNAPSHOT_BYTES,
} from "../../src/annotate/index.mjs";

const RUNTIME_SCRIPT = getAnnotatorRuntimeScript();

// 1x1 transparent PNG bytes for cross-origin <img> fixture
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function startServer(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
      });
    });
  });
}

let browser;
let appServer;
let crossOriginServer;
// Responses to /hang.png, held open so a capture's fetch never finishes.
const hangingResponses = [];

before(async () => {
  crossOriginServer = await startServer((req, res) => {
    if (req.url === "/ext.png") {
      // Intentionally NO Access-Control-Allow-Origin header to simulate tainted cross-origin image
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(TINY_PNG);
      return;
    }
    if (req.url?.startsWith("/parent?child=")) {
      const childUrl = new URL(req.url, "http://127.0.0.1").searchParams.get(
        "child",
      );
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<body>
  <iframe id="child" src="${childUrl}" style="width:800px;height:500px;border:0"></iframe>
</body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  appServer = await startServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/annotator.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
      });
      res.end(RUNTIME_SCRIPT);
      return;
    }
    if (url.pathname === "/hang.png") {
      hangingResponses.push(res);
      return;
    }
    if (url.pathname === "/snap") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body { margin: 0; font: 14px system-ui, sans-serif; background: rgb(15, 23, 42); color: #f8fafc; }
    .card { margin: 12px; padding: 12px; border: 1px solid #475569; border-radius: 12px; }
    .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #ext { display: block; margin: 12px; width: 120px; height: 80px; }
    #spot { position: absolute; left: 0; top: 460px; width: 390px; height: 120px; }
  </style>
</head>
<body>
  <div class="card"><div class="title">A long rail card title that truncates at phone width with an ellipsis</div></div>
  ${url.searchParams.get("ext") ? `<img id="ext" alt="Partner Logo" src="${crossOriginServer.url}/ext.png" />` : ""}
  ${url.searchParams.get("hang") ? `<img id="hang" alt="" src="/hang.png" width="20" height="20" />` : ""}
  ${url.searchParams.get("frame") ? `<iframe id="frame" title="Same-origin frame" srcdoc="<body style='margin:0;background:rgb(37,99,235)'></body>" style="position:absolute;left:200px;top:300px;width:150px;height:100px;border:0"></iframe>` : ""}
  <div id="spot"></div>
  <script src="/annotator.js"></script>
</body>
</html>`);
      return;
    }
    if (url.pathname === "/select") {
      // A Funnel QA-shaped App: content scrolls in an inner <main>, a
      // transparent full-page click-catcher sits above it, and the build's
      // data-cp ids are on the chips and cards.
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    html, body { height: 100%; margin: 0; overflow: hidden; font: 14px system-ui, sans-serif; }
    main { height: 100%; overflow: auto; }
    .catcher { position: fixed; inset: 0; background: transparent; }
    .hero { padding: 16px; }
    ul { list-style: none; margin: 0; padding: 0 16px; }
    .chips { display: flex; gap: 8px; }
    .chip { padding: 6px 10px; border: 1px solid #888; border-radius: 999px; }
    .is-card { height: 120px; margin: 8px 0; border: 1px solid #ccc; }
    .dot { display: inline-block; width: 4px; height: 4px; background: #111; }
  </style>
</head>
<body>
  <div class="catcher"></div>
  <main class="scroller" data-cp="m0">
    <section class="hero" data-cp="m1">
      <ul class="chips" data-cp="m2">
        <li class="chip" data-cp="m3">Images<span class="dot"></span></li>
        <li class="chip" data-cp="m4">Video</li>
      </ul>
    </section>
    <ul class="cards">
      ${Array.from({ length: 10 }, (_, i) => `<li class="is-card is-minor" data-card="${i}" data-cp="c${i}"><span>Issue ${i}</span></li>`).join("")}
    </ul>
  </main>
  <button id="browse-btn" style="position:fixed;left:400px;top:20px;z-index:1" onclick="window.__browseClicks=(window.__browseClicks||0)+1">Browse click</button>
  <script src="/annotator.js"></script>
</body>
</html>`);
      return;
    }
    if (url.pathname === "/corner") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #111827; color: #f9fafb; height: 844px; position: relative; }
    #corner-target { position: fixed; right: 0; bottom: 0; width: 48px; height: 48px; background: #2563eb; color: #fff; font-size: 10px; }
    #ext-img { position: fixed; left: 12px; top: 12px; width: 120px; height: 80px; }
  </style>
</head>
<body>
  <img id="ext-img" alt="Partner Logo" src="${crossOriginServer.url}/ext.png" />
  <button id="corner-target" data-testid="corner-btn" codepress-data-fp="src/Corner.tsx:9">]]&gt;&lt;script&gt;alert(1)&lt;/script&gt;</button>
  <script src="/annotator.js"></script>
</body>
</html>`);
      return;
    }

    // Default multi-route SPA app (/orders and /orders/42)
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; }
    .header { display: flex; align-items: center; gap: 16px; margin-bottom: 20px; }
    #export-btn { padding: 10px 16px; background: #2563eb; color: #fff; border: 0; border-radius: 6px; cursor: pointer; }
    #open-order-btn { padding: 10px 16px; background: #10b981; color: #052e16; border: 0; border-radius: 6px; cursor: pointer; font-weight: 600; }
    #modal { position: fixed; left: 60px; top: 120px; width: 520px; height: 300px; background: #1e293b; border: 1px solid #475569; border-radius: 12px; padding: 20px; }
    #modal[hidden] { display: none; }
    .overlap-stage { position: relative; height: 80px; margin-top: 16px; }
    #pill-a { position: absolute; left: 10px; top: 10px; width: 120px; height: 32px; background: #334155; display: flex; align-items: center; justify-content: center; border-radius: 6px; }
    #pill-b { position: absolute; left: 112px; top: 14px; width: 120px; height: 32px; background: #475569; display: flex; align-items: center; justify-content: center; border-radius: 6px; }
    .move-row { display: flex; justify-content: space-between; align-items: center; margin-top: 32px; }
    #live-badge { padding: 4px 10px; background: #ef4444; border-radius: 999px; font-size: 12px; }
    #order-title { padding: 6px 12px; background: #0f172a; border: 1px dashed #64748b; border-radius: 6px; }
  </style>
</head>
<body>
  <div class="header">
    <h1 id="page-heading">Orders</h1>
    <button id="export-btn" data-testid="export-btn" codepress-data-fp="src/components/ExportButton.tsx:24">Export</button>
    <button id="open-order-btn" data-testid="open-order-btn">Open Order #42</button>
  </div>

  <div id="modal" role="dialog" hidden>
    <div class="move-row">
      <div id="order-title" data-testid="order-title" codepress-data-fp="src/pages/OrderDetail.tsx:18">Order #42 Detail</div>
      <span id="live-badge" data-testid="live-badge" codepress-data-fp="src/components/LiveBadge.tsx:7">LIVE</span>
    </div>
    <div class="overlap-stage">
      <button id="pill-a" data-testid="pill-a" type="button">Last 7 days</button>
      <button id="pill-b" data-testid="pill-b" type="button">Custom range</button>
    </div>
  </div>

  <script src="/annotator.js"></script>
  <script>
    // Attach simulated React 18 fiber with _debugSource on ExportButton
    document.getElementById("export-btn").__reactFiber$test = {
      type: Object.assign(function ExportButton() {}, { displayName: "ExportButton" }),
      _debugSource: { fileName: "src/components/ExportButton.tsx", lineNumber: 24, columnNumber: 4 },
      return: { type: Object.assign(function OrdersPage() {}, { displayName: "OrdersPage" }), return: null }
    };

    const modal = document.getElementById("modal");
    function syncModal() {
      modal.hidden = !window.location.pathname.startsWith("/orders/42");
    }
    document.getElementById("open-order-btn").addEventListener("click", () => {
      window.history.pushState({}, "", "/orders/42");
      syncModal();
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    syncModal();
  </script>
</body>
</html>`);
  });

  browser = await chromium.launch();
});

after(async () => {
  for (const res of hangingResponses.splice(0)) res.destroy();
  await browser?.close();
  appServer?.server.close();
  crossOriginServer?.server.close();
});

test("Multi-state Browse <-> Annotate & Send to Fix in a live app", async () => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  try {
    await page.goto(`${appServer.url}/orders`);

    // Mount annotator in Annotate mode with custom onSubmit capturing the packet
    await page.evaluate(() => {
      window.__dispatchedPackets = [];
      window.__annotator = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        onSubmit: async (packet) => {
          window.__dispatchedPackets.push(packet);
          return {
            message: "Fix started",
            runUrl: "https://codepress.dev/runs/fix-42",
          };
        },
      });
    });

    // Verify Shadow Root is genuinely closed
    const isClosed = await page.evaluate(
      () => document.querySelector("design-kit-annotator")?.shadowRoot === null,
    );
    assert.equal(isClosed, true);

    // 1. Drop Pin #1 on /orders over #export-btn
    const exportBox = await page.locator("#export-btn").boundingBox();
    await page.mouse.click(
      exportBox.x + exportBox.width / 2,
      exportBox.y + exportBox.height / 2,
    );
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 1,
    );

    // A host shortcut listening on window in the bubble phase, like the plan
    // canvas's "Space + drag pans" (#25258): it takes Space unless the key
    // comes from a field, and a key from the closed shadow root arrives
    // retargeted to <design-kit-annotator>.
    await page.evaluate(() => {
      window.__hostKeys = [];
      for (const type of ["keydown", "keyup", "keypress"]) {
        window.addEventListener(type, (event) => {
          window.__hostKeys.push({
            type,
            key: event.key,
            ctrl: event.ctrlKey,
            meta: event.metaKey,
          });
          const target = event.target;
          const field =
            target instanceof HTMLElement &&
            (target.isContentEditable || target.closest("input, textarea"));
          if (type === "keydown" && event.key === " " && !field) {
            event.preventDefault();
          }
        });
      }
    });

    // Type note and save
    const noteSaveRect = await page.evaluate(() =>
      window.__annotator.getControlRect("note-save"),
    );
    await page.keyboard.type("Rename to Export CSV");
    // Plain typing in the note stays in the note; a modified key (the host's
    // own Ctrl/Cmd+Shift+X toggle) still reaches the host.
    const hostSawTyping = await page.evaluate(() => window.__hostKeys);
    await page.keyboard.press("Control+Shift+X");
    await page.keyboard.press("Meta+Shift+X");
    await page.mouse.click(noteSaveRect.centerX, noteSaveRect.centerY);
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems()[0].note),
      "Rename to Export CSV",
    );
    assert.deepEqual(hostSawTyping, []);
    assert.deepEqual(
      await page.evaluate(() =>
        window.__hostKeys
          .filter((k) => k.type === "keydown" && k.key.toLowerCase() === "x")
          .map((k) => ({ ctrl: k.ctrl, meta: k.meta })),
      ),
      [
        { ctrl: true, meta: false },
        { ctrl: false, meta: true },
      ],
    );

    // 2. Switch to Browse mode by clicking the Browse button in the Shadow-DOM bar
    const browseBtn = await page.evaluate(() =>
      window.__annotator.getControlRect("mode-browse"),
    );
    await page.mouse.click(browseBtn.centerX, browseBtn.centerY);
    assert.equal(
      await page.evaluate(() => window.__annotator.getMode()),
      "browse",
    );

    // Click app button natively in Browse mode -> opens modal & navigates to /orders/42
    await page.locator("#open-order-btn").click();
    assert.equal(await page.locator("#modal").isVisible(), true);
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/orders/42",
    );

    // Verify queued Pin #1 survives a same-origin reload via sessionStorage
    await page.reload();
    await page.evaluate(() => {
      window.__dispatchedPackets = [];
      window.__annotator = window.__designKitAnnotate.mountAnnotator({
        initialMode: "browse",
        onSubmit: async (packet) => {
          window.__dispatchedPackets.push(packet);
          return {
            message: "Fix started",
            runUrl: "https://codepress.dev/runs/fix-42",
          };
        },
      });
    });
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems().length),
      1,
    );
    assert.equal(await page.locator("#modal").isVisible(), true);

    // 3. Switch back to Annotate mode, select Region Box, drag over overlapping pills (#2)
    const annotateBtn = await page.evaluate(() =>
      window.__annotator.getControlRect("mode-annotate"),
    );
    await page.mouse.click(annotateBtn.centerX, annotateBtn.centerY);
    const boxTool = await page.evaluate(() =>
      window.__annotator.getControlRect("tool-box"),
    );
    await page.mouse.click(boxTool.centerX, boxTool.centerY);

    const pillA = await page.locator("#pill-a").boundingBox();
    const pillB = await page.locator("#pill-b").boundingBox();
    await page.mouse.move(pillA.x - 4, pillA.y - 4);
    await page.mouse.down();
    await page.mouse.move(
      pillB.x + pillB.width + 4,
      pillB.y + pillB.height + 4,
      { steps: 6 },
    );
    await page.mouse.up();
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 2,
    );

    const noteSave2 = await page.evaluate(() =>
      window.__annotator.getControlRect("note-save"),
    );
    await page.keyboard.type("Pills overlap");
    await page.mouse.click(noteSave2.centerX, noteSave2.centerY);

    // 4. Select Move Arrow, drag from #live-badge to #order-title (#3)
    const arrowTool = await page.evaluate(() =>
      window.__annotator.getControlRect("tool-arrow"),
    );
    await page.mouse.click(arrowTool.centerX, arrowTool.centerY);

    const badge = await page.locator("#live-badge").boundingBox();
    const title = await page.locator("#order-title").boundingBox();
    await page.mouse.move(
      badge.x + badge.width / 2,
      badge.y + badge.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      title.x + title.width / 2,
      title.y + title.height / 2,
      { steps: 6 },
    );
    await page.mouse.up();
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 3,
    );

    const noteSave3 = await page.evaluate(() =>
      window.__annotator.getControlRect("note-save"),
    );
    await page.keyboard.type("Move badge beside title");
    await page.mouse.click(noteSave3.centerX, noteSave3.centerY);

    // 5. Click Send to Fix
    const sendBtn = await page.evaluate(() =>
      window.__annotator.getControlRect("send-fix"),
    );
    await page.mouse.click(sendBtn.centerX, sendBtn.centerY);
    await page.waitForFunction(() => window.__dispatchedPackets.length === 1);

    const packet = await page.evaluate(() => window.__dispatchedPackets[0]);
    assert.deepEqual(packet.routes, ["/orders", "/orders/42"]);
    assert.equal(packet.items.length, 3);

    // Pin #1 metadata
    assert.equal(packet.items[0].kind, "pin");
    assert.equal(packet.items[0].route, "/orders");
    assert.equal(packet.items[0].note, "Rename to Export CSV");
    assert.equal(
      packet.items[0].sourceHints[0].file,
      "src/components/ExportButton.tsx",
    );
    assert.equal(packet.items[0].sourceHints[0].line, 24);
    assert.deepEqual(packet.items[0].owners, ["ExportButton", "OrdersPage"]);
    assert.ok(packet.items[0].computedStyle);

    // Region Box #2 overlap px
    assert.equal(packet.items[1].kind, "box");
    assert.equal(packet.items[1].route, "/orders/42");
    assert.ok(
      packet.items[1].overlapPx > 0,
      `expected overlapPx > 0, got ${packet.items[1].overlapPx}`,
    );
    assert.ok(packet.items[1].overlaps.length >= 1);

    // Move Arrow #3 from -> to
    assert.equal(packet.items[2].kind, "arrow");
    assert.equal(packet.items[2].route, "/orders/42");
    assert.equal(packet.items[2].from.selector, "#live-badge");
    assert.equal(packet.items[2].to.selector, "#order-title");

    // Per-item PNG snapshots <= 1 MiB
    for (const item of packet.items) {
      assert.ok(item.snapshot?.dataUrl.startsWith("data:image/png;base64,"));
      assert.ok(
        item.snapshot.byteLength > 0 &&
          item.snapshot.byteLength <= MAX_SNAPSHOT_BYTES,
      );
    }

    // Inline non-blocking toast shows "Open run ↗" and queue cleared
    const toastText = await page.evaluate(() =>
      window.__annotator.getToastText(),
    );
    const toastHref = await page.evaluate(() =>
      window.__annotator.getToastHref(),
    );
    assert.ok(toastText.includes("Fix started"), `toast text: ${toastText}`);
    assert.ok(toastText.includes("Open run ↗"), `toast text: ${toastText}`);
    assert.equal(toastHref, "https://codepress.dev/runs/fix-42");
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems().length),
      0,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("Negative, security & 320px corner check: 0px spill, sanitized route, escaped XML/CDATA, cross-origin PNG safety", async () => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 844 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  try {
    await page.goto(`${appServer.url}/corner`);
    // Wait for cross-origin image to finish loading
    await page.waitForFunction(() => {
      const img = document.getElementById("ext-img");
      return img && img.complete && img.naturalWidth > 0;
    });

    // Set URL to capability-prefixed route with credential query param
    await page.evaluate(() => {
      window.history.replaceState(
        {},
        "",
        "/v1/cap123.456/orders?token=sec&view=all",
      );
      window.__annotator = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
      });
    });

    // Drop Pin at (316, 840) — extreme bottom-right corner of 320x844
    await page.mouse.click(316, 840);
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 1,
    );

    // Every visible Shadow-DOM UI panel & marker must stay strictly within [0, 320] x [0, 844]
    const bounds = await page.evaluate(() => window.__annotator.getUiBounds());
    assert.ok(
      bounds.length >= 2,
      "expected visible UI bounds (bar, marker, popover)",
    );
    for (const b of bounds) {
      assert.ok(
        b.left >= 0 && b.right <= 320,
        `horizontal spill on ${b.name}: [${b.left}, ${b.right}] outside [0, 320]`,
      );
      assert.ok(
        b.top >= 0 && b.bottom <= 844,
        `vertical spill on ${b.name}: [${b.top}, ${b.bottom}] outside [0, 844]`,
      );
    }

    const packet = await page.evaluate(() => window.__annotator.getPacket());
    assert.equal(packet.route, "/orders?view=all");
    assert.equal(packet.items[0].route, "/orders?view=all");

    // Cross-origin <img> must be replaced with labelled placeholder box (no SecurityError)
    assert.ok(
      packet.items[0].snapshot?.dataUrl.startsWith("data:image/png;base64,"),
    );
    assert.ok(packet.items[0].snapshot.byteLength <= MAX_SNAPSHOT_BYTES);
    assert.ok(
      packet.items[0].snapshot.crossOriginPlaceholders >= 1,
      `expected crossOriginPlaceholders >= 1, got ${packet.items[0].snapshot.crossOriginPlaceholders}`,
    );

    // XML/CDATA escaping on untrusted DOM content
    const xml = formatRedlineXml(packet);
    assert.ok(xml.includes('route="/orders?view=all"'));
    assert.ok(!xml.includes("token=sec"));
    assert.ok(!xml.includes("]]><script>"));

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("Iframe postMessage transport pins source, origin, and channelId in real browser frames", async () => {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 700 },
  });
  const page = await context.newPage();

  try {
    await page.goto(
      `${crossOriginServer.url}/parent?child=${encodeURIComponent(`${appServer.url}/orders`)}`,
    );
    const frame = page.frameLocator("#child");
    await frame.locator("#export-btn").waitFor({ state: "visible" });

    const childFrame = page
      .frames()
      .find((f) => f.url().startsWith(appServer.url));
    assert.ok(childFrame);

    // Install parent listener that first sends a wrong-channelId message, then the real reply
    await page.evaluate((childOrigin) => {
      window.__parentReceived = [];
      window.addEventListener("message", (ev) => {
        if (ev.origin !== childOrigin) return;
        if (ev.data?.type === "DK_ANNOTATE_SUBMIT") {
          window.__parentReceived.push(ev.data);
          // 1. Wrong channelId (must be ignored by child)
          ev.source.postMessage(
            {
              type: "DK_ANNOTATE_ERROR",
              channelId: "wrong-chan",
              requestId: ev.data.requestId,
              error: "should-be-ignored",
            },
            ev.origin,
          );
          // 2. Valid reply
          ev.source.postMessage(
            {
              type: "DK_ANNOTATE_RESULT",
              channelId: ev.data.channelId,
              requestId: ev.data.requestId,
              message: "Fix started via parent",
              runUrl: "https://codepress.dev/runs/parent-1",
            },
            ev.origin,
          );
        }
      });
    }, appServer.url);

    // Mount in child iframe using postMessage transport pinned to exact cross-origin parent
    const parentOrigin = crossOriginServer.url;
    const result = await childFrame.evaluate(async (pOrigin) => {
      const ctrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        storageKey: false,
        transport: {
          type: "postMessage",
          targetOrigin: pOrigin,
          channelId: "iframe-chan-1",
          timeoutMs: 3000,
        },
      });
      const btn = document.getElementById("export-btn");
      const r = btn.getBoundingClientRect();
      window.__childCtrl = ctrl;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, parentOrigin);

    // Click inside iframe at #export-btn
    const iframeBox = await page.locator("#child").boundingBox();
    await page.mouse.click(iframeBox.x + result.x, iframeBox.y + result.y);
    await childFrame.waitForFunction(
      () => window.__childCtrl.getItems().length === 1,
    );

    const submitRes = await childFrame.evaluate(() =>
      window.__childCtrl.submitFix(),
    );
    assert.equal(submitRes.ok, true);
    assert.equal(submitRes.mode, "postMessage");
    assert.equal(submitRes.runUrl, "https://codepress.dev/runs/parent-1");
    assert.equal(await page.evaluate(() => window.__parentReceived.length), 1);
  } finally {
    await context.close();
  }
});

test("Freehand strokes stay visible on screen and capture both composited PNG screenshots and HTML metadata", async () => {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 700 },
  });
  const page = await context.newPage();

  try {
    await page.goto(`${appServer.url}/orders`);
    await page.locator("#export-btn").waitFor({ state: "visible" });

    const btnBox = await page.locator("#export-btn").boundingBox();
    assert.ok(btnBox);

    await page.evaluate(() => {
      window.__fhCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "freehand",
        storageKey: false,
      });
    });

    // Draw a freehand circle starting slightly outside #export-btn (on body/whitespace)
    // and looping around #export-btn so centroid hits #export-btn.
    const left = Math.max(2, btnBox.x - 10);
    const top = Math.max(2, btnBox.y - 10);
    const right = btnBox.x + btnBox.width + 10;
    const bottom = btnBox.y + btnBox.height + 10;

    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(right, top, { steps: 4 });
    await page.mouse.move(right, bottom, { steps: 4 });
    await page.mouse.move(left, bottom, { steps: 4 });
    await page.mouse.move(left, top, { steps: 4 });
    await page.mouse.up();

    await page.waitForFunction(() => window.__fhCtrl.getItems().length === 1);

    // 1. Committed freehand stroke must remain rendered on screen after pointerup
    const shapesAfterFirst = await page.evaluate(() =>
      window.__fhCtrl.getCommittedShapeCount(),
    );
    assert.equal(
      shapesAfterFirst,
      1,
      "freehand polyline must stay visible on screen after pointerup",
    );

    // 2. Switching to Browse mode keeps the stroke visible while overlay is open
    await page.evaluate(() => window.__fhCtrl.setMode("browse"));
    assert.equal(
      await page.evaluate(() => window.__fhCtrl.getCommittedShapeCount()),
      1,
      "freehand stroke must stay visible in Browse mode while overlay is open",
    );

    // 3. Draw a second freehand stroke -> both stay visible on screen
    await page.evaluate(() => window.__fhCtrl.setMode("annotate"));
    await page.mouse.move(320, 200);
    await page.mouse.down();
    await page.mouse.move(420, 240, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__fhCtrl.getItems().length === 2);

    assert.equal(
      await page.evaluate(() => window.__fhCtrl.getCommittedShapeCount()),
      2,
      "both committed freehand strokes must remain visible on screen",
    );

    // 4. First freehand item captured BOTH PNG screenshot AND HTML data (#export-btn)
    const items = await page.evaluate(() => window.__fhCtrl.getItems());
    const first = items[0];
    assert.equal(first.kind, "freehand");
    assert.ok(first.points && first.points.length >= 4);
    assert.ok(
      first.snapshot?.dataUrl?.startsWith("data:image/png;base64,"),
      "freehand item must include a PNG screenshot",
    );
    assert.ok(
      first.snapshot.byteLength > 0 &&
        first.snapshot.byteLength <= MAX_SNAPSHOT_BYTES,
    );
    assert.match(
      first.outerHtml || "",
      /export-btn/i,
      "freehand circle around button should capture button HTML even when started on whitespace",
    );

    // 5. Collapsing hides shapes; reopening restores them; removing removes the shape
    await page.evaluate(() => window.__fhCtrl.setOpen(false));
    assert.equal(
      await page.evaluate(() => window.__fhCtrl.getCommittedShapeCount()),
      0,
    );
    await page.evaluate(() => window.__fhCtrl.setOpen(true));
    assert.equal(
      await page.evaluate(() => window.__fhCtrl.getCommittedShapeCount()),
      2,
    );
    await page.evaluate((id) => window.__fhCtrl.removeItem(id), items[0].id);
    assert.equal(
      await page.evaluate(() => window.__fhCtrl.getCommittedShapeCount()),
      1,
    );
  } finally {
    await context.close();
  }
});

test("Annotate toolbar box drags freely anywhere in viewport and triggers onPopOut when dragged outside window", async () => {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 700 },
  });
  const page = await context.newPage();

  try {
    await page.goto(`${appServer.url}/orders`);
    await page.locator("#export-btn").waitFor({ state: "visible" });

    await page.evaluate(() => {
      window.__popOutCalls = [];
      window.__dragCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        storageKey: false,
        onPopOut(coords) {
          window.__popOutCalls.push(coords);
        },
      });
    });

    const beforeRect = await page.evaluate(() =>
      window.__dragCtrl.getDockRect(),
    );
    const handleRect = await page.evaluate(() =>
      window.__dragCtrl.getControlRect("drag-handle"),
    );
    assert.ok(beforeRect && handleRect);

    // Drag the toolbar from bottom-right up-left by (-160, -250), staying inside viewport
    await page.mouse.move(handleRect.centerX, handleRect.centerY);
    await page.mouse.down();
    await page.mouse.move(handleRect.centerX - 160, handleRect.centerY - 250, {
      steps: 6,
    });
    await page.mouse.up();

    const afterRect = await page.evaluate(() =>
      window.__dragCtrl.getDockRect(),
    );
    assert.ok(
      afterRect.x < beforeRect.x - 100 && afterRect.y < beforeRect.y - 150,
      `expected dock to move up-left (before=${JSON.stringify(beforeRect)}, after=${JSON.stringify(afterRect)})`,
    );
    assert.equal(
      await page.evaluate(() => window.__popOutCalls.length),
      0,
      "in-viewport drag must not invoke onPopOut",
    );

    // Dragging past the edge of the viewport triggers onPopOut
    const handleAfter = await page.evaluate(() =>
      window.__dragCtrl.getControlRect("drag-handle"),
    );
    await page.mouse.move(handleAfter.centerX, handleAfter.centerY);
    await page.mouse.down();
    await page.mouse.move(-40, handleAfter.centerY, { steps: 4 });
    await page.mouse.up();

    const popOutCount = await page.evaluate(() => window.__popOutCalls.length);
    assert.equal(
      popOutCount,
      1,
      "dragging past viewport edge must invoke onPopOut",
    );

    // setDockHidden(true) hides the docked bar; setDockHidden(false) restores it
    await page.evaluate(() => window.__dragCtrl.setDockHidden(true));
    assert.equal(
      await page.evaluate(() => window.__dragCtrl.getDockRect().width),
      0,
    );
    await page.evaluate(() => window.__dragCtrl.setDockHidden(false));
    assert.ok(
      (await page.evaluate(() => window.__dragCtrl.getDockRect().width)) > 0,
    );
  } finally {
    await context.close();
  }
});

test("Mobile Annotate UX: mode ring & 1-tap Browse exit, anti-zoom 16px note sheet, and visualViewport keyboard clamping", async () => {
  for (const vp of [
    { width: 390, height: 844 },
    { width: 320, height: 844 },
  ]) {
    const context = await browser.newContext({
      viewport: vp,
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    try {
      await page.addInitScript(() => {
        const origAttachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
          const sr = origAttachShadow.call(this, init);
          if (this.tagName?.toLowerCase() === "design-kit-annotator") {
            window.__testShadowRoot = sr;
          }
          return sr;
        };
        const origFocus = HTMLElement.prototype.focus;
        window.__focusCalls = [];
        HTMLElement.prototype.focus = function (opts) {
          if (this.tagName === "TEXTAREA") {
            window.__focusCalls.push(opts ?? null);
          }
          return origFocus.call(this, opts);
        };
        // Mutable visualViewport shim so tests can simulate virtual keyboard shrink
        const listeners = { resize: new Set(), scroll: new Set() };
        const vv = {
          width: window.innerWidth,
          height: window.innerHeight,
          offsetLeft: 0,
          offsetTop: 0,
          scale: 1,
          addEventListener(type, fn) {
            listeners[type]?.add(fn);
          },
          removeEventListener(type, fn) {
            listeners[type]?.delete(fn);
          },
          __setHeight(nextH) {
            vv.height = nextH;
            for (const fn of listeners.resize) fn(new Event("resize"));
          },
        };
        Object.defineProperty(window, "visualViewport", {
          configurable: true,
          get: () => vv,
        });
      });

      await page.goto(`${appServer.url}/orders`);
      await page.evaluate(() => {
        window.__mobCtrl = window.__designKitAnnotate.mountAnnotator({
          initialMode: "annotate",
          initialTool: "pin",
          storageKey: false,
        });
      });

      // 1. Annotate mode shows red perimeter ring and visible top mode-banner pill
      const annotateCheck = await page.evaluate(() => {
        const sr = window.__testShadowRoot;
        const capture = sr.querySelector(".dk-capture");
        const bannerRect = window.__mobCtrl.getControlRect("mode-banner");
        const barRect = window.__mobCtrl.getControlRect("bar");
        return {
          captureHidden: capture.hidden,
          captureBoxShadow: getComputedStyle(capture).boxShadow,
          bannerRect,
          barHeightAnnotate: barRect.height,
        };
      });
      assert.equal(annotateCheck.captureHidden, false);
      assert.match(
        annotateCheck.captureBoxShadow,
        /rgba?\(239,\s*68,\s*68/,
        `expected red perimeter ring on .dk-capture, got ${annotateCheck.captureBoxShadow}`,
      );
      assert.ok(
        annotateCheck.bannerRect && annotateCheck.bannerRect.width > 100,
        `expected visible mode-banner at ${vp.width}px`,
      );

      // 2. Drop a pin -> opens note sheet with >=16px font and focus({ preventScroll: true })
      await page.mouse.click(120, 180);
      await page.waitForFunction(
        () => window.__mobCtrl.getItems().length === 1,
      );

      const noteCheck = await page.evaluate(() => {
        const sr = window.__testShadowRoot;
        const ta = sr.querySelector(".dk-popover textarea");
        const fontSize = parseFloat(getComputedStyle(ta).fontSize);
        const popRect = window.__mobCtrl.getControlRect("popover");
        const saveRect = window.__mobCtrl.getControlRect("note-save");
        const browseRect = window.__mobCtrl.getControlRect("mode-browse");
        return {
          fontSize,
          focusCalls: window.__focusCalls.slice(),
          popRect,
          saveRect,
          browseRect,
        };
      });
      assert.ok(
        noteCheck.fontSize >= 16,
        `expected textarea font-size >= 16px at ${vp.width}px, got ${noteCheck.fontSize}`,
      );
      assert.ok(
        noteCheck.focusCalls.some((c) => c && c.preventScroll === true),
        `expected focus({ preventScroll: true }), got ${JSON.stringify(noteCheck.focusCalls)}`,
      );

      // 3. Simulate virtual keyboard shrinking visualViewport.height to 460px
      const kbdCheck = await page.evaluate(() => {
        window.visualViewport.__setHeight(460);
        const sr = window.__testShadowRoot;
        const pop = sr.querySelector(".dk-popover").getBoundingClientRect();
        const save = window.__mobCtrl.getControlRect("note-save");
        const done = sr
          .querySelector(".dk-popover-actions button:first-child")
          .getBoundingClientRect();
        return {
          pop: {
            left: pop.left,
            top: pop.top,
            right: pop.right,
            bottom: pop.bottom,
          },
          save,
          done: {
            left: done.left,
            top: done.top,
            right: done.right,
            bottom: done.bottom,
          },
        };
      });
      assert.ok(
        kbdCheck.pop.left >= 0 &&
          kbdCheck.pop.right <= vp.width &&
          kbdCheck.pop.top >= 0 &&
          kbdCheck.pop.bottom <= 460,
        `popover escaped [0, ${vp.width}] x [0, 460]: ${JSON.stringify(kbdCheck.pop)}`,
      );
      assert.ok(
        kbdCheck.save.y >= 0 &&
          kbdCheck.save.y + kbdCheck.save.height <= 460 &&
          kbdCheck.done.top >= 0 &&
          kbdCheck.done.bottom <= 460,
        `Save note / Done outside keyboard-safe viewport: ${JSON.stringify(kbdCheck)}`,
      );

      // Restore full viewport height and save note
      await page.evaluate(() => {
        window.visualViewport.__setHeight(844);
      });
      const saveRect = await page.evaluate(() =>
        window.__mobCtrl.getControlRect("note-save"),
      );
      await page.mouse.click(saveRect.centerX, saveRect.centerY);

      // 4. Tap mode-banner -> switches to Browse, hides banner & captureLayer, collapses dock to 1 row, lets page clicks through
      const bannerRect = await page.evaluate(() =>
        window.__mobCtrl.getControlRect("mode-banner"),
      );
      await page.mouse.click(bannerRect.centerX, bannerRect.centerY);

      const browseCheck = await page.evaluate(() => {
        const sr = window.__testShadowRoot;
        return {
          mode: window.__mobCtrl.getMode(),
          captureHidden: sr.querySelector(".dk-capture").hidden,
          bannerHidden: sr.querySelector(".dk-mode-banner").hidden,
          barHeightBrowse: window.__mobCtrl.getControlRect("bar").height,
        };
      });
      assert.equal(browseCheck.mode, "browse");
      assert.equal(browseCheck.captureHidden, true);
      assert.equal(browseCheck.bannerHidden, true);
      assert.ok(
        browseCheck.barHeightBrowse < annotateCheck.barHeightAnnotate - 15,
        `expected Browse dock (${browseCheck.barHeightBrowse}px) to collapse below Annotate dock (${annotateCheck.barHeightAnnotate}px)`,
      );

      // Underlying app button is clickable in Browse mode
      await page.locator("#open-order-btn").click();
      assert.equal(
        await page.evaluate(() => window.location.pathname),
        "/orders/42",
      );
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  }
});

test("Mobile Pin touch scroll pass-through ignores >12px drags while preserving short taps and box/arrow/freehand drags", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();

  try {
    await page.addInitScript(() => {
      const origAttachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        const sr = origAttachShadow.call(this, init);
        if (this.tagName?.toLowerCase() === "design-kit-annotator") {
          window.__testShadowRoot = sr;
        }
        return sr;
      };
    });

    await page.goto(`${appServer.url}/orders`);
    await page.evaluate(() => {
      window.__touchCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
      });
    });

    // Pin tool has touch-action: pan-y; box/arrow/freehand retain touch-action: none
    const touchActions = await page.evaluate(() => {
      const sr = window.__testShadowRoot;
      const cap = sr.querySelector(".dk-capture");
      const out = {};
      for (const t of ["pin", "box", "arrow", "freehand"]) {
        window.__touchCtrl.setTool(t);
        out[t] = getComputedStyle(cap).touchAction;
      }
      window.__touchCtrl.setTool("pin");
      return out;
    });
    assert.equal(touchActions.pin, "pan-y");
    assert.equal(touchActions.box, "none");
    assert.equal(touchActions.arrow, "none");
    assert.equal(touchActions.freehand, "none");

    // Touch drag > 12px in Pin mode must NOT create a pin or open popover
    await page.evaluate(() => {
      const cap = window.__testShadowRoot.querySelector(".dk-capture");
      cap.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "touch",
          clientX: 180,
          clientY: 300,
        }),
      );
      cap.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "touch",
          clientX: 180,
          clientY: 240,
        }),
      );
      cap.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "touch",
          clientX: 180,
          clientY: 240,
        }),
      );
    });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
    );
    assert.equal(
      await page.evaluate(() => window.__touchCtrl.getItems().length),
      0,
      "touch drag >12px in Pin mode must not create a pin",
    );
    assert.equal(
      await page.evaluate(() => window.__touchCtrl.getControlRect("popover")),
      null,
      "touch drag >12px in Pin mode must not open popover",
    );

    // Short touch tap (<= 12px) in Pin mode DOES create a pin and open popover
    await page.evaluate(() => {
      const cap = window.__testShadowRoot.querySelector(".dk-capture");
      cap.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          pointerType: "touch",
          clientX: 180,
          clientY: 200,
        }),
      );
      cap.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          pointerType: "touch",
          clientX: 184,
          clientY: 204,
        }),
      );
    });
    await page.waitForFunction(
      () => window.__touchCtrl.getItems().length === 1,
    );
    assert.ok(
      await page.evaluate(() => window.__touchCtrl.getControlRect("popover")),
      "short touch tap in Pin mode should open popover",
    );

    // Box tool with touch drag > 12px DOES create a box
    await page.evaluate(() => {
      window.__touchCtrl.setTool("box");
      const cap = window.__testShadowRoot.querySelector(".dk-capture");
      cap.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          pointerType: "touch",
          clientX: 60,
          clientY: 120,
        }),
      );
      cap.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          pointerType: "touch",
          clientX: 180,
          clientY: 220,
        }),
      );
      cap.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          pointerType: "touch",
          clientX: 180,
          clientY: 220,
        }),
      );
    });
    await page.waitForFunction(
      () => window.__touchCtrl.getItems().length === 2,
    );
    assert.equal(
      await page.evaluate(() => window.__touchCtrl.getItems()[1].kind),
      "box",
    );
  } finally {
    await context.close();
  }
});

test("Tightest layout-matrix zero-spill check (320x844, 390x844, 1280x800) with 3 chips + open note + desktop/PiP parity", async () => {
  for (const vp of [
    { width: 320, height: 844, mobile: true },
    { width: 390, height: 844, mobile: true },
    { width: 1280, height: 800, mobile: false },
  ]) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      hasTouch: vp.mobile,
      isMobile: vp.mobile,
    });
    const page = await context.newPage();

    try {
      await page.addInitScript(() => {
        const origAttachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
          const sr = origAttachShadow.call(this, init);
          if (this.tagName?.toLowerCase() === "design-kit-annotator") {
            window.__testShadowRoot = sr;
          }
          return sr;
        };
      });

      await page.goto(`${appServer.url}/orders`);
      await page.evaluate(() => {
        window.__matCtrl = window.__designKitAnnotate.mountAnnotator({
          initialMode: "annotate",
          initialTool: "pin",
          storageKey: false,
        });
      });

      // Drop 3 pins; keep the 3rd pin's note popover open
      for (const [idx, pt] of [
        [1, [70, 120]],
        [2, [140, 200]],
        [3, [210, 280]],
      ]) {
        await page.mouse.click(pt[0], pt[1]);
        await page.waitForFunction(
          (expected) => window.__matCtrl.getItems().length === expected,
          idx,
        );
        if (idx < 3) {
          const save = await page.evaluate(() =>
            window.__matCtrl.getControlRect("note-save"),
          );
          await page.mouse.click(save.centerX, save.centerY);
        }
      }

      const check = await page.evaluate(() => {
        const sr = window.__testShadowRoot;
        const bounds = window.__matCtrl.getUiBounds();
        const saveRect = window.__matCtrl.getControlRect("note-save");
        const browseRect = window.__matCtrl.getControlRect("mode-browse");
        const bannerRect = window.__matCtrl.getControlRect("mode-banner");
        const saveHit = sr.elementFromPoint(saveRect.centerX, saveRect.centerY);
        const browseHit = sr.elementFromPoint(
          browseRect.centerX,
          browseRect.centerY,
        );
        const taFont = parseFloat(
          getComputedStyle(sr.querySelector(".dk-popover textarea")).fontSize,
        );
        return {
          bounds,
          scrollWidth: document.documentElement.scrollWidth,
          saveRect,
          browseRect,
          bannerRect,
          saveHitText: saveHit?.textContent?.trim() || "",
          browseHitText: browseHit?.textContent?.trim() || "",
          taFont,
        };
      });

      assert.ok(
        check.scrollWidth <= vp.width,
        `horizontal document overflow at ${vp.width}px: scrollWidth=${check.scrollWidth}`,
      );
      for (const b of check.bounds) {
        assert.ok(
          b.left >= 0 && b.right <= vp.width,
          `horizontal spill on ${b.name} at ${vp.width}px: [${b.left}, ${b.right}]`,
        );
        assert.ok(
          b.top >= 0 && b.bottom <= vp.height,
          `vertical spill on ${b.name} at ${vp.width}px: [${b.top}, ${b.bottom}]`,
        );
      }
      assert.equal(
        check.saveHitText,
        "Save note",
        `Save note covered at ${vp.width}px (hit: ${check.saveHitText})`,
      );
      assert.equal(
        check.browseHitText,
        "Browse",
        `Browse covered at ${vp.width}px (hit: ${check.browseHitText})`,
      );

      if (vp.mobile) {
        assert.ok(
          check.bounds.some((b) => b.name.includes("dk-mode-banner")),
          `mode-banner missing from getUiBounds at ${vp.width}px`,
        );
        assert.ok(check.taFont >= 16);
      } else {
        // Desktop parity: mode-banner hidden, 12px desktop textarea, and narrow PiP keeps static dock
        assert.equal(
          check.bounds.some((b) => b.name.includes("dk-mode-banner")),
          false,
          "mode-banner must be hidden on desktop fine pointer > 640px",
        );
        assert.equal(check.bannerRect.width, 0);
        assert.equal(check.taFont, 12);
      }
    } finally {
      await context.close();
    }
  }

  // Narrow (<640px) PiP dock parity: .dk-dock.dk-pip-dock stays static, not fixed-bottom mobile dock
  const pipContext = await browser.newContext({
    viewport: { width: 480, height: 120 },
  });
  const pipPage = await pipContext.newPage();
  try {
    await pipPage.addInitScript(() => {
      const origAttachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        const sr = origAttachShadow.call(this, init);
        if (this.tagName?.toLowerCase() === "design-kit-annotator") {
          window.__testShadowRoot = sr;
        }
        return sr;
      };
    });
    await pipPage.goto(`${appServer.url}/orders`);
    const pipStyle = await pipPage.evaluate(() => {
      window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        storageKey: false,
      });
      const sr = window.__testShadowRoot;
      const dock = sr.querySelector(".dk-dock");
      dock.classList.add("dk-pip-dock");
      const dockCs = getComputedStyle(dock);
      const barCs = getComputedStyle(sr.querySelector(".dk-bar"));
      const handleCs = getComputedStyle(sr.querySelector(".dk-drag-handle"));
      return {
        dockPosition: dockCs.position,
        barFlexDirection: barCs.flexDirection,
        handleDisplay: handleCs.display,
      };
    });
    assert.equal(pipStyle.dockPosition, "static");
    assert.equal(pipStyle.barFlexDirection, "row");
    assert.notEqual(pipStyle.handleDisplay, "none");
  } finally {
    await pipContext.close();
  }
});

for (const renderer of ["painter", "browser"]) {
  test(`DOM snapshot (${renderer}) clips scrolled content, keeps sticky layers on top, skips opacity:0 subtrees and draws inline SVG icons`, async () => {
    const context = await browser.newContext({
      viewport: { width: 393, height: 640 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    try {
      const cards = Array.from(
        { length: 30 },
        (_, i) =>
          `<div style="position:relative;padding:10px;color:#fafafa">Card ${i}<br>Body text for card ${i}</div>`,
      ).join("");
      await page.setContent(`<!doctype html><html><head><style>
      body { margin: 0; background: rgb(24, 24, 27); font: 13px sans-serif; }
      #icon { position: absolute; left: 10px; top: 110px; width: 48px; height: 48px; color: rgb(0, 200, 0); }
      #list { position: absolute; left: 72px; top: 100px; width: 321px; height: 400px; overflow-y: auto; }
      #head { position: sticky; top: 0; z-index: 10; height: 40px; background: rgb(39, 39, 42); }
      #ghost { position: absolute; inset: 0; opacity: 0; }
      #ghost div { position: absolute; left: 0; top: 520px; width: 393px; height: 100px; background: rgb(255, 0, 0); }
    </style></head><body>
      <svg id="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4"><line x1="2" y1="12" x2="22" y2="12"/></svg>
      <div id="list"><div id="head"></div>${cards}</div>
      <div id="ghost"><div></div></div>
    </body></html>`);
      await page.addScriptTag({ content: RUNTIME_SCRIPT });
      await page.evaluate(() => {
        document.getElementById("list").scrollTop = 300;
      });

      const pixels = await page.evaluate(async (which) => {
        const api = window.__designKitAnnotate;
        const shot =
          which === "browser"
            ? await api.captureViewportSnapshot(null, { document })
            : api.captureCalloutSnapshot(null, { document });
        window.__shotRenderer = shot.renderer;
        const img = new Image();
        await new Promise((resolve) => {
          img.onload = resolve;
          img.src = shot.dataUrl;
        });
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const region = (x, y, w, h) => {
          const data = ctx.getImageData(x, y, w, h).data;
          let bright = 0;
          let red = 0;
          let green = 0;
          for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
            if (r > 150 && g > 150 && b > 150) bright += 1;
            if (r > 200 && g < 80 && b < 80) red += 1;
            if (g > 150 && r < 80 && b < 80) green += 1;
          }
          return { bright, red, green };
        };
        return {
          size: [canvas.width, canvas.height],
          // The 40px sticky header, which the scrolled cards pass under.
          header: region(72, 100, 321, 40),
          // Above the list: cards scrolled out of it must not paint here.
          aboveList: region(72, 0, 321, 100),
          // The list's visible body: cards are painted.
          body: region(72, 160, 321, 300),
          // Where the opacity:0 subtree sits.
          ghost: region(0, 520, 393, 100),
          // The inline SVG icon's stroke.
          icon: region(10, 110, 48, 48),
          renderer: window.__shotRenderer,
        };
      }, renderer);

      assert.deepEqual(pixels.size, [393, 640]);
      assert.equal(
        pixels.header.bright,
        0,
        "card text painted over the sticky header",
      );
      assert.equal(
        pixels.aboveList.bright,
        0,
        "scrolled-out cards painted outside their scroller",
      );
      assert.ok(pixels.body.bright > 0, "visible cards were not painted");
      assert.equal(pixels.ghost.red, 0, "an opacity:0 subtree was painted");
      assert.ok(pixels.icon.green > 0, "the inline SVG icon was not painted");
      if (renderer === "browser") assert.equal(pixels.renderer, "browser");
    } finally {
      await context.close();
    }
  });
}

// Real touch emulation (hasTouch + CDP touch events, so Chromium generates
// the pointer events and the trailing compatibility mouse events itself).
async function openTouchAnnotator(vp = { width: 390, height: 844 }) {
  const context = await browser.newContext({
    viewport: vp,
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttachShadow.call(this, init);
      if (this.tagName?.toLowerCase() === "design-kit-annotator") {
        window.__testShadowRoot = sr;
      }
      return sr;
    };
    // True only while a pointerup is being dispatched on the capture layer:
    // set by a document capture listener, cleared by a listener the test adds
    // on the layer after the overlay's own.
    window.__inPointerup = false;
    document.addEventListener(
      "pointerup",
      () => {
        window.__inPointerup = true;
      },
      true,
    );
    window.__noteFocus = [];
    window.__events = [];
    const origFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (opts) {
      if (this.tagName === "TEXTAREA") {
        window.__noteFocus.push({ inPointerup: window.__inPointerup });
      }
      return origFocus.call(this, opts);
    };
  });
  await page.goto(`${appServer.url}/orders`);
  await page.evaluate(() => {
    window.__pendingShots = [];
    window.__touchNote = window.__designKitAnnotate.mountAnnotator({
      initialMode: "annotate",
      initialTool: "pin",
      storageKey: false,
      // A host screenshot that stays pending until the test releases it,
      // like a slow source-map fetch or native capture on a device:
      // completing a mark must not wait for it before focusing the note.
      captureScreenshot: () =>
        new Promise((resolve) => window.__pendingShots.push(resolve)),
    });
    const sr = window.__testShadowRoot;
    sr.querySelector(".dk-capture").addEventListener("pointerup", () => {
      window.__inPointerup = false;
    });
    const ta = sr.querySelector(".dk-popover textarea");
    ta.addEventListener("blur", () => window.__events.push("note-blur"));
    for (const type of ["mousedown", "click"]) {
      sr.addEventListener(type, () => window.__events.push(type));
    }
  });
  const cdp = await context.newCDPSession(page);
  const touch = async (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y]) => ({ x, y })),
    });
  const drag = async (from, to) => {
    await touch("touchStart", [from]);
    for (let i = 1; i <= 6; i++) {
      const x = from[0] + ((to[0] - from[0]) * i) / 6;
      const y = from[1] + ((to[1] - from[1]) * i) / 6;
      await touch("touchMove", [[x, y]]);
    }
    await touch("touchEnd", []);
  };
  const noteState = () =>
    page.evaluate(() => {
      const sr = window.__testShadowRoot;
      return {
        items: window.__touchNote.getItems().length,
        popoverOpen: !sr.querySelector(".dk-popover").hidden,
        active: sr.activeElement?.tagName || null,
        focus: window.__noteFocus.splice(0),
        events: window.__events.splice(0),
      };
    });
  return { context, page, drag, noteState };
}

test("Touch: completing a pin focuses the note inside the completing pointer event, and the tap's compat events neither blur it nor add a mark", async () => {
  for (const vp of [
    { width: 390, height: 844 },
    { width: 320, height: 844 },
  ]) {
    const { context, page, noteState } = await openTouchAnnotator(vp);
    try {
      await page.touchscreen.tap(120, 220);
      const after = await noteState();
      assert.equal(after.items, 1, `one pin at ${vp.width}px`);
      assert.equal(after.popoverOpen, true);
      assert.equal(after.active, "TEXTAREA");
      assert.ok(
        after.focus.length > 0 && after.focus[0].inPointerup === true,
        `note focus must be called inside the completing pointerup, got ${JSON.stringify(after.focus)}`,
      );
      assert.deepEqual(
        after.events,
        [],
        "the completing tap's compat mousedown/click must not reach the overlay or blur the note",
      );

      // Snapshot and source hints still attach after the sheet opened.
      await page.evaluate(() => {
        for (const release of window.__pendingShots.splice(0)) release(null);
      });
      await page.waitForFunction(
        () => !!window.__touchNote.getItems()[0]?.snapshot,
      );
      assert.equal(
        await page.evaluate(
          () => window.__testShadowRoot.activeElement?.tagName,
        ),
        "TEXTAREA",
        "late snapshot must not move focus",
      );

      // Negative: after the field is blurred, a tap on it focuses it again
      // and does not count as a canvas tap.
      const box = await page.evaluate(() => {
        const ta = window.__testShadowRoot.querySelector(
          ".dk-popover textarea",
        );
        ta.blur();
        const r = ta.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await noteState();
      await page.touchscreen.tap(box.x, box.y);
      const refocus = await noteState();
      assert.equal(refocus.active, "TEXTAREA");
      assert.equal(refocus.items, 1, "tapping the note must not add a mark");
      await page.keyboard.type("Tighten gap");
      assert.equal(
        await page.evaluate(
          () =>
            window.__testShadowRoot.querySelector(".dk-popover textarea").value,
        ),
        "Tighten gap",
      );

      // A second mark while the note is open keeps the first note's text and
      // focuses the new mark's note.
      await page.touchscreen.tap(200, 120);
      const second = await noteState();
      assert.equal(second.items, 2);
      assert.equal(second.active, "TEXTAREA");
      assert.equal(second.focus.at(-1)?.inPointerup, true);
      assert.equal(
        await page.evaluate(() => window.__touchNote.getItems()[0].note),
        "Tighten gap",
      );
    } finally {
      await context.close();
    }
  }
});

test("Touch: box, arrow and freehand completion focus the note inside the completing pointer event", async () => {
  const { context, page, drag, noteState } = await openTouchAnnotator();
  try {
    let expected = 0;
    for (const tool of ["box", "arrow", "freehand"]) {
      await page.evaluate((t) => {
        const sr = window.__testShadowRoot;
        sr.querySelector(".dk-popover").hidden = true;
        sr.activeElement?.blur?.();
        window.__touchNote.setTool(t);
      }, tool);
      await noteState();
      await drag([60, 160 + expected * 120], [220, 240 + expected * 120]);
      expected += 1;
      const s = await noteState();
      assert.equal(s.items, expected, `${tool} drag creates a mark`);
      assert.equal(s.popoverOpen, true, `${tool} opens the note`);
      assert.equal(s.active, "TEXTAREA", `${tool} focuses the note`);
      assert.ok(
        s.focus.length > 0 && s.focus[0].inPointerup === true,
        `${tool}: focus inside pointerup, got ${JSON.stringify(s.focus)}`,
      );
      assert.deepEqual(s.events, [], `${tool}: no compat events`);
      assert.equal(
        await page.evaluate(
          (i) => window.__touchNote.getItems()[i].kind,
          expected - 1,
        ),
        tool,
      );
    }
  } finally {
    await context.close();
  }
});

test("Phone: the overlay publishes steady insets for its banner and whole dock, unchanged by Browse or new marks, and clears them on close and destroy", async () => {
  const { context, page } = await openTouchAnnotator();
  try {
    const read = () =>
      page.evaluate(() => {
        const sr = window.__testShadowRoot;
        const style = document.documentElement.style;
        const banner = sr.querySelector(".dk-mode-banner");
        const bar = sr.querySelector(".dk-bar");
        const chips = sr.querySelector(".dk-chips");
        const chipTop = chips.hidden
          ? Infinity
          : chips.getBoundingClientRect().top;
        return {
          top: style.getPropertyValue("--dk-annotate-inset-top"),
          bottom: style.getPropertyValue("--dk-annotate-inset-bottom"),
          bannerBottom: banner.hidden
            ? 0
            : Math.ceil(banner.getBoundingClientRect().bottom),
          barTop: bar.getBoundingClientRect().top,
          chipTop,
          vh: window.innerHeight,
        };
      });
    const empty = await read();
    assert.ok(empty.bannerBottom > 0, "banner shows in Annotate mode");
    assert.equal(empty.top, `${empty.bannerBottom}px`);
    const bottom = parseInt(empty.bottom, 10);
    // With no marks the chips row's room is already reserved above the bar.
    assert.ok(
      bottom >= Math.ceil(empty.vh - empty.barTop) + 32,
      `bottom inset ${bottom} must reserve the chips row above the toolbar (bar top ${empty.barTop})`,
    );

    // A first mark shows the chips row inside the reserved room: no change,
    // and the chips are inside the published inset.
    await page.touchscreen.tap(120, 220);
    await page.waitForFunction(
      () => window.__touchNote.getItems().length === 1,
    );
    const marked = await read();
    assert.equal(marked.bottom, empty.bottom);
    assert.ok(
      marked.chipTop >= marked.vh - bottom - 0.5,
      `chips (top ${marked.chipTop}) must sit inside the ${bottom}px inset`,
    );

    // Undo shows the dock's toast; a brief toast does not move the inset.
    await page.evaluate(() => window.__touchNote.undo());
    await page.waitForFunction(
      () => !window.__testShadowRoot.querySelector(".dk-toast").hidden,
    );
    assert.equal((await read()).bottom, empty.bottom);

    // Browse hides the banner and shortens the toolbar; the insets hold.
    await page.evaluate(() => window.__touchNote.setMode("browse"));
    const browse = await read();
    assert.equal(browse.bannerBottom, 0);
    assert.ok(browse.barTop > marked.barTop, "Browse toolbar is shorter");
    assert.equal(browse.top, empty.top);
    assert.equal(browse.bottom, empty.bottom);

    // Closing the overlay frees the edges; destroy removes the properties.
    await page.evaluate(() => window.__touchNote.setOpen(false));
    const closed = await read();
    assert.deepEqual([closed.top, closed.bottom], ["0px", "0px"]);
    await page.evaluate(() => window.__touchNote.destroy());
    const gone = await page.evaluate(() => [
      document.documentElement.style.getPropertyValue(
        "--dk-annotate-inset-top",
      ),
      document.documentElement.style.getPropertyValue(
        "--dk-annotate-inset-bottom",
      ),
    ]);
    assert.deepEqual(gone, ["", ""]);
  } finally {
    await context.close();
  }
});

test("Phone: Undo and Copy toasts hide on their own and when a new mark starts, so they never sit over the page's bottom edge for long", async () => {
  const { context, page } = await openTouchAnnotator();
  try {
    // Paused, so "still shown at 3.9 s" is not at the mercy of real time.
    await page.clock.install({ time: 1000 });
    await page.clock.pauseAt(1000);
    const toastHidden = () =>
      page.evaluate(
        () => window.__testShadowRoot.querySelector(".dk-toast").hidden,
      );
    await page.touchscreen.tap(120, 220);
    await page.waitForFunction(
      () => window.__touchNote.getItems().length === 1,
    );

    // Undo shows a toast that hides after the default 4s.
    await page.evaluate(() => window.__touchNote.undo());
    assert.equal(await toastHidden(), false);
    await page.clock.runFor(3900);
    assert.equal(await toastHidden(), false, "still shown before 4s");
    await page.clock.runFor(200);
    assert.equal(await toastHidden(), true, "hidden after 4s");

    // Redo's toast is dismissed by starting the next mark.
    await page.evaluate(() => window.__touchNote.redo());
    assert.equal(await toastHidden(), false);
    await page.touchscreen.tap(200, 320);
    await page.waitForFunction(
      () => window.__touchNote.getItems().length === 2,
    );
    assert.equal(await toastHidden(), true, "a new mark hides the toast");
  } finally {
    await context.close();
  }
});

// Places one pin at (x, y) through the overlay and resolves the mark's
// snapshot, decoded in the page: size, renderer and a pixel reader.
async function pinAndReadSnapshot(page, x, y, probes) {
  await page.mouse.click(x, y);
  await page.waitForFunction(() => !!window.__snapCtrl.getItems()[0]?.snapshot);
  return page.evaluate(async (points) => {
    const getImageData =
      window.__realGetImageData ||
      CanvasRenderingContext2D.prototype.getImageData;
    const shot = window.__snapCtrl.getItems()[0].snapshot;
    const img = new Image();
    await new Promise((resolve) => {
      img.onload = resolve;
      img.src = shot.dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const k = canvas.width / window.innerWidth;
    const pixels = {};
    for (const [name, [px, py]] of Object.entries(points || {})) {
      pixels[name] = Array.from(
        getImageData.call(ctx, Math.round(px * k), Math.round(py * k), 1, 1)
          .data,
      ).slice(0, 3);
    }
    return {
      isPng: shot.dataUrl.startsWith("data:image/png;base64,"),
      width: shot.width,
      height: shot.height,
      byteLength: shot.byteLength,
      renderer: shot.renderer,
      crossOriginPlaceholders: shot.crossOriginPlaceholders,
      pixels,
    };
  }, probes);
}

function near(actual, expected, tolerance, label) {
  for (let i = 0; i < 3; i += 1) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tolerance,
      `${label}: got rgb(${actual.join(", ")}), expected about rgb(${expected.join(", ")})`,
    );
  }
}

test("Browser-rendered snapshot at DPR 3 stays within 1 MiB, is wider than the CSS viewport, and draws the pin once", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
  });
  const page = await context.newPage();
  try {
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
      });
    });
    const shot = await pinAndReadSnapshot(page, 200, 400, {
      // Inside the pin's 16px halo, outside its badge: page background with
      // one 25% red wash, so neither the overlay's own marker nor a second
      // callout is in the image.
      halo: [214, 400],
      page: [200, 600],
    });
    assert.equal(shot.renderer, "browser");
    assert.ok(shot.isPng);
    assert.ok(shot.byteLength > 0 && shot.byteLength <= MAX_SNAPSHOT_BYTES);
    assert.ok(shot.width > 390, `expected wider than 390, got ${shot.width}`);
    assert.equal(shot.width, 1170);
    assert.equal(shot.height, 2532);
    near(shot.pixels.page, [15, 23, 42], 3, "page background");
    near(shot.pixels.halo, [71, 34, 48], 8, "pin halo");
  } finally {
    await context.close();
  }
});

for (const failure of ["throw", "taint", "timeout"]) {
  test(`Forced rasterizer ${failure} falls back to the hand painter and the mark still has an image`, async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    try {
      // /hang.png never loads, so do not wait for the load event.
      await page.goto(
        `${appServer.url}/snap${failure === "timeout" ? "?hang=1" : ""}`,
        { waitUntil: "domcontentloaded" },
      );
      await page.evaluate((kind) => {
        if (kind === "throw") {
          XMLSerializer.prototype.serializeToString = () => {
            throw new Error("forced rasterizer failure");
          };
        }
        if (kind === "taint") {
          window.__realGetImageData =
            CanvasRenderingContext2D.prototype.getImageData;
          CanvasRenderingContext2D.prototype.getImageData = () => {
            throw new DOMException("tainted", "SecurityError");
          };
        }
        window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
          initialMode: "annotate",
          initialTool: "pin",
          storageKey: false,
          // The same-origin /hang.png never answers, so the capture's fetch
          // of it outlives this deadline.
          snapshotTimeoutMs: kind === "timeout" ? 300 : undefined,
        });
      }, failure);
      const shot = await pinAndReadSnapshot(page, 200, 400, {
        page: [200, 600],
      });
      assert.equal(shot.renderer, "painter");
      assert.ok(shot.isPng);
      assert.ok(shot.byteLength > 0 && shot.byteLength <= MAX_SNAPSHOT_BYTES);
      // The painter draws at CSS pixels.
      assert.equal(shot.width, 390);
      near(shot.pixels.page, [15, 23, 42], 3, "painted background");
    } finally {
      await context.close();
    }
  });
}

test("Browser-rendered snapshot replaces a cross-origin image with a labelled placeholder, without a SecurityError", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`${appServer.url}/snap?ext=1`);
    await page.waitForFunction(
      () => document.getElementById("ext")?.complete === true,
    );
    const ext = await page.locator("#ext").boundingBox();
    await page.evaluate(() => {
      window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
      });
    });
    // The pin's target is #spot, so its wash stays off the image.
    const shot = await pinAndReadSnapshot(page, 200, 500, {
      placeholder: [ext.x + 4, ext.y + 4],
    });
    assert.equal(shot.renderer, "browser");
    assert.ok(shot.crossOriginPlaceholders >= 1);
    // The placeholder's fill, not the (transparent) external image.
    near(shot.pixels.placeholder, [39, 39, 42], 4, "placeholder fill");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("Host captureScreenshot: the overlay is hidden from the host image, callouts are drawn on it once, at its own resolution", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  try {
    // A real screenshot of the page as it is painted when the host captures.
    await page.exposeFunction("__nativeShot", async () => {
      const png = await page.screenshot();
      return `data:image/png;base64,${png.toString("base64")}`;
    });
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__hostCalls = [];
      window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
        captureScreenshot: (context) => {
          window.__hostCalls.push(
            context.overlay.tagName.toLowerCase() === "design-kit-annotator",
          );
          return window.__nativeShot();
        },
      });
    });
    // Two marks: the first is on screen when the second is captured.
    await page.mouse.click(120, 300);
    await page.waitForFunction(
      () => !!window.__snapCtrl.getItems()[0]?.snapshot,
    );
    // Close the first note so the second click lands on the page.
    await page.keyboard.press("Escape");
    await page.mouse.click(260, 400);
    await page.waitForFunction(
      () =>
        window.__snapCtrl.getItems().length === 2 &&
        !!window.__snapCtrl.getItems()[1]?.snapshot,
    );
    const result = await page.evaluate(async () => {
      const shot = window.__snapCtrl.getItems()[1].snapshot;
      const img = new Image();
      await new Promise((resolve) => {
        img.onload = resolve;
        img.src = shot.dataUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const k = canvas.width / window.innerWidth;
      const at = (x, y) =>
        Array.from(
          ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data,
        ).slice(0, 3);
      const host = document.querySelector("design-kit-annotator");
      return {
        renderer: shot.renderer,
        width: shot.width,
        calls: window.__hostCalls,
        hostOpacity: host.style.opacity,
        halo1: at(134, 300),
        halo2: at(274, 400),
        page: at(200, 700),
      };
    });
    assert.deepEqual(result.calls, [true, true]);
    assert.equal(result.renderer, "host");
    assert.equal(result.width, 780, "the host image keeps device pixels");
    assert.equal(result.hostOpacity, "", "the overlay shows again");
    near(result.page, [15, 23, 42], 3, "page background");
    // Both pins' halos carry exactly one 25% wash: the first mark's on-screen
    // marker was hidden from the host image, and each callout drawn once.
    near(result.halo1, [71, 34, 48], 8, "first pin halo");
    near(result.halo2, [71, 34, 48], 8, "second pin halo");
  } finally {
    await context.close();
  }
});

test("Send to Fix waits for snapshots still being taken, including a mark made while it waits", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__pendingShots = [];
      window.__sent = [];
      window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
        // Native captures that stay pending until the test releases them.
        captureScreenshot: () =>
          new Promise((resolve) => window.__pendingShots.push(resolve)),
        onSubmit: async (packet) => {
          window.__sent.push(packet);
          return { message: "ok" };
        },
      });
    });
    await page.mouse.click(120, 300);
    await page.keyboard.press("Escape");
    const send = await page.evaluate(() =>
      window.__snapCtrl.getControlRect("send-fix"),
    );
    await page.mouse.click(send.centerX, send.centerY);
    // Mark B arrives while Send is waiting on mark A's capture.
    await page.mouse.click(260, 400);
    await page.waitForFunction(() => window.__pendingShots.length === 2);
    assert.equal(await page.evaluate(() => window.__sent.length), 0);
    await page.evaluate(() => {
      for (const release of window.__pendingShots.splice(0)) release(null);
    });
    await page.waitForFunction(() => window.__sent.length === 1);
    const items = await page.evaluate(() =>
      window.__sent[0].items.map((it) => ({
        kind: it.kind,
        hasSnapshot: !!it.snapshot?.dataUrl,
      })),
    );
    assert.equal(items.length, 2);
    assert.ok(
      items.every((it) => it.hasSnapshot),
      `every sent mark has its image: ${JSON.stringify(items)}`,
    );
  } finally {
    await context.close();
  }
});

test("A mark whose capture finishes after the overlay closes keeps its image when the queue is restored", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__pendingShots = [];
      window.__first = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: "dk-test-restore",
        captureScreenshot: () =>
          new Promise((resolve) => window.__pendingShots.push(resolve)),
      });
    });
    await page.mouse.click(200, 300);
    await page.waitForFunction(() => window.__pendingShots.length === 1);
    await page.evaluate(() => {
      window.__first.destroy();
      // A newer overlay's queue must survive the late write.
      const stored = JSON.parse(sessionStorage.getItem("dk-test-restore"));
      stored.push({ ...stored[0], id: "newer-mark", snapshot: undefined });
      sessionStorage.setItem("dk-test-restore", JSON.stringify(stored));
      window.__pendingShots.splice(0)[0](null);
    });
    await page.waitForFunction(() => {
      const stored = JSON.parse(sessionStorage.getItem("dk-test-restore"));
      return !!stored?.[0]?.snapshot?.dataUrl;
    });
    const restored = await page.evaluate(() => {
      const ctrl = window.__designKitAnnotate.mountAnnotator({
        storageKey: "dk-test-restore",
      });
      const items = ctrl.getItems();
      ctrl.destroy();
      return items.map((it) => ({ id: it.id, hasSnapshot: !!it.snapshot }));
    });
    assert.equal(restored.length, 2);
    assert.equal(restored[0].hasSnapshot, true);
    assert.equal(restored[1].id, "newer-mark");
  } finally {
    await context.close();
  }
});

test("A mark whose capture finishes after the overlay is closed and reopened gets its image in the reopened overlay", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__pendingShots = [];
      window.__first = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: "dk-test-reopen",
        captureScreenshot: () =>
          new Promise((resolve) => window.__pendingShots.push(resolve)),
      });
    });
    await page.mouse.click(200, 300);
    await page.waitForFunction(() => window.__pendingShots.length === 1);
    await page.evaluate(() => {
      window.__first.destroy();
      // Reopened before the first overlay's capture finishes.
      window.__second = window.__designKitAnnotate.mountAnnotator({
        initialMode: "browse",
        storageKey: "dk-test-reopen",
      });
      window.__pendingShots.splice(0)[0](null);
    });
    await page.waitForFunction(
      () => !!window.__second.getItems()[0]?.snapshot?.dataUrl,
    );
    const stored = await page.evaluate(() => {
      // A later save from the reopened overlay keeps the image.
      window.__second.setMode("annotate");
      window.__second.setMode("browse");
      return JSON.parse(sessionStorage.getItem("dk-test-reopen"));
    });
    assert.equal(stored.length, 1);
    assert.ok(stored[0].snapshot?.dataUrl, "stored mark keeps its image");
  } finally {
    await context.close();
  }
});

test("Send in a reopened overlay waits for a snapshot the closed overlay is still taking", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await page.goto(`${appServer.url}/snap`);
    await page.evaluate(() => {
      window.__pendingShots = [];
      window.__sent = [];
      window.__first = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: "dk-test-reopen-send",
        captureScreenshot: () =>
          new Promise((resolve) => window.__pendingShots.push(resolve)),
      });
    });
    await page.mouse.click(200, 300);
    await page.waitForFunction(() => window.__pendingShots.length === 1);
    await page.evaluate(() => {
      window.__first.destroy();
      window.__second = window.__designKitAnnotate.mountAnnotator({
        initialMode: "browse",
        storageKey: "dk-test-reopen-send",
        onSubmit: async (packet) => {
          window.__sent.push(packet);
          return { message: "ok" };
        },
      });
      window.__sending = window.__second.submitFix();
    });
    assert.equal(await page.evaluate(() => window.__sent.length), 0);
    await page.evaluate(() => window.__pendingShots.splice(0)[0](null));
    await page.waitForFunction(() => window.__sent.length === 1);
    const items = await page.evaluate(() =>
      window.__sent[0].items.map((it) => !!it.snapshot?.dataUrl),
    );
    assert.deepEqual(items, [true]);
  } finally {
    await context.close();
  }
});

// WebKit dropped a same-origin frame from snapshots drawn above 1x, so this
// runs in both engines. CI installs both for these tests.
for (const [engineName, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  test(`A same-origin frame is rendered into the DPR 3 snapshot in ${engineName}`, async () => {
    const engineBrowser =
      engineName === "chromium" ? browser : await engine.launch();
    const context = await engineBrowser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    try {
      await page.goto(`${appServer.url}/snap?frame=1`);
      await page.evaluate(() => {
        window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
          initialMode: "annotate",
          initialTool: "pin",
          storageKey: false,
        });
      });
      const shot = await pinAndReadSnapshot(page, 100, 500, {
        frame: [275, 350],
        page: [100, 250],
      });
      assert.equal(shot.renderer, "browser");
      assert.equal(shot.width, 1170);
      near(shot.pixels.frame, [37, 99, 235], 3, "frame content");
      near(shot.pixels.page, [15, 23, 42], 3, "page background");
    } finally {
      await context.close();
      if (engineBrowser !== browser) await engineBrowser.close();
    }
  });
}

// WebKit draws a raster over about 131,072 pixels blank inside an SVG image
// unless it is decoded synchronously, so this also runs in both engines.
for (const [engineName, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  test(`Large raster images and CSS backgrounds stay in the DPR 3 snapshot in ${engineName}`, async () => {
    const engineBrowser =
      engineName === "chromium" ? browser : await engine.launch();
    const context = await engineBrowser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    try {
      await page.goto(`${appServer.url}/snap`);
      await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 700;
        canvas.height = 700;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "rgb(0, 160, 0)";
        ctx.fillRect(0, 0, 700, 700);
        const dataUrl = canvas.toDataURL("image/png");
        const blobUrl = URL.createObjectURL(
          await new Promise((resolve) => canvas.toBlob(resolve, "image/png")),
        );
        const place = (el, left, top) => {
          el.style.cssText += `;position:absolute;left:${left}px;top:${top}px;width:180px;height:150px;margin:0`;
          document.body.appendChild(el);
        };
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        place(img, 0, 100);
        const dataBg = document.createElement("div");
        dataBg.style.background = `url("${dataUrl}") 0 0 / 100% 100%`;
        place(dataBg, 200, 100);
        const blobBg = document.createElement("div");
        blobBg.style.background = `url("${blobUrl}") 0 0 / 100% 100%`;
        place(blobBg, 0, 280);
        const liveCanvas = document.createElement("canvas");
        liveCanvas.width = 700;
        liveCanvas.height = 700;
        // Its own colour, so its data URL is not one already decoded.
        const liveCtx = liveCanvas.getContext("2d");
        liveCtx.fillStyle = "rgb(0, 0, 160)";
        liveCtx.fillRect(0, 0, 700, 700);
        place(liveCanvas, 200, 280);
        // Just over WebKit's limit, so a downscale threshold set too high
        // shows here.
        const near = document.createElement("canvas");
        near.width = 400;
        near.height = 400;
        const nearCtx = near.getContext("2d");
        nearCtx.fillStyle = "rgb(160, 0, 160)";
        nearCtx.fillRect(0, 0, 400, 400);
        const nearBg = document.createElement("div");
        nearBg.style.background = `url("${near.toDataURL("image/png")}") 0 0 / 100% 100%`;
        place(nearBg, 200, 640);
        window.__snapCtrl = window.__designKitAnnotate.mountAnnotator({
          initialMode: "annotate",
          initialTool: "pin",
          storageKey: false,
        });
      });
      const shot = await pinAndReadSnapshot(page, 100, 500, {
        img: [90, 175],
        dataBg: [290, 175],
        blobBg: [90, 355],
        liveCanvas: [290, 355],
        nearBg: [290, 715],
      });
      assert.equal(shot.renderer, "browser");
      near(shot.pixels.img, [0, 160, 0], 3, "large <img>");
      near(shot.pixels.dataBg, [0, 160, 0], 3, "large data: background");
      near(shot.pixels.blobBg, [0, 160, 0], 3, "large blob: background");
      near(shot.pixels.liveCanvas, [0, 0, 160], 3, "large <canvas>");
      near(
        shot.pixels.nearBg,
        [160, 0, 160],
        3,
        "background just over the limit",
      );
    } finally {
      await context.close();
      if (engineBrowser !== browser) await engineBrowser.close();
    }
  });
}

async function mountSelectPage(viewport, opts = {}) {
  const context = await browser.newContext({ viewport, ...opts });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err));
  await page.goto(`${appServer.url}/select`);
  await page.evaluate(() => {
    window.__annotator = window.__designKitAnnotate.mountAnnotator({
      initialMode: "annotate",
      initialTool: "pin",
      storageKey: false,
      snapshotTimeoutMs: 0,
      dockDodgeDwellMs: 0,
    });
  });
  return { context, page, pageErrors };
}

const hoverOf = (page) =>
  page.evaluate(() => {
    const h = window.__annotator.getHoverTarget();
    return h ? { cp: h.element.getAttribute("data-cp"), label: h.label } : null;
  });

test("Pin selects the element under the pointer: hover outline, Alt steps to the parent, transparent layers skipped, pins follow their element", async () => {
  const { context, page, pageErrors } = await mountSelectPage({
    width: 1280,
    height: 800,
  });
  try {
    const chip = await page.locator('[data-cp="m3"]').boundingBox();
    const cx = chip.x + 20;
    const cy = chip.y + chip.height / 2;

    // Hover outlines the chip, not the transparent full-page layer above it
    // and not the 4px dot inside it.
    await page.mouse.move(chip.x + chip.width - 14, cy);
    await page.mouse.move(cx, cy);
    assert.deepEqual(await hoverOf(page), { cp: "m3", label: "li.chip" });

    // Alt+wheel up steps to the parent and back down again.
    await page.keyboard.down("Alt");
    await page.mouse.wheel(0, -100);
    assert.equal((await hoverOf(page)).cp, "m2");
    await page.mouse.wheel(0, 100);
    assert.equal((await hoverOf(page)).cp, "m3");
    await page.keyboard.up("Alt");

    // Click selects exactly the outlined chip; its id and label go with it.
    await page.mouse.click(cx, cy);
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 1,
    );
    await page.keyboard.press("Escape");
    const first = await page.evaluate(() => window.__annotator.getItems()[0]);
    assert.equal(first.cp, "m3");
    assert.match(first.selector, /li\.chip$/);
    assert.notEqual(first.selector.includes("catcher"), true);
    assert.equal(
      await page.evaluate(() => window.__annotator.getPacket().items[0].cp),
      "m3",
    );

    // Alt/Option+click pins the parent of the outlined element.
    const video = await page.locator('[data-cp="m4"]').boundingBox();
    await page.keyboard.down("Alt");
    await page.mouse.click(video.x + 10, video.y + video.height / 2);
    await page.keyboard.up("Alt");
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 2,
    );
    await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems()[1].cp),
      "m2",
    );

    // The wheel scrolls the inner <main> in Annotate mode, and pin 1 moves
    // with its chip instead of staying on the screen point (the reported
    // bug: pin on one element, label naming another).
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 200);
    await page.waitForFunction(
      () => document.querySelector("main").scrollTop >= 200,
    );
    await page.waitForFunction(() => {
      const chipNow = document
        .querySelector('[data-cp="m3"]')
        .getBoundingClientRect();
      return chipNow.top < 0;
    });
    const markerShown = await page.evaluate(() =>
      window.__annotator
        .getUiBounds()
        .filter((b) => b.name === "dk-marker")
        .map((b) => b.top),
    );
    // Pin 1's chip is scrolled out of view, so its marker is hidden rather
    // than sitting on a card; pin 2's chips row is out of view as well.
    assert.deepEqual(markerShown, []);
    await page.mouse.wheel(0, -200);
    await page.waitForFunction(
      () => document.querySelector("main").scrollTop === 0,
    );
    await page.waitForFunction(
      () =>
        window.__annotator.getUiBounds().filter((b) => b.name === "dk-marker")
          .length === 2,
    );
    const pin1 = await page.evaluate(() =>
      window.__annotator.getUiBounds().find((b) => b.name === "dk-marker"),
    );
    const chipNow = await page.locator('[data-cp="m3"]').boundingBox();
    assert.ok(
      pin1.left + pin1.width / 2 >= chipNow.x &&
        pin1.left + pin1.width / 2 <= chipNow.x + chipNow.width &&
        pin1.top + pin1.height / 2 >= chipNow.y &&
        pin1.top + pin1.height / 2 <= chipNow.y + chipNow.height,
      `pin 1 ${JSON.stringify(pin1)} is on its chip ${JSON.stringify(chipNow)}`,
    );

    // Browse: nothing is outlined and the page takes clicks as before.
    await page.evaluate(() => window.__annotator.setMode("browse"));
    const btn = await page.locator("#browse-btn").boundingBox();
    await page.mouse.move(cx, cy);
    assert.equal(await hoverOf(page), null);
    await page.mouse.click(btn.x + 5, btn.y + 5);
    assert.equal(await page.evaluate(() => window.__browseClicks), 1);
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems().length),
      2,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("The element under the docked toolbar stays reachable: the bar moves to the other edge and the page gets scroll room", async () => {
  const { context, page, pageErrors } = await mountSelectPage({
    width: 1280,
    height: 800,
  });
  try {
    await page.evaluate(() => {
      document.querySelector("main").scrollTop = 1e6;
    });
    const dock = await page.evaluate(() => window.__annotator.getDockRect());
    // A point inside the toolbar's box, on the last card under it.
    const px = Math.round(dock.x + dock.width / 2);
    const py = Math.round(dock.y + dock.height / 2);
    const last = await page.locator('[data-card="9"]').boundingBox();
    assert.ok(
      py > last.y && py < last.y + last.height,
      "last card is under the bar",
    );

    // Approach from just above the bar, on the same card.
    await page.mouse.move(px, Math.round(dock.y) - 4);
    await page.waitForFunction(() => window.__annotator.isDockDodged());
    // The bar slides to the top edge (a short transition).
    await page.waitForFunction(() => window.__annotator.getDockRect().y < 100);

    await page.mouse.move(px, py);
    assert.equal((await hoverOf(page)).cp, "c9");
    await page.mouse.click(px, py);
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 1,
    );
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems()[0].cp),
      "c9",
    );
    await page.keyboard.press("Escape");

    // Back on the page away from the bar's edge, it returns.
    await page.mouse.move(400, 300);
    await page.waitForFunction(() => !window.__annotator.isDockDodged());

    // Bottom scroll room the size of the dock's cover while open, gone on close.
    const room = await page.evaluate(() => {
      const el = document.querySelector("[data-design-kit-scroll-room]");
      return el ? el.getBoundingClientRect().height : 0;
    });
    assert.ok(room >= dock.height, `scroll room ${room} >= bar ${dock.height}`);
    await page.evaluate(() => window.__annotator.setOpen(false));
    assert.equal(
      await page.evaluate(
        () => document.querySelector("[data-design-kit-scroll-room]") === null,
      ),
      true,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("Phone 390x844: a tap pins the chip under the finger, the toolbar stays docked at the bottom, no sideways scroll", async () => {
  const { context, page, pageErrors } = await mountSelectPage(
    { width: 390, height: 844 },
    { hasTouch: true, isMobile: true },
  );
  try {
    // The left chip: the top-center "Annotating · Tap to Browse" banner
    // covers the middle of the top edge on phones.
    const chip = await page.locator('[data-cp="m3"]').boundingBox();
    await page.touchscreen.tap(chip.x + 20, chip.y + chip.height / 2);
    await page.waitForFunction(
      () => window.__annotator.getItems().length === 1,
    );
    assert.equal(
      await page.evaluate(() => window.__annotator.getItems()[0].cp),
      "m3",
    );
    const dock = await page.evaluate(() => window.__annotator.getDockRect());
    assert.ok(dock.y + dock.height >= 844 - 24, "dock on the bottom edge");
    assert.equal(
      await page.evaluate(() => window.__annotator.isDockDodged()),
      false,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

// --- Host target menu beside Send to Fix (listTargets / searchTargets) ---

const FEED_TARGETS = [
  {
    id: "p1",
    kind: "project",
    label: "Settings redesign",
    detail: "Orchestrator · Build",
    badge: "Needs you",
  },
  {
    id: "new",
    kind: "new",
    label: "New Orchestrator",
    detail: "Opens prefilled; you press Start",
    badge: "Default",
  },
  {
    id: "c1",
    kind: "chat",
    label: "Fix the billing page copy",
    detail: "Chat · Claude · this machine",
  },
  {
    id: "p2",
    kind: "project",
    label: "Send annotations to an agent you pick",
    detail: "Orchestrator · Design",
  },
  {
    id: "c2",
    kind: "chat",
    label: "Why does the rail flicker on resize?",
    detail: "Chat · Codex · cloud",
  },
];

/**
 * A /snap page with the overlay in Annotate mode and one Pin mark. The host
 * functions read `window.__listImpl`, `__searchImpl` and `__submitImpl`, so a
 * test can change them; `window.__sent` records every onSubmit call's
 * arguments.
 */
async function openTargetMenuPage({
  withList = true,
  withSearch = false,
  fakePip = false,
  viewport = { width: 1280, height: 800 },
} = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err));
  await page.addInitScript(() => {
    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttachShadow.call(this, init);
      if (this.tagName?.toLowerCase() === "design-kit-annotator") {
        window.__testShadowRoot = sr;
      }
      return sr;
    };
  });
  await page.goto(`${appServer.url}/snap`);
  await page.evaluate(
    ({ withList, withSearch, feed, fakePip }) => {
      if (fakePip) {
        // A popped-out window stand-in: a same-origin iframe's window.
        // Replaces the browser's own API (a getter), whose real window a
        // test cannot press into.
        Object.defineProperty(window, "documentPictureInPicture", {
          configurable: true,
          value: {
            requestWindow: async () => {
              const frame = document.createElement("iframe");
              frame.id = "fake-pip";
              frame.style.cssText =
                "position:fixed;left:0;top:0;width:600px;height:500px;border:0";
              frame.srcdoc =
                "<!doctype html><html><head></head><body></body></html>";
              const loaded = new Promise((resolve) =>
                frame.addEventListener("load", resolve, { once: true }),
              );
              document.documentElement.appendChild(frame);
              await loaded;
              return frame.contentWindow;
            },
          },
        });
      }
      window.__sent = [];
      window.__feed = feed;
      window.__listCalls = 0;
      window.__listImpl = async () => window.__feed;
      window.__submitImpl = async () => ({ message: "Sent" });
      window.__states = [];
      window.__ctrl = window.__designKitAnnotate.mountAnnotator({
        initialMode: "annotate",
        initialTool: "pin",
        storageKey: false,
        snapshotTimeoutMs: 0,
        onStateChange: (state) => window.__states.push(state),
        onSubmit: (...args) => {
          window.__sent.push(args);
          return window.__submitImpl(...args);
        },
        ...(withList
          ? {
              listTargets: () => {
                window.__listCalls += 1;
                return window.__listImpl();
              },
            }
          : {}),
        ...(withSearch
          ? { searchTargets: (q, opts) => window.__searchImpl(q, opts) }
          : {}),
      });
    },
    { withList, withSearch, feed: FEED_TARGETS, fakePip },
  );
  await page.mouse.click(120, 300);
  await page.waitForFunction(() => window.__ctrl.getItems().length === 1);
  await page.keyboard.press("Escape"); // closes the note, keeps Annotate
  const shadowEval = (fn, arg) =>
    page.evaluate(
      ({ src, arg }) =>
        // eslint-disable-next-line no-new-func
        new Function("sr", "arg", `return (${src})(sr, arg);`)(
          window.__testShadowRoot,
          arg,
        ),
      { src: fn.toString(), arg },
    );
  const menu = {
    rows: () =>
      shadowEval((sr) =>
        Array.from(sr.querySelectorAll(".dk-menu-item")).map((r) => ({
          id: r.getAttribute("data-target-id"),
          kind: r.getAttribute("data-kind"),
          icon: r.querySelector(".dk-menu-icon")?.getAttribute("data-icon"),
          svgPaths: r.querySelectorAll("svg path, svg rect").length,
          active: r.getAttribute("data-active") === "true",
        })),
      ),
    notes: () =>
      shadowEval((sr) =>
        Array.from(sr.querySelectorAll(".dk-menu-note")).map((n) => ({
          note: n.getAttribute("data-note"),
          text: n.textContent,
        })),
      ),
    isOpen: () =>
      shadowEval((sr) => {
        const m = sr.querySelector(".dk-menu");
        return Boolean(m && !m.hidden);
      }),
    async toggle() {
      const r = await page.evaluate(() =>
        window.__ctrl.getControlRect("send-target"),
      );
      await page.mouse.click(r.centerX, r.centerY);
    },
    async clickRow(id) {
      const box = await shadowEval((sr, rowId) => {
        const el = sr.querySelector(`.dk-menu-item[data-target-id="${rowId}"]`);
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, id);
      await page.mouse.click(box.x, box.y);
    },
  };
  return { context, page, pageErrors, shadowEval, menu };
}

test("Target menu: ▾ lists New first then the host's order with kind icons, and picking a chat sends to it once", async () => {
  const { context, page, pageErrors, shadowEval, menu } =
    await openTargetMenuPage();
  try {
    const chev = await shadowEval((sr) => {
      const b = sr.querySelector(".dk-btn-chev");
      return {
        label: b.getAttribute("aria-label"),
        popup: b.getAttribute("aria-haspopup"),
        sibling: b.previousElementSibling?.classList.contains("dk-btn-send"),
      };
    });
    assert.deepEqual(chev, {
      label: "Choose where to send",
      popup: "menu",
      sibling: true,
    });
    // The ▾ reads after Send to Fix, on the same row.
    const [sendRect, chevRect] = await page.evaluate(() => [
      window.__ctrl.getControlRect("send-fix"),
      window.__ctrl.getControlRect("send-target"),
    ]);
    assert.ok(
      chevRect.x >= sendRect.x + sendRect.width - 1 &&
        Math.abs(chevRect.centerY - sendRect.centerY) < 1,
      `▾ follows Send to Fix: ${JSON.stringify({ sendRect, chevRect })}`,
    );

    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    assert.equal(await menu.isOpen(), true);
    const rows = await menu.rows();
    assert.deepEqual(
      rows.map((r) => r.id),
      ["new", "p1", "c1", "p2", "c2"],
    );
    // Each row's leading icon by kind: a dot, lucide Network, lucide MessageSquare.
    assert.deepEqual(
      rows.map((r) => [r.kind, r.icon, r.svgPaths]),
      [
        ["new", "dot", 0],
        ["project", "network", 5],
        ["chat", "message-square", 1],
        ["project", "network", 5],
        ["chat", "message-square", 1],
      ],
    );
    const head = await shadowEval((sr) => ({
      title: sr.querySelector(".dk-menu-title").textContent,
      focused: sr.activeElement?.className,
    }));
    assert.deepEqual(head, {
      title: "Send 1 mark to",
      focused: "dk-menu-filter",
    });
    const state = await page.evaluate(() => window.__ctrl.getState());
    assert.equal(state.menuOpen, true);
    assert.deepEqual(
      state.targets.map((t) => t.id),
      ["new", "p1", "c1", "p2", "c2"],
    );

    await menu.clickRow("c2");
    await page.waitForFunction(() => window.__ctrl.getItems().length === 0);
    const sent = await page.evaluate(() => window.__sent);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].length, 2);
    assert.deepEqual(sent[0][1], {
      target: {
        id: "c2",
        kind: "chat",
        label: "Why does the rail flicker on resize?",
        detail: "Chat · Codex · cloud",
      },
    });
    assert.equal(sent[0][0].items.length, 1);
    assert.equal(await menu.isOpen(), false);
    assert.equal(
      await page.evaluate(() => window.__ctrl.getToastText()),
      "Sent",
    );
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().canUndo),
      false,
      "a successful send clears history",
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("Target menu: the filter narrows by label or detail, keeps New, and says when nothing matches", async () => {
  const { context, page, menu } = await openTargetMenuPage();
  try {
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await page.keyboard.type("BILLING");
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c1"],
      "label match, case-insensitive",
    );
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("codex");
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c2"],
      "detail match",
    );
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("billing v2");
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new"],
    );
    assert.deepEqual(await menu.notes(), [
      { note: "no-match", text: "No chats or projects match “billing v2”" },
    ]);
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().mode),
      "annotate",
      "typing in the filter does not change the overlay",
    );
  } finally {
    await context.close();
  }
});

test("Target menu: searchTargets is debounced, merges after local matches without duplicates, and drops an older answer", async () => {
  const { context, page, menu } = await openTargetMenuPage({
    withSearch: true,
  });
  try {
    await page.evaluate(() => {
      window.__searches = [];
      window.__searchImpl = (query, { signal }) =>
        new Promise((resolve, reject) => {
          window.__searches.push({ query, signal, resolve, reject });
        });
    });
    // Pause the fake clock: after a bare install() it keeps ticking with real
    // time, so the 250 ms debounce expires during the test's own round trips
    // and "nothing asked for yet at 249 ms" cannot hold.
    await page.clock.install({ time: 1000 });
    await page.clock.pauseAt(1000);
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    const queries = () =>
      page.evaluate(() => window.__searches.map((s) => s.query));

    // "bi" rests 250 ms and is asked for; it stays slow.
    await page.keyboard.type("bi");
    await page.clock.runFor(249);
    assert.deepEqual(await queries(), []);
    await page.clock.runFor(1);
    assert.deepEqual(await queries(), ["bi"]);
    assert.deepEqual(await menu.notes(), [
      { note: "searching", text: "Searching…" },
    ]);

    // "ll" typed quickly: one request for "bill", and "bi"'s is aborted.
    await page.keyboard.type("ll");
    assert.equal(
      await page.evaluate(() => window.__searches[0].signal.aborted),
      true,
    );
    // Local matches show at once.
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c1"],
    );
    await page.clock.runFor(250);
    assert.deepEqual(await queries(), ["bi", "bill"]);

    await page.evaluate(() =>
      window.__searches[1].resolve([
        { id: "c1", kind: "chat", label: "Fix the billing page copy" },
        { id: "c9", kind: "chat", label: "Old billing export", detail: "Chat" },
        { id: "p9", kind: "project", label: "Billing v1 cleanup" },
      ]),
    );
    await page.waitForFunction(
      () =>
        window.__testShadowRoot.querySelectorAll(".dk-menu-item").length === 4,
    );
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c1", "c9", "p9"],
    );
    assert.deepEqual(await menu.notes(), []);

    // The late answer for "bi" changes nothing.
    await page.evaluate(() =>
      window.__searches[0].resolve([
        { id: "zz", kind: "chat", label: "bi only" },
      ]),
    );
    await page.evaluate(() => new Promise((r) => queueMicrotask(r)));
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c1", "c9", "p9"],
    );
    assert.deepEqual(await queries(), ["bi", "bill"]);

    // A searched row can be picked.
    await menu.clickRow("c9");
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(
      await page.evaluate(() => window.__sent[0][1].target.id),
      "c9",
    );
  } finally {
    await context.close();
  }
});

test("Negative: a failed search keeps the loaded matches with an error line, and New still sends", async () => {
  const { context, page, menu } = await openTargetMenuPage({
    withSearch: true,
  });
  try {
    await page.evaluate(() => {
      window.__searchImpl = async () => {
        throw new Error("search down");
      };
    });
    await page.clock.install();
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await page.keyboard.type("bill");
    await page.clock.runFor(250);
    await page.waitForFunction(() =>
      window.__testShadowRoot.querySelector('[data-note="search-error"]'),
    );
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new", "c1"],
    );
    assert.deepEqual(await menu.notes(), [
      {
        note: "search-error",
        text: "Couldn't search; showing loaded matches",
      },
    ]);
    await menu.clickRow("new");
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__sent[0][1].target), {
      id: "new",
      kind: "new",
      label: "New Orchestrator",
      detail: "Opens prefilled; you press Start",
      badge: "Default",
    });
  } finally {
    await context.close();
  }
});

test("Negative: without listTargets there is no ▾ and Send to Fix calls onSubmit with the packet alone", async () => {
  const { context, page, shadowEval } = await openTargetMenuPage({
    withList: false,
  });
  try {
    const dom = await shadowEval((sr) => ({
      chev: sr.querySelectorAll(".dk-btn-chev").length,
      split: sr.querySelectorAll(".dk-split").length,
      menu: sr.querySelectorAll(".dk-menu").length,
      sendParent: sr.querySelector(".dk-bar .dk-btn-send").parentElement
        .className,
    }));
    assert.deepEqual(dom, {
      chev: 0,
      split: 0,
      menu: 0,
      sendParent: "dk-bar-primary",
    });
    const state = await page.evaluate(() => window.__ctrl.getState());
    assert.equal("menuOpen" in state, false);
    assert.equal("targets" in state, false);
    assert.equal(
      await page.evaluate(() => typeof window.__ctrl.submitTo),
      "undefined",
    );
    const send = await page.evaluate(() =>
      window.__ctrl.getControlRect("send-fix"),
    );
    await page.mouse.click(send.centerX, send.centerY);
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(await page.evaluate(() => window.__sent[0].length), 1);
  } finally {
    await context.close();
  }
});

test("Send to Fix beside a target menu still calls onSubmit with the packet alone", async () => {
  const { context, page } = await openTargetMenuPage();
  try {
    const send = await page.evaluate(() =>
      window.__ctrl.getControlRect("send-fix"),
    );
    await page.mouse.click(send.centerX, send.centerY);
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(await page.evaluate(() => window.__sent[0].length), 1);
    assert.equal(await page.evaluate(() => window.__listCalls), 0);
  } finally {
    await context.close();
  }
});

test("Negative: a picked target whose onSubmit rejects keeps the marks and history and shows the error", async () => {
  const { context, page, menu } = await openTargetMenuPage();
  try {
    await page.evaluate(() => {
      window.__submitImpl = async () => {
        throw new Error("Settings redesign has an unsent message.");
      };
    });
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await menu.clickRow("p1");
    await page.waitForFunction(
      () => window.__ctrl.getState().toastKind === "error",
    );
    const state = await page.evaluate(() => window.__ctrl.getState());
    assert.equal(state.count, 1);
    assert.equal(state.canUndo, true);
    assert.equal(state.sending, false);
    assert.equal(state.toastText, "Settings redesign has an unsent message.");
    assert.equal(await page.evaluate(() => window.__sent.length), 1);
  } finally {
    await context.close();
  }
});

test("Negative: listTargets rejecting shows Couldn't load your feed, and New still sends", async () => {
  const { context, page, menu } = await openTargetMenuPage();
  try {
    // First open ever fails: a plain New row sends like Send to Fix.
    await page.evaluate(() => {
      window.__listImpl = async () => {
        throw new Error("feed down");
      };
    });
    await menu.toggle();
    await page.waitForFunction(() =>
      window.__testShadowRoot.querySelector('[data-note="error"]'),
    );
    assert.deepEqual(await menu.notes(), [
      { note: "error", text: "Couldn't load your feed" },
    ]);
    assert.deepEqual(
      (await menu.rows()).map((r) => r.kind),
      ["new"],
    );
    await menu.clickRow("");
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(await page.evaluate(() => window.__sent[0].length), 1);

    // After a list has arrived, a failure keeps its New rows.
    await page.mouse.click(200, 300);
    await page.waitForFunction(() => window.__ctrl.getItems().length === 1);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.__listImpl = async () => window.__feed;
    });
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await menu.toggle(); // close
    await page.evaluate(() => {
      window.__listImpl = async () => {
        throw new Error("feed down");
      };
    });
    await menu.toggle();
    await page.waitForFunction(() =>
      window.__testShadowRoot.querySelector('[data-note="error"]'),
    );
    assert.deepEqual(
      (await menu.rows()).map((r) => r.id),
      ["new"],
    );
    await menu.clickRow("new");
    await page.waitForFunction(() => window.__sent.length === 2);
    assert.equal(
      await page.evaluate(() => window.__sent[1][1].target.id),
      "new",
    );
    assert.equal(await page.evaluate(() => window.__listCalls), 3);
  } finally {
    await context.close();
  }
});

test("Target menu keyboard: ↓ ↓ Enter picks the second row, Escape closes only the menu, a press outside closes it without a mark", async () => {
  const { context, page, shadowEval, menu } = await openTargetMenuPage();
  try {
    // Escape closes the menu, not Annotate, and focus returns to ▾.
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await page.keyboard.press("Escape");
    assert.equal(await menu.isOpen(), false);
    const after = await page.evaluate(() => window.__ctrl.getState());
    assert.equal(after.mode, "annotate");
    assert.equal(after.open, true);
    assert.equal(after.menuOpen, false);
    assert.equal(
      await shadowEval((sr) => sr.activeElement?.className),
      "dk-btn-chev",
    );

    // A press on the page closes it and makes no mark.
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().menuOpen);
    await page.mouse.click(300, 200);
    assert.equal(await menu.isOpen(), false);
    assert.equal(await page.evaluate(() => window.__ctrl.getItems().length), 1);

    // ↓ ↓ Enter picks the second row.
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await page.waitForFunction(
      () => window.__testShadowRoot.querySelectorAll(".dk-menu-item").length,
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.deepEqual(
      (await menu.rows()).filter((r) => r.active).map((r) => r.id),
      ["p1"],
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(
      await page.evaluate(() => window.__sent[0][1].target.id),
      "p1",
    );
  } finally {
    await context.close();
  }
});

test("Target menu: Enter twice fast sends once; controller openTargets and submitTo mirror the menu", async () => {
  const { context, page, menu } = await openTargetMenuPage();
  try {
    await page.evaluate(() => {
      window.__submitImpl = () =>
        new Promise((resolve) => {
          window.__releaseSubmit = () => resolve({ message: "Sent" });
        });
    });
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__ctrl.getState().sending);
    assert.equal(await page.evaluate(() => window.__sent.length), 1);
    // While that send is in flight, neither submitTo nor Send to Fix starts
    // another.
    const sentDuringFlight = await page.evaluate(async () => {
      window.__extra = [
        window.__ctrl.submitTo("p2"),
        window.__ctrl.submitTo("c1"),
        window.__ctrl.submitFix(),
      ];
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      return window.__sent.length;
    });
    assert.equal(sentDuringFlight, 1);
    assert.equal(await page.evaluate(() => window.__sent.length), 1);
    await page.evaluate(() => window.__releaseSubmit());
    await page.waitForFunction(() => !window.__ctrl.getState().sending);
    assert.equal(await page.evaluate(() => window.__sent.length), 1);
    assert.deepEqual(await page.evaluate(() => Promise.all(window.__extra)), [
      null,
      null,
      null,
    ]);

    // A popped-out toolbar's mirror: list, then send by id.
    await page.mouse.click(200, 300);
    await page.waitForFunction(() => window.__ctrl.getItems().length === 1);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.__submitImpl = async () => ({ message: "Sent" });
    });
    const listed = await page.evaluate(() => window.__ctrl.openTargets());
    assert.equal(listed.length, 5);
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().menuOpen),
      true,
    );
    await page.evaluate(() => window.__ctrl.submitTo("p2"));
    const last = await page.evaluate(() => window.__sent.at(-1)[1].target.id);
    assert.equal(last, "p2");
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().menuOpen),
      false,
    );
    await assert.rejects(
      page.evaluate(() => window.__ctrl.submitTo("nope")),
      /No target with id/,
    );
  } finally {
    await context.close();
  }
});

test("Target menu: a refused pick publishes its error last, so a popped-out toolbar can say why (#28970)", async () => {
  const { context, page } = await openTargetMenuPage();
  try {
    const refusal =
      "Settings redesign has an unsent message. Send or clear it, then Send to Fix again. Your marks are still here.";
    await page.evaluate((message) => {
      window.__submitImpl = async () => {
        throw new Error(message);
      };
    }, refusal);
    await page.evaluate(() => window.__ctrl.openTargets());
    await page.evaluate(() => {
      window.__states.length = 0;
    });
    await assert.rejects(
      page.evaluate(() => window.__ctrl.submitTo("p2")),
      /unsent message/,
    );
    const published = await page.evaluate(() =>
      window.__states.map((state) => ({
        sending: state.sending,
        toastKind: state.toastKind,
        toastText: state.toastText,
      })),
    );
    // The send's own toast goes out with it, and the refusal is the last word.
    assert.ok(
      published.some((state) => state.sending && state.toastKind === "pending"),
      JSON.stringify(published),
    );
    assert.deepEqual(published.at(-1), {
      sending: false,
      toastKind: "error",
      toastText: refusal,
    });
    assert.equal(await page.evaluate(() => window.__ctrl.getItems().length), 1);
  } finally {
    await context.close();
  }
});

test("Target menu: a list answer from an earlier open never replaces a later one", async () => {
  const { context, page } = await openTargetMenuPage();
  try {
    await page.evaluate(() => {
      window.__pendingLists = [];
      window.__listImpl = () =>
        new Promise((resolve) => window.__pendingLists.push(resolve));
    });
    await page.evaluate(() => {
      void window.__ctrl.openTargets();
    });
    await page.evaluate(() => window.__ctrl.closeTargets());
    const second = page.evaluate(() => window.__ctrl.openTargets());
    await page.waitForFunction(() => window.__pendingLists.length === 2);
    await page.evaluate(() =>
      window.__pendingLists[1]([
        { id: "fresh", kind: "chat", label: "Fresh list" },
      ]),
    );
    await second;
    await page.evaluate(() =>
      window.__pendingLists[0]([
        { id: "stale", kind: "chat", label: "Stale list" },
      ]),
    );
    assert.deepEqual(
      await page.evaluate(() => window.__ctrl.getState().targets),
      [{ id: "fresh", kind: "chat", label: "Fresh list" }],
    );
    assert.deepEqual(
      await page.evaluate(() =>
        Array.from(
          window.__testShadowRoot.querySelectorAll(".dk-menu-item"),
        ).map((r) => r.getAttribute("data-target-id")),
      ),
      ["fresh"],
    );
  } finally {
    await context.close();
  }
});

test("Target menu: popping the toolbar out while the menu is open, a press in the popped-out window outside the menu closes it", async () => {
  const { context, page, menu, pageErrors } = await openTargetMenuPage({
    fakePip: true,
  });
  try {
    await page.evaluate(() => window.__ctrl.setMode("browse"));
    await menu.toggle();
    await page.waitForFunction(() => window.__ctrl.getState().targets);
    // Pop out by keyboard, so no press closes the menu on the way.
    await page.evaluate(() =>
      window.__testShadowRoot.querySelector(".dk-btn-popout").focus(),
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const d = document.getElementById("fake-pip")?.contentDocument;
      return Boolean(d?.querySelector(".dk-pip-dock .dk-menu"));
    });
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().menuOpen),
      true,
    );
    const outside = await page.evaluate(() => {
      const d = document.getElementById("fake-pip").contentDocument;
      const dock = d.querySelector(".dk-pip-dock").getBoundingClientRect();
      // Below everything the dock holds, still inside the frame.
      return { x: 300, y: Math.min(490, Math.ceil(dock.bottom) + 8) };
    });
    await page.mouse.click(outside.x, outside.y);
    assert.equal(
      await page.evaluate(() => window.__ctrl.getState().menuOpen),
      false,
    );
  } finally {
    await context.close();
  }
});
