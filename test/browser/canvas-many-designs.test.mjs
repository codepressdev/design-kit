/**
 * A canvas of many large designs opens whole (#33436): each is drawn, once,
 * and the page throws nothing. It counts what is done, not how long it takes.
 *
 * Each still copy waits until React has drawn what the one before left behind
 * (`AfterUpdates` in PlanCanvas.tsx). A copy drawn together with that leaves
 * its own, and React throws at the 51st in a row, which empties the canvas. With
 * up to four copies a turn (#35582) it takes more than 100 designs, each longer
 * to draw than a frame lasts. The unit test of the same is packages/ui's
 * PlanCanvas.manyPages.test.tsx.
 *
 * And with 48 designs, those a pan or a zoom brings into view just after
 * opening are drawn on the way, and none is left empty.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium, webkit } from "@playwright/test";

import { mount } from "../helpers/twin-canvas.mjs";

const COUNT = 120;
const ROWS = "<div><span>Order</span><b>1</b></div>".repeat(600);

test("Chromium: 120 large designs opened at once are each drawn, once, with no page error (#33436)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Each still copy is a shadow root of its own.
    await page.addInitScript(() => {
      window.__copies = 0;
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) {
        if (this.dataset?.testid === "plan-canvas-twin") window.__copies += 1;
        return attach.call(this, options);
      };
    });
    const pages = Array.from({ length: COUNT }, (_, n) => ({
      key: `d${n}`,
      title: `Design ${n}`,
      html: `<!doctype html><html><body><h2>Design ${n}</h2>${ROWS}</body></html>`,
      viewport: { width: 300, height: 200 },
      placement: { x: (n % 20) * 340, y: Math.floor(n / 20) * 260 },
    }));
    const opened = mount(page, { pages }, undefined, 0.25);
    const drawn = page.waitForFunction(
      (count) => {
        let whole = 0;
        for (const card of document.querySelectorAll("[data-page-key]")) {
          const copy = card.querySelector('[data-testid="plan-canvas-twin"]');
          const heading = copy?.shadowRoot?.querySelector("h2");
          if (
            heading?.textContent === `Design ${card.dataset.pageKey.slice(1)}`
          )
            whole += 1;
        }
        return whole === count;
      },
      COUNT,
      { polling: 100 },
    );
    // A page error ends the wait: nothing is drawn after one.
    await Promise.race([
      Promise.all([opened, drawn]),
      page.waitForEvent("pageerror", { timeout: 0 }),
    ]).catch((error) => {
      if (errors.length === 0) throw error;
    });
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.__copies), COUNT);
  } finally {
    await browser.close();
  }
});

/** Designs in rows of `columns`. Every third fills in the rest by a script.
 *  Small ones, in a small window: WebKit without a GPU paints each step of a
 *  pan or a zoom for as long as what is in view is large. */
const many = (length = 48, columns = 8) =>
  Array.from({ length }, (_, n) => ({
    key: `d${n}`,
    title: `Design ${n}`,
    html: `<!doctype html><html><body><h2>Design ${n}</h2>${"<p>Row</p>".repeat(60)}${n % 3 ? "" : '<p id="late"></p><script>document.getElementById("late").textContent = "By script"</script>'}</body></html>`,
    viewport: { width: 320, height: 200 },
    placement: { x: (n % columns) * 350, y: Math.floor(n / columns) * 230 },
  }));

/** In the page: the designs in view, and those of them that show nothing. */
const watch = () => {
  const drawn = (card) =>
    card.dataset.revealed === "true" ||
    (!card.querySelector('[data-testid="plan-canvas-placeholder"]') &&
      !!card
        .querySelector('[data-testid="plan-canvas-twin"]')
        ?.shadowRoot?.querySelector("h2"));
  window.__cards = () => {
    const inView = [...document.querySelectorAll("[data-page-key]")].filter(
      (card) => {
        const box = card.getBoundingClientRect();
        return (
          box.right > 0 &&
          box.bottom > 0 &&
          box.x < innerWidth &&
          box.y < innerHeight
        );
      },
    );
    return {
      inView: inView.map((card) => card.dataset.pageKey),
      empty: inView
        .filter((card) => !drawn(card))
        .map((card) => card.dataset.pageKey),
    };
  };
  window.__wheel = (init) =>
    document.querySelector('[data-testid="plan-canvas"]').dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: 320,
        clientY: 200,
        ...init,
      }),
    );
};

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: designs a steady pan brings into view just after opening are drawn while it goes on`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 640, height: 400 },
      });
      await page.addInitScript(watch);
      await mount(page, { pages: many(120, 12) }, undefined, 0.5);
      // One step of the pan each frame, so it never rests. It counts steps, not
      // time: with none drawn on the way, it ends at the last design.
      const got = await page.evaluate(async () => {
        // In view from the start, or drawn before the pan: not drawn on the way.
        const before = new Set(window.__cards().inView);
        for (const twin of document.querySelectorAll(
          '[data-testid="plan-canvas-twin"]',
        ))
          before.add(twin.closest("[data-page-key]").dataset.pageKey);
        for (let step = 0; step < 400; step += 1) {
          window.__wheel({ deltaX: 1, deltaY: 4 });
          await new Promise(requestAnimationFrame);
          const { inView, empty } = window.__cards();
          const come = inView.filter(
            (key) => !before.has(key) && !empty.includes(key),
          );
          if (come.length > 1) return come;
        }
        return [];
      });
      assert.ok(got.length > 1);
    } finally {
      await browser.close();
    }
  });

  test(`${name}: no design a zoom out brings into view is left an empty box, also one its script fills in`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 640, height: 400 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(watch);
      await mount(page, { pages: many() }, undefined, 2);
      const came = await page.evaluate(async () => {
        const first = window.__cards().inView.length;
        for (let step = 0; step < 15; step += 1) {
          window.__wheel({ ctrlKey: true, deltaY: 24 });
          await new Promise(requestAnimationFrame);
        }
        return window.__cards().inView.length - first;
      });
      assert.ok(came > 10);
      await page.waitForSelector(
        '[data-testid="plan-canvas"][data-scale="0.25"]',
      );
      await page.waitForFunction(() => window.__cards().empty.length === 0);
      // And stay so as their scripts' part comes in.
      await page.waitForFunction(() =>
        window
          .__cards()
          .inView.every(
            (key) =>
              Number(key.slice(1)) % 3 !== 0 ||
              document
                .querySelector(`[data-page-key="${key}"]`)
                .querySelector('[data-testid="plan-canvas-twin"]')
                ?.shadowRoot?.querySelector("#late")?.textContent ===
                "By script",
          ),
      );
      assert.deepEqual(await page.evaluate(() => window.__cards().empty), []);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}
