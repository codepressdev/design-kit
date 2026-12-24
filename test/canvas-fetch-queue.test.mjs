import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadCanvas } from "./helpers/canvas.mjs";

/**
 * #30018: the order a canvas reads its pages' HTML in, a few at a time
 * (`createPlanFetchQueue`, `planFetchRanks`). Promises only: no timers.
 */

const canvas = await loadCanvas();

/** Lets the queue's microtask and the fetches' settles run. */
const flush = async () => {
  for (let step = 0; step < 6; step += 1) await Promise.resolve();
};

/** A fetch per key that settles only when told. */
function held() {
  const open = new Map();
  const started = [];
  const state = { inFlight: 0, most: 0 };
  const run =
    (key, fail = false) =>
    () =>
      new Promise((resolve, reject) => {
        started.push(key);
        state.inFlight += 1;
        state.most = Math.max(state.most, state.inFlight);
        open.set(key, () => {
          open.delete(key);
          state.inFlight -= 1;
          if (fail) reject(new Error("403"));
          else resolve();
        });
      });
  const settle = async (key) => {
    open.get(key)();
    await flush();
  };
  return { run, started, state, open, settle };
}

describe("createPlanFetchQueue", () => {
  it("runs at most `concurrency` at once, the lowest rank first, all added in one go ranked together", async () => {
    const ranks = new Map([
      ["far", 9],
      ["mid", 5],
      ["near", 1],
    ]);
    const queue = canvas.createPlanFetchQueue({
      concurrency: 2,
      rank: (key) => ranks.get(key) ?? Infinity,
    });
    const fetches = held();
    for (const key of ["far", "mid", "near"]) queue.add(key, fetches.run(key));
    await flush();
    assert.deepEqual(fetches.started, ["near", "mid"]);
    assert.equal(queue.active, 2);
    assert.equal(queue.queued, 1);
    await fetches.settle("near");
    assert.deepEqual(fetches.started, ["near", "mid", "far"]);
    assert.equal(fetches.state.most, 2);
  });

  it("reads the rank again when a slot frees: a page jumped to is taken next", async () => {
    let ranks = canvas.planFetchRanks(
      Array.from({ length: 10 }, (_, at) => `p${at}`),
    );
    const queue = canvas.createPlanFetchQueue({
      concurrency: 2,
      rank: (key) => ranks.get(key) ?? Infinity,
    });
    const fetches = held();
    for (let at = 0; at < 10; at += 1)
      queue.add(`p${at}`, fetches.run(`p${at}`));
    await flush();
    assert.deepEqual(fetches.started, ["p0", "p1"]);
    ranks = canvas.planFetchRanks(
      Array.from({ length: 10 }, (_, at) => `p${at}`),
      ["p8"],
    );
    await fetches.settle("p0");
    assert.equal(fetches.started[2], "p8");
  });

  it("takes an urgent fetch (a saved file, Try again) before every ranked one", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 1,
      rank: (key) => (key === "a" ? 0 : 1),
    });
    const fetches = held();
    queue.add("a", fetches.run("a"));
    queue.add("b", fetches.run("b"));
    await flush();
    queue.add("saved", fetches.run("saved"), { urgent: true });
    await fetches.settle("a");
    assert.deepEqual(fetches.started, ["a", "saved"]);
  });

  it("a fetch added again while queued replaces it, keeping its place; a failed fetch frees its slot", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 1,
      rank: () => 0,
    });
    const fetches = held();
    const calls = [];
    queue.add("first", fetches.run("first", true));
    queue.add("x", () => {
      calls.push("old x");
      return Promise.resolve();
    });
    queue.add("y", fetches.run("y"));
    queue.add("x", () => {
      calls.push("new x");
      return Promise.resolve();
    });
    await flush();
    await fetches.settle("first");
    assert.deepEqual(calls, ["new x"]);
    assert.deepEqual(fetches.started, ["first", "y"]);
  });

  it("clear drops what waits; what is in flight runs on", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 1,
      rank: () => 0,
    });
    const fetches = held();
    queue.add("a", fetches.run("a"));
    queue.add("b", fetches.run("b"));
    await flush();
    queue.clear();
    assert.equal(queue.queued, 0);
    await fetches.settle("a");
    assert.deepEqual(fetches.started, ["a"]);
    assert.equal(queue.active, 0);
  });

  it("caps a canvas's reads at PLAN_FETCH_CONCURRENCY (6) by default", async () => {
    assert.equal(canvas.PLAN_FETCH_CONCURRENCY, 6);
    const queue = canvas.createPlanFetchQueue({ rank: () => 0 });
    const fetches = held();
    for (let at = 0; at < 30; at += 1)
      queue.add(`p${at}`, fetches.run(`p${at}`));
    await flush();
    assert.equal(fetches.started.length, 6);
    while (fetches.open.size) await fetches.settle([...fetches.open.keys()][0]);
    assert.equal(fetches.started.length, 30);
    assert.equal(fetches.state.most, 6);
  });

  it("starts a page jumped to at once in the priority slot when all 6 slots are busy, and never reads one in flight twice (#33879)", async () => {
    const order = Array.from({ length: 12 }, (_, at) =>
      at === 0 ? "plan" : `p${at}`,
    );
    let ranks = canvas.planFetchRanks(order);
    const queue = canvas.createPlanFetchQueue({
      rank: (key) => ranks.get(key) ?? Infinity,
    });
    const fetches = held();
    for (const key of order) queue.add(key, fetches.run(key));
    await flush();
    assert.deepEqual(fetches.started, ["plan", "p1", "p2", "p3", "p4", "p5"]);
    // The person jumps to p10: it is ranked first, but every slot is busy.
    ranks = canvas.planFetchRanks(order, ["p10"]);
    assert.equal(queue.prioritize("p10"), true);
    await flush();
    assert.deepEqual(fetches.started.slice(6), ["p10"]);
    assert.equal(queue.active, 7);
    assert.equal(fetches.state.most, 7);
    // Negative: asked for again while in flight, nothing more starts.
    assert.equal(queue.prioritize("p10"), false);
    await flush();
    assert.equal(fetches.started.filter((key) => key === "p10").length, 1);
    // Negative: the priority slot holds one: a second jump waits its turn.
    ranks = canvas.planFetchRanks(order, ["p11", "p10"]);
    assert.equal(queue.prioritize("p11"), true);
    await flush();
    assert.equal(fetches.started.includes("p11"), false);
    // p10 ending frees the priority slot for p11; plan..p5 are still busy.
    await fetches.settle("p10");
    assert.deepEqual(fetches.started.slice(6), ["p10", "p11"]);
    assert.equal(fetches.started.includes("p6"), false);
    // A background slot freeing takes the rest by rank, as before.
    await fetches.settle("plan");
    assert.deepEqual(fetches.started.slice(8), ["p9"]);
    assert.equal(fetches.started.filter((key) => key === "p11").length, 1);
  });

  it("of several pages asked for, reads the one that leads the view first, not the one queued first (#33479)", async () => {
    const order = Array.from({ length: 12 }, (_, at) => `p${at}`);
    const ranks = canvas.planFetchRanks(order, ["p11", "p6"]);
    const queue = canvas.createPlanFetchQueue({
      rank: (key) => ranks.get(key) ?? Infinity,
    });
    const fetches = held();
    // Every slot reads a page nobody asked for by name.
    for (const key of order.slice(0, 6)) queue.add(key, fetches.run(key));
    await flush();
    for (const key of order.slice(6)) queue.add(key, fetches.run(key));
    queue.prioritize("p6");
    queue.prioritize("p11");
    await flush();
    assert.deepEqual(fetches.started.slice(6), ["p11"]);
    await fetches.settle("p11");
    assert.deepEqual(fetches.started.slice(6), ["p11", "p6"]);
  });

  it("never runs the same read twice at once: one asked for again while in flight waits for it, even with priority and a slot free, while new content starts beside it (#33879)", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 2,
      rank: (key) => ({ a: 0, b: 1, c: 2 })[key] ?? 9,
    });
    const fetches = held();
    queue.add("a", fetches.run("a"), { identity: "v1" });
    queue.add("b", fetches.run("b"), { identity: "v1" });
    await flush();
    // a's view let it go and came back: the same read asked for again,
    // with priority.
    queue.add("a", fetches.run("a"), { identity: "v1", priority: true });
    queue.add("c", fetches.run("c"), { identity: "v1" });
    // b ends: its slot goes to c, not to a second read of a.
    await fetches.settle("b");
    assert.deepEqual(fetches.started, ["a", "b", "c"]);
    assert.equal(queue.prioritize("a"), true);
    await flush();
    assert.equal(fetches.started.filter((key) => key === "a").length, 1);
    // a's first read ends: its next one starts then.
    await fetches.settle("a");
    assert.deepEqual(fetches.started, ["a", "b", "c", "a"]);
    assert.equal(queue.queued, 0);
    // New content of a (republished) starts beside the read still out.
    await fetches.settle("c");
    queue.add("a", fetches.run("a"), { identity: "v2" });
    await flush();
    assert.deepEqual(fetches.started, ["a", "b", "c", "a", "a"]);
  });

  it("a read given up frees its slot, and the same read starts again beside it, once (#33479)", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 1,
      priorityConcurrency: 1,
      rank: () => 0,
    });
    const fetches = held();
    queue.add("a", fetches.run("a"), { identity: "v1" });
    await flush();
    queue.add("b", fetches.run("b"), { identity: "v1", priority: true });
    await flush();
    assert.equal(queue.active, 2);
    // b never ends, and the same read is queued behind it.
    const late = fetches.open.get("b");
    queue.add("b", fetches.run("stale b"), {
      identity: "v1",
      priority: true,
    });
    await flush();
    // Given up, neither runs until it is asked for anew, a render later.
    queue.giveUp("b");
    await flush();
    assert.deepEqual(fetches.started, ["a", "b"]);
    assert.equal(queue.active, 1);
    queue.add("b", fetches.run("b"), {
      identity: "v1",
      urgent: true,
      priority: true,
    });
    queue.add("c", fetches.run("c"), { identity: "v1" });
    await flush();
    assert.deepEqual(fetches.started, ["a", "b", "b"]);
    assert.equal(queue.active, 2);
    // The late end of the first frees no slot: the second still holds it.
    const second = fetches.open.get("b");
    late();
    await flush();
    assert.equal(queue.active, 2);
    second();
    await flush();
    assert.equal(queue.active, 1);
    await fetches.settle("a");
    assert.deepEqual(fetches.started, ["a", "b", "b", "c"]);
    // Negative: giving up a page not being read changes nothing.
    queue.giveUp("z");
    await flush();
    assert.equal(fetches.started.length, 4);
  });

  it("a priority add starts at once with every slot busy, but a page already in flight is not read again in the priority slot (#33879)", async () => {
    const queue = canvas.createPlanFetchQueue({
      concurrency: 2,
      rank: () => 0,
    });
    const fetches = held();
    queue.add("a", fetches.run("a"));
    queue.add("b", fetches.run("b"));
    await flush();
    assert.deepEqual(fetches.started, ["a", "b"]);
    // Re-read of a page in flight, asked for with priority: it waits.
    queue.add("a", fetches.run("a"), { priority: true });
    queue.add("c", fetches.run("c"), { priority: true });
    await flush();
    assert.deepEqual(fetches.started, ["a", "b", "c"]);
    assert.equal(queue.queued, 1);
    // With no priority slot, nothing jumps the queue.
    const plain = canvas.createPlanFetchQueue({
      concurrency: 1,
      priorityConcurrency: 0,
      rank: () => 0,
    });
    const others = held();
    plain.add("x", others.run("x"));
    await flush();
    plain.add("y", others.run("y"), { priority: true });
    await flush();
    assert.deepEqual(others.started, ["x"]);
    await others.settle("x");
    assert.deepEqual(others.started, ["x", "y"]);
  });
});

describe("planFetchRanks", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("the first pages lead, then the pages nearest the first of them, the next before the one above", () => {
    const ranks = canvas.planFetchRanks(order, [null, "d", "a", "missing"]);
    assert.deepEqual(
      [...order].sort((x, y) => ranks.get(x) - ranks.get(y)),
      ["d", "a", "e", "c", "b"],
    );
  });
});
