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
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium } from "@playwright/test";

import { mount } from "../helpers/twin-canvas.mjs";

const COUNT = 120;
const ROWS = "<div><span>Order</span><b>1</b></div>".repeat(2_500);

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
