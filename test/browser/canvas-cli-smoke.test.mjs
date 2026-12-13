/**
 * `design-kit canvas` end to end, as a person runs it (#29093): the real
 * command in its own process starts the canvas, a browser loads it and
 * drags a page, canvas.json is saved, and the process is stopped; then
 * `design-kit canvas build` writes a file that opens from file:// offline.
 * The Windows job in publish-design-kit.yml runs this on windows-latest.
 *
 * Needs `dist/canvas` (pnpm run build:canvas). Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { DEFAULT_VIEWER_DIR } from "../../src/canvas/viewer-shell.mjs";

const BIN = fileURLToPath(new URL("../../bin/design-kit.mjs", import.meta.url));
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-smoke-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

before(async () => {
  // The command reads the published bundle; build it once if a checkout has
  // not yet.
  if (!existsSync(join(DEFAULT_VIEWER_DIR, "viewer.js"))) await buildViewer();
});

function folder() {
  const dir = join(scratch, "artifacts");
  mkdirSync(join(dir, "screens"), { recursive: true });
  writeFileSync(
    join(dir, "plan.html"),
    '<!doctype html><title>Plan</title><h1 id="probe">Plan page</h1><div style="height:300px"></div>',
  );
  writeFileSync(
    join(dir, "screens", "phone.html"),
    "<!doctype html><title>Phone</title><p>Phone</p>",
  );
  writeFileSync(join(dir, "notes.md"), "# Notes\n");
  return dir;
}

/** Starts `design-kit canvas <dir> --port 0`; resolves its URL, read from
 *  what it prints. */
function startCanvas(dir) {
  const child = spawn(process.execPath, [BIN, "canvas", dir, "--port", "0"], {
    cwd: scratch,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const url = new Promise((resolve, reject) => {
    const read = (chunk) => {
      output += chunk;
      const match = /(http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) resolve(match[1]);
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    child.on("exit", (code) =>
      reject(new Error(`design-kit canvas exited ${code}:\n${output}`)),
    );
  });
  const exited = new Promise((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  return { child, url, exited, output: () => output };
}

test(
  "design-kit canvas: start, load a page, save canvas.json by dragging, stop",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const dir = folder();
    const run = startCanvas(dir);
    const url = await run.url;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await page.goto(url);
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-testid=canvas-frame]").length === 3,
      );
      const plan = page.frameLocator(
        '[data-testid=canvas-frame][data-key="plan.html"]',
      );
      assert.equal(await plan.locator("#probe").textContent(), "Plan page");

      // Dragged by its label's handle: its title is a button that fits the
      // page (#30590).
      const handle = page
        .locator('[data-page-key^="screens/phone.html|"] .cpc-label-handle')
        .first();
      const box = await handle.boundingBox();
      assert.ok(box);
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      // The move's answer, waited for from before the drag: once it is in,
      // canvas.json is written.
      const moved = page.waitForResponse(
        (each) =>
          each.url().endsWith("/_canvas/move") &&
          each.request().method() === "POST",
        { timeout: 10_000 },
      );
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      for (let step = 1; step <= 10; step += 1)
        await page.mouse.move(start.x + 20 * step, start.y + 30 * step);
      await page.mouse.up();
      const answer = await moved;
      assert.equal(answer.status(), 200);
      assert.deepEqual(await answer.json(), { saved: true });
    } finally {
      await browser.close();
      run.child.kill();
    }
    const exit = await run.exited;
    assert.ok(exit.code !== null || exit.signal !== null, "the canvas stopped");
    const layout = JSON.parse(readFileSync(join(dir, "canvas.json"), "utf8"));
    assert.equal(layout.version, 1);
    const phone = layout.pages.find(
      (each) => each.key === "screens/phone.html",
    );
    assert.ok(phone?.placement, JSON.stringify(layout));
  },
);

test(
  "design-kit canvas build: one file that opens from file:// offline",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const dir = folder();
    const out = join(scratch, "export", "canvas.html");
    const built = spawnSync(
      process.execPath,
      [BIN, "canvas", "build", dir, "--out", out],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(built.status, 0, built.stderr);
    assert.match(built.stdout, /3 pages/);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      await page.goto(pathToFileURL(out).href);
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-testid=canvas-frame]").length === 3,
      );
      const plan = page.frameLocator(
        '[data-testid=canvas-frame][data-key="plan.html"]',
      );
      assert.equal(await plan.locator("#probe").textContent(), "Plan page");
    } finally {
      await browser.close();
    }
  },
);
