/**
 * #30155: a plan canvas in real browsers, with each page's frame a sandboxed
 * `srcdoc` with the bridge, as the hosts draw them:
 *
 * - every frame is mounted, drawn and in the accessibility tree;
 * - a click on a `data-kit-set` button in a page changes its state on the
 *   first click, however the pointer came there (moved over the page, jumped
 *   straight onto the button, or resting there as the canvas opened), and
 *   typing in its field works;
 * - a page's box is one tab stop named by its title, and the next Tab enters
 *   its frame;
 * - the bridge renames `aria-modal` inside a kit figure, which WebKit would
 *   otherwise search again for every object an accessibility client reads.
 *
 * Chromium and WebKit. Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-ax-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const ENTRY = `
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};
import { injectPlanBridge } from ${JSON.stringify(join(root, "canvas/src/index.ts"))};

function Host({ config }) {
  const view = usePlanCanvasView();
  window.__view = view;
  // Runs once the view is on screen, where a test may read a page's place.
  useLayoutEffect(() => {
    window.__drawn = view.view;
  }, [view.view]);
  // No \`html\`: every page in the window is a live frame, as hosts draw
  // them today.
  const pages = config.pages.map(({ source, ...page }) => ({
    ...page,
    render: (frame) => (
      <iframe
        ref={frame.ref}
        title={page.title}
        data-testid={"frame-" + page.key}
        srcDoc={injectPlanBridge(source)}
        sandbox="allow-scripts"
        style={{ ...frame.style, ...frame.reveal }}
        onLoad={frame.onLoad}
      />
    ),
  }));
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas pages={pages} view={view} fallbackMs={2000} />
    </div>
  );
}

window.__mount = (config) => {
  createRoot(document.getElementById("app")).render(<Host config={config} />);
};
`;

let pageUrl;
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
  const file = join(scratch, "index.html");
  writeFileSync(
    file,
    `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`,
  );
  pageUrl = pathToFileURL(file).href;
});

/** A design: a kit button with two states, a field, and a kit figure (as
 *  `figure --page` wrote it before #30155) holding a modal dialog. */
const design = (label) => `<!doctype html><html><head><style>
body{margin:0;font:16px sans-serif}
[data-kit-state]{display:none}[data-kit-state].on{display:block}
button,input{font:16px sans-serif;padding:8px;margin:8px}
</style></head><body>
<h1>${label}</h1>
<button type="button" id="open" data-kit-set="demo:open">Open details</button>
<div data-kit-state="demo:closed" class="on" id="closed">Closed</div>
<div data-kit-state="demo:open" id="opened">Open</div>
<input id="field" aria-label="Notes">
<div data-kit-figure-page role="img" aria-label="" style="display:block;width:300px;height:120px;overflow:hidden">
<template shadowrootmode="open"><style>[aria-modal="true"]{border-top:7px solid rgb(1, 2, 3)}</style><div class="cp-page-box" inert>
<div role="dialog" aria-modal="true" aria-labelledby="t"><h2 id="t">Settings</h2></div>
</div></template></div>
<div role="dialog" aria-modal="true" aria-label="Own dialog" id="own" hidden></div>
<script>
document.addEventListener("click", function (event) {
  var trigger = event.target.closest && event.target.closest("[data-kit-set]");
  if (!trigger) return;
  var value = trigger.getAttribute("data-kit-set");
  document.querySelectorAll("[data-kit-state]").forEach(function (state) {
    state.classList.toggle("on", state.getAttribute("data-kit-state") === value);
  });
});
</script></body></html>`;

const PAGES = ["p0", "p1", "p2"].map((key, index) => ({
  key,
  title: `Design ${index}`,
  source: design(key),
  viewport: { width: 360, height: 400 },
  placement: { x: index * 420, y: 0 },
}));

async function mount(page, { pointer } = {}) {
  await page.goto(pageUrl);
  if (pointer) await page.mouse.move(pointer.x, pointer.y);
  await page.evaluate((pages) => window.__mount({ pages }), PAGES);
  await page.waitForSelector('[data-testid="plan-canvas"]');
  await page.evaluate(() =>
    window.__view.update(() => ({ fit: false, scale: 1, x: 0, y: 0 })),
  );
  await page.waitForSelector('[data-testid="plan-canvas"][data-scale="1"]');
  await page.waitForFunction(() => window.__drawn?.fit === false);
  await page.waitForFunction(
    () =>
      document.querySelectorAll(
        '[data-testid="plan-canvas-page"][data-revealed="true"]',
      ).length === 3,
  );
}

/** The keys of the pages whose frames are hidden from assistive technology
 *  (none: hiding them measured no faster once the figures' modals are
 *  renamed). */
const hiddenFrames = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('iframe[aria-hidden="true"]')].map((frame) =>
      frame.dataset.testid.replace("frame-", ""),
    ),
  );

/** Where an element inside a page's frame is drawn, in the window (100%). */
async function pointIn(page, key, selector) {
  const frame = await page.getByTestId(`frame-${key}`).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  });
  const inner = await page
    .frameLocator(`[data-testid="frame-${key}"]`)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
  return { x: frame.x + inner.x, y: frame.y + inner.y };
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: every frame is mounted and none is hidden; a click on a kit button changes its state on the first click however the pointer came there, and typing works (#30155)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await mount(page);
      assert.equal(await page.locator("iframe").count(), 3);
      assert.deepEqual(await hiddenFrames(page), []);
      const opened = (key) =>
        page
          .frameLocator(`[data-testid="frame-${key}"]`)
          .locator("#opened")
          .isVisible();

      // The pointer resting on p0's button as the canvas opens, then a press
      // with no move first.
      const resting = await pointIn(page, "p0", "#open");
      await mount(page, { pointer: resting });
      await page.mouse.down();
      await page.mouse.up();
      assert.equal(await opened("p0"), true);

      // Jumped straight onto p2's button from off the pages: one move.
      const jump = await pointIn(page, "p2", "#open");
      await page.mouse.move(jump.x, 700);
      await page.mouse.click(jump.x, jump.y);
      assert.equal(await opened("p2"), true);

      const button = await pointIn(page, "p1", "#open");
      // From off the pages, as a hand moves a mouse onto one.
      await page.mouse.move(button.x, 700);
      await page.mouse.move(button.x, button.y, { steps: 8 });
      await page.mouse.click(button.x, button.y);
      const p1 = page.frameLocator('[data-testid="frame-p1"]');
      assert.equal(await p1.locator("#opened").isVisible(), true);
      assert.equal(await p1.locator("#closed").isVisible(), false);

      const field = await pointIn(page, "p1", "#field");
      await page.mouse.move(field.x, field.y, { steps: 4 });
      await page.mouse.click(field.x, field.y);
      await page.keyboard.type("hello");
      assert.equal(await p1.locator("#field").inputValue(), "hello");
    } finally {
      await browser.close();
    }
  });

  test(`${name}: a design's box is one tab stop named by its title, the next Tab enters its frame, and the keyboard's ring on it is the same on screen at any zoom (#30155)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await mount(page);
      const box = page.locator('[data-page-key="p2"]');
      assert.equal(await box.getAttribute("role"), "group");
      assert.equal(await box.getAttribute("aria-label"), "Design 2");
      assert.equal(await box.getAttribute("tabindex"), "0");
      await box.focus();
      // Its label's title (a button that fits the page, #30590), its state
      // strip's pills and Reset (the design's two-state group, #30658), then
      // past its toolbar's actions (none here), into the frame. WebKit on
      // macOS, as Safari does, leaves buttons out of Tab; on Linux it does not.
      const focused = () =>
        page.evaluate(() => document.activeElement?.dataset.testid);
      await page.keyboard.press("Tab");
      const titleStop =
        name === "Chromium" ||
        (name === "WebKit" && process.platform !== "darwin");
      const labelStops = [
        "plan-canvas-title",
        "plan-canvas-state",
        "plan-canvas-state",
        "plan-canvas-state-reset",
      ];
      if (titleStop) {
        for (const stop of labelStops) {
          assert.equal(await focused(), stop);
          await page.keyboard.press("Tab");
        }
      }
      assert.equal(
        await page.evaluate(() => document.activeElement?.dataset.testid),
        "frame-p2",
      );

      // Reached by the keyboard, the box shows its ring at the same width on
      // screen whatever the zoom; a mouse press on its label shows none.
      const ring = () =>
        box.evaluate((element) => {
          const style = getComputedStyle(element);
          const scale = Number(
            element.closest('[data-testid="plan-canvas"]').dataset.scale,
          );
          return {
            style: style.outlineStyle,
            onScreen:
              Math.round(parseFloat(style.outlineWidth) * scale * 100) / 100,
          };
        });
      await page.keyboard.press("Shift+Tab");
      if (titleStop)
        for (const stop of [...labelStops].reverse()) {
          assert.equal(await focused(), stop);
          await page.keyboard.press("Shift+Tab");
        }
      assert.equal(await focused(), "plan-canvas-page");
      const atFull = await ring();
      assert.equal(atFull.style, "solid");
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 0.25, x: 0, y: 0 })),
      );
      await page.waitForSelector(
        '[data-testid="plan-canvas"][data-scale="0.25"]',
      );
      assert.deepEqual(await ring(), atFull);
      // Panned down, so the labels above the pages are in the window.
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 0.25, x: 40, y: 80 })),
      );
      await page
        .locator('[data-page-key="p1"] [data-testid="plan-canvas-title"]')
        .click();
      const pressed = page.locator('[data-page-key="p1"]');
      assert.equal(
        await pressed.evaluate(
          (element) => getComputedStyle(element).outlineStyle,
        ),
        "none",
      );
    } finally {
      await browser.close();
    }
  });

  test(`${name}: the bridge renames aria-modal inside a kit figure, which draws the same, and leaves the page's own dialogs (#30155)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await mount(page);
      const dialogs = await page
        .frameLocator('[data-testid="frame-p0"]')
        .locator("body")
        .evaluate(() => {
          const figure = document.querySelector("[data-kit-figure-page]");
          const inFigure = figure.shadowRoot.querySelector('[role="dialog"]');
          const own = document.getElementById("own");
          return {
            figureModal: inFigure.getAttribute("aria-modal"),
            figureKept: inFigure.getAttribute("data-kit-aria-modal"),
            // Its style sheet follows the new name: it draws the same.
            figureBorder: getComputedStyle(inFigure).borderTopWidth,
            own: own.getAttribute("aria-modal"),
          };
        });
      assert.deepEqual(dialogs, {
        figureModal: null,
        figureKept: "true",
        figureBorder: "7px",
        own: "true",
      });
    } finally {
      await browser.close();
    }
  });
}
