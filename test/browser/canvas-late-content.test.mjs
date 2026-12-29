/**
 * A design that shows a loading state and puts its content in later, by a timer
 * of its own, rests with that content and no frame (#34110), with a mouse. A
 * design whose timer sets itself again does not keep its place for ever.
 * Chromium and WebKit; what the page's bridge and the canvas say to each other
 * is in canvas-twin.test.mjs and packages/ui's PlanCanvas.waiting.test.tsx.
 *
 * The canvas and its designs share a clock that skips to the next timer once
 * nothing else is left to wait for (page-clock.mjs), but in one test: a browser
 * may run a hidden frame's timers late, so that one is in the browser's time.
 *
 * One that a request fills rests on its loading state, and the canvas says so
 * once a person has pointed at it (#36475); the rest of that check is in
 * packages/ui's restCheck.test.ts.
 *
 * Run with `node --test test/browser/canvas-late-content.test.mjs`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedClock, skipUntil } from "../helpers/page-clock.mjs";
import {
  ENGINES,
  cardOf,
  copyOf,
  drawTwins,
  seen,
  stage,
  until,
} from "../helpers/twin-stage.mjs";

drawTwins();

const doc = (body) =>
  `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}</style></head><body>${body}</body></html>`;
const list = (ms) =>
  doc(
    `<ul id="list"><li>Loading</li></ul><script>setTimeout(() => { document.getElementById("list").innerHTML = "<li>Content</li>"; }, ${ms});</script>`,
  );
const component = (ms) =>
  doc(
    `<x-part></x-part><script>customElements.define("x-part", class extends HTMLElement { connectedCallback() { const root = this.attachShadow({ mode: "open" }); root.innerHTML = "<p>Loading</p>"; setTimeout(() => { root.innerHTML = "<p>Content</p>"; }, ${ms}); } });</script>`,
  );
const defined = (ms) =>
  doc(
    `<x-late>Loading</x-late><script>setTimeout(() => customElements.define("x-late", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<p>Content</p>"; } }), ${ms});</script>`,
  );
/** A timer that sets the one that brings the content. */
const chained = doc(
  `<p id="part">Loading</p><script>setTimeout(() => setTimeout(() => { document.getElementById("part").textContent = "Content"; }, 1000), 1000);</script>`,
);
/** One that looks at its timers: they are the browser's own, as it sees them. */
const looks = doc(
  `<p id="part">Loading</p><script>Object.prototype.get = () => "changed"; const native = ["setTimeout", "clearTimeout", "clearInterval"].filter((name) => { const own = window[name]; return /\\[native code\\]/.test(Function.prototype.toString.call(own)) && !("prototype" in own) && own.name === name; }); setTimeout(() => { document.getElementById("part").textContent = native.length === 3 ? "Content" : "Only " + native; }, 1000);</script>`,
);
/** Blank until its timer runs, on a canvas that shows its state "two". */
const state = doc(
  `<p data-kit-state="tab:one"></p><p data-kit-state="tab:two" hidden></p><script>setTimeout(() => { const [one, two] = document.querySelectorAll("p"); one.textContent = "Not this"; two.textContent = "Content"; }, 1000);</script>`,
);
const clock = doc(
  `<p>Clock</p><p id="time">0</p><script>(function tick() { document.getElementById("time").textContent = Math.round(performance.now()); setTimeout(tick, 1000); })();</script>`,
);

const DESIGNS = [
  ["a component filled after 0.3 s", component(300)],
  ["a list filled after 1 s", list(1000)],
  ["a component filled after 1 s", component(1000)],
  ["a component filled after 1.5 s", component(1500)],
  ["a list filled after 3 s", list(3000)],
  ["a component filled after 3 s", component(3000)],
  ["an element defined after 3 s", defined(3000)],
  ["one filled by a timer another set", chained],
  ["one that looks at its timers", looks],
  ["one in a state chosen before", state, { tab: "two" }],
];

/** Those of a second at most, and the one whose timer sets another. */
const OWN_TIME = [
  ["a list filled after 1 s", list(1000)],
  ["a component filled after 1 s", component(1000)],
  ["one filled by a timer another set", chained],
];

/** Filled by a request, which the test answers. */
const requested = doc(
  `<ul id="list"><li>Loading</li></ul><script>fetch("https://data.test/list").then((r) => r.json()).then((rows) => { document.getElementById("list").innerHTML = rows.map((each) => "<li>" + each + "</li>").join(""); });</script>`,
);
/** Shows more only under the pointer, and takes a moment to close. */
const tooltip = doc(
  `<style>body{height:200px}</style><p>Complete</p><script>const root = document.documentElement; root.onpointerenter = () => { document.body.insertAdjacentHTML("beforeend", "<p id='tip'>One more line, only under the pointer</p>"); }; root.onpointerleave = () => setTimeout(() => document.getElementById("tip").remove(), 200);</script>`,
);

const row = (designs) =>
  designs.map(([title, html, kitState], n) => ({
    key: `d${n}`,
    title,
    html,
    ...(kitState ? { kitState } : {}),
    viewport: { width: 200, height: 200 },
    placement: { x: 20 + (n % 5) * 230, y: 60 + Math.floor(n / 5) * 260 },
  }));

/** In the page: each design's copy in words, whether it has a frame, and the
 *  most frames there have been at once. */
const watch = () => {
  const words = (node) =>
    [...node.childNodes]
      .map((each) =>
        each.nodeType === 3
          ? each.data
          : each.hidden || /^(STYLE|SCRIPT)$/.test(each.nodeName)
            ? ""
            : words(each.shadowRoot ?? each),
      )
      .join(" ")
      .trim();
  window.__designs = () =>
    [...document.querySelectorAll("[data-page-key]")].map((card) => {
      const copy = card.querySelector('[data-testid="plan-canvas-twin"]');
      return {
        copy: copy?.shadowRoot ? words(copy.shadowRoot) : null,
        frame: card.querySelector("iframe") !== null,
      };
    });
  window.__most = 0;
  new MutationObserver(() => {
    window.__most = Math.max(
      window.__most,
      document.querySelectorAll("[data-page-key] iframe").length,
    );
  }).observe(document, { childList: true, subtree: true });
};

/** Where the canvas has its corner. Not at 0, 0: Chromium has the pointer there
 *  on a page used before, and a design under the pointer does not rest. */
const CORNER = { x: 50, y: 50 };

/** Draws `designs` and gives what they show at rest: no frame is left. */
const rested = (engine, designs, { init, meanwhile } = {}) =>
  stage(
    engine,
    { width: 1280, height: 800, ...(init ? { init } : {}) },
    async (canvas, page) => {
      await canvas.mount(
        { pages: row(designs) },
        { ...CORNER, theme: () => page.evaluate(watch) },
      );
      await meanwhile?.(page);
      await (init ? skipUntil : until)(
        page,
        "every design to be at rest",
        () => window.__most > 0 && window.__designs().every((d) => !d.frame),
      );
      assert.ok((await page.evaluate(() => window.__most)) <= 7);
      return page.evaluate(() => window.__designs().map(({ copy }) => copy));
    },
  );
/** Each of `designs` shows its content. */
const filled = (designs, copies) =>
  assert.deepEqual(
    designs.map(([title], n) => `${title}: ${copies[n]}`),
    designs.map(([title]) => `${title}: Content`),
  );

/** What a person can change in a design, next to a timer that has nothing to do
 *  with it, due after `ms` (none: no timer). */
const usable = (ms) =>
  doc(
    `<style>body>:not(script){display:block;height:24px;margin:0}#menu{display:none}#menu.open{display:block}</style><p id="late">Early</p><div id="tab">Tab</div><p id="panel">One</p><input id="field"><input id="box" type="checkbox"><button id="more">More</button><button id="save">Save</button><p id="menu">Menu</p><script>const at = (id) => document.getElementById(id); at("tab").onclick = () => { at("panel").textContent = "Two"; }; at("more").onclick = () => at("menu").classList.toggle("open"); at("save").onclick = () => { at("panel").textContent = "Saving"; setTimeout(() => { at("panel").textContent = "Saved"; }, 2000); }; ${ms ? `setTimeout(() => { at("late").textContent = "Late"; }, ${ms});` : ""}</script>`,
  );
const CHANGES = [
  ["tab", "Two,,false,none"],
  ["field", "One,Ada,false,none"],
  ["box", "One,,true,none"],
  ["more", "One,,false,block"],
  // Its answer comes when the 1.5 s after a click are over.
  ["save", "Saved,,false,none"],
];
const WAITING = CHANGES.map((_, n) => n);

/** In each design's frame, before the bridge: a timer of more than 5 s does not
 *  run until the test says so, however slow the machine is. `__fire` sets the
 *  frame's clock to when the first is due, and runs it and what is due just
 *  after it (the bridge's own, behind it). With `__atOnce` a frame does so by
 *  itself once its bridge waits: for its timer, and for the limit. */
const holdTimers = () => {
  // Nor does the canvas give up on one meanwhile.
  if (window === top) {
    window.setTimeout = new Proxy(window.setTimeout, {
      apply: (own, self, given) =>
        given[1] === 20_000 ? -1 : Reflect.apply(own, self, given),
    });
    return;
  }
  const read = performance.now.bind(performance);
  const held = [];
  let ahead = 0;
  performance.now = () => read() + ahead;
  window.setTimeout = new Proxy(window.setTimeout, {
    apply(own, self, given) {
      const [act, ms] = given;
      if (!(ms > 5000)) return Reflect.apply(own, self, given);
      held.push([performance.now() + ms, act]);
      if (window.__atOnce && held.length === 3) queueMicrotask(window.__fire);
      return -held.length;
    },
  });
  window.__fire = () => {
    const first = Math.min(...held.map(([due]) => due));
    const now = held.filter(([due]) => due < first + 500);
    ahead += Math.max(...now.map(([due]) => due)) - performance.now();
    for (const [, act] of now.sort(([a], [b]) => a - b)) act();
  };
};

/** Changes each of five designs that wait for a timer, then seven others, which
 *  takes the five's places; `meanwhile` runs in between. Then the others are
 *  published again, so that there is room. Gives the five's copies as they were
 *  let go, and at rest after that. */
const change = (engine, meanwhile) =>
  stage(
    engine,
    {
      width: 1700,
      height: 1000,
      init: `(${sharedClock})();\n(${holdTimers})();`,
      // What this test has every later page run stays with its page.
      alone: true,
    },
    async (canvas, page) => {
      const pages = (others, next = others) => ({
        pages: Array.from({ length: WAITING.length + 7 }, (_, n) => ({
          key: `d${n}`,
          title: `d${n}`,
          html:
            n < WAITING.length
              ? usable(9000)
              : n === WAITING.length
                ? next
                : others,
          viewport: { width: 200, height: 200 },
          placement: { x: 20 + (n % 5) * 320, y: 40 + Math.floor(n / 5) * 310 },
        })),
      });
      await canvas.mount(pages(usable()), {
        ...CORNER,
        theme: () =>
          page.evaluate(() => {
            // Those that settled for good: their copies are the last.
            window.__done = new Set();
            addEventListener("message", ({ data, source }) => {
              if (data?.type !== "cp-plan-dom-snapshot") return;
              window.__answered ||= data.html.includes(">Saved<");
              if (!data.settled || data.waiting) return;
              for (const frame of document.querySelectorAll("iframe"))
                if (frame.contentWindow === source)
                  window.__done.add(frame.title);
            });
          }),
      });
      await skipUntil(
        page,
        "the five to be quiet, their timers still to come",
        (copies) =>
          copies.every((copy) => document.querySelector(copy)) &&
          document.querySelectorAll("[data-page-key] iframe").length ===
            copies.length,
        WAITING.map((n) => copyOf(`d${n}`)),
      );
      const press = async (key, id) => {
        const box = await canvas.box(key);
        await page.mouse.click(box.x + 150, box.y + 10);
        await seen(page, `${cardOf(key)}[data-revealed="true"] iframe`);
        await page
          .locator(`${cardOf(key)} iframe`)
          .contentFrame()
          .locator(`#${id}`)
          .click();
        if (id === "field") await page.keyboard.type("Ada");
      };
      const copies = () =>
        page.evaluate(
          (five) =>
            five.map((copy) => {
              const at = (id) =>
                document.querySelector(copy).shadowRoot.getElementById(id);
              return [
                at("panel").textContent,
                at("field").value,
                at("box").checked,
                getComputedStyle(at("menu")).display,
                at("late").textContent,
              ].join();
            }),
          WAITING.map((n) => copyOf(`d${n}`)),
        );
      for (const [n, [id]] of CHANGES.entries()) await press(`d${n}`, id);
      await page.mouse.move(1690, 990);
      await skipUntil(
        page,
        "the answer, with the timer still to come",
        () => window.__answered,
      );
      await meanwhile(page);
      for (let n = WAITING.length; n < WAITING.length + 7; n += 1)
        await press(`d${n}`, "tab");
      await page.mouse.move(1690, 990);
      await skipUntil(
        page,
        "the six changed last to have the places",
        (first) =>
          [...document.querySelectorAll("[data-page-key]")].every(
            (card, n) => (card.querySelector("iframe") !== null) === n > first,
          ),
        WAITING.length,
      );
      const letGo = await copies();
      // One started again would have its timer run.
      await page.addInitScript(() => {
        window.__atOnce = true;
      });
      await canvas.update(pages(doc("<p>Published again</p>"), list(1000)));
      // One of the others waits for its content now, last in line: it has it
      // only after each of the five that would start again has started.
      await skipUntil(
        page,
        "the design published again to rest with its content, and the five",
        ([next, ...five]) =>
          document
            .querySelector(next)
            ?.shadowRoot?.textContent.includes("Content") &&
          five.every((card) => !document.querySelector(`${card} iframe`)),
        [copyOf(`d${WAITING.length}`), ...WAITING.map((n) => cardOf(`d${n}`))],
      );
      return [letGo, await copies()];
    },
  );

/** What a page that is held loads. */
const LOADS = '<script async src="https://slow.test/a.js"></script>';
/** Runs `test` while such pages load, until it calls what it is given. The page
 *  goes on to the next test, so nothing of this stays on it. */
async function whileHeld(page, test) {
  let letLoad;
  const held = new Promise((done) => (letLoad = done));
  const slow = async (route) => {
    await held;
    await route
      .fulfill({ contentType: "text/javascript", body: "" })
      .catch(() => {});
  };
  await page.route("https://slow.test/**", slow);
  try {
    await test(letLoad);
  } finally {
    letLoad();
    await page.unroute("https://slow.test/**", slow);
  }
}

/** A page that says `word` to the canvas after `ms`. */
const says = (word, ms) =>
  `<script>setTimeout(() => parent.postMessage("${word}", "*"), ${ms})</script>`;

/** In the page, for tests of the clock alone: adds pages as the canvas has
 *  them, and writes down what they say. */
const withPages = () => {
  window.__add = (srcdoc) => {
    const page = document.createElement("iframe");
    page.setAttribute("sandbox", "allow-scripts");
    page.setAttribute("srcdoc", srcdoc);
    document.body.append(page);
  };
  window.__said = [];
  addEventListener("message", ({ data }) => {
    if (typeof data === "string") window.__said.push(data);
  });
};

for (const [name, engine] of ENGINES) {
  // The clock itself: what it skips while a page loads, a slow machine would
  // meet as a limit that is over too soon.
  test(`${name}: the shared clock waits for a design that a skipped timer brings`, () =>
    stage(
      engine,
      { width: 1280, height: 800, init: sharedClock },
      async (canvas, page) => {
        await whileHeld(page, async (letLoad) => {
          // The first page asks for the second after 3 s, and the canvas has a
          // timer of its own at 3.5 s.
          await page.evaluate(withPages);
          await page.evaluate(
            (second) => {
              // How much of the canvas's time was skipped, not lived through.
              const start = performance.now() - document.timeline.currentTime;
              window.__skipped = () =>
                performance.now() - document.timeline.currentTime - start;
              addEventListener("message", ({ data }) => {
                if (data === "next") window.__add(second);
              });
              setTimeout(() => window.__said.push("canvas"), 3500);
            },
            says("second", 9000) + LOADS,
          );
          await page.evaluate(
            (first) => window.__add(first),
            says("next", 3000),
          );
          await skipUntil(page, "the second page, and ten looks", () => {
            if (window.__said.length)
              window.__looks = (window.__looks ?? 0) + 1;
            return window.__looks > 10;
          });
          const skipped = await page.evaluate(() => window.__skipped());
          assert.ok(
            skipped < 1000,
            `the canvas skipped ${skipped} ms while the second page loads`,
          );
          const own = await page
            .frames()
            .at(-1)
            .evaluate(() => performance.now() - document.timeline.currentTime);
          assert.ok(
            own < 1000,
            `the second page skipped ${own} ms as it loads`,
          );
          letLoad();
          await skipUntil(
            page,
            "the second page's timer",
            () => window.__said.length > 2,
          );
          assert.deepEqual(await page.evaluate(() => window.__said), [
            "next",
            "canvas",
            "second",
          ]);
        });
      },
    ));

  test(`${name}: the shared clock keeps the order of timers, and the whole of a wait`, () =>
    stage(
      engine,
      { width: 1280, height: 800, init: sharedClock },
      async (_canvas, page) => {
        await page.evaluate(() => {
          window.__ran = [];
          for (let n = 0; n < 300; n += 1)
            setTimeout(() => window.__ran.push(n), 1000);
        });
        await skipUntil(page, "300 timers", () => window.__ran.length === 300);
        assert.deepEqual(
          await page.evaluate(() => window.__ran),
          Array.from({ length: 300 }, (_, n) => n),
          "timers changed places",
        );
        // The canvas sets a timer because of what a page says, while all go on to
        // one that is due later: it is not passed.
        await page.evaluate(withPages);
        await page.evaluate(
          (page) => {
            addEventListener("message", () => {
              const from = performance.now();
              const took = () => (window.__took = performance.now() - from);
              setTimeout(took, 2000);
            });
            window.__add(page);
          },
          says("go", 5000),
        );
        await skipUntil(page, "the timer it set", () => window.__took);
        const took = await page.evaluate(() => window.__took);
        assert.ok(took < 3000, `a timer of 2000 ms ran after ${took} ms`);
        // The only timer is due after the wait: what comes without one is still
        // waited for.
        await page.evaluate(() => setTimeout(() => {}, 60_000));
        await skipUntil(page, "ten looks", () => {
          window.__looks = (window.__looks ?? 0) + 1;
          return window.__looks > 10;
        });
      },
    ));

  test(`${name}: the shared clock skips nothing while a design still loads`, () =>
    stage(
      engine,
      { width: 1280, height: 800, init: sharedClock },
      async (_canvas, page) => {
        await whileHeld(page, async (letLoad) => {
          // One that has loaded, one that loads, and the canvas: each has a
          // timer to go on to.
          await page.evaluate(withPages);
          await page.evaluate(
            (pages) => {
              setTimeout(() => window.__said.push("canvas"), 3500);
              pages.forEach(window.__add);
            },
            [says("loaded", 3000), says("loading", 9000) + LOADS],
          );
          // It looks at the clock some times over, and finds the page loading.
          await skipUntil(page, "ten looks", () => {
            window.__looks = (window.__looks ?? 0) + 1;
            return window.__looks > 10;
          });
          const said = () => page.evaluate(() => window.__said);
          assert.deepEqual(await said(), [], "went on while a design loads");
          letLoad();
          await skipUntil(
            page,
            "all three timers",
            () => window.__said.length === 3,
          );
          assert.deepEqual(await said(), ["loaded", "canvas", "loading"]);
        });
      },
    ));

  test(`${name}: designs whose content comes late rest with it (#34110)`, async () => {
    filled(DESIGNS, await rested(engine, DESIGNS, { init: sharedClock }));
  });

  test(`${name}: designs whose content comes late rest with it in the browser's own time (#34110)`, async () => {
    filled(OWN_TIME, await rested(engine, OWN_TIME));
  });

  // In the browser's own time: whether the canvas asks before the tooltip has
  // closed, or after, is what it is about.
  test(`${name}: a design whose request is answered under the pointer is said to have rested on less, once the pointer has left it; one with a tooltip is not (#36475)`, () =>
    stage(engine, { width: 1280, height: 800 }, async (canvas, page) => {
      let answer;
      await page.route("https://data.test/list", (route) => {
        answer = () =>
          route.fulfill({
            json: ["One", "Two", "Three"],
            headers: { "access-control-allow-origin": "*" },
          });
      });
      await canvas.mount(
        {
          pages: row([
            ["filled by a request", requested],
            ["with a tooltip", tooltip],
          ]),
        },
        {
          ...CORNER,
          theme: () =>
            page.evaluate(() => {
              window.__checks = [];
              addEventListener("codepress:interaction-surface", ({ detail }) =>
                window.__checks.push(detail),
              );
            }),
        },
      );
      await canvas.rested("d0", "d1");
      for (const key of ["d0", "d1"]) await canvas.letGo(key);
      assert.equal(
        await canvas.copy("d0", (root) => root.querySelector("li").textContent),
        "Loading",
      );

      /** Points at a design, and leaves it once its live page says `words`. */
      const visit = async (key, words, meanwhile) => {
        const from = await canvas.heard();
        const says = (text) =>
          canvas.untilSaid(
            text,
            (said, given) =>
              said.type === "dom-snapshot" &&
              said.settled &&
              said.key === given.key &&
              said.html.includes(given.text),
            { key, text },
            from,
          );
        await canvas.reach(key, 90, 90);
        await canvas.point(key, 92, 90);
        await meanwhile?.(says);
        await says(words);
        await page.mouse.move(1200, 700);
        await canvas.letGo(key);
        return page.evaluate(() => window.__checks.splice(0));
      };

      const [began, ended, ...more] = await visit(
        "d0",
        "<li>Three</li>",
        async (says) => {
          await says("<li>Loading</li>");
          await answer();
        },
      );
      assert.deepEqual(more, []);
      assert.equal(began.phase, "checking");
      assert.equal(ended.signal, "rest_stale");
      assert.equal(ended.phase, "failed");
      const { liveMs, ...found } = ended.rest;
      assert.ok(liveMs > 0);
      assert.deepEqual(found, {
        piecesAtRest: 1,
        piecesLive: 3,
        charsAtRest: "Loading".length,
        charsLive: "OneTwoThree".length,
        afterSettle: true,
      });

      const tip = await visit("d1", "only under the pointer");
      assert.deepEqual(
        tip.map(({ phase }) => phase),
        ["checking", "passed"],
      );
    }));

  test(`${name}: a clock is let go 10 s after it loaded, and its place goes to the next design (#34110)`, async () => {
    const copies = await rested(
      engine,
      [
        ...Array.from({ length: 6 }, (_, n) => [`Clock ${n}`, clock]),
        ["a list", list(1000)],
      ],
      {
        init: sharedClock,
        // Six wait at a time: the seventh comes after a clock is let go.
        meanwhile: (page) =>
          until(
            page,
            "six designs to have a frame",
            () => window.__designs().filter((d) => d.frame).length === 6,
          ),
      },
    );
    assert.equal(copies.at(-1), "Content");
    // A clock says when it was drawn: at its last second before it was let go.
    // (When exactly that is, canvas-twin.test.mjs says.)
    const drawn = copies
      .slice(0, 6)
      .map((copy) => Number(copy.match(/\d+$/)[0]));
    assert.ok(
      drawn.every((ms) => ms > 8000),
      String(drawn),
    );
  });

  for (const [when, late] of [
    ["before", "Early"],
    ["after", "Late"],
  ])
    test(`${name}: what a person changed in a design that waits for a timer stays when it is let go ${when} that runs, also once there is room again (#34110)`, async () => {
      const kept = CHANGES.map(([, state]) => `${state},${late}`);
      const [letGo, atRest] = await change(engine, async (page) => {
        if (when === "before") return;
        for (const n of WAITING)
          await page
            .locator(`${cardOf(`d${n}`)} iframe`)
            .contentFrame()
            .locator("body")
            .evaluate(() => window.__fire());
        await skipUntil(
          page,
          "the five to have settled for good",
          (titles) => titles.every((title) => window.__done.has(title)),
          WAITING.map((n) => `d${n}`),
        );
      });
      assert.deepEqual(letGo, kept);
      assert.deepEqual(atRest, kept);
    });
}
