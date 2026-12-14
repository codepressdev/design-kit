/**
 * The behaviour layer in Chromium, inside a `sandbox="allow-scripts"` srcdoc
 * frame (an opaque origin, as plan pages are drawn): tabs, a toggle with Esc
 * and outside click, and two captured stories as states of a group, by mouse
 * at desktop width and by tap at 390×844. Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { compose, loadKit } from "../../src/kit.mjs";

const kit = loadKit(fileURLToPath(new URL("../fixtures/kit", import.meta.url)));

const FRAGMENT = `<div data-kit-tabs>
  <button data-kit-tab="one" data-testid="tab-one">One</button>
  <button data-kit-tab="two" data-testid="tab-two">Two</button>
  <section data-kit-panel="one" data-testid="panel-one">First panel</section>
  <section data-kit-panel="two" data-testid="panel-two" hidden>Second panel</section>
</div>
<button data-kit-toggle="menu" data-testid="menu-button">Menu</button>
<ul id="menu" data-testid="menu" hidden><li>Rename</li></ul>
<p data-testid="outside">Outside</p>
<kit-snippet id="story:shell-iconrail--default@1280" data-kit-state="rail:closed" data-kit-set="rail:open"></kit-snippet>
<kit-snippet id="story:primitives-dialog--open@1280" data-kit-state="rail:open" data-kit-set="rail:closed" hidden></kit-snippet>
<script>document.body.setAttribute("data-author-ran", String(window.origin));</script>`;

const html = compose(kit, {
  frame: "route:orchestrator@1280",
  slots: [{ name: "main", content: FRAGMENT }],
});
const host = `<!doctype html><iframe sandbox="allow-scripts" style="width:100%;height:100vh;border:0" srcdoc="${html
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")}"></iframe>`;

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function open(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.setContent(host);
  const frame = page.frameLocator("iframe");
  await frame.locator("body[data-author-ran]").waitFor({ state: "attached" });
  return { context, frame };
}

const visible = (frame, id) => frame.getByTestId(id).isVisible();

test("clicks switch tabs, open and close a menu, and swap captured story states", async () => {
  const { context, frame } = await open({
    viewport: { width: 1280, height: 800 },
  });
  try {
    // The author's script ran, in an opaque origin.
    assert.equal(
      await frame.locator("body").getAttribute("data-author-ran"),
      "null",
    );

    assert.equal(await visible(frame, "panel-one"), true);
    assert.equal(await visible(frame, "panel-two"), false);
    await frame.getByTestId("tab-two").click();
    assert.equal(await visible(frame, "panel-one"), false);
    assert.equal(await visible(frame, "panel-two"), true);
    assert.equal(
      await frame.getByTestId("tab-two").getAttribute("aria-selected"),
      "true",
    );

    const button = frame.getByTestId("menu-button");
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    await button.click();
    assert.equal(await visible(frame, "menu"), true);
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    await button.press("Escape");
    assert.equal(await visible(frame, "menu"), false);
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    await button.click();
    assert.equal(await visible(frame, "menu"), true);
    await frame.getByTestId("outside").click();
    assert.equal(await visible(frame, "menu"), false);

    // Two captured stories as the closed and open states of one group.
    const rail = frame.locator('nav[data-kit-state="rail:closed"]');
    const dialog = frame.locator('[role="dialog"][data-kit-state="rail:open"]');
    assert.equal(await rail.isVisible(), true);
    assert.equal(await dialog.isVisible(), false);
    // On one of the captured story's own links: it switches state and does
    // not navigate the frame away.
    await rail.getByRole("link", { name: "Settings" }).click();
    assert.equal(await rail.isVisible(), false);
    assert.equal(await dialog.isVisible(), true);
    await dialog.click();
    assert.equal(await rail.isVisible(), true);
  } finally {
    await context.close();
  }
});

test("taps work the same at 390×844 on a touch screen", async () => {
  const { context, frame } = await open({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await frame.getByTestId("tab-two").tap();
    assert.equal(await visible(frame, "panel-two"), true);
    assert.equal(await visible(frame, "panel-one"), false);
    await frame.getByTestId("menu-button").tap();
    assert.equal(await visible(frame, "menu"), true);
    await frame.getByTestId("outside").tap();
    assert.equal(await visible(frame, "menu"), false);
  } finally {
    await context.close();
  }
});

const AFTER_FRAGMENT = `<button data-kit-set="save:loading" data-testid="save-btn">Save</button>
<button data-kit-set="save:idle" data-testid="reset-btn">Reset</button>
<div data-kit-state="save:idle" data-testid="save-idle">Idle</div>
<div data-kit-state="save:loading" data-kit-after="60:done" data-testid="save-loading" hidden>Saving…</div>
<div data-kit-state="save:done" data-testid="save-done" hidden>Saved</div>

<div data-kit-state="boot:initial" data-kit-after="60:changed" data-testid="boot-initial">Initial</div>
<div data-kit-state="boot:changed" data-testid="boot-changed" hidden>Changed</div>

<button data-kit-set="cross:go" data-testid="cross-btn">Cross</button>
<button data-kit-set="cross:idle" data-testid="cross-reset">Cross Reset</button>
<div data-kit-state="cross:idle" data-testid="cross-idle">Cross Idle</div>
<div data-kit-state="cross:go" data-kit-after="60:toast:shown" data-testid="cross-go" hidden>Cross Go</div>
<div data-kit-state="toast:hidden" data-testid="toast-hidden">No toast</div>
<div data-kit-state="toast:shown" data-testid="toast-shown" hidden>Toast shown</div>

<button data-kit-set="clamp:go" data-testid="clamp-btn">Clamp</button>
<div data-kit-state="clamp:idle" data-testid="clamp-idle">Clamp Idle</div>
<div data-kit-state="clamp:go" data-kit-after="10:done" data-testid="clamp-go" hidden>Clamp Go</div>
<div data-kit-state="clamp:done" data-testid="clamp-done" hidden>Clamp Done</div>

<button data-kit-set="bad:a" data-testid="bad-a-btn">Bad A</button>
<button data-kit-set="bad:b" data-testid="bad-b-btn">Bad B</button>
<button data-kit-set="bad:c" data-testid="bad-c-btn">Bad C</button>
<div data-kit-state="bad:idle" data-testid="bad-idle">Bad Idle</div>
<div data-kit-state="bad:a" data-kit-after="abc:done" data-testid="bad-a" hidden>Bad A</div>
<div data-kit-state="bad:b" data-kit-after="" data-testid="bad-b" hidden>Bad B</div>
<div data-kit-state="bad:c" data-kit-after="100:" data-testid="bad-c" hidden>Bad C</div>
<div data-kit-state="bad:done" data-testid="bad-done" hidden>Bad Done</div>
<script>document.body.setAttribute("data-after-ready", "1");</script>`;

const afterHtml = compose(kit, {
  frame: "route:orchestrator@1280",
  slots: [{ name: "main", content: AFTER_FRAGMENT }],
});
const afterHost = `<!doctype html><iframe sandbox="allow-scripts" style="width:100%;height:100vh;border:0" srcdoc="${afterHtml
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")}"></iframe>`;

async function openAfter({ fakeClock = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  if (fakeClock) {
    await page.clock.install({ time: 1000 });
    await page.clock.pauseAt(1000);
  }
  await page.setContent(afterHost);
  const frame = page.frameLocator("iframe");
  await frame.locator("body[data-after-ready]").waitFor({ state: "attached" });
  return { context, page, frame, errors };
}

test("data-kit-after transitions on user action, cancels on reset, skips boot, supports cross-group, clamps delay, and ignores malformed values", async () => {
  const { context, page, frame, errors } = await openAfter({ fakeClock: true });
  try {
    // Initial boot does NOT auto-fire data-kit-after on an initially visible state.
    assert.equal(await visible(frame, "boot-initial"), true);
    assert.equal(await visible(frame, "boot-changed"), false);
    await page.clock.runFor(500);
    assert.equal(await visible(frame, "boot-initial"), true);
    assert.equal(await visible(frame, "boot-changed"), false);

    // Click -> loading -> auto-transition to done -> Reset back to idle.
    assert.equal(await visible(frame, "save-idle"), true);
    await frame.getByTestId("save-btn").click();
    assert.equal(await visible(frame, "save-loading"), true);
    assert.equal(await visible(frame, "save-done"), false);
    await page.clock.runFor(59);
    assert.equal(await visible(frame, "save-loading"), true);
    assert.equal(await visible(frame, "save-done"), false);
    await page.clock.runFor(1);
    assert.equal(await visible(frame, "save-loading"), false);
    assert.equal(await visible(frame, "save-done"), true);
    await frame.getByTestId("reset-btn").click();
    assert.equal(await visible(frame, "save-idle"), true);
    assert.equal(await visible(frame, "save-done"), false);

    // Rapid Reset before delay cancels pending timer so done never overwrites idle.
    await frame.getByTestId("save-btn").click();
    assert.equal(await visible(frame, "save-loading"), true);
    await page.clock.runFor(30);
    await frame.getByTestId("reset-btn").click();
    assert.equal(await visible(frame, "save-idle"), true);
    await page.clock.runFor(500);
    assert.equal(await visible(frame, "save-idle"), true);
    assert.equal(await visible(frame, "save-done"), false);

    // Delay below 50ms is clamped to 50ms.
    await frame.getByTestId("clamp-btn").click();
    assert.equal(await visible(frame, "clamp-go"), true);
    await page.clock.runFor(49);
    assert.equal(await visible(frame, "clamp-go"), true);
    assert.equal(await visible(frame, "clamp-done"), false);
    await page.clock.runFor(1);
    assert.equal(await visible(frame, "clamp-done"), true);

    // Cross-group data-kit-after="<ms>:<otherGroup>:<state>" transitions the target group.
    assert.equal(await visible(frame, "toast-hidden"), true);
    assert.equal(await visible(frame, "toast-shown"), false);
    await frame.getByTestId("cross-btn").click();
    assert.equal(await visible(frame, "cross-go"), true);
    await page.clock.runFor(60);
    assert.equal(await visible(frame, "toast-hidden"), false);
    assert.equal(await visible(frame, "toast-shown"), true);

    // Malformed data-kit-after values do not throw or break state switching.
    for (const id of ["a", "b", "c"]) {
      await frame.getByTestId(`bad-${id}-btn`).click();
      assert.equal(await visible(frame, `bad-${id}`), true);
      await page.clock.runFor(500);
      assert.equal(await visible(frame, `bad-${id}`), true);
      assert.equal(await visible(frame, "bad-done"), false);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("data-kit-after fires with the real browser clock in a sandboxed iframe", async () => {
  const { context, frame, errors } = await openAfter({ fakeClock: false });
  try {
    await frame.getByTestId("save-btn").click();
    assert.equal(await visible(frame, "save-loading"), true);
    await frame.getByTestId("save-done").waitFor({ state: "visible" });
    assert.equal(await visible(frame, "save-loading"), false);
    await frame.getByTestId("reset-btn").click();
    assert.equal(await visible(frame, "save-idle"), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ── #30658: multi-target set, open/close, reset, forms, bindings, filters ──

const RICH_FRAGMENT = `<button data-kit-set="modal:closed toast:saved row:visible" data-testid="save-all">Save all</button>
<button data-kit-set="modal:open" data-testid="modal-open">Open modal</button>
<div data-kit-state="modal:open" data-testid="modal-open-state" hidden>Modal</div>
<div data-kit-state="modal:closed" data-testid="modal-closed-state">No modal</div>
<div data-kit-state="toast:none" data-testid="toast-none">No toast</div>
<div data-kit-state="toast:saved" data-kit-after="80:toast:gone" data-testid="toast-saved" hidden>Saved</div>
<div data-kit-state="toast:gone" data-testid="toast-gone" hidden>Toast gone</div>
<div data-kit-state="row:hidden" data-testid="row-hidden">No row</div>
<div data-kit-state="row:visible" data-testid="row-visible" hidden>New row</div>
<button data-kit-set="label:two words" data-testid="spaced">Spaced</button>
<div data-kit-state="label:one" data-testid="label-one">One</div>
<div data-kit-state="label:two words" data-testid="label-two" hidden>Two words</div>

<button data-kit-open="dialog" data-testid="dialog-open">Open dialog</button>
<div id="dialog" data-testid="dialog" hidden style="position:fixed;inset:0;background:rgba(0,0,0,.4)">
  <div data-testid="dialog-box" style="margin:120px auto;width:200px;background:#fff">Dialog body
    <button data-kit-close="dialog" data-testid="dialog-close">Close</button>
  </div>
</div>

<form data-kit-submit="form:saving" data-kit-invalid="form:error" data-testid="form">
  <input name="name" required data-testid="name" data-kit-bind="name">
  <button type="submit" data-testid="submit">Create</button>
</form>
<p data-kit-state="form:idle" data-testid="form-idle">Idle</p>
<p data-kit-state="form:error" data-testid="form-error" hidden>Name is required</p>
<p data-kit-state="form:saving" data-testid="form-saving" hidden>Saving</p>
<p>Hello, <b data-kit-text="name" data-testid="name-text">stranger</b></p>
<p data-kit-when="name" data-testid="name-when" hidden>Has a name</p>
<p data-kit-when-empty="name" data-testid="name-empty">No name yet</p>
<label><input type="checkbox" data-kit-bind="agree" data-testid="agree"> Agree</label>
<p data-kit-when="agree" data-testid="agree-when" hidden>Agreed</p>

<input type="search" data-kit-filter="rules" data-kit-bind="q" data-testid="filter">
<p data-testid="q-text">Searching for <span data-kit-text="q" data-testid="q">everything</span></p>
<ul id="rules">
  <li data-kit-item data-testid="item-prod">Production deploy cap</li>
  <li data-kit-item data-testid="item-staging">Staging runner budget</li>
  <li data-kit-item="nightly digest cron" data-testid="item-nightly">Nightly</li>
  <li data-kit-empty data-testid="list-empty" hidden>No rules match</li>
</ul>
<button data-kit-reset data-testid="reset-all">Reset all</button>
<button data-kit-reset="toast" data-testid="reset-toast">Reset toast</button>
<script>document.body.setAttribute("data-rich-ready", "1");</script>`;

const richHtml = compose(kit, {
  frame: "route:orchestrator@1280",
  slots: [{ name: "main", content: RICH_FRAGMENT }],
});
const richHost = `<!doctype html><iframe sandbox="allow-scripts" style="width:100%;height:100vh;border:0" srcdoc="${richHtml
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")}"></iframe>`;

async function openRich({ fakeClock = true, viewport, touch = false } = {}) {
  const context = await browser.newContext({
    viewport: viewport ?? { width: 1280, height: 800 },
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  if (fakeClock) {
    await page.clock.install({ time: 1000 });
    await page.clock.pauseAt(1000);
  }
  await page.setContent(richHost);
  const frame = page.frameLocator("iframe");
  await frame.locator("body[data-rich-ready]").waitFor({ state: "attached" });
  return { context, page, frame, errors };
}

test("a multi-target data-kit-set switches three groups in one click; their data-kit-after chain runs and a re-trigger restarts it", async () => {
  const { context, page, frame, errors } = await openRich();
  try {
    await frame.getByTestId("modal-open").click();
    assert.equal(await visible(frame, "modal-open-state"), true);
    await frame.getByTestId("save-all").click();
    assert.equal(await visible(frame, "modal-open-state"), false);
    assert.equal(await visible(frame, "modal-closed-state"), true);
    assert.equal(await visible(frame, "toast-saved"), true);
    assert.equal(await visible(frame, "toast-none"), false);
    assert.equal(await visible(frame, "row-visible"), true);
    assert.equal(await visible(frame, "row-hidden"), false);
    // The toast's chain: 80 ms on, it is gone; a second click part way
    // through starts its 80 ms again.
    await page.clock.runFor(60);
    await frame.getByTestId("save-all").click();
    await page.clock.runFor(60);
    assert.equal(await visible(frame, "toast-saved"), true);
    await page.clock.runFor(20);
    assert.equal(await visible(frame, "toast-gone"), true);
    // Reset of one group cancels nothing else and puts it back.
    await frame.getByTestId("save-all").click();
    await frame.getByTestId("reset-toast").click();
    assert.equal(await visible(frame, "toast-none"), true);
    await page.clock.runFor(500);
    assert.equal(await visible(frame, "toast-none"), true);
    assert.equal(await visible(frame, "row-visible"), true);
    // A single pair whose state has a space still reads as one pair.
    await frame.getByTestId("spaced").click();
    assert.equal(await visible(frame, "label-two"), true);
    assert.equal(await visible(frame, "label-one"), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("data-kit-open only opens and data-kit-close only closes; Esc and the backdrop close what was opened", async () => {
  const { context, frame, errors } = await openRich({ fakeClock: false });
  try {
    const opener = frame.getByTestId("dialog-open");
    assert.equal(await opener.getAttribute("aria-expanded"), "false");
    await opener.click();
    assert.equal(await visible(frame, "dialog"), true);
    assert.equal(await opener.getAttribute("aria-expanded"), "true");
    // A second click on the opener keeps it open (it is not a toggle):
    // the dialog covers the page, so it is dispatched.
    await opener.dispatchEvent("click");
    assert.equal(await visible(frame, "dialog"), true);
    // A click in its content keeps it; its close button closes it.
    await frame.getByTestId("dialog-box").click({ position: { x: 4, y: 4 } });
    assert.equal(await visible(frame, "dialog"), true);
    await frame.getByTestId("dialog-close").click();
    assert.equal(await visible(frame, "dialog"), false);
    // Esc closes it, and the focus goes back to its opener.
    await opener.click();
    await frame.getByTestId("dialog-close").press("Escape");
    assert.equal(await visible(frame, "dialog"), false);
    // A click on the backdrop (the element itself, not its content).
    await opener.click();
    await frame.getByTestId("dialog").click({ position: { x: 10, y: 10 } });
    assert.equal(await visible(frame, "dialog"), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a data-kit-submit form: empty and required, it goes to data-kit-invalid, never to saving; filled, it saves without reloading", async () => {
  const { context, frame, errors } = await openRich({ fakeClock: false });
  try {
    await frame.getByTestId("submit").click();
    assert.equal(await visible(frame, "form-error"), true);
    assert.equal(await visible(frame, "form-saving"), false);
    assert.equal(await visible(frame, "form-idle"), false);
    await frame.getByTestId("name").fill("Ada");
    await frame.getByTestId("submit").click();
    assert.equal(await visible(frame, "form-saving"), true);
    assert.equal(await visible(frame, "form-error"), false);
    // The frame did not navigate: the page's own marker is still there.
    await frame.locator("body[data-rich-ready]").waitFor({ state: "attached" });
    // Enter in the field submits the same way.
    await frame.getByTestId("reset-all").click();
    assert.equal(await visible(frame, "form-idle"), true);
    await frame.getByTestId("name").press("Enter");
    assert.equal(await visible(frame, "form-error"), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("typing filters [data-kit-item] rows live, shows [data-kit-empty] at none, mirrors data-kit-bind; data-kit-reset restores the page as it loaded", async () => {
  const { context, frame, errors } = await openRich({ fakeClock: false });
  try {
    const filter = frame.getByTestId("filter");
    await filter.fill("STAG");
    assert.equal(await visible(frame, "item-staging"), true);
    assert.equal(await visible(frame, "item-prod"), false);
    assert.equal(await visible(frame, "item-nightly"), false);
    assert.equal(await visible(frame, "list-empty"), false);
    assert.equal(await frame.getByTestId("q").textContent(), "STAG");
    // The attribute's own value is searched when it has one.
    await filter.fill("cron");
    assert.equal(await visible(frame, "item-nightly"), true);
    await filter.fill("zzz");
    for (const id of ["item-prod", "item-staging", "item-nightly"])
      assert.equal(await visible(frame, id), false);
    assert.equal(await visible(frame, "list-empty"), true);

    // Bindings: text, when and when-empty; a checkbox's when.
    await frame.getByTestId("name").fill("Grace");
    assert.equal(await frame.getByTestId("name-text").textContent(), "Grace");
    assert.equal(await visible(frame, "name-when"), true);
    assert.equal(await visible(frame, "name-empty"), false);
    await frame.getByTestId("agree").check();
    assert.equal(await visible(frame, "agree-when"), true);
    // Empty again: the element's own text comes back.
    await frame.getByTestId("name").fill("");
    assert.equal(
      await frame.getByTestId("name-text").textContent(),
      "stranger",
    );
    await frame.getByTestId("name").fill("Grace");
    await frame.getByTestId("save-all").click();
    await frame.getByTestId("dialog-open").click();

    await frame.getByTestId("reset-all").dispatchEvent("click");
    assert.equal(await filter.inputValue(), "");
    assert.equal(await frame.getByTestId("name").inputValue(), "");
    assert.equal(await frame.getByTestId("agree").isChecked(), false);
    for (const id of ["item-prod", "item-staging", "item-nightly"])
      assert.equal(await visible(frame, id), true);
    assert.equal(await visible(frame, "list-empty"), false);
    assert.equal(await frame.getByTestId("q").textContent(), "everything");
    assert.equal(
      await frame.getByTestId("name-text").textContent(),
      "stranger",
    );
    assert.equal(await visible(frame, "name-when"), false);
    assert.equal(await visible(frame, "name-empty"), true);
    assert.equal(await visible(frame, "agree-when"), false);
    assert.equal(await visible(frame, "dialog"), false);
    assert.equal(await visible(frame, "toast-none"), true);
    assert.equal(await visible(frame, "row-hidden"), true);
    assert.equal(await visible(frame, "modal-closed-state"), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("window.__designKitRuntime reads, sets and resets groups and says each change", async () => {
  const { context, page, errors } = await openRich({ fakeClock: false });
  try {
    const frame = page.frames()[1];
    const groups = await frame.evaluate(() =>
      window.__designKitRuntime.groups(),
    );
    assert.deepEqual(
      groups.find((g) => g.group === "form"),
      { group: "form", states: ["idle", "error", "saving"], active: "idle" },
    );
    const said = await frame.evaluate(
      () =>
        new Promise((done) => {
          window.addEventListener("design-kit:states", () => done(true), {
            once: true,
          });
          window.__designKitRuntime.set("form", "saving");
        }),
    );
    assert.equal(said, true);
    assert.equal(
      await frame.evaluate(
        () =>
          window.__designKitRuntime.groups().find((g) => g.group === "form")
            .active,
      ),
      "saving",
    );
    // An unknown group or state changes nothing.
    assert.equal(
      await frame.evaluate(() => window.__designKitRuntime.set("form", "nope")),
      false,
    );
    await frame.evaluate(() => window.__designKitRuntime.reset());
    assert.equal(
      await frame.evaluate(
        () =>
          window.__designKitRuntime.groups().find((g) => g.group === "form")
            .active,
      ),
      "idle",
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("at 390×844 on a touch screen, taps drive the multi-target set, the dialog and the filter", async () => {
  const { context, frame, errors } = await openRich({
    fakeClock: false,
    viewport: { width: 390, height: 844 },
    touch: true,
  });
  try {
    await frame.getByTestId("save-all").tap();
    assert.equal(await visible(frame, "row-visible"), true);
    await frame.getByTestId("dialog-open").tap();
    assert.equal(await visible(frame, "dialog"), true);
    await frame.getByTestId("dialog-close").tap();
    assert.equal(await visible(frame, "dialog"), false);
    await frame.getByTestId("filter").fill("prod");
    assert.equal(await visible(frame, "item-staging"), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// #30658: what the page shows before a click is its HTML as written, with or
// without the behaviour script, even where a page is not tidy: a group with
// two visible states, a tab box whose second panel is the one shown, a
// native dialog written closed, and a hidden target whose own CSS sets a
// display. Reset puts each back as it loaded, binds included.
const BOOT_FRAGMENT = `<style>.modal{display:flex}</style>
<p data-kit-state="v:a" data-testid="v-a">A</p>
<p data-kit-state="v:b" data-testid="v-b">B</p>
<button data-kit-set="v:a" data-testid="v-set">A only</button>
<div data-kit-tabs>
  <button data-kit-tab="one" data-testid="t-one">One</button>
  <button data-kit-tab="two" class="current" data-testid="t-two">Two</button>
  <section data-kit-panel="one" data-state="inactive" data-testid="p-one" hidden>First</section>
  <section data-kit-panel="two" data-state="active" data-testid="p-two">Second</section>
</div>
<button data-kit-toggle="menu" data-testid="menu-btn">Menu</button>
<ul id="menu" data-testid="menu"><li>Written open</li></ul>
<button data-kit-open="dlg" data-testid="dlg-open">Open dialog</button>
<dialog id="dlg" data-testid="dlg"><button data-kit-close="dlg">Close</button></dialog>
<button data-kit-open="sheet" data-testid="sheet-open">Open sheet</button>
<div id="sheet" class="modal" data-testid="sheet" hidden>Sheet</div>
<form>
  <input data-kit-bind="n" value="Ada" data-testid="name">
</form>
<b data-kit-text="n" data-testid="hello">stranger</b>
<i data-kit-when-empty="n" data-testid="no-name">no name</i>
<button data-kit-reset data-testid="reset-all">Reset</button>`;

const bootHtml = compose(kit, {
  frame: "route:orchestrator@1280",
  slots: [{ name: "main", content: BOOT_FRAGMENT }],
});
const withoutScript = bootHtml.replace(
  /<script data-kit-behaviours>[\s\S]*?<\/script>\n?/,
  "",
);
const BOOT_IDS = [
  "menu",
  "v-a",
  "v-b",
  "p-one",
  "p-two",
  "dlg",
  "sheet",
  "hello",
  "no-name",
];

async function bootPage(source) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  await page.setContent(
    `<!doctype html><iframe sandbox="allow-scripts" style="width:100%;height:100vh;border:0" srcdoc="${source
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")}"></iframe>`,
  );
  const frame = page.frameLocator("iframe");
  await frame.getByTestId("reset-all").waitFor({ state: "attached" });
  const seen = async () => {
    const out = {};
    for (const id of BOOT_IDS) {
      const el = frame.getByTestId(id);
      out[id] = {
        visible: await el.isVisible(),
        text: await el.textContent(),
        state: await el.getAttribute("data-state"),
      };
    }
    return out;
  };
  return { context, page, frame, seen };
}

test("before a click a page shows its HTML as written, script or none, and Reset brings that back", async () => {
  assert.ok(bootHtml.includes("<script data-kit-behaviours>"));
  assert.notEqual(withoutScript, bootHtml);
  const bare = await bootPage(withoutScript);
  const live = await bootPage(bootHtml);
  try {
    await live.page
      .frames()[1]
      .waitForFunction(() => Boolean(window.__designKitRuntime));
    const asWritten = await bare.seen();
    assert.equal(asWritten["v-a"].visible && asWritten["v-b"].visible, true);
    assert.equal(asWritten["p-two"].visible, true);
    assert.equal(asWritten.dlg.visible, false);
    assert.equal(asWritten.sheet.visible, false);
    assert.deepEqual(await live.seen(), asWritten);

    // A Reset on the page as loaded changes nothing; a closed dialog stays shut.
    await live.frame.getByTestId("reset-all").click();
    assert.deepEqual(await live.seen(), asWritten);

    // Change everything, then Reset.
    await live.frame.getByTestId("v-set").click();
    await live.frame.getByTestId("t-one").click();
    await live.frame.getByTestId("dlg-open").click();
    assert.equal(await live.frame.getByTestId("dlg").isVisible(), true);
    await live.frame.getByTestId("dlg").press("Escape");
    await live.frame.getByTestId("sheet-open").click();
    await live.frame.getByTestId("name").fill("Bob");
    assert.equal(await live.frame.getByTestId("hello").textContent(), "Bob");
    assert.equal(await live.frame.getByTestId("sheet").isVisible(), true);
    // Reset says its change (design-kit:states) only after the form's own
    // reset event has had its turn, which is queued first.
    const inner = live.page.frames()[1];
    await inner.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    await inner.evaluate(() => {
      window.__said = new Promise((done) =>
        window.addEventListener("design-kit:states", done, { once: true }),
      );
    });
    await live.frame.getByTestId("reset-all").click();
    await inner.evaluate(() => window.__said.then(() => true));
    assert.deepEqual(await live.seen(), asWritten);
    assert.equal(await live.frame.getByTestId("name").inputValue(), "Ada");
    // What was written open stays open on a click elsewhere, after Reset as
    // as loaded.
    await live.frame.getByTestId("v-a").click();
    assert.equal(await live.frame.getByTestId("menu").isVisible(), true);
  } finally {
    await bare.context.close();
    await live.context.close();
  }
});
