/**
 * The canvas as an MCP App (`design-kit canvas mcp`, #29095) in a real
 * browser: a stand-in host loads the `ui://design-kit/canvas` resource the
 * way MCP Apps hosts do (an iframe of another origin, sandboxed with
 * `allow-scripts allow-same-origin`, under the spec's default CSP when the
 * resource declares none), and the app does the handshake (`ui/initialize`,
 * then `ui/notifications/initialized` and its size) and shows its pages,
 * each in its own sandboxed frame, in Chromium and WebKit.
 *
 * JSX pages (#29296) run there under a CSP with no `'unsafe-eval'`: the
 * export compiles each in Node and puts its code in the page as a script,
 * so a `useState` counter counts, a syntax error and an unbundled import
 * are their cards, and a page whose text holds `</script>` and `<!--`
 * renders with exactly the scripts its page should have.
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

import { buildRuntimes, buildViewer } from "../../scripts/build-canvas.mjs";
import { resolveRoots } from "../../src/canvas/discover.mjs";
import {
  CANVAS_UI_URI,
  CanvasSession,
  UI_EXTENSION,
  UI_MIME,
  createMcpHandler,
} from "../../src/canvas/mcp.mjs";
import { reachPage } from "../helpers/reach-page.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-mcp-app-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));
before(async () => {
  await buildViewer({ outdir: viewerDir });
  await buildRuntimes({ outdir: viewerDir, names: ["jsx"] });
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

/** The strictest policy a host may set that still runs an App: inline
 *  scripts and styles, data: images, and nothing else (no eval). */
const STRICT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

const SIGNUP_PAGE = {
  title: "Signup",
  html: '<!doctype html><title>Signup</title><h1 id="probe">Create your account</h1><script>document.getElementById("probe").dataset.ran = "yes";</script>',
  viewport: { width: 390, height: 844 },
};

/** The JSX pages: a counter, a syntax error, an unbundled import, and a
 *  page whose text and strings hold `</script>` and `<!--`. */
const JSX_PAGES = [
  {
    title: "Counter",
    jsx: `import { useState } from "react";
import { Plus } from "lucide-react";
import { Bar, BarChart } from "recharts";
const DATA = [{ v: 3 }, { v: 5 }, { v: 2 }];
export default function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="p-6">
      <p id="count">{count}</p>
      <button id="add" className="bg-indigo-600 text-white" onClick={() => setCount(count + 1)}>
        <Plus className="h-4 w-4" /> Add one
      </button>
      <BarChart id="chart" width={200} height={80} data={DATA}><Bar dataKey="v" isAnimationActive={false} /></BarChart>
    </div>
  );
}
`,
    viewport: { width: 390, height: 400 },
  },
  {
    title: "Broken",
    jsx: 'import React from "react";\n\nexport default function Broken() {\n  const total = 1 +;\n  return <p>{total}</p>;\n}\n',
    viewport: { width: 390, height: 400 },
  },
  {
    title: "Needs lodash",
    jsx: 'import _ from "lodash";\nexport default function Sorted() { return <p>{_.sum([1, 2])}</p>; }\n',
    viewport: { width: 390, height: 400 },
  },
  {
    title: "Script text",
    jsx: `const NOTE = "<!-- not a comment --> <script>window.injected = 1</script>";
// A comment that says </script> and <!--
const END = \`</script> and <!--\${""}\`;
export default function ScriptText() {
  return (
    <div>
      <p id="text">Ends with {"</script>"} and {"<!--"} opens a comment</p>
      <p id="template">{END}</p>
      <p id="note">{NOTE}</p>
      <p id="pattern">{String(/<\\/script>/i.test("</SCRIPT>"))}</p>
    </div>
  );
}
`,
    viewport: { width: 390, height: 400 },
  },
];

/** The resource as a host reads it, after an agent added `pages`. */
async function appResource(name = "artifacts", pages = [SIGNUP_PAGE]) {
  const dir = join(scratch, name);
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
  let id = 2;
  for (const page of pages) {
    const added = await call(id++, "tools/call", {
      name: "canvas_add_page",
      arguments: page,
    });
    assert.notEqual(added.isError, true, JSON.stringify(added));
  }
  const read = await call(id, "resources/read", { uri: CANVAS_UI_URI });
  return read.contents[0];
}

/** Serves `resource` under `csp` on one origin, and the host page framing
 *  it on another; resolves the host's URL. */
async function hostFor(resource, csp) {
  const appPort = await serve((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
    });
    response.end(resource.text);
  });
  // Another origin than the host's, as hosts require.
  const appUrl = `http://localhost:${appPort}/`;
  const hostPort = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(hostPage(appUrl));
  });
  return `http://127.0.0.1:${hostPort}/`;
}

/** Each message the browser logs about a blocked script, style or eval. */
function cspViolations(page) {
  const violations = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to|unsafe-eval/i.test(message.text()))
      violations.push(message.text());
  });
  return violations;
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
      const resource = await appResource(`artifacts-${name}`);
      assert.equal(resource.mimeType, UI_MIME);
      const hostUrl = await hostFor(resource, DEFAULT_CSP);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const violations = cspViolations(page);
        await page.goto(hostUrl);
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

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(
    `${name}: JSX pages run in the App under a CSP without 'unsafe-eval', and their errors are cards`,
    // slow-test-ok: launches a real browser and parses the inlined JSX runtime in four frames
    { timeout: 60_000 },
    async () => {
      const resource = await appResource(`jsx-${name}`, JSX_PAGES);
      const hostUrl = await hostFor(resource, STRICT_CSP);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const violations = cspViolations(page);
        await page.goto(hostUrl);
        const app = page.frameLocator("#app");
        const frameOf = (key) =>
          app.frameLocator(`[data-testid=canvas-frame][data-key="${key}"]`);

        await reachPage(page, "counter.jsx", app);
        const counter = frameOf("counter.jsx");
        // The page, or the card in its place (an eval the policy refused).
        await counter
          .locator("#count, [data-cpc-card]")
          .first()
          .waitFor({ timeout: 40_000 });
        assert.equal(
          await counter.locator("[data-cpc-card]").count(),
          0,
          await counter.locator("#root").textContent(),
        );
        assert.equal(await counter.locator("#count").textContent(), "0");
        // lucide, Tailwind's browser build and recharts ran too.
        assert.equal(await counter.locator("svg.lucide").count(), 1);
        assert.notEqual(
          await counter
            .locator("#add")
            .evaluate((node) => getComputedStyle(node).backgroundColor),
          "rgba(0, 0, 0, 0)",
        );
        assert.equal(
          await counter.locator(".recharts-bar-rectangle").count(),
          3,
        );
        await counter.locator("#add").click();
        await counter.locator("#add").click();
        assert.equal(await counter.locator("#count").textContent(), "2");

        await reachPage(page, "broken.jsx", app);
        const syntax = frameOf("broken.jsx").locator(
          "[data-cpc-card=syntax-error] [data-cpc-card-title]",
        );
        assert.match(
          await syntax.textContent({ timeout: 40_000 }),
          /^Syntax error on line 4/,
        );
        await reachPage(page, "needs-lodash.jsx", app);
        const unsupported = frameOf("needs-lodash.jsx").locator(
          "[data-cpc-card=unsupported-import] [data-cpc-card-title]",
        );
        assert.equal(
          await unsupported.textContent({ timeout: 40_000 }),
          "Unsupported import: lodash",
        );

        await reachPage(page, "script-text.jsx", app);
        const text = frameOf("script-text.jsx");
        assert.equal(
          await text.locator("#text").textContent({ timeout: 40_000 }),
          "Ends with </script> and <!-- opens a comment",
        );
        assert.equal(
          await text.locator("#note").textContent(),
          "<!-- not a comment --> <script>window.injected = 1</script>",
        );
        assert.equal(
          await text.locator("#template").textContent(),
          "</script> and <!--",
        );
        assert.equal(await text.locator("#pattern").textContent(), "true");
        // The page holds its scripts, none more: the viewer's bridge, its
        // source as JSON, its compiled code and the runtime; no text in it
        // ended one early or made another.
        const scripts = await text
          .locator("#root")
          .evaluate(() =>
            [...document.scripts].map((script) =>
              script.id === "cpc-page-source"
                ? "source"
                : script.hasAttribute("data-cpc-artifact")
                  ? "artifact"
                  : script.hasAttribute("data-codepress-plan-bridge")
                    ? "bridge"
                    : script.getAttribute("data-cpc-runtime"),
            ),
          );
        assert.deepEqual(scripts, ["bridge", "source", "artifact", "jsx"]);
        assert.equal(
          await text.locator("#root").evaluate(() => "injected" in window),
          false,
        );
        assert.deepEqual(violations, []);
      } finally {
        await browser.close();
      }
    },
  );
}
