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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";

import { canvasCommand } from "../../src/canvas/cli.mjs";
import { checkFraming } from "../../src/canvas/framing.mjs";
import { runtimeAsset } from "../../src/canvas/runtime.mjs";
import { ENGINES, scratch, seen, stage } from "../helpers/twin-stage.mjs";
import {
  buildViewerOnce,
  PAGE_WAIT_MS,
  reach,
  served,
  viewerDir,
} from "../helpers/viewer-stage.mjs";

// One suite, whose clean-up comes before the browsers are closed.
describe("the canvas's artifact adapters", () => {
  /** The export's run, beside the tests before its own, which has its result. */
  let exported;
  buildViewerOnce(() => {
    exported = runExport();
    exported.catch(() => {});
  });
  // Its own test may not run: nothing may open a browser after the clean-up.
  after(() => exported?.catch(() => {}));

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
    mkdirSync(dir);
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

  /**
   * Runs `use(page, refused)` on a page of its own in which only `allowed`
   * origins (and the page's own file:// or data:) can be reached; what else was
   * asked for is in `refused`. Chromium takes every *.canvas-site for this
   * machine: the sites of the framing test.
   */
  const offline = (engine, allowed, use) =>
    stage(
      engine,
      {
        width: 1600,
        height: 1000,
        alone: true,
        launch:
          engine === chromium
            ? { args: ["--host-resolver-rules=MAP *.canvas-site 127.0.0.1"] }
            : // WebKit draws these pages a third faster with all its threads.
              { env: process.env },
      },
      async (_canvas, page) => {
        page.setDefaultTimeout(PAGE_WAIT_MS);
        const refused = [];
        await page.context().route("**/*", (route) => {
          const url = route.request().url();
          if (
            /^(file|data|blob|about):/.test(url) ||
            allowed.some((origin) => url.startsWith(origin))
          )
            return route.continue();
          refused.push(url);
          return route.abort();
        });
        await use(page, refused);
      },
    );

  /** Reaches for the canvas page under `key`, waits until `selector` is seen in
   *  its one frame, and gives that frame. */
  async function open(page, key, selector) {
    await reach(page, key);
    const frames = await page.$$(
      `iframe[data-testid=canvas-frame][data-key="${key}"]`,
    );
    assert.equal(frames.length, 1, `${frames.length} frames of ${key}`);
    const frame = await frames[0].contentFrame();
    await seen(frame, selector, PAGE_WAIT_MS);
    return frame;
  }

  /** The text of the one element `selector` finds in `frame`. */
  async function textOf(frame, selector) {
    const texts = await frame.$$eval(selector, (found) =>
      found.map((each) => each.textContent),
    );
    assert.equal(texts.length, 1, `${texts.length} of ${selector}`);
    return texts[0];
  }

  /** Asserts the counter, the typed list, both cards and the diagram. */
  async function assertAdapters(page) {
    const counter = await open(page, "counter.jsx", "#count");
    assert.equal(await textOf(counter, "#count"), "0");
    // Tailwind's classes took effect, and both lucide icons are drawn.
    assert.notEqual(
      await counter.evaluate(
        () => getComputedStyle(document.querySelector("#add")).backgroundColor,
      ),
      "rgba(0, 0, 0, 0)",
    );
    assert.equal(
      await counter.evaluate(
        () => document.querySelectorAll("svg.lucide").length,
      ),
      2,
    );
    await counter.click("#add");
    await counter.click("#add");
    assert.equal(await textOf(counter, "#count"), "2");

    const typed = await open(page, "typed.tsx", "#typed");
    assert.equal(await textOf(typed, "#typed"), "AlphaBeta");

    const unsupported = "[data-cpc-card=unsupported-import]";
    assert.match(
      await textOf(
        await open(page, "needs-lodash.jsx", unsupported),
        `${unsupported} [data-cpc-card-title]`,
      ),
      /^Unsupported import: lodash$/,
    );

    const syntax = "[data-cpc-card=syntax-error]";
    assert.match(
      await textOf(
        await open(page, "broken.jsx", syntax),
        `${syntax} [data-cpc-card-title]`,
      ),
      /^Syntax error on line 4/,
    );

    const diagram = "#root[data-cpc-rendered=mermaid] svg";
    assert.match(
      await textOf(await open(page, "flow.mmd", diagram), diagram),
      /Agent writes file/,
    );
  }

  /** Builds the adapters' folder into one file and opens it from file://. */
  async function runExport() {
    const out = join(scratch, "export-out", "canvas.html");
    await canvasCommand(["build", adapterFolder("export"), "--out", out], {
      out: () => {},
      err: () => {},
      viewerDir,
      frameCheck: async () => ({ frame: "unknown" }),
    });
    assert.equal(existsSync(out), true);
    // Each runtime is in the file once.
    const html = readFileSync(out, "utf8");
    for (const name of ["jsx", "mermaid"])
      assert.equal(html.split(`"${name}":"`).length, 2, name);
    await offline(chromium, [], async (page, refused) => {
      await page.goto(pathToFileURL(out).href);
      await assertAdapters(page);
      assert.deepEqual(refused, []);
    });
  }

  for (const [name, engine] of ENGINES)
    test(
      `${name}: JSX, TSX and Mermaid pages run offline; an unbundled import and a syntax error are cards`,
      // slow-test-ok: a real browser parses the bundled runtimes (React, recharts, Mermaid)
      { timeout: 30_000 },
      () =>
        served(adapterFolder(`live-${name}`), (server) =>
          offline(engine, [server.url], async (page, refused) => {
            await page.goto(server.url);
            await assertAdapters(page);
            assert.deepEqual(refused, []);
          }),
        ),
    );

  test(
    "+ Add → Paste code saves pasted JSX as a file, and its page appears",
    // slow-test-ok: draws in a real browser
    { timeout: 30_000 },
    async () => {
      const dir = join(scratch, "paste");
      mkdirSync(dir);
      writeFileSync(
        join(dir, "start.html"),
        "<title>Start</title><p>start</p>",
      );
      await served(dir, (server) =>
        offline(chromium, [server.url], async (page) => {
          await page.goto(server.url);
          await page.getByTestId("canvas-add").click();
          await page.getByTestId("canvas-add-tab-paste").click();
          const code = page.getByTestId("canvas-add-code");
          await code.fill(
            'export default function PastedHello() {\n  return <p id="hello" className="p-4 text-lg">Hello from paste</p>;\n}\n',
          );
          assert.match(
            await page.getByTestId("canvas-add-code-kind").textContent(),
            /React component \(JSX\) · saves as pasted-hello\.jsx/,
          );
          // The pasted code outlives a switch to the other tab and back.
          await page.getByTestId("canvas-add-tab-files").click();
          await page.getByTestId("canvas-add-tab-paste").click();
          assert.match(await code.inputValue(), /Hello from paste/);
          await page.getByTestId("canvas-add-code-save").click();
          await page
            .getByTestId("canvas-add-panel")
            .waitFor({ state: "detached" });
          assert.match(
            readFileSync(join(dir, "pasted-hello.jsx"), "utf8"),
            /Hello from paste/,
          );
          assert.equal(
            await page
              .frameLocator(
                'iframe[data-testid=canvas-frame][data-key="pasted-hello.jsx"]',
              )
              .locator("#hello")
              .textContent(),
            "Hello from paste",
          );
        }),
      );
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
    after(() => {
      server.close();
      server.closeAllConnections();
    });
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
    // slow-test-ok: draws in a real browser
    { timeout: 30_000 },
    async () => {
      const denied = await site(
        "denied.canvas-site",
        { "X-Frame-Options": "DENY" },
        "<p>never shown</p>",
      );
      const embeddable = await site(
        "open.canvas-site",
        {},
        '<h1 id="site">Embeddable site</h1>',
      );
      const dir = join(scratch, "links");
      mkdirSync(dir);
      writeFileSync(join(dir, "denied.url"), `${denied}\n`);
      writeFileSync(join(dir, "open.url"), `${embeddable}\n`);
      // The real check against the two local sites, under public names.
      await served(
        dir,
        (server) =>
          offline(
            chromium,
            [server.url, denied.slice(0, -1), embeddable.slice(0, -1)],
            async (page) => {
              await page.goto(server.url);
              const card = page.locator(
                "[data-testid=canvas-link-card][data-frame=refused]",
              );
              await card.waitFor();
              assert.match(await card.textContent(), /doesn't allow framing/);
              assert.equal(
                await page
                  .frameLocator(
                    'iframe[data-testid=canvas-site-frame][data-key="open.url"]',
                  )
                  .locator("#site")
                  .textContent(),
                "Embeddable site",
              );
              assert.equal(
                await page.locator('iframe[data-key="denied.url"]').count(),
                0,
              );
            },
          ),
        { frameCheck: standInFrameCheck },
      );
    },
  );

  test(
    "canvas build's file runs its JSX and Mermaid pages from file:// offline",
    // slow-test-ok: a real browser parses the inlined runtimes
    { timeout: 30_000 },
    () => exported,
  );
});
