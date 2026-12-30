import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadCanvas } from "./helpers/canvas.mjs";

/**
 * #36554: pages that are ready together are shown one at a time
 * (`createPageTurns`). The test says when the browser has painted.
 */

const canvas = await loadCanvas();

function setup(t, order) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Lets the first turn's zero timer and the promises behind it run. */
  const flush = async () => {
    for (let step = 0; step < 6; step += 1) await Promise.resolve();
    t.mock.timers.tick(0);
    for (let step = 0; step < 6; step += 1) await Promise.resolve();
  };
  const shown = [];
  const paints = [];
  const turns = canvas.createPageTurns({
    rank: (key) => order.indexOf(key),
    painted: () =>
      new Promise((resolve, reject) => paints.push({ resolve, reject })),
  });
  const ask = (key, wanted) =>
    turns
      .take(key, wanted)
      .then((turn) => shown.push(turn ? key : `${key} dropped`));
  return { turns, shown, paints, ask, flush };
}

describe("createPageTurns", () => {
  it("gives the first turn to the page in view, and each next one after a paint", async (t) => {
    const { turns, shown, paints, ask, flush } = setup(t, [
      "view",
      "near",
      "far",
    ]);
    for (const key of ["far", "near", "view"]) void ask(key);
    await flush();
    assert.deepEqual(shown, ["view"]);
    assert.equal(turns.waiting, 2);
    paints[0].resolve();
    await flush();
    assert.deepEqual(shown, ["view", "near"]);
    paints[1].resolve();
    await flush();
    assert.deepEqual(shown, ["view", "near", "far"]);
    paints[2].resolve();
    await flush();
    // Idle again: one that asks later does not wait for anyone.
    void ask("near");
    await flush();
    assert.equal(shown.at(-1), "near");
  });

  it("takes a page that comes into view while it waits next", async (t) => {
    const order = ["a", "b", "c"];
    const { shown, paints, ask, flush } = setup(t, order);
    for (const key of ["a", "b", "c"]) void ask(key);
    await flush();
    order.unshift(order.pop());
    paints[0].resolve();
    await flush();
    assert.deepEqual(shown, ["a", "c"]);
  });

  it("passes over a page closed while it waited, and goes on when a page's paint fails", async (t) => {
    const { shown, paints, ask, flush } = setup(t, ["a", "b", "c"]);
    let open = true;
    void ask("a");
    void ask("b", () => open);
    void ask("c");
    await flush();
    open = false;
    // Page a failed to show: its turn ends all the same.
    paints[0].reject(new Error("no paint"));
    await flush();
    assert.deepEqual(shown, ["a", "b dropped", "c"]);
  });
});

describe("afterPagePaint", () => {
  const withPage = async (t, { hidden, frame }, run) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    globalThis.document = { hidden };
    globalThis.requestAnimationFrame = frame;
    try {
      await run();
    } finally {
      delete globalThis.document;
      delete globalThis.requestAnimationFrame;
    }
  };
  const settled = (promise) => {
    const state = { done: false };
    void promise.then(() => (state.done = true));
    return state;
  };
  const tick = async (t, ms) => {
    t.mock.timers.tick(ms);
    await Promise.resolve();
    await Promise.resolve();
  };

  it("waits two frames, or no longer than its limit when no frame comes", async (t) => {
    const frames = [];
    await withPage(
      t,
      { hidden: false, frame: (run) => frames.push(run) },
      async () => {
        const drawn = settled(canvas.afterPagePaint());
        frames.shift()();
        await tick(t, 0);
        assert.equal(drawn.done, false);
        frames.shift()();
        await tick(t, 0);
        assert.equal(drawn.done, true);

        const stalled = settled(canvas.afterPagePaint());
        await tick(t, canvas.PAGE_TURN_MAX_MS - 1);
        assert.equal(stalled.done, false);
        await tick(t, 1);
        assert.equal(stalled.done, true);
      },
    );
  });

  it("does not wait for a frame in a hidden tab", async (t) => {
    await withPage(t, { hidden: true, frame: () => {} }, async () => {
      const drawn = settled(canvas.afterPagePaint());
      await tick(t, 0);
      assert.equal(drawn.done, true);
    });
  });
});
