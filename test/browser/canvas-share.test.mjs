/**
 * Share with your team and the kinds list in a real browser (Chromium),
 * against a stand-in CodePress (no network):
 *
 * - signed out, Share opens the sign-in in a new tab on the click and says
 *   "Finish in your browser…" with its explainer; when the browser comes
 *   back the button says "Shared ✓" and the link is on the clipboard;
 * - closed, Shared ✓ reopens the link without uploading; signed in, Share
 *   again gives the same link without a new tab;
 * - Cancel comes back to the button with "Sign-in cancelled";
 * - offline, a re-share says CodePress couldn't be reached, with Try again
 *   and the last good link beside it; a refused sign-in offers Sign in;
 * - the popover stays in the window and the bar's items do not overlap at
 *   1280, 900 and 390 px, with no sideways scroll on a phone;
 * - "N kinds" (640 to 720 px) opens the list of kinds by tap.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { buildViewer } from "../../scripts/build-canvas.mjs";
import { AccountStore } from "../../src/canvas/account.mjs";
import { CodePressClient } from "../../src/canvas/codepress.mjs";
import { layoutPath, resolveRoots } from "../../src/canvas/discover.mjs";
import { startCanvasServer } from "../../src/canvas/server.mjs";
import { BASE, fakeCodePress } from "../support/fake-codepress.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-share-"),
);
const viewerDir = join(scratch, "viewer");
after(() => rmSync(scratch, { recursive: true, force: true }));

before(async () => {
  await buildViewer({ outdir: viewerDir });
});

let serial = 0;
function sampleFolder() {
  const dir = join(scratch, `canvas-${(serial += 1)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plan.html"),
    "<!doctype html><title>Plan</title><h1>Plan</h1>",
  );
  writeFileSync(
    join(dir, "diagram.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>',
  );
  writeFileSync(join(dir, "notes.md"), "# Notes\n");
  writeFileSync(join(dir, "docs.url"), "https://docs.example.com/\n");
  writeFileSync(
    join(dir, "shot.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  return dir;
}

async function serve(fake, store) {
  const dir = sampleFolder();
  const { roots, urls } = resolveRoots([dir]);
  const client = new CodePressClient({ store, fetch: fake.fetch });
  return startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir,
    debounceMs: 30,
    codepress: () => client,
  });
}

function account() {
  return new AccountStore({
    file: join(mkdtempSync(join(scratch, "account-")), "design-kit.json"),
    base: BASE,
  });
}

function getText(url) {
  return new Promise((resolve, reject) => {
    httpGet(url, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    }).on("error", reject);
  });
}

/** The bar's items in view, as boxes: none may overlap another. */
async function assertBarFits(page) {
  const { overlaps, scroll, width } = await page.evaluate(() => {
    const bar = document.querySelector("[data-testid=canvas-bar]");
    const items = [...bar.children]
      .filter((each) => !each.classList.contains("cpv-spacer"))
      .map((each) => each.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    const overlaps = [];
    for (let i = 0; i < items.length; i += 1)
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5)
          overlaps.push([i, j]);
      }
    return {
      overlaps,
      scroll: document.scrollingElement.scrollWidth,
      width: window.innerWidth,
    };
  });
  assert.deepEqual(overlaps, [], "bar items overlap");
  assert.ok(scroll <= width, `sideways scroll: ${scroll} > ${width}`);
}

async function assertInWindow(page, locator) {
  const box = await locator.boundingBox();
  const { width, height } = page.viewportSize();
  assert.ok(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= width + 0.5 &&
      box.y + box.height <= height + 0.5,
    `off screen: ${JSON.stringify(box)} in ${width}×${height}`,
  );
}

test(
  "Share: sign-in in a new tab, then Shared ✓ with the link copied; again, the same link with no tab; Cancel says so",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const fake = fakeCodePress();
    const server = await serve(fake, account());
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      // The sign-in tab's CodePress is a stand-in page.
      await context.route(`${BASE}/**`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<title>Consent</title>",
        }),
      );
      const page = await context.newPage();
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 5,
      );
      const share = page.locator("[data-testid=canvas-share]");
      await page.waitForFunction(() =>
        document.querySelector("[data-testid=canvas-share]"),
      );
      assert.equal(await share.innerText(), "Share with your team");

      const popup = context.waitForEvent("page");
      await share.click();
      const signIn = await popup;
      await signIn.waitForURL(/\/authorize\?/);
      const url = signIn.url();
      assert.equal(
        new URL(url).searchParams.get("code_challenge_method"),
        "S256",
      );
      await page.locator("[data-testid=canvas-share-signin]").waitFor();
      assert.equal(await share.innerText(), "Finish in your browser…");
      assert.match(
        await page.locator("[data-testid=canvas-share-signin]").innerText(),
        /a workspace for your team is created for you\. Your 5 pages upload/,
      );

      // While it signs in, the person goes on to paste some code.
      await page.locator("[data-testid=canvas-add]").click();
      await page.locator("[data-testid=canvas-add-tab-paste]").click();
      await page.locator("[data-testid=canvas-add-code]").fill("graph TD");
      assert.equal(
        await page.locator("[data-testid=canvas-share-signin]").count(),
        0,
      );

      // The person consents: the browser comes back to the canvas's port.
      const { code, state } = fake.consent(url);
      const back = await getText(
        `${new URL(url).searchParams.get("redirect_uri")}?code=${code}&state=${state}`,
      );
      assert.equal(back.status, 200);
      await signIn.close();
      // The link arriving does not open over the paste box: the button says
      // so, and opens it.
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=canvas-share]")?.innerText ===
          "Shared ✓",
      );
      const done = page.locator("[data-testid=canvas-share-done]");
      assert.equal(await done.count(), 0);
      assert.equal(
        await page.locator("[data-testid=canvas-add-code]").inputValue(),
        "graph TD",
      );
      await share.click();
      await done.waitFor();
      assert.equal(
        await page.locator("[data-testid=canvas-add-panel]").count(),
        0,
      );
      assert.equal(await share.innerText(), "Shared ✓");
      const link = await page
        .locator("[data-testid=canvas-share-link]")
        .inputValue();
      assert.match(link, /^https:\/\/codepress\.test\/share\//);
      await page.bringToFront();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=canvas-share-title]")
            ?.textContent === "Team link ready — copied",
      );
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        link,
      );
      assert.match(
        await done.innerText(),
        /Only people in Acme can open it\. Sharing again updates the same link\./,
      );
      await assertInWindow(page, done);
      await assertBarFits(page);
      for (const [width, height] of [
        [900, 800],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        await assertInWindow(page, done);
        await assertBarFits(page);
      }
      await page.setViewportSize({ width: 1280, height: 800 });

      // Closed, the button still says Shared ✓ and opens the link again
      // without uploading; Share again, signed in, opens no tab and keeps
      // the link.
      await page.keyboard.press("Escape");
      await done.waitFor({ state: "detached" });
      assert.equal(await share.innerText(), "Shared ✓");
      const uploads = () =>
        fake.calls.filter((call) => call.body.includes('"publish_canvas"'))
          .length;
      const before = uploads();
      await share.click();
      await done.waitFor();
      assert.equal(uploads(), before, "reopening uploads nothing");
      let opened = false;
      context.on("page", () => (opened = true));
      await page.locator("[data-testid=canvas-share-again]").click();
      // The upload is in flight a frame or two; wait for it by frames.
      for (let i = 0; i < 300 && uploads() === before; i += 1)
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(resolve)),
        );
      await done.waitFor();
      assert.equal(uploads(), before + 1);
      assert.equal(
        await page.locator("[data-testid=canvas-share-link]").inputValue(),
        link,
      );
      assert.equal(opened, false, "no sign-in tab when signed in");
      assert.equal(fake.canvases.size, 1);
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "Share, then Cancel: back to the button with “Sign-in cancelled”, nothing uploaded; fits a phone",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const fake = fakeCodePress();
    const server = await serve(fake, account());
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      await context.route(`${BASE}/**`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<title>Consent</title>",
        }),
      );
      const page = await context.newPage();
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 5,
      );
      const share = page.locator("[data-testid=canvas-share]");
      assert.equal(await share.innerText(), "Share");
      const popup = context.waitForEvent("page");
      await share.tap();
      await (await popup).close();
      const explainer = page.locator("[data-testid=canvas-share-signin]");
      await explainer.waitFor();
      await assertInWindow(page, explainer);
      await assertBarFits(page);
      await page.locator("[data-testid=canvas-share-cancel]").tap();
      const note = page.locator("[data-testid=canvas-share-note]");
      await note.waitFor();
      assert.equal(
        await note.innerText(),
        "Sign-in cancelled. Nothing was uploaded.",
      );
      assert.equal(await share.innerText(), "Share");
      assert.ok(!fake.calls.some((call) => call.path === "/mcp"));
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "with no room for a kind chip (680 px), “N kinds” opens the list of every kind by tap",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const server = await serve(fakeCodePress(), account());
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 680, height: 800 },
        hasTouch: true,
      });
      const page = await context.newPage();
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 5,
      );
      const kinds = page.locator("[data-testid=canvas-chips-kinds]");
      assert.equal(await kinds.innerText(), "5 kinds");
      assert.equal(
        await page.locator("[data-testid=canvas-chips] > .cpv-chip").count(),
        0,
      );
      await kinds.tap();
      const items = page.locator("[data-testid=canvas-kinds-item]");
      await items.first().waitFor();
      // A list in a dialog (not a menu of items that do nothing), in focus.
      const panel = page.locator("[data-testid=canvas-chips-kinds-panel]");
      assert.equal(await panel.getAttribute("role"), "dialog");
      await page.waitForFunction(
        () =>
          document.activeElement?.dataset.testid === "canvas-chips-kinds-panel",
      );
      assert.deepEqual(await items.allInnerTexts(), [
        "HTML",
        "SVG",
        "Image",
        "Markdown",
        "URL",
      ]);
      await assertInWindow(
        page,
        page.locator("[data-testid=canvas-chips-kinds-panel]"),
      );
      await assertBarFits(page);
      // A tap outside closes it.
      await page.locator("[data-testid=canvas-status]").tap();
      await items.first().waitFor({ state: "detached" });
    } finally {
      await browser.close();
      await server.close();
    }
  },
);

test(
  "a re-share that stops keeps the link on view with Try again; a refused sign-in offers Sign in, which starts one",
  // slow-test-ok: launches a real browser, which takes seconds on a cold Windows runner
  { timeout: 30_000 },
  async () => {
    const fake = fakeCodePress();
    const server = await serve(fake, account());
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      await context.route(`${BASE}/**`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<title>Consent</title>",
        }),
      );
      const page = await context.newPage();
      await page.goto(server.url);
      await page.waitForFunction(
        () => document.querySelectorAll("[data-page-key]").length === 5,
      );
      const share = page.locator("[data-testid=canvas-share]");

      // A sign-in CodePress refuses (a stale code): plain words and Sign in.
      let popup = context.waitForEvent("page");
      await share.tap();
      let signIn = await popup;
      await signIn.waitForURL(/\/authorize\?/);
      let url = new URL(signIn.url());
      await getText(
        `${url.searchParams.get("redirect_uri")}?code=code-stale&state=${url.searchParams.get("state")}`,
      );
      await signIn.close();
      const error = page.locator("[data-testid=canvas-share-error]");
      await error.waitFor();
      assert.equal(await error.getAttribute("data-code"), "signin");
      assert.doesNotMatch(await error.innerText(), /invalid_grant/);
      await assertInWindow(page, error);
      popup = context.waitForEvent("page");
      await page.locator("[data-testid=canvas-share-signin-again]").tap();
      signIn = await popup;
      await signIn.waitForURL(/\/authorize\?/);
      url = new URL(signIn.url());
      const { code, state } = fake.consent(url.href);
      await getText(
        `${url.searchParams.get("redirect_uri")}?code=${code}&state=${state}`,
      );
      await signIn.close();
      const done = page.locator("[data-testid=canvas-share-done]");
      await done.waitFor();
      const link = await page
        .locator("[data-testid=canvas-share-link]")
        .inputValue();

      // Offline, Share again: the error, Try again, and the link still there.
      fake.offline = true;
      await page.locator("[data-testid=canvas-share-again]").tap();
      await error.waitFor();
      assert.equal(await error.getAttribute("data-code"), "offline");
      assert.match(await error.innerText(), /Couldn’t reach CodePress/);
      assert.equal(
        await page
          .locator("[data-testid=canvas-share-previous-link]")
          .inputValue(),
        link,
      );
      assert.equal(await share.innerText(), "Shared ✓");
      await assertInWindow(page, error);
      await assertBarFits(page);
      fake.offline = false;
      await page.locator("[data-testid=canvas-share-retry]").tap();
      await done.waitFor();
      assert.equal(
        await page.locator("[data-testid=canvas-share-link]").inputValue(),
        link,
      );

      // A refusal with no retry (the link turned off): the panel still
      // offers Share again under the kept link.
      const id = [...fake.canvases.keys()][0];
      fake.linkDisabled.add(id);
      await page.locator("[data-testid=canvas-share-again]").tap();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=canvas-share-error]")?.dataset
            .code === "link_disabled",
      );
      // Its dead link is not offered to copy; Share again sits beside the
      // way to turn it back on.
      assert.equal(
        await page.locator("[data-testid=canvas-share-previous]").count(),
        0,
      );
      const again = page.locator(
        "[data-testid=canvas-share-error] [data-testid=canvas-share-again]",
      );
      fake.linkDisabled.delete(id);
      await again.tap();
      await done.waitFor();
    } finally {
      await browser.close();
      await server.close();
    }
  },
);
