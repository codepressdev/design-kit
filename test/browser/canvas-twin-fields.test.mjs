/**
 * Still copies read elements through the browser's own methods: a form whose
 * fields are named like an element's properties is drawn, and swept, like any
 * other, in the page, in a kit figure, in nested figures, and from a live
 * page's snapshot. An editable region is typed in in its own frame only
 * (`twinTextProxy.ts`). A double click on a still copy is one in its page. A
 * finished copy stays until its page has loaded again. The canvas is built from
 * `canvas/src`; Chromium and WebKit.
 *
 * Run with `node --test test/browser/canvas-twin-fields.test.mjs`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-twin-fields-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const ENTRY = `
import { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};
import { attachTwinFigures, compileTwin, injectPlanBridge, parsePlanBridgeMessage, renderTwin, sanitizeTwinTree, setTwinFlat } from ${JSON.stringify(join(root, "canvas/src/index.ts"))};

const BOX = { width: 300, height: 300 };
/** \`html\`'s still copy in a host of its own, as the canvas draws one. */
window.__draw = (html) => {
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const compiled = compileTwin(html, BOX);
  renderTwin(shadow, compiled);
  setTwinFlat(shadow, compiled, true);
  setTwinFlat(shadow, compiled, false);
  return shadow;
};
/** A page's body put in place as \`renderTwin\` does, by the sweep of the
 *  parsed tree alone: no text pass before it. */
window.__sweep = (html) => {
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const template = document.createElement("template");
  template.innerHTML = html;
  sanitizeTwinTree(template.content);
  shadow.append(document.importNode(template.content, true));
  attachTwinFigures(shadow);
  return shadow;
};
/** The same page as its live frame says it: \`html\` run in a sandboxed frame
 *  with the bridge in it, and its first settled snapshot. */
window.__snapshot = (html) =>
  new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    const heard = (event) => {
      if (event.source !== frame.contentWindow) return;
      const said = parsePlanBridgeMessage(event.data);
      if (said?.type !== "dom-snapshot" || !said.settled) return;
      window.removeEventListener("message", heard);
      frame.remove();
      resolve(said.html);
    };
    window.addEventListener("message", heard);
    frame.onload = () =>
      frame.contentWindow.postMessage({ type: "cp-plan-capture" }, "*");
    frame.srcdoc = injectPlanBridge(html);
    document.body.append(frame);
  });
/** What a person sees of \`html\`, as its live frame says it once it settled. */
window.__look = (html) =>
  new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    const heard = (event) => {
      if (event.source !== frame.contentWindow) return;
      const said = parsePlanBridgeMessage(event.data);
      if (said?.type !== "dom-snapshot" || !said.settled) return;
      window.removeEventListener("message", heard);
      frame.remove();
      resolve(said.look);
    };
    window.addEventListener("message", heard);
    frame.onload = () =>
      frame.contentWindow.postMessage({ type: "cp-plan-capture", look: true }, "*");
    frame.srcdoc = injectPlanBridge(html);
    document.body.append(frame);
  });
/** What the live frames said of the canvas's text field, in order. */
window.__said = [];
window.addEventListener("message", ({ data }) => {
  if (String(data?.type).startsWith("cp-plan-proxy-"))
    window.__said.push(data.ended ? "ended" : data.type.slice(14));
});

/** What page \`b\`, and its bridge of a tap, said in order. */
window.__heard = [];
window.addEventListener("message", ({ data, source }) => {
  if (source !== document.querySelector('iframe[title="b"]')?.contentWindow)
    return;
  if (data?.heard) window.__heard.push(data.heard);
  if (/^cp-plan-(replayed|dblclick)$/.test(data?.type))
    window.__heard.push(data.type.slice(8));
  if (data?.type === "cp-plan-dom-snapshot" && data.settled)
    window.__settled = /Order 1/.test(data.html) ? "finished" : "loading";
});

/** A page's frame; \`held\`, it has no page until \`__release()\`, as one whose
 *  address the host still asks for. */
function Frame({ frame, title, html, held }) {
  const [open, setOpen] = useState(!held);
  useEffect(() => {
    const before = window.__release;
    window.__release = () => {
      before?.();
      setOpen(true);
    };
  }, []);
  return (
    <iframe
      ref={frame.ref}
      title={title}
      {...(open ? { srcDoc: injectPlanBridge(html) } : {})}
      sandbox="allow-scripts"
      style={{ ...frame.style, ...frame.reveal }}
      onLoad={open ? frame.onLoad : undefined}
    />
  );
}

function Host({ html, mouse, held, pool, slow }) {
  const view = usePlanCanvasView();
  window.__view = view;
  // Runs once the view is on screen, where a test may read a page's place.
  useLayoutEffect(() => {
    window.__drawn = view.view;
  }, [view.view]);
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas
        view={view}
        coarsePointer={!mouse}
        desktopLivePool={pool}
        fallbackMs={held || slow ? 20000 : 2000}
        pages={["a", "b"].map((key, n) => ({
          key,
          title: key,
          html: key === "b" ? html : "<!doctype html><html><body><p>First</p></body></html>",
          viewport: BOX,
          placement: { x: 0, y: n * 360 },
          render: (frame) => (
            <Frame
              frame={frame}
              title={key}
              html={key === "b" ? html : "<!doctype html><html><body><p>First</p></body></html>"}
              held={held && key === "b"}
            />
          ),
        }))}
      />
    </div>
  );
}
window.__mount = (html, options) =>
  createRoot(document.getElementById("app")).render(
    <Host html={html} {...options} />,
  );
`;

let pageUrl;
before(async () => {
  const { build } = await import("esbuild");
  const entry = join(scratch, "entry.jsx");
  writeFileSync(entry, ENTRY);
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [join(root, "node_modules")],
    absWorkingDir: root,
  });
  const css = readFileSync(join(root, "canvas/src/canvas.css"), "utf8");
  const file = join(scratch, "index.html");
  writeFileSync(
    file,
    `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`,
  );
  pageUrl = pathToFileURL(file).href;
});

/** Every element property and method the canvas reads a page with. */
const NAMES = [
  "attributes",
  "localName",
  "children",
  "closest",
  "remove",
  "removeAttribute",
  "getAttribute",
  "setAttribute",
  "hasAttribute",
  "parentElement",
  "firstElementChild",
  "shadowRoot",
  "attachShadow",
  "ownerDocument",
  "querySelectorAll",
  "textContent",
  "style",
];

const form = (name) =>
  `<form style="color:red" onreset="window.__ran=true"><input name="${name}" value="v"></form>`;
/** The form where only the parsed tree has it: the text reads as an
 *  attribute's value. */
const parsedOnly = (html) => `<svg><![CDATA[><a title="]]></svg>${html}">`;
const figure = (html) =>
  `<div><template shadowrootmode="open"><style>p{color:blue}</style><p>Figure</p>${html}</template></div>`;
const page = (body) =>
  `<!doctype html><html><head></head><body><p>Page</p>${body}</body></html>`;

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a form with a field named like an element's property is drawn in a still copy with its fields and no handler, in the page, a figure, nested figures and a live page's snapshot`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage();
      await tab.goto(pageUrl);
      const places = {
        page: (html) => page(html),
        figure: (html) => page(figure(html)),
        nested: (html) => page(figure(figure(html))),
      };
      const cases = [];
      for (const field of NAMES)
        for (const [place, put] of Object.entries(places))
          for (const [as, wrap] of [
            ["text", (html) => html],
            ["parsed", parsedOnly],
          ])
            cases.push({
              label: `${field}, ${place}, ${as}`,
              html: put(wrap(form(field))),
              as,
            });
      const live = Object.entries(places).map(([place, put]) => ({
        label: `snapshot, ${place}`,
        html: put(NAMES.map(form).join("")),
      }));
      const [seen, said] = await tab.evaluate(
        async ([all, pages]) => {
          const rootOf = Object.getOwnPropertyDescriptor(
            Element.prototype,
            "shadowRoot",
          ).get;
          const formsIn = (scope) =>
            [...scope.querySelectorAll("*")].flatMap((element) => {
              const inner = rootOf.call(element);
              return [
                ...(element instanceof HTMLFormElement ? [element] : []),
                ...(inner ? formsIn(inner) : []),
              ];
            });
          const draw = (html, by = window.__draw) => {
            window.__ran = false;
            let shadow;
            try {
              shadow = by(html);
            } catch (error) {
              return { error: String(error) };
            }
            const forms = formsIn(shadow);
            // The browser's own event: a handler left on the form runs here.
            for (const each of forms)
              HTMLFormElement.prototype.reset.call(each);
            return {
              ran: window.__ran,
              forms: forms.map((each) => [
                Element.prototype.getAttributeNames.call(each).join(),
                Element.prototype.querySelectorAll.call(each, "input").length,
              ]),
            };
          };
          const snapshots = [];
          for (const { html } of pages)
            snapshots.push(draw(await window.__snapshot(html)));
          return [
            all.map(({ html }) => ({
              first: draw(html),
              swept: draw(html, window.__sweep),
            })),
            snapshots,
          ];
        },
        [cases, live],
      );
      cases.forEach(({ label, as }, n) => {
        for (const [by, drawn] of Object.entries(seen[n])) {
          assert.equal(drawn.error, undefined, `${label}, ${by}`);
          assert.equal(drawn.ran, false, `${label}, ${by}`);
          // (The text pass writes the odd section, form and all, as text.)
          assert.deepEqual(
            drawn.forms,
            as === "parsed" && by === "first" ? [] : [["style", 1]],
            `${label}, ${by}`,
          );
        }
      });
      live.forEach(({ label }, n) => {
        assert.equal(said[n].error, undefined, label);
        assert.equal(said[n].ran, false, label);
        assert.deepEqual(
          said[n].forms,
          NAMES.map(() => ["style", 1]),
          label,
        );
      });
    } finally {
      await browser.close();
    }
  });
}

test("WebKit touch: a search field's clear button clears it while it is typed in, in a label or not", async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const field =
      '<input type="search" style="display:block;width:280px;font-size:16px">';
    for (const markup of [field, `<label>${field}</label>`]) {
      const tab = await context.newPage();
      await tab.goto(pageUrl);
      await tab.evaluate(
        (html) => window.__mount(html),
        `<!doctype html><html><body style="margin:0">${markup}</body></html>`,
      );
      await tab.waitForSelector('[data-testid="plan-canvas"]');
      await tab.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
      );
      await tab.waitForFunction(() => window.__drawn?.fit === false);
      const copy = tab.locator(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      await copy.waitFor();
      await tab.waitForSelector('[data-page-key="a"][data-revealed="true"]');
      const box = await copy.boundingBox();
      await tab.touchscreen.tap(box.x + 60, box.y + 10);
      await tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
      const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
      const holds = (value) =>
        frame.waitForFunction(
          (wanted) => document.querySelector("input")?.value === wanted,
          value,
        );
      await tab.keyboard.type("abc");
      await holds("abc");
      assert.equal(
        await copy.evaluate((twin) => twin.shadowRoot.activeElement?.localName),
        "input",
      );
      await tab.touchscreen.tap(box.x + 268, box.y + 10);
      await holds("");
      await tab.close();
    }
  } finally {
    await browser.close();
  }
});

test("WebKit touch: an editable region stays in its frame, where a second tap or a Tab types; a text field types at the first tap", async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    /** The page's still copy tapped where its region (or the field `before`
     *  it) is, and its frame. (No script: the canvas would draw the page once
     *  in a hidden frame first.) */
    const tapped = async (markup, before = "", after = "") => {
      const tab = await context.newPage();
      await tab.goto(pageUrl);
      // A Backspace typed in no field goes back: to this page still.
      await tab.evaluate(() => window.history.pushState(null, ""));
      await tab.evaluate(
        (html) => window.__mount(html),
        `<!doctype html><html><head><style>body{margin:0}#ed{margin:20px;width:220px;height:60px}input,textarea{display:block;margin:20px;width:220px;height:30px;box-sizing:border-box}</style></head><body>${before}<div id="ed" contenteditable="true">${markup}</div>${after}</body></html>`,
      );
      await tab.waitForSelector('[data-testid="plan-canvas"]');
      await tab.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
      );
      await tab.waitForFunction(() => window.__drawn?.fit === false);
      const copy = tab.locator(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      await copy.waitFor();
      // Page `a`, in view first, is live: `b` is at rest until it is tapped.
      await tab.waitForSelector('[data-page-key="a"][data-revealed="true"]');
      // Whatever is put in the copy of the region, or changed there.
      await tab.evaluate(() => {
        window.__changes = 0;
        const region = document
          .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
          .shadowRoot.querySelector("#ed");
        new MutationObserver((records) => {
          window.__changes += records.length;
        }).observe(region, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      });
      const box = await copy.boundingBox();
      await tab.touchscreen.tap(box.x + 60, box.y + 40);
      await tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
      const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
      await frame.waitForFunction(() => document.readyState === "complete");
      return { tab, frame };
    };
    const held = (frame) =>
      frame.evaluate(() => document.getElementById("ed").innerHTML);
    /** A tap in the live page, at a point of the region. */
    const tapRegion = async ({ tab, frame }, x, y) => {
      const at = await tab.locator('iframe[title="b"]').boundingBox();
      await tab.touchscreen.tap(at.x + 20 + x, at.y + 20 + y);
      await frame.waitForFunction(() => document.activeElement?.id === "ed");
    };
    const press = async (tab, ...keys) => {
      for (const key of keys) await tab.keyboard.press(key);
    };
    /** Nothing of the region crossed: its copy is as drawn, its frame was
     *  asked for no field (it answers each time it is), and the canvas's own
     *  document has no field in focus, so no keyboard opens for one. */
    const apart = async (tab) =>
      assert.deepEqual(
        await tab.evaluate(() => {
          let at = document.activeElement;
          while (at?.shadowRoot?.activeElement)
            at = at.shadowRoot.activeElement;
          const field =
            at?.isContentEditable || at?.matches("input, textarea, select");
          return [window.__changes, window.__said, Boolean(field)];
        }),
        [0, [], false],
      );

    /** A region's markup, but for what a key may do once the live region has
     *  taken the focus, its caret at the start: the browser's own bare line or
     *  break, and the letter typed. Every other tag and attribute counts, so
     *  the copy's markup (its link has lost its `onclick`) never passes. */
    const written = (html) => html.replace(/<\/?div>|<br>|x/g, "");
    const lines = "<div>One</div><div>Two</div>";
    const link =
      '<a href="#" onclick="window.clicks=(window.clicks||0)+1">Link</a> and more';
    for (const [markup, ...keys] of [
      ["Hello there", "ArrowLeft", "ArrowLeft", "Enter", "Backspace"],
      [lines, "ArrowLeft", "ArrowLeft", "ArrowLeft", "Backspace"],
      [link, "x"],
    ]) {
      const first = await tapped(markup);
      await apart(first.tab);
      await press(first.tab, ...keys);
      await apart(first.tab);
      assert.equal(written(await held(first.frame)), written(markup));
      await first.tab.close();
    }

    // The second tap types, and leaves the page's own markup alone.
    const split = await tapped("Hello there");
    await tapRegion(split, 150, 40);
    await press(split.tab, "ArrowLeft", "ArrowLeft", "Enter", "x");
    assert.equal(
      await split.frame.evaluate(
        () => document.getElementById("ed").textContent,
      ),
      "Hello thexre",
    );
    await press(split.tab, "Backspace", "Backspace");
    assert.equal(await held(split.frame), "Hello there");
    await apart(split.tab);
    const joined = await tapped(lines);
    await tapRegion(joined, 150, 50);
    await press(joined.tab, "ArrowLeft", "ArrowLeft", "ArrowLeft", "Backspace");
    assert.equal(await held(joined.frame), "<div>OneTwo</div>");
    await apart(joined.tab);
    const kept = await tapped(link);
    await tapRegion(kept, 200, 40);
    await kept.tab.keyboard.type("!");
    assert.equal(await held(kept.frame), `${link}!`);
    await apart(kept.tab);

    // A text field and a textarea type at the first tap, in the canvas's own.
    for (const field of [
      '<input id="field">',
      '<textarea id="field"></textarea>',
    ]) {
      const typed = await tapped("Region", field);
      await typed.tab.keyboard.type("abc");
      await typed.frame.waitForFunction(
        () => document.getElementById("field").value === "abc",
      );
      assert.equal(
        await typed.tab.evaluate(() => window.__said.includes("ready")),
        true,
      );
      await typed.tab.close();
    }

    // Tab from a field to the next is still the canvas's own; from there to
    // the region, and on, it is the page's, which takes every key.
    const tabbed = await tapped(
      link,
      '<input id="first"><input id="second">',
      '<input id="last">',
    );
    const { keyboard } = tabbed.tab;
    const focused = (id) =>
      tabbed.frame.waitForFunction(
        (want) => document.activeElement?.id === want,
        id,
      );
    await keyboard.type("a");
    await keyboard.press("Tab");
    assert.equal(
      await tabbed.tab.evaluate(
        () =>
          document.querySelector(
            '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
          ).shadowRoot.activeElement?.id,
      ),
      "second",
    );
    await keyboard.type("b");
    await keyboard.press("Tab");
    // Letters typed before the frame has the focus are lost (#34653).
    await focused("ed");
    await tabbed.tab.waitForFunction(
      () => document.activeElement?.tagName === "IFRAME",
    );
    await keyboard.type("xyz");
    await tabbed.frame.waitForFunction(() =>
      document.getElementById("ed").textContent.includes("xyz"),
    );
    assert.equal((await held(tabbed.frame)).replace("xyz", ""), link);
    await keyboard.press("Tab");
    await focused("last");
    await keyboard.press("Shift+Tab");
    await focused("ed");
    await keyboard.press("Shift+Tab");
    await focused("second");
    assert.deepEqual(
      await tabbed.frame.evaluate(() =>
        ["first", "second"].map((id) => document.getElementById(id).value),
      ),
      ["a", "b"],
    );
    assert.equal(await tabbed.tab.evaluate(() => window.__changes), 0);
    // Back into a region from the canvas's own field.
    const back = await tapped(
      lines,
      "",
      '<input id="last" style="position:absolute;top:0;left:0">',
    );
    await back.tab.waitForFunction(() => window.__said.includes("ready"));
    await back.tab.keyboard.press("Shift+Tab");
    await back.frame.waitForFunction(() => document.activeElement?.id === "ed");
    await press(back.tab, "ArrowDown", "Home", "Backspace");
    assert.equal(await held(back.frame), "<div>OneTwo</div>");
    assert.equal(await back.tab.evaluate(() => window.__changes), 0);
  } finally {
    await browser.close();
  }
});

/** A tab the button opens and closes, words, a field, a button whose menu opens
 *  over the words, and one that is an icon; it says each click and double click
 *  its page gets, on what and with which key, and what is typed. */
const CLICKED = `<!doctype html><html><head><style>body{margin:0}button,p,input{position:absolute;left:20px;width:200px;height:40px;margin:0;box-sizing:border-box}button{top:20px}p{top:80px}input{top:140px}[hidden]{display:none}</style></head><body><button id="tab" aria-expanded="false">Tab</button><p id="words">Words</p><input id="field"><button id="more" style="top:200px;width:120px">More</button><button id="item" hidden style="top:80px">Item</button><button id="icon" style="top:200px;left:160px;width:80px;padding:0"><svg viewBox="0 0 8 4" width="80" height="40" style="display:block"><path id="path" d="M0 0h8v4H0z"/></svg></button><script>
var tab = document.getElementById("tab");
tab.onclick = function () { tab.setAttribute("aria-expanded", String(tab.getAttribute("aria-expanded") !== "true")); };
document.getElementById("more").onclick = function () { document.getElementById("item").hidden = false; };
["click", "dblclick", "input"].forEach(function (type) {
  addEventListener(type, function (event) { parent.postMessage({ heard: type + " " + event.target.id + (event.shiftKey ? " shift" : "") }, "*"); }, true);
});
</script></body></html>`;
/** Words and an icon in a disabled button, and a form whose fields are named as
 *  an element's methods (a finger's tap is a click in WebKit only where one is
 *  heard). It says what the button and the page hear of a press. */
const PRESSED = `<!doctype html><html><head><style>body{margin:0}button,form{position:absolute;left:20px;top:20px;width:200px;height:40px;margin:0;padding:0}form{top:80px}span,svg{display:block;position:absolute;top:0;width:80px;height:40px}svg{left:100px}p{position:absolute;left:20px;top:140px;width:200px;height:40px;margin:0}</style></head><body><p id="last">Last</p><button id="off" disabled><span>Words</span><svg viewBox="0 0 8 4"><path d="M0 0h8v4H0z"/></svg></button><form onclick="void 0">${["matches", "closest", "click", "dispatchEvent"].map((name) => `<input type="hidden" name="${name}">`).join("")}</form><script>
["pointerdown", "mousedown", "mouseup", "click", "dblclick"].forEach(function (type) {
  function say(where) { return function () { parent.postMessage({ heard: type + " " + where }, "*"); }; }
  addEventListener(type, say("page"), true);
  document.getElementById("off").addEventListener(type, say("button"));
});
document.getElementById("last").onclick = function () { parent.postMessage({ heard: "last" }, "*"); };
</script></body></html>`;
const ONCE = (id) => [`click ${id}`, "replayed"];
const TWICE = (id) => [
  `click ${id}`,
  ...ONCE(id),
  `dblclick ${id}`,
  "dblclick",
];

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a double click on a design at rest is two clicks and one double click in its page, however late its frame is, and the clicks beside it arrive once each, in order; two presses that are no double click, or by touch, are not (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      /** `b` at rest, its frame held back: `act` on it, then what its page and
       *  its bridge said once the frame had come, and the frame. */
      const after = async (act, mouse = true, html = CLICKED) => {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: !mouse,
        });
        const tab = await context.newPage();
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => window.__mount(html, options),
          [html, { mouse, held: true }],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const copy = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        await copy.waitFor();
        const box = await copy.boundingBox();
        const release = () => tab.evaluate(() => window.__release());
        const shown = () =>
          tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
        await act({
          tab,
          release,
          shown,
          at: (y, x = 60) => [box.x + x, box.y + y],
        });
        await release();
        await shown();
        const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
        // All it said before this has been heard once this is.
        await frame.evaluate(() => parent.postMessage({ heard: "end" }, "*"));
        await tab.waitForFunction(() => window.__heard.includes("end"));
        const heard = await tab.evaluate(() => window.__heard);
        const open = await frame.evaluate(() =>
          document.getElementById("tab")?.getAttribute("aria-expanded"),
        );
        await context.close();
        return { heard: heard.slice(0, heard.indexOf("end")), open };
      };

      // Both presses before the frame has its page: on words, and on a button,
      // which is pressed twice as in a live design.
      for (const [id, y] of [
        ["words", 90],
        ["tab", 40],
      ])
        assert.deepEqual(
          await after(({ tab, at }) =>
            tab.mouse.click(...at(y), { clickCount: 2 }),
          ),
          {
            heard: TWICE(id),
            open: "false",
          },
        );
      // A third quick press is a click after it, as in a live design.
      assert.deepEqual(
        await after(({ tab, at }) =>
          tab.mouse.click(...at(90), { clickCount: 3 }),
        ),
        {
          heard: [...TWICE("words"), ...ONCE("words")],
          open: "false",
        },
      );
      // The frame is shown while the button is still down for the second time.
      assert.deepEqual(
        await after(async ({ tab, at, release, shown }) => {
          await tab.mouse.click(...at(90));
          await tab.mouse.down({ clickCount: 2 });
          await release();
          await shown();
          await tab.mouse.up({ clickCount: 2 });
        }),
        {
          heard: TWICE("words"),
          open: "false",
        },
      );

      /** Clicks one after another, as fast as they come. */
      const clicks =
        (...all) =>
        async ({ tab, at }) => {
          for (const [y, x, clickCount = 1] of all)
            await tab.mouse.click(...at(y, x), { clickCount });
        };
      const [TAB, WORDS, FIELD, MORE, ICON] = [
        [40],
        [90],
        [160],
        [220],
        [220, 200],
      ];
      const twice = ([y, x]) => [y, x, 2];
      for (const [what, act, heard] of [
        ["two places", clicks(WORDS, TAB), [...ONCE("words"), ...ONCE("tab")]],
        [
          "three places, the last an icon",
          clicks(WORDS, FIELD, ICON),
          [...ONCE("words"), ...ONCE("field"), ...ONCE("path")],
        ],
        [
          "the first opens a tab: the page is not as it was, its field is",
          clicks(TAB, FIELD, ICON),
          [...ONCE("tab"), ...ONCE("field"), "replayed"],
        ],
        [
          "a click, then a double click elsewhere, then a click",
          clicks(FIELD, twice(WORDS), TAB),
          [...ONCE("field"), ...TWICE("words"), ...ONCE("tab")],
        ],
        [
          "the first opens a menu under the second",
          clicks(MORE, WORDS),
          [...ONCE("more"), "replayed"],
        ],
        [
          "the second with a key held",
          async (on) => {
            await clicks(WORDS)(on);
            await on.tab.keyboard.down("Shift");
            await clicks(TAB)(on);
            await on.tab.keyboard.up("Shift");
          },
          [...ONCE("words"), "click tab shift", "replayed"],
        ],
        [
          "Escape with three that wait",
          async (on) => {
            await clicks(WORDS, TAB, WORDS)(on);
            await on.tab.keyboard.press("Escape");
          },
          [],
        ],
        // Only WebKit has a field to type in before the frame is there.
        ...(engine === webkit
          ? [
              [
                "a field, a letter, then two clicks",
                async (on) => {
                  await clicks(FIELD)(on);
                  await on.tab.keyboard.type("a");
                  await clicks(WORDS, TAB)(on);
                },
                [
                  ...ONCE("field"),
                  "input field",
                  ...ONCE("words"),
                  ...ONCE("tab"),
                ],
              ],
            ]
          : []),
      ])
        assert.deepEqual((await after(act)).heard, heard, what);

      // Two presses that are no double click.
      const single = async (what, act, id, mouse, times = 1) =>
        assert.deepEqual(
          (await after(act, mouse)).heard,
          Array.from({ length: times }, () => ONCE(id)).flat(),
          what,
        );
      await single(
        "the canvas moved between them",
        async ({ tab, at }) => {
          await tab.mouse.click(...at(90));
          await tab.evaluate(() =>
            window.__view.update((view) => ({ ...view, y: view.y + 10 })),
          );
          await tab.waitForFunction(
            ([, top]) =>
              document
                .querySelector('[data-page-key="b"]')
                .getBoundingClientRect().top > top,
            at(0),
          );
          await tab.mouse.down({ clickCount: 2 });
          await tab.mouse.up({ clickCount: 2 });
        },
        "words",
        true,
        2,
      );
      await single(
        "a press on another design between them",
        async ({ tab, at }) => {
          await tab.mouse.click(...at(90));
          await tab.mouse.click(...at(90 - 360));
          await tab.mouse.click(...at(90));
        },
        "words",
      );
      await single(
        "a drag between them",
        async ({ tab, at }) => {
          await tab.mouse.click(...at(90));
          await tab.mouse.down();
          await tab.mouse.move(...at(120), { steps: 3 });
          await tab.mouse.up();
          await tab.mouse.click(...at(90));
        },
        "words",
        true,
        2,
      );
      for (const [id, y] of [
        ["tab", 40],
        ["field", 160],
      ])
        await single(
          `two taps by touch, the second on the ${id}`,
          async ({ tab, at }) => {
            await tab.touchscreen.tap(...at(y));
            await tab.touchscreen.tap(...at(y));
          },
          id,
          false,
        );

      // As in a live design, by mouse and touch, with a key and without: neither
      // a disabled button nor its page hears a mouse or a click on its words or
      // its icon, and a form is pressed whatever its fields are named.
      const OFF = ["pointerdown page", "pointerdown button"];
      const ON = ["pointerdown", "mousedown", "mouseup", "click"].map(
        (type) => `${type} page`,
      );
      const presses = [
        [40, 60, OFF],
        [40, 160, OFF],
        [100, 60, ON],
      ].flatMap((each) => [
        [...each, false],
        [...each, true],
      ]);
      const press = async ({ tab, at }, [y, x, , shift], mouse, clickCount) => {
        if (shift) await tab.keyboard.down("Shift");
        if (mouse) await tab.mouse.click(...at(y, x), { clickCount });
        else await tab.touchscreen.tap(...at(y, x));
        if (shift) await tab.keyboard.up("Shift");
      };
      /** What the page says of `act`, at rest or once it is live. */
      const told = async (act, mouse, live) => {
        const { heard } = await after(
          async (on) => {
            if (live) {
              await press(on, [200, 60], mouse);
              await on.release();
              await on.shown();
              await on.tab.evaluate(() => void (window.__heard.length = 0));
            }
            await act(on);
            if (!live) return;
            // A finger's click comes a while after its tap: with this one's,
            // all of those before have.
            await press(on, [160, 60], mouse);
            await on.tab.waitForFunction(() => window.__heard.includes("last"));
          },
          mouse,
          PRESSED,
        );
        if (live) assert.deepEqual(heard.splice(-5), [...ON, "last"]);
        return heard.filter((each) => each !== "replayed");
      };
      for (const live of [true, false]) {
        // A mouse's clicks are all made; by touch, the last.
        assert.deepEqual(
          await told(
            async (on) => {
              for (const each of presses) await press(on, each, true);
              for (const each of [presses[0], presses[4]])
                await press(on, each, true, 2);
            },
            true,
            live,
          ),
          [
            ...presses.flatMap(([, , heard]) => heard),
            ...[OFF, OFF, ON, ON, "dblclick page", "dblclick"].flat(),
          ],
          live ? "live" : "at rest",
        );
        for (const each of presses)
          assert.deepEqual(
            await told((on) => press(on, each, false), false, live),
            each[2],
            `by touch at ${each}, ${live ? "live" : "at rest"}`,
          );
      }
    } finally {
      await browser.close();
    }
  });

/** A field, a region and a button, each of which hears its clicks. */
const WRITTEN = `<!doctype html><html><head><style>body{margin:0}input,div,button{display:block;position:absolute;left:20px;width:200px;height:40px;margin:0;box-sizing:border-box}input{top:20px}div{top:80px}button{top:140px}</style></head><body><input id="field"><div id="region" contenteditable></div><button id="button">Go</button><script>
addEventListener("click", function (event) { parent.postMessage({ heard: event.target.id }, "*"); }, true);
</script></body></html>`;

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a click in a design at rest takes the focus from a box around the canvas; made once the person is back in the box, it leaves it there (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      for (const [id, y] of [
        ["field", 40],
        ["region", 100],
        ["button", 160],
      ])
        for (const back of [false, true]) {
          const what = `${id}${back ? ", then the box again" : ""}`;
          const tab = await browser.newPage({
            viewport: { width: 390, height: 844 },
          });
          await tab.goto(pageUrl);
          await tab.evaluate(
            ([html, options]) => window.__mount(html, options),
            [WRITTEN, { mouse: true, held: true }],
          );
          await tab.waitForSelector('[data-testid="plan-canvas"]');
          await tab.evaluate(() => {
            window.__view.update(() => ({
              fit: false,
              scale: 1,
              x: 10,
              y: 10,
            }));
            const box = document.createElement("input");
            box.id = "box";
            box.style.cssText = "position:fixed;bottom:0;right:0;z-index:9999";
            document.body.append(box);
          });
          await tab.waitForFunction(() => window.__drawn?.fit === false);
          const copy = tab.locator(
            '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
          );
          await copy.waitFor();
          const at = await copy.boundingBox();
          await tab.click("#box");
          await tab.keyboard.type("one");
          await tab.mouse.click(at.x + 60, at.y + y);
          if (back) await tab.click("#box");
          await tab.evaluate(() => window.__release());
          await tab.waitForFunction(() => window.__heard.includes("replayed"));
          await tab.waitForSelector(
            '[data-page-key="b"][data-revealed="true"]',
          );
          await tab.keyboard.type("two");
          const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
          await frame.waitForFunction(
            ([words, late]) => {
              const typed =
                document.getElementById("field").value +
                document.getElementById("region").textContent;
              return typed === words || (late && words.endsWith(typed));
            },
            // WebKit leaves a region without the focus until it is clicked live,
            // or on Linux gives it once the first letters are gone (#34653).
            [
              back || id === "button" ? "" : "two",
              id === "region" && name === "WebKit",
            ],
          );
          assert.equal(
            await tab.inputValue("#box"),
            back ? "onetwo" : "one",
            what,
          );
          assert.deepEqual(
            await tab.evaluate(() => window.__heard),
            [id, "replayed"],
            what,
          );
          await tab.close();
        }
    } finally {
      await browser.close();
    }
  });

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: what is typed while a click waits on a field or an editable region of a design at rest neither opens Edit nor moves the canvas; after a click beside them, or once it is dropped, E opens Edit once (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 390, height: 400 },
      });
      await tab.goto(pageUrl);
      await tab.evaluate(
        ([html, options]) => window.__mount(html, options),
        [WRITTEN, { mouse: true, held: true }],
      );
      await tab.waitForSelector('[data-testid="plan-canvas"]');
      await tab.evaluate(() => {
        window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: -300 }));
        // As the host's own E (`usePlanEdit`).
        window.__edits = 0;
        window.addEventListener("keydown", (event) => {
          const at = event.composedPath()[0];
          if (event.key !== "e" || event.defaultPrevented) return;
          if (!at.closest?.("input, textarea, [contenteditable]"))
            window.__edits += 1;
        });
      });
      await tab.waitForFunction(() => window.__drawn?.fit === false);
      const copy = tab.locator(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      await copy.waitFor();
      // The view is drawn, but may still settle on it.
      await tab.waitForFunction(
        () =>
          document
            .querySelector(
              '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
            )
            .getBoundingClientRect().width === 300,
      );
      // The view, and not the box: Chromium draws a view come to rest a hair off
      // for two frames (`useTransformNudge`).
      const place = () => tab.evaluate(() => JSON.stringify(window.__drawn));
      const edits = () => tab.evaluate(() => window.__edits);
      const at = await copy.boundingBox();
      const stood = await place();
      let opened = 0;
      for (const [id, y] of [
        ["field", 40],
        ["region", 100],
      ]) {
        await tab.mouse.click(at.x + 60, at.y + y);
        await tab.keyboard.type("hello there");
        for (const key of ["ArrowDown", "PageDown", "End", "Delete"])
          await tab.keyboard.press(key);
        await tab.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => done())),
        );
        assert.equal(await edits(), opened, id);
        assert.equal(await place(), stood, id);
        await tab.keyboard.press("Escape");
        await tab.keyboard.press("e");
        assert.equal(await edits(), (opened += 1), `${id}, dropped`);
      }
      await tab.mouse.click(at.x + 60, at.y + 160);
      await tab.keyboard.press("e");
      assert.equal(await edits(), opened + 1, "button");
      await tab.evaluate(() => window.__release());
      await tab.waitForFunction(() => window.__heard.includes("replayed"));
      assert.deepEqual(await tab.evaluate(() => window.__heard), [
        "button",
        "replayed",
      ]);
    } finally {
      await browser.close();
    }
  });

const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const GREY =
  '<i style="display:block;width:80px;height:20px;background:#ddd"></i>';
const SPINNER =
  '<i style="display:block;width:24px;height:24px;border:3px solid #999;border-radius:50%"></i>';
/** It draws its content when told to, as one that waits for its server: until
 *  then words, grey boxes where its picture comes, or a spinner. */
const LATE = [
  ["Loading", "Order 1"],
  [GREY, `<img alt="Order 1" width="80" height="20" src="${PIXEL}">`],
  [SPINNER, "Order 1"],
].map(
  ([loader, content]) =>
    `<!doctype html><html><body><h1>Orders</h1><p id="words">${loader}</p><script>
addEventListener("message", function (event) {
  if (event.data === "content") document.getElementById("words").innerHTML = ${JSON.stringify(content.replace("Order 1", "Order*1"))}.replace("*", " ");
});
</script></body></html>`,
);

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a finished copy the pointer comes back to stays until its page has loaded again, and as it was when left before that (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      await Promise.all(
        LATE.map(async (late) => {
          const tab = await browser.newPage({
            viewport: { width: 390, height: 844 },
          });
          await tab.goto(pageUrl);
          await tab.evaluate(
            ([html, options]) => window.__mount(html, options),
            [late, { mouse: true, pool: 1 }],
          );
          await tab.waitForSelector('[data-testid="plan-canvas"]');
          await tab.evaluate(() =>
            window.__view.update(() => ({
              fit: false,
              scale: 1,
              x: 10,
              y: 10,
            })),
          );
          await tab.waitForFunction(() => window.__drawn?.fit === false);
          const pointAt = async (key) => {
            await tab.evaluate(() => (window.__settled = null));
            const box = await tab
              .locator(`[data-page-key="${key}"]`)
              .boundingBox();
            await tab.mouse.move(box.x + 60, box.y + 200);
            await tab.mouse.move(box.x + 64, box.y + 204);
            await tab.waitForSelector(`iframe[title="${key}"]`);
          };
          const settled = (what) =>
            tab.waitForFunction((want) => window.__settled === want, what);
          const content = () =>
            tab.evaluate(() =>
              document
                .querySelector('iframe[title="b"]')
                .contentWindow.postMessage("content", "*"),
            );
          const leave = async () => {
            await pointAt("a");
            await tab.waitForSelector('iframe[title="b"]', {
              state: "detached",
            });
          };
          const drawn = () =>
            tab.evaluate(() => {
              const page = document.querySelector('[data-page-key="b"]');
              return {
                live: page.dataset.revealed === "true",
                copy: page
                  .querySelector('[data-testid="plan-canvas-twin"]')
                  ?.shadowRoot.querySelector("#words")
                  .innerHTML.includes("Order 1"),
              };
            });

          // Its first visit: it loads, then finishes, before the person.
          await pointAt("b");
          await settled("loading");
          // Not the hidden frame its first copy is made in, which goes.
          await tab.waitForSelector(
            '[data-page-key="b"][data-revealed="true"]',
          );
          await content();
          await settled("finished");
          await leave();
          assert.deepEqual(await drawn(), { live: false, copy: true });
          // Back, and away again while it still loads.
          await pointAt("b");
          await settled("loading");
          assert.deepEqual(await drawn(), { live: false, copy: true });
          await leave();
          assert.deepEqual(await drawn(), { live: false, copy: true });
          // Back until it has finished: it is live.
          await pointAt("b");
          await settled("loading");
          await content();
          await tab.waitForSelector(
            '[data-page-key="b"][data-revealed="true"]',
          );
          await tab.close();
        }),
      );
    } finally {
      await browser.close();
    }
  });

const looksLike = (body) =>
  `<!doctype html><html><head><style>.off{display:none}.fade{transition:opacity 5s,visibility 5s}</style></head><body>${body}</body></html>`;

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a page looks the same however its tooltip was closed, and not as its loading screen does (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage();
      await tab.goto(pageUrl);
      const looks = async (bodies) =>
        Object.fromEntries(
          await tab.evaluate(
            (all) =>
              Promise.all(
                all.map(async ([what, html]) => [
                  what,
                  await window.__look(html),
                ]),
              ),
            Object.entries(bodies).map(([what, body]) => [
              what,
              looksLike(body),
            ]),
          ),
        );
      const card = (tip, attributes = "") =>
        `<div ${attributes}><button>Card</button><p>Order 1</p></div>${tip}`;
      const same = await looks({
        "never opened": card(""),
        "display:none": card('<div style="display:none">Tip</div>'),
        "visibility:hidden": card('<div style="visibility:hidden">Tip</div>'),
        "opacity:0": card('<div style="opacity:0"><b>Tip</b></div>'),
        "the hidden attribute": card("<div hidden>Tip</div>"),
        "a class": card('<div class="off">Tip</div>'),
        "an empty portal": card('<div id="portal"></div>'),
        "an empty portal over the page": card(
          '<div style="position:fixed;inset:0;pointer-events:none"></div>',
        ),
        "a name and states": card(
          "",
          'id="r7" class="was-open" data-state="closed" aria-expanded="false" aria-describedby="r8"',
        ),
        "a fade still running": card(
          '<div class="fade" id="tip">Tip</div><script>onload=function(){tip.offsetWidth;tip.style.opacity="0"}</script>',
        ),
        "a fade of its visibility": card(
          '<div class="fade" id="tip">Tip</div><script>onload=function(){tip.offsetWidth;tip.style.visibility="hidden"}</script>',
        ),
      });
      for (const [what, look] of Object.entries(same))
        assert.equal(look, same["never opened"], what);
      const other = await looks({
        "an open tooltip": card("<div>Tip</div>"),
        "its loading screen": "<p>Loading</p>",
        "a spinner without words": SPINNER,
        "grey boxes": `${GREY}${GREY}`,
        "a picture": `<img src="${PIXEL}" width="80" height="20">${GREY}`,
        "bars of a chart": `${GREY}${GREY.replace("20px", "60px")}`,
        "grey boxes over it": card(GREY),
      });
      const all = [same["never opened"], ...Object.values(other)];
      assert.equal(new Set(all).size, all.length, JSON.stringify(other));
    } finally {
      await browser.close();
    }
  });

/** A card that opens a tooltip while the pointer is on it, and closes it a
 *  moment after, as component libraries do: emptied, or hidden with its words
 *  still there. */
const HOVERED = ['tip.textContent = ""', 'tip.style.display = "none"'].map(
  (
    close,
  ) => `<!doctype html><html><body style="margin:0"><div id="card" style="height:300px">Card</div><p id="tip" style="position:absolute;top:40px"></p><script>
var card = document.getElementById("card"), tip = document.getElementById("tip");
card.onmouseenter = function () { tip.textContent = "Open"; tip.style.display = ""; parent.postMessage({ heard: "open" }, "*"); };
card.onmouseleave = function () { setTimeout(function () { ${close}; }, 400); };
</script></body></html>`,
);

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a tooltip a design closes after the pointer went to another one is not in its still copy, and it is live as soon the next time (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      await Promise.all(
        HOVERED.map(async (hovered) => {
          const tab = await browser.newPage({
            viewport: { width: 390, height: 844 },
          });
          await tab.goto(pageUrl);
          await tab.evaluate(
            ([html, options]) => window.__mount(html, options),
            [hovered, { mouse: true }],
          );
          await tab.waitForSelector('[data-testid="plan-canvas"]');
          await tab.evaluate(() =>
            window.__view.update(() => ({
              fit: false,
              scale: 1,
              x: 10,
              y: 10,
            })),
          );
          await tab.waitForFunction(() => window.__drawn?.fit === false);
          const pointAt = async (key) => {
            const box = await tab
              .locator(`[data-page-key="${key}"]`)
              .boundingBox();
            await tab.mouse.move(box.x + 60, box.y + 200);
            await tab.mouse.move(box.x + 64, box.y + 204);
            await tab.waitForSelector(
              `[data-page-key="${key}"][data-revealed="true"]`,
              // Held behind its copy it would take ten seconds.
              { timeout: 6000 },
            );
            // WebKit tells the frame of a pointer that moves in it.
            await tab.mouse.move(box.x + 68, box.y + 208);
          };
          for (let visit = 1; visit <= 3; visit += 1) {
            await pointAt("b");
            await tab.waitForFunction(
              (times) => window.__heard.length === times,
              visit,
            );
            await pointAt("a");
            await tab.waitForSelector('iframe[title="b"]', {
              state: "detached",
            });
            assert.equal(
              await tab.evaluate(() => {
                const tip = document
                  .querySelector('[data-page-key="b"]')
                  .querySelector('[data-testid="plan-canvas-twin"]')
                  .shadowRoot.querySelector("#tip");
                return (
                  getComputedStyle(tip).display === "none" || !tip.textContent
                );
              }),
              true,
            );
          }
          await tab.close();
        }),
      );
    } finally {
      await browser.close();
    }
  });

/** Each case's page: what `first` does to it, unseen, and what is clicked on
 *  its copy: [y, x, click count]. */
const MOVED = `<!doctype html><html><head><style>body{margin:0}#in{position:relative;height:290px}#in>*{position:absolute;left:20px;width:200px;height:30px;margin:0}#more{height:0}#cover{position:fixed;inset:0;background:#fff}#row1 button,#row2 button,#row3 button{height:30px}</style></head><body><div id="more"></div><div id="in"><button id="first" style="top:10px">Add a note</button><button id="delete" style="top:60px">Delete all</button><button id="keep" style="top:110px">Keep</button><p id="words" style="top:160px">Some words</p><div style="top:240px"><button id="plus">+</button> <span id="count">0</span></div>ROWS</div><script>
var by = function (id) { return document.getElementById(id); }, first = by("first");
addEventListener("click", function (event) {
  var on = event.target.closest("[id]") || event.target;
  parent.postMessage({ heard: on.id }, "*");
  if (on.id === "plus") by("count").textContent = Number(by("count").textContent) + 1;
  if (on.id === "first") { ACT }
});
addEventListener("dblclick", function () { parent.postMessage({ heard: "double" }, "*"); });
</script></body></html>`;
const movedPage = (act = "", rows = "") =>
  MOVED.replace("ACT", () => act).replace("ROWS", () => rows);
const FIRST = [25, 60],
  DELETE = [75, 60],
  KEEP = [125, 60],
  PLAIN = [175, 60],
  EMPTY = [215, 60],
  PLUS = [250, 26];
const PUSH = 'by("more").style.height = "50px";';
const row = (n, inside) =>
  `<div id="row${n}" style="left:225px;width:75px;top:${n * 50 - 40}px">${inside}</div>`;
// The words of each row tell them apart, or nothing does.
const rows = (inside) => [1, 2, 3].map((n) => row(n, inside(n))).join("");
const SHIFT = `for (var n = 3; n > 1; n--) by("row" + n).innerHTML = by("row" + (n - 1)).innerHTML; by("row1").innerHTML = NEW;`;
const shift = (inside) => SHIFT.replace("NEW", () => JSON.stringify(inside(0)));
const named = (n) => `<button id="r${n}">Del</button> Row ${n}`;
const alike = (n) => `<button id="r${n}">Del</button> Row`;
// A control whose item is named, or shown, further out.
const PEN =
  '<svg viewBox="0 0 9 9" width="16" height="16"><path d="M1 1h3"/></svg>';
const BIN = PEN.replace("M1 1h3", "M0 0h9v9z");
const item = (inside, button = "Remove") =>
  `<section style="top:190px;height:60px">${inside}<div><button id="rm">${button}</button></div></section>`;
const REMOVE = [222, 28];
const NEXT = 'by("item").textContent = "Invoice 13";';
const INVOICE = '<b id="item">Invoice 12</b>';
const ITEM_CASES = [
  ["its item's name, outside its box", NEXT, item(INVOICE)],
  [
    "its item's name, two boxes further out",
    NEXT,
    item(INVOICE).replace(/<div>.*<\/div>/, "<div><div>$&</div></div>"),
  ],
  [
    "its item's name, further out than other words",
    NEXT,
    item(`${INVOICE}<br>`)
      .replace("<div>", '<div style="float:left">')
      .replace("</button>", "</button> this one"),
  ],
  [
    "its item's picture",
    'by("item").src = "data:,2"',
    item('<img id="item" src="data:,1" style="display:block;height:20px">'),
  ],
  [
    "its item, by a class",
    'by("item").className = "two"',
    item('<b id="item" class="one">&nbsp;</b>'),
  ],
  [
    "its item, moved by its style",
    'by("item").style.transform = "translateX(-50px)"',
    item('<b id="item" style="display:block">One Two</b>'),
  ],
  [
    "its icon",
    `by("rm").innerHTML = ${JSON.stringify(BIN)}`,
    item("<br>", PEN),
  ],
].map(([what, act, rows]) => [
  `it stays, and ${what}, changes`,
  movedPage(act, rows),
  [FIRST, REMOVE],
  ["first"],
]);
const MOVED_CASES = [
  ...ITEM_CASES,
  [
    "its item is as it was",
    movedPage("", item(INVOICE)),
    [FIRST, REMOVE],
    ["first", "rm"],
  ],
  [
    "a tick shows another item, by CSS alone",
    movedPage(
      "",
      `<style>#tick:checked~.one,.two{display:none}#tick:checked~.two{display:inline}</style>${item('<input type="checkbox" id="tick"><b class="one">One</b><b class="two">Two</b>')}`,
    ),
    [[200, 30], REMOVE],
    ["tick"],
  ],
  [
    "a tick moves the layout, by CSS alone",
    movedPage(
      "",
      '<style>#tick:checked~div{padding-top:30px}</style><section style="top:0;height:200px;left:225px;width:75px"><input type="checkbox" id="tick"><div><button id="up">Remove</button><br><button id="rm" style="height:30px">Remove</button></div></section>',
    ),
    [
      [10, 235],
      [60, 240],
    ],
    ["tick"],
  ],
  [
    "…between two that say the same and are built differently",
    movedPage(
      "",
      '<style>#tick:checked~div{padding-top:30px}</style><section style="top:0;height:200px;left:225px;width:75px"><input type="checkbox" id="tick"><div><button id="up"><i></i>Remove</button><br><button id="rm" style="height:30px">Remove</button></div></section>',
    ),
    [
      [10, 235],
      [60, 240],
    ],
    ["tick"],
  ],
  [
    "the page itself, twice",
    movedPage(
      "",
      '<script>addEventListener("click", function (event) { if (/^(html|body)$/i.test(event.target.localName)) parent.postMessage({ heard: "page" }, "*"); });</script>',
    ),
    [
      [292, 280],
      [292, 280],
    ],
    ["page", "page"],
  ],
  // Several that say the same, in a page that stays as it was: each is made.
  ...[
    ["two fields, their words beside them", (n) => `Field <input id="s${n}">`],
    [
      "boxes in a table's rows",
      (n) =>
        `<table><tr><td><input type="checkbox" id="s${n}"></td><td>Row ${n}</td></tr></table>`,
    ],
    [
      "input buttons",
      (n) =>
        `<input type="button" id="s${n}" value="${["Save", "Cancel"][n - 1]}">`,
    ],
    ["two buttons", (n) => `<button id="s${n}">More</button>`],
  ].map(([what, inside]) => [
    `${what}, one after the other`,
    movedPage(
      "",
      `<style>.same{top:190px;height:60px}.same *{margin:0;padding:0;border:0}.same :is(input,button){position:absolute;top:20px;width:40px;height:30px}#s1{left:50px}#s2{left:130px}</style><section class="same">${inside(1)}${inside(2)}</section>`,
    ),
    [
      [225, 70],
      [225, 150],
    ],
    ["s1", "s2"],
  ]),
  ...["first", "after another click"].map((when) => [
    `a button in an open shadow root, ${when}`,
    movedPage(
      "",
      `<div id="host" style="top:190px;height:60px"></div><script>host.attachShadow({ mode: "open" }).innerHTML = '<button style="width:200px;height:40px">Go</button>'; host.shadowRoot.firstChild.onclick = function () { parent.postMessage({ heard: "go" }, "*"); };</script>`,
    ),
    when === "first" ? [[210, 60]] : [KEEP, [210, 60]],
    when === "first" ? ["go", "host"] : ["keep", "host"],
  ]),
  [
    "a disabled button, on its icon in an open shadow root",
    movedPage(
      "",
      '<div id="around" style="top:190px;height:60px"><button id="off" disabled style="width:200px;height:40px"><div id="icon" style="display:block;height:30px"></div></button></div><script>document.getElementById("icon").attachShadow({ mode: "open" }).innerHTML = "<i style=\'display:block;height:30px\'></i>"; document.getElementById("off").onclick = document.getElementById("around").onclick = function () { parent.postMessage({ heard: "pressed" }, "*"); };</script>',
    ),
    [[210, 60]],
    [],
  ],
  ...[
    [
      "in a root inside another root",
      "",
      `outer.innerHTML = "<div></div>"; var inner = outer.firstChild.attachShadow({ mode: "open" }); inner.innerHTML = button; inner.firstChild.onclick = function () { parent.postMessage({ heard: "go" }, "*"); };`,
      ["go", "host"],
    ],
    [
      "put in a slot of one, of a root inside another",
      '<button id="slotted" style="width:200px;height:40px">Go</button>',
      `outer.innerHTML = "<div><slot></slot></div>"; outer.firstChild.attachShadow({ mode: "open" }).innerHTML = "<p style='margin:0'><slot></slot></p>"; host.firstChild.onclick = function () { parent.postMessage({ heard: "go" }, "*"); };`,
      ["go", "slotted"],
    ],
    [
      "beside what is put in a slot",
      '<b style="display:block;height:10px">Words</b>',
      `outer.innerHTML = "<slot></slot>" + button; outer.lastChild.onclick = function () { parent.postMessage({ heard: "go" }, "*"); };`,
      ["go", "host"],
    ],
  ].map(([where, inside, script, made]) => [
    `a button ${where}`,
    movedPage(
      "",
      `<div id="host" style="top:190px;height:60px">${inside}</div><script>var button = '<button style="width:200px;height:40px">Go</button>', outer = host.attachShadow({ mode: "open" }); ${script}</script>`,
    ),
    [[215, 60]],
    made,
  ]),
  // Its script sorts the list as it loads, which the copy does not show; the
  // names stand beside what holds the buttons.
  ...[
    ["as its copy shows it", "", ["keep", "alice"]],
    [
      "in another order than its copy shows",
      'var list = document.getElementById("list"); list.append(list.children[0], list.children[1]);',
      ["keep"],
    ],
  ].map(([how, script, made]) => [
    `a list whose names are beside its buttons, loaded ${how}`,
    movedPage(
      "",
      `<style>#list *{margin:0;height:20px;padding:0;border:0}</style><dl id="list" style="top:190px;height:80px"><dt>Alice</dt><dd><button id="alice">Delete</button></dd><dt>Bob</dt><dd><button id="bob">Delete</button></dd></dl><script>${script}</script>`,
    ),
    [KEEP, [220, 30]],
    made,
  ]),
  [
    "a tick swaps two that say the same, by CSS alone",
    movedPage(
      "",
      '<style>#swap{display:flex;flex-direction:column}#tick:checked~#swap{flex-direction:column-reverse}</style><section style="top:0;height:200px;left:225px;width:75px"><input type="checkbox" id="tick"><div id="swap"><button id="up" style="height:30px">Remove</button><button id="rm" style="height:30px">Remove</button></div></section>',
    ),
    [
      [10, 235],
      [70, 240],
    ],
    ["tick"],
  ],
  [
    "a tick puts one element in the place of another kind that says the same, by CSS alone",
    movedPage(
      "",
      '<style>#tick:checked~div{padding-top:30px}#up,#rm{display:block;height:30px}</style><section style="top:0;height:200px;left:225px;width:75px"><input type="checkbox" id="tick"><div><div id="up">Remove</div><span id="rm">Remove</span></div></section>',
    ),
    [
      [10, 235],
      [60, 240],
    ],
    ["tick"],
  ],
  ...["readonly", "disabled"].map((fixed) => [
    `its item is in a ${fixed} field, and a script changes its value`,
    movedPage(
      'by("item").value = "Invoice 13"',
      item(`<input id="item" ${fixed} value="Invoice 12">`),
    ),
    [FIRST, REMOVE],
    ["first"],
  ]),
  ...[
    ["its box", 20],
    ["its label", 50],
  ].map(([part, y]) => [
    `a box ticked, then ${part} clicked again`,
    movedPage(
      "",
      row(1, '<label id="l"><input type="checkbox" id="c">Tulip</label>'),
    ),
    [
      [20, 238],
      [20, part === "its box" ? 238 : 265],
    ],
    ["c"],
  ]),
];
// The same, for what a click does to its page.
const CHANGED_CASES = [
  [
    "a tick shows nothing else",
    movedPage("", item('<input type="checkbox" id="tick"><b>One</b>')),
    [[200, 30], REMOVE],
    ["tick", "rm"],
  ],
  [
    "its Remove button again, which removes one and stays",
    movedPage(`} if (on.id === "rm") { ${NEXT}`, item(INVOICE)),
    [REMOVE, REMOVE],
    ["rm"],
  ],
  [
    "a button that changes nothing, again",
    movedPage(),
    [KEEP, KEEP],
    ["keep", "keep"],
  ],
  ["the layout moves", movedPage(PUSH), [FIRST, KEEP], ["first"]],
  [
    "…and those after it go too",
    movedPage(PUSH),
    [FIRST, KEEP, FIRST],
    ["first"],
  ],
  [
    "…under a click on words or on nothing",
    movedPage(PUSH),
    [FIRST, PLAIN, KEEP],
    ["first"],
  ],
  [
    "a dialog opens over it",
    movedPage(
      'document.body.insertAdjacentHTML("beforeend", "<div id=cover></div>")',
    ),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "a menu opens over it",
    movedPage(
      'by("in").insertAdjacentHTML("beforeend", "<button id=item style=top:110px>Archive</button>")',
    ),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "it is drawn again, the same",
    movedPage('by("keep").outerHTML = by("keep").outerHTML'),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "it says something else",
    movedPage('by("keep").textContent = "Drop"'),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "it has another name and no other words",
    movedPage('by("keep").setAttribute("aria-label", "Drop")'),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "it was disabled, and is no more",
    movedPage('by("keep").disabled = false; ').replace(
      'id="keep"',
      'id="keep" disabled',
    ),
    [FIRST, KEEP],
    ["first"],
  ],
  [
    "it is disabled",
    movedPage('by("keep").disabled = true'),
    [FIRST, KEEP, PLUS],
    ["first"],
  ],
  [
    "nothing changes",
    movedPage(),
    [FIRST, PLAIN, EMPTY, DELETE, KEEP],
    ["first", "words", "in", "delete", "keep"],
  ],
  [
    "one button twice, slower than a double click: it counts one",
    movedPage(),
    [PLUS, PLUS],
    ["plus"],
  ],
  [
    "a double click on it counts two, and a third quick click is dropped",
    movedPage(),
    [[...PLUS, 2], PLUS],
    ["plus", "plus", "double"],
  ],
  [
    "one button twice, that asks first",
    movedPage('first.textContent = "Yes, delete"'),
    [FIRST, FIRST],
    ["first"],
  ],
  [
    "a double click behind it",
    movedPage(),
    [FIRST, [...KEEP, 2]],
    ["first", "keep", "keep", "double"],
  ],
  [
    "…and those after it go too, wherever they are",
    movedPage('by("keep").textContent = "Drop"'),
    [FIRST, KEEP, PLUS],
    ["first"],
  ],
  [
    "a double click behind it, that changes what it is on",
    movedPage('first.textContent = "Yes"'),
    [DELETE, [...FIRST, 2]],
    ["delete", "first", "first", "double"],
  ],
  [
    "a double click where the layout moved",
    movedPage(PUSH),
    [FIRST, [...KEEP, 2]],
    ["first"],
  ],
  [
    "a double click that changes what it is on",
    movedPage('first.textContent = "Yes"'),
    [[...FIRST, 2]],
    ["first", "first", "double"],
  ],
  [
    "rows, nothing moved",
    movedPage("", rows(named)),
    [FIRST, [75, 235]],
    ["first", "r2"],
  ],
  [
    "rows that say what they are, moved",
    movedPage(shift(named), rows(named)),
    [FIRST, [75, 235]],
    ["first"],
  ],
  [
    "rows that say the same, moved",
    movedPage(shift(alike), rows(alike)),
    [FIRST, [75, 235]],
    ["first"],
  ],
  [
    "checkboxes, one after another",
    movedPage(
      "",
      rows(
        (n) =>
          `<label id="r${n}"><input type="checkbox" id="c${n}">Tulip ${n}</label>`,
      ),
    ),
    [
      [20, 238],
      [70, 238],
      [120, 238],
    ],
    ["c1", "c2", "c3"],
  ],
];

// A form whose rows are 24 px high. Clicking Name does what `act` says, and
// another word on the button "dropped", so that one is never made.
const typedForm = (line, act, starts = "", end = "") =>
  `<!doctype html><html><head><style>body,form{margin:0;font:12px/24px sans-serif}div{height:24px}input,button{width:80px;height:20px;margin:0;padding:0;border:0;vertical-align:top}</style></head><body><form>${line ? '<div id="line">Line</div>' : ""}<div><label id="label">Name <input id="name"></label></div><div>Email <input id="email"></div><div>Phone <input id="phone"></div><div><button type="button" id="made">Save</button></div><div><button type="button" id="dropped">Send</button></div><div>Code <input id="off" disabled><fieldset disabled style="display:inline;margin:0;padding:0;border:0"><input id="set"></fieldset></div><div>Card <span id="host" style="display:inline-block;width:80px;height:20px"></span></div><div><button type="button" id="add">Add</button></div><div id="empty"></div><p id="hint" style="position:absolute;top:240px;margin:0"></p></form>${end}<script>
(function () {
  var by = function (id) { return document.querySelector('[id="' + id + '"], [data-is="' + id + '"]'); }, once;
  by("host").attachShadow({ mode: "open" }).innerHTML = "<input id='inner' style='display:block;width:80px;height:20px;padding:0;border:0'>";
  by("add").onclick = function () { if (!by("task")) { var task = document.createElement("input"); task.id = "task"; by("empty").append(task); task.focus(); } };
  ["made", "dropped"].forEach(function (id) { by(id).addEventListener("click", function () { parent.postMessage({ heard: id }, "*"); }); });
  by("name").onfocus = by("name").onclick = function () { if (once) return; once = true; ${act} };
  ${starts}
})();
</script></body></html>`;
// What a click on Name does to its page.
const STAYS = [false, ""];
const LINE_ADDED = [
  false,
  'var line = document.createElement("div"); line.textContent = "Line"; document.querySelector("form").prepend(line);',
];
const LINE_REMOVED = [true, 'by("line").remove();'];
const MARKED = [
  false,
  'by("name").className = "on"; by("hint").textContent = "Your full name";',
];
const RELABELLED = [false, 'by("dropped").textContent = "Sent";'];
const ADDS_LINE = LINE_ADDED[1];
// Its button adds a line above its fields.
const ADDS = [
  false,
  "",
  `by("made").addEventListener("click", function () { ${ADDS_LINE} });`,
];
// What is typed in Name adds one, or draws the whole form anew with one.
const TYPED_LINE = [
  false,
  "",
  `by("name").oninput = function () { ${ADDS_LINE} };`,
];
const REDRAWN = [
  false,
  "",
  'var form = document.querySelector("form"), all = form.innerHTML; by("name").oninput = function () { form.innerHTML = "<div>Line</div>" + all; };',
];
// Fields with no name of their own: here they are told by `data-is`.
const UNNAMED = (html) => html.replace(/<input id=/g, "<input data-is=");
// The form drawn anew with one field more, and without Email.
const redrawnAs = (all) =>
  `var form = document.querySelector("form"), all = form.innerHTML; by("name").oninput = function () { form.innerHTML = ${all}; };`;
const GROWN = [
  false,
  "",
  redrawnAs(
    `'<div>More <input data-is="more" name="more" placeholder="Owner"></div>' + all`,
  ),
];
const WITHOUT_EMAIL = [
  false,
  "",
  redrawnAs(`all.replace(/<div>Email .*?<[/]div>/, "")`),
];
const NAMED = (html) =>
  html.replace(/<input id="(\w+)"/g, '<input data-is="$1" name="$1"');
// Name, Email and the added one say the same. (No label: each in a row alike.)
const SAME_WORDS = (html) =>
  html
    .replace(/<label id="label">(.*?)<\/label>/, "$1")
    .replace(
      /<input id="(name|email)"/g,
      '<input data-is="$1" placeholder="Owner"',
    );
const SAME_NAMES = (html) =>
  SAME_WORDS(html).replace(/placeholder="Owner"/g, 'name="more" $&');
// The form is in something that can have the focus itself.
const IN_MAIN = (html) =>
  html
    .replace("<form>", '<main tabindex="-1"><form>')
    .replace("</form>", "</form></main>");
// A label and its field in a shadow root; the first focus there adds a line.
const SHADOW_LABEL = [
  false,
  "",
  `by("host").shadowRoot.innerHTML = "<label style='display:block;width:80px;height:20px'><input id='inner' style='float:right;width:20px;height:20px;padding:0;border:0'></label>"; by("host").addEventListener("focusin", function () { if (once) return; once = true; ${ADDS_LINE} });`,
];
const KEEPS_CARET = [
  false,
  "",
  'by("made").onmousedown = function (event) { event.preventDefault(); };',
];
const KEEPS_BY_POINTER = [
  false,
  "",
  'by("made").onpointerdown = function (event) { event.preventDefault(); };',
];
// Two clicks before the page is there, then letters: they go to the field the
// person was in last, or to none. Where the engines differ: [Chromium, WebKit].
// "name?" is Name or none: WebKit may give the frame the focus too late.
// "answered" waits until the clicks before it are made, the page still loading.
const TYPED_CASES = [
  // [the page, the clicks, where the letters go, and those after a Tab]
  [STAYS, ["name", "phone"], "phone"],
  [STAYS, ["name", "name"], "name"],
  // A press on a button or on nothing leaves the field, as in a page that is
  // shown; not one the page cancels, and a script may choose another.
  [STAYS, ["name", "made"], null],
  [KEEPS_CARET, ["name", "made"], ["name", "name?"]],
  [KEEPS_BY_POINTER, ["name", "made"], ["name", "name?"]],
  [STAYS, ["name", "add"], ["task", null]],
  [RELABELLED, ["name", "dropped"], null],
  [STAYS, ["name", "off"], null],
  [STAYS, ["name", "empty"], null],
  ...[LINE_ADDED, LINE_REMOVED].flatMap((page) => [
    // The click is dropped. WebKit types in the canvas's copy of the field, and
    // its letters go to that one, wherever it is by then.
    [page, ["name", "phone"], [null, "phone"]],
    [page, ["name", "name"], "name"],
    [page, ["name", "made"], null],
    [page, ["name", "dropped"], null],
    [page, ["name", "off"], null],
    [page, ["name", "empty"], null],
  ]),
  // The second is dropped, on the field in use, and the one behind it with it.
  [LINE_ADDED, ["name", "name", "phone"], [null, "phone"]],
  // Then a Tab, which follows no click: to the field after the one in use.
  [LINE_ADDED, ["name"], "name", "email"],
  [LINE_ADDED, ["name", "name"], "name", "email"],
  [STAYS, ["name", "email"], "email", "phone"],
  // A double click, the first the page gets.
  [LINE_ADDED, ["name twice"], "name", "email"],
  // The Tab before the page is there: WebKit's field for it goes on to the next
  // one. In Chromium the field is left. (On main it is a Tab in the page, which
  // shows after two seconds though it still loads: main's page held back, as
  // here, is not what a person has there.)
  [STAYS, ["name", "Tab"], [null, "email"]],
  [LINE_ADDED, ["name", "Tab"], [null, "email"]],
  [STAYS, ["email", "Shift+Tab"], [null, "name"]],
  [STAYS, ["name", "Tab", "Tab"], [null, "phone"]],
  [STAYS, ["name", "Tab", "phone"], "phone"],
  [LINE_ADDED, ["name", "Tab", "phone"], [null, "phone"]],
  // The click is made by then, and the page still loads: a Tab in the page.
  [STAYS, ["name", "answered", "Tab"], "email"],
  [LINE_ADDED, ["name", "answered", "Tab"], "email"],
  [STAYS, ["email", "answered", "Shift+Tab"], "name"],
  [STAYS, ["name", "answered", "Tab", "phone"], ["phone", "phone?"]],
  // To a button.
  [STAYS, ["phone", "Tab"], null],
  [STAYS, ["email", "Tab", "Tab"], null],
  // A form that marks the field in use, with a hint below it.
  [MARKED, ["name", "email", "phone"], "phone"],
];
const LINE_CASES = TYPED_CASES.filter(([page]) =>
  [LINE_ADDED, LINE_REMOVED].includes(page),
);
const STAYS_CASES = TYPED_CASES.filter((each) => !LINE_CASES.includes(each));
// The same, where the copy or the form is drawn anew, by a label and where a
// click reaches no field.
const REDRAWN_CASES = [
  // The page is there, still loading, and "copy" waits until its copy is drawn
  // again, with the line: what is clicked next has another place in it. (It is
  // not while a field in it is in use, so "empty" is clicked first.)
  [ADDS, ["made", "copy", "email"], "email", "phone"],
  [LINE_ADDED, ["name", "empty", "copy", "name"], "name", "email"],
  [LINE_ADDED, ["name", "empty", "copy", "phone"], "phone"],
  [ADDS, ["made", "copy", "name", "name"], "name", "email"],
  // "a" is typed before the Tab, and goes in before the first click. (Only
  // WebKit has a field for it then: in Chromium it is lost.)
  [TYPED_LINE, ["name", "a", "Tab"], [null, "email"]],
  [REDRAWN, ["name", "a", "Tab"], ["skip", "email"]],
  [
    [...REDRAWN, UNNAMED],
    ["name", "a", "Tab"],
    ["skip", "email"],
  ],
  // One field more, or one fewer: only to the one that says the same, and to
  // none where another does or did.
  [
    [...GROWN, NAMED],
    ["name", "a", "Tab"],
    ["skip", "email"],
  ],
  [
    [...GROWN, SAME_NAMES],
    ["name", "a", "Tab"],
    ["skip", null],
  ],
  [
    [...WITHOUT_EMAIL, SAME_WORDS],
    ["name", "a", "Tab"],
    ["skip", null],
  ],
  // The word beside a field, its label.
  [LINE_ADDED, ["label", "phone"], [null, "phone"]],
  [LINE_ADDED, ["label", "label"], "name"],
  [
    [...LINE_ADDED, "", IN_MAIN],
    ["label", "phone"],
    [null, "phone"],
  ],
  [SHADOW_LABEL, ["host", "phone"], [null, "phone"]],
  // A field in a disabled group.
  [STAYS, ["name", "set"], null],
  // A field in a shadow root, which a waiting click does not reach.
  [STAYS, ["name", "host"], null],
  // A script put the cursor there, not a click: a click that is dropped leaves
  // it. WebKit lets no script do so in a frame nobody has touched.
  [STAYS, ["add", "add"], ["task", null]],
];

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a design at rest takes a Tab only while a click on a text field in it waits (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 600, height: 844 },
      });
      // A press before (null: none), and whether the Tab stays the browser's.
      // (In WebKit the canvas's own field takes the one after Name.)
      for (const [presses, free] of [
        [[], true],
        [["made"], true],
        [["empty"], true],
        [["name", "made"], true],
        [["name", "empty"], true],
        [["name"], false],
      ]) {
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => {
            window.__tabs = [];
            window.addEventListener("keydown", (event) => {
              if (event.key === "Tab")
                window.__tabs.push(!event.defaultPrevented);
            });
            window.__mount(html, options);
          },
          [typedForm(false, ""), { mouse: true, held: true }],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const form = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        await form.locator('[id="name"]').waitFor();
        for (const id of presses) {
          const at = await form.locator(`[id="${id}"]`).boundingBox();
          await tab.mouse.click(at.x + 20, at.y + 10);
        }
        await tab.keyboard.press("Tab");
        const tabs = await tab.evaluate(() => window.__tabs);
        assert.equal(tabs.includes(true), free, `after ${presses}`);
      }
    } finally {
      await browser.close();
    }
  });

for (const [name, engine, cases, part] of [
  ["Chromium", chromium, STAYS_CASES, "a page that stays"],
  ["Chromium", chromium, LINE_CASES, "a page with a line more or less"],
  [
    "Chromium",
    chromium,
    REDRAWN_CASES,
    "a copy or form drawn anew, a label, no field",
  ],
  ["WebKit", webkit, STAYS_CASES, "a page that stays"],
  ["WebKit", webkit, LINE_CASES, "a page with a line more or less"],
  [
    "WebKit",
    webkit,
    REDRAWN_CASES,
    "a copy or form drawn anew, a label, no field",
  ],
])
  test(`${name}: what is typed after two clicks on a design at rest goes to the field the last one reached, or to none: ${part} (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 600, height: 844 },
      });
      // A page still loading, until it is let go.
      let waiting = [];
      await tab.route("https://slow.test/**", async (route) => {
        if (waiting) await new Promise((done) => waiting.push(done));
        await route.abort();
      });
      for (const [shape, clicked, ...where] of cases) {
        const [goes, next] = where.map((each) =>
          Array.isArray(each) ? each[engine === chromium ? 0 : 1] : each,
        );
        if (goes === "skip") continue;
        const [line, act, starts, as = (html) => html] = shape;
        const slow = /copy|answered/.test(clicked);
        const what = `${clicked}: ${act || starts || "the page stays"}`;
        waiting = [];
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => window.__mount(html, options),
          [
            as(
              typedForm(
                line,
                act,
                starts,
                slow ? '<img alt="" src="https://slow.test/a.png">' : "",
              ),
            ),
            { mouse: true, held: !slow, slow },
          ],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const form = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        for (const [nth, id] of clicked.entries()) {
          if (/^(Shift\+)?Tab$|^a$/.test(id)) {
            await tab.keyboard.press(id);
            continue;
          }
          if (id === "answered") {
            // Its clicks are made, and it is not shown: it still loads.
            await tab.waitForFunction(
              (made) =>
                window.__heard.filter((each) => each === "replayed").length >=
                made,
              clicked.slice(0, nth).filter((each) => !/Tab$/.test(each)).length,
            );
            await tab.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            continue;
          }
          if (id === "copy") {
            await form.getByText("Line", { exact: true }).waitFor();
            // A click that waits behind one that is dropped is dropped too: the
            // canvas has the answers of those before.
            await tab.waitForFunction(
              (made) =>
                window.__heard.filter((each) => each === "replayed").length >=
                made,
              nth,
            );
            await tab.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            continue;
          }
          const [field, twice] = id.split(" ");
          const seen = form.locator(`[id="${field}"], [data-is="${field}"]`);
          // None at the moment its copy is drawn again.
          let at = null;
          while (!at) at = await seen.boundingBox();
          // The same one again, too far off for a double click.
          const aside = id === clicked[nth - 1] ? 50 : 20;
          await tab.mouse.click(at.x + aside, at.y + 10, {
            clickCount: twice ? 2 : 1,
          });
        }
        assert.equal(
          await tab
            .locator('[data-page-key="b"]')
            .getAttribute("data-revealed"),
          "false",
          `${what}, before its page is shown`,
        );
        await tab.evaluate(() => window.__release());
        for (const done of waiting) done();
        waiting = null;
        await tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
        const page = await (await tab.$('iframe[title="b"]')).contentFrame();
        const filled = () =>
          page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() =>
                  done(
                    [
                      ...document.querySelectorAll("input"),
                      ...[
                        document
                          .getElementById("host")
                          .shadowRoot?.querySelector("input"),
                      ],
                    ]
                      .filter((each) => each?.value.includes("q"))
                      .map((each) => each.id || each.dataset.is),
                  ),
                ),
              ),
          );
        let found = [];
        const type = async (letters) => {
          for (let n = 0; n < letters && !found.length; n += 1) {
            await tab.keyboard.type("q");
            found = await filled();
          }
        };
        // Where they go to none, not before they could go to one. (WebKit may
        // never give its frame the focus then.)
        if (goes === null && engine === chromium)
          await tab.waitForFunction(
            () => document.activeElement?.tagName === "IFRAME",
          );
        // Letters typed right after a click can be lost (#34653): until one is
        // not. More where they go to none.
        await type(goes && !goes.endsWith("?") ? 200 : 10);
        if (!goes) {
          // The canvas gives its frame the focus, which WebKit may do late: the
          // field before is not focused again.
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await type(10);
        }
        if (found.length || !goes?.endsWith("?"))
          assert.deepEqual(found, goes ? [goes.replace("?", "")] : [], what);
        if (next) {
          await tab.keyboard.press("Tab");
          for (let n = 0; n < 200 && found.length < 2; n += 1) {
            await tab.keyboard.type("q");
            found = await filled();
          }
          assert.deepEqual(found, [goes, next], `${what}, then a Tab`);
        }
        assert.equal(
          (await tab.evaluate(() => window.__heard)).includes(clicked[1]),
          clicked[1] === "made" &&
            [STAYS, KEEPS_CARET, KEEPS_BY_POINTER].includes(shape),
          what,
        );
      }
    } finally {
      await browser.close();
    }
  });

// A form a person types in, then presses its button "go", all before the page
// is shown. The page says which button was pressed, and what for.
// (No span wraps: in a wide font its second line would push the field down,
// under the button.)
const pressedForm = (beside, onLetter = "", more = "", after = "") =>
  `<!doctype html><html><head><style>body,form,header{margin:0;font:12px/24px sans-serif}form{padding:20px}form div{height:30px}input[type=text]{width:120px;height:20px;padding:0;border:0}button{width:80px;height:24px;padding:0;border:0}span{display:inline-block;width:60px;white-space:nowrap}#hint{visibility:hidden}#name:focus~#hint{visibility:visible}.on{background:#eef}</style></head><body><form><div id="wrap"><input type="text" id="name"><span id="hint">Your name</span></div><div id="beside">${beside}</div></form>${after}<script>
(function () {
  var by = function (id) { return document.getElementById(id); }, field = by("name");
  field.addEventListener("input", function () { ${onLetter} });
  document.addEventListener("click", function (event) {
    var button = event.target.closest("button,#go");
    if (button) parent.postMessage({ heard: (button.id + " " + button.textContent + " " + (button.dataset.of || "")).trim() }, "*");
  }, true);
  ${more}
})();
</script></body></html>`;
const go = (words) => `<button type="button" id="go">${words}</button>`;
const COUNT = `<span id="count">0/200</span>${go("Attach")}`;
const COUNTS = 'by("count").textContent = field.value.length + "/200";';
const SEND =
  '<button type="button" id="go" disabled title="Write something first">Send</button>';
const SENDS =
  'by("go").disabled = !field.value; by("go").title = field.value ? "" : "Write something first";';
const deleteRows = (names) =>
  names
    .map(
      (name, n) =>
        `<div><span id="who${n}">${name}</span><button type="button" id="${n ? `b${n}` : "go"}" data-of="${name}">Delete</button></div>`,
    )
    .join("");
const DIV = (of) => `<div id="go" data-of="${of}">OK</div>`;
const FOR_BOB = 'by("who0").textContent = by("go").dataset.of = "Bob";';
// What a script does between two letters: a timer, or an answer from a server.
const between = (act) => ["h", { act }, "e", "l"];
const HELLO = [..."hello"];
/** [what, its page, what is typed, what is pressed]; "late" where the page
 *  arrives only after the click: then WebKit alone has the letters. Last, how
 *  far from its middle the mouse goes down and up, and how many clicks the page
 *  is sent. */
const SAVE_SEND = `<div><button type="button">Save</button></div><div>${go("Send")}</div>`;
const LINE =
  'if (!by("line")) by("beside").insertAdjacentHTML("afterbegin", \'<div id="line">Line</div>\');';
const PRESS_CASES = [
  ["the text changes nothing", pressedForm(go("Attach")), HELLO, "go Attach"],
  ["a counter beside it", pressedForm(COUNT, COUNTS), HELLO, "go Attach"],
  [
    "its own title goes, and it is enabled",
    pressedForm(SEND, SENDS),
    HELLO,
    "go Send",
    "Send is off in a page with no text",
  ],
  [
    "another button beside its icon is enabled",
    pressedForm(
      `${go('<svg width="16" height="16"><path d="M2 8h12" stroke="#000"/></svg>')}<button type="button" id="send" disabled>Send</button>`,
      'by("send").disabled = !field.value;',
    ),
    HELLO,
    "go",
  ],
  [
    "a class around the field",
    pressedForm(go("Attach"), 'by("wrap").className = "on";'),
    HELLO,
    "go Attach",
  ],
  [
    "a box is ticked",
    pressedForm(
      `<label><input type="checkbox" id="box">Notify</label>${go("Attach")}`,
      'by("box").checked = !!field.value;',
    ),
    HELLO,
    "go Attach",
  ],
].flatMap(([what, html, typed, made, off]) => [
  [what, html, typed, made],
  [`${what}, the page late`, html, typed, off ? [undefined, made] : made, true],
]);
PRESS_CASES.push(
  [
    "all its text is taken out and typed anew",
    pressedForm(COUNT, COUNTS),
    ["h", "x", "Backspace", "ControlOrMeta+a", ...HELLO],
    "go Attach",
  ],
  [
    "a Tab out of the field",
    pressedForm(COUNT, COUNTS),
    [...HELLO, "Tab"],
    "go Attach",
  ],
  [
    "its title goes, and the copy shows it after a Tab",
    pressedForm(SEND, SENDS),
    [...HELLO, "Tab", { gone: '[title="Write something first"]' }],
    "go Send",
  ],
  [
    "a Tab out of the field, the page late",
    pressedForm(COUNT, COUNTS),
    [...HELLO, "Tab"],
    "go Attach",
    true,
  ],
  [
    "the field's own change and blur mark it",
    pressedForm(
      go("Attach"),
      "",
      'field.onchange = field.onblur = function () { by("wrap").className = "on"; };',
    ),
    HELLO,
    "go Attach",
  ],
  [
    "the page scrolls, and its header answers",
    pressedForm(
      go("Attach"),
      "",
      'addEventListener("scroll", function () { by("head").className = "on"; });',
      '<header id="head">Head</header><p style="height:900px"></p>',
    ),
    [
      "h",
      { act: "scrollTo(0, 5)" },
      { act: "scrollTo(0, 0)" },
      { until: "document.getElementById('head').className" },
      "e",
    ],
    "go Attach",
  ],
  [
    "a word beside it is another on each load",
    pressedForm(
      `<span id="when">12:00</span>${go("Attach")}`,
      "",
      'by("when").textContent = Math.random();',
    ),
    HELLO,
    undefined,
    true,
  ],
  // Never another one, nor one that says something else by itself.
  [
    "a timer renames it between two letters",
    pressedForm(go("Delete Ann")),
    between('document.getElementById("go").textContent = "Delete Bob"'),
    undefined,
  ],
  [
    "the page puts another name beside it as it loads",
    pressedForm(deleteRows(["Ann"]), "", FOR_BOB),
    HELLO,
    undefined,
    true,
  ],
  [
    "a timer puts another in the place of one that is no button",
    pressedForm(DIV("Ann")),
    between(`document.getElementById("beside").innerHTML = '${DIV("Bob")}'`),
    undefined,
  ],
  [
    "a timer enables it",
    pressedForm('<button type="button" id="go" disabled>Delete</button>'),
    between('document.getElementById("go").disabled = false'),
    undefined,
  ],
  [
    "a timer hides the name beside it and shows another",
    pressedForm(`<b id="ann">Ann</b><b id="bob" hidden>Bob</b>${go("Buy")}`),
    between(
      'document.getElementById("ann").hidden = !(document.getElementById("bob").hidden = false)',
    ),
    undefined,
  ],
  [
    "one that is no button, and the text changes words beside the field",
    pressedForm(DIV("Ann"), 'by("hint").textContent = field.value;'),
    HELLO,
    "go OK Ann",
  ],
  [
    "a timer names another beside it",
    pressedForm(deleteRows(["Ann"])),
    between('document.getElementById("who0").textContent = "Bob"'),
    undefined,
  ],
  [
    "the text moves it by a line",
    pressedForm(go("Attach"), 'by("wrap").style.marginBottom = "12px";'),
    HELLO,
    "go Attach",
  ],
  [
    "the text moves it by a line, and another says the same",
    pressedForm(
      deleteRows(["Ann", "Bob"]),
      'by("wrap").style.marginBottom = "12px";',
    ),
    HELLO,
    undefined,
  ],
  [
    "an Escape, which gives the click on the field up, the page late",
    pressedForm(COUNT, COUNTS),
    [...HELLO, "Escape"],
    "go Attach",
    true,
    { answers: 1 },
  ],
  // The letter's line puts Save where Send was. (Chromium has no letters
  // before the page is there.)
  ...[
    // (WebKit's copy is not drawn anew after an Escape, and has Send there.)
    ["after an Escape", "Escape", 1, ["#line", undefined]],
    ["after a pan", { pan: 24 }, 2, ["#line", "#line"]],
  ].flatMap(([what, leaves, answers, shown]) => [
    [
      `another is moved into its place, ${what}, the page late`,
      pressedForm(SAVE_SEND, LINE),
      ["a", leaves],
      ["go Send", undefined],
      true,
      { answers },
    ],
    [
      `it has moved, and the copy shows it there, ${what}`,
      pressedForm(SAVE_SEND, LINE),
      ["a", leaves, { shown }],
      shown.map((line) => line && "go Send"),
    ],
  ]),
  [
    "the button goes down on it and up on it, 30 px on",
    pressedForm(go("Attach")),
    HELLO,
    undefined,
    false,
    { drag: [-35, -5], answers: 1 },
  ],
  [
    "the button goes down at its edge and up on the next one",
    pressedForm(`${go("Attach")}<button type="button">Next</button>`),
    HELLO,
    undefined,
    false,
    { drag: [36, 44], answers: 1 },
  ],
  [
    "the text puts another in its place",
    pressedForm(
      go("Attach"),
      'if (by("go")) by("go").outerHTML = \'<button type="button" id="new">Attach</button>\';',
    ),
    HELLO,
    undefined,
  ],
  [
    "the text disables it",
    pressedForm(go("Attach"), 'by("go").disabled = true;'),
    HELLO,
    undefined,
  ],
  [
    "a search puts the next name in its row",
    pressedForm(deleteRows(["Ann", "Bob", "Cid"]), FOR_BOB),
    HELLO,
    ["go Delete Ann", undefined],
    true,
  ],
  // The press itself has the copy drawn again, before the button is up.
  [
    "a search puts the next name in its row, which the copy shows once it is pressed",
    pressedForm(deleteRows(["Ann", "Bob", "Cid"]), FOR_BOB),
    [...HELLO, { held: '[id="go"][data-of="Ann"]' }],
    undefined,
  ],
);
for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a button clicked after a person typed in a field, before the design is live, is pressed whatever the text changed, and only where it is still the one they saw (#33435)`, async () => {
    const { buildSync } = await import("esbuild");
    const react = buildSync({
      stdin: {
        contents: `import { useState } from "react"; import { createRoot } from "react-dom/client";
          function Form() { const [text, setText] = useState(""); return <><span>{text.length}/200</span><button type="button" id="go" title={text ? "" : "Write something"}>Send</button><input type="text" id="name" value={text} onChange={(event) => setText(event.target.value)} /></>; }
          createRoot(document.querySelector("form")).render(<Form />);`,
        loader: "jsx",
        resolveDir: root,
      },
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    }).outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 600, height: 844 },
      });
      let waiting = [];
      await tab.route("https://slow.test/**", async (route) => {
        if (waiting) await new Promise((done) => waiting.push(done));
        await route.abort();
      });
      for (const [what, html, typed, made, late, press] of [
        ...PRESS_CASES,
        // (Its copy needs the page, so there is none before that.)
        [
          "React draws a counter and its title",
          pressedForm("").replace(
            "</body>",
            () => `<script>${react}</script></body>`,
          ),
          HELLO,
          "go Send",
        ],
      ]) {
        waiting = [];
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => window.__mount(html, options),
          [
            late
              ? html
              : html.replace(
                  "<script>",
                  '<img alt="" src="https://slow.test/a.png"><script>',
                ),
            { mouse: true, held: !!late, slow: !late },
          ],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const copy = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        const center = async (id) => {
          let box = null;
          while (!box) box = await copy.locator(`[id="${id}"]`).boundingBox();
          return [box.x + box.width / 2, box.y + box.height / 2];
        };
        const { drag: [from, to] = [0, 0], answers = 2 } = press ?? {};
        let place = await center("go");
        const answered = (times) =>
          tab.waitForFunction(
            (times) =>
              window.__heard.filter((each) => each === "replayed").length >=
              times,
            times,
          );
        await tab.mouse.click(...(await center("name")));
        const page = late
          ? null
          : await (await tab.$('iframe[title="b"]')).contentFrame();
        if (page) {
          await answered(1);
          // Letters typed right after a click can be lost (#34653).
          await page.waitForFunction(
            (own) => !own || document.hasFocus(),
            engine === chromium,
          );
        }
        for (const each of typed) {
          if (each.act) await page.evaluate(each.act);
          else if (each.until) await page.waitForFunction(each.until);
          else if (each.gone)
            await copy.locator(each.gone).waitFor({ state: "detached" });
          else if (each.pan) await tab.mouse.wheel(0, each.pan);
          else if (each.shown) {
            const line = each.shown[engine === chromium ? 0 : 1];
            if (line) await copy.locator(line).waitFor();
          } else if (!each.held) await tab.keyboard.press(each);
          if (each.pan || each.shown) place = await center("go");
        }
        if (page)
          await page.waitForFunction(
            (all) => document.getElementById("name").value.length >= all,
            typed.includes("e") ? 2 : 1,
          );
        await tab.mouse.move(place[0] + from, place[1]);
        await tab.mouse.down();
        if (from !== to) await tab.mouse.move(place[0] + to, place[1]);
        const { held } = typed.at(-1);
        if (held) await copy.locator(held).waitFor({ state: "detached" });
        await tab.mouse.up();
        assert.equal(
          await tab.getAttribute('[data-page-key="b"]', "data-revealed"),
          "false",
          `${what}, before its page is shown`,
        );
        if (late) await tab.evaluate(() => window.__release());
        await answered(answers);
        // (A press that makes no click has no answer, up to the page's showing.)
        if (from !== to) {
          for (const done of waiting) done();
          await tab.waitForSelector(
            '[data-page-key="b"][data-revealed="true"]',
          );
        }
        const want = Array.isArray(made)
          ? made[engine === chromium ? 0 : 1]
          : made;
        assert.deepEqual(
          (await tab.evaluate(() => window.__heard)).filter(
            (each) => each !== "replayed",
          ),
          want ? [want] : [],
          what,
        );
        for (const done of waiting) done();
        waiting = null;
      }
    } finally {
      await browser.close();
    }
  });

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: a click on a second field, with no time between down and up, takes the typing while the page still loads (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 600, height: 844 },
      });
      const waiting = [];
      await tab.route("https://slow.test/**", async (route) => {
        await new Promise((done) => waiting.push(done));
        await route.abort();
      });
      await tab.goto(pageUrl);
      await tab.evaluate(
        (html) => window.__mount(html, { mouse: true, slow: true }),
        pressedForm('<input type="text" id="phone">').replace(
          "<script>",
          '<img alt="" src="https://slow.test/a.png"><script>',
        ),
      );
      await tab.waitForSelector('[data-testid="plan-canvas"]');
      const copy = tab.locator(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      let page = null;
      for (const [nth, [id, letter]] of [
        ["name", "a"],
        ["phone", "b"],
        ["name", "c"],
        ["phone", "d"],
        ["name", "e"],
        ["phone", "f"],
      ].entries()) {
        let box = null;
        while (!box) box = await copy.locator(`[id="${id}"]`).boundingBox();
        await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await tab.waitForFunction(
          (times) =>
            window.__heard.filter((each) => each === "replayed").length >=
            times,
          nth + 1,
        );
        page ??= await (await tab.$('iframe[title="b"]')).contentFrame();
        await page.waitForFunction(
          (own) => !own || document.hasFocus(),
          engine === chromium,
        );
        await tab.keyboard.press(letter);
      }
      for (const done of waiting) done();
      await tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
      await tab.keyboard.press("g");
      const written = () =>
        page.evaluate(() =>
          ["name", "phone"].map((id) =>
            [...document.getElementById(id).value].sort().join(""),
          ),
        );
      await page
        .waitForFunction(
          () => document.getElementById("phone").value.length === 4,
          null,
          { timeout: 5000 },
        )
        .catch(() => {});
      assert.deepEqual(await written(), ["ace", "bdfg"]);
    } finally {
      await browser.close();
    }
  });

for (const [name, engine, cases, part] of [
  ["Chromium", chromium, MOVED_CASES, "an item, look-alikes and shadow roots"],
  [
    "Chromium",
    chromium,
    CHANGED_CASES,
    "what the click before did, and double clicks",
  ],
  ["WebKit", webkit, MOVED_CASES, "an item, look-alikes and shadow roots"],
  [
    "WebKit",
    webkit,
    CHANGED_CASES,
    "what the click before did, and double clicks",
  ],
])
  test(`${name}: a click that waits behind another is made only on what the person saw, in a page that is as it was; one that is not, and those after it, are dropped: ${part} (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const tab = await browser.newPage({
        viewport: { width: 600, height: 844 },
      });
      for (const [what, html, clicks, made] of cases) {
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => window.__mount(html, options),
          [html, { mouse: true, held: true }],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const copy = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        await copy.waitFor();
        const box = await copy.boundingBox();
        for (const [y, x, clickCount = 1] of clicks) {
          // A double click of its own, not the next of a series.
          await tab.mouse.move(box.x + 5, box.y + 285);
          await tab.mouse.click(box.x + x, box.y + y, { clickCount });
        }
        await tab.evaluate(() => window.__release());
        await tab.waitForSelector('[data-page-key="b"][data-revealed="true"]');
        const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
        await frame.evaluate(() => parent.postMessage({ heard: "end" }, "*"));
        await tab.waitForFunction(() => window.__heard.includes("end"));
        const heard = await tab.evaluate(() => window.__heard);
        assert.deepEqual(
          heard
            .slice(0, heard.indexOf("end"))
            .filter((each) => each !== "replayed" && each !== "dblclick"),
          made,
          what,
        );
      }

      // A double click behind a click its page has answered, while the page is
      // not shown yet (a picture of it still loads): its second press goes with
      // its first.
      await tab.route("http://never.test/**", () => {});
      for (const [act, double, made] of [
        ['first.textContent = "Yes, delete"', FIRST, ["first"]],
        ["", KEEP, ["first", "keep", "keep", "double"]],
      ].filter(() => cases === CHANGED_CASES)) {
        await tab.goto(pageUrl);
        await tab.evaluate(
          ([html, options]) => window.__mount(html, options),
          [
            movedPage(
              act,
              '<img src="http://never.test/a.png" alt="" style="top:280px;height:1px">',
            ),
            { mouse: true, held: true },
          ],
        );
        await tab.waitForSelector('[data-testid="plan-canvas"]');
        await tab.evaluate(() =>
          window.__view.update(() => ({ fit: false, scale: 1, x: 10, y: 10 })),
        );
        await tab.waitForFunction(() => window.__drawn?.fit === false);
        const copy = tab.locator(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        await copy.waitFor();
        const box = await copy.boundingBox();
        const answered = (times) =>
          tab.waitForFunction(
            (times) =>
              window.__heard.filter((each) => each === "replayed").length ===
              times,
            times,
          );
        await tab.mouse.click(box.x + FIRST[1], box.y + FIRST[0]);
        await tab.evaluate(() => window.__release());
        await answered(1);
        await tab.mouse.move(box.x + 5, box.y + 285);
        await tab.mouse.move(box.x + double[1], box.y + double[0]);
        await tab.mouse.down();
        await tab.mouse.up();
        await answered(2);
        assert.equal(
          await tab.getAttribute('[data-page-key="b"]', "data-revealed"),
          "false",
        );
        await tab.mouse.down({ clickCount: 2 });
        await tab.mouse.up({ clickCount: 2 });
        if (made.length > 1) await answered(3);
        const frame = await (await tab.$('iframe[title="b"]')).contentFrame();
        await frame.evaluate(() => parent.postMessage({ heard: "end" }, "*"));
        await tab.waitForFunction(() => window.__heard.includes("end"));
        const heard = await tab.evaluate(() => window.__heard);
        assert.deepEqual(
          heard
            .slice(0, heard.indexOf("end"))
            .filter((each) => each !== "replayed" && each !== "dblclick"),
          made,
        );
      }
    } finally {
      await browser.close();
    }
  });
