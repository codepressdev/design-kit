/**
 * The kit canvas (#30659) in a real browser, built from `canvas/viewer` as
 * it is published:
 *
 * - `design-kit canvas build --kit --out` served as a plain static site:
 *   every screen in its group, the Global State switching each screen that
 *   has that state (and leaving the others on their own), the Components
 *   tab, the width filter and search;
 * - the bar and the controls fit, nothing spilling, at 1280, 1024 (a long
 *   kit name) and 390, Share in view at each;
 * - `design-kit canvas --kit`: a newer kit swaps the changed screen in
 *   place, the view's zoom and pan as they were.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { canvasCommand } from "../../src/canvas/cli.mjs";
import { makeKit } from "../helpers/kit-fixture.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-kit-browser-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));

let browser;
before(async () => {
  await buildViewer({ outdir: viewerDir });
  browser = await chromium.launch();
});
after(() => browser?.close());

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".js": "text/javascript",
  ".css": "text/css",
};

/** The folder served as plain files, as GitHub Pages or a bucket would. */
async function serveStatic(root) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = normalize(
      join(root, path.endsWith("/") ? `${path}index.html` : path),
    );
    if (!file.startsWith(root + sep)) {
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
  // Under a sub-path, as a project's GitHub Pages site is.
  return `http://127.0.0.1:${server.address().port}/site/`;
}

async function buildSite(title) {
  const kit = makeKit(join(scratch, `kit-${title.length}`));
  const root = join(scratch, `root-${title.length}`);
  const code = await canvasCommand(
    ["build", "--kit", kit, "--out", join(root, "site"), "--title", title],
    { out: () => {}, err: () => {}, viewerDir },
  );
  assert.equal(code, 0);
  return serveStatic(root);
}

/**
 * Waits until the card `cardId`'s live frame shows exactly `expected` (its
 * `data-kit-state` wrappers not hidden, joined by commas). The frame is
 * sandboxed (an opaque origin), so it is read from inside.
 */
async function waitShown(page, cardId, expected) {
  const frame = page.locator(
    `[data-testid=canvas-frame][data-key="${cardId}"]`,
  );
  await frame.waitFor({ state: "attached" });
  const content = await (await frame.elementHandle()).contentFrame();
  const shown = () =>
    [...document.querySelectorAll("[data-kit-state]")]
      .filter((each) => !each.hidden)
      .map((each) => each.getAttribute("data-kit-state"))
      .join(",");
  try {
    await content.waitForFunction(
      (expected) =>
        [...document.querySelectorAll("[data-kit-state]")]
          .filter((each) => !each.hidden)
          .map((each) => each.getAttribute("data-kit-state"))
          .join(",") === expected,
      expected,
      { timeout: 10_000 },
    );
  } catch (error) {
    assert.equal(await content.evaluate(shown), expected, String(error));
  }
}

/** Whether anything in the bar or the controls spills out of the window. */
async function overflow(page) {
  return page.evaluate(() => {
    const width = window.innerWidth;
    const out = [];
    if (document.documentElement.scrollWidth > width)
      out.push(`page ${document.documentElement.scrollWidth} > ${width}`);
    for (const el of document.querySelectorAll(
      "[data-testid=canvas-bar] > *, [data-testid=kit-controls]",
    )) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0) continue;
      if (box.left < -0.5 || box.right > width + 0.5)
        out.push(`${el.className || el.tagName}: ${box.left}..${box.right}`);
    }
    return out;
  });
}

test("the static kit site: groups, Global State, Components, widths and search", async () => {
  const url = await buildSite("acme/app");
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.goto(url);
    await page.locator("[data-testid=canvas-frame]").first().waitFor();
    assert.equal(
      await page.locator("[data-testid=kit-title]").textContent(),
      "acme/app",
    );
    assert.match(
      await page.locator("[data-testid=kit-status]").textContent(),
      /^aaaaaaa · 3 screens/,
    );
    // The surface's counts.
    const surface = page.locator("[data-testid=kit-surface] button");
    assert.deepEqual(await surface.allTextContents(), [
      "App Screens (3)",
      "Components (2)",
    ]);
    // The failed capture is said once, above the canvas.
    assert.match(
      await page.locator("[data-testid=kit-gaps]").textContent(),
      /1 capture failed on commit aaaaaaa/,
    );
    // Default: every screen in its main state.
    await waitShown(page, "screens/home@1280", "kitview:default");
    // The Global State: home has Empty, settings does not.
    const states = page.locator("[data-testid=kit-state] button");
    assert.deepEqual(await states.allTextContents(), [
      "Default",
      "Loading",
      "Empty",
      "Error",
    ]);
    await states.filter({ hasText: "Empty" }).click();
    assert.equal(
      await states.filter({ hasText: "Empty" }).getAttribute("aria-pressed"),
      "true",
    );
    await waitShown(page, "screens/home@1280", "kitview:empty");
    await waitShown(page, "screens/home@390", "kitview:empty");
    // Settings has no Empty: filtered to it (Empty still on), it shows its
    // own page.
    await page.locator("[data-testid=kit-search]").fill("settings");
    // (A screen with one state has no state wrappers: nothing to hide.)
    await waitShown(page, "screens/settings@1280", "");
    const settings = await (
      await page
        .locator('[data-testid=canvas-frame][data-key="screens/settings@1280"]')
        .elementHandle()
    ).contentFrame();
    assert.equal(await settings.locator("h1").textContent(), "Settings (1280)");
    await page.locator("[data-testid=kit-search]").fill("");
    await states.filter({ hasText: "Error" }).click();
    await waitShown(page, "screens/home@1280", "kitview:error");
    // Every card's own strip shows the state chosen: its pill scrolled
    // fully into the strip's view (clear of the fade), Reset over no pill.
    await page.waitForFunction(
      () => {
        const strips = [
          ...document.querySelectorAll("[data-testid=plan-canvas-states]"),
        ];
        return (
          strips.length > 0 &&
          strips.every((strip) => {
            const scroll = strip.querySelector(
              "[data-testid=plan-canvas-states-scroll]",
            );
            const pill = strip.querySelector('[aria-pressed="true"]');
            const reset = strip.querySelector(
              "[data-testid=plan-canvas-state-reset]",
            );
            if (!scroll || !pill || !reset) return false;
            const box = scroll.getBoundingClientRect();
            const on = pill.getBoundingClientRect();
            const off = reset.getBoundingClientRect();
            const pills = [...scroll.querySelectorAll("button")].map((each) =>
              each.getBoundingClientRect(),
            );
            return (
              pill.textContent === "error" &&
              on.left >= box.left - 1.5 &&
              on.right <= box.right + 1.5 &&
              pills.every(
                (each) =>
                  each.right <= off.left + 0.5 || each.right > box.right,
              )
            );
          })
        );
      },
      null,
      { timeout: 10_000 },
    );
    await states.filter({ hasText: "Default" }).click();
    await waitShown(page, "screens/home@1280", "kitview:default");

    // Phone widths only.
    await page
      .locator("[data-testid=kit-viewport] button", { hasText: "Phone" })
      .click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-testid=canvas-frame]")].every(
        (frame) => frame.getAttribute("data-key").endsWith("@390"),
      ),
    );
    await page
      .locator("[data-testid=kit-viewport] button", { hasText: "Both" })
      .click();

    // Search.
    await page.locator("[data-testid=kit-search]").fill("settings");
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-testid=canvas-frame]")].every(
        (frame) =>
          frame.getAttribute("data-key").startsWith("screens/settings@"),
      ),
    );
    await page.locator("[data-testid=kit-search]").fill("");

    // Components: one card per component, its stories its states.
    await surface.filter({ hasText: "Components" }).click();
    await page
      .locator(
        '[data-testid=canvas-frame][data-key="components/primitives-button@1280"]',
      )
      .waitFor();
    assert.deepEqual(await states.allTextContents(), [
      "Default",
      "Loading",
      "Empty",
      "Error",
    ]);
    await states.filter({ hasText: "Loading" }).click();
    await waitShown(
      page,
      "components/primitives-button@1280",
      "kitview:loading",
    );
    // A component without that story (one story: no state wrappers)
    // keeps its own.
    await page.locator("[data-testid=kit-search]").fill("rail");
    await waitShown(page, "components/shell-rail@1280", "");
  } finally {
    await page.close();
  }
});

test("the bar and the controls fit at 1280, 1024 with a long name, and 390, Share in view", async () => {
  const url = await buildSite(
    "acme-corporation/the-very-long-monorepo-name-of-the-customer-portal-app",
  );
  for (const [width, height] of [
    [1280, 800],
    [1024, 800],
    [390, 844],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.goto(url);
      await page.locator("[data-testid=canvas-frame]").first().waitFor();
      assert.deepEqual(await overflow(page), [], `at ${width}`);
      const share = page.getByRole("button", { name: /share/i }).first();
      assert.ok(await share.isVisible(), `Share at ${width}`);
      const box = await share.boundingBox();
      assert.ok(
        box.x >= 0 && box.x + box.width <= width,
        `Share in view at ${width}`,
      );
      // The state pills are reachable: the first and the last in view or
      // scrolled to inside their rail, never past the window.
      const last = page.locator("[data-testid=kit-state] button").last();
      await last.scrollIntoViewIfNeeded();
      const lastBox = await last.boundingBox();
      assert.ok(
        lastBox.x + lastBox.width <= width + 0.5,
        `Error pill at ${width}`,
      );
      assert.deepEqual(await overflow(page), [], `at ${width}, scrolled`);
      if (process.env.DESIGN_KIT_DEMO_DIR)
        await page.screenshot({
          path: join(
            process.env.DESIGN_KIT_DEMO_DIR,
            `kit-canvas-${width}.png`,
          ),
        });
    } finally {
      await page.close();
    }
  }
});

test("canvas --kit: a newer kit swaps the changed screen in place, zoom and pan kept", async () => {
  const kit = makeKit(join(scratch, "live-kit"));
  let server;
  let source;
  await canvasCommand(["--kit", kit, "--port", "0"], {
    out: () => {},
    err: () => {},
    viewerDir,
    waitForExit: false,
    kitWatch: () => ({ close() {}, on() {} }),
    env: { TMPDIR: scratch },
    onServer: (s, k) => {
      server = s;
      source = k;
    },
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.goto(server.url);
    await page
      .locator('[data-testid=canvas-frame][data-key="screens/home@1280"]')
      .waitFor();
    await page.locator("[data-testid=canvas-zoom-in]").click();
    await page.locator("[data-testid=canvas-zoom-in]").click();
    const zoom = await page
      .locator("[data-testid=canvas-zoom-level]")
      .textContent();
    // Pan and zoom, to 2 decimals: the canvas nudges its scale by a hair
    // and settles back after a change, which is not a reset.
    const transform = () =>
      page.evaluate(() => {
        const text =
          document.querySelector(".cpc-layer")?.style.transform ?? "";
        return (text.match(/-?\d+(\.\d+)?/g) ?? [])
          .map((n) => Number(n).toFixed(2))
          .join(" ");
      });
    const before = await transform();

    writeFileSync(
      join(kit, "html", "route--home@1280.html"),
      '<main data-kit-slot="main" class="screen"><h1 class="title">Home, redesigned</h1></main>',
    );
    const routes = JSON.parse(readFileSync(join(kit, "routes.json"), "utf8"));
    routes.find((row) => row.id === "route:home@1280").bytes = 99;
    writeFileSync(join(kit, "routes.json"), JSON.stringify(routes));
    writeFileSync(
      join(kit, "manifest.json"),
      readFileSync(join(kit, "manifest.json"), "utf8").replace(
        "a".repeat(40),
        "b".repeat(40),
      ),
    );
    assert.equal(source.reload(), true);

    await page.waitForFunction(() =>
      /^bbbbbbb/.test(
        document.querySelector("[data-testid=kit-status]")?.textContent ?? "",
      ),
    );
    const frame = await page
      .locator('[data-testid=canvas-frame][data-key="screens/home@1280"]')
      .elementHandle();
    await (await frame.contentFrame()).waitForSelector("text=Home, redesigned");
    assert.equal(
      await page.locator("[data-testid=canvas-zoom-level]").textContent(),
      zoom,
    );
    assert.equal(await transform(), before);
  } finally {
    await page.close();
    source?.close();
    await server?.close();
  }
});
