/**
 * #30018: the local canvas viewer (`design-kit canvas`) with a folder of 30
 * mixed pages (`.html`, `.jsx`, `.mmd`, `.md`), in Chromium, built from
 * `canvas/viewer` as it is published:
 *
 * - at 1280 × 800 no page is a live frame until the pointer rests on one
 *   (#33435; the Baker has at most 7 hidden frames), never more than 6
 *   documents are read at once, the
 *   script-rendered pages (`.jsx`, `.mmd`) are baked into Static Twins, and a
 *   page saved on disk is drawn anew as its twin;
 * - on a phone (390 × 844, touch) at 25% at most 2 pages are live frames,
 *   and no page read is "Tap to load".
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { chromium } from "@playwright/test";

import { gone, scratch, stage, until } from "../helpers/twin-stage.mjs";
import { buildViewerOnce, reach, served } from "../helpers/viewer-stage.mjs";

buildViewerOnce();

const html = (n, words = `Static ${n}`) =>
  `<!doctype html><html><head><title>Static ${n}</title><style>body{margin:0;font:16px sans-serif}h1{padding:16px}</style></head><body><h1 class="probe">${words}</h1><div style="height:400px"></div></body></html>`;
const jsx = (n) =>
  `export default function Card${n}() {\n  return <div className="p-6"><h1 className="text-xl font-bold">Rendered card ${n}</h1></div>;\n}\n`;
const mmd = (n) => `flowchart LR\n  A${n}[Start ${n}] --> B${n}[End ${n}]\n`;
const md = (n) => `# Notes ${n}\n\nSome *notes* for page ${n}.\n`;

/**
 * A folder of `files` (name → text), laid out by canvas.json as phone pages in
 * rows of `across`: 116 canvas px apart, row to row, 29 screen px at 25%.
 */
function folder(name, files, across) {
  const dir = join(scratch, name);
  mkdirSync(dir);
  for (const [file, text] of files) writeFileSync(join(dir, file), text);
  writeFileSync(
    join(dir, "canvas.json"),
    JSON.stringify({
      version: 1,
      pages: files.map(([key], at) => ({
        key,
        viewport: { width: 390, height: 844 },
        placement: {
          x: (at % across) * 460,
          y: Math.floor(at / across) * 960,
        },
      })),
    }),
  );
  return dir;
}

const many = (count, file) => Array.from({ length: count }, (_, n) => file(n));
const htmlName = (n) => `s${String(n).padStart(2, "0")}.html`;

/** 16 HTML pages, 4 JSX, 4 Mermaid and 6 Markdown: 30 in all, the JSX and
 *  Mermaid pages first. */
const mixedFolder = (name) =>
  folder(
    name,
    [
      ...many(4, (n) => [`card${n}.jsx`, jsx(n)]),
      ...many(4, (n) => [`flow${n}.mmd`, mmd(n)]),
      ...many(6, (n) => [`notes${n}.md`, md(n)]),
      ...many(16, (n) => [htmlName(n), html(n)]),
    ],
    6,
  );

const DESKTOP = { width: 1280, height: 800, alone: true };
const PHONE = {
  width: 390,
  height: 844,
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 3,
  alone: true,
};

/** Runs `use(page, url)` on a page of its own, with `dir` served at `url`. */
const viewing = (dir, screen, use) =>
  served(dir, (server) =>
    stage(chromium, screen, (_canvas, page) => use(page, server.url)),
  );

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

/** Waits until the canvas shows `count` pages. */
const pagesShown = (page, count) =>
  until(
    page,
    `${count} pages`,
    (all) =>
      document.querySelectorAll('[data-testid="plan-canvas-page"]').length ===
      all,
    count,
  );

/** Zooms out as far as it goes. */
async function zoomOut(page) {
  const out = page.locator('[data-testid="canvas-zoom-out"]');
  for (let step = 0; step < 8 && !(await out.isDisabled()); step += 1)
    await out.tap();
}

const LOADING = '[data-testid="canvas-page-loading"]';
const LIVE = '[data-testid="canvas-frame"]';

/**
 * Asserts what holds once the canvas has settled: every document was read, at
 * most 6 at once, at most `frames` iframes were there at once, nothing is
 * loading or "Tap to load", and every page in view has its twin. Gives the
 * keys of the pages with any of their box on screen.
 */
async function assertSettled(page, docs, frames) {
  assert.equal(docs.keys.size, 30);
  assert.ok(docs.most <= 6, `${docs.most} documents read at once`);
  const seen = await page.evaluate((loading) => {
    const stage = document
      .querySelector('[data-testid="plan-canvas"]')
      .getBoundingClientRect();
    const inView = [
      ...document.querySelectorAll('[data-testid="plan-canvas-page"]'),
    ].filter((box) => {
      const at = box.getBoundingClientRect();
      return (
        at.right > stage.left &&
        at.left < stage.right &&
        at.bottom > stage.top &&
        at.top < stage.bottom
      );
    });
    const keys = (boxes) =>
      boxes.map((box) => box.dataset.pageKey.split("|")[0]);
    return {
      most: window.__mostFrames,
      tapToLoad: document.querySelectorAll("[data-tap-to-load]").length,
      loading: document.querySelectorAll(loading).length,
      inView: keys(inView),
      noTwin: keys(
        inView.filter(
          (box) => !box.querySelector('[data-testid="plan-canvas-twin"]'),
        ),
      ),
    };
  }, LOADING);
  assert.ok(seen.most <= frames, `${seen.most} iframes at once`);
  assert.equal(seen.tapToLoad, 0, "pages that say Tap to load");
  assert.equal(seen.loading, 0, "pages still loading");
  assert.ok(seen.inView.length > 2, seen.inView.join());
  assert.deepEqual(seen.noTwin, [], "pages in view with no twin");
  return seen.inView;
}

test(
  "1280 × 800: 30 mixed pages hold no live frame until one is reached for, read 6 documents at a time, bake JSX and Mermaid into twins, and redraw a saved page",
  // slow-test-ok: a real browser bakes eight runtime pages (React, Mermaid) one at a time
  { timeout: 30_000 },
  async () => {
    const dir = mixedFolder("desktop");
    await viewing(dir, DESKTOP, async (page, url) => {
      const docs = await watch(page);
      await page.goto(url);
      await pagesShown(page, 30);
      // Every script-rendered page in view is drawn by its script, as a
      // twin baked in the hidden frame.
      await until(
        page,
        "every JSX and Mermaid page to be baked into its twin",
        () => {
          const twin = (key) =>
            document.querySelector(
              `[data-page-key^="${key}|"] [data-testid="plan-canvas-twin"]`,
            )?.shadowRoot;
          return [0, 1, 2, 3].every(
            (n) =>
              twin(`card${n}.jsx`)?.textContent.includes(
                `Rendered card ${n}`,
              ) && twin(`flow${n}.mmd`)?.querySelector("svg"),
          );
        },
        null,
        20_000,
      );
      // The Baker is done, and no page is live: nobody reached for one.
      await gone(page, LIVE, 20_000);
      // The Baker's one hidden frame and six beside it, never more.
      const inView = await assertSettled(page, docs, 7);

      // A twin is drawn at its live size: a JSX page's Tailwind `rem`
      // heading is as big in a twin as in a live frame, so a page does not
      // jump when it goes live or back.
      const twinHeading = await page.evaluate(() => {
        const h1 = document
          .querySelector(
            '[data-page-key^="card0.jsx|"] [data-testid="plan-canvas-twin"]',
          )
          .shadowRoot.querySelector("h1");
        return h1 && getComputedStyle(h1).fontSize;
      });
      assert.ok(twinHeading, "no JSX twin heading");
      // The pointer rests on one page after another: two are live at most.
      for (const key of ["card0.jsx", "card1.jsx", "card2.jsx"]) {
        await reach(page, key);
        const live = await page.locator(LIVE).count();
        assert.ok(live <= 2, `${live} live frames`);
      }
      const liveHeadings = [];
      for (const element of await page.$$(LIVE)) {
        const frame = await element.contentFrame();
        const size = await frame
          ?.evaluate(() => {
            const h1 = document.querySelector("h1");
            return h1 && /Rendered card/.test(h1.textContent ?? "")
              ? getComputedStyle(h1).fontSize
              : null;
          })
          .catch(() => null);
        if (size) liveHeadings.push(size);
      }
      assert.ok(liveHeadings.length > 0, "no live JSX page");
      for (const size of liveHeadings) assert.equal(twinHeading, size);

      // A page saved on disk: its twin draws the new document, whether or
      // not it is live (a live page's twin sits under its frame).
      assert.ok(inView.includes("notes1.md"), inView.join());
      writeFileSync(join(dir, "notes1.md"), "# Saved again\n\nNew words.\n");
      const saved = await until(
        page,
        "the saved page's twin",
        () => {
          const words = document.querySelector(
            '[data-page-key^="notes1.md|"] [data-testid="plan-canvas-twin"]',
          )?.shadowRoot?.textContent;
          return words?.includes("New words.") && words;
        },
        null,
        10_000,
      );
      assert.doesNotMatch(await saved.jsonValue(), /page 1\./);
    });
  },
);

test(
  "390 × 844 on a touch screen at 25%: 30 mixed pages hold at most 2 live frames, and no page read is Tap to load",
  // slow-test-ok: a real browser bakes the runtime pages in view
  { timeout: 30_000 },
  () =>
    viewing(mixedFolder("phone"), PHONE, async (page, url) => {
      const docs = await watch(page);
      await page.goto(url);
      await pagesShown(page, 30);
      await zoomOut(page);
      assert.match(
        await page.locator('[data-testid="canvas-zoom-level"]').innerText(),
        /^\s*25\s*%\s*$/,
      );
      await until(
        page,
        "no page to be loading, and more than two twins",
        (loading) =>
          !document.querySelector(loading) &&
          document.querySelectorAll('[data-testid="plan-canvas-twin"]').length >
            2,
        LOADING,
        15_000,
      );
      // Settled: a page is live, every document is read, and the Baker
      // is done with the pages in view.
      await until(
        page,
        "a live page, and two frames at most",
        (live) =>
          document.querySelector(
            '[data-testid="plan-canvas-page"][data-revealed="true"]',
          ) && document.querySelectorAll(live).length <= 2,
        LIVE,
        20_000,
      );
      await gone(page, LOADING);
      const live = await page.locator(LIVE).count();
      assert.ok(live <= 2, `${live} live frames`);
      // 2 live and the Baker's one hidden frame, never more.
      await assertSettled(page, docs, 3);
    }),
);

test(
  "390 × 844 on a touch screen at 25% with ?node=: the Linked chip is whole (its icon), and no page's ring meets any label, its own or the next row's (#30019)",
  // slow-test-ok: draws an 18-page folder in a real browser
  { timeout: 30_000 },
  () => {
    const dir = folder(
      "labels",
      many(18, (n) => [htmlName(n), html(n, `A long design page title ${n}`)]),
      3,
    );
    return viewing(dir, PHONE, async (page, url) => {
      await page.goto(`${url}?node=s04.html`);
      await pagesShown(page, 18);
      await zoomOut(page);
      await until(page, "the Linked chip", () =>
        Boolean(document.querySelector('[data-part="chip"]')),
      );
      const seen = await page.evaluate(() => {
        const rect = (el) => el.getBoundingClientRect();
        const chip = document.querySelector('[data-part="chip"]');
        // What of the chip its clipping ancestors leave on screen.
        const shown = rect(chip);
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
    });
  },
);
