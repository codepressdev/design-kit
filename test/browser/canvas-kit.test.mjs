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
 * - its pages stored in parts: each shared file downloaded once, from a host
 *   that ignores Range or one that sends `Content-Encoding: gzip`; a missing
 *   one is an error on the screens that need it, not a page without its
 *   styles; and a site of complete pages, as earlier versions wrote, opens;
 * - `design-kit canvas --kit`: a newer kit swaps the changed screen in
 *   place, the view's zoom and pan as they were.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { canvasCommand } from "../../src/canvas/cli.mjs";
import { makeKit } from "../helpers/kit-fixture.mjs";
import { makeSharedKit } from "../helpers/shared-kit.mjs";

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

/**
 * The folder served as plain files, as GitHub Pages or a bucket would, with
 * no support for Range: every answer is the whole file. `asked` gets each
 * request's `{ path, range }`; `encoded` sends `.bin` files with
 * `Content-Encoding: gzip`, as a bucket that stores the header does.
 */
async function serveStatic(root, { asked = [], encoded = false } = {}) {
  const server = createServer((req, res) => {
    asked.push({ path: req.url, range: req.headers.range });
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
        ...(encoded && file.endsWith(".bin")
          ? { "Content-Encoding": "gzip" }
          : {}),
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

/** The Static Twin of the card `cardId`: no card is live until it is reached
 *  for (#33435), so the twin is what the canvas shows. */
const twinOf = (page, cardId) =>
  page.locator(
    `[data-page-key^="${cardId}|"][data-revealed="false"] [data-testid=plan-canvas-twin]`,
  );

/**
 * Waits until the card `cardId` shows exactly `expected` (its twin's
 * `data-kit-state` wrappers not hidden, joined by commas).
 */
async function waitShown(page, cardId, expected) {
  const twin = await twinOf(page, cardId).elementHandle();
  const shown = (host) =>
    [...host.shadowRoot.querySelectorAll("[data-kit-state]")]
      .filter((each) => !each.hidden)
      .map((each) => each.getAttribute("data-kit-state"))
      .join(",");
  const until = Date.now() + 10_000;
  while (Date.now() < until && (await twin.evaluate(shown)) !== expected)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await twin.evaluate(shown), expected, cardId);
}

/** Waits until every card on the canvas has a key `matches` accepts. */
const waitCards = (page, pattern) =>
  page.waitForFunction((source) => {
    const cards = [...document.querySelectorAll("[data-page-key]")];
    return (
      cards.length > 0 &&
      cards.every((card) => new RegExp(source).test(card.dataset.pageKey))
    );
  }, pattern.source);

test("the static kit site: groups, Global State, Components, widths and search", async () => {
  const url = await buildSite("acme/app");
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.goto(url);
    await page.locator("[data-testid=plan-canvas-twin]").first().waitFor();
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
    const settings = twinOf(page, "screens/settings@1280");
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
    await waitCards(page, /@390\|/);
    await page
      .locator("[data-testid=kit-viewport] button", { hasText: "Both" })
      .click();

    // Search.
    await page.locator("[data-testid=kit-search]").fill("settings");
    await waitCards(page, /^screens\/settings@/);
    await page.locator("[data-testid=kit-search]").fill("");

    // Components: one card per component, its stories its states.
    await surface.filter({ hasText: "Components" }).click();
    await twinOf(page, "components/primitives-button@1280").waitFor();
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

/** The shared kit's static site, and how it is served. */
async function sharedSite(name, args = [], serve = {}) {
  const root = join(scratch, `root-${name}`);
  const kit = makeSharedKit(join(scratch, `kit-${name}`));
  const site = join(root, "site");
  assert.equal(
    await canvasCommand(["build", "--kit", kit, "--out", site, ...args], {
      out: () => {},
      err: () => {},
      viewerDir,
    }),
    0,
  );
  const asked = [];
  return { site, asked, url: await serveStatic(root, { ...serve, asked }) };
}

const openAt = async (url, viewport = { width: 1280, height: 800 }) => {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(10_000);
  await page.goto(url);
  return page;
};

const showOnly = (page, words) =>
  page.locator("[data-testid=kit-search]").fill(words);

/** Waits until the card's page, as its Static Twin shows it, has `heading`
 *  in the kit's own font. */
async function waitPage(page, cardId, heading) {
  const read = () =>
    page.evaluate((key) => {
      const twin = document.querySelector(
        `[data-page-key^="${key}|"] [data-testid=plan-canvas-twin]`,
      );
      const screen = twin?.shadowRoot?.querySelector(".screen");
      return screen
        ? `${screen.querySelector("h1").textContent} in ${getComputedStyle(screen).fontFamily}`
        : "no page";
    }, cardId);
  const expected = `${heading} in Shared, Second`;
  const until = Date.now() + 10_000;
  while (Date.now() < until && (await read()) !== expected)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await read(), expected, cardId);
}

for (const [name, args, serve] of [
  ["parts", [], {}],
  ["parts the host sends decompressed", [], { encoded: true }],
  // What every version before pages were stored in parts wrote.
  ["complete pages", ["--complete-pages"], {}],
])
  test(`the static kit site opens its screens and components: ${name}`, async () => {
    const { asked, url } = await sharedSite(
      name.replace(/ /g, "-"),
      args,
      serve,
    );
    const page = await openAt(url);
    try {
      for (const [card, heading] of [
        ["screens/home@1280", "Home"],
        ["screens/home@390", "Home"],
        ["screens/settings@1280", "Settings (1280)"],
        ["screens/settings@390", "Settings (390)"],
        ["screens/about@1280", "About (1280)"],
        ["screens/about@390", "About (390)"],
      ]) {
        // Filtered to it: only the cards in view are drawn.
        await showOnly(page, /[a-z]+(?=@)/.exec(card)[0]);
        await waitPage(page, card, heading);
      }
      await showOnly(page, "");
      await page
        .locator("[data-testid=kit-surface] button", { hasText: "Components" })
        .click();
      await twinOf(page, "components/shell-rail@1280")
        .getByText("Shell/Rail/Default")
        .waitFor();
      // Each shared file once, however many pages use it, and read whole.
      const parts = asked.filter(({ path }) => path.includes("/parts/"));
      assert.equal(parts.length > 0, !args.length);
      assert.equal(new Set(parts.map(({ path }) => path)).size, parts.length);
      assert.ok(asked.every(({ range }) => range === undefined));
    } finally {
      await page.close();
    }
  });

test("a missing shared file is an error on the screens that need it, and Try again opens them", async () => {
  const { site, url } = await sharedSite("missing");
  const index = JSON.parse(
    readFileSync(join(site, "canvas-index.json"), "utf8"),
  );
  const screen = (id) => index.screens.find((each) => each.id === id);
  // The image home and settings share, which about does without.
  const about = screen("about").parts[1280].light;
  const [image] = screen("home").parts[1280].light.filter(
    (part) => !about.includes(part),
  );
  const file = join(site, "parts", `${index.part_files[image]}.bin`);
  const bytes = readFileSync(file);
  rmSync(file);
  const page = await openAt(url);
  try {
    await showOnly(page, "about");
    await waitPage(page, "screens/about@1280", "About (1280)");
    await showOnly(page, "home");
    const card = page.locator('[data-page-key^="screens/home@1280|"]');
    const error = card.locator("[data-testid=canvas-page-error]");
    await error.waitFor();
    assert.match(
      await error.textContent(),
      new RegExp(
        `Couldn't load Home.*HTTP 404.*${index.part_files[image].slice(0, 12)}`,
      ),
    );
    // Nothing of the page is shown without it.
    assert.equal(await twinOf(page, "screens/home@1280").count(), 0);
    assert.equal(await card.locator("iframe").count(), 0);
    // Opened alone, it says the same.
    await card.locator("[data-testid=canvas-open-page]").click();
    const alone = page.locator("[data-testid=canvas-page-alone-error]");
    await alone.getByText("HTTP 404").waitFor();
    writeFileSync(file, bytes);
    // While the page loads again, something shows that it does.
    let answer;
    const held = new Promise((resolve) => (answer = resolve));
    await page.route("**/parts/*.bin", async (route) => {
      await held;
      await route.continue();
    });
    await alone.getByRole("button", { name: "Try again" }).click();
    const row = page
      .locator("[data-testid=canvas-page-alone] .cpc-skeleton-row")
      .first();
    await row.waitFor({ state: "attached" });
    const drawn = await row.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      color: getComputedStyle(element).backgroundColor,
      focus: document.activeElement?.getAttribute("data-testid"),
    }));
    assert.ok(drawn.width > 0);
    assert.notEqual(drawn.color, "rgba(0, 0, 0, 0)");
    assert.equal(drawn.focus, "canvas-page-alone-close");
    answer();
    await page
      .frameLocator("[data-testid=canvas-page-alone-frame]")
      .getByRole("heading", { name: "Home" })
      .waitFor();
    await page.locator("[data-testid=canvas-page-alone-close]").click();
    await waitPage(page, "screens/home@1280", "Home");
  } finally {
    await page.close();
  }
});

test("Try again on a card answers a tap on a touch screen", async () => {
  const { site, url } = await sharedSite("touch");
  const held = join(site, "held");
  renameSync(join(site, "parts"), held);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    await page.goto(url);
    const error = page.locator("[data-testid=canvas-page-error]").first();
    const button = error.getByRole("button", { name: "Try again" });
    await button.waitFor();
    renameSync(held, join(site, "parts"));
    const box = await button.boundingBox();
    const key = await error.evaluate((element) =>
      element.closest("[data-frame-key]").getAttribute("data-frame-key"),
    );
    // The key's last part is the card's state, which the tap changes.
    const card = key.slice(0, key.lastIndexOf("|") + 1);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page
      .locator(`[data-page-key^="${card}"] [data-testid=plan-canvas-twin]`)
      .waitFor({ state: "attached" });
  } finally {
    await context.close();
  }
});

test("a short card's error keeps Try again inside the card", async () => {
  const { site, url } = await sharedSite("short");
  const path = join(site, "canvas-index.json");
  const index = JSON.parse(readFileSync(path, "utf8"));
  const home = index.screens.find((each) => each.id === "home");
  // One card is short; the other is narrow, so its reason has to be cut off.
  const [first, second] = Object.values(home.viewports);
  Object.assign(first, { width: 160, height: 400 });
  second.height = 240;
  writeFileSync(path, JSON.stringify(index));
  for (const name of index.part_files)
    rmSync(join(site, "parts", `${name}.bin`));
  const page = await openAt(url);
  try {
    await showOnly(page, "home");
    for (const width of Object.keys(home.viewports)) {
      const card = page.locator(`[data-page-key^="screens/home@${width}|"]`);
      const button = card.getByRole("button", { name: "Try again" });
      await button.waitFor();
      // What a pointer over the button's middle reaches: a click would scroll
      // a clipped button into view and hide the fault.
      assert.ok(
        await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          return element.contains(hit);
        }),
        `at ${width}`,
      );
    }
  } finally {
    await page.close();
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
    await twinOf(page, "screens/home@1280").waitFor();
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
    await twinOf(page, "screens/home@1280")
      .getByText("Home, redesigned")
      .waitFor();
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
