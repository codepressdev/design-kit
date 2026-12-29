/**
 * A design that shows a loading state and puts its content in later, by a timer
 * of its own, rests with that content and no frame (#34110), with a mouse. A
 * design whose timer sets itself again does not keep its place for ever. In
 * real frames: a browser may run a hidden one's timers late. Chromium and
 * WebKit; what the page's bridge and the canvas say to each other is in
 * canvas-twin.test.mjs and packages/ui's PlanCanvas.waiting.test.tsx.
 *
 * Run with `node --test test/browser/canvas-late-content.test.mjs`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium, webkit } from "@playwright/test";

import { mount } from "../helpers/twin-canvas.mjs";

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

async function open(engine, designs, run) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, { pages: row(designs) }, () => page.evaluate(watch));
    // At rest: no frame is left.
    const rest = () =>
      page.waitForFunction(
        () => window.__most > 0 && window.__designs().every((d) => !d.frame),
      );
    await run(page, rest);
    assert.ok((await page.evaluate(() => window.__most)) <= 7);
  } finally {
    await browser.close();
  }
}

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
 *  published again, so that there is room. */
async function change(engine, meanwhile) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1700, height: 1000 },
    });
    await page.addInitScript(holdTimers);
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
    await mount(page, pages(usable()), () =>
      page.evaluate(() => {
        // Those that settled for good: their copies are the last.
        window.__done = new Set();
        addEventListener("message", ({ data, source }) => {
          if (data?.type !== "cp-plan-dom-snapshot") return;
          window.__answered ||= data.html.includes(">Saved<");
          if (!data.settled || data.waiting) return;
          for (const frame of document.querySelectorAll("iframe"))
            if (frame.contentWindow === source) window.__done.add(frame.title);
        });
      }),
    );
    // Quiet, and its timer still to come.
    await page.waitForFunction(
      (waiting) =>
        waiting.every((n) =>
          document.querySelector(
            `[data-page-key="d${n}"] [data-testid="plan-canvas-twin"]`,
          ),
        ) &&
        document.querySelectorAll("[data-page-key] iframe").length ===
          waiting.length,
      WAITING,
    );
    const press = async (key, id) => {
      const card = page.locator(`[data-page-key="${key}"]`);
      const box = await card.boundingBox();
      await page.mouse.click(box.x + 150, box.y + 10);
      await page.waitForSelector(
        `[data-page-key="${key}"][data-revealed="true"] iframe`,
      );
      const frame = card.locator("iframe").contentFrame();
      await frame.locator(`#${id}`).click();
      if (id === "field") await page.keyboard.type("Ada");
    };
    const copies = () =>
      page.evaluate(
        (waiting) =>
          waiting.map((n) => {
            const at = (id) =>
              document
                .querySelector(
                  `[data-page-key="d${n}"] [data-testid="plan-canvas-twin"]`,
                )
                .shadowRoot.getElementById(id);
            return [
              at("panel").textContent,
              at("field").value,
              at("box").checked,
              getComputedStyle(at("menu")).display,
              at("late").textContent,
            ].join();
          }),
        WAITING,
      );
    for (const [n, [id]] of CHANGES.entries()) await press(`d${n}`, id);
    await page.mouse.move(1690, 990);
    // The answer has come, and the canvas has it, with the timer still to come.
    await page.waitForFunction(() => window.__answered);
    await meanwhile(page);
    for (let n = WAITING.length; n < WAITING.length + 7; n += 1)
      await press(`d${n}`, "tab");
    await page.mouse.move(1690, 990);
    // The six changed last have the places.
    await page.waitForFunction(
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
    await page.evaluate(
      (config) => window.__update(config),
      pages(doc("<p>Published again</p>"), list(1000)),
    );
    // One of the others waits for its content now, last in line: it has it only
    // after each of the five that would start again has started.
    await page.waitForFunction(
      (waiting) =>
        document
          .querySelector(
            `[data-page-key="d${waiting.length}"] [data-testid="plan-canvas-twin"]`,
          )
          ?.shadowRoot?.textContent.includes("Content") &&
        waiting.every(
          (n) => !document.querySelector(`[data-page-key="d${n}"] iframe`),
        ),
      WAITING,
    );
    return [letGo, await copies()];
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: designs whose content comes late rest with it (#34110)`, () =>
    open(engine, DESIGNS, async (page, rest) => {
      await rest();
      const at = await page.evaluate(() => window.__designs());
      assert.deepEqual(
        DESIGNS.map(([title], n) => `${title}: ${at[n].copy}`),
        DESIGNS.map(([title]) => `${title}: Content`),
      );
    }));

  test(`${name}: a clock is let go 10 s after it loaded, and its place goes to the next design (#34110)`, () =>
    open(
      engine,
      [
        ...Array.from({ length: 6 }, (_, n) => [`Clock ${n}`, clock]),
        ["a list", list(1000)],
      ],
      async (page, rest) => {
        // Six wait at a time: the seventh comes after a clock is let go.
        await page.waitForFunction(
          () => window.__designs().filter((d) => d.frame).length === 6,
        );
        await rest();
        const at = await page.evaluate(() => window.__designs());
        assert.equal(at.at(-1).copy, "Content");
        // A clock says when it was drawn: long after it had settled first. (When
        // exactly it is let go, canvas-twin.test.mjs says, on a clock of its own.)
        const drawn = at
          .slice(0, 6)
          .map(({ copy }) => Number(copy.match(/\d+$/)[0]));
        assert.ok(
          drawn.every((ms) => ms > 4000),
          String(drawn),
        );
      },
    ));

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
            .locator(`[data-page-key="d${n}"] iframe`)
            .contentFrame()
            .locator("body")
            .evaluate(() => window.__fire());
        await page.waitForFunction(
          (waiting) => waiting.every((n) => window.__done.has(`d${n}`)),
          WAITING,
        );
      });
      assert.deepEqual(letGo, kept);
      assert.deepEqual(atRest, kept);
    });
}
