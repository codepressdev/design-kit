/**
 * The Static Twin engine (#30016) in real browsers, the canvas built from
 * `canvas/src` with each page's frame a sandboxed `srcdoc` with the bridge,
 * as the hosts draw them:
 *
 * - two designs with the same CSS at 390 × 844 and 1280 × 800, in a 1280 px
 *   window, each take their own box's `@media`, `vw`/`vh` and theme rules,
 *   and two at one viewport share one constructed sheet (Chromium, WebKit);
 * - hostile HTML runs nothing as a twin: no script, no handler, no frame;
 *   fixed is absolute and animation is off (Chromium, WebKit);
 * - five script-rendered designs are baked one hidden frame at a time;
 * - a tap on a twin is made again in its frame, and a frame let go keeps
 *   its DOM as its twin (Chromium, touch);
 * - a twin and its live frame draw the same pixels (Chromium, 1280 × 800
 *   and 390 × 844);
 * - with the hosts' paper (`planPagePaper`), a design that paints no
 *   background, plain or dark by meta or CSS, is drawn the same as a twin and
 *   live on a dark, an unschemed dark and a light canvas (#30289);
 * - in WebKit, a first tap on a twin's text field types (the proxy field,
 *   #30096): its caret, a script's reformatting, a composition, the hand-off
 *   to the frame and an editor's fallback; Chromium keeps its direct focus.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { chromium, webkit } from "@playwright/test";

import { compose as composeKit, loadKit } from "../../src/kit.mjs";
import {
  cardOf,
  copyOf,
  drawTwins,
  eachOnTwo,
  ENGINES,
  frameOf,
  frames,
  gone,
  liveFrame,
  root,
  scratch,
  seen,
  settledTwin,
  stage,
  twoAtATime,
  until,
} from "../helpers/twin-stage.mjs";

const twins = drawTwins();

const LIVE = '[data-revealed="true"]';
const count = (page, selector) =>
  page.evaluate((query) => document.querySelectorAll(query).length, selector);
/** Waits until `selector` finds that many. */
const counted = (page, selector, wanted, timeout) =>
  until(
    page,
    `${wanted} of ${selector}`,
    ([query, all]) => document.querySelectorAll(query).length === all,
    [selector, wanted],
    timeout,
  );
/** Waits until `wanted` designs are live and no other has a frame: one limit
 *  for both, so a frame that is let go late is late. */
const onlyLive = (page, wanted) =>
  until(
    page,
    `${wanted} live designs, and no other frame`,
    ([live, all]) =>
      document.querySelectorAll(".cpc-canvas iframe").length === all &&
      document.querySelectorAll(live).length === all,
    [LIVE, wanted],
    15_000,
  );
/** What a design at rest computes for an element in it. */
const twinStyle = (canvas, key, selector, props) =>
  canvas.copy(
    key,
    (shadow, [query, names]) => {
      const element = shadow.querySelector(query);
      if (!element) return null;
      const style = getComputedStyle(element);
      return Object.fromEntries(
        names.map((each) => [each, style.getPropertyValue(each)]),
      );
    },
    [selector, props],
  );
/** Waits until the live design has said what it holds once settled. */
const liveOneSettled = (page) =>
  until(page, "the live design to settle", () => {
    const live = document.querySelector('[data-revealed="true"] iframe');
    return window.__bridge.some(
      ({ type, settled, source }) =>
        type === "dom-snapshot" && settled && source === live?.contentWindow,
    );
  });
const near = (got, want, by, what) =>
  assert.ok(Math.abs(got - want) < by, `${what}: ${want} → ${got}`);
/** The same box, to a fraction of a screen px. */
const sameBox = (got, want, what) => {
  for (const side of ["x", "y", "width", "height"])
    near(got[side], want[side], 0.5, `${what}, its ${side}`);
};
/** Waits until a design's box is that much taller than it was (or shorter). */
const grows = (canvas, key, height, by) =>
  until(
    canvas.page,
    `${key} to grow from ${height} by ${by}`,
    ([card, was, more]) => {
      const now = document.querySelector(card).getBoundingClientRect().height;
      return more > 0 ? now > was + more : now < was + more;
    },
    [cardOf(key), height, by],
  );

/** The colours drawn at points of the window, as "r,g,b", from one picture,
 *  once two in a row agree, or the last of 20. */
async function coloursAt(page, points) {
  let colours;
  for (let tries = 0; tries < 20; tries += 1) {
    const png = await page.screenshot();
    const next = await page.evaluate(
      async ([b64, all]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${b64}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        return all.map(([x, y]) =>
          [
            ...context
              .getImageData(Math.floor(x), Math.floor(y), 1, 1)
              .data.slice(0, 3),
          ].join(","),
        );
      },
      [png.toString("base64"), points],
    );
    if (String(next) === String(colours)) break;
    colours = next;
  }
  return colours;
}
/** The colour drawn in each design, there from its corner (from its other
 *  corner where negative). */
async function coloursIn(canvas, keys, x, y) {
  const points = [];
  for (const key of keys) {
    const box = await canvas.box(key);
    points.push([
      box.x + (x < 0 ? box.width + x : x),
      box.y + (y < 0 ? box.height + y : y),
    ]);
  }
  return coloursAt(canvas.page, points);
}

const SHARED_CSS = `
:root { --brand: rgb(0, 144, 255); }
html.dark { color-scheme: dark; }
body { margin: 0; background: rgb(17, 17, 17); color: var(--brand); font: 16px sans-serif; }
.hero { height: 50vh; width: 100vw; }
.sidebar { display: none; }
@media (min-width: 768px) { .sidebar { display: block; } }
`;
const sharedPage = (label) =>
  `<!doctype html><html class="dark"><head><style>${SHARED_CSS}</style></head><body><div class="hero">${label}</div><div class="sidebar">side</div></body></html>`;

for (const [name, engine] of ENGINES) {
  test(`${name}: what a design with no script element shows by its body's onload, or for a picture that fails, it shows at rest too, among 12 (#33435)`, () =>
    stage(engine, { width: 1280, height: 800 }, async (canvas, page) => {
      const bodies = [
        `<body onload="document.getElementById('part').hidden=false"><h2>Orders</h2><p id="part" hidden>Shown on load</p></body>`,
        `<body><h2>Team</h2><img alt="" src="data:image/png,none" onerror="this.outerHTML='<p>No picture</p>'"></body>`,
      ];
      const pages = Array.from({ length: 12 }, (_, n) => ({
        key: `d${n}`,
        title: `Design ${n}`,
        html: `<!doctype html><html>${bodies[n - 5] ?? `<body><h2>Plain ${n}</h2></body>`}</html>`,
        viewport: { width: 300, height: 200 },
        placement: { x: (n % 4) * 340, y: Math.floor(n / 4) * 260 },
      }));
      await canvas.mount({ pages }, { scale: 0.8 });
      await until(
        page,
        "what each shows by itself",
        ([first, second]) => {
          const copy = (query) => document.querySelector(query)?.shadowRoot;
          const part = copy(first)?.getElementById("part");
          return (
            part?.getClientRects().length > 0 &&
            copy(second)?.textContent.includes("No picture")
          );
        },
        [copyOf("d5"), copyOf("d6")],
      );
      // Nobody reached for one.
      assert.equal(await count(page, LIVE), 0);
    }));

  test(`${name}: two designs with the same CSS at 390 × 844 and 1280 × 800 in a 1280 px window take their own box's rules, and one viewport shares one sheet (#30016)`, () =>
    stage(engine, { width: 1280, height: 800 }, async (canvas, page) => {
      const phone = { width: 390, height: 844 };
      await canvas.mount({
        pool: 0,
        pages: [
          ["phone", "P", phone, { x: 0, y: 0 }],
          ["phone2", "Q", phone, { x: 440, y: 0 }],
          ["desk", "D", { width: 1280, height: 800 }, { x: 0, y: 1000 }],
        ].map(([key, label, viewport, placement]) => ({
          key,
          title: key,
          html: sharedPage(label),
          viewport,
          placement,
        })),
      });
      await counted(page, '[data-testid="plan-canvas-twin"]', 3);
      assert.equal(await count(page, "iframe"), 0);
      for (const [key, selector, style] of [
        ["phone", ".sidebar", { display: "none" }],
        ["desk", ".sidebar", { display: "block" }],
        ["phone", ".hero", { height: "422px", width: "390px" }],
        ["desk", ".hero", { height: "400px", width: "1280px" }],
        [
          "phone",
          "cp-page-body",
          { color: "rgb(0, 144, 255)", "background-color": "rgb(17, 17, 17)" },
        ],
        ["phone", "cp-page-html", { "color-scheme": "dark" }],
      ])
        assert.deepEqual(
          await twinStyle(canvas, key, selector, Object.keys(style)),
          style,
          `${key}'s ${selector}`,
        );
      // #33435: the page's zoom lengths stop at its box, so a zoom does not
      // restyle the design inside; its keyboard ring still follows the zoom.
      await page.locator(`${cardOf("phone")} .cpc-twin`).focus();
      for (const scale of [1, 0.25]) {
        await canvas.view({ scale, x: 0, y: 0 });
        assert.deepEqual(
          await page.evaluate((card) => {
            const style = getComputedStyle(document.querySelector(card));
            return [style.outlineStyle, parseFloat(style.outlineWidth)];
          }, cardOf("phone")),
          ["solid", 2 / scale],
        );
        assert.deepEqual(
          await twinStyle(canvas, "phone", ".hero", ["--cpc-focus-width"]),
          { "--cpc-focus-width": "" },
        );
      }
      // The host's own CSS does not reach in.
      await page.addStyleTag({
        content:
          "div { display: none !important } body * { color: red !important }",
      });
      assert.deepEqual(await twinStyle(canvas, "desk", ".hero", ["display"]), {
        display: "block",
      });
      assert.deepEqual(
        await page.evaluate(() => {
          const [one, two, desk] = [
            ...document.querySelectorAll('[data-testid="plan-canvas-twin"]'),
          ].map((host) => host.shadowRoot.adoptedStyleSheets.at(-1));
          return {
            adopted: !!(one && two && desk),
            phonesShare: one === two,
            desktopOwn: one !== desk,
          };
        }),
        { adopted: true, phonesShare: true, desktopOwn: true },
      );
    }));

  test(`${name}: hostile HTML runs nothing as a twin; what is fixed stays in its card and animation is off (#30016)`, () =>
    stage(engine, { width: 1280, height: 800 }, async (canvas, page) => {
      const hostile = `<!doctype html><html><head><style>
        .bar { position: fixed; inset: -4000px; width: 9000px; height: 9000px; background: rgb(255, 0, 0); }
        .spin { will-change: transform; animation: spin 1s infinite; }
        @keyframes spin { to { transform: rotate(360deg) } }
      </style></head><body>
        <script>window.parent.__xss = 1; window.__xss = 1;</script>
        <img src=x onerror="window.__xss=1">
        <iframe src="https://evil.invalid"></iframe>
        <svg><title><img src=x onerror="window.__xss=1"></title></svg>
        <div class="bar">bar</div><div class="spin">spin</div>
      </body></html>`;
      await canvas.mount({
        pool: 0,
        pages: [
          {
            key: "h",
            title: "Hostile",
            html: hostile,
            viewport: { width: 600, height: 400 },
            placement: { x: 0, y: 0 },
          },
        ],
      });
      // Its image has tried its (broken) source: an onerror would have run.
      await canvas.untilCopy(
        "h",
        "its picture tried",
        (shadow) => shadow.querySelector("img")?.complete,
      );
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      assert.deepEqual(
        await canvas.copy("h", (shadow) => ({
          iframes: shadow.querySelectorAll("iframe").length,
          scripts: shadow.querySelectorAll("script").length,
          handlers: [...shadow.querySelectorAll("*")].filter((element) =>
            [...element.attributes].some(({ name }) => name.startsWith("on")),
          ).length,
        })),
        { iframes: 0, scripts: 0, handlers: 0 },
      );
      // Fixed far past every edge: drawn in its card and nowhere else.
      await canvas.rested("h");
      const { x, y, width, height } = await canvas.box("h");
      const [inside, right, below] = await coloursAt(page, [
        [x + 20, y + 100],
        [x + width + 6, y + 100],
        [x + 20, y + height + 6],
      ]);
      assert.equal(inside, "255,0,0");
      assert.notEqual(right, "255,0,0", "right of its card");
      assert.notEqual(below, "255,0,0", "below its card");
      assert.deepEqual(
        await twinStyle(canvas, "h", ".spin", [
          "animation-name",
          "will-change",
        ]),
        { "animation-name": "none", "will-change": "auto" },
      );
    }));
}

// A design that sets no colour, font or scheme of its own, one that asks for
// dark by its meta, and one by its CSS.
const SCHEME_PAGES = [
  ["plain", ""],
  ["meta", '<meta name="color-scheme" content="dark">'],
  ["css", "<style>:root { color-scheme: dark; }</style>"],
].map(([key, head], n) => ({
  key,
  title: key,
  html: `<!doctype html><html><head>${head}</head><body><p id="p">Words</p><input id="i"></body></html>`,
  viewport: { width: 320, height: 200 },
  placement: { x: n * 360, y: 0 },
}));

/**
 * In page: an element's computed `names`, and for text the width its words
 * draw at (its font, which engines name differently).
 */
const STYLE_OF = (element, names) => {
  const style = getComputedStyle(element);
  const out = Object.fromEntries(
    names.map((n) => [n, style.getPropertyValue(n)]),
  );
  if (element.firstChild?.nodeType === Node.TEXT_NODE) {
    const range = document.createRange();
    range.selectNodeContents(element);
    out.textWidth = Math.round(range.getBoundingClientRect().width * 10) / 10;
  }
  return out;
};

/**
 * In page: the canvas's own page dark (with its own text colour, font and a
 * dark page box, as Plans' dark theme), or left light with white boxes.
 */
const schemeHost = (page, scheme) =>
  page.evaluate((dark) => {
    if (!dark) return;
    const meta = document.createElement("meta");
    meta.name = "color-scheme";
    meta.content = "dark";
    document.head.append(meta);
    Object.assign(document.documentElement.style, {
      colorScheme: "dark",
      color: "rgba(120, 120, 120, 0.3)",
      fontFamily: "Georgia",
    });
    // The page box, themed on the canvas as a host does.
    const theme = document.createElement("style");
    theme.textContent = ".cpc-canvas { --cpc-background: rgb(20, 20, 20); }";
    document.head.append(theme);
  }, scheme === "dark");

for (const [name, engine] of ENGINES) {
  test(`${name}: a still copy's box clips and contains its content; the copy keeps its size, class, name and focus ring, and moves nothing going live`, () =>
    stage(engine, { width: 1000, height: 700 }, async (canvas, page) => {
      const config = {
        pool: 0,
        budget: 0,
        pages: ["a", "b"].map((key, index) => ({
          key,
          title: `Design ${key}`,
          html: `<!doctype html><html><body style="margin:0;background:rgb(250,250,210)"><button>${key}</button></body></html>`,
          // The larger one is the page in view, live on touch.
          viewport: { width: 300, height: 200 + index * 60 },
          placement: { x: 40 + index * 400, y: 60 },
        })),
      };
      const read = () =>
        page.evaluate((copy) => {
          const twin = document.querySelector(copy);
          const box = twin.parentElement;
          const rect = (element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height].map(Math.round);
          };
          const { overflow, contain } = getComputedStyle(box);
          return {
            overflow,
            contain,
            twins: document.querySelectorAll(".cpc-twin").length,
            size: [twin.style.width, twin.style.height],
            skips: getComputedStyle(twin).contentVisibility,
            backdrop: twin.style.backgroundColor,
            page: rect(twin.closest("[data-page-key]")),
            box: rect(box),
            twin: rect(twin),
          };
        }, copyOf("a"));
      for (const touch of [true, false]) {
        await canvas.mount({ ...config, touch });
        await canvas.rested("a");
        const { page: card, box, twin, ...rest } = await read();
        assert.deepEqual(rest, {
          overflow: "hidden",
          contain: "paint",
          twins: 2,
          size: ["300px", "200px"],
          skips: touch ? "auto" : "visible",
          backdrop: "rgb(250, 250, 210)",
        });
        assert.deepEqual([box, twin], [card, card]);
      }

      // Reached by the keyboard, the ring is drawn all round the card, here
      // away from the window's edges.
      await canvas.view({ scale: 1, x: 40, y: 60 });
      await until(
        page,
        "the card in its place",
        (card) => document.querySelector(card).getBoundingClientRect().y === 60,
        cardOf("a"),
      );
      const named = page.getByRole("button", { name: /Design a/ });
      assert.ok((await named.count()) > 0, "named for a screen reader");
      const place = (await read()).page;
      await page.keyboard.press("Tab");
      const ring = await page.evaluate(
        ([card, twin]) => {
          document.querySelector(twin).focus();
          const style = getComputedStyle(document.querySelector(card));
          return {
            style: style.outlineStyle,
            at:
              parseFloat(style.outlineOffset) +
              parseFloat(style.outlineWidth) / 2,
            colour: style.outlineColor,
          };
        },
        [cardOf("a"), settledTwin("a")],
      );
      assert.equal(ring.style, "solid");
      const [x, y, width, height] = place;
      const rgb = (colour) => colour.match(/\d+/g).slice(0, 3).map(Number);
      const apart = (one, other) =>
        Math.max(...rgb(one).map((part, i) => Math.abs(part - rgb(other)[i])));
      // Far nearer the ring's colour than the canvas just past it, not equal
      // to it: Chromium draws a frame or so of a new ring a little lighter.
      const sides = [
        ["left", [x - ring.at, y + height / 2], [-12, 0]],
        ["right", [x + width + ring.at - 1, y + height / 2], [12, 0]],
        ["bottom", [x + width / 2, y + height + ring.at - 1], [0, 12]],
      ];
      const colours = await coloursAt(
        page,
        sides.flatMap(([, point, past]) => [
          point,
          [point[0] + past[0], point[1] + past[1]],
        ]),
      );
      sides.forEach(([side], n) => {
        const [drawn, beyond] = colours.slice(2 * n);
        assert.ok(
          apart(drawn, ring.colour) * 4 < apart(drawn, beyond),
          `${side}: ${drawn} for a ring of ${ring.colour} on ${beyond}`,
        );
      });

      await canvas.update({
        ...config,
        touch: false,
        pool: 1,
        pages: config.pages.map((each) => ({
          ...each,
          pinnedLive: each.key === "a",
        })),
      });
      await canvas.live("a");
      const live = await read();
      assert.deepEqual([live.page, live.box], [place, place]);
    }));

  test(`${name}: a page adds only its font rules to the document, each once`, () =>
    stage(engine, { width: 1000, height: 700 }, async (canvas, page) => {
      const html = (text) => `<!doctype html><html><head><style>
        @font-face { font-family: "Page Sans"; src: url(data:font/woff2;base64,d09GMg==) format("woff2"); font-weight: 100 900 }
        p { color: rgb(1, 2, 3) }
        @media (min-width: 1px) { @font-face { font-family: Wide; src: local("Arial") } }
      </style></head><body><p>${text}</p></body></html>`;
      await canvas.mount({
        pool: 0,
        pages: ["a", "b"].map((key, index) => ({
          key,
          title: key,
          html: html(key),
          viewport: { width: 300, height: 200 },
          placement: { x: index * 400, y: 0 },
        })),
      });
      await canvas.rested("b");
      assert.deepEqual(
        await page.evaluate(() =>
          [
            ...document.querySelector("style[data-cpc-twin-fonts]").sheet
              .cssRules,
          ].map((rule) => [
            rule.constructor.name,
            rule.style.getPropertyValue("font-family").replace(/"/g, ""),
            rule.style.getPropertyValue("src").includes("d09GMg=="),
          ]),
        ),
        [
          ["CSSFontFaceRule", "Page Sans", true],
          ["CSSFontFaceRule", "Wide", false],
        ],
      );
    }));

  test(`${name}: a logo embedded as an SVG <img> looks the same in a twin as live, and runs and loads nothing (#33435)`, () =>
    stage(engine, { width: 800, height: 600 }, async (canvas, page) => {
      const asked = [];
      page.on("request", (request) => asked.push(request.url()));
      await page.route("**/svg-outside.png", (route) => route.abort());
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="90" height="30" onload="top.__svgRan=1"><script>top.__svgRan=1;parent.__svgRan=1</script><rect width="90" height="30" fill="red"/><image href="https://outside.test/svg-outside.png" width="9" height="9"/><image xlink:href="https://outside.test/svg-outside.png" width="9" height="9"/></svg>`;
      const html = `<!doctype html><html><head><style>body{margin:0} img{display:block;max-width:100%;height:auto}</style></head><body><img alt="Logo" width="90" height="90" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"><p id="after">After</p></body></html>`;
      const pages = (pinnedLive) => ({
        touch: false,
        pages: [
          {
            key: "a",
            title: "A",
            html,
            viewport: { width: 300, height: 300 },
            ...(pinnedLive ? { pinnedLive: true } : {}),
          },
        ],
      });
      const layout = () => {
        const root =
          document.querySelector('[data-testid="plan-canvas-twin"]')
            ?.shadowRoot ?? document;
        const logo = root.querySelector("img");
        // Layout px: the canvas draws a zoom's last frame at 1.0001 times it.
        return {
          drawn: logo.complete && logo.naturalWidth > 0,
          height: logo.offsetHeight,
          after: root.querySelector("#after").offsetTop - logo.offsetTop,
        };
      };
      await canvas.mount(pages(false));
      await canvas.untilCopy(
        "a",
        "its logo drawn",
        (shadow) => shadow.querySelector("img")?.naturalWidth > 0,
        null,
        5_000,
      );
      assert.equal(await count(page, "iframe"), 0, "a twin only");
      const twin = await page.evaluate(layout);
      await canvas.update(pages(true));
      const frame = await canvas.live("a");
      assert.deepEqual(twin, await frame.evaluate(layout));
      assert.equal(twin.height, 30);
      assert.equal(await page.evaluate(() => window.__svgRan), undefined);
      assert.deepEqual(
        asked.filter((url) => url.includes("svg-outside")),
        [],
      );
    }));

  for (const [kept, what, cases] of [
    [
      true,
      "a design typed in or pressed keeps its frame past two others",
      [
        "field",
        "rich",
        "quiet",
        "answers",
        "nested",
        "shadow",
        "ticking field",
      ],
    ],
    [
      true,
      "a design dragged in, drawn on, ticked by its words, put in another order or written anew keeps its frame past two others",
      ["card", "drawn", "marked", "row", "label", "first", "again", "anew"],
    ],
    [
      false,
      "a design is let go after two others when only its plain text was clicked, though its script keeps changing it, or once its document is a new one",
      ["text", "page", "ticking text", "reloaded"],
    ],
  ])
    test(`${name}: ${what} (#33435)`, () => {
      // `ticking` changes itself all the time, and picks its own radio.
      // An embedded page or a canvas in it would keep it live by itself.
      const html = (
        ticking,
      ) => `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} body>*{display:block;box-sizing:border-box;width:180px;height:40px;margin:0 0 6px;border:0}${kept ? "" : "#drawn{display:none}"}</style></head><body><p id="text">Plain text</p><input id="field"><button id="quiet">Quiet</button><div id="answers">Plain area</div><div id="rich" contenteditable></div><a id="page" href="#cp-page:none">Page</a>${kept ? `<iframe id="nested" srcdoc="<button style='position:fixed;inset:0;width:100%'>Nested</button>"></iframe>` : ""}<div id="shadow"></div><div id="card" draggable="true">Card</div><div id="slot">Slot</div><canvas id="drawn" width="180" height="40"></canvas><i id="clock"></i><span id="radios"><input type="radio" name="r"><input type="radio" name="r"></span><div id="row">Row <input id="box" type="checkbox"></div><div id="label">Label</div><div id="list"><b id="first" draggable="true">First</b> <b id="second">Second</b></div><button id="again">Again</button><div id="anew">Anew</div><script>
var at=function(id){return document.getElementById(id)};
at("quiet").onclick=function(){window.pressed=true};
at("answers").onclick=function(){this.textContent="Answered"};
at("shadow").attachShadow({mode:"open"}).innerHTML="<button style='width:100%;height:40px'>Shadow</button>";
at("card").ondragstart=function(e){e.dataTransfer.setData("text/plain","card")};
at("slot").ondragover=function(e){e.preventDefault()};
at("slot").ondrop=function(e){e.preventDefault();this.textContent="Dropped"};
at("drawn").onclick=function(){this.getContext("2d").fillRect(0,0,9,9)};
at("row").onclick=function(e){if(e.target!==at("box"))at("box").click()};
at("label").onclick=function(){at("box").checked=true};
at("second").ondragover=function(){at("list").prepend(this)};
at("again").onclick=at("anew").onclick=function(){document.open();document.write('<p id="next">Next</p>');document.close()};
if(${ticking}){var turn=0,loop=new MessageChannel();loop.port1.onmessage=function(){at("clock").textContent=++turn;loop.port2.postMessage(0)};loop.port2.postMessage(0);
at("radios").onchange=function(){window.picked=true};at("radios").children[1].click();}
</script></body></html>`;
      const press = async (canvas, key, id) => {
        const { mouse } = canvas.page;
        const box = await canvas.box(key);
        await mouse.click(box.x + 60, box.y + 20);
        const frame = await canvas.live(key);
        const target = frame.locator(`#${id === "marked" ? "drawn" : id}`);
        if (id === "card") await target.dragTo(frame.locator("#slot"));
        else if (id === "first") await target.dragTo(frame.locator("#second"));
        else if (id === "drawn") {
          const area = await target.boundingBox();
          await mouse.move(area.x + 20, area.y + 20);
          await mouse.down();
          await mouse.move(area.x + 80, area.y + 30, { steps: 4 });
          await mouse.up();
        } else {
          // Where it is drawn, once it holds still, pressed by the mouse. Looked
          // at in its frames ("raf"): a look by timer sets a timer in the design
          // itself. The canvas waits for a design that comes to rest with one
          // pending, and holds it for 20 s if it then loads itself again.
          const at = await until(
            frame,
            `#${id} to be there to press`,
            (query) => {
              const element = document.getElementById(query);
              const area = element?.getBoundingClientRect();
              const was = window.__was;
              window.__was = area && `${area.x},${area.y}`;
              return (
                area?.width > 0 &&
                window.__was === was && [
                  area.x + area.width / 2,
                  area.y + area.height / 2,
                ]
              );
            },
            id === "marked" ? "drawn" : id,
            undefined,
            "raf",
          );
          const [x, y] = await at.jsonValue();
          await mouse.click(box.x + x, box.y + y);
        }
        return frame;
      };
      return eachOnTwo(
        cases,
        (work) => stage(engine, { width: 1280, height: 960 }, work),
        async (canvas, page, each) => {
          const ticking = each.startsWith("ticking ");
          const id =
            each === "reloaded" ? "field" : each.replace("ticking ", "");
          await canvas.mount({
            touch: false,
            pages: ["a", "b", "c"].map((key, n) => ({
              key,
              title: key,
              html: html(ticking && key === "a"),
              viewport: { width: 200, height: 860 },
              placement: { x: n * 300, y: 0 },
            })),
          });
          const frame = await press(canvas, "a", id);
          if (id === "field" || id === "rich") await page.keyboard.type("Ada");
          if (each === "ticking text")
            await until(
              frame,
              "its own pick",
              () => window.picked === true,
              null,
              undefined,
              "raf",
            );
          if (each === "reloaded") {
            // The call may end with the document it runs in.
            await frame
              .evaluate(() => {
                document.documentElement.dataset.old = "";
                location.reload();
              })
              .catch(() => {});
            // Looked up in the frame that is there now, each time anew: what is
            // held from before belongs to the document that went.
            const now = page
              .frameLocator(`${cardOf("a")} iframe`)
              .locator("html:not([data-old]) #field");
            await now.waitFor({ timeout: 10_000 });
            assert.equal(await now.inputValue(), "", "reloaded");
          }
          await press(canvas, "b", "text");
          await press(canvas, "c", "text");
          if (!kept) {
            await canvas.letGo("a", 5_000).catch((error) => {
              throw new Error(`${each}: still live`, { cause: error });
            });
            return;
          }
          assert.equal(
            await page.locator(`${cardOf("a")} iframe`).count(),
            1,
            `${each}: its one frame`,
          );
          if (id === "again" || id === "anew") {
            assert.equal(await frame.locator("#next").count(), 1, each);
            return;
          }
          assert.deepEqual(
            await frame.evaluate(() => [
              document.getElementById("field").value,
              document.getElementById("rich").textContent,
              window.pressed === true,
              document.getElementById("answers").textContent,
              document.getElementById("slot").textContent,
              document
                .getElementById("drawn")
                .getContext("2d")
                .getImageData(1, 1, 1, 1).data[3] > 0,
              document.getElementById("box").checked,
              document.getElementById("list").firstElementChild.id,
            ]),
            [
              id === "field" ? "Ada" : "",
              id === "rich" ? "Ada" : "",
              id === "quiet",
              id === "answers" ? "Answered" : "Plain area",
              id === "card" ? "Dropped" : "Slot",
              id === "drawn" || id === "marked",
              id === "row" || id === "label",
              id === "first" ? "second" : "first",
            ],
            each,
          );
        },
      );
    });

  test(`${name}: with a mouse, a design whose web component embeds a page, fades in to stay or opens a dialog or popover looks at rest as it does live, also in a component's component and without scripts; so does one that draws on a canvas or whose SVG animation stays (#33435)`, () =>
    stage(engine, { width: 1200, height: 700 }, async (board, page) => {
      const box =
        "position:absolute;left:0;top:0;width:200px;height:200px;border:0;margin:0;padding:0;max-width:none;background:";
      const design = (body) =>
        `<!doctype html><html><head><style>body{margin:0;background:#fff}</style></head><body><b>Shop</b>${body}</body></html>`;
      const component = (markup, then = "") =>
        design(
          `<x-part></x-part><script>const root=document.querySelector("x-part").attachShadow({mode:"open"});root.innerHTML=${JSON.stringify(markup)};${then}</script>`,
        );
      const embeds = `<style>iframe{${box}none}</style><iframe srcdoc="<body style='margin:0;background:rgb(0, 0, 200)'>"></iframe>`;
      const fades = `<style>*{transition:all .2s}.x{${box}rgb(200, 0, 0);opacity:0;animation:in .2s forwards}@keyframes in{to{opacity:1}}</style><div class="x"></div>`;
      const written = (markup) =>
        `<div><template shadowrootmode="open">${markup}</template></div>`;
      const kinds = [
        ["embeds", component(embeds), "0,0,200"],
        [
          "fades",
          component(
            fades,
            "window.begun=0;root.addEventListener('transitionrun',()=>{begun+=1},true)",
          ),
          "200,0,0",
        ],
        [
          "dialog",
          component(
            "<style>dialog::backdrop{background:rgb(0, 150, 0)}</style><dialog>Sure?</dialog>",
            "root.querySelector('dialog').showModal()",
          ),
          "0,150,0",
        ],
        [
          "popover",
          component(
            `<style>p{${box}rgb(150, 0, 150)}</style><p popover></p>`,
            "root.querySelector('p').showPopover()",
          ),
          "150,0,150",
        ],
        [
          "nested",
          component(
            "<div></div>",
            `root.firstChild.attachShadow({mode:"open"}).innerHTML=${JSON.stringify(embeds)}`,
          ),
          "0,0,200",
        ],
        ["written", design(written(written(fades))), "200,0,0"],
      ];
      const at = (n) => ({ x: (n % 4) * 300, y: Math.floor(n / 4) * 344 });
      const shown = (list) =>
        board.mount({
          touch: false,
          pages: list.map(([key, html], n) => ({
            key,
            title: key,
            html,
            viewport: { width: 200, height: 200 },
            placement: at(n),
          })),
        });
      const looksLive = async (list, want) => {
        await shown(list);
        await onlyLive(page, want);
        const keys = list.map(([key]) => key);
        const colours = await coloursIn(board, keys, 20, 150);
        assert.deepEqual(
          Object.fromEntries(keys.map((key, n) => [key, colours[n]])),
          Object.fromEntries(list.map(([key, , colour]) => [key, colour])),
        );
      };
      await page.mouse.move(1190, 690);
      await looksLive(kinds, kinds.length);
      // Asking what its animation leaves starts none of its transitions.
      assert.equal(await (await board.live("fades")).evaluate("begun"), 0);

      const canvas = `<style>canvas{${box}none}</style><canvas width=10 height=10></canvas>`;
      const draw = (root) =>
        `const g=${root}.querySelector("canvas").getContext("2d");g.fillStyle="rgb(0, 150, 150)";g.fillRect(0,0,10,10)`;
      await looksLive(
        [
          [
            "canvas",
            design(`${canvas}<script>${draw("document")}</script>`),
            "0,150,150",
          ],
          ["canvas inside", component(canvas, draw("root")), "0,150,150"],
          [
            "svg",
            design(
              `<svg style="${box}none"><rect width=200 height=200 fill="rgb(150, 0, 0)" opacity=0><animate attributeName=opacity to=1 dur=.1s fill=freeze /></rect></svg>`,
            ),
            "150,0,0",
          ],
          // Its copy holds what a script ticked: it needs no frame.
          [
            "ticked",
            component(
              `<style>input{${box}#fff;appearance:none}input:checked{background:rgb(0, 0, 150)}</style><input type=checkbox>`,
              "root.querySelector('input').checked=true",
            ),
            "0,0,150",
          ],
        ],
        3,
      );

      // A list in it that its animation makes longer keeps its place, and a
      // component whose copy is right needs no frame.
      await shown([
        [
          "opens",
          component(
            "<style>.list{height:100px;overflow:auto}.x{height:0;animation:in .1s forwards}@keyframes in{to{height:900px}}</style><div class=list><div class=x></div></div>",
            "root.querySelector('.x').onanimationend=()=>{root.querySelector('.list').scrollTop=500}",
          ),
        ],
        [
          "same",
          component(
            "<style>p{animation:in .1s both}@keyframes in{from{opacity:0}to{opacity:1}}</style><p>Same</p><dialog>Closed</dialog>",
          ),
        ],
      ]);
      await onlyLive(page, 1);
      await liveOneSettled(page);
      const opens = await board.live("opens");
      assert.equal(
        await opens.evaluate("root.querySelector('.list').scrollTop"),
        500,
      );
    }));

  test(`${name}: with a mouse, a design whose cards fade in to stay, that embeds a page or whose script opens a dialog or popover looks at rest as it does live, also after others were used; six at most, near the view (#33435)`, () =>
    stage(engine, { width: 1200, height: 700 }, async (canvas, page) => {
      const design = (css, body, script = "") =>
        `<!doctype html><html><head><style>body{margin:0;background:#fff}*{transition:all .2s}${css}</style></head><body><b>Shop</b>${body}${script && `<script>${script}</script>`}</body></html>`;
      const block =
        "position:absolute;left:0;top:0;width:200px;height:200px;border:0;margin:0;padding:0;max-width:none;background:";
      const kinds = {
        fades: design(
          `.x{${block}rgb(200, 0, 0);opacity:0;animation:in .2s forwards}@keyframes in{to{opacity:1}}`,
          '<div class="x"></div>',
        ),
        embeds: design(
          `iframe{${block}none}`,
          `<iframe srcdoc="<body style='margin:0;background:rgb(0, 0, 200)'>"></iframe>`,
        ),
        dialog: design(
          "dialog::backdrop{background:rgb(0, 150, 0)}",
          "<dialog id=d>Sure?</dialog>",
          "d.showModal()",
        ),
        popover: design(
          `#p{${block}rgb(150, 0, 150)}`,
          "<div id=p popover></div>",
          "p.showPopover()",
        ),
        slides: design(
          `.x{${block}rgb(0, 150, 150);transform:translateX(-300px);animation:in .2s forwards}@keyframes in{to{transform:none}}`,
          '<div class="x"></div>',
          "window.begun=0;document.addEventListener('transitionrun',()=>{begun+=1},true)",
        ),
      };
      const colours = [
        "200,0,0",
        "0,0,200",
        "0,150,0",
        "150,0,150",
        "0,150,150",
      ];
      const at = (n) => ({ x: (n % 4) * 300, y: Math.floor(n / 4) * 344 });
      const one = (key, html, n, placement = at(n)) => ({
        key,
        title: key,
        html,
        viewport: { width: 200, height: 200 },
        placement,
      });
      const plain = design("", "<p>Plain</p>");
      // Its cards are where its copy draws them: it needs no frame.
      const same = design(
        ".x{animation:in 1.5s both}@keyframes in{from{opacity:0;transform:translateY(9px)}to{opacity:1;transform:translateY(0)}}",
        '<p class="x">Same</p>',
      );
      const keys = Object.keys(kinds);
      const first = [
        ...keys.map((key, n) => one(key, kinds[key], n)),
        one("same", same, 5),
        one("one", plain, 6),
      ];
      await canvas.mount({ touch: false, pages: first });
      await page.mouse.move(1190, 690);
      const live = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-revealed="true"]')].map(
            (each) => each.dataset.pageKey,
          ),
        );
      const drawn = () => coloursIn(canvas, keys, 20, 150);
      await onlyLive(page, keys.length);
      assert.deepEqual((await live()).sort(), [...keys].sort());
      assert.deepEqual(await drawn(), colours);
      // Asking what its animation leaves starts none of its transitions.
      const slides = await canvas.frame("slides");
      assert.equal(await slides.evaluate(() => window.begun), 0);
      const box = await canvas.box("one");
      await page.mouse.click(box.x + 100, box.y + 150);
      await canvas.live("one");
      await page.mouse.move(1190, 690);
      // One after another: one of them may fall back only a while later.
      const after = [];
      for (const key of keys)
        after.push(...(await coloursIn(canvas, [key], 20, 150)));
      assert.deepEqual(after, colours, "after another was used");

      // Eight of a kind: six live, and the ones the view leaves are let go.
      await canvas.mount({
        touch: false,
        pages: Array.from({ length: 8 }, (_, n) =>
          one(`f${n}`, kinds.fades, n),
        ).concat(one("far", kinds.fades, 8, { x: 0, y: 4000 })),
      });
      await counted(page, LIVE, 6);
      assert.equal(await count(page, ".cpc-canvas iframe"), 6);
      assert.equal((await live()).includes("far"), false);
      await canvas.view({ scale: 1, x: 0, y: -3900 });
      await until(
        page,
        "the far one alone to be live",
        () =>
          [...document.querySelectorAll('[data-revealed="true"]')]
            .map((each) => each.dataset.pageKey)
            .join() === "far",
      );

      // One its animation makes longer keeps its place while it is asked.
      const opens = design(
        ".x{height:0;animation:in .1s forwards}@keyframes in{to{height:900px}}",
        '<div class="x"></div>',
        "document.querySelector('.x').onanimationend=()=>scrollTo({top:500,behavior:'instant'})",
      );
      await canvas.mount({ touch: false, pages: [one("opens", opens, 0)] });
      await liveOneSettled(page);
      const frame = await canvas.live("opens");
      assert.equal(await frame.evaluate(() => scrollY), 500);
    }));

  test(`${name}: a page that styles every scrollbar is laid out as wide live as in its twin (#33435)`, () =>
    stage(
      engine,
      {
        width: 800,
        height: 600,
        launch: { ignoreDefaultArgs: ["--hide-scrollbars"] },
      },
      async (canvas) => {
        const html = `<!doctype html><html><head><style>body{margin:0} ::-webkit-scrollbar{width:8px;height:8px} #tall{height:2000px}</style></head><body><div id="tall">Tall</div></body></html>`;
        const config = (pinnedLive) => ({
          touch: false,
          pages: [
            {
              key: "a",
              title: "A",
              html,
              viewport: { width: 300, height: 300 },
              pinnedLive,
            },
          ],
        });
        // Layout px: the canvas draws a zoom's last frame at 1.0001 times it.
        await canvas.mount(config(false));
        const twin = await canvas.untilCopy(
          "a",
          "its width",
          (shadow) => shadow.querySelector("#tall")?.offsetWidth,
        );
        await canvas.update(config(true));
        const frame = await canvas.live("a");
        assert.deepEqual(
          {
            twin: await twin.jsonValue(),
            live: await frame.evaluate(
              () => document.querySelector("#tall").offsetWidth,
            ),
          },
          { twin: 300, live: 300 },
        );
      },
    ));

  test(`${name}: on a dark or light canvas, a twin takes no colour, font or scheme from the page around it, so it starts from what its frame does, backdrop included; a design's own dark, by meta or CSS, is kept (#30019)`, () =>
    // Dark, light, and dark only once the twins are drawn (a theme switched
    // under them).
    eachOnTwo(
      ["dark", "light", "dark later"],
      (work) => stage(engine, { width: 1280, height: 900 }, work),
      async (canvas, page, scheme) => {
        const later = scheme === "dark later";
        const keys = SCHEME_PAGES.map(({ key }) => key);
        const LOOKS = [
          ["text", "#p", ["color"]],
          ["field", "#i", ["color", "background-color"]],
        ];
        /** Of each design: its text, its field and its empty corner. */
        const read = async (style) => {
          const corners = await coloursIn(canvas, keys, -12, -12);
          const out = {};
          for (const [n, key] of keys.entries()) {
            out[key] = { backdrop: corners[n] };
            for (const [what, selector, props] of LOOKS)
              out[key][what] = await style(key, selector, props);
          }
          return out;
        };
        await canvas.mount(
          { pool: 0, pages: SCHEME_PAGES },
          { theme: () => (later ? undefined : schemeHost(page, scheme)) },
        );
        await canvas.rested(...keys);
        if (later) await schemeHost(page, "dark");
        const rest = await read(async (key, selector, props) => {
          const element = await page.evaluateHandle(
            ([copy, query]) =>
              document.querySelector(copy).shadowRoot.querySelector(query),
            [copyOf(key), selector],
          );
          return element.evaluate(STYLE_OF, props);
        });
        await canvas.mount(
          {
            pool: 6,
            pages: SCHEME_PAGES.map((each) => ({ ...each, pinnedLive: true })),
          },
          { theme: () => schemeHost(page, later ? "dark" : scheme) },
        );
        for (const key of keys) await canvas.live(key);
        const lives = await read(async (key, selector, props) =>
          (await canvas.live(key)).$eval(selector, STYLE_OF, props),
        );
        // Its text, field and what is drawn behind the page: a frame whose
        // scheme is not the canvas's draws its own backdrop.
        assert.deepEqual(rest, lives, `${scheme} canvas`);
        if (scheme === "light") {
          assert.notEqual(rest.meta.backdrop, "255,255,255");
          return;
        }
        // Not the canvas's: the plain design's text is not its grey, nor its
        // field the dark one, nor its backdrop the dark box.
        assert.notEqual(rest.plain.text.color, "rgba(120, 120, 120, 0.3)");
        assert.notEqual(
          rest.plain.field["background-color"],
          rest.meta.field["background-color"],
        );
        assert.notEqual(rest.plain.backdrop, "20,20,20");
      },
    ));
}

// #30289: designs that paint no background, each with its own scheme.
const PAPER_PAGES = [
  ["plain", ""],
  ["meta", '<meta name="color-scheme" content="dark">'],
  ["both", '<meta name="color-scheme" content="light dark">'],
  ["css", "<style>:root { color-scheme: dark; }</style>"],
].map(([key, head], n) => ({
  key,
  title: key,
  html: `<!doctype html><html><head>${head}</head><body><p id="p">Words</p></body></html>`,
  viewport: { width: 320, height: 200 },
  placement: { x: n * 360, y: 0 },
}));

/**
 * In page: a host whose dark theme sets no `color-scheme` (Terminal's): its
 * page box dark, its scheme left light.
 */
const unschemedDarkHost = (page) =>
  page.evaluate(() => {
    const theme = document.createElement("style");
    theme.textContent = ".cpc-canvas { --cpc-background: rgb(20, 20, 20); }";
    document.head.append(theme);
  });

/**
 * In page: how much ink the words in a crop carry against the crop's own
 * backdrop (its bottom-right pixel): the summed lightness difference of the
 * pixels that differ from it. A heavier stroke carries more, whichever way
 * the text is antialiased.
 */
async function wordsInk(page, png) {
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const context = canvas.getContext("2d");
    context.drawImage(img, 0, 0);
    const p = context.getImageData(0, 0, img.width, img.height).data;
    const lightness = (i) =>
      (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000;
    const backdrop = lightness(p.length - 4);
    let ink = 0;
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.abs(lightness(i) - backdrop);
      if (d > 24) ink += d;
    }
    return ink;
  }, png);
}

/** The share of pixels that differ by more than `tolerance` in any channel
 *  between two PNG screenshots of the same size, decoded in the page. */
async function pixelDifference(page, a, b, tolerance = 40) {
  return page.evaluate(
    async ([one, two, tol]) => {
      const load = (data) =>
        new Promise((done) => {
          const img = new Image();
          img.onload = () => done(img);
          img.src = `data:image/png;base64,${data}`;
        });
      const [x, y] = await Promise.all([load(one), load(two)]);
      if (x.width !== y.width || x.height !== y.height) return 1;
      const read = (img) => {
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const context = canvas.getContext("2d");
        context.drawImage(img, 0, 0);
        return context.getImageData(0, 0, img.width, img.height).data;
      };
      const p = read(x);
      const q = read(y);
      let differ = 0;
      for (let i = 0; i < p.length; i += 4)
        if (
          Math.abs(p[i] - q[i]) > tol ||
          Math.abs(p[i + 1] - q[i + 1]) > tol ||
          Math.abs(p[i + 2] - q[i + 2]) > tol
        )
          differ += 1;
      return differ / (p.length / 4);
    },
    [a.toString("base64"), b.toString("base64"), tolerance],
  );
}

for (const [name, engine] of ENGINES)
  test(`${name}: with the hosts' paper, a design that paints no background looks the same as a twin and live on a dark, an unschemed dark and a light canvas; a dark one is not white live and its words keep their weight, a plain one is white wherever the host sets no scheme, and a light canvas draws as before (#30289)`, () =>
    twoAtATime(["dark", "unschemed", "light"], (host) =>
      stage(
        engine,
        {
          width: 1600,
          height: 600,
          colorScheme: host === "light" ? "light" : "dark",
        },
        async (canvas, page) => {
          const keys = PAPER_PAGES.map(({ key }) => key);
          const theme = () =>
            host === "dark"
              ? schemeHost(page, "dark")
              : host === "unschemed"
                ? unschemedDarkHost(page)
                : undefined;
          const draw = async (paper, live, scale = 1) => {
            await canvas.mount(
              {
                pool: live ? 6 : 0,
                paper,
                pages: PAPER_PAGES.map((p) => ({ ...p, pinnedLive: live })),
              },
              { theme, scale },
            );
            if (live) for (const key of keys) await canvas.live(key);
            else await canvas.rested(...keys);
          };
          /** Each design's empty corner and its words' colour. */
          const colours = async (paper, live) => {
            await draw(paper, live);
            const corners = await coloursIn(canvas, keys, -12, -12);
            const out = {};
            for (const [n, key] of keys.entries())
              out[key] = {
                backdrop: corners[n],
                text: live
                  ? await (
                      await canvas.live(key)
                    ).$eval("#p", (p) => getComputedStyle(p).color)
                  : (await twinStyle(canvas, key, "#p", ["color"])).color,
              };
            return out;
          };
          /** The ink of each design's words as drawn at half size: its box's
           *  top-left corner, where they are. */
          const inks = async (live) => {
            await draw("page", live, 0.5);
            const out = [];
            for (const key of keys) {
              const box = await canvas.box(key);
              const png = await page.screenshot({
                clip: {
                  x: box.x,
                  y: box.y,
                  width: Math.round(box.width * 0.4),
                  height: Math.round(box.height * 0.3),
                },
              });
              out.push(await wordsInk(page, png.toString("base64")));
            }
            return out;
          };
          const rest = await colours("page", false);
          const lives = await colours("page", true);
          const WHITE = { backdrop: "255,255,255", text: "rgb(0, 0, 0)" };
          if (host === "unschemed")
            // #29251 stays fixed, twin and live: a plain design is black on
            // white where the host's dark theme sets no scheme.
            assert.deepEqual(
              { twin: rest.plain, live: lives.plain },
              { twin: WHITE, live: WHITE },
              `${host}: plain`,
            );
          assert.deepEqual(rest, lives, `${host} canvas: twin and live`);
          if (host === "dark") {
            // The dark designs are the dark box's, white words on it.
            const DARK = { backdrop: "20,20,20", text: "rgb(255, 255, 255)" };
            assert.deepEqual(lives, {
              plain: WHITE,
              meta: DARK,
              both: DARK,
              css: DARK,
            });
          }
          // The words keep their weight when they go live: a transparent frame
          // draws them heavier than the twin, which draws them over the opaque
          // box (at half size, 26–42% more ink). The ink, not a pixel count, is
          // compared: how a machine antialiases text can differ between a frame
          // and its twin without changing its weight.
          const restInk = await inks(false);
          const liveInk = await inks(true);
          keys.forEach((key, n) => {
            const ratio = liveInk[n] / restInk[n];
            assert.ok(
              Math.abs(ratio - 1) < 0.1,
              `${host}: ${key}'s words carry ${ratio.toFixed(3)}× their twin's ink live`,
            );
          });
          if (host === "light")
            // As with the fixed white paper of before.
            assert.deepEqual(
              lives,
              await colours("white", true),
              "light: as before",
            );
        },
      ),
    ));

test("Chromium: five script-rendered designs are baked one hidden frame at a time, each drawn as a twin from its DOM (#30016)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    const scripted = (n) =>
      `<!doctype html><html><head><style>h2{color:rgb(0,128,0)}</style></head><body><div id="root"></div><script>setTimeout(function(){document.getElementById("root").innerHTML="<h2>Baked ${n}</h2>"},150)</script></body></html>`;
    await canvas.mount(
      {
        pool: 0,
        fallbackMs: 4000,
        pages: Array.from({ length: 5 }, (_, n) => ({
          key: `s${n}`,
          title: `Scripted ${n}`,
          html: scripted(n),
          viewport: { width: 300, height: 200 },
          placement: { x: n * 340, y: 0 },
        })),
      },
      {
        scale: 0.6,
        y: 40,
        theme: () =>
          page.evaluate(() => {
            window.__most = 0;
            new MutationObserver(() => {
              window.__most = Math.max(
                window.__most,
                document.querySelectorAll("iframe").length,
              );
            }).observe(document.body, { childList: true, subtree: true });
          }),
      },
    );
    await until(
      page,
      "the five to be baked",
      () =>
        [
          ...document.querySelectorAll('[data-testid="plan-canvas-twin"]'),
        ].filter((h) => /Baked \d/.test(h.shadowRoot?.textContent ?? ""))
          .length === 5 &&
        // The last bake ends once its page has settled.
        document.querySelectorAll("iframe").length === 0,
      null,
      20_000,
    );
    assert.equal(await page.evaluate(() => window.__most), 1);
    assert.deepEqual(await twinStyle(canvas, "s3", "h2", ["color"]), {
      color: "rgb(0, 128, 0)",
    });
  }));

const TOGGLE = `<!doctype html><html><head><style>body{margin:0;font:20px sans-serif;background:#fff} button{display:block;width:200px;height:60px;margin:20px}</style></head><body>
<button id="b" onclick="document.getElementById('s').textContent='On'">Toggle</button><p id="s">Off</p></body></html>`;

const FORM = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:200px;height:32px}</style></head><body><input id="i" aria-label="Name"><p id="s">Short</p></body></html>`;

/** Two designs of no declared size, each as tall as its content says, one live
 *  at a time, at 30%. */
const twoSized = (a, b, pool = 1) => ({
  pool,
  pages: [
    { key: "a", title: "A", html: a, placement: { x: 0, y: 0 } },
    { key: "b", title: "B", html: FORM, placement: b },
  ],
});
const AT_30 = { scale: 0.3, y: 40 };
/** Waits until a frame has said its DOM with `text` in it. */
const saidWith = (canvas, text) =>
  canvas.untilSaid(
    text,
    ({ type, html }, wanted) =>
      type === "dom-snapshot" && html.includes(wanted),
    text,
  );
/** Every height of the watch is the one the design had. */
const held = (heights, height) => {
  assert.ok(heights.length > 1, "watched");
  for (const each of heights) near(each, height, 1, "its height");
};

test("Chromium: a live page that grows long after it was last used keeps that size, and that DOM, as its twin when it is let go (#30016)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas) => {
    await canvas.mount(twoSized(FORM, { x: 2400, y: 0 }), AT_30);
    const frame = await canvas.reach("a");
    const before = await canvas.box("a");
    // Long past the bridge's window after its first capture and last use
    // (its clock moved on), the page's own script makes it taller.
    await frame.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 60_000;
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div id="tall" style="height:700px;background:#eee">Loaded later</div>',
      );
    });
    await grows(canvas, "a", before.height, 150);
    // Its DOM follows the growth, though nobody used the page.
    await saidWith(canvas, "Loaded later");
    const live = await canvas.box("a");
    // The pointer reaches for b: a is let go, its box as it was at once.
    await canvas.point("b");
    sameBox(await canvas.letGo("a"), live, "let go");
    assert.equal(
      await canvas.copy("a", (shadow) => {
        return shadow.querySelector("#tall")?.textContent;
      }),
      "Loaded later",
    );
  }));

const WRAP = `<!doctype html><html><head><style>body{margin:0;font:16px/20px sans-serif;background:#fff} p{margin:0 8px}</style></head><body><p>${"Words that wrap to more lines as the page narrows. ".repeat(60)}</p></body></html>`;

test("Chromium: a page let go keeps its frame's size, but takes its twin's once the canvas width changes, and the swap back moves nothing (#30016)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    await canvas.mount(twoSized(WRAP, { x: 0, y: 2400 }), AT_30);
    await canvas.reach("a");
    await canvas.point("b");
    const { height: wide } = await canvas.letGo("a");
    /** Its box is as tall as what its twin holds. */
    const asItsTwin = async (when) => {
      const { height } = await canvas.box("a");
      const content = await canvas.copy(
        "a",
        (shadow) => shadow.querySelector("p").getBoundingClientRect().height,
      );
      near(height, content, 2, `${when}, its box and its twin's content`);
      return height;
    };
    // The canvas narrows: the page wraps to more lines, and the box is the
    // twin's content's, not the wide frame's old height.
    await page.setViewportSize({ width: 700, height: 800 });
    await grows(canvas, "a", wide, 20);
    const narrow = await asItsTwin("narrow");
    // Wide again, then narrow again: the twin's measure stays the page's, back
    // at the frame's old width too.
    await page.setViewportSize({ width: 1280, height: 800 });
    await grows(canvas, "a", narrow, -20);
    const back = await asItsTwin("wide again");
    await page.setViewportSize({ width: 700, height: 800 });
    await grows(canvas, "a", back, 20);
    // Back to a: its frame measures at the new width, and the box holds.
    const { height } = await canvas.box("a");
    const watched = await canvas.heights("a");
    await canvas.reach("a");
    await frames(page);
    held(await watched(), height);
  }));

test("Chromium: a page drawn for a width alone reads vh at that screen's height, opened hidden, in a short window or at 25%, as a twin and live (#36159)", () =>
  stage(chromium, { width: 1280, height: 500 }, async (canvas, page) => {
    const doc = (body, attrs = "") =>
      `<!doctype html><html${attrs}><head><style>body{margin:0}.app{height:100dvh;overflow:hidden}</style></head><body>${body}</body></html>`;
    const app = '<div class="app">App</div>';
    const pages = [
      ["desktop", doc(app), { width: 1280 }],
      ["phone", doc(app), { width: 390 }],
      ["wide", doc(app), { width: 1440 }],
      [
        "stacked",
        doc(`${app}<div style="height:700px"></div>`),
        { width: 1280 },
      ],
      ["short", doc('<div style="height:600px"></div>'), { width: 1280 }],
      ["composed", doc(app, ' data-kit-id="route:chat@1280"'), null],
      ["composed-phone", doc(app, ' data-kit-id="route:chat@390"'), null],
      ["prose", doc('<p style="margin:0;height:900px">Plan</p>'), null],
    ].map(([key, html, viewport], at) => ({
      key,
      title: key,
      html,
      viewport,
      placement: { x: at * 1600, y: 0 },
    }));
    const want = {
      desktop: [1280, 800],
      phone: [390, 844],
      wide: [1440, 900],
      stacked: [1280, 1500],
      short: [1280, 600],
      composed: [1280, 800],
      "composed-phone": [390, 844],
    };
    const sizes = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll("[data-page-key]")].map((box) => [
            box.dataset.pageKey,
            [box.offsetWidth, box.offsetHeight],
          ]),
        ),
      );
    // Opened in a tab that is not in front, then shown.
    await page.goto(twins.url);
    await page.evaluate(
      (config) => {
        document.getElementById("app").style.display = "none";
        window.__mount(config);
      },
      { pool: 1, pages },
    );
    await until(page, "the canvas, unseen", () =>
      document.querySelector('[data-testid="plan-canvas"]'),
    );
    await page.evaluate(() => {
      document.getElementById("app").style.display = "";
    });
    /** Brings one into view, where its twin is drawn and measured. */
    const show = (key) =>
      canvas.view({
        scale: 0.25,
        x: -0.25 * pages.find((each) => each.key === key).placement.x,
        y: 40,
      });
    for (const { key } of pages) {
      await show(key);
      await canvas.rested(key);
      const size = (await sizes())[key];
      if (key !== "prose") assert.deepEqual(size, want[key], key);
      else {
        // With no screen of its own it keeps the canvas's width.
        assert.ok(size[0] < 1280 && size[0] > 1000, `prose ${size[0]} wide`);
        assert.equal(size[1], 900);
      }
    }
    // And live, one at a time: the frame says the same size.
    for (const key of ["desktop", "phone", "composed", "composed-phone"]) {
      await show(key);
      const frame = await canvas.reach(key);
      assert.equal(await frame.evaluate(() => innerHeight), want[key][1], key);
      assert.deepEqual((await sizes())[key], want[key], `${key} live`);
      // A frame not laid out yet says 0x0: no size to draw the page at, or
      // its 100dvh would be measured at 1px and stay there.
      await frame.evaluate(() =>
        parent.postMessage({ type: "cp-plan-size", width: 0, height: 0 }, "*"),
      );
      await frames(page, 10);
      assert.deepEqual((await sizes())[key], want[key], `${key} after 0x0`);
      await page.mouse.move(5, 490);
    }
  }));

const ROWS = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} button{margin:20px} .row{height:300px;background:#eef}</style></head><body><button id="add">Add row</button><div id="rows"></div><script>document.getElementById("add").addEventListener("click", () => { const row = document.createElement("div"); row.className = "row"; row.textContent = "Row " + (document.querySelectorAll(".row").length + 1); document.getElementById("rows").appendChild(row); });</script></body></html>`;

test("Chromium: a page its script grew is let go as its grown twin, and a new frame (which a restore cannot grow again) does not shrink the box at the swap (#30016)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    await canvas.mount(twoSized(ROWS, { x: 2400, y: 0 }), AT_30);
    const frame = await canvas.reach("a", 20, 10);
    const before = await canvas.box("a");
    // Pressed by a script: a person's press would keep the page live (#33435).
    await frame.evaluate(() => document.getElementById("add").click());
    await grows(canvas, "a", before.height, 50);
    await saidWith(canvas, "Row 1");
    // Let go for b: its twin is the grown DOM, in the grown box.
    await canvas.point("b");
    const grown = await canvas.letGo("a");
    assert.ok(grown.height > before.height + 50);
    // Back to a: a new frame of its HTML, without the row.
    const watched = await canvas.heights("a");
    await canvas.reach("a");
    await frames(page);
    held(await watched(), grown.height);
  }));

// Static rows, and a script that appends one more on load.
const LOADED_ROWS = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} .row{height:100px;border-bottom:1px solid #ccc} .late{height:200px;background:#efe}</style></head><body><div class="row">Row 1</div><div class="row">Row 2</div><div class="row">Row 3</div><script>window.addEventListener("load", () => { const row = document.createElement("div"); row.className = "row late"; row.textContent = "Appended row"; document.body.appendChild(row); });</script></body></html>`;

// As LOADED_ROWS, but the row comes 600 ms after load.
const LOADED_LATER = LOADED_ROWS.replace(
  'window.addEventListener("load", () => {',
  'window.addEventListener("load", () => setTimeout(() => {',
).replace(
  "document.body.appendChild(row); });",
  "document.body.appendChild(row); }, 600));",
);

for (const [when, html] of [
  ["on load", LOADED_ROWS],
  ["600 ms after load (a fetch's answer)", LOADED_LATER],
])
  test(`Chromium: a design whose script appends a row ${when} is drawn as a twin with that row (baked), and keeps its box when it goes live (#30016)`, () =>
    stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
      // No live frames: only the Baker draws a.
      await canvas.mount(twoSized(html, { x: 2400, y: 0 }, 0), AT_30);
      // Both in one look: its copy has the row while the hidden frame bakes too,
      // and loses it with a bake that fails.
      await until(
        page,
        "a to be at rest with its late row, and no frame",
        ([copy, frame]) =>
          document
            .querySelector(copy)
            ?.shadowRoot?.textContent.includes("Appended row") &&
          !document.querySelector(frame),
        [copyOf("a"), frameOf("a")],
      );
      const baked = await canvas.box("a");
      // One live frame allowed now; the pointer reaches for a.
      await canvas.update(twoSized(html, { x: 2400, y: 0 }));
      const watched = await canvas.heights("a");
      const frame = await canvas.reach("a");
      await until(frame, "its late row, live", () =>
        document.querySelector(".late"),
      );
      await frames(page, 3);
      held(await watched(), baked.height);
    }));

test("Chromium: Tab reaches a twin, which makes its design live and hands the focus to its frame; focus moving from frame to frame is said by the pages (#30016)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    await canvas.mount({
      pool: 2,
      pages: ["a", "b", "c"].map((key, index) => ({
        key,
        title: key,
        html: FORM,
        viewport: { width: 300, height: 300 },
        placement: { x: index * 400, y: 0 },
      })),
    });
    await page.mouse.move(1279, 799);
    // None was reached for, so each is its twin, a tab stop named by its
    // title (#33435). The first one, once all are drawn: the middle one is
    // drawn before it.
    const standIn = await until(page, "three tab stops", () => {
      const stops = document.querySelectorAll(
        '[data-testid="plan-canvas-twin"][role="button"]',
      );
      return stops.length === 3 && stops[0].getAttribute("aria-label");
    });
    const target = await standIn.jsonValue();
    /** Whether the focus is on what `selector` finds. */
    const on = (selector) =>
      page.evaluate(
        (query) => document.activeElement?.matches(query) === true,
        selector,
      );
    // Tab as far as the target's twin, which makes it live and hands the focus
    // on to its frame.
    const stop = `${copyOf(target)}, ${cardOf(target)} iframe`;
    for (let n = 0; n < 12 && !(await on(stop)); n += 1)
      await page.keyboard.press("Tab");
    await canvas.live(target);
    assert.equal(await on(`${cardOf(target)} iframe`), true);
    // From the target's frame, the pointer rests on another page, which makes
    // it live too, and clicks into its input: the window hears no focus or
    // blur, and Chromium's document keeps naming the first frame, so each page
    // says it.
    const other = ["a", "b", "c"].find((key) => key !== target);
    await canvas.reach(other, 60, 36);
    const from = await canvas.heard();
    const { x, y } = await canvas.box(other);
    await page.mouse.click(x + 60, y + 36);
    await canvas.untilSaid(
      `that ${other} has the focus`,
      ({ type, key, focused }, wanted) =>
        type === "focus" && key === wanted && focused === true,
      other,
      from,
    );
    const said = await canvas.said(
      ({ type, key, focused }) => type === "focus" && `${key}:${focused}`,
      null,
      from,
    );
    assert.ok(said.includes(`${target}:false`), said.join(" "));
    assert.equal(said.at(-1), `${other}:true`);
  }));

const CHANGEABLE = `<!doctype html><html><body style="margin:0;font:16px sans-serif"><input id="i" aria-label="Name" style="display:block;margin:12px;width:120px;height:32px"><input id="c" type="checkbox" style="display:block;margin:20px;width:24px;height:24px"><button id="b" style="margin:20px" onclick="n.textContent=+n.textContent+1">Add</button><span id="n">0</span></body></html>`;

for (const [name, engine] of ENGINES)
  test(`${name}: with a mouse, six changed designs stay live; the one let go past six is given back its text and tick each time it is live again, not what its script drew, and that is no new change (#33435, #33634)`, () =>
    stage(engine, { width: 1280, height: 800 }, async (canvas, page) => {
      const keys = ["a", "b", "c", "d", "e", "f", "g"];
      await canvas.mount({
        pool: 2,
        pages: keys.map((key, index) => ({
          key,
          title: key,
          html: CHANGEABLE,
          viewport: { width: 160, height: 220 },
          placement: { x: index * 180, y: 0 },
        })),
      });
      /** What a design last said of being changed. */
      const changed = async (key) =>
        (
          await canvas.said(
            ({ type, key: by, changed: is }, wanted) =>
              type === "changed" && by === wanted && [is],
            key,
          )
        ).at(-1)?.[0];
      const press = async (key, frame, id) => {
        const card = await canvas.box(key);
        const at = await frame.evaluate((query) => {
          const box = document.querySelector(query).getBoundingClientRect();
          return [box.x + box.width / 2, box.y + box.height / 2];
        }, id);
        await page.mouse.click(card.x + at[0], card.y + at[1]);
      };
      const holds = (frame) =>
        frame.evaluate(() => ({
          text: document.getElementById("i").value,
          tick: document.getElementById("c").checked,
          count: document.getElementById("n").textContent,
        }));
      for (const key of keys) {
        const frame = await canvas.reach(key, 148, 208, 5_000);
        for (const id of ["#c", "#b", "#i"]) await press(key, frame, id);
        await page.keyboard.type(`kept ${key}`);
        await canvas.untilSaid(
          `that ${key} is changed`,
          ({ type, key: by, changed: is }, wanted) =>
            type === "changed" && by === wanted && is === true,
          key,
        );
        assert.deepEqual(await holds(frame), {
          text: `kept ${key}`,
          tick: true,
          count: "1",
        });
        if (key === "f")
          assert.deepEqual(await canvas.framed(), keys.slice(0, 6));
      }
      await canvas.letGo("a");
      assert.deepEqual(await canvas.framed(), keys.slice(1));
      // Twice: what was given back is itself given back.
      for (const round of ["once", "twice"]) {
        const frame = await canvas.reach("a", 148, 208, 5_000);
        await until(
          frame,
          `its text and its tick, given back ${round}`,
          () =>
            document.getElementById("i").value === "kept a" &&
            document.getElementById("c").checked,
          null,
          5_000,
        );
        assert.deepEqual(
          await holds(frame),
          { text: "kept a", tick: true, count: "0" },
          round,
        );
        assert.equal(await changed("a"), false, round);
        // The one let go for it, live again, is one more than six.
        const now = await canvas.framed();
        assert.equal(now.length, 6, round);
        const away = keys.find((key) => !now.includes(key));
        await press(away, await canvas.reach(away, 148, 208, 5_000), "#c");
        await canvas.letGo("a", 5_000);
      }
    }));

const PLAIN = `<!doctype html><html><body style="margin:0;font:16px sans-serif">Nothing here takes the focus</body></html>`;

/** Keeps from the canvas all that the pages say. */
const deaf = () =>
  window.addEventListener(
    "message",
    (event) => event.stopImmediatePropagation(),
    true,
  );
for (const [name, engine] of ENGINES)
  for (const [kind, html, init] of [
    ["a field", FORM],
    ["nothing to focus", PLAIN],
    ["a page that says nothing", PLAIN, deaf],
  ])
    test(`${name}: a design with ${kind}, reached with Tab, keeps its box's focus ring once it is live, until the focus moves on; a press shows none (#33435)`, () =>
      stage(
        engine,
        { width: 1280, height: 800, init },
        async (canvas, page) => {
          const config = {
            pool: 1,
            pages: [
              {
                key: "a",
                title: "A",
                html,
                viewport: { width: 300, height: 300 },
              },
            ],
          };
          const twin = '[data-testid="plan-canvas-twin"][role="button"]';
          /** Where the focus is, once it has been drawn, and whether the box
           *  draws its ring. */
          const at = async () => {
            await frames(page);
            return page.evaluate(
              ([card, stop]) => {
                const box = document.querySelector(card);
                const active = document.activeElement;
                return {
                  frame: active === box.querySelector("iframe"),
                  twin: active.matches(stop),
                  out: !box.contains(active),
                  ring: getComputedStyle(box).outlineStyle === "solid",
                };
              },
              [cardOf("a"), twin],
            );
          };
          const noRing = (when) =>
            until(
              page,
              `no ring ${when}`,
              (card) =>
                getComputedStyle(document.querySelector(card)).outlineStyle ===
                "none",
              cardOf("a"),
              2_000,
            );
          await canvas.mount(config);
          await page.mouse.move(1279, 799);
          await seen(page, twin);
          for (let n = 0; n < 12 && !(await at()).frame; n += 1) {
            await page.keyboard.press("Tab");
            if (
              await page.evaluate(
                (query) => document.activeElement.matches(query),
                twin,
              )
            )
              await canvas.live("a");
          }
          const frame = await canvas.live("a");
          assert.equal(
            await frame.evaluate(
              () => document.activeElement === document.body,
            ),
            true,
            "nothing in the design has the focus yet",
          );
          const now = await at();
          assert.deepEqual([now.frame, now.ring], [true, true]);
          if (kind === "a field") {
            await page.keyboard.press("Tab");
            await until(
              frame,
              "the focus in the field",
              () => document.activeElement.id === "i",
            );
            await noRing("with the focus in the field");
          }
          // Back out: past the box itself, a tab stop with the same ring.
          for (let n = 0; n < 4; n += 1) {
            await page.keyboard.press("Shift+Tab");
            if ((await at()).out) break;
          }
          await noRing("with the focus gone");
          // By a press on the design: no ring.
          await canvas.mount(config);
          await seen(page, twin);
          const box = await canvas.box("a");
          await page.mouse.click(box.x + 60, box.y + box.height - 40);
          await canvas.live("a");
          assert.equal((await at()).ring, false);
        },
      ));

/** A phone, by touch. (WebKit's mobile emulation lays the page out wider.) */
const PHONE = { width: 390, height: 844, hasTouch: true };
const phone = (engine) => ({ ...PHONE, isMobile: engine === chromium });

// As ROWS, but the row comes a moment after the click (a fetch's answer).
const ROWS_LATER = ROWS.replace(
  'document.getElementById("add").addEventListener("click", () => {',
  'document.getElementById("add").addEventListener("click", () => setTimeout(() => {',
).replace("appendChild(row); });", "appendChild(row); }, 150));");

test("Chromium touch: a page its script grew, promoted again by a tap on its twin, keeps its box through the replayed tap and the swap (#30016)", () =>
  stage(chromium, phone(chromium), async (canvas, page) => {
    await canvas.mount({
      touch: true,
      budget: 1,
      pages: [
        { key: "a", title: "A", html: ROWS_LATER, placement: { x: 0, y: 0 } },
        {
          key: "b",
          title: "B",
          html: TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 600 },
        },
      ],
    });
    // A tap on a's "Add row" (live or its twin): a is live with one row.
    await canvas.tap("a", 40, 30);
    await canvas.live("a", 10_000);
    await saidWith(canvas, 'class="row"');
    // A tap on b lets a go: its twin is the grown DOM, in the grown box.
    await canvas.tap("b", 100, 50, copyOf("b"));
    await canvas.letGo("a", 10_000);
    const { height } = await canvas.box("a");
    const watched = await canvas.heights("a");
    // A tap on the twin's "Add row": a new frame of a's HTML (no row), whose
    // replayed tap adds the one row again.
    await canvas.tap("a", 40, 30);
    const frame = await canvas.live("a", 10_000);
    await until(
      frame,
      "the one row",
      () => document.querySelectorAll(".row").length === 1,
    );
    await frames(page, 3);
    held(await watched(), height);
  }));

test("Chromium touch: a tap on a twin promotes it and is made again in its frame; a frame let go keeps its DOM as its twin (#30016)", () =>
  stage(chromium, phone(chromium), async (canvas, page) => {
    await canvas.mount({
      touch: true,
      // One frame at a time: the first page in the pool is live whatever it
      // costs, and no second one fits.
      budget: 1,
      pages: ["a", "b"].map((key, n) => ({
        key,
        title: key.toUpperCase(),
        html: TOGGLE,
        viewport: { width: 300, height: 300 },
        placement: { x: 0, y: n * 500 },
      })),
    });
    // "a" is in view and live; "b" is a twin.
    await seen(page, copyOf("b"));
    await canvas.live("a");
    assert.ok((await count(page, "iframe")) <= 2);
    // The button sits 20–80 px down, 20–220 px across, in the page.
    await canvas.tap("b", 100, 50, copyOf("b"));
    await canvas.live("b", 10_000);
    assert.equal(await count(page, '[data-testid="plan-canvas-loading"]'), 0);
    // Only b's frame is live, and its tap was made. The tapped button draws no
    // focus ring, as a direct tap on a live design draws none (focus given from
    // script would draw one).
    const inFrames = await Promise.all(
      page
        .frames()
        .filter((frame) => frame !== page.mainFrame())
        .map((frame) =>
          frame
            .evaluate(() => [
              document.getElementById("s")?.textContent,
              document.querySelector(":focus-visible")?.tagName ?? "no ring",
            ])
            .catch(() => []),
        ),
    );
    assert.deepEqual(
      inFrames.filter(([state]) => state),
      [["On", "no ring"]],
    );
    // A tap on "a" (a newer reach) promotes it; "b" is let go and drawn from
    // the DOM its frame last said, the button's effect kept.
    await canvas.tap("a", 150, 250, copyOf("a"));
    await canvas.live("a", 10_000);
    await until(
      page,
      "b at rest, one frame left",
      (copy) =>
        document.querySelectorAll("iframe").length === 1 &&
        document.querySelector(copy)?.style.visibility !== "hidden",
      copyOf("b"),
      10_000,
    );
    assert.equal(
      await canvas.copy(
        "b",
        (shadow) => shadow.querySelector("#s")?.textContent,
      ),
      "On",
    );
  }));

/** Six 300 × 300 designs, two in a row, `b` the one with `html`. */
const six = (html, keys = ["a", "c", "d", "e", "f", "b"]) =>
  keys.map((key, index) => ({
    key,
    title: key.toUpperCase(),
    html: key === "b" ? html : TOGGLE,
    viewport: { width: 300, height: 300 },
    placement: { x: (index % 2) * 360, y: Math.floor(index / 2) * 360 },
  }));
/** Waits until `#id` in `frame` has the focus, as a person's tap gives it. */
const focusIn = (frame, id) =>
  until(
    frame,
    `the focus in #${id}`,
    (want) => document.activeElement?.id === want && document.hasFocus(),
    id,
    5_000,
  );
/** Waits until the field `#id` in `frame` holds `value`. */
const filled = (frame, value, id = "i") =>
  until(
    frame,
    `#${id} to hold "${value}"`,
    ([field, want]) => document.getElementById(field).value === want,
    [id, value],
    5_000,
  );
const valueIn = (frame, id = "i") =>
  frame.evaluate((field) => document.getElementById(field).value, id);

for (const [name, engine] of ENGINES)
  test(`${name} touch at 40%, default budgets: a first tap on a twin's text field makes its design live with no loading or box change; ${name === "Chromium" ? "the field is focused and takes typing" : "WebKit refuses focus in a frame the tap never reached, so the twin's own field takes the typing for it (the proxy, #30096)"} (#30016)`, () =>
    stage(engine, phone(engine), async (canvas, page) => {
      await canvas.mount(
        { touch: true, pages: six(FORM) },
        { scale: 0.4, x: 10, y: 10 },
      );
      await seen(page, copyOf("b"));
      // Settled, with "b" drawn as a twin, not live.
      await until(
        page,
        "another to be live, and b at rest",
        ([live, frame]) =>
          document.querySelector(live) && !document.querySelector(frame),
        [LIVE, 'iframe[title="b"]'],
        10_000,
      );
      const before = await canvas.box("b");
      // The field sits 20–52 px down, 20–220 px across, in the page.
      await canvas.tap("b", 100 * 0.4, 36 * 0.4, copyOf("b"));
      const frame = await canvas.live("b", 10_000);
      assert.equal(await count(page, '[data-testid="plan-canvas-loading"]'), 0);
      sameBox(await canvas.box("b"), before, "live");
      // In WebKit a sandboxed frame takes focus from script only once the
      // person has touched it, and this tap landed on the twin: the twin's
      // own field has the focus (#30096), and what is typed reaches the
      // frame's field. No second tap.
      if (name === "Chromium") await focusIn(frame, "i");
      await page.keyboard.type("Ada");
      await filled(frame, "Ada");
    }));

const TALL = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} header{height:56px;background:#1e40af;color:#fff} section{height:200px;border-bottom:1px solid #ccc;box-sizing:border-box}</style></head><body><header>Tall</header>${Array.from(
  { length: 12 },
  (_, n) => `<section id="s${n}">Section ${n}</section>`,
).join("")}</body></html>`;

const SHORT = `<!doctype html><html><head><style>body{margin:0;font:15px/1.4 Arial,sans-serif;background:#f1f5f9} header{height:56px;background:#1e40af;color:#fff} button{margin:16px;padding:14px 22px;font-size:18px} input{display:block;margin:16px;font-size:18px;padding:10px}</style></head><body><header>Short</header><button id="go">Go</button><input id="nm" placeholder="Your name"><p>State A</p></body></html>`;

/** A live "a", and "t" beside it, with a budget no tall page fits: its frame is
 *  clipped to the part tapped. */
const clipped = (html) => ({
  touch: true,
  budget: 1,
  pages: [
    ["a", TOGGLE, 300, 0],
    ["t", html, 844, 440],
  ].map(([key, html, height, x]) => ({
    key,
    title: key.toUpperCase(),
    html,
    viewport: { width: 390, height },
    placement: { x, y: 0 },
  })),
});
for (const [kind, html, target, into = 10] of [
  ["a tall page", TALL, "s1"],
  [
    "a tall page that scrolls smoothly",
    TALL.replace("<style>", "<style>html{scroll-behavior:smooth}"),
    "s1",
  ],
  [
    "a tall page that snaps its scroll",
    TALL.replace(
      "<style>",
      "<style>html{scroll-snap-type:y mandatory} header,section{scroll-snap-align:start}",
    ),
    "s1",
  ],
  [
    "a tall page that snaps its scroll, tapped lower",
    TALL.replace(
      "<style>",
      "<style>html{scroll-snap-type:y mandatory} header,section{scroll-snap-align:start}",
    ),
    "s2",
    // The clip's top (the point tapped, less half the clip) falls just
    // before section 2's end, so the page snaps past it, to section 3.
    90,
  ],
  ["a short page", SHORT, "nm"],
])
  test(`Chromium touch at 40%: ${kind}'s clipped frame, made live by a tap on its twin, draws its page where the twin drew it (#30016)`, () =>
    stage(chromium, phone(chromium), async (canvas, page) => {
      await canvas.mount(clipped(html), { scale: 0.4, x: 10, y: 10 });
      // A tap on "a" makes it the one live page; "t" is a twin.
      await canvas.tap("a", 20, -10);
      await canvas.live("a", 10_000);
      await canvas.letGo("t", 10_000);
      await seen(page, copyOf("t"));
      const topOf = (query) =>
        canvas.copy(
          "t",
          (shadow, selector) => {
            const { x, y } = shadow
              .querySelector(selector)
              .getBoundingClientRect();
            return { x, y };
          },
          query,
        );
      const twin = await topOf(`#${target}`);
      // The twin's own header: outside the clip, it stays drawn where it was.
      const header = await topOf("header");
      const from = await canvas.heard();
      const before = await canvas.box("t");
      const copy = await page.locator(copyOf("t")).boundingBox();
      // A tap on the target, down the page.
      await page.touchscreen.tap(copy.x + 100 * 0.4, twin.y + into * 0.4);
      const frame = await canvas.live("t", 10_000);
      await until(
        frame,
        `#${target}`,
        (id) => document.getElementById(id),
        target,
        5_000,
      );
      // Measured once the page's scroll has stopped (a smooth scroll moves
      // over several frames).
      const inner = await frame.evaluate(async (id) => {
        for (let last = -1, same = 0; same < 20; last = window.scrollY) {
          same = window.scrollY === last ? same + 1 : 0;
          await new Promise((done) => requestAnimationFrame(done));
        }
        const { x, y } = document.getElementById(id).getBoundingClientRect();
        return { x, y, width: document.documentElement.clientWidth };
      }, target);
      const rect = await canvas.boxOf('iframe[title="t"]');
      const ratio = rect.width / inner.width;
      near(rect.x + inner.x * ratio, twin.x, 1, `${target}'s x, live`);
      near(rect.y + inner.y * ratio, twin.y, 1, `${target}'s y, live`);
      sameBox(await canvas.box("t"), before, "live");
      // Once the frame has said its settled DOM, the twin around the clip is
      // drawn as before: the clip's scroll is not the page's.
      await canvas.untilSaid(
        "its settled DOM",
        ({ type, settled }) => type === "dom-snapshot" && settled === true,
        null,
        from,
        5_000,
      );
      await frames(page);
      near((await topOf("header")).y, header.y, 0.5, "the twin's header");
    }));

/** A field whose page script counts what was typed into it. */
const COUNTER = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:200px;height:32px;font:16px sans-serif;caret-color:transparent;outline:none} p{margin:20px}</style></head><body><input id="i" aria-label="Name"><p id="count">0</p><p id="s">Elsewhere</p><script>var i=document.getElementById("i");i.addEventListener("input",function(){document.getElementById("count").textContent=String(i.value.length);});</script></body></html>`;
test("Chromium touch: a DOM said while the bridge's focus-ring repaint is on never carries the body's temporary will-change into the twin (#30019)", () =>
  stage(chromium, phone(chromium), async (canvas) => {
    await canvas.mount({
      touch: true,
      budget: 1,
      pages: [
        {
          key: "c",
          title: "C",
          html: COUNTER,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 0 },
        },
      ],
    });
    await canvas.tap("c", -20, -20);
    const frame = await canvas.live("c", 10_000);
    // Frames held, so the repaint stays on once it starts: the second
    // nudge, after the ring's animation, is a timer.
    await frame.evaluate(() => {
      window.requestAnimationFrame = () => 0;
      // A focus leaving the field (a frame not yet touched takes no focus
      // from a script, so the event itself).
      document
        .getElementById("i")
        .dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    // (Polled by interval: the frame's animation frames are held.)
    await frame
      .waitForFunction(
        () => document.body.style.getPropertyValue("will-change") === "opacity",
        null,
        { timeout: 5_000, polling: 20 },
      )
      .catch((error) => {
        throw new Error("the repaint of the ring never began", {
          cause: error,
        });
      });
    // A change the twin should show, said while the body is a layer.
    await frame.evaluate(() => {
      document.getElementById("count").textContent = "said";
    });
    const said = await canvas.untilSaid(
      "the change",
      ({ type, html }) =>
        type === "dom-snapshot" && html.includes(">said<") && html,
      null,
      0,
      5_000,
    );
    const html = await said.jsonValue();
    assert.doesNotMatch(html, /will-change/);
    assert.match(html, /<body>/);
  }));

/** Two designs far apart in a column, seen at 40%. */
const APART = {
  touch: true,
  pages: [
    ["a", TOGGLE, 0],
    ["b", COUNTER, 3700],
  ].map(([key, html, y]) => ({
    key,
    title: key.toUpperCase(),
    html,
    viewport: { width: 300, height: 300 },
    placement: { x: 0, y },
  })),
};
/** Asks for a view of them, `y` screen px down; it is drawn a frame later. */
const panTo = (page, y) =>
  page.evaluate(
    (to) =>
      window.__view.update(() => ({ fit: false, scale: 0.4, x: 10, y: to })),
    y,
  );

// WebKit only: Chromium draws ahead of the screen by more than the canvas
// keeps mounted, so a mounted twin is never skipped there.
test("WebKit touch: a twin just panned into view from where it was not drawn (content-visibility) takes the first tap on its field at once, and typing reaches the frame (#30019)", () =>
  stage(webkit, PHONE, async (canvas, page) => {
    // a tapped first: the last-tapped page holds the one live frame, so b
    // goes live from the tap on its twin, not from coming into view.
    await canvas.mount(APART, { scale: 0.4, x: 10, y: 10 });
    await canvas.tap("a", -10, -10);
    await canvas.live("a", 10_000);
    // b mounted, its box's top about 360 screen px under the screen's
    // bottom, and its content not drawn.
    await panTo(page, -280);
    await canvas.untilCopy(
      "b",
      "its field, not drawn",
      (shadow) =>
        shadow
          .querySelector("#i")
          ?.checkVisibility({ contentVisibilityAuto: true }) === false,
      null,
      10_000,
    );
    // Panned into view and tapped at once: as soon as the canvas has laid
    // b out there (polled by message, so before its next frame is drawn),
    // on its field, 100 × 36 page px into its box.
    const from = (await canvas.box("b")).y;
    await panTo(page, -980);
    const at = await page.evaluate(
      async ([card, was]) => {
        for (let n = 0; n < 500; n += 1) {
          const box = document.querySelector(card).getBoundingClientRect();
          if (Math.abs(box.y - was) > 1)
            return [box.x + 100 * 0.4, box.y + 36 * 0.4];
          // One macrotask turn (a message, no timer).
          await new Promise((done) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => done();
            channel.port2.postMessage(0);
          });
        }
        return null;
      },
      [cardOf("b"), from],
    );
    assert.ok(at, "b moved into view");
    await page.touchscreen.tap(...at);
    const frame = await canvas.live("b", 10_000);
    await page.keyboard.type("Ada");
    await filled(frame, "Ada");
    assert.equal(await frame.textContent("#count"), "3");
  }));

// On a touch screen the canvas pans by its scroll, and a view sets that scroll
// with `scrollTo`, whose scroll event comes a frame later. A view queued before
// that event came, but committed after it, was put back by it: the page stayed
// where the first view had left it. Chromium shows it as well as WebKit; here
// the second view is queued from the event's own capture, before the canvas
// hears it, so it is the one order the race takes, not a matter of timing.
test("Chromium touch: a view queued before the scroll event of the previous view's own scroll is drawn, and that event does not put it back", () =>
  stage(chromium, PHONE, async (canvas, page) => {
    await canvas.mount(APART, { scale: 0.4, x: 10, y: 10 });
    assert.ok((await canvas.box("b")).y > 844, "b starts below the screen");
    // The first scroll that moves the canvas queues the view that shows b.
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="plan-canvas"]');
      const from = canvas.scrollTop;
      const queue = () => {
        if (canvas.scrollTop === from) return;
        canvas.removeEventListener("scroll", queue, true);
        window.__view.update(() => ({
          fit: false,
          scale: 0.4,
          x: 10,
          y: -980,
        }));
      };
      canvas.addEventListener("scroll", queue, true);
    });
    await panTo(page, -280);
    const onScreen = (when) =>
      until(
        page,
        `b on the screen, ${when}`,
        (card) =>
          document.querySelector(card).getBoundingClientRect().y <
          window.innerHeight,
        cardOf("b"),
        5_000,
      );
    await onScreen("drawn");
    // And it stays: the scroll's own settling, 150 ms on, does not take the
    // canvas back to the first view.
    await seen(page, '[data-testid="plan-canvas"][data-settled="true"]');
    await onScreen("settled");
  }));

for (const [name, engine] of ENGINES)
  test(`${name} touch: a tall page made live into a clipped frame at 40%, then zoomed past the clip and let go, shows its own scroll throughout (#30016)`, () =>
    stage(engine, phone(engine), async (canvas, page) => {
      await canvas.mount(clipped(TALL), { scale: 0.4, x: 10, y: 10 });
      // Tapped near its right edge: zoomed in, "a" starts off the screen's left.
      const restT = async (scale) => {
        await canvas.tap("a", -20, 290 * scale);
        await canvas.letGo("t", 10_000);
        await seen(page, copyOf("t"));
        const top = await header();
        await canvas.live("a", 10_000);
        return top;
      };
      /** The twin's header, from its page box's top. */
      const header = async () =>
        (await canvas.copy(
          "t",
          (shadow) =>
            shadow.querySelector("header").getBoundingClientRect().top,
        )) - (await canvas.box("t")).y;
      near(await restT(0.4), 0, 0.5, "the twin starts at its top");
      // A tap down "t" makes it live into a frame clipped to that part.
      await canvas.tap("t", -20, 500 * 0.4);
      const frame = await canvas.live("t", 10_000);
      await until(
        frame,
        "the clip to be scrolled",
        () => window.scrollY > 0,
        null,
        5_000,
      );
      // Zoomed past the clip, the frame is whole: its page is scrolled back,
      // at once, to where it was before it went live, and drawn on the box.
      await canvas.view({ scale: 0.6, x: -120, y: 10 });
      await until(
        frame,
        "the whole page back at its top",
        () => window.scrollY === 0,
        null,
        5_000,
      );
      near(
        (await canvas.boxOf('iframe[title="t"]')).y,
        (await canvas.box("t")).y,
        0.5,
        "the whole frame on its box",
      );
      // Let go, its twin is drawn from its own scroll: the header at its top.
      near(await restT(0.6), 0, 0.5, "the twin let go starts at its top");
    }));

const DESIGN = `<!doctype html><html><head><style>
body { margin: 0; font: 16px/1.4 Arial, sans-serif; background: rgb(15, 23, 42); color: rgb(226, 232, 240); }
header { height: 56px; display: flex; align-items: center; padding: 0 24px; background: rgb(30, 41, 59); }
.card { margin: 24px; padding: 20px; border-radius: 12px; background: rgb(51, 65, 85); }
.btn { display: inline-block; padding: 10px 18px; border-radius: 8px; background: rgb(59, 130, 246); color: white; }
@media (max-width: 600px) { .card { margin: 12px; } }
/* Tailwind's \`ring-1\`, whose width adds a registered length's bare zero (#33435). */
@property --offset { syntax: "<length>"; inherits: false; initial-value: 0; }
.ring { --ring: inset 0 0 0 calc(3px + var(--offset)) rgb(248, 113, 113); box-shadow: var(--ring); }
</style></head><body><header>Team Billing</header><div class="card"><p>Seats: 18 · $720/mo</p><span class="btn ring">Save changes</span></div></body></html>`;

/** Writes a picture where a person looking at the pictures asks for them. */
const keep = (file, png) =>
  writeFileSync(join(process.env.TWIN_QA_DIR || scratch, file), png);
for (const [name, engine] of ENGINES)
  for (const [width, height] of [
    [1280, 800],
    // iOS Safari is the touch target: WebKit draws the same pair too.
    [390, 844],
  ])
    test(`${name} ${width} × ${height}: a twin and its live frame draw the same pixels, with no badge, border or shift (#30016)`, (t) =>
      stage(engine, { width: 1280, height: 900 }, async (canvas, page) => {
        const design = {
          key: "d",
          title: "Design",
          html: DESIGN,
          viewport: { width, height },
          placement: { x: 0, y: 0 },
        };
        const shot = async (pinnedLive) => {
          await canvas.mount({
            pool: pinnedLive ? 6 : 0,
            pages: [{ ...design, pinnedLive }],
          });
          await page.mouse.move(1279, 899);
          if (pinnedLive) await canvas.live("d");
          else await canvas.rested("d");
          // Its fonts loaded and two frames drawn since.
          await page.evaluate(() => document.fonts.ready.then(() => {}));
          await frames(page);
          // In Chromium the canvas draws its scale ×1.0001 for two frames once
          // its view has been still for 150 ms, and again once a page has its
          // size, to resend a frame's transform: a box read in either window is
          // 0.01% large, and `data-settled` is true between the two. The box is
          // read in the page, at the moment the canvas is settled and the box
          // is its design's own size.
          const rect = await until(
            page,
            "its design's own size, settled",
            ([card, size]) => {
              const box = document.querySelector(card)?.getBoundingClientRect();
              return (
                document.querySelector(
                  '[data-testid="plan-canvas"][data-settled="true"]',
                ) &&
                box?.width === size.width &&
                box?.height === size.height && {
                  x: box.x,
                  y: box.y,
                  width: box.width,
                  height: box.height,
                }
              );
            },
            [cardOf("d"), design.viewport],
            // A box that never is its design's size is a shift, not a wait:
            // the read below then says by how much.
            5_000,
          ).then(
            (handle) => handle.jsonValue(),
            () => canvas.box("d"),
          );
          // What is drawn: the live shot is its frame, the twin's paint
          // hidden under it; the twin shot is the twin, with no frame at all.
          assert.deepEqual(
            await page.evaluate(
              (copy) => ({
                frames: document.querySelectorAll("iframe").length,
                twinHidden:
                  document.querySelector(copy)?.style.visibility === "hidden",
              }),
              copyOf("d"),
            ),
            { frames: pinnedLive ? 1 : 0, twinHidden: pinnedLive },
          );
          return {
            rect,
            // A thin outline is far under the pixels allowed to differ below.
            ring: pinnedLive
              ? await (
                  await canvas.frame("d")
                ).$eval(".ring", (ring) => getComputedStyle(ring).boxShadow)
              : (await twinStyle(canvas, "d", ".ring", ["box-shadow"]))[
                  "box-shadow"
                ],
            png: await page.screenshot({
              clip: {
                x: rect.x,
                y: rect.y,
                width: Math.min(rect.width, 1200),
                height: Math.min(rect.height, 820),
              },
            }),
          };
        };
        const twin = await shot(false);
        const live = await shot(true);
        assert.deepEqual(twin.rect, live.rect, "no layout shift");
        assert.match(live.ring, /3px inset$/);
        assert.equal(twin.ring, live.ring);
        const differ = await pixelDifference(page, twin.png, live.png);
        const strict = await pixelDifference(page, twin.png, live.png, 0);
        t.diagnostic(
          `${(differ * 100).toFixed(3)}% of pixels differ by more than 40/255; ${(strict * 100).toFixed(3)}% differ at all`,
        );
        assert.ok(
          differ < 0.01,
          `${(differ * 100).toFixed(2)}% of pixels differ`,
        );
        const file = `${name.toLowerCase()}-${width}x${height}.png`;
        keep(`twin-${file}`, twin.png);
        keep(`live-${file}`, live.png);
      }));

// ---- A live frame covers its box (#30324) ----------------------------------
// The hosts style every scrollbar 8px wide with a clear track, and WebKit
// gives a frame's root that style when the page sets none. A page a hair
// wider than its box (as the hosts' pages often are) scrolled sideways, so
// on a touch screen, where the root kept its scrollbar, 8px went to a bar on
// the right and the bottom: the page laid out 8px narrower than its twin and
// the frame's paper showed through the track, an L-shaped strip at the swap.

/** The hosts' scrollbar (Terminal's: a clear track). */
const HOST_SCROLLBAR =
  "::-webkit-scrollbar{width:8px;height:8px}" +
  "::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}" +
  "::-webkit-scrollbar-thumb{background:rgb(136,136,136);border-radius:4px}";

/** Three designs 4px wider than their box: plain (white paper), styled dark,
 *  and dark by meta (the box's paper, `planPagePaper`). */
const EDGE_PAGES = [
  ["plain", "", ""],
  ["styled", "", "background:rgb(15,23,42);color:rgb(226,232,240);"],
  ["meta", '<meta name="color-scheme" content="dark">', ""],
].map(([key, head, body]) => ({
  key,
  title: key,
  html: `<!doctype html><html><head>${head}</head><body style="margin:0;${body}"><div style="width:244px;padding:12px;box-sizing:border-box">Words</div></body></html>`,
  viewport: { width: 240, height: 160 },
}));

/**
 * In page: for each strip ([x, y, width, height] in CSS px), the share of
 * its pixels that differ by more than 40/255 between shots `a` and `b`, and
 * how many of `b`'s are magenta.
 */
const stripsCompared = (page, a, b, strips, ratio) =>
  page.evaluate(
    async ([one, two, list, r]) => {
      const read = async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        return context;
      };
      const [x, y] = await Promise.all([read(one), read(two)]);
      return list.map(([left, top, width, height]) => {
        const box = [left * r, top * r, width * r, height * r].map(Math.round);
        const p = x.getImageData(...box).data;
        const q = y.getImageData(...box).data;
        let differ = 0;
        let magenta = 0;
        for (let i = 0; i < p.length; i += 4) {
          if (
            Math.abs(p[i] - q[i]) > 40 ||
            Math.abs(p[i + 1] - q[i + 1]) > 40 ||
            Math.abs(p[i + 2] - q[i + 2]) > 40
          )
            differ += 1;
          if (q[i] > 200 && q[i + 1] < 80 && q[i + 2] > 200) magenta += 1;
        }
        return { differ: differ / (p.length / 4), magenta };
      });
    },
    [a.toString("base64"), b.toString("base64"), strips, ratio],
  );

for (const [name, engine, width, height, hasTouch] of [
  ["WebKit", webkit, 390, 844, true],
  ["WebKit", webkit, 844, 390, true],
  ["WebKit", webkit, 1280, 800, false],
  ["Chromium", chromium, 390, 844, true],
  ["Chromium", chromium, 1280, 800, false],
]) {
  // In a row where the screen is wide, else in a column.
  const row = width > height;
  const pages = EDGE_PAGES.map((page, n) => ({
    ...page,
    placement: row ? { x: n * 270, y: 0 } : { x: 0, y: n * 200 },
    pinnedLive: true,
  }));
  // A touch screen keeps two frames live (`PLAN_TOUCH_LIVE_POOL`).
  const groups = hasTouch ? [pages.slice(0, 2), pages.slice(2)] : [pages];
  for (const group of groups)
    test(`${name} ${width} × ${height}${hasTouch ? ` touch, ${group.map(({ key }) => key).join(" and ")}` : ""}: a live frame covers its box at every zoom, its page takes the whole frame (no scrollbar), and its right and bottom edges draw what its twin does on a light, a dark and a magenta box (#30324)`, () =>
      twoAtATime(["light", "dark", "magenta"], (host) =>
        stage(
          engine,
          {
            width,
            height,
            deviceScaleFactor: 2,
            hasTouch,
            colorScheme: host === "dark" ? "dark" : "light",
          },
          async (canvas, page) => {
            const theme = async () => {
              await schemeHost(page, host);
              await page.addStyleTag({
                content:
                  HOST_SCROLLBAR +
                  (host === "magenta"
                    ? ".cpc-canvas { --cpc-background: rgb(255, 0, 255); }"
                    : ""),
              });
            };
            /** The twin under each frame drawn in its place, or no more. */
            const underneath = (shown) =>
              page.evaluate((twins) => {
                for (const frame of document.querySelectorAll("iframe"))
                  frame.style.visibility = twins ? "hidden" : "";
                for (const twin of document.querySelectorAll(
                  '[data-testid="plan-canvas-twin"]',
                )) {
                  if (twins) twin.dataset.edgeWas = twin.style.visibility;
                  twin.style.visibility = twins
                    ? "visible"
                    : twin.dataset.edgeWas;
                }
              }, shown);
            await canvas.mount(
              { touch: hasTouch, pool: 6, paper: "page", pages: group },
              { theme },
            );
            // The Plans overview's low zoom, a fractional one, 50% and 100%.
            for (const scale of [0.2884, 0.37, 0.5, 1]) {
              const where = `${host} at ${scale}`;
              await canvas.view({ scale, x: 0, y: 0 });
              await counted(page, LIVE, group.length, 8000).catch((error) => {
                throw new Error(`${where}: ${error.message}`, { cause: error });
              });
              await frames(page);
              const strips = [];
              let [across, down] = [0, 0];
              await Promise.all(
                group.map(async ({ key }) => {
                  const frame = await canvas.frame(key);
                  // Its page's viewport is the whole frame: no bar takes its
                  // edge.
                  assert.deepEqual(
                    await frame.evaluate(() => ({
                      right:
                        window.innerWidth -
                        document.documentElement.clientWidth,
                      bottom:
                        window.innerHeight -
                        document.documentElement.clientHeight,
                    })),
                    { right: 0, bottom: 0 },
                    `${where}: ${key}'s page takes its whole frame`,
                  );
                }),
              );
              for (const { key } of group) {
                const [box, frame] = await page.evaluate(
                  (both) =>
                    both.map((query) => {
                      const { left, top, right, bottom } = document
                        .querySelector(query)
                        .getBoundingClientRect();
                      return [left, top, right, bottom];
                    }),
                  [cardOf(key), `iframe[title="${key}"]`],
                );
                assert.ok(
                  frame[0] <= box[0] + 0.01 &&
                    frame[1] <= box[1] + 0.01 &&
                    frame[2] >= box[2] - 0.01 &&
                    frame[3] >= box[3] - 0.01,
                  `${where}: ${key}'s frame ${JSON.stringify(frame)} covers its box ${JSON.stringify(box)}`,
                );
                // Its right and bottom 4px, just inside the box, in view.
                const r = Math.min(Math.floor(box[2]), width);
                const b = Math.min(Math.floor(box[3]), height);
                const l = Math.max(Math.ceil(box[0]), 0);
                const t = Math.max(Math.ceil(box[1]), 0);
                if (r - l > 8 && b - t > 8)
                  strips.push(
                    { key, edge: "right", at: [r - 4, t, 4, b - t] },
                    { key, edge: "bottom", at: [l, b - 4, r - l, 4] },
                  );
                across = Math.max(across, r);
                down = Math.max(down, b);
              }
              assert.ok(strips.length >= 2, `${where}: a page is in view`);
              // As far as the designs go: nothing past them is compared.
              const clip = { x: 0, y: 0, width: across, height: down };
              const live = await page.screenshot({ clip });
              await underneath(true);
              // #30586: each twin done fading in over its placeholder.
              await gone(page, "[data-fade-in]");
              await frames(page);
              const twin = await page.screenshot({ clip });
              await underneath(false);
              if (process.env.TWIN_QA_DIR) {
                const file = `edge-${name}-${width}x${height}-${host}-${group.map((g) => g.key).join("+")}-${scale}`;
                keep(`${file}-live.png`, live);
                keep(`${file}-twin.png`, twin);
                keep(`${file}.json`, JSON.stringify(strips));
              }
              const compared = await stripsCompared(
                page,
                twin,
                live,
                strips.map((strip) => strip.at),
                2,
              );
              strips.forEach(({ key, edge, at }, n) => {
                const { differ, magenta } = compared[n];
                assert.ok(
                  differ < 0.01,
                  `${where}: ${key}'s ${edge} edge: ${(differ * 100).toFixed(1)}% of its pixels differ from its twin's`,
                );
                assert.equal(
                  magenta,
                  0,
                  `${where}: ${key}'s ${edge} edge shows the box ${JSON.stringify(at)}`,
                );
              });
            }
          },
        ),
      ));
}

// ---- The proxy field (#30096) ---------------------------------------------
// In WebKit a first tap on a twin's text field focuses the twin's own copy of
// it inside the tap (the keyboard opens), and the person types there, over
// the live frame's field, which takes each value as typing.

/** A card number its page script groups in fours as it is typed. */
const CARD = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:240px;height:32px;font:16px monospace}</style></head><body><input id="i" aria-label="Card" value="hello world"><script>var i=document.getElementById("i");i.addEventListener("input",function(){if(!/^[\\d ]*$/.test(i.value))return;var d=i.value.replace(/\\D/g,"");i.value=(d.match(/.{1,4}/g)||[]).join(" ");});</script></body></html>`;

/** An editor that writes its own DOM: it cancels beforeinput. */
const RICH = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} #ed{margin:20px;width:220px;height:60px;border:1px solid #888}</style></head><body><div id="ed" contenteditable="true">Rich</div><script>document.getElementById("ed").addEventListener("beforeinput",function(e){e.preventDefault();if(e.data)this.textContent+=e.data;});</script></body></html>`;

/** The browser's own focus ring, a search group whose ring and label come
 *  from `:focus-within` on its wrapper, a live counter right under it, and
 *  a last field (#30096 review). */
const RINGS = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;width:200px;height:32px;font:16px sans-serif} #i,#z{margin:20px} .group{margin:20px;width:220px;padding:4px;border:1px solid #ccc;border-radius:8px} .group:focus-within{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.4)} .group input{border:0;outline:none;width:200px} label{display:block;color:#777} .group:focus-within label{color:#2563eb;font-weight:700} #n{margin:0 20px;font-size:12px}</style></head><body><input id="i" aria-label="Name"><div class="group"><label for="q">Search</label><input id="q"></div><p id="n">0 / 40</p><input id="z" aria-label="Last"><script>var q=document.getElementById("q");q.addEventListener("input",function(){document.getElementById("n").textContent=q.value.length+" / 40";});</script></body></html>`;

/** A field whose page script marks it invalid (its own inline outline)
 *  once three characters are typed. */
const MARKED = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:200px;height:32px;font:16px sans-serif} p{margin:20px}</style></head><body><input id="i" aria-label="Code"><p>Elsewhere</p><script>var i=document.getElementById("i");i.addEventListener("input",function(){if(i.value.length>2)i.style.outline="2px solid red";});</script></body></html>`;

/** The hole a clip path cuts, as [left, top, right, bottom] (frame px). */
function holeBox(clip) {
  // Its last ten lengths (an engine may write the outer box's 0 as 0px).
  const n = (clip.match(/-?[\d.]+px/g) ?? [])
    .map((v) => parseFloat(v))
    .slice(-10);
  if (n.length < 10) return null;
  return [n[0], n[1], n[2], n[5]];
}

const PROXY = `${cardOf("b")} [data-text-proxy]`;
/** The canvas's own field over design `b`, and the frame under it. */
class Proxied {
  constructor(canvas, scale, touch, box) {
    Object.assign(this, { canvas, page: canvas.page, scale, touch, box });
  }

  /** A tap (a click by mouse) at page px (x, y) in the design. */
  tap(x, y) {
    const at = [this.box.x + x * this.scale, this.box.y + y * this.scale];
    return this.touch
      ? this.page.touchscreen.tap(...at)
      : this.page.mouse.click(...at);
  }

  /** The same, and then its live frame. */
  async tapLive(x, y) {
    await this.tap(x, y);
    return this.canvas.live("b", 10_000);
  }

  async on() {
    return (await count(this.page, PROXY)) > 0;
  }

  async off() {
    await gone(this.page, PROXY, 5_000);
  }

  /** The id of the twin's focused element. */
  focus() {
    return this.canvas.copy("b", (shadow) => shadow.activeElement?.id ?? null);
  }

  /** The twin's field, as the canvas's document sees it. */
  field() {
    return this.canvas.copy("b", (shadow) => {
      const field = shadow.querySelector("#i, #ed");
      const { x, y, width, height } = field.getBoundingClientRect();
      return {
        focused: shadow.activeElement === field,
        value: "value" in field ? field.value : field.textContent,
        start: "selectionStart" in field ? field.selectionStart : null,
        rect: { x, y, width, height },
        inert: shadow.querySelector("[data-cp-twin-box]").hasAttribute("inert"),
      };
    });
  }

  /** The hole in the frame that its field shows through. */
  hole() {
    return this.page.evaluate(() => {
      const wrap = document
        .querySelector('iframe[title="b"]')
        ?.closest(".cpc-frame, .cpc-twin-frame");
      return wrap?.style.clipPath || wrap?.style.webkitClipPath || "";
    });
  }

  /** It goes with the canvas's next drawing, a moment after the proxy's mark. */
  noHole() {
    return until(
      this.page,
      "the hole to go",
      () => {
        const wrap = document
          .querySelector('iframe[title="b"]')
          ?.closest(".cpc-frame, .cpc-twin-frame");
        return !wrap?.style.clipPath && !wrap?.style.webkitClipPath;
      },
      null,
      5_000,
    );
  }
}

/** Runs `run` on six designs, `b` the one with `html`, at `scale`, touch on;
 *  `held`: requests never answered, so that `b` stays loading. */
const proxied = (
  engine,
  { html, scale = 0.4, touch = true, first = false, held },
  run,
) =>
  stage(
    engine,
    touch ? phone(engine) : { width: 390, height: 844 },
    async (canvas, page) => {
      if (held) await page.route(held, () => {});
      await canvas.mount(
        {
          touch,
          pool: touch ? undefined : 1,
          pages: six(html, first ? ["b", "a", "c", "d", "e", "f"] : undefined),
        },
        { scale, x: 10, y: 10 },
      );
      await seen(page, copyOf("b"));
      await until(
        page,
        "another to be live, and b at rest",
        ([touching, drawing]) =>
          (!touching || document.querySelector('[data-revealed="true"]')) &&
          (drawing || !document.querySelector('iframe[title="b"]')),
        [touch, !!held],
        15_000,
      );
      // Below 50% on a touch screen a page is drawn by a hidden frame again once
      // the canvas is still (#33476), so its frame goes, comes back and goes. A
      // tap while it is there starts no proxy, on purpose (as before #33476): on
      // iOS what is typed in one was lost. So wait until that drawing is over, not
      // only between; or, for a page held loading, until it is well under way.
      if (touch && scale < 0.5)
        await until(
          page,
          held ? "b's drawing to be under way" : "b's drawing to be over",
          (drawing) => {
            if (!!document.querySelector('[data-baking="true"]') !== drawing)
              window.__since = undefined;
            else window.__since ??= performance.now();
            return performance.now() - window.__since > 500;
          },
          !!held,
          15_000,
        );
      const box = await page.locator(copyOf("b")).boundingBox();
      await run(new Proxied(canvas, scale, touch, box), page, canvas);
    },
  );

for (const [name, engine] of ENGINES)
  for (const scale of [0.25, 0.4])
    test(`${name} touch at 390 × 844 and ${scale * 100}%: one tap on a twin's text field ${name === "WebKit" ? "focuses its proxy at the frame field's exact box, and typing reaches the frame, whose input listener updates after reveal" : "focuses the frame's field directly, with no proxy (#30016 path)"} (#30096)`, () =>
      proxied(engine, { html: COUNTER, scale }, async (on, page, canvas) => {
        const frame = await on.tapLive(100, 36);
        if (name === "Chromium") {
          await focusIn(frame, "i");
          assert.equal(await on.on(), false, "no proxy in Chromium");
          await page.keyboard.type("Ada");
          assert.equal(await valueIn(frame), "Ada");
          assert.equal(await on.on(), false, "nor once it is typed in");
          return;
        }
        // The proxy has the focus, in the canvas's document, from the one tap.
        assert.equal((await on.field()).focused, true, "the twin's field");
        assert.equal(await on.on(), true);
        await page.keyboard.type("Ada");
        await filled(frame, "Ada");
        // The page's own listener ran, and its counter is drawn by the frame.
        assert.equal(await frame.textContent("#count"), "3");
        // On the frame field's exact box, the frame cut open there only.
        const live = await canvas.boxOf('iframe[title="b"]');
        const inner = await frame.evaluate(() =>
          document.getElementById("i").getBoundingClientRect().toJSON(),
        );
        const { rect, value } = await on.field();
        for (const [side, from] of [
          ["x", live.x],
          ["y", live.y],
          ["width", 0],
          ["height", 0],
        ])
          near(
            rect[side],
            from + inner[side] * scale,
            0.5,
            `the proxy's ${side}, as the frame field's`,
          );
        assert.match(await on.hole(), /polygon\(evenodd/);
        assert.equal(value, "Ada");
      }));

test("Chromium desktop: a click on a twin's text field focuses the frame's field directly; no proxy is mounted (#30096)", () =>
  proxied(
    chromium,
    { html: COUNTER, touch: false, first: true },
    async (on, page, canvas) => {
      await on.tap(100, 36);
      const frame = await canvas.frame("b");
      await focusIn(frame, "i");
      assert.equal(await on.on(), false);
      await page.keyboard.type("Ada");
      assert.equal(await valueIn(frame), "Ada");
    },
  ));

test("WebKit touch at 40%: the tap's caret is kept, a page script's reformatting is mirrored with the caret at its end, and a composition arrives as it is typed (#30096, #33904)", () =>
  proxied(webkit, { html: CARD }, async (on, page, canvas) => {
    // Between "hello" and " world" (monospace: about 9.6 px a character,
    // from the field's 20 px margin, 1 px border and 1 px padding).
    const frame = await on.tapLive(20 + 2 + 9.6 * 5 + 2, 36);
    const tapped = await on.field();
    assert.equal(tapped.focused, true);
    assert.equal(tapped.start, 5, "the caret where the tap was");
    await page.keyboard.type(",");
    await filled(frame, "hello, world");
    assert.equal(
      await frame.evaluate(() => document.getElementById("i").selectionStart),
      6,
      "the frame's caret follows the proxy's",
    );
    // Reformatted by the page as it is typed: the proxy shows what the
    // frame holds, its caret at the end.
    await canvas.copy("b", (shadow) => shadow.querySelector("#i").select());
    await page.keyboard.type("12345678");
    await filled(frame, "1234 5678");
    await canvas.untilCopy("b", "1234 5678, the caret at its end", (shadow) => {
      const field = shadow.querySelector("#i");
      return field.value === "1234 5678" && field.selectionStart === 9;
    });
    // A composition (an IME's) is said as it is typed, as the page would hear
    // it typed there: a press on its Send may come before the end.
    await frame.evaluate(() => {
      window.__inputs = [];
      const field = document.getElementById("i");
      field.addEventListener("input", (event) =>
        window.__inputs.push([event.data, event.isComposing]),
      );
      for (const type of ["start", "end"])
        field.addEventListener(`composition${type}`, (event) =>
          window.__inputs.push([type, event.data]),
        );
    });
    await canvas.copy("b", (shadow) => {
      const field = shadow.querySelector("#i");
      const compose = (type, data) =>
        field.dispatchEvent(new CompositionEvent(type, { data }));
      const input = (value, inputType, isComposing) => {
        field.value = value;
        field.dispatchEvent(
          new InputEvent("input", {
            isComposing,
            data: value || null,
            inputType,
          }),
        );
      };
      field.value = "";
      compose("compositionstart", "");
      input("にほ", "insertCompositionText", true);
      input("日本", "insertCompositionText", true);
      // Safari confirms it: out, then in again.
      input("", "deleteCompositionText", false);
      input("日本", "insertFromComposition", false);
      compose("compositionend", "日本");
    });
    await until(
      frame,
      "the composition to end",
      () => window.__inputs.some(([type]) => type === "end"),
      null,
      5_000,
    );
    assert.deepEqual(await frame.evaluate(() => window.__inputs), [
      ["start", ""],
      ["にほ", true],
      ["日本", true],
      ["end", "日本"],
    ]);
  }));

test("WebKit touch at 390 × 844: a tap elsewhere on the design commits the value and removes the proxy with no pixel or box change; the next tap lands in the frame and focuses natively (#30096)", (t) =>
  proxied(webkit, { html: COUNTER }, async (on, page, canvas) => {
    const frame = await on.tapLive(100, 36);
    await page.keyboard.type("Grace");
    await until(
      frame,
      "five letters counted",
      () => document.getElementById("count").textContent === "5",
      null,
      5_000,
    );
    const clip = await canvas.box("b");
    await frames(page);
    const before = await page.screenshot({ clip });
    // A tap on the design's text below: the frame takes it, the proxy ends.
    await on.tap(100, 120);
    await on.off();
    await on.noHole();
    const field = await on.field();
    assert.equal(field.inert, true, "the twin is inert again");
    assert.equal(field.focused, false);
    assert.equal(await valueIn(frame), "Grace");
    await frames(page);
    const after = await page.screenshot({ clip });
    assert.deepEqual(await canvas.box("b"), clip, "no box change");
    keep("proxy-before-removal.png", before);
    keep("proxy-after-removal.png", after);
    // The frame drawn clipped and unclipped can round a colour channel by a
    // few levels (5/255 seen) where its layer is masked: nothing a person
    // can see. No pixel moves by more than 8/255.
    const strict = await pixelDifference(page, before, after, 0);
    const moved = await pixelDifference(page, before, after, 8);
    t.diagnostic(`${(strict * 100).toFixed(3)}% of pixels differ at all`);
    assert.equal(moved, 0, `${(moved * 100).toFixed(3)}% of pixels changed`);
    // The frame is on top: the next tap on the field focuses it natively.
    await on.tap(100, 36);
    await focusIn(frame, "i");
    assert.equal(await on.on(), false);
    await page.keyboard.type("!");
    assert.equal(await valueIn(frame), "Grace!");
  }));

test("WebKit touch at 40%: a contenteditable editor that cancels beforeinput falls back to the second tap, with no proxy or hole left (#30096)", () =>
  proxied(webkit, { html: RICH }, async (on, page) => {
    const frame = await on.tapLive(100, 40);
    await on.off();
    await on.noHole();
    assert.equal((await on.field()).inert, true);
    await on.tap(100, 40);
    await focusIn(frame, "ed");
    await page.keyboard.type("!");
    assert.equal(await frame.textContent("#ed"), "Rich!");
  }));

test("WebKit touch at 25%: the hole is the field's own box, and the frame's field draws the browser's own focus ring itself while the proxy lasts, then no more (#30096)", () =>
  proxied(webkit, { html: RINGS, scale: 0.25 }, async (on) => {
    const frame = await on.tapLive(100, 36);
    await until(
      frame,
      "the frame's field to draw the ring",
      () => document.getElementById("i").style.outlineStyle === "auto",
      null,
      5_000,
    );
    const field = await frame.evaluate(() =>
      document.getElementById("i").getBoundingClientRect().toJSON(),
    );
    const hole = holeBox(await on.hole());
    ["left", "top", "right", "bottom"].forEach((side, n) =>
      near(hole[n], field[side], 0.5, `the hole's ${side}`),
    );
    // Ended: the frame's field is its own again.
    await on.tap(100, 150);
    await on.off();
    await until(
      frame,
      "the ring to go",
      () => !document.getElementById("i").getAttribute("style"),
      null,
      5_000,
    );
  }));

/** The first DOM said with `text` in it from now on, once `act` is done. */
const saidAfter = async (canvas, act, text) => {
  const from = await canvas.heard();
  await act();
  const said = await canvas.untilSaid(
    text,
    ({ type, html }, source) =>
      type === "dom-snapshot" && new RegExp(source).test(html) && html,
    text.source,
    from,
    5_000,
  );
  return said.jsonValue();
};

test("WebKit touch at 40%: a wrapper's :focus-within ring and label are drawn by the frame's own elements, and a live counter right under the field stays the frame's, outside the hole (#30096)", () =>
  proxied(webkit, { html: RINGS }, async (on, page, canvas) => {
    // The search field, in its group below the first field: where the page
    // itself has it, away from any canvas.
    const at = await stage(
      webkit,
      { width: 300, height: 300 },
      async (_, plain) => {
        await plain.setContent(RINGS);
        return plain.evaluate(() => {
          const { x, y, width, height } = document
            .getElementById("q")
            .getBoundingClientRect();
          return [x + width / 2, y + height / 2];
        });
      },
    );
    const frame = await on.tapLive(...at);
    assert.equal(await on.focus(), "q");
    await until(
      frame,
      "the group's ring and its label's look",
      () => {
        const label = document.querySelector("label");
        return (
          /rgb/.test(document.querySelector(".group").style.boxShadow) &&
          label.style.color === "rgb(37, 99, 235)" &&
          label.style.fontWeight === "700"
        );
      },
      null,
      5_000,
    );
    // Its DOM, said while the proxy's look is on its elements, is the
    // page's own: no focus look baked into the twin it draws.
    const html = await saidAfter(
      canvas,
      () => page.keyboard.type("Ada"),
      /3 \/ 40/,
    );
    assert.doesNotMatch(html, /class="group"[^>]*style=/);
    assert.doesNotMatch(html, /<label[^>]*style=/);
    const top = await frame.evaluate(
      () => document.getElementById("n").getBoundingClientRect().top,
    );
    const [, , , bottom] = holeBox(await on.hole());
    assert.ok(
      top >= bottom,
      `the counter (top ${top}) is under the hole (bottom ${bottom})`,
    );
  }));

/** A button that counts, in a page still loading, so its hidden frame stays. */
const LOADING = `<!doctype html><html><head><style>body{margin:0} button{display:block;width:200px;height:60px;margin:20px}</style></head><body><button id="button">0</button><img alt="" src="http://held.test/held.png"><script>var b=document.getElementById("button");b.onclick=function(){b.textContent=Number(b.textContent)+1}</script></body></html>`;

test("WebKit touch at 40%: a tap on a page whose hidden frame is still drawing it lands on its twin, not in that frame, and presses once (#33476)", () =>
  proxied(
    webkit,
    // Never answered.
    { html: LOADING, held: "http://held.test/**" },
    async (on, page, canvas) => {
      await page.evaluate(() =>
        window.addEventListener(
          "pointerup",
          (event) =>
            (window.__tapped = {
              page: event.target.closest("[data-page-key]")?.dataset.pageKey,
              baking: !!document.querySelector('[data-baking="true"]'),
            }),
          { capture: true, once: true },
        ),
      );
      await on.tap(120, 50);
      assert.deepEqual(await page.evaluate(() => window.__tapped), {
        page: "b",
        baking: true,
      });
      const frame = await canvas.frame("b");
      await until(
        frame,
        "the press",
        () => document.getElementById("button").textContent !== "0",
      );
      assert.equal(await frame.textContent("#button"), "1");
    },
  ));

/** A page that draws once it is seen, a frame later. */
const SEEN = `<!doctype html><html><body><div id="s" style="height:40px">Not seen</div><script>var s=document.getElementById("s");new IntersectionObserver(function(e,o){if(!e[0].isIntersecting)return;o.disconnect();requestAnimationFrame(function(){s.textContent="Seen"})}).observe(s)</script></body></html>`;

test("WebKit touch at 40%: a page that draws only once it is seen is drawn by its hidden frame, clipped as it is (#33476)", () =>
  proxied(webkit, { html: SEEN }, (on, page, canvas) =>
    canvas.untilCopy("b", "that it was seen", (shadow) =>
      shadow.textContent.includes("Seen"),
    ),
  ));

test("WebKit touch at 40%: Tab moves the proxy to the next text field and Shift+Tab back, each one's typing reaching its frame field; past the last, the frame takes the focus, never the page (#30096)", () =>
  proxied(webkit, { html: RINGS }, async (on, page) => {
    const frame = await on.tapLive(100, 36);
    const { keyboard } = page;
    /** Typed in the canvas's own field for `#id`. */
    const typeIn = async (id, letter) => {
      assert.equal(await on.focus(), id);
      assert.equal(await on.on(), true, `the proxy is on ${id}`);
      await keyboard.type(letter);
      await filled(frame, letter, id);
    };
    await typeIn("i", "A");
    await keyboard.press("Tab");
    await typeIn("q", "B");
    assert.equal(await valueIn(frame), "A");
    await keyboard.press("Shift+Tab");
    // Tabbed into, its text is selected: typing replaces it.
    await typeIn("i", "C");
    // Option+Tab (Safari's every-control Tab) is the same: never into a
    // hidden copy.
    await keyboard.press("Alt+Tab");
    assert.equal(await on.focus(), "q");
    assert.equal(await on.on(), true);
    await keyboard.press("Tab");
    assert.equal(await on.focus(), "z");
    await keyboard.press("Tab");
    await on.off();
    assert.equal(
      await page.evaluate(() => document.activeElement?.tagName),
      "IFRAME",
      "the frame has the focus, not the page",
    );
    await on.noHole();
  }));

test("WebKit touch at 40%: a style the page itself writes on the field while the proxy lasts is the page's when it ends, not put back to before (#30096)", () =>
  proxied(webkit, { html: MARKED }, async (on, page, canvas) => {
    const frame = await on.tapLive(100, 36);
    // The proxy's focus look is on the frame's field.
    await until(
      frame,
      "the frame's field to draw the ring",
      () => document.getElementById("i").style.outlineStyle === "auto",
      null,
      5_000,
    );
    // Said while the proxy lasts, its DOM keeps the page's own outline and
    // drops only the proxy's look.
    const html = await saidAfter(
      canvas,
      () => page.keyboard.type("Ada"),
      /id="i"[^>]*style="[^"]*red/,
    );
    const [field] = /<input[^>]*id="i"[^>]*>/.exec(html);
    assert.match(field, /solid/);
    assert.doesNotMatch(field, /auto/);
    const outline = () =>
      frame.evaluate(() => {
        const { outlineStyle, outlineColor } =
          document.getElementById("i").style;
        return [outlineStyle, outlineColor];
      });
    assert.equal((await outline())[1], "red");
    await on.tap(100, 100);
    await on.off();
    assert.deepEqual(await outline(), ["solid", "red"]);
  }));

// ── #30658: a page's state strip ────────────────────────────────────────────

const STATES_PAGE = composeKit(loadKit(join(root, "test/fixtures/kit")), {
  frame: "route:orchestrator@1280",
  slots: [
    {
      name: "main",
      content: `<h1>Spend guardrails</h1>
<button data-kit-set="page:loading">Load</button>
<div data-kit-state="page:default" id="s-default">Two rules</div>
<div data-kit-state="page:loading" id="s-loading" hidden>Loading rules…</div>
<div data-kit-state="page:empty" id="s-empty" hidden>No rules yet</div>
<div data-kit-state="page:error" id="s-error" hidden>Could not load rules</div>`,
    },
  ],
});
const LONG_TITLE =
  "Plan Canvas · Billing Rules · Spend guardrails for every production deploy";

/** A design with states, or another, on the canvas. */
const stateful = (key, html, width, height, x = 0, y = 0) => ({
  key,
  title: LONG_TITLE,
  html,
  viewport: { width, height },
  placement: { x, y },
});
/** Waits until a design's twin shows those states and no other. */
const twinShows = (canvas, key, ...states) =>
  canvas.untilCopy(
    key,
    states.join(" "),
    (shadow, want) =>
      [...shadow.querySelectorAll("[data-kit-state]")]
        .filter((each) => !each.hasAttribute("hidden"))
        .map((each) => each.getAttribute("data-kit-state"))
        .join(" ") === want,
    states.join(" "),
  );
/** Waits until a frame shows `state` and hides `other`. */
const frameShows = (frame, state, other) =>
  until(
    frame,
    `its frame to show ${state}`,
    ([on, off]) =>
      !document.getElementById(`s-${on}`).hidden &&
      document.getElementById(`s-${off}`).hidden,
    [state, other],
  );
const pill = (state) =>
  `[data-testid="plan-canvas-state"][data-state="${state}"]`;
/** Waits until the pill of `state` is the pressed one. */
const pillOn = (page, state) =>
  until(
    page,
    `the pill of ${state} to be pressed`,
    (query) =>
      document.querySelector(query)?.getAttribute("aria-pressed") === "true",
    pill(state),
  );
const STRIP = '[data-testid="plan-canvas-states"]';
const keepStates = (page, file) =>
  page.screenshot({ path: join(process.env.QA_SHOTS ?? scratch, file) });

/** The label, its title, its line and its strip, in screen px, and whether
 *  the window scrolls sideways. */
const labelBoxes = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      const r = el?.getBoundingClientRect();
      return r
        ? {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
          }
        : null;
    };
    const label = document.querySelector('[data-testid="plan-canvas-label"]');
    const strip = label?.querySelector('[data-testid="plan-canvas-states"]');
    // What a person sees of each pill: the pills' scroll area clips them.
    const scroller = strip?.querySelector(".cpc-states-scroll");
    const clip = scroller?.getBoundingClientRect();
    const pills = [...(strip?.querySelectorAll("button") ?? [])]
      .map((b) => {
        const r = box(b);
        if (!clip || !scroller.contains(b)) return r;
        const left = Math.max(r.left, clip.left);
        const right = Math.min(r.right, clip.right);
        return right - left > 0.5
          ? { ...r, left, right, width: right - left }
          : null;
      })
      .filter(Boolean);
    const resetButton = strip?.querySelector(
      '[data-testid="plan-canvas-state-reset"]',
    );
    return {
      label: box(label),
      title: box(label?.querySelector('[data-testid="plan-canvas-title"]')),
      line: box(label?.querySelector(".cpc-label-line")),
      strip: box(strip),
      stripShown: strip ? getComputedStyle(strip).display !== "none" : false,
      pills,
      reset: box(resetButton),
      pillHeight: strip?.querySelector(".cpc-state")?.getBoundingClientRect()
        .height,
      pageScrollsSideways:
        document.documentElement.scrollWidth > window.innerWidth,
    };
  });

function assertNoOverlap(boxes, what) {
  const { label, line, strip } = boxes;
  assert.ok(strip && boxes.stripShown, `${what}: the strip is drawn`);
  // Inside the label, after the title's line, none past the label's end.
  assert.ok(
    strip.left >= label.left - 0.5,
    `${what}: strip starts in the label`,
  );
  assert.ok(
    strip.right <= label.right + 0.5,
    `${what}: strip ends in the label`,
  );
  assert.ok(
    line.right <= strip.left + 0.5,
    `${what}: title line ${line.right} before strip ${strip.left}`,
  );
  assert.ok(
    line.width >= 40,
    `${what}: the title keeps a share (${line.width})`,
  );
  // Each pill on the strip's one line, side by side.
  for (const pill of boxes.pills) {
    assert.ok(
      pill.top >= label.top - 0.5 && pill.bottom <= label.bottom + 0.5,
      `${what}: pill on the label's line`,
    );
  }
  for (let i = 1; i < boxes.pills.length; i++)
    assert.ok(
      boxes.pills[i].left >= boxes.pills[i - 1].right - 0.5,
      `${what}: pills ${i - 1} and ${i} overlap`,
    );
  // Reset is always whole, at the strip's end, whatever scrolls.
  assert.ok(
    boxes.reset &&
      boxes.reset.left >= strip.left - 0.5 &&
      boxes.reset.right <= label.right + 0.5,
    `${what}: Reset is shown whole`,
  );
  assert.equal(boxes.pageScrollsSideways, false, `${what}: no sideways scroll`);
}

test("Chromium 1280 × 800: a page's state strip switches its Static Twin, is given back to its live frame, switches the frame, and Reset puts it back (#30658)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    await canvas.mount(
      {
        pool: 1,
        pages: [
          stateful("states", STATES_PAGE, 1280, 800),
          {
            ...stateful("other", sharedPage("O"), 390, 844, 1400),
            title: "Other",
          },
        ],
      },
      { scale: 0.8, x: 20, y: 40 },
    );
    await seen(page, STRIP);
    await seen(page, '[data-testid="plan-canvas-twin"]');
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="plan-canvas-state"]')].map(
          (each) =>
            `${each.textContent}${each.getAttribute("aria-pressed") === "true" ? "*" : ""}`,
        ),
      ),
      ["default*", "loading", "empty", "error"],
    );
    assertNoOverlap(await labelBoxes(page), "1280");

    const letGo = async () => {
      await canvas.reach("other");
      await canvas.letGo("states");
    };
    const goLive = async () => {
      const { width, height } = await canvas.box("states");
      return canvas.reach("states", width / 2, height / 2);
    };
    // The pointer on the other page: that one is the live one. On its twin (no
    // frame): the pill switches what the twin draws.
    await letGo();
    await page.click(pill("empty"));
    await pillOn(page, "empty");
    await twinShows(canvas, "states", "page:empty");

    // Live: its new frame is given the state, and says its groups.
    let frame = await goLive();
    await frameShows(frame, "empty", "default");
    // A pill on the live frame switches it.
    await page.click(pill("error"));
    await frameShows(frame, "error", "empty");
    await pillOn(page, "error");
    assertNoOverlap(await labelBoxes(page), "1280 live");
    // Let go, its twin (not drawn while the frame covered it) shows it.
    await letGo();
    await twinShows(canvas, "states", "page:error");
    // Live again: the page's own trigger moves the strip too.
    frame = await goLive();
    await frameShows(frame, "error", "default");
    // Pressed by a script: a person's press would keep the page live (#33435).
    await frame.evaluate(() => document.querySelector("button").click());
    await pillOn(page, "loading");
    // Reset: as it loaded, in the frame, the strip and the twin.
    await page.click('[data-testid="plan-canvas-state-reset"]');
    await frameShows(frame, "default", "loading");
    await pillOn(page, "default");
    await keepStates(page, "kit-states-1280-live.png");
    await letGo();
    await twinShows(canvas, "states", "page:default");
    await keepStates(page, "kit-states-1280.png");
  }));

for (const [name, viewport, touch, scale] of [
  ["1024 × 800, a long title", { width: 1024, height: 800 }, false, 0.75],
  ["390 × 844 touch", { width: 390, height: 844 }, true, 0.85],
])
  test(`Chromium ${name}: the strip and the title share the label's line with no overlap or sideways spill, and a pill still switches the twin (#30658)`, () =>
    stage(
      chromium,
      // Touch, at the window's own width (the harness has no viewport meta,
      // which a mobile emulation would lay out at 980 px).
      { ...viewport, hasTouch: touch },
      async (canvas, page) => {
        const width = touch ? 390 : 1280;
        await canvas.mount(
          {
            pool: 0,
            touch,
            budget: touch ? 4_000_000 : undefined,
            pages: [stateful("states", STATES_PAGE, width, 800)],
          },
          // As wide as the window, less a margin each side.
          {
            scale: Math.min(scale, (viewport.width - 24) / width),
            x: 12,
            y: 40,
          },
        );
        await seen(page, STRIP);
        await until(page, "its twin", () =>
          document.querySelector('[data-testid="plan-canvas-twin"]'),
        );
        const first = await labelBoxes(page);
        assertNoOverlap(first, name);
        // A touch screen's pills are its label actions' touch size.
        if (touch)
          assert.ok(
            first.pillHeight >= 32,
            `${name}: pills ${first.pillHeight} tall`,
          );
        const from = await canvas.heard();
        const loading = page.locator(pill("loading"));
        await loading.scrollIntoViewIfNeeded();
        if (touch) {
          await loading.tap();
          // A tap on the label is a tap on the page: on a touch screen it goes
          // live, its new frame is given the state, and the twin's DOM (drawn
          // once the frame lets go) is the frame's, in that state.
          await frameShows(await canvas.frame("states"), "loading", "default");
          await canvas.untilSaid(
            "its DOM, loading",
            ({ type, html }) =>
              type === "dom-snapshot" &&
              /id="s-loading">/.test(html) &&
              /id="s-default" hidden/.test(html),
            null,
            from,
          );
        } else {
          await loading.click();
          await twinShows(canvas, "states", "page:loading");
        }
        assertNoOverlap(await labelBoxes(page), `${name} after`);
        await keepStates(page, `kit-states-${viewport.width}.png`);
      },
    ));

test("Chromium: below 240 screen px, at low zoom, a label is its title alone: no strip (#30658)", () =>
  stage(chromium, { width: 1280, height: 800 }, async (canvas, page) => {
    await canvas.mount(
      {
        pool: 0,
        pages: [
          stateful("states", STATES_PAGE, 900, 600),
          stateful("below", STATES_PAGE, 900, 600, 0, 640),
        ],
      },
      { scale: 0.25, x: 20, y: 40 },
    );
    await counted(page, STRIP, 2);
    assert.deepEqual(
      await page.evaluate(
        (strip) =>
          [...document.querySelectorAll(strip)].map(
            (each) => getComputedStyle(each).display,
          ),
        STRIP,
      ),
      ["none", "none"],
    );
    // The compact label (rows close together) is still one line.
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="plan-canvas-label"]')].map(
          (each) =>
            each.scrollWidth > each.clientWidth + 1 &&
            getComputedStyle(each).overflow !== "hidden",
        ),
      ),
      [false, false],
      "no label spills",
    );
  }));

const MANY_GROUPS_PAGE = composeKit(loadKit(join(root, "test/fixtures/kit")), {
  frame: "route:orchestrator@1280",
  slots: [
    {
      name: "main",
      content: `<h1>Spend guardrails</h1>
<div data-kit-state="page:default">Two rules</div>
<div data-kit-state="page:loading" hidden>Loading rules…</div>
<div data-kit-state="page:empty" hidden>No rules yet</div>
<div data-kit-state="page:error" hidden>Could not load rules</div>
<p data-kit-state="toast:none">.</p><p data-kit-state="toast:saved" hidden>Saved</p>
<p data-kit-state="form:idle">Idle</p><p data-kit-state="form:saving" hidden>Saving</p>
<p data-kit-state="form:error" hidden>Error</p>`,
    },
  ],
});

test("Chromium 1024 × 800, three groups: a wheel over the strip scrolls its pills, not the canvas; a fade marks the cut edge and Reset stays whole (#30658)", () =>
  stage(chromium, { width: 1024, height: 800 }, async (canvas, page) => {
    await canvas.mount(
      {
        pool: 0,
        pages: [
          stateful("many", MANY_GROUPS_PAGE, 1280, 800),
          // Far below and right, so the canvas has room to pan either way.
          stateful("far", sharedPage("far"), 1280, 800, 4000, 4000),
        ],
      },
      { scale: 0.45, x: 200, y: 200 },
    );
    // Its cut edge is marked once it has been measured.
    const PILLS = '[data-testid="plan-canvas-states-scroll"]';
    await seen(page, `${PILLS}[data-cut-end]`);
    const read = () =>
      page.evaluate((query) => {
        const strip = document.querySelector(query);
        const { left, top } = document
          .querySelector('[data-testid="plan-canvas-label"]')
          .getBoundingClientRect();
        return {
          scroll: strip.scrollLeft,
          max: strip.scrollWidth - strip.clientWidth,
          cut: [
            strip.hasAttribute("data-cut-start"),
            strip.hasAttribute("data-cut-end"),
          ],
          label: [left, top].map(Math.round),
        };
      }, PILLS);
    const before = await read();
    assert.ok(before.max > 0, "the pills do not all fit");
    assert.equal(before.scroll, 0);
    assert.deepEqual(before.cut, [false, true]);
    assertNoOverlap(await labelBoxes(page), "1024 three groups");

    // An ordinary mouse wheel (down) over the pills moves them along. Any pan
    // the canvas would draw is drawn by the next frames.
    const at = await canvas.boxOf(PILLS);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    const wheel = async (by, least) => {
      await page.mouse.wheel(0, by);
      await until(
        page,
        `the pills at ${least}`,
        ([query, left]) => document.querySelector(query).scrollLeft >= left,
        [PILLS, least],
      );
      await frames(page);
      const now = await read();
      assert.deepEqual(now.label, before.label, "the canvas did not pan");
      return now;
    };
    assert.equal((await wheel(60, 1)).cut[0], true);
    // To the end: the last group's last pill and Reset are both reachable.
    assert.deepEqual((await wheel(2000, before.max - 1)).cut, [true, false]);
    assertNoOverlap(await labelBoxes(page), "1024 three groups, scrolled");
    await page.click(`${pill("error")}[data-group="form"]`);
    await twinShows(canvas, "many", "page:default", "toast:none", "form:error");
    await keepStates(page, "kit-states-1024-groups.png");
  }));
