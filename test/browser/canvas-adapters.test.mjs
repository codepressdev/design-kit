/**
 * The canvas's artifact adapters (#29094) in a real browser, with every
 * request off this machine refused, so each page proves it runs offline:
 *
 * - a Claude-style `.jsx` (useState, Tailwind classes, two lucide icons)
 *   renders and counts on click; a typed `.tsx` renders; an unbundled import
 *   is a card naming it; a syntax error is a card with its line, and the
 *   other pages still run; a `.mmd` flowchart is drawn (Chromium and
 *   WebKit, which the Windows job runs too);
 * - + Add → Paste code saves pasted JSX as a file, and its page appears;
 * - a URL page whose site sends `X-Frame-Options: DENY` is a link card, and
 *   one that allows framing is framed;
 * - `design-kit canvas build`'s file runs its JSX and Mermaid pages from
 *   file:// offline.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

import { buildRuntimes, buildViewer } from "../../scripts/build-canvas.mjs";
import { canvasCommand } from "../../src/canvas/cli.mjs";
import { layoutPath, resolveRoots } from "../../src/canvas/discover.mjs";
import { checkFraming } from "../../src/canvas/framing.mjs";
import { runtimeAsset } from "../../src/canvas/runtime.mjs";
import { startCanvasServer } from "../../src/canvas/server.mjs";
import { reachPage } from "../helpers/reach-page.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-adapters-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));

before(async () => {
  await buildViewer({ outdir: viewerDir });
  await buildRuntimes({ outdir: viewerDir });
});

// A shared JSX or Mermaid page holds its runtime inline in one <script>
// (`canvas share`, like `canvas build`), escaping only `</script`. That holds
// while a runtime has no `</script` and no `<!--` followed by `<script`
// before a `-->`: such a pair would put the HTML parser in the script's
// double-escaped state, where its own `</script>` no longer ends it and the
// page after it is swallowed. A runtime update that brings either in fails
// here, not on a shared page.
test("the shipped JSX and Mermaid runtimes can sit inline in one <script>", async () => {
  for (const name of ["jsx", "mermaid"]) {
    const { code } = await runtimeAsset(name, viewerDir);
    assert.doesNotMatch(code, /<\/script/i, `${name} runtime has </script`);
    for (
      let at = code.indexOf("<!--");
      at >= 0;
      at = code.indexOf("<!--", at + 4)
    ) {
      const end = code.indexOf("-->", at + 4);
      const comment = code.slice(at + 4, end < 0 ? code.length : end);
      assert.doesNotMatch(
        comment,
        /<script[\s/>]/i,
        `${name} runtime has <!-- then <script at ${at}`,
      );
    }
  }
});

const COUNTER = `import React, { useState } from "react";
import { Heart, Plus } from "lucide-react";

export default function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="p-8 bg-slate-50">
      <h1 className="flex items-center gap-2 text-2xl font-bold"><Heart className="h-6 w-6 text-rose-500" /> Likes</h1>
      <p id="count" className="mt-4 text-5xl text-indigo-600">{count}</p>
      <button id="add" onClick={() => setCount(count + 1)} className="mt-6 rounded-lg bg-indigo-600 px-4 py-2 text-white">
        <Plus className="h-4 w-4" /> Add one
      </button>
    </div>
  );
}
`;

const TYPED = `import { useState } from "react";
interface Item { id: number; label: string }
export default function TypedList({ title = "Typed list" }: { title?: string }) {
  const [items] = useState<Item[]>([{ id: 1, label: "Alpha" }, { id: 2, label: "Beta" }]);
  return <ul id="typed">{items.map((item: Item) => <li key={item.id}>{item.label}</li>)}</ul>;
}
`;

function adapterFolder(name) {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "counter.jsx"), COUNTER);
  writeFileSync(join(dir, "typed.tsx"), TYPED);
  writeFileSync(
    join(dir, "needs-lodash.jsx"),
    'import _ from "lodash";\nexport default function Sorted() { return <p>{_.sum([1, 2])}</p>; }\n',
  );
  writeFileSync(
    join(dir, "broken.jsx"),
    'import React from "react";\n\nexport default function Broken() {\n  const total = 1 +;\n  return <p>{total}</p>;\n}\n',
  );
  writeFileSync(
    join(dir, "flow.mmd"),
    "flowchart LR\n  A[Agent writes file] --> B{Canvas}\n  B --> C[Page]\n",
  );
  // Three to a row, so every page is in view at the window's size, where the
  // pointer can reach it: until then it is drawn as its Static Twin.
  const keys = [
    "counter.jsx",
    "typed.tsx",
    "flow.mmd",
    "needs-lodash.jsx",
    "broken.jsx",
  ];
  writeFileSync(
    join(dir, "canvas.json"),
    JSON.stringify({
      version: 1,
      pages: keys.map((key, at) => ({
        key,
        viewport: { width: 1280, height: 800 },
        placement: { x: (at % 3) * 1400, y: Math.floor(at / 3) * 1000 },
      })),
    }),
  );
  return dir;
}

/** A browser context in which only `allowed` origins (and the page's own
 *  file:// or data:) can be reached; what else was asked for is listed. */
async function offlineContext(browser, allowed = []) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
  });
  const refused = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (
      /^(file|data|blob|about):/.test(url) ||
      allowed.some((origin) => url.startsWith(origin))
    )
      return route.continue();
    refused.push(url);
    return route.abort();
  });
  return { context, refused };
}

/** The frame of the canvas page under `key`. */
const frameOf = (page, key) =>
  page.frameLocator(`iframe[data-testid=canvas-frame][data-key="${key}"]`);

/** Waits for the counter, the typed list, both cards and the diagram. */
async function assertAdapters(page) {
  await reachPage(page, "counter.jsx");
  const counter = frameOf(page, "counter.jsx");
  await counter.locator("#count").waitFor({ timeout: 40_000 });
  assert.equal(await counter.locator("#count").textContent(), "0");
  // Tailwind's classes took effect, and both lucide icons are drawn.
  assert.notEqual(
    await counter
      .locator("#add")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(await counter.locator("svg.lucide").count(), 2);
  await counter.locator("#add").click();
  await counter.locator("#add").click();
  assert.equal(await counter.locator("#count").textContent(), "2");

  await reachPage(page, "typed.tsx");
  const typed = frameOf(page, "typed.tsx");
  assert.equal(
    await typed.locator("#typed").textContent({ timeout: 40_000 }),
    "AlphaBeta",
  );

  await reachPage(page, "needs-lodash.jsx");
  const unsupported = frameOf(page, "needs-lodash.jsx").locator(
    "[data-cpc-card=unsupported-import]",
  );
  assert.match(
    await unsupported.locator("[data-cpc-card-title]").textContent({
      timeout: 40_000,
    }),
    /^Unsupported import: lodash$/,
  );

  await reachPage(page, "broken.jsx");
  const syntax = frameOf(page, "broken.jsx").locator(
    "[data-cpc-card=syntax-error]",
  );
  assert.match(
    await syntax.locator("[data-cpc-card-title]").textContent({
      timeout: 40_000,
    }),
    /^Syntax error on line 4/,
  );

  await reachPage(page, "flow.mmd");
  const diagram = frameOf(page, "flow.mmd").locator(
    "#root[data-cpc-rendered=mermaid] svg",
  );
  await diagram.waitFor({ timeout: 40_000 });
  assert.match(await diagram.textContent(), /Agent writes file/);
}

async function serve(dir, options = {}) {
  const { roots, urls } = resolveRoots([dir]);
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir,
    debounceMs: 30,
    frameCheck: async () => ({ frame: "unknown" }),
    ...options,
  });
  after(() => server.close());
  return server;
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(
    `${name}: JSX, TSX and Mermaid pages run offline; an unbundled import and a syntax error are cards`,
    // slow-test-ok: launches a real browser and parses the bundled runtimes (React, recharts, Mermaid)
    { timeout: 60_000 },
    async () => {
      const dir = adapterFolder(`live-${name}`);
      const server = await serve(dir);
      const browser = await engine.launch();
      try {
        const { context, refused } = await offlineContext(browser, [
          server.url,
        ]);
        const page = await context.newPage();
        await page.goto(server.url);
        await assertAdapters(page);
        assert.deepEqual(refused, []);
      } finally {
        await browser.close();
      }
    },
  );
}

test(
  "+ Add → Paste code saves pasted JSX as a file, and its page appears",
  // slow-test-ok: launches a real browser
  { timeout: 60_000 },
  async () => {
    const dir = join(scratch, "paste");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "start.html"), "<title>Start</title><p>start</p>");
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const { context } = await offlineContext(browser, [server.url]);
      const page = await context.newPage();
      await page.goto(server.url);
      await page.getByTestId("canvas-add").click();
      await page.getByTestId("canvas-add-tab-paste").click();
      await page
        .getByTestId("canvas-add-code")
        .fill(
          'export default function PastedHello() {\n  return <p id="hello" className="p-4 text-lg">Hello from paste</p>;\n}\n',
        );
      assert.match(
        await page.getByTestId("canvas-add-code-kind").textContent(),
        /React component \(JSX\) · saves as pasted-hello\.jsx/,
      );
      // The pasted code outlives a switch to the other tab and back.
      await page.getByTestId("canvas-add-tab-files").click();
      await page.getByTestId("canvas-add-tab-paste").click();
      assert.match(
        await page.getByTestId("canvas-add-code").inputValue(),
        /Hello from paste/,
      );
      await page.getByTestId("canvas-add-code-save").click();
      await page.getByTestId("canvas-add-panel").waitFor({ state: "detached" });
      assert.equal(
        readFileSync(join(dir, "pasted-hello.jsx"), "utf8").includes(
          "Hello from paste",
        ),
        true,
      );
      assert.equal(
        await frameOf(page, "pasted-hello.jsx")
          .locator("#hello")
          .textContent({ timeout: 40_000 }),
        "Hello from paste",
      );
    } finally {
      await browser.close();
    }
  },
);

/** A local site answering with `headers`, named as `host`. The canvas's
 *  framing check never asks a private address, so each site is given a
 *  public-looking name: the check's lookup answers a public address and its
 *  connection goes to the local site, and the browser maps the name to this
 *  machine (`--host-resolver-rules`). */
async function site(host, headers, body) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html", ...headers });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => new Promise((resolve) => server.close(resolve)));
  return `http://${host}:${server.address().port}/`;
}

/** The framing check, on a network where every host is public and each
 *  connection reaches the local site on the URL's port. */
const standInFrameCheck = (url) =>
  checkFraming(url, {
    lookup: async () => [{ address: "203.0.113.10", family: 4 }],
    connect: ({ port }) => netConnect(port, "127.0.0.1"),
  });

test(
  "a URL page with X-Frame-Options: DENY is a link card; an embeddable one is framed",
  // slow-test-ok: launches a real browser
  { timeout: 60_000 },
  async () => {
    const denied = await site(
      "denied.canvas-site",
      { "X-Frame-Options": "DENY" },
      "<p>never shown</p>",
    );
    const open = await site(
      "open.canvas-site",
      {},
      '<h1 id="site">Embeddable site</h1>',
    );
    const dir = join(scratch, "links");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "denied.url"), `${denied}\n`);
    writeFileSync(join(dir, "open.url"), `${open}\n`);
    // The real check against the two local sites, under public names.
    const { roots, urls } = resolveRoots([dir]);
    const server = await startCanvasServer({
      roots,
      urls,
      layoutFile: layoutPath(roots),
      port: 0,
      viewerDir,
      debounceMs: 30,
      frameCheck: standInFrameCheck,
    });
    after(() => server.close());
    const browser = await chromium.launch({
      args: ["--host-resolver-rules=MAP *.canvas-site 127.0.0.1"],
    });
    try {
      const { context } = await offlineContext(browser, [
        server.url,
        denied.slice(0, -1),
        open.slice(0, -1),
      ]);
      const page = await context.newPage();
      await page.goto(server.url);
      const card = page.locator(
        "[data-testid=canvas-link-card][data-frame=refused]",
      );
      await card.waitFor({ timeout: 40_000 });
      assert.match(await card.textContent(), /doesn't allow framing/);
      assert.equal(
        await page
          .frameLocator(
            'iframe[data-testid=canvas-site-frame][data-key="open.url"]',
          )
          .locator("#site")
          .textContent({ timeout: 40_000 }),
        "Embeddable site",
      );
      assert.equal(
        await page.locator('iframe[data-key="denied.url"]').count(),
        0,
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "canvas build's file runs its JSX and Mermaid pages from file:// offline",
  // slow-test-ok: launches a real browser and parses the inlined runtimes
  { timeout: 60_000 },
  async () => {
    const dir = adapterFolder("export");
    const out = join(scratch, "export-out", "canvas.html");
    await canvasCommand(["build", dir, "--out", out], {
      out: () => {},
      err: () => {},
      viewerDir,
      frameCheck: async () => ({ frame: "unknown" }),
    });
    assert.equal(existsSync(out), true);
    // Each runtime is in the file once.
    const html = readFileSync(out, "utf8");
    assert.equal(html.split('"jsx":"').length, 2);
    const browser = await chromium.launch();
    try {
      const { context, refused } = await offlineContext(browser);
      const page = await context.newPage();
      await page.goto(pathToFileURL(out).href);
      await assertAdapters(page);
      assert.deepEqual(refused, []);
    } finally {
      await browser.close();
    }
  },
);
