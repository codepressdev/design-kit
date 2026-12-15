/**
 * Stories planned before they are captured (captureAll's `plans`, read by
 * readPlans): the first capture is at the story's own first viewport, so no
 * capture is made only to learn its declared viewport or widths and then
 * thrown away. The rows are the ones the unplanned run makes. The capture is
 * a stand-in, so no browser and no real time.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { captureAll, launchArgs } from "../src/capture-stories.mjs";

const planning = {
  viewport: { width: 1280, height: 800 },
  widths: [{ width: 390, height: 844, titles: /^Pages\// }],
};
const story = (id, title = "Components/Card") => ({ id, title, name: id });

/** What a story declares, as extract and readStoryPlans read it. */
const declaring = (globals = [], widths = null) => ({
  viewport: { globals, parameter: null },
  widths,
});

/**
 * A capture that renders `<p>{story}@{w}x{h}</p>`, reports what the story
 * declares, and is skipped at a width its own list leaves out (as the page
 * does at storyPrepared). Every call is recorded.
 */
function stand(declared) {
  const calls = [];
  const capture = async (s, viewport) => {
    calls.push(`${s.id}@${viewport.width}x${viewport.height}`);
    const listed = declared[s.id]?.widths ?? null;
    // As the capture answers them (ownWidths): `{width}` entries.
    const own =
      listed?.map((w) => (typeof w === "number" ? { width: w } : w)) ?? null;
    if (own && !own.some((w) => w.width === viewport.width))
      return { skipped: true, widths: own, timing: {} };
    return {
      result: {
        html: `<p>${s.id}@${viewport.width}x${viewport.height}</p>`,
        sheets: [],
        ...(declared[s.id] ?? declaring()),
        bodyClass: "",
      },
      widths: own,
      timing: {},
    };
  };
  return { calls, capture };
}

const run = (targets, capture, plans = null) =>
  captureAll({
    targets,
    planning,
    plans,
    concurrency: 4,
    retryLanes: 1,
    capture,
    wait: () => new Promise(() => {}),
  });

const rows = (out) =>
  [...out.captures].map(([id, row]) => [
    id,
    `${row.viewport.width}x${row.viewport.height}`,
    row.result.html,
  ]);

test("a planned story is captured at its declared viewport first, and its rows are the unplanned run's", async () => {
  const declared = {
    phone: declaring(["iphone12"]),
    "phone-only": declaring([], [390]),
    plain: declaring(),
    pages: declaring(),
  };
  const targets = [
    story("phone"),
    story("phone-only"),
    story("plain"),
    story("pages", "Pages/Home"),
  ];
  const unplanned = stand(declared);
  const before = await run(targets, unplanned.capture);
  const planned = stand(declared);
  const after = await run(
    targets,
    planned.capture,
    new Map(Object.entries(declared)),
  );

  // The same rows, captured at the same viewports, with the same markup.
  assert.deepEqual(rows(after), rows(before));
  assert.deepEqual(rows(after), [
    ["story:phone@390", "390x844", "<p>phone@390x844</p>"],
    ["story:phone-only@390", "390x844", "<p>phone-only@390x844</p>"],
    ["story:plain@1280", "1280x800", "<p>plain@1280x800</p>"],
    ["story:pages@1280", "1280x800", "<p>pages@1280x800</p>"],
    ["story:pages@390", "390x844", "<p>pages@390x844</p>"],
  ]);
  // Unplanned: a capture at 1280x800 thrown away for the phone story, and a
  // skipped one for the phone-only story. Planned: neither.
  assert.equal(before.attempts.filter((a) => a.discarded).length, 1);
  assert.equal(before.attempts.filter((a) => a.skipped).length, 1);
  assert.equal(after.attempts.filter((a) => a.discarded).length, 0);
  assert.equal(after.attempts.filter((a) => a.skipped).length, 0);
  assert.deepEqual(planned.calls.sort(), [
    "pages@1280x800",
    "pages@390x844",
    "phone-only@390x844",
    "phone@390x844",
    "plain@1280x800",
  ]);
});

test("a plan the capture contradicts falls back to what the capture read", async () => {
  // The plan says default, the rendered story says phone: as unplanned, the
  // default capture is thrown away and the phone one is the row.
  const declared = { moved: declaring(["iphone12"]) };
  const fake = stand(declared);
  const out = await run(
    [story("moved")],
    fake.capture,
    new Map([["moved", declaring()]]),
  );
  assert.deepEqual(fake.calls, ["moved@1280x800", "moved@390x844"]);
  assert.deepEqual(rows(out), [
    ["story:moved@390", "390x844", "<p>moved@390x844</p>"],
  ]);
  assert.equal(out.attempts.filter((a) => a.discarded).length, 1);
});

test("a planned story whose first capture fails has the unplanned run's gaps", async () => {
  // A failure has no result to read the story's viewport from, so the
  // story falls back to the default viewport as without a plan: the
  // planned capture at 390 is discarded and the gap is at 1280, as before.
  for (const failure of [
    { reason: "threw", detail: "boom" },
    { reason: "empty root", detail: "nothing rendered" },
  ]) {
    const runWith = async (plans) => {
      const calls = [];
      const out = await run(
        [story("phone")],
        async (s, viewport) => {
          calls.push(`${viewport.width}x${viewport.height}`);
          return { failure, timing: {} };
        },
        plans,
      );
      return { calls, out };
    };
    const unplanned = await runWith(null);
    const planned = await runWith(
      new Map([["phone", declaring(["iphone12"])]]),
    );
    assert.deepEqual(unplanned.calls, ["1280x800"]);
    assert.deepEqual(planned.calls, ["390x844", "1280x800"]);
    for (const { out } of [unplanned, planned])
      assert.deepEqual(
        out.failures.map((f) => [f.id, f.reason]),
        [["story:phone@1280", failure.reason]],
      );
    assert.equal(planned.out.attempts.filter((a) => a.discarded).length, 1);
  }
});

test("a planned story with its own widths that fails after render has the unplanned run's gap", async () => {
  // Lists only 390. At 1280 the page skips it before render and says its
  // widths; at 390 it renders and then fails, a failure that carries no
  // widths. Unplanned, the gap is at 390; planned, it must be too.
  const runWith = async (plans) => {
    const calls = [];
    const out = await run(
      [story("own")],
      async (s, viewport) => {
        calls.push(`${viewport.width}x${viewport.height}`);
        if (viewport.width !== 390)
          return { skipped: true, widths: [{ width: 390 }], timing: {} };
        return {
          failure: { reason: "empty root", detail: "nothing rendered" },
          timing: {},
        };
      },
      plans,
    );
    return { calls, out };
  };
  const unplanned = await runWith(null);
  const planned = await runWith(new Map([["own", declaring([], [390])]]));
  assert.deepEqual(unplanned.calls, ["1280x800", "390x844"]);
  assert.deepEqual(planned.calls, ["390x844", "1280x800", "390x844"]);
  for (const { out } of [unplanned, planned])
    assert.deepEqual(
      out.failures.map((f) => [f.id, f.reason]),
      [["story:own@390", "empty root"]],
    );
});

test("the browser sends every request but the capture server's to a proxy that refuses it", () => {
  assert.deepEqual(launchArgs("http://127.0.0.1:43919", 41000), [
    "--proxy-server=http://127.0.0.1:41000",
    "--proxy-bypass-list=<-loopback>;127.0.0.1:43919",
  ]);
});
