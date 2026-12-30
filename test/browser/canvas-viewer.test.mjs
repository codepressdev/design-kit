/**
 * The local canvas viewer (`design-kit canvas`, #29093) in a real browser,
 * built from `canvas/viewer` as it is published:
 *
 * - a page's script cannot read the viewer's DOM or storage, nor the
 *   server's state or writes (Chromium and WebKit);
 * - the viewer shows every page of a folder, and a page dragged by its label
 *   is saved to canvas.json (start, load, save, stop: the Windows smoke
 *   test runs this file too);
 * - a lasting warning (canvas.json of a newer version) sits above the canvas
 *   and covers no page label, and a notice over the canvas takes no pointer:
 *   pages under either can still be dragged, at phone and desktop widths;
 * - `design-kit canvas build`'s file opens from file:// with every page.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { canvasCommand } from "../../src/canvas/cli.mjs";
import { layoutPath, resolveRoots } from "../../src/canvas/discover.mjs";
import { startCanvasServer } from "../../src/canvas/server.mjs";
import { reachPage } from "../helpers/reach-page.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-viewer-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));

before(async () => {
  await buildViewer({ outdir: viewerDir });
});

/** A page that tries to reach out of its frame and says what it got. */
const HOSTILE = `<!doctype html><html><head><title>Hostile</title></head><body><p>probe</p><script>
const r = {};
try { r.parentDom = String(parent.document.title); } catch (e) { r.parentDom = "blocked"; }
try { r.topDom = String(top.document.body.innerHTML.length); } catch (e) { r.topDom = "blocked"; }
try { r.storage = String(localStorage.getItem("viewer-secret")); } catch (e) { r.storage = "blocked"; }
try { r.parentStorage = String(parent.localStorage.getItem("viewer-secret")); } catch (e) { r.parentStorage = "blocked"; }
try { r.cookie = document.cookie; } catch (e) { r.cookie = "blocked"; }
fetch("/_canvas/state").then((res) => res.text()).then(() => (r.state = "read"), () => (r.state = "blocked"))
  .then(() => fetch("/", { credentials: "include" }).then((res) => res.text()).then(() => (r.index = "read"), () => (r.index = "blocked")))
  .then(() => fetch("/_canvas/move", { method: "POST", body: "{}" }).then((res) => (r.write = res.status), () => (r.write = "blocked")))
  .finally(() => parent.postMessage({ probe: r }, "*"));
</script></body></html>`;

function sampleFolder(name) {
  const dir = join(scratch, name);
  mkdirSync(join(dir, "screens"), { recursive: true });
  writeFileSync(
    join(dir, "plan.html"),
    '<!doctype html><html><head><title>Plan</title></head><body style="margin:0"><h1 id=probe>Plan page</h1><div style="height:300px"></div></body></html>',
  );
  writeFileSync(
    join(dir, "screens", "desktop.html"),
    "<!doctype html><html><head><title>Desktop mockup</title></head><body><p>Desktop</p></body></html>",
  );
  writeFileSync(
    join(dir, "diagram.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#cde"/></svg>',
  );
  writeFileSync(join(dir, "notes.md"), "# Notes\n\nSome *notes*.\n");
  writeFileSync(join(dir, "docs.url"), "https://docs.example.com/\n");
  // A 1×1 PNG.
  writeFileSync(
    join(dir, "shot.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  return dir;
}

/**
 * The answer to the viewer's `POST /_canvas/move` for `key`: waited for
 * from before the drag starts, so the move is on the server once it is in.
 */
async function moveAnswered(page, key) {
  const response = await page.waitForResponse(
    (each) =>
      each.url().endsWith("/_canvas/move") &&
      each.request().method() === "POST" &&
      each.request().postDataJSON()?.key === key,
    { timeout: 10_000 },
  );
  assert.equal(response.status(), 200);
  return response.json();
}

/**
 * The kinds of page the bar names: the chips in view and, opened from the
 * keyboard (focus, Enter), the list behind `testId` ("+N" or "N kinds"),
 * whose items the arrows move along and which Escape closes, focus back on
 * its trigger.
 */
async function kindsNamed(page, testId) {
  const shown = await page.evaluate(() =>
    [...document.querySelectorAll("[data-testid=canvas-chips] > .cpv-chip")]
      .map((chip) => chip.textContent)
      .join(" "),
  );
  const trigger = page.locator(`[data-testid=${testId}]`);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const items = page.locator("[data-testid=canvas-kinds-item]");
  await items.first().waitFor();
  // The list is a dialog that takes focus, so a keyboard or screen reader
  // is in it at once.
  await page.waitForFunction(
    (id) => document.activeElement?.dataset.testid === `${id}-panel`,
    testId,
  );
  assert.equal(
    await page.locator(`[data-testid=${testId}-panel]`).getAttribute("role"),
    "dialog",
  );
  const listed = (await items.allInnerTexts()).join(" ");
  // The list is in the window, not cut off by the chips' row.
  const box = await page.locator(`[data-testid=${testId}-panel]`).boundingBox();
  const width = page.viewportSize().width;
  assert.ok(
    box && box.x >= 0 && box.x + box.width <= width && box.height > 20,
    JSON.stringify(box),
  );
  await page.keyboard.press("Escape");
  await items.first().waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => document.activeElement?.dataset.testid),
    testId,
  );
  return `${shown} ${listed}`;
}

async function serve(dir) {
  const { roots, urls } = resolveRoots([dir]);
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir,
    debounceMs: 30,
    // URL pages' framing, answered without the network.
    frameCheck: async () => ({ frame: "unknown" }),
  });
  return server;
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(
    `${name}: a page's script cannot read the viewer's DOM or storage, or call the server`,
    // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
    { timeout: 30_000 },
    async () => {
      const dir = join(scratch, `hostile-${name}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "hostile.html"), HOSTILE);
      const server = await serve(dir);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        await page.addInitScript(() => {
          window.__probes = [];
          window.addEventListener("message", (event) => {
            if (event.data?.probe) window.__probes.push(event.data.probe);
          });
          // Each page frame's sandbox, as it is added and whenever it changes:
          // a design at rest gives its frame up, so one looked for later can
          // be gone.
          window.__sandboxes = [];
          const note = (node) => {
            if (node.dataset?.testid === "canvas-frame")
              window.__sandboxes.push(node.getAttribute("sandbox"));
          };
          new MutationObserver((records) => {
            for (const { type, target, addedNodes } of records)
              if (type === "attributes") note(target);
              else
                for (const added of addedNodes) {
                  note(added);
                  added.querySelectorAll?.("iframe").forEach(note);
                }
          }).observe(document, {
            attributes: true,
            attributeFilter: ["sandbox"],
            childList: true,
            subtree: true,
          });
          try {
            localStorage.setItem("viewer-secret", "s3cret");
            document.cookie = "viewer-cookie=s3cret; path=/";
          } catch {
            // about:blank before the navigation
          }
        });
        await page.goto(server.url);
        await page.waitForFunction(() => window.__probes.length > 0, null, {
          timeout: 15_000,
        });
        const [probe] = await page.evaluate(() => window.__probes);
        // An opaque origin reads no cookie: WebKit says "", Chromium throws.
        assert.ok(["", "blocked"].includes(probe.cookie), probe.cookie);
        delete probe.cookie;
        assert.deepEqual(probe, {
          parentDom: "blocked",
          topDom: "blocked",
          storage: "blocked",
          parentStorage: "blocked",
          state: "blocked",
          index: "blocked",
          write: "blocked",
        });
        // The frame is sandboxed without same-origin, as CodePress's are.
        const sandboxes = await page.evaluate(() => window.__sandboxes);
        assert.ok(sandboxes.length > 0, "no frame was seen");
        assert.deepEqual([...new Set(sandboxes)], ["allow-scripts"]);
        assert.equal(
          await page.evaluate(() => localStorage.getItem("viewer-secret")),
          "s3cret",
        );
        assert.match(
          await page.evaluate(() => document.cookie),
          /viewer-cookie=s3cret/,
        );
      } finally {
        await browser.close();
        await server.close();
      }
    },
  );
}

test(
  "the viewer shows a folder's six pages, and a dragged page is saved to canvas.json",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const dir = sampleFolder("smoke");
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 6,
      );
      // Five rendered pages (live frame or Static Twin) and the link card.
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[data-page-key]")].filter((el) =>
            el.querySelector(
              "[data-testid=canvas-frame], [data-testid=plan-canvas-twin]",
            ),
          ).length === 5,
      );
      assert.equal(
        await page.locator("[data-testid=canvas-link-card]").count(),
        1,
      );
      await reachPage(page, "plan.html");
      const plan = page.frameLocator(
        '[data-testid=canvas-frame][data-key="plan.html"]',
      );
      assert.equal(await plan.locator("#probe").textContent(), "Plan page");
      assert.match(
        await page.locator("[data-testid=canvas-status]").innerText(),
        /6 pages/,
      );

      // Drag plan.html's label by its handle 300 px right and 200 px down
      // (its title is a button that fits the page, #30590).
      const label = page
        .locator('[data-page-key^="plan.html|"] .cpc-label-handle')
        .first();
      const box = await label.boundingBox();
      assert.ok(box, "plan.html has a label");
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const moved = moveAnswered(page, "plan.html");
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      for (let step = 1; step <= 10; step += 1)
        await page.mouse.move(start.x + 30 * step, start.y + 20 * step);
      await page.mouse.up();
      const layout = join(dir, "canvas.json");
      assert.deepEqual(await moved, { saved: true });
      const saved = JSON.parse(readFileSync(layout, "utf8"));
      const placement = saved.pages.find(
        (each) => each.key === "plan.html",
      ).placement;
      assert.ok(placement && placement.x > 0, JSON.stringify(saved));
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "a page opened alone that could not be read has a Try again that reads it",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const server = await serve(sampleFolder("alone-retry"));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      let broken = true;
      await page.route(/_canvas\/doc\?key=plan\.html/, (route) =>
        broken ? route.fulfill({ status: 500, body: "" }) : route.continue(),
      );
      await page.goto(server.url);
      const card = page.locator('[data-page-key^="plan.html|"]');
      await card.locator("[data-testid=canvas-page-error]").waitFor();
      await card.locator("[data-testid=canvas-open-page]").click();
      const error = page.locator("[data-testid=canvas-page-alone-error]");
      await error.waitFor();
      broken = false;
      await error.getByRole("button", { name: "Try again" }).click();
      await page
        .frameLocator("[data-testid=canvas-page-alone-frame]")
        .getByRole("heading", { name: "Plan page" })
        .waitFor();
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "the bar names a folder outside the working folder by its name, marks chips it cannot fit, and the Pages menu works from the keyboard",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const dir = sampleFolder("bar-900");
    const server = await serve(dir);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 900, height: 800 },
      });
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 6,
      );
      // The folder is given as an absolute path: the bar shows its name and
      // the page count, and the whole path is in the tooltip.
      const status = page.locator("[data-testid=canvas-status]");
      assert.match(await status.innerText(), /^watching bar-900 · 6 pages/);
      // Paths are shown with forward slashes on every system.
      assert.equal(
        await status.getAttribute("title"),
        dir.split(sep).join("/"),
      );

      // Every kind of page is either a chip in view or in the list "+N" (or
      // "N kinds") opens, by keyboard here and by tap in the kinds test
      // below. Which one shows at 900 depends on the system's fonts.
      const trigger = await page.evaluate(
        () =>
          document.querySelector(
            "[data-testid=canvas-chips-more], [data-testid=canvas-chips-kinds]",
          )?.dataset.testid ?? null,
      );
      const named = trigger
        ? await kindsNamed(page, trigger)
        : await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                "[data-testid=canvas-chips] > .cpv-chip",
              ),
            ]
              .map((chip) => chip.textContent)
              .join(" "),
          );
      for (const kind of ["HTML", "SVG", "Image", "Markdown", "URL"])
        assert.ok(named.includes(kind), `${kind} in ${named}`);

      // Opening the Pages menu puts focus in it; the arrows, Home and End
      // move it, and Enter picks a page.
      await page.locator("[data-testid=canvas-pages]").click();
      const focusedKey = () =>
        page.evaluate(
          () =>
            document.activeElement?.dataset.key ??
            document.activeElement?.dataset.testid,
        );
      assert.equal(await focusedKey(), "canvas-pages-all");
      await page.keyboard.press("ArrowDown");
      const first = await focusedKey();
      assert.notEqual(first, "canvas-pages-all");
      await page.keyboard.press("End");
      const last = await focusedKey();
      await page.keyboard.press("ArrowDown");
      assert.equal(await focusedKey(), "canvas-pages-all");
      await page.keyboard.press("ArrowUp");
      assert.equal(await focusedKey(), last);
      await page.keyboard.press("Home");
      assert.equal(await focusedKey(), "canvas-pages-all");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (key) => new URL(location.href).searchParams.get("node") === key,
        first,
      );
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

for (const [width, height] of [
  [390, 844],
  [1280, 800],
]) {
  test(
    `at ${width}: a warning covers no page, and pages under a notice can still be dragged`,
    // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
    { timeout: 30_000 },
    async () => {
      const dir = sampleFolder(`banner-${width}`);
      const layout = join(dir, "canvas.json");
      const newer = '{"version":2,"pages":[]}';
      writeFileSync(layout, newer);
      const server = await serve(dir);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height } });
        await page.goto(server.url);
        await page.waitForFunction(
          () => document.querySelectorAll("[data-page-key]").length === 6,
        );
        await page.locator("[data-testid=canvas-warning]").waitFor();

        // Every label in view takes the pointer itself: none is under the
        // warning, which sits outside the canvas, below the bar.
        const covered = await page.evaluate(() => {
          const warning = document
            .querySelector("[data-testid=canvas-warning]")
            .getBoundingClientRect();
          const stage = document
            .querySelector(".cpv-stage")
            .getBoundingClientRect();
          const out = [];
          if (stage.top < warning.bottom) out.push("canvas starts under it");
          for (const label of document.querySelectorAll(
            "[data-page-key] .cpc-label",
          )) {
            const box = label.getBoundingClientRect();
            const x = box.left + Math.min(20, box.width / 2);
            const y = box.top + box.height / 2;
            if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) continue;
            const hit = document.elementFromPoint(x, y);
            if (!label.contains(hit) && !hit?.closest("[data-page-key]"))
              out.push(label.textContent);
          }
          return out;
        });
        assert.deepEqual(covered, []);

        const placement = (key) =>
          page.evaluate(async (key) => {
            const response = await fetch("/_canvas/state");
            const state = await response.json();
            return state.pages.find((each) => each.key === key)?.placement;
          }, key);
        const drag = async (key, from) => {
          const handle = page
            .locator(`[data-page-key^="${key}|"] .cpc-label-handle`)
            .first();
          const box = await handle.boundingBox();
          const start = from ?? {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
          };
          const moved = moveAnswered(page, key);
          await page.mouse.move(start.x, start.y);
          await page.mouse.down();
          for (let step = 1; step <= 10; step += 1)
            await page.mouse.move(start.x + 3 * step, start.y + 30 * step);
          await page.mouse.up();
          // Held, not written: canvas.json is of a newer version.
          assert.deepEqual(await moved, {
            saved: false,
            heldFor: "unsupported",
          });
        };

        // The first page's label, where the warning used to float.
        await drag("diagram.svg");
        assert.ok(await placement("diagram.svg"));
        const notice = page
          .locator("[data-testid=canvas-notice]")
          .filter({ hasText: "kept only until" });
        await notice.waitFor();
        assert.match(
          (await notice.getAttribute("class")) ?? "",
          /cpv-notice--warning/,
        );

        // A press on the notice reaches the canvas under it.
        const through = await page.evaluate(() => {
          const notice = [
            ...document.querySelectorAll("[data-testid=canvas-notice]"),
          ].find((each) => each.textContent.includes("kept only until"));
          const box = notice.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return !notice.contains(hit);
        });
        assert.ok(through, "the notice takes the pointer");

        // A page whose label is under the notice is dragged through it.
        const under = await page.evaluate(() => {
          const notice = [
            ...document.querySelectorAll("[data-testid=canvas-notice]"),
          ]
            .find((each) => each.textContent.includes("kept only until"))
            .getBoundingClientRect();
          for (const label of document.querySelectorAll(
            "[data-page-key] .cpc-label",
          )) {
            const box = label.getBoundingClientRect();
            const key = label
              .closest("[data-page-key]")
              .dataset.pageKey.split("|")[0];
            if (key === "diagram.svg") continue;
            const left = Math.max(box.left, notice.left);
            const right = Math.min(box.right, notice.right);
            const top = Math.max(box.top, notice.top);
            const bottom = Math.min(box.bottom, notice.bottom);
            // A point under the notice whose target is the label's drag
            // handle, not one of its buttons (Copy link, Open), which
            // answer a press themselves.
            const y = (top + bottom) / 2;
            for (let x = left + 2; x < right - 2; x += 4) {
              const hit = document.elementFromPoint(x, y);
              if (
                hit?.closest('[data-movable="true"]') === label &&
                !hit.closest("button")
              )
                return { key, x, y };
            }
          }
          return null;
        });
        if (under) {
          await drag(under.key, { x: under.x, y: under.y });
          assert.ok(await placement(under.key), under.key);
        } else {
          // Nothing sits under the notice at this width; the press check
          // above still holds.
          assert.ok(through);
        }

        // Held, not written: the newer file is left as it was.
        assert.equal(readFileSync(layout, "utf8"), newer);
      } finally {
        await browser.close();
        await server.close();
      }
    },
  );
}

test(
  "canvas build's one file opens from file:// with every page",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const dir = sampleFolder("export");
    const out = join(scratch, "export", "canvas.html");
    await canvasCommand(["build", dir, "--out", out], {
      out: () => {},
      err: () => {},
      viewerDir,
      frameCheck: async () => ({ frame: "unknown" }),
    });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      await page.goto(pathToFileURL(out).href);
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[data-page-key]")].filter((el) =>
            el.querySelector(
              "[data-testid=canvas-frame], [data-testid=plan-canvas-twin]",
            ),
          ).length === 5,
      );
      assert.equal(
        await page.locator("[data-testid=canvas-link-card]").count(),
        1,
      );
      await reachPage(page, "plan.html");
      const plan = page.frameLocator(
        '[data-testid=canvas-frame][data-key="plan.html"]',
      );
      assert.equal(await plan.locator("#probe").textContent(), "Plan page");
      assert.equal(
        await page.locator("[data-testid=canvas-add]").count(),
        0,
        "no + Add in an export",
      );
    } finally {
      await browser.close();
    }
  },
);
