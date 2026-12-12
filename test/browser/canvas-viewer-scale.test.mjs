/**
 * #30018: the local canvas viewer (`design-kit canvas`) with a folder of 30
 * mixed pages (`.html`, `.jsx`, `.mmd`, `.md`), in Chromium, built from
 * `canvas/viewer` as it is published:
 *
 * - at 1280 × 800 at most 6 pages are live frames (and the Baker's one
 *   hidden frame), never more than 6 documents are read at once, the
 *   script-rendered pages (`.jsx`, `.mmd`) are baked into Static Twins, and a
 *   page saved on disk is drawn anew as its twin;
 * - on a phone (390 × 844, touch) at 25% at most 2 pages are live frames,
 *   and no page read is "Tap to load".
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { buildRuntimes, buildViewer } from "../../scripts/build-canvas.mjs";
import { layoutPath, resolveRoots } from "../../src/canvas/discover.mjs";
import { startCanvasServer } from "../../src/canvas/server.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-scale-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));

before(async () => {
  await buildViewer({ outdir: viewerDir });
  await buildRuntimes({ outdir: viewerDir });
});

const html = (n, words = `Static ${n}`) =>
  `<!doctype html><html><head><title>Static ${n}</title><style>body{margin:0;font:16px sans-serif}h1{padding:16px}</style></head><body><h1 class="probe">${words}</h1><div style="height:400px"></div></body></html>`;
const jsx = (n) =>
  `export default function Card${n}() {\n  return <div className="p-6"><h1 className="text-xl font-bold">Rendered card ${n}</h1></div>;\n}\n`;
const mmd = (n) => `flowchart LR\n  A${n}[Start ${n}] --> B${n}[End ${n}]\n`;
const md = (n) => `# Notes ${n}\n\nSome *notes* for page ${n}.\n`;

/**
 * 16 HTML pages, 4 JSX, 4 Mermaid and 6 Markdown: 30 in all, laid out by
 * canvas.json as phone pages in rows of 6, the JSX and Mermaid pages first.
 */
function mixedFolder(name) {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  const files = [];
  const add = (file, text) => {
    writeFileSync(join(dir, file), text);
    files.push(file);
  };
  for (let n = 0; n < 4; n += 1) add(`card${n}.jsx`, jsx(n));
  for (let n = 0; n < 4; n += 1) add(`flow${n}.mmd`, mmd(n));
  for (let n = 0; n < 6; n += 1) add(`notes${n}.md`, md(n));
  for (let n = 0; n < 16; n += 1)
    add(`s${String(n).padStart(2, "0")}.html`, html(n));
  writeFileSync(
    join(dir, "canvas.json"),
    JSON.stringify({
      version: 1,
      pages: files.map((key, at) => ({
        key,
        viewport: { width: 390, height: 844 },
        placement: { x: (at % 6) * 460, y: Math.floor(at / 6) * 960 },
      })),
    }),
  );
  return dir;
}

/** The keys of the pages with any of their box on screen. */
const pagesInView = (page) =>
  page.evaluate(() => {
    const stage = document
      .querySelector('[data-testid="plan-canvas"]')
      .getBoundingClientRect();
    return [...document.querySelectorAll('[data-testid="plan-canvas-page"]')]
      .filter((box) => {
        const at = box.getBoundingClientRect();
        return (
          at.right > stage.left &&
          at.left < stage.right &&
          at.bottom > stage.top &&
          at.top < stage.bottom
        );
      })
      .map((box) => box.dataset.pageKey.split("|")[0]);
  });

async function serve(dir) {
  const { roots, urls } = resolveRoots([dir]);
  return startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir,
    debounceMs: 30,
    frameCheck: async () => ({ frame: "unknown" }),
  });
}

/** Counts the documents in flight and the most iframes at once. */
async function watch(page) {
  const docs = { inFlight: 0, most: 0, keys: new Set() };
  const isDoc = (request) => request.url().includes("/_canvas/doc?");
  page.on("request", (request) => {
    if (!isDoc(request)) return;
    docs.inFlight += 1;
    docs.most = Math.max(docs.most, docs.inFlight);
    docs.keys.add(new URL(request.url()).searchParams.get("key"));
  });
  const done = (request) => {
    if (isDoc(request)) docs.inFlight -= 1;
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  await page.addInitScript(() => {
    window.__mostFrames = 0;
    const count = () => {
      window.__mostFrames = Math.max(
        window.__mostFrames,
        document.querySelectorAll("iframe").length,
      );
    };
    document.addEventListener("DOMContentLoaded", () =>
      new MutationObserver(count).observe(document.body, {
        childList: true,
        subtree: true,
      }),
    );
  });
  return docs;
}

/** The twin text of the page under `key` ("" when it has none). */
const twinText = (page, key) =>
  page.evaluate(
    (k) =>
      document.querySelector(
        `[data-page-key^="${CSS.escape(k)}|"] [data-testid="plan-canvas-twin"]`,
      )?.shadowRoot?.textContent ?? "",
    key,
  );

test(
  "1280 × 800: 30 mixed pages hold at most 6 live frames, read 6 documents at a time, bake JSX and Mermaid into twins, and redraw a saved page",
  // slow-test-ok: launches a real browser and bakes eight runtime pages (React, Mermaid) one at a time
  { timeout: 30_000 },
  async () => {
    const dir = mixedFolder("desktop");
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      const docs = await watch(page);
      await page.goto(server.url);
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="plan-canvas-page"]')
            .length === 30,
      );
      // Every script-rendered page in view is drawn by its script, as a
      // twin baked in the hidden frame or as a live frame.
      await page.waitForFunction(
        () => {
          // Live (its frame shown over its twin), or a twin of its DOM.
          const drawn = (key, test) => {
            const box = document.querySelector(`[data-page-key^="${key}|"]`);
            if (box?.dataset.revealed === "true") return true;
            const twin = box?.querySelector('[data-testid="plan-canvas-twin"]');
            return test(twin?.shadowRoot);
          };
          const cards = [0, 1, 2, 3].every((n) =>
            drawn(`card${n}.jsx`, (root) =>
              (root?.textContent ?? "").includes(`Rendered card ${n}`),
            ),
          );
          const flows = [0, 1, 2, 3].every((n) =>
            drawn(`flow${n}.mmd`, (root) => !!root?.querySelector("svg")),
          );
          return cards && flows;
        },
        null,
        { timeout: 20_000 },
      );
      // At least one of each kind is drawn as a baked twin, not live.
      const baked = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="plan-canvas-page"]')]
          .filter((box) => box.dataset.revealed !== "true")
          .map((box) => {
            const root = box.querySelector(
              '[data-testid="plan-canvas-twin"]',
            )?.shadowRoot;
            const key = box.dataset.pageKey.split("|")[0];
            if (
              key.endsWith(".jsx") &&
              /Rendered card/.test(root?.textContent ?? "")
            )
              return "jsx";
            if (key.endsWith(".mmd") && root?.querySelector("svg"))
              return "mmd";
            return null;
          })
          .filter(Boolean),
      );
      assert.ok(baked.includes("jsx") && baked.includes("mmd"), baked.join());
      // The Baker is done: what is left are the live frames.
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="canvas-frame"]').length <= 6,
        null,
        { timeout: 20_000 },
      );
      assert.equal(docs.keys.size, 30);
      assert.ok(docs.most <= 6, `${docs.most} documents read at once`);
      const live = await page.locator('[data-testid="canvas-frame"]').count();
      assert.ok(live >= 1 && live <= 6, `${live} live frames`);
      // 6 live and the Baker's one hidden frame, never more.
      const most = await page.evaluate(() => window.__mostFrames);
      assert.ok(most <= 7, `${most} iframes at once`);
      assert.equal(await page.locator("[data-tap-to-load]").count(), 0);
      assert.equal(
        await page.locator('[data-testid="canvas-page-loading"]').count(),
        0,
      );
      // More pages are in view than are live: the rest are twins.
      const inView = await pagesInView(page);
      assert.ok(inView.length > live, `${inView.length} in view, ${live} live`);
      for (const key of inView)
        assert.notEqual(
          await page
            .locator(
              `[data-page-key^="${key}|"] [data-testid="plan-canvas-twin"]`,
            )
            .count(),
          0,
          `${key} has no twin`,
        );

      // A twin is drawn at its live size: a JSX page's Tailwind `rem`
      // heading is as big in a twin as in a live frame, so a page does not
      // jump when it goes live or back.
      const twinHeading = await page.evaluate(() => {
        for (const box of document.querySelectorAll(
          '[data-testid="plan-canvas-page"]',
        )) {
          if (box.dataset.revealed === "true") continue;
          if (!box.dataset.pageKey.split("|")[0].endsWith(".jsx")) continue;
          const h1 = box
            .querySelector('[data-testid="plan-canvas-twin"]')
            ?.shadowRoot?.querySelector("h1");
          if (h1) return getComputedStyle(h1).fontSize;
        }
        return null;
      });
      const liveHeadings = [];
      for (const frame of await page
        .locator('[data-testid="canvas-frame"]')
        .elementHandles()) {
        const inner = await frame.contentFrame();
        const size = await inner
          ?.evaluate(() => {
            const h1 = document.querySelector("h1");
            return h1 && /Rendered card/.test(h1.textContent ?? "")
              ? getComputedStyle(h1).fontSize
              : null;
          })
          .catch(() => null);
        if (size) liveHeadings.push(size);
      }
      assert.ok(twinHeading, "no JSX twin heading");
      assert.ok(liveHeadings.length > 0, "no live JSX page");
      for (const size of liveHeadings) assert.equal(twinHeading, size);

      // A page saved on disk: its twin draws the new document, whether or
      // not it is live (a live page's twin sits under its frame).
      assert.ok(inView.includes("notes1.md"), inView.join());
      writeFileSync(join(dir, "notes1.md"), "# Saved again\n\nNew words.\n");
      await page.waitForFunction(
        () =>
          (
            document.querySelector(
              '[data-page-key^="notes1.md|"] [data-testid="plan-canvas-twin"]',
            )?.shadowRoot?.textContent ?? ""
          ).includes("New words."),
        null,
        { timeout: 10_000 },
      );
      assert.doesNotMatch(await twinText(page, "notes1.md"), /page 1\./);
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "390 × 844 on a touch screen at 25%: 30 mixed pages hold at most 2 live frames, and no page read is Tap to load",
  // slow-test-ok: launches a real browser and bakes the runtime pages in view
  { timeout: 30_000 },
  async () => {
    const dir = mixedFolder("phone");
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      });
      const page = await context.newPage();
      const docs = await watch(page);
      await page.goto(server.url);
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="plan-canvas-page"]')
            .length === 30,
      );
      const out = page.locator('[data-testid="canvas-zoom-out"]');
      for (let step = 0; step < 8 && !(await out.isDisabled()); step += 1)
        await out.tap();
      assert.match(
        await page.locator('[data-testid="canvas-zoom-level"]').innerText(),
        /^\s*25\s*%\s*$/,
      );
      await page.waitForFunction(
        () =>
          !document.querySelector('[data-testid="canvas-page-loading"]') &&
          document.querySelectorAll('[data-testid="plan-canvas-twin"]').length >
            2,
        null,
        { timeout: 15_000 },
      );
      // Settled: a page is live, every document is read, and the Baker
      // is done with the pages in view.
      await page.waitForFunction(
        () =>
          document.querySelector(
            '[data-testid="plan-canvas-page"][data-revealed="true"]',
          ) !== null &&
          document.querySelectorAll('[data-testid="canvas-frame"]').length <= 2,
        null,
        { timeout: 20_000 },
      );
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="canvas-page-loading"]'),
      );
      assert.equal(docs.keys.size, 30);
      const live = await page.locator('[data-testid="canvas-frame"]').count();
      assert.ok(live <= 2, `${live} live frames`);
      assert.equal(await page.locator("[data-tap-to-load]").count(), 0);
      // Every page in view is drawn: a live frame or its twin.
      const inView = await pagesInView(page);
      assert.ok(inView.length > 2, inView.join());
      for (const key of inView)
        assert.notEqual(
          await page
            .locator(
              `[data-page-key^="${key}|"] [data-testid="plan-canvas-twin"]`,
            )
            .count(),
          0,
          `${key} has no twin`,
        );
      assert.ok(docs.most <= 6, `${docs.most} documents read at once`);
      // 2 live and the Baker's one hidden frame, never more.
      const most = await page.evaluate(() => window.__mostFrames);
      assert.ok(most <= 3, `${most} iframes at once`);
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "390 × 844 on a touch screen at 25% with ?node=: the Linked chip is whole (its icon), and no page's ring meets any label, its own or the next row's (#30019)",
  // slow-test-ok: launches a real browser on an 18-page folder
  { timeout: 30_000 },
  async () => {
    const dir = join(scratch, "labels");
    mkdirSync(dir, { recursive: true });
    const files = [];
    for (let n = 0; n < 18; n += 1) {
      const file = `s${String(n).padStart(2, "0")}.html`;
      writeFileSync(join(dir, file), html(n, `A long design page title ${n}`));
      files.push(file);
    }
    // Phone pages 116 canvas px apart, row to row: 29 screen px at 25%.
    writeFileSync(
      join(dir, "canvas.json"),
      JSON.stringify({
        version: 1,
        pages: files.map((key, at) => ({
          key,
          viewport: { width: 390, height: 844 },
          placement: { x: (at % 3) * 460, y: Math.floor(at / 3) * 960 },
        })),
      }),
    );
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      });
      const page = await context.newPage();
      await page.goto(`${server.url}?node=s04.html`);
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="plan-canvas-page"]')
            .length === 18,
      );
      const out = page.locator('[data-testid="canvas-zoom-out"]');
      for (let step = 0; step < 8 && !(await out.isDisabled()); step += 1)
        await out.tap();
      await page.waitForFunction(
        () => !!document.querySelector('[data-part="chip"]'),
      );
      const seen = await page.evaluate(() => {
        const rect = (el) => el.getBoundingClientRect();
        const chip = document.querySelector('[data-part="chip"]');
        // What of the chip its clipping ancestors leave on screen.
        let shown = rect(chip);
        let shownWidth = shown.width;
        for (
          let el = chip.parentElement;
          el && el.dataset.testid !== "plan-canvas-page";
          el = el.parentElement
        ) {
          if (getComputedStyle(el).overflow === "visible") continue;
          const box = rect(el);
          shownWidth = Math.min(
            shownWidth,
            Math.min(shown.right, box.right) - Math.max(shown.left, box.left),
          );
        }
        const ring = rect(document.querySelector('[data-part="ring"]'));
        const meets = (a, b) =>
          Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
          Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
        const labels = [
          ...document.querySelectorAll('[data-testid="plan-canvas-label"]'),
        ];
        return {
          chipWidth: shown.width,
          shownWidth,
          name: chip.textContent,
          tip: chip.getAttribute("title"),
          rings: labels
            .filter((label) => meets(ring, rect(label)))
            .map((label) => label.closest("[data-page-key]").dataset.pageKey),
          labels: labels.length,
        };
      });
      assert.equal(seen.shownWidth, seen.chipWidth);
      // Its word is read out, and its tooltip says what it marks.
      assert.equal(seen.name, "Linked");
      assert.ok(seen.tip);
      // Icon-only on screen, its word is still in the accessibility tree:
      // what a screen reader says for the chip is "Linked".
      const read = await page
        .locator('[data-part="chip"]')
        .first()
        .ariaSnapshot();
      assert.match(read, /\bLinked\b/, read);
      assert.ok(seen.labels >= 6);
      assert.deepEqual(seen.rings, []);
    } finally {
      await browser.close();
      await server.close();
    }
  },
);
