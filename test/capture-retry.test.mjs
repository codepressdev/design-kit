/**
 * The retry pass of a stories capture (captureAll): a row that timed out is
 * captured once more at the retry lanes, after the first pass; the rest of
 * the story's captures are reused. The capture itself is a stand-in, so no
 * browser and no real time.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  captureAll,
  retryConcurrency,
  retryLimits,
} from "../src/capture-stories.mjs";

const planning = {
  viewport: { width: 1280, height: 800 },
  widths: [{ width: 390, height: 844, titles: /^Pages\// }],
};

const story = (id, title = "Components/Card") => ({ id, title, name: id });

const rendered = (html = "<p>ok</p>") => ({
  result: {
    html,
    sheets: [],
    viewport: { globals: [], parameter: null },
    widths: null,
    bodyClass: "",
  },
  widths: null,
  timing: {},
});
const timedOut = () => ({
  failure: { reason: "timeout", detail: "no storyRendered within 15000ms" },
  timing: {},
});
const threw = () => ({
  failure: { reason: "threw", detail: "boom" },
  timing: {},
});

/**
 * A capture that answers from `script[story@width]`, a list of outcomes
 * taken in order, and records every call with the pass it ran in.
 */
function scripted(script) {
  const calls = [];
  let pass = 1;
  const capture = async (s, viewport, budget) => {
    const key = `${s.id}@${viewport.width}`;
    calls.push({ key, pass, budget });
    const queue = script[key];
    assert.ok(queue?.length, `unexpected capture ${key}`);
    return queue.shift()();
  };
  const beforeRetry = async () => {
    pass = 2;
  };
  return { calls, capture, beforeRetry };
}

/** An injected clock: each read is 1.5 s after the last. */
const ticking = () => {
  let t = 0;
  return () => (t += 1500);
};

const run = (targets, fake, extra = {}) =>
  captureAll({
    targets,
    planning,
    concurrency: 16,
    retryLanes: 2,
    capture: fake.capture,
    beforeRetry: fake.beforeRetry,
    now: ticking(),
    // A deadline that never comes unless a test brings it.
    wait: () => new Promise(() => {}),
    ...extra,
  });

test("a story that times out and then renders on the retry is a normal row and no gap", async () => {
  const fake = scripted({
    "slow@1280": [timedOut, () => rendered("<p>late</p>")],
    "fast@1280": [rendered],
  });
  const lines = [];
  const out = await run([story("slow"), story("fast")], fake, {
    log: (line) => lines.push(line),
  });
  assert.deepEqual(out.failures, []);
  assert.deepEqual([...out.captures.keys()].sort(), [
    "story:fast@1280",
    "story:slow@1280",
  ]);
  assert.equal(out.captures.get("story:slow@1280").result.html, "<p>late</p>");
  // The retry ran after the first pass, at its own lanes, once.
  assert.deepEqual(
    fake.calls.filter((c) => c.pass === 2).map((c) => c.key),
    ["slow@1280"],
  );
  assert.deepEqual(out.retry, {
    rows: 1,
    tried: 1,
    recovered: 1,
    lanes: 2,
    seconds: 2,
  });
  // The retry's capture asks for the retry's budget; the first pass's do not.
  assert.deepEqual(
    fake.calls.map((c) => c.budget),
    ["first", "first", "retry"],
  );
  // flake-ok: the capture's own retry pass under test, not a test retry
  assert.ok(lines.some((l) => l.startsWith("retry: 1 timed-out captures")));
  // Both captures of the slow story count in the timings.
  assert.equal(out.attempts.length, 3);
});

test("a story that never renders stays a timeout gap with attempts: 2", async () => {
  const fake = scripted({ "stuck@1280": [timedOut, timedOut] });
  const out = await run([story("stuck")], fake);
  assert.deepEqual(out.failures, [
    {
      id: "story:stuck@1280",
      reason: "timeout",
      detail: "no storyRendered within 15000ms",
      attempts: 2,
    },
  ]);
  assert.equal(out.captures.size, 0);
  assert.deepEqual(out.retry, {
    rows: 1,
    tried: 1,
    recovered: 0,
    lanes: 2,
    seconds: 2,
  });
});

test("a row that threw is not retried, and keeps its row as before", async () => {
  const fake = scripted({ "broken@1280": [threw] });
  const lines = [];
  let retried = false;
  const out = await run([story("broken")], fake, {
    log: (line) => lines.push(line),
    beforeRetry: async () => {
      retried = true;
    },
  });
  assert.deepEqual(out.failures, [
    { id: "story:broken@1280", reason: "threw", detail: "boom" },
  ]);
  assert.equal(retried, false);
  assert.deepEqual(out.retry, {
    rows: 0,
    tried: 0,
    recovered: 0,
    lanes: 2,
    seconds: 0,
  });
  // No failures to retry: one line, nothing else.
  assert.deepEqual(
    lines.filter((l) => l.startsWith("retry:")),
    ["retry: 0 to retry"],
  );
});

test("only the timed-out width runs again; the story's rendered and threw widths are reused", async () => {
  const fake = scripted({
    // A page at 1280 renders, its 390 capture times out once.
    "pages-home@1280": [rendered],
    "pages-home@390": [timedOut, () => rendered("<p>phone</p>")],
    // One width threw, the other timed out: only the timeout is retried.
    "pages-mixed@1280": [threw],
    "pages-mixed@390": [timedOut, timedOut],
  });
  const out = await run(
    [story("pages-home", "Pages/Home"), story("pages-mixed", "Pages/Mixed")],
    fake,
  );
  assert.deepEqual(
    fake.calls
      .filter((c) => c.pass === 2)
      .map((c) => c.key)
      .sort(),
    ["pages-home@390", "pages-mixed@390"],
  );
  assert.deepEqual([...out.captures.keys()].sort(), [
    "story:pages-home@1280",
    "story:pages-home@390",
  ]);
  assert.deepEqual(
    out.failures.map((f) => [f.id, f.reason, f.attempts]),
    [
      ["story:pages-mixed@1280", "threw", undefined],
      ["story:pages-mixed@390", "timeout", 2],
    ],
  );
  assert.deepEqual(out.retry, {
    rows: 2,
    tried: 2,
    recovered: 1,
    lanes: 2,
    seconds: 2,
  });
});

test("widths a story leaves out of designKit.widths are never retried", async () => {
  const phoneOnly = () => ({ skipped: true, widths: [{ width: 390 }] });
  const fake = scripted({
    "phone@1280": [phoneOnly],
    "phone@390": [timedOut, () => rendered("<p>390</p>")],
  });
  const out = await run([story("phone")], fake);
  assert.deepEqual(
    fake.calls.map((c) => `${c.pass}:${c.key}`),
    ["1:phone@1280", "1:phone@390", "2:phone@390"],
  );
  assert.deepEqual([...out.captures.keys()], ["story:phone@390"]);
  assert.deepEqual(out.failures, []);
});

test("a timed-out first capture its own widths leave out is reused, not captured again", async () => {
  // Lists 1280 at another height: the default 1280x800 capture is no row.
  const own = [{ width: 1280, height: 600 }];
  const fake = scripted({
    "short@1280": [
      () => ({ ...timedOut(), widths: own }),
      timedOut,
      () => rendered("<p>600</p>"),
    ],
  });
  const viewports = [];
  const out = await run([story("short")], {
    ...fake,
    capture: (s, viewport) => {
      viewports.push(`${viewport.width}x${viewport.height}`);
      return fake.capture(s, viewport);
    },
  });
  // Main pass: 1280x800 (times out, tells the widths), then 1280x600 (times
  // out). Retry: only 1280x600.
  assert.deepEqual(viewports, ["1280x800", "1280x600", "1280x600"]);
  assert.deepEqual([...out.captures.keys()], ["story:short@1280"]);
  assert.equal(out.captures.get("story:short@1280").viewport.height, 600);
  assert.deepEqual(out.failures, []);
  assert.deepEqual(out.retry, {
    rows: 1,
    tried: 1,
    recovered: 1,
    lanes: 2,
    seconds: 2,
  });
});

test("a story declaring another viewport and listing the default width retries only its timed-out row", async () => {
  // The story declares a phone viewport and lists 1280 as its own width:
  // its one row is at 1280x800, the default viewport, so the first capture
  // is that row (no second capture at the same size), and only it timed out.
  // A real story declares its viewport on every capture.
  const declaresPhone = (html) => () => ({
    ...rendered(html),
    result: {
      ...rendered(html).result,
      viewport: { globals: ["iphone12"], parameter: null },
    },
    widths: [{ width: 1280 }],
  });
  const fake = scripted({
    "both@1280": [
      () => ({ ...timedOut(), widths: [{ width: 1280 }] }),
      declaresPhone("<p>row</p>"),
    ],
  });
  const out = await run([story("both")], fake);
  assert.deepEqual(
    fake.calls.map((c) => `${c.pass}:${c.key}`),
    ["1:both@1280", "2:both@1280"],
  );
  assert.equal(out.captures.get("story:both@1280").result.html, "<p>row</p>");
  assert.deepEqual(out.failures, []);
  assert.equal(out.attempts.filter((a) => a.discarded).length, 0);
});

test("the retry runs at most its own lanes at once, after the main pass", async () => {
  // Each capture waits until the test releases it, so the number in flight
  // is observed rather than timed.
  let inFlight = 0;
  let pass = 1;
  const most = { 1: 0, 2: 0 };
  const waiting = [];
  const seen = new Map();
  const capture = (s) => {
    inFlight += 1;
    most[pass] = Math.max(most[pass], inFlight);
    const n = (seen.get(s.id) ?? 0) + 1;
    seen.set(s.id, n);
    return new Promise((done) =>
      waiting.push(() => {
        inFlight -= 1;
        done(n === 1 ? timedOut() : rendered());
      }),
    );
  };
  const targets = Array.from({ length: 6 }, (_, i) => story(`s${i}`));
  const finished = captureAll({
    targets,
    planning,
    concurrency: 6,
    retryLanes: 2,
    capture,
    beforeRetry: async () => {
      assert.equal(inFlight, 0);
      pass = 2;
    },
    now: ticking(),
  });
  let settled = false;
  finished.then(() => (settled = true));
  // Release one waiting capture at a time until the run is done.
  while (!settled) {
    await new Promise((tick) => setImmediate(tick));
    waiting.shift()?.();
  }
  const out = await finished;
  assert.deepEqual(most, { 1: 6, 2: 2 });
  assert.equal(out.captures.size, 6);
  assert.deepEqual(out.retry.recovered, 6);
});

test("retry lanes default to half the cores, at least one, and honor DESIGN_KIT_RETRY_CONCURRENCY", () => {
  assert.equal(retryConcurrency({}, 4), 2);
  assert.equal(retryConcurrency({}, 16), 8);
  assert.equal(retryConcurrency({}, 1), 1);
  assert.equal(retryConcurrency({ DESIGN_KIT_RETRY_CONCURRENCY: "3" }, 16), 3);
  // Unusable values fall back to the default.
  assert.equal(retryConcurrency({ DESIGN_KIT_RETRY_CONCURRENCY: "0" }, 4), 2);
  assert.equal(retryConcurrency({ DESIGN_KIT_RETRY_CONCURRENCY: "x" }, 4), 2);
});

/** A clock that stands still at `t` ms, so only the deadline decides. */
const at = (t) => () => t;

test("a retry whose deadline leaves no time for one row is skipped, and its gaps stay as the first pass left them", async () => {
  const fake = scripted({ "stuck@1280": [timedOut] });
  const lines = [];
  let relaunched = false;
  const out = await run([story("stuck")], fake, {
    log: (line) => lines.push(line),
    beforeRetry: async () => {
      relaunched = true;
    },
    retryTimeout: 30_000,
    retryUntil: 20_000,
    now: at(0),
  });
  // No new browser, no second capture, no attempts: 2.
  assert.equal(relaunched, false);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(out.failures, [
    {
      id: "story:stuck@1280",
      reason: "timeout",
      detail: "no storyRendered within 15000ms",
    },
  ]);
  assert.equal(out.retry.tried, 0);
  assert.ok(
    lines.includes(
      // flake-ok: the capture's own retry pass under test, not a test retry
      "retry: skipped; 1 timed-out rows stay gaps: 20s are left before the retry's deadline, and a row may take 30s",
    ),
    lines.join("\n"),
  );
});

test("the retry starts only the stories whose timed-out rows end before its deadline", async () => {
  const fake = scripted({
    // One timed-out row: 10 s, inside the 15 s left.
    "one@1280": [timedOut, rendered],
    // Two timed-out rows (its Pages/ title adds 390): 20 s, past it.
    "two@1280": [timedOut],
    "two@390": [timedOut],
  });
  const lines = [];
  const out = await run([story("one"), story("two", "Pages/Two")], fake, {
    log: (line) => lines.push(line),
    retryTimeout: 10_000,
    retryUntil: 15_000,
    now: at(0),
  });
  assert.deepEqual(
    fake.calls.filter((c) => c.pass === 2).map((c) => c.key),
    ["one@1280"],
  );
  assert.ok(out.captures.has("story:one@1280"));
  // The story it did not start keeps its first-pass gaps, attempted once.
  assert.deepEqual(
    out.failures.map((f) => [f.id, f.attempts]),
    [
      ["story:two@1280", undefined],
      ["story:two@390", undefined],
    ],
  );
  assert.equal(out.retry.rows, 3);
  assert.equal(out.retry.tried, 1);
  assert.equal(out.retry.recovered, 1);
  assert.ok(
    lines.includes(
      // flake-ok: the capture's own retry pass under test, not a test retry
      "retry: 2 timed-out rows not captured again; they stay gaps: their stories could not finish before the retry's deadline, or the retry stopped",
    ),
    lines.join("\n"),
  );
});

test("retry captures get twice the story budget by default and DESIGN_KIT_RETRY_TIMEOUT_MS when set; DESIGN_KIT_RETRY_UNTIL is Unix seconds", () => {
  assert.deepEqual(retryLimits({}, 15_000), {
    timeout: 30_000,
    until: Infinity,
  });
  assert.deepEqual(
    retryLimits(
      {
        DESIGN_KIT_RETRY_TIMEOUT_MS: "45000",
        DESIGN_KIT_RETRY_UNTIL: "1800000000",
      },
      15_000,
    ),
    { timeout: 45_000, until: 1_800_000_000_000 },
  );
  // Unusable values fall back to the defaults.
  assert.deepEqual(
    retryLimits(
      { DESIGN_KIT_RETRY_TIMEOUT_MS: "x", DESIGN_KIT_RETRY_UNTIL: "0" },
      2000,
    ),
    { timeout: 4000, until: Infinity },
  );
});

/** A deadline the test brings when it chooses. */
function deadline() {
  let arrive;
  const due = new Promise((resolve) => (arrive = resolve));
  return { wait: () => due, arrive };
}

/** Lets the pending promise callbacks run. */
const settle = () => new Promise((tick) => setImmediate(tick));

test("a retry capture still running at the deadline is not waited for, and its story keeps its first-pass gap", async () => {
  // It fits when it starts (10 s of 15), then outlives its budget: render
  // and settle are timed apart, so a capture can take twice it.
  let release;
  const hung = new Promise((resolve) => (release = resolve));
  const fake = scripted({
    "slow@1280": [timedOut, () => hung],
    "fast@1280": [rendered],
  });
  const clock = deadline();
  const lines = [];
  const finished = run([story("slow"), story("fast")], fake, {
    log: (line) => lines.push(line),
    retryTimeout: 10_000,
    retryUntil: 15_000,
    now: at(0),
    wait: clock.wait,
  });
  await settle();
  clock.arrive();
  const out = await finished;
  assert.deepEqual(out.failures, [
    {
      id: "story:slow@1280",
      reason: "timeout",
      detail: "no storyRendered within 15000ms",
    },
  ]);
  assert.equal(out.retry.tried, 0);
  assert.equal(out.retry.recovered, 0);
  // The late capture renders after the run is over; the kit does not change.
  release(rendered("<p>late</p>"));
  await settle();
  assert.equal(out.captures.has("story:slow@1280"), false);
  assert.ok(
    lines.some((l) =>
      // flake-ok: the capture's own retry pass under test, not a test retry
      l.startsWith("retry: 1 timed-out rows not captured again"),
    ),
    lines.join("\n"),
  );
});

test("a retried story that reveals another viewport is cut off at the deadline too", async () => {
  // The first pass timed out before the story said it is a phone story, so
  // its plan had one row; the retry renders it, learns the phone width and
  // starts a second capture the reservation never counted.
  const declaresPhone = () => ({
    ...rendered("<p>first</p>"),
    result: {
      ...rendered("<p>first</p>").result,
      viewport: { globals: ["iphone12"], parameter: null },
    },
  });
  const fake = scripted({
    "phone@1280": [timedOut, declaresPhone],
    "phone@390": [() => new Promise(() => {})],
  });
  const clock = deadline();
  const finished = run([story("phone")], fake, {
    retryTimeout: 10_000,
    retryUntil: 15_000,
    now: at(0),
    wait: clock.wait,
  });
  await settle();
  assert.deepEqual(
    fake.calls.map((c) => c.key),
    ["phone@1280", "phone@1280", "phone@390"],
  );
  clock.arrive();
  const out = await finished;
  assert.deepEqual(
    out.failures.map((f) => [f.id, f.reason, f.attempts]),
    [["story:phone@1280", "timeout", undefined]],
  );
  assert.equal(out.captures.size, 0);
});

test("a retry that cannot start keeps the first pass's rows and says why", async () => {
  const fake = scripted({
    "stuck@1280": [timedOut],
    "fast@1280": [rendered],
  });
  const lines = [];
  const out = await run([story("stuck"), story("fast")], fake, {
    log: (line) => lines.push(line),
    beforeRetry: async () => {
      throw new Error("browser did not launch");
    },
  });
  assert.ok(out.captures.has("story:fast@1280"));
  assert.deepEqual(
    out.failures.map((f) => [f.id, f.attempts]),
    [["story:stuck@1280", undefined]],
  );
  assert.ok(
    lines.includes(
      // flake-ok: the capture's own retry pass under test, not a test retry
      "retry: stopped: browser did not launch; the timed-out rows it had not captured again stay gaps",
    ),
    lines.join("\n"),
  );
});

test("a deadline further off than a timer can hold is no deadline", async () => {
  // Node fires a timer longer than 2^31 - 1 ms at once, which would end the
  // retry before it began.
  const fake = scripted({ "slow@1280": [timedOut, rendered] });
  let timers = 0;
  const out = await run([story("slow")], fake, {
    retryTimeout: 30_000,
    retryUntil: 2 ** 40,
    now: at(0),
    wait: () => {
      timers += 1;
      return Promise.resolve();
    },
  });
  assert.equal(timers, 0);
  assert.equal(out.retry.recovered, 1);
  assert.ok(out.captures.has("story:slow@1280"));
});

test("a deadline that comes while the new browser starts waits for it, so the run can close it", async () => {
  let launched;
  const launching = new Promise((resolve) => (launched = resolve));
  const fake = scripted({ "slow@1280": [timedOut] });
  const clock = deadline();
  let done = false;
  const finished = run([story("slow")], fake, {
    beforeRetry: () => launching,
    retryTimeout: 10_000,
    retryUntil: 15_000,
    now: at(0),
    wait: clock.wait,
  }).then((out) => {
    done = true;
    return out;
  });
  await settle();
  clock.arrive();
  await settle();
  assert.equal(done, false);
  launched();
  const out = await finished;
  // The deadline had come: no story started in the new browser.
  assert.equal(fake.calls.length, 1);
  assert.equal(out.retry.tried, 0);
});

test("a retry capture that throws keeps its story's first-pass rows and the other stories' retries", async () => {
  const fake = scripted({
    "a@1280": [
      timedOut,
      () => {
        throw new Error("newContext failed");
      },
    ],
    "b@1280": [timedOut, rendered],
  });
  const lines = [];
  const out = await run([story("a"), story("b")], fake, {
    log: (line) => lines.push(line),
  });
  assert.ok(out.captures.has("story:b@1280"));
  assert.deepEqual(
    out.failures.map((f) => [f.id, f.attempts]),
    [["story:a@1280", undefined]],
  );
  assert.equal(out.retry.tried, 1);
  assert.ok(
    lines.includes(
      // flake-ok: the capture's own retry pass under test, not a test retry
      "retry: a could not be captured again (newContext failed); its first-pass rows stay",
    ),
    lines.join("\n"),
  );
});

test("the watchdog can identify a pending story on either pass", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "story-progress-"));
  const file = join(dir, "progress");
  const previous = process.env.DESIGN_KIT_PROGRESS_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.DESIGN_KIT_PROGRESS_FILE;
    else process.env.DESIGN_KIT_PROGRESS_FILE = previous;
    rmSync(dir, { recursive: true });
  });
  process.env.DESIGN_KIT_PROGRESS_FILE = file;
  const events = () =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [event, id, pass, width, at] = JSON.parse(line);
        assert.ok(at > 0 && at <= Number(process.hrtime.bigint()) / 1e9);
        return [event, id, pass, width];
      });
  const seen = [];
  await run([story("card--dark")], {
    capture: async (_, __, pass) => {
      seen.push(events().at(-1));
      return pass === "first" ? timedOut() : rendered();
    },
  });
  assert.deepEqual(seen, [
    ["start", "card--dark", "first", 1280],
    ["start", "card--dark", "retry", 1280],
  ]);
  assert.deepEqual(
    events(),
    seen.flatMap((event) => [event, ["end", ...event.slice(1)]]),
  );
});
