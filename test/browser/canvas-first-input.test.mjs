/**
 * What a person does first in a design that is not live yet, with a mouse
 * (#34653): it is shown as soon as its page draws what its copy does, never
 * while a picture, a background or a font of it is missing, and its click is
 * made once. What is typed before that arrives in WebKit, where the canvas has
 * a field of its own for it. Chromium and WebKit.
 *
 * Each case has a canvas of its own, whose designs nobody has used yet: they
 * come to rest on a clock that skips the wait for it (page-clock.mjs), and from
 * then on it is the browser's own. The two cases most exposed to the order of
 * timers and messages have no such clock: a design shown only once its click was
 * made, and one clicked while its finished copy is still drawn.
 *
 * Run with `node --test test/browser/canvas-first-input.test.mjs`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { webkit } from "@playwright/test";

import { sharedClock, skipUntil } from "../helpers/page-clock.mjs";
import {
  ENGINES,
  cardOf,
  copyOf,
  drawTwins,
  frameOf,
  frames,
  stage,
  until,
} from "../helpers/twin-stage.mjs";

drawTwins();

const SLOW = "https://slow.test/";

/** A form whose Send needs text, and says every press. */
const form = ({ head = "", body = "", script = "" } = {}) =>
  `<!doctype html><html><head><style>body{margin:0;font:16px/24px sans-serif}input,button{display:block;box-sizing:border-box;width:300px;height:40px;margin:10px;font:16px sans-serif}</style>${head}</head><body><input id="name"><button type="button" id="send" disabled>Send</button><p>Text</p>${body}<script>
(function () {
  var name = document.getElementById("name"), send = document.getElementById("send");
  name.addEventListener("input", function () { send.disabled = !name.value; });
  send.addEventListener("click", function () { parent.postMessage({ heard: "Send " + name.value }, "*"); });
  document.addEventListener("click", function (event) { parent.postMessage({ heard: "click " + event.target.id }, "*"); });
  ${script}
})();
</script></body></html>`;
/** What a late script changes, with no element or box of its own. */
const READY = `
document.body.classList.add("ready");
var bar = document.getElementById("bar");
if (bar) bar.value = 8;`;
const READIES = `<script async src="${SLOW}ready.js"></script>`;
/** Its page goes on loading, with nothing of it missing. */
const LOADS = `<script async src="${SLOW}late.js"></script>`;
/** A page that never looks like its copy: a word of it is another each time. */
const WORD = '<p id="word"></p>';
const NEVER_ALIKE =
  'document.getElementById("word").textContent = Math.random().toString(36);';

/** In the canvas's page: what the designs say, and when one is shown. */
const ears = () => {
  if (window !== top) return;
  window.__heard = [];
  addEventListener("message", (event) => {
    if (event.data?.heard) window.__heard.push(event.data.heard);
  });
  window.__watch = (key) => {
    const box = document.querySelector(`[data-page-key="${key}"]`);
    new MutationObserver(() => {
      if (box.dataset.revealed === "true") window.__heard.push("shown");
    }).observe(box, { attributeFilter: ["data-revealed"] });
  };
};
/** Before the bridge of each frame, which keeps the browser's own timers from
 *  a page's: those of 200 ms or more never run in a page that "holds", so that
 *  it is never said to have settled. */
const holdSettling = () => {
  if (window === top) return;
  window.setTimeout = new Proxy(window.setTimeout, {
    apply: (own, self, given) =>
      window.holds && given[1] >= 200 ? 0 : Reflect.apply(own, self, given),
  });
};
const inits = (...all) => all.map((each) => `(${each})();`).join("\n");

/** What a design asks for of `SLOW`. */
const answer = (path) =>
  path.endsWith(".svg")
    ? {
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="red"/></svg>',
      }
    : path.endsWith(".js")
      ? {
          contentType: "text/javascript",
          body: path === "/ready.js" ? READY : "",
        }
      : { status: 404, body: "" };

/** The canvas with `html` and another design, both at rest unless `rests` is
 *  false, and in the browser's own time where `init` is not `sharedClock`.
 *  From here on what they fetch waits, until `release()`. */
const open = (engine, html, run, { rests = true, init = sharedClock } = {}) =>
  stage(
    engine,
    { width: 1400, height: 700, init: inits(init, ears) },
    async (canvas, page) => {
      let waiting = null;
      const release = () => {
        for (const done of waiting ?? []) done();
        waiting = null;
      };
      await page.route(`${SLOW}**`, async (route) => {
        if (waiting) await new Promise((done) => waiting.push(done));
        await route
          .fulfill({
            headers: {
              "access-control-allow-origin": "*",
              "cache-control": "no-store",
            },
            ...answer(new URL(route.request().url()).pathname),
          })
          .catch(() => {});
      });
      await canvas.mount({
        touch: false,
        fallbackMs: 60_000,
        pages: [html, form({ body: "<p>Another</p>" })].map((each, n) => ({
          key: `d${n}`,
          title: `Design ${n}`,
          html: each,
          viewport: { width: 600, height: 400 },
          placement: { x: n * 700, y: 0 },
        })),
      });
      // As a canvas opens: in the view that fits its designs, at 100% here.
      await page.evaluate(() => window.__view.fit());
      await until(
        page,
        "the view that fits",
        () => window.__drawn?.fit === true,
      );
      const keys = rests ? ["d0", "d1"] : [];
      if (rests)
        // Its finished copy is drawn, and its frame has gone.
        await (init === sharedClock ? skipUntil : until)(
          page,
          "both designs to be at rest",
          (designs) =>
            designs.every(
              ([copy, frame]) =>
                document.querySelector(copy) && !document.querySelector(frame),
            ),
          keys.map((key) => [copyOf(key), frameOf(key)]),
        );
      waiting = [];
      /** The middle of a control in a design's copy. */
      const at = (id, key = "d0") =>
        canvas.copy(
          key,
          (root, name) => {
            const box = root.getElementById(name).getBoundingClientRect();
            return [box.x + box.width / 2, box.y + box.height / 2];
          },
          id,
        );
      const heard = () => page.evaluate(() => window.__heard);
      try {
        await run({
          page,
          canvas,
          at,
          heard,
          release,
          press: async (id, key) => page.mouse.click(...(await at(id, key))),
          hears: (what, count = 1) =>
            until(
              page,
              `${what} to be heard ${count} times`,
              ([say, times]) =>
                window.__heard.filter((each) => each.startsWith(say)).length >=
                times,
              [what, count],
            ),
          shown: (key = "d0") =>
            until(
              page,
              `${key} to be shown`,
              (query) => document.querySelector(query),
              `${cardOf(key)}[data-revealed="true"]`,
            ),
          revealed: (key = "d0") =>
            page.evaluate(
              (query) => document.querySelector(query).dataset.revealed,
              cardOf(key),
            ),
        });
      } finally {
        release();
      }
    },
  );

/** Waits until the field `name` of a design's page has the keyboard. */
const focused = (inside) =>
  until(
    inside,
    "the field to have the keyboard",
    () => document.hasFocus() && document.activeElement.id === "name",
  );
/** Waits until the field `name` of a design's page says `text`. */
const says = (inside, text) =>
  until(
    inside,
    `the field to say ${JSON.stringify(text)}`,
    (value) => document.getElementById("name").value === value,
    text,
  );

/** What a page has yet to draw when it is clicked. */
const MISSING = [
  [
    "a picture is missing",
    { body: `<img alt="" width="80" height="80" src="${SLOW}a.svg">` },
  ],
  [
    "a picture in an SVG is missing",
    {
      body: `<svg width="80" height="80"><image width="80" height="80" href="${SLOW}d.svg"/></svg>`,
    },
  ],
  [
    "a picture in another SVG is missing",
    {
      body: `<svg width="0" height="0" style="position:absolute"><pattern id="p" width="1" height="1"><image width="80" height="80" href="${SLOW}e.svg"/></pattern></svg><svg width="80" height="80"><rect width="80" height="80" fill="url(#p)"/></svg>`,
    },
  ],
  [
    "a background is missing",
    {
      body: `<div style="width:80px;height:80px;background:url(${SLOW}b.svg)"><b>On it</b></div>`,
    },
  ],
  [
    "the backdrop is missing",
    { head: `<style>body{height:0;background:url(${SLOW}f.svg)}</style>` },
  ],
  [
    "a font is missing",
    {
      head: `<style>@font-face{font-family:Slow;src:url(${SLOW}c.woff2)}p{font-family:Slow,serif}</style>`,
    },
  ],
  [
    "a script has yet to take a cover away",
    {
      head: '<style>body:not(.ready)::before{content:"";position:fixed;inset:0;background:#fff;pointer-events:none}</style>',
      body: READIES,
    },
  ],
  [
    "a cover of it still fades away",
    {
      head: `<style>#veil{position:fixed;inset:0;background:#fff;pointer-events:none;transition:opacity 60s}.go #veil{opacity:0}</style>${LOADS}`,
      body: '<div id="veil"></div>',
      script:
        'getComputedStyle(document.getElementById("veil")).opacity; document.body.classList.add("go");',
    },
  ],
  [
    "a script has yet to color an SVG",
    {
      head: "<style>rect{fill:#eee}.ready rect{fill:red}</style>",
      body: `<svg width="80" height="80"><rect width="80" height="80"/></svg>${READIES}`,
    },
  ],
  [
    "a script has yet to fill a bar",
    {
      body: `<progress id="bar" max="10" value="0" style="display:block;width:200px;height:20px"></progress>${READIES}`,
    },
  ],
  // (Each the only thing the script changes: #34110.)
  ...[
    [
      "color a left border",
      "border-left:4px solid #eee",
      "border-left-color:red",
    ],
    [
      "color a right border",
      "border-right:4px solid #eee",
      "border-right-color:red",
    ],
    ["draw an outline", "", "outline:4px solid red"],
    ["give a text its shadow", "", "text-shadow:2px 2px red"],
    ["fill a text with its color", "", "-webkit-text-fill-color:red"],
  ].map(([what, before, after]) => [
    `a script has yet to ${what}`,
    { head: `<style>p{${before}}.ready p{${after}}</style>`, body: READIES },
  ]),
];

// Lost, not made on another row: what the click before changed may be what the
// item is about, wherever it stands.
const RENAMED = [
  [
    "in a table",
    '<table><tr><td><b id="who">Ann</b></td><td><div id="item" class="item">Delete</div></td></tr></table>',
    'document.getElementById("who").textContent = "Bob";',
  ],
  [
    "in a row",
    '<div style="display:flex"><b id="who">Ann</b><div id="item" class="item"><span>Delete</span></div></div>',
    'document.getElementById("who").textContent = "Bob";',
  ],
  [
    "beside a component",
    '<div><span id="who"></span><div id="item" class="item">Delete</div></div>',
    'label.textContent = "Bob";',
  ],
];

for (const [name, engine] of ENGINES) {
  test(`${name}: a clicked design is shown while its page still loads, and Send is pressed once in it (#34653)`, () =>
    open(
      engine,
      form({ head: LOADS }),
      async ({ page, canvas, press, at, heard, hears, shown }) => {
        const send = await at("send");
        await press("name");
        if (engine === webkit) await page.keyboard.type("ab");
        await shown();
        const inside = await canvas.frame("d0");
        assert.notEqual(
          await inside.evaluate(() => document.readyState),
          "complete",
        );
        if (engine !== webkit) {
          await focused(inside);
          await page.keyboard.type("ab");
        }
        await says(inside, "ab");
        await page.mouse.click(...send);
        await hears("Send");
        assert.deepEqual(await heard(), [
          "click name",
          "Send ab",
          "click send",
        ]);
      },
    ));

  test(`${name}: a design clicked and typed in has no focus frame around it (#34653)`, () =>
    open(
      engine,
      form({ body: '<p id="plain">Plain</p>' }),
      async ({ page, press, shown }) => {
        // On nothing that takes the focus.
        await press("plain");
        await page.keyboard.type("ab");
        await shown();
        await frames(page);
        assert.equal(
          await page.evaluate(
            (card) =>
              document.querySelectorAll(
                `${card}[data-key-ring], ${card} [data-key-ring]`,
              ).length,
            cardOf("d0"),
          ),
          0,
        );
      },
    ));

  for (const [what, item, renames] of RENAMED)
    test(`${name}: an item clicked after a field that renamed what it is about is not pressed, ${what} (#34653)`, () =>
      open(
        engine,
        form({
          // Never like its copy: both clicks wait.
          head: `${LOADS}<style>.item { width: 300px; height: 40px; cursor: pointer; }</style>`,
          body: `${item}${WORD}`,
          script: `${NEVER_ALIKE}
  var who = document.getElementById("who"), label = null;
  if (!who.textContent) {
    label = who.attachShadow({ mode: "open" }).appendChild(document.createElement("i"));
    label.textContent = "Ann";
  }
  document.getElementById("item").onclick = function () { parent.postMessage({ heard: "item" }, "*"); };
  name.onclick = function () { ${renames} };`,
        }),
        async ({ page, at, heard, hears, shown, release }) => {
          const places = [await at("name"), await at("item")];
          for (const place of places) await page.mouse.click(...place);
          await hears("click name");
          release();
          await shown();
          assert.deepEqual(await heard(), ["click name"]);
        },
      ));

  for (const [what, options] of MISSING)
    test(`${name}: a clicked design is not shown while ${what}; its click is made, once (#34653)`, () =>
      open(
        engine,
        form(options),
        async ({ page, press, heard, hears, revealed, shown, release }) => {
          await press("name");
          await hears("");
          // The click was made as its page said what it shows: the canvas has
          // drawn again since.
          await frames(page);
          assert.equal(await revealed(), "false", "while it is missing");
          release();
          await shown();
          assert.deepEqual(await heard(), ["click name"]);
        },
      ));

  test(`${name}: a click on a design that never looks like its copy is made, once (#34653)`, () =>
    open(
      engine,
      form({ head: LOADS, body: WORD, script: NEVER_ALIKE }),
      async ({ page, canvas, press, heard }) => {
        await press("name");
        if (engine === webkit) await page.keyboard.type("ab");
        await until(
          await canvas.frame("d0"),
          "the field to have the click, and the text",
          (text) =>
            (text || document.activeElement?.id === "name") &&
            document.getElementById("name")?.value === text,
          engine === webkit ? "ab" : "",
        );
        assert.deepEqual(await heard(), ["click name"]);
      },
    ));

  test(`${name}: a design that never looks like its copy is shown only once its click was made (#34653)`, () =>
    open(
      engine,
      form({ body: WORD, script: NEVER_ALIKE }),
      async ({ page, press, heard, shown }) => {
        await page.evaluate(() => window.__watch("d0"));
        await press("name");
        await shown();
        assert.deepEqual((await heard()).slice(0, 2), ["click name", "shown"]);
      },
      { init: () => {} },
    ));

  // Made later, the click could be on what is there by then, and the label could
  // take the keyboard from where the person went on to.
  test(`${name}: a click on a design that never looks like its copy does not wait, and takes no text from the next one (#34653)`, () =>
    open(
      engine,
      form({
        head: LOADS,
        body: `<label id="label" for="name">Name</label>${WORD}`,
        script: NEVER_ALIKE,
      }),
      async ({ page, canvas, at, hears, shown }) => {
        const label = await at("label");
        const other = await at("name", "d1");
        // The other design is live before.
        await page.mouse.click(...other);
        await shown("d1");
        const inside = await canvas.frame("d1");
        // Whatever the canvas would wait for does not come until it is let go.
        await page.evaluate(() => {
          const { setTimeout: own, clearTimeout: clear } = window;
          const timers = new Map();
          const fire = (id) => {
            const run = timers.get(id);
            timers.delete(id);
            run?.();
          };
          let last = 0;
          // The short ones come at the next frame.
          window.setTimeout = (run, ms, ...rest) => {
            const id = --last;
            timers.set(id, () => run(...rest));
            if (!(ms >= 200)) requestAnimationFrame(() => fire(id));
            return id;
          };
          window.clearTimeout = (id) => {
            if (!timers.delete(id)) clear(id);
          };
          window.__letGo = () => {
            window.setTimeout = own;
            for (const id of [...timers.keys()]) fire(id);
          };
        });
        await page.mouse.click(...label);
        const first = await canvas.frame("d0");
        await until(
          first,
          "its page to be drawn",
          () => document.getElementById("word")?.textContent,
        );
        await hears("click label");
        await page.mouse.click(...other);
        // Both pages have had what the click sends them.
        await hears("click name", 2);
        await page.evaluate(() => window.__letGo());
        await page.keyboard.type("cd");
        await says(inside, "cd");
        assert.equal(
          await first.evaluate(() => document.getElementById("name").value),
          "",
        );
      },
    ));

  // Its frame could be shown while the button is down: the click would be in
  // neither. `ready` is once the frame has loaded, and all that follows from it
  // in the canvas is done.
  const pressed = (run) =>
    open(
      engine,
      form({
        head: LOADS,
        body: `<button type="button" id="go">Go</button>${WORD}`,
        // Never like its copy: it is not shown before it has loaded.
        script: NEVER_ALIKE,
      }),
      async (given) => {
        const { page, canvas, revealed, release } = given;
        await page.evaluate(() => window.__watch("d0"));
        const down = async (place) => {
          await page.mouse.move(...place);
          await canvas.frame("d0");
          await page.evaluate((frame) => {
            window.__loaded = new Promise((done) =>
              document
                .querySelector(frame)
                .addEventListener("load", done, { once: true }),
            );
          }, frameOf("d0"));
          assert.equal(await revealed(), "false");
          await page.mouse.down();
        };
        const ready = async () => {
          release();
          await page.evaluate(() => window.__loaded);
          await frames(page, 5);
        };
        await run({ ...given, down, ready });
      },
    );

  for (const id of ["go", "name"])
    test(`${name}: a design whose frame is ready while the button is down on ${id === "go" ? "a button" : "a field"} in it is shown after the release, and pressed once (#35654)`, () =>
      pressed(
        async ({ page, canvas, at, heard, shown, revealed, down, ready }) => {
          await down(await at(id));
          await ready();
          assert.equal(await revealed(), "false");
          assert.deepEqual(await heard(), []);
          await page.mouse.up();
          if (id === "name" && engine === webkit)
            await page.keyboard.type("ab");
          await shown();
          if (id === "name") {
            const inside = await canvas.frame("d0");
            if (engine !== webkit) {
              await focused(inside);
              await page.keyboard.type("ab");
            }
            await says(inside, "ab");
          }
          assert.deepEqual(await heard(), [`click ${id}`, "shown"]);
        },
      ));

  // Only WebKit has a field of the canvas's own to press again.
  if (engine === webkit)
    test(`${name}: a design whose frame is ready while the button is down again on the field typed in is shown after the release, with the text whole (#35654)`, () =>
      pressed(
        async ({ page, canvas, at, heard, shown, revealed, down, ready }) => {
          const field = await at("name");
          await page.mouse.click(...field);
          await page.keyboard.type("a");
          await down(field);
          await ready();
          assert.equal(await revealed(), "false");
          await page.mouse.up();
          await page.keyboard.type("b");
          await shown();
          await says(await canvas.frame("d0"), "ab");
          assert.deepEqual(await heard(), ["click name", "shown"]);
        },
      ));

  // Clicked while the canvas still draws its finished copy in a hidden frame,
  // which has loaded: only the press keeps that frame back. Asked again before
  // the click what it draws, a large page would answer the click late, and what
  // is typed next would be lost.
  test(`${name}: a design clicked while its finished copy is still drawn gets the click at once, and is not asked again what it draws (#35654)`, () =>
    open(
      engine,
      form({
        body: '<button type="button" id="go">Go</button>',
        // It is never said to have settled, so its copy is not finished.
        script: `
  window.holds = true;
  window.got = [];
  addEventListener("message", function (event) {
    var data = event.data || {};
    window.got.push(data.type + (data.paint === "now" ? " now" : ""));
  }, true);`,
      }),
      async ({ page, canvas, at, heard, shown }) => {
        const inside = await canvas.frame("d0");
        await until(
          inside,
          "its hidden frame to have loaded",
          () => document.readyState === "complete",
        );
        await page.evaluate(() => window.__watch("d0"));
        await frames(page, 10);
        const place = await at("go");
        // The pointer has not been there: its hidden frame is there for the copy.
        const drawn = () =>
          page.evaluate((card) => {
            const box = document.querySelector(card);
            return {
              frame: !!box.querySelector("iframe"),
              shown: box.dataset.revealed,
            };
          }, cardOf("d0"));
        assert.deepEqual(await drawn(), { frame: true, shown: "false" });
        await page.mouse.move(...place);
        await page.mouse.down();
        const before = await inside.evaluate(() => window.got.length);
        assert.deepEqual(await drawn(), { frame: true, shown: "false" });
        await page.mouse.up();
        await shown();
        assert.deepEqual(await heard(), ["click go", "shown"]);
        const since = await inside.evaluate((n) => window.got.slice(n), before);
        assert.equal(since[0], "cp-plan-replay-tap", since.join(", "));
        assert.ok(!since.includes("cp-plan-capture now"), since.join(", "));
      },
      { rests: false, init: holdSettling },
    ));

  test(`${name}: a design whose frame is ready is shown once the pointer leaves it with the button down, and nothing is pressed (#35654)`, () =>
    pressed(async ({ page, at, heard, shown, revealed, down, ready }) => {
      await down(await at("go"));
      await ready();
      assert.equal(await revealed(), "false");
      // On the next design.
      await page.mouse.move(...(await at("name", "d1")));
      await shown();
      await page.mouse.up();
      assert.deepEqual(await heard(), ["shown"]);
    }));

  test(`${name}: what is typed after the person went on to another design is not in the first (#34653)`, () =>
    open(engine, form({ head: LOADS }), async ({ page, canvas, at }) => {
      const places = [await at("name"), await at("name", "d1")];
      await page.mouse.click(...places[0]);
      await page.keyboard.type("ab");
      await page.mouse.click(...places[1]);
      const inside = await canvas.frame("d1");
      if (engine !== webkit) await focused(inside);
      await page.keyboard.type("cd");
      await says(inside, "cd");
      const first = await page.$(frameOf("d0"));
      // (Chromium's may lack a letter typed before it had the focus.)
      if (first)
        assert.match(
          await (
            await first.contentFrame()
          ).evaluate(() => document.getElementById("name").value),
          engine === webkit ? /^(ab)?$/ : /^a?b?$/,
        );
    }));
}
