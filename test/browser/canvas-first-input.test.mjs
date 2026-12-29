/**
 * What a person does first in a design that is not live yet, with a mouse
 * (#34653): it is shown as soon as its page draws what its copy does, never
 * while a picture, a background or a font of it is missing, and its click is
 * made once. What is typed before that arrives in WebKit, where the canvas has
 * a field of its own for it. The canvas is built from `canvas/src`; Chromium
 * and WebKit.
 *
 * Run with `node --test test/browser/canvas-first-input.test.mjs`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium, webkit } from "@playwright/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SLOW = "https://slow.test/";

const ENTRY = `
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};
import { injectPlanBridge } from ${JSON.stringify(join(root, "canvas/src/planBridge.ts"))};
window.__heard = [];
addEventListener("message", (event) => {
  if (event.data?.heard) window.__heard.push(event.data.heard);
});
/** When a design is shown, among what is heard. */
window.__watch = (key) => {
  const box = document.querySelector('[data-page-key="' + key + '"]');
  new MutationObserver(() => {
    if (box.dataset.revealed === "true") window.__heard.push("shown");
  }).observe(box, { attributeFilter: ["data-revealed"] });
};
function Host({ list }) {
  const view = usePlanCanvasView();
  return <div style={{ position: "fixed", inset: 0, display: "flex" }}>
    <PlanCanvas view={view} coarsePointer={false} fallbackMs={60000}
      pages={list.map((html, n) => ({
        key: "d" + n, title: "Design " + n, html,
        viewport: { width: 600, height: 400 },
        placement: { x: n * 700, y: 0 },
        render: (frame) => <iframe ref={frame.ref} title={"d" + n}
          srcDoc={injectPlanBridge(html)} sandbox="allow-scripts"
          style={{ ...frame.style, ...frame.reveal }} onLoad={frame.onLoad} />,
      }))} />
  </div>;
}
window.__mount = (list) =>
  createRoot(document.getElementById("app")).render(<Host list={list} />);
`;

let host = "";
before(async () => {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    stdin: { contents: ENTRY, loader: "jsx", resolveDir: root },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = readFileSync(join(root, "canvas/src/canvas.css"), "utf8");
  host = `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
});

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
const LOADS = '<script async src="https://slow.test/late.js"></script>';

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

/** The canvas with \`html\` and another design, both at rest unless
 *  `atRest` says which: from here on what they fetch waits, until `release()`. */
async function open(engine, html, run, atRest = [0, 1], first) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 700 },
    });
    if (first) await page.addInitScript(first);
    let waiting = null;
    await page.route(`${SLOW}**`, async (route) => {
      if (waiting) await new Promise((done) => waiting.push(done));
      const path = new URL(route.request().url()).pathname;
      const headers = {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      };
      const answer = path.endsWith(".svg")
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
      await route.fulfill({ headers, ...answer }).catch(() => {});
    });
    await page.route("https://canvas.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: host }),
    );
    await page.goto("https://canvas.test/");
    await page.evaluate(
      (list) => window.__mount(list),
      [html, form({ body: "<p>Another</p>" })],
    );
    const design = (n) => page.locator(`[data-page-key="d${n}"]`);
    // At rest: its finished copy is drawn, and its frame has gone.
    for (const n of atRest)
      await page.waitForFunction((n) => {
        const box = document.querySelector(`[data-page-key="d${n}"]`);
        return (
          box?.querySelector('[data-testid="plan-canvas-twin"]') &&
          !box.querySelector("iframe")
        );
      }, n);
    waiting = [];
    const at = async (id, n = 0) => {
      // In one go: a copy may be drawn anew meanwhile.
      return design(n)
        .locator('[data-testid="plan-canvas-twin"]')
        .locator(`#${id}`)
        .evaluate((control) => {
          const box = control.getBoundingClientRect();
          return [box.x + box.width / 2, box.y + box.height / 2];
        });
    };
    await run({
      page,
      at,
      design,
      places: { name: await at("name"), send: await at("send") },
      heard: () => page.evaluate(() => window.__heard),
      frame: async () =>
        (await page.waitForSelector('iframe[title="d0"]')).contentFrame(),
      shown: () =>
        page.waitForSelector('[data-page-key="d0"][data-revealed="true"]'),
      release: () => {
        for (const done of waiting ?? []) done();
        waiting = null;
      },
    });
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a clicked design is shown while its page still loads, and Send is pressed once in it (#34653)`, () =>
    open(
      engine,
      form({ head: LOADS }),
      async ({ page, places, heard, frame, shown }) => {
        await page.mouse.click(...places.name);
        if (engine === webkit) await page.keyboard.type("ab");
        await shown();
        const inside = await frame();
        assert.notEqual(
          await inside.evaluate(() => document.readyState),
          "complete",
        );
        if (engine === chromium) {
          await inside.waitForFunction(
            () => document.hasFocus() && document.activeElement.id === "name",
          );
          await page.keyboard.type("ab");
        }
        await inside.waitForFunction(
          () => document.getElementById("name").value === "ab",
        );
        await page.mouse.click(...places.send);
        await page.waitForFunction(() =>
          window.__heard.some((each) => each.startsWith("Send")),
        );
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
      async ({ page, at, design, shown }) => {
        // On nothing that takes the focus.
        await page.mouse.click(...(await at("plain")));
        await page.keyboard.type("ab");
        await shown();
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
        assert.equal(await design(0).locator("[data-key-ring]").count(), 0);
        assert.equal(await design(0).getAttribute("data-key-ring"), null);
      },
    ));

  // Lost, not made on another row: what the click before changed may be what
  // the item is about, wherever it stands.
  for (const [what, item, renames] of [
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
  ])
    test(`${name}: an item clicked after a field that renamed what it is about is not pressed, ${what} (#34653)`, () =>
      open(
        engine,
        form({
          // Never like its copy: both clicks wait.
          head: `${LOADS}<style>.item { width: 300px; height: 40px; cursor: pointer; }</style>`,
          body: `${item}<p id="word"></p>`,
          script: `
  document.getElementById("word").textContent = Math.random().toString(36);
  var who = document.getElementById("who"), label = null;
  if (!who.textContent) {
    label = who.attachShadow({ mode: "open" }).appendChild(document.createElement("i"));
    label.textContent = "Ann";
  }
  document.getElementById("item").onclick = function () { parent.postMessage({ heard: "item" }, "*"); };
  name.onclick = function () { ${renames} };`,
        }),
        async ({ page, at, places, heard, shown, release }) => {
          const place = await at("item");
          await page.mouse.click(...places.name);
          await page.mouse.click(...place);
          await page.waitForFunction(() =>
            window.__heard.includes("click name"),
          );
          release();
          await shown();
          assert.deepEqual(await heard(), ["click name"]);
        },
      ));

  for (const [what, options] of [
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
      {
        head: `<style>body{height:0;background:url(${SLOW}f.svg)}</style>`,
      },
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
      {
        head: `<style>p{${before}}.ready p{${after}}</style>`,
        body: READIES,
      },
    ]),
  ])
    test(`${name}: a clicked design is not shown while ${what}; its click is made, once (#34653)`, () =>
      open(
        engine,
        form(options),
        async ({ page, places, heard, design, shown, release }) => {
          await page.mouse.click(...places.name);
          await page.waitForFunction(() => window.__heard.length > 0);
          // The click was made as its page said what it shows: the canvas has
          // drawn again since.
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          assert.equal(
            await design(0).getAttribute("data-revealed"),
            "false",
            "while it is missing",
          );
          release();
          await shown();
          assert.deepEqual(await heard(), ["click name"]);
        },
      ));

  test(`${name}: a click on a design that never looks like its copy is made, once (#34653)`, () =>
    open(
      engine,
      form({
        head: LOADS,
        body: '<p id="word"></p>',
        script:
          'document.getElementById("word").textContent = Math.random().toString(36);',
      }),
      async ({ page, places, heard, frame }) => {
        await page.mouse.click(...places.name);
        if (engine === webkit) await page.keyboard.type("ab");
        await (
          await frame()
        ).waitForFunction(
          (text) =>
            (text || document.activeElement.id === "name") &&
            document.getElementById("name").value === text,
          engine === webkit ? "ab" : "",
        );
        assert.deepEqual(await heard(), ["click name"]);
      },
    ));

  test(`${name}: a design that never looks like its copy is shown only once its click was made (#34653)`, () =>
    open(
      engine,
      form({
        body: '<p id="word"></p>',
        script:
          'document.getElementById("word").textContent = Math.random().toString(36);',
      }),
      async ({ page, places, heard, shown }) => {
        await page.evaluate(() => window.__watch("d0"));
        await page.mouse.click(...places.name);
        await shown();
        assert.deepEqual((await heard()).slice(0, 2), ["click name", "shown"]);
      },
    ));

  // Made later, the click could be on what is there by then, and the label could
  // take the keyboard from where the person went on to.
  test(`${name}: a click on a design that never looks like its copy does not wait, and takes no text from the next one (#34653)`, () =>
    open(
      engine,
      form({
        head: LOADS,
        body: '<label id="label" for="name">Name</label><p id="word"></p>',
        script:
          'document.getElementById("word").textContent = Math.random().toString(36);',
      }),
      async ({ page, at, heard, frame }) => {
        const label = await at("label");
        const other = await at("name", 1);
        // The other design is live before.
        await page.mouse.click(...other);
        await page.waitForSelector(
          '[data-page-key="d1"][data-revealed="true"]',
        );
        const inside = await (
          await page.$('iframe[title="d1"]')
        ).contentFrame();
        // Whatever the canvas would wait for does not come until it is let go.
        // (Its long timers only: Playwright's clock stops the pages too, and on
        // Linux this case then never ended.)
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
        const first = await frame();
        await first.waitForFunction(
          () => document.getElementById("word")?.textContent,
        );
        await page.waitForFunction(() =>
          window.__heard.includes("click label"),
        );
        await page.mouse.click(...other);
        // Both pages have had what the click sends them.
        await page.waitForFunction(
          () =>
            window.__heard.filter((each) => each === "click name").length > 1,
        );
        await page.evaluate(() => window.__letGo());
        await page.keyboard.type("cd");
        await inside.waitForFunction(
          () => document.getElementById("name").value === "cd",
        );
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
        body: '<button type="button" id="go">Go</button><p id="word"></p>',
        // Never like its copy: it is not shown before it has loaded.
        script:
          'document.getElementById("word").textContent = Math.random().toString(36);',
      }),
      async (canvas) => {
        const { page, release } = canvas;
        await page.evaluate(() => window.__watch("d0"));
        const revealed = () =>
          page.evaluate(
            () =>
              document.querySelector('[data-page-key="d0"]').dataset.revealed,
          );
        const down = async (place) => {
          await page.mouse.move(...place);
          await canvas.frame();
          await page.evaluate(() => {
            const frame = document.querySelector('iframe[title="d0"]');
            window.__loaded = new Promise((done) =>
              frame.addEventListener("load", done, { once: true }),
            );
          });
          assert.equal(await revealed(), "false");
          await page.mouse.down();
        };
        const ready = async () => {
          release();
          await page.evaluate(async () => {
            await window.__loaded;
            for (let n = 0; n < 5; n += 1)
              await new Promise((done) => requestAnimationFrame(done));
          });
        };
        await run({ ...canvas, revealed, down, ready });
      },
    );

  for (const id of ["go", "name"])
    test(`${name}: a design whose frame is ready while the button is down on ${id === "go" ? "a button" : "a field"} in it is shown after the release, and pressed once (#35654)`, () =>
      pressed(async ({ page, at, heard, frame, shown, revealed, ...press }) => {
        await press.down(await at(id));
        await press.ready();
        assert.equal(await revealed(), "false");
        assert.deepEqual(await heard(), []);
        await page.mouse.up();
        if (id === "name" && engine === webkit) await page.keyboard.type("ab");
        await shown();
        const inside = await frame();
        if (id === "name") {
          if (engine === chromium) {
            await inside.waitForFunction(
              () => document.hasFocus() && document.activeElement.id === "name",
            );
            await page.keyboard.type("ab");
          }
          await inside.waitForFunction(
            () => document.getElementById("name").value === "ab",
          );
        }
        assert.deepEqual(await heard(), [`click ${id}`, "shown"]);
      }));

  // Only WebKit has a field of the canvas's own to press again.
  if (engine === webkit)
    test(`${name}: a design whose frame is ready while the button is down again on the field typed in is shown after the release, with the text whole (#35654)`, () =>
      pressed(async ({ page, places, heard, frame, shown, ...press }) => {
        await page.mouse.click(...places.name);
        await page.keyboard.type("a");
        await press.down(places.name);
        await press.ready();
        assert.equal(await press.revealed(), "false");
        await page.mouse.up();
        await page.keyboard.type("b");
        await shown();
        await (
          await frame()
        ).waitForFunction(() => document.getElementById("name").value === "ab");
        assert.deepEqual(await heard(), ["click name", "shown"]);
      }));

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
      async ({ page, at, heard, frame, shown }) => {
        const inside = await frame();
        await inside.waitForFunction(() => document.readyState === "complete");
        await page.evaluate(async () => {
          window.__watch("d0");
          for (let n = 0; n < 10; n += 1)
            await new Promise((done) => requestAnimationFrame(done));
        });
        const place = await at("go");
        // The pointer has not been there: its hidden frame is there for the copy.
        const drawn = () =>
          page.evaluate(() => {
            const box = document.querySelector('[data-page-key="d0"]');
            return {
              frame: !!box.querySelector("iframe"),
              shown: box.dataset.revealed,
            };
          });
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
      [],
      holdSettling,
    ));

  test(`${name}: a design whose frame is ready is shown once the pointer leaves it with the button down, and nothing is pressed (#35654)`, () =>
    pressed(async ({ page, at, heard, shown, revealed, ...press }) => {
      await press.down(await at("go"));
      await press.ready();
      assert.equal(await revealed(), "false");
      // On the next design.
      await page.mouse.move(...(await at("name", 1)));
      await shown();
      await page.mouse.up();
      assert.deepEqual(await heard(), ["shown"]);
    }));

  test(`${name}: what is typed after the person went on to another design is not in the first (#34653)`, () =>
    open(engine, form({ head: LOADS }), async ({ page, places, at }) => {
      const other = await at("name", 1);
      await page.mouse.click(...places.name);
      await page.keyboard.type("ab");
      await page.mouse.click(...other);
      const inside = await (
        await page.waitForSelector('iframe[title="d1"]')
      ).contentFrame();
      if (engine === chromium)
        await inside.waitForFunction(
          () => document.hasFocus() && document.activeElement.id === "name",
        );
      await page.keyboard.type("cd");
      await inside.waitForFunction(
        () => document.getElementById("name").value === "cd",
      );
      const first = await page.$('iframe[title="d0"]');
      // (Chromium's may lack a letter typed before it had the focus.)
      if (first)
        assert.match(
          await (
            await first.contentFrame()
          ).evaluate(() => document.getElementById("name").value),
          engine === chromium ? /^a?b?$/ : /^(ab)?$/,
        );
    }));
}
