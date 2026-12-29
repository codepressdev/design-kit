/**
 * A clock the canvas and the pages of its designs share, for browser tests that
 * wait for one of their timers: the 0.8 s a page is quiet before it has
 * settled, or content that comes after 3 s.
 *
 * It runs as the browser's own until `skipUntil` is asked to wait for
 * something. Then, once every page has loaded and two frames were drawn, all of
 * them go on to when the next of their timers is due. No page goes past a timer
 * of its own, so each page's timers run in the order they are due in, each by
 * the browser; the designs go on before the canvas does. What was skipped counts
 * towards the limit of the wait, as if it had been waited for.
 *
 * It moves what `setTimeout` was given a function for, and the times the canvas
 * reads. Not intervals, CSS transitions or `new Date()`. And it cannot see work
 * that is neither loading nor a timer, such as a message on its way: a test
 * about the order of such work and a timer waits in the browser's own time, as
 * does one about what a browser does late in a frame that is not shown.
 */
import { withTestDeadline } from "./deadline.mjs";

/** Runs in every page and frame before its scripts (`init` of `stage`). */
export const sharedClock = () => {
  const SAYS = "test-clock";
  const top = window === window.top;
  const read = performance.now.bind(performance);
  const date = Date.now;
  const { setTimeout: set, clearTimeout: clear } = window;
  // A frame that comes later starts at the canvas's time: its presses say when
  // they were made. Its name says it, also when it loads again.
  const from = top ? 0 : Number(/^clock (\d+)$/.exec(window.name)?.[1] ?? 0);
  let ahead = 0;
  const now = () => read() + ahead;
  performance.now = now;
  Date.now = () => date() + from + ahead;
  const stamp = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp");
  Object.defineProperty(Event.prototype, "timeStamp", {
    ...stamp,
    get() {
      return stamp.get.call(this) + ahead;
    },
  });

  /** Has the browser run what the page asked it to. */
  const later = (run, ms) => set(run, ms);
  /** The timers still to come, by the id the page has of each. */
  const timers = new Map();
  // (No prototype: a design may put a `get` on every object.)
  const wrap = (name, apply) => {
    window[name] = new Proxy(window[name], { __proto__: null, apply });
  };
  wrap("setTimeout", (own, self, given) => {
    const [act, ms, ...rest] = given;
    if (typeof act !== "function") return Reflect.apply(own, self, given);
    const run = () => {
      timers.delete(id);
      Reflect.apply(act, window, rest);
    };
    const id = later(run, ms);
    timers.set(id, { run, real: id, due: now() + Math.max(0, ms | 0) });
    return id;
  });
  for (const name of ["clearTimeout", "clearInterval"])
    wrap(name, (own, self, given) => {
      const timer = timers.get(Number(given[0]));
      timers.delete(Number(given[0]));
      return Reflect.apply(own, self, timer ? [timer.real] : given);
    });
  const next = () =>
    Math.min(...[...timers.values()].map(({ due }) => due)) - now();
  /** Goes on by `ms`, but no further than to the next timer: the page may have
   *  set one since it was asked. */
  const skip = (ms) => {
    const by = Math.min(ms, Math.max(0, Math.ceil(next())));
    if (by <= 0) return;
    ahead += by;
    // (One time for all of them, or two due close together could change places.)
    const at = now();
    for (const timer of [...timers.values()].sort((a, b) => a.due - b.due)) {
      clear(timer.real);
      timer.real = later(timer.run, Math.max(0, Math.ceil(timer.due - at)));
    }
  };

  if (!top) {
    // (Before any listener of the design's own.)
    addEventListener(
      "message",
      (event) => {
        const asked = event.data?.[SAYS];
        if (!asked || event.source !== parent) return;
        event.stopImmediatePropagation();
        // (A frame's first, empty page is not the design's yet.)
        const loading =
          document.readyState !== "complete" || location.href === "about:blank";
        const answer = () =>
          event.source.postMessage(
            {
              [SAYS]: {
                round: asked.round,
                loading,
                due: from + ahead + next(),
              },
            },
            "*",
          );
        // To the canvas's time, however often it is told.
        if (loading || asked.to <= from + ahead) return answer();
        skip(asked.to - from - ahead);
        window.name = `clock ${from + ahead}`;
        // What was due runs first, and says what it has to say to the canvas.
        later(answer, 1);
      },
      true,
    );
    return;
  }

  const own = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (ahead && this.nodeName === "IFRAME" && /^srcdoc$/i.test(name))
      own.call(this, "name", `clock ${ahead}`);
    return own.call(this, name, value);
  };
  let round = 0;
  let answers = new Map();
  let heard = () => {};
  addEventListener(
    "message",
    (event) => {
      const said = event.data?.[SAYS];
      if (!said) return;
      event.stopImmediatePropagation();
      if (said.round !== round) return;
      answers.set(event.source, said);
      heard();
    },
    true,
  );
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  /** Has every page go on to the time `to`, and gives what each answered. One
   *  that has gone says nothing; one that has only just come is told again,
   *  until `end`. */
  const ask = async (end, to) => {
    round += 1;
    answers = new Map();
    const asked = new Set();
    const left = () =>
      [...document.querySelectorAll("iframe")]
        .map((each) => each.contentWindow)
        .filter((page) => page && !answers.has(page));
    for (let n = 0; ; n += 1) {
      const pages = left();
      if (!pages.length || now() > end) return [...answers.values()];
      for (const page of pages)
        if (!asked.has(page) || n % 3 === 0) {
          asked.add(page);
          page.postMessage({ [SAYS]: { round, to } }, "*");
        }
      await Promise.race([
        frame(),
        new Promise((done) => {
          heard = () => left().length || done();
        }),
      ]);
    }
  };
  /** Skips to the next timer until `look(arg)` answers, for `timeout` ms at
   *  most, those it skips among them. */
  window.__skipUntil = async (look, arg, timeout) => {
    const end = now() + timeout;
    const skipped = ahead;
    let pages = [];
    // What it still waits for, for the message of a wait that ends.
    window.__waitsFor = () => {
      const due = (ms) =>
        ms < Infinity ? `a timer in ${Math.round(ms)} ms` : "no timer";
      return [
        `skipped ${ahead - skipped} ms`,
        `the canvas has ${due(next())}`,
        `${document.querySelectorAll("iframe").length} frames, of which answered:`,
        ...pages.map((page) =>
          page.loading ? "one that loads" : due(page.due - ahead),
        ),
      ].join(", ");
    };
    for (;;) {
      // What the last timers did is drawn, and said to the canvas.
      await frame();
      await frame();
      const found = look(arg);
      if (found) return found;
      if (now() > end) return null;
      pages = await ask(end, ahead);
      if (pages.some(({ loading }) => loading)) continue;
      const step = Math.min(next(), ...pages.map(({ due }) => due - ahead));
      // One due now comes by itself.
      if (!(step > 20 && step < Infinity)) continue;
      const by = Math.ceil(step);
      // (Not past the end of the wait: what it is for may come without a timer.)
      if (now() + by > end) continue;
      // What a design does then has come to the canvas before its own timers.
      await ask(end, ahead + by);
      await frame();
      // It may have brought another design, which the canvas waits for too.
      const all = await ask(end, ahead);
      if (all.some(({ loading }) => loading)) continue;
      skip(by);
    }
  };
};

/**
 * Waits until `look(arg)` answers in the page, as `until` does, and skips what
 * only a timer of the canvas or of a design has to come for meanwhile.
 */
export async function skipUntil(page, what, look, arg, timeout = 30_000) {
  // (The page ends the wait itself, unless it draws no frame any more.)
  const found = await withTestDeadline(
    page.evaluate(
      async ([source, given, ms]) =>
        Boolean(
          await window.__skipUntil(
            new Function(`return (${source})`)(),
            given,
            ms,
          ),
        ),
      [String(look), arg, timeout],
    ),
    {
      message: `the page stood still in the wait for ${what}`,
      ms: timeout + 1000,
    },
  );
  if (!found)
    throw new Error(
      `waited ${timeout} ms for ${what} (${await page.evaluate(() => window.__waitsFor())})`,
    );
}
