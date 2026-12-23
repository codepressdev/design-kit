/**
 * Still copies read elements through the browser's own methods: a form whose
 * fields are named like an element's properties is drawn, and swept, like any
 * other, in the page, in a kit figure, in nested figures, and from a live
 * page's snapshot. An editable region is typed in in its own frame only
 * (`twinTextProxy.ts`). The canvas is built from `canvas/src`; Chromium and
 * WebKit.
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
/** What the live frames said of the canvas's text field, in order. */
window.__said = [];
window.addEventListener("message", ({ data }) => {
  if (String(data?.type).startsWith("cp-plan-proxy-"))
    window.__said.push(data.ended ? "ended" : data.type.slice(14));
});

function Host({ html }) {
  const view = usePlanCanvasView();
  window.__view = view;
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas
        view={view}
        coarsePointer
        fallbackMs={2000}
        pages={["a", "b"].map((key, n) => ({
          key,
          title: key,
          html: key === "b" ? html : "<!doctype html><html><body><p>First</p></body></html>",
          viewport: BOX,
          placement: { x: 0, y: n * 360 },
          render: (frame) => (
            <iframe
              ref={frame.ref}
              title={key}
              srcDoc={injectPlanBridge(key === "b" ? html : "<!doctype html><html><body><p>First</p></body></html>")}
              sandbox="allow-scripts"
              style={{ ...frame.style, ...frame.reveal }}
              onLoad={frame.onLoad}
            />
          ),
        }))}
      />
    </div>
  );
}
window.__mount = (html) =>
  createRoot(document.getElementById("app")).render(<Host html={html} />);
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
      assert.equal(await held(first.frame), markup);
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
    await keyboard.type("xyz");
    await focused("ed");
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
