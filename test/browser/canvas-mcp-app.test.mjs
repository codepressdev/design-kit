/**
 * The canvas as an MCP App (`design-kit canvas mcp`, #29095) in a real
 * browser: a stand-in host loads the `ui://design-kit/canvas` resource the
 * way MCP Apps hosts do (an iframe of another origin, sandboxed with
 * `allow-scripts allow-same-origin`, under the spec's default CSP when the
 * resource declares none), and the app does the handshake (`ui/initialize`,
 * then `ui/notifications/initialized` and its size) and shows its pages,
 * each in its own sandboxed frame, in Chromium and WebKit.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { chromium, webkit } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { resolveRoots } from "../../src/canvas/discover.mjs";
import {
  CANVAS_UI_URI,
  CanvasSession,
  UI_EXTENSION,
  UI_MIME,
  createMcpHandler,
} from "../../src/canvas/mcp.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-mcp-app-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));
before(async () => {
  await buildViewer({ outdir: viewerDir });
});

/** MCP Apps' CSP for a resource that declares none (2026-01-26, with the
 *  draft's `object-src 'none'`). */
const DEFAULT_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; object-src 'none'";

/** The host's page: frames the app, answers `ui/initialize`, records what
 *  the app sends. */
const hostPage = (appUrl) => `<!doctype html><html><body>
<iframe id="app" sandbox="allow-scripts allow-same-origin" src="${appUrl}" style="width:1000px;height:200px;border:0"></iframe>
<script>
window.received = [];
const app = document.getElementById("app");
window.addEventListener("message", (event) => {
  if (event.source !== app.contentWindow) return;
  const data = event.data;
  window.received.push(data);
  if (data.method === "ui/initialize")
    app.contentWindow.postMessage({ jsonrpc: "2.0", id: data.id, result: {
      protocolVersion: "2026-01-26", hostInfo: { name: "test host", version: "1" },
      hostCapabilities: {}, hostContext: { displayMode: "inline" } } }, "*");
  if (data.method === "ui/notifications/size-changed")
    app.style.height = data.params.height + "px";
});
</script></body></html>`;

function serve(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      after(() => server.close());
      resolve(server.address().port);
    });
  });
}

/** The resource as a host reads it, after an agent added a page. */
async function appResource() {
  const dir = join(scratch, "artifacts");
  mkdirSync(dir, { recursive: true });
  const session = new CanvasSession({
    root: resolveRoots([dir]).roots[0],
    cwd: dir,
    port: 0,
    viewerDir,
    registry: join(scratch, "registry"),
    startWaitMs: 0,
  });
  after(() => session.close());
  const handler = createMcpHandler({ session });
  const call = async (id, method, params) =>
    (await handler.handle({ jsonrpc: "2.0", id, method, params })).result;
  await call(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME] } } },
  });
  await call(2, "tools/call", {
    name: "canvas_add_page",
    arguments: {
      title: "Signup",
      html: '<!doctype html><title>Signup</title><h1 id="probe">Create your account</h1><script>document.getElementById("probe").dataset.ran = "yes";</script>',
      viewport: { width: 390, height: 844 },
    },
  });
  const read = await call(3, "resources/read", { uri: CANVAS_UI_URI });
  return read.contents[0];
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(
    `${name}: a host shows the canvas App, which does the handshake and shows its pages under the default CSP`,
    // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
    { timeout: 30_000 },
    async () => {
      const resource = await appResource();
      assert.equal(resource.mimeType, UI_MIME);
      const appPort = await serve((_request, response) => {
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": DEFAULT_CSP,
        });
        response.end(resource.text);
      });
      // Another origin than the host's, as hosts require.
      const appUrl = `http://localhost:${appPort}/`;
      const hostPort = await serve((_request, response) => {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(hostPage(appUrl));
      });
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const violations = [];
        page.on("console", (message) => {
          if (/Content Security Policy|Refused to/i.test(message.text()))
            violations.push(message.text());
        });
        await page.goto(`http://127.0.0.1:${hostPort}/`);
        await page.waitForFunction(() =>
          window.received.some(
            (each) => each.method === "ui/notifications/size-changed",
          ),
        );
        const received = await page.evaluate(() => window.received);
        assert.deepEqual(
          received.map((each) => each.method),
          [
            "ui/initialize",
            "ui/notifications/initialized",
            "ui/notifications/size-changed",
          ],
        );
        assert.equal(received[0].params.protocolVersion, "2026-01-26");
        assert.equal(received[2].params.height, 640);
        const app = page.frameLocator("#app");
        const frame = app.frameLocator(
          '[data-testid=canvas-frame][data-key="signup.html"]',
        );
        await frame.locator("#probe[data-ran=yes]").waitFor();
        assert.equal(
          await frame.locator("#probe").textContent(),
          "Create your account",
        );
        assert.equal(
          await app.locator("[data-testid=canvas-add]").count(),
          0,
          "read-only: no + Add",
        );
        assert.equal(
          await app.locator("[data-testid=canvas-share]").count(),
          0,
          "no Share, which the sandbox could not open: the agent shares",
        );
        assert.deepEqual(violations, []);
      } finally {
        await browser.close();
      }
    },
  );
}
