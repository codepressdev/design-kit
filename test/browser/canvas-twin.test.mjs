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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

import { compose as composeKit, loadKit } from "../../src/kit.mjs";
import { withListWheel } from "../helpers/list-wheel.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-twin-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const ENTRY = `
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};
import { injectPlanBridge, planPagePaper } from ${JSON.stringify(join(root, "canvas/src/index.ts"))};

/** The paper a host draws a page's frame on: none (this harness's own),
 *  the hosts' fixed white of before #30289 (their twins on none), or the
 *  page's own, its twin's too (planPagePaper). */
const paperOf = (paper, html) =>
  paper === "page"
    ? planPagePaper(html)
    : paper === "white"
      ? { backgroundColor: "#fff" }
      : (paper ?? {});

function Host({ config }) {
  const view = usePlanCanvasView();
  window.__view = view;
  // Runs once the view is on screen, where a test may read a page's place.
  useLayoutEffect(() => {
    window.__drawn = view.view;
  }, [view.view]);
  const pages = config.pages.map((page) => ({
    ...page,
    ...(config.paper === "page" ? { paper: planPagePaper(page.html) } : {}),
    render: (frame) => (
      <iframe
        ref={frame.ref}
        title={page.key}
        srcDoc={injectPlanBridge(page.html)}
        sandbox="allow-scripts"
        style={{
          ...frame.style,
          ...frame.reveal,
          ...paperOf(config.paper, page.html),
        }}
        onLoad={frame.onLoad}
      />
    ),
  }));
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas
        pages={pages}
        view={view}
        desktopLivePool={config.pool}
        {...(config.movable ? { onMovePage: async () => false } : {})}
        coarsePointer={config.touch}
        touchLiveBudget={config.budget}
        touchLowZoomBudget={config.budget}
        fallbackMs={config.fallbackMs ?? 2000}
      />
    </div>
  );
}

let app = null;
window.__mount = (config) => {
  app?.unmount();
  const host = document.getElementById("app");
  app = createRoot(host);
  app.render(<Host config={config} />);
};
// The same canvas with new props: its state (snapshots, bakes) stays.
window.__update = (config) => app.render(<Host config={config} />);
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

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${name}: what a design with no script element shows by its body's onload, or for a picture that fails, it shows at rest too, among 12 (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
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
      await mount(page, { pages }, undefined, 0.8);
      await page.waitForFunction(() => {
        const copy = (key) =>
          document.querySelector(
            `[data-page-key="${key}"] [data-testid="plan-canvas-twin"]`,
          )?.shadowRoot;
        const part = copy("d5")?.getElementById("part");
        return (
          !!part &&
          part.getClientRects().length > 0 &&
          !!copy("d6")?.textContent.includes("No picture")
        );
      });
      // Nobody reached for one.
      assert.equal(await page.locator('[data-revealed="true"]').count(), 0);
    } finally {
      await browser.close();
    }
  });

/** Notes which frames have said what they hold once settled. */
const hearSettled = (page) =>
  page.addInitScript(() => {
    window.__settled = new WeakSet();
    addEventListener("message", ({ data, source }) => {
      if (data?.type === "cp-plan-dom-snapshot" && data.settled)
        window.__settled.add(source);
    });
  });
const liveOneSettled = (page) =>
  page.waitForFunction(() =>
    window.__settled.has(
      document.querySelector('[data-revealed="true"] iframe')?.contentWindow,
    ),
  );

/**
 * A canvas mounted with `config`, at 100% with its corner at the canvas's;
 * `before`, if given, runs on the page first (its theme, say).
 */
async function mount(page, config, before, scale = 1) {
  await page.goto(pageUrl);
  await before?.();
  await page.evaluate((c) => window.__mount(c), config);
  await page.waitForSelector('[data-testid="plan-canvas"]');
  await page.evaluate(
    (s) => window.__view.update(() => ({ fit: false, scale: s, x: 0, y: 0 })),
    scale,
  );
  await page.waitForSelector(
    `[data-testid="plan-canvas"][data-scale="${scale}"]`,
  );
  await page.waitForFunction(() => window.__drawn?.fit === false);
}

/** In page: what a twin's element computes, by the page key and selector. */
const twinStyle = (page, key, selector, props) =>
  page.evaluate(
    ([k, sel, names]) => {
      const host = document.querySelector(
        `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
      );
      const element = host?.shadowRoot?.querySelector(sel);
      if (!element) return null;
      const style = getComputedStyle(element);
      return Object.fromEntries(
        names.map((name) => [name, style.getPropertyValue(name)]),
      );
    },
    [key, selector, props],
  );

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: two designs with the same CSS at 390 × 844 and 1280 × 800 in a 1280 px window take their own box's rules, and one viewport shares one sheet (#30016)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await mount(page, {
        pool: 0,
        pages: [
          {
            key: "phone",
            title: "Phone",
            html: sharedPage("P"),
            viewport: { width: 390, height: 844 },
            placement: { x: 0, y: 0 },
          },
          {
            key: "phone2",
            title: "Phone 2",
            html: sharedPage("Q"),
            viewport: { width: 390, height: 844 },
            placement: { x: 440, y: 0 },
          },
          {
            key: "desk",
            title: "Desktop",
            html: sharedPage("D"),
            viewport: { width: 1280, height: 800 },
            placement: { x: 0, y: 1000 },
          },
        ],
      });
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="plan-canvas-twin"]')
            .length === 3,
      );
      assert.equal(await page.locator("iframe").count(), 0);
      assert.deepEqual(
        await twinStyle(page, "phone", ".sidebar", ["display"]),
        { display: "none" },
      );
      assert.deepEqual(await twinStyle(page, "desk", ".sidebar", ["display"]), {
        display: "block",
      });
      assert.deepEqual(
        await twinStyle(page, "phone", ".hero", ["height", "width"]),
        { height: "422px", width: "390px" },
      );
      assert.deepEqual(
        await twinStyle(page, "desk", ".hero", ["height", "width"]),
        { height: "400px", width: "1280px" },
      );
      assert.deepEqual(
        await twinStyle(page, "phone", "cp-page-body", [
          "color",
          "background-color",
        ]),
        {
          color: "rgb(0, 144, 255)",
          "background-color": "rgb(17, 17, 17)",
        },
      );
      assert.deepEqual(
        await twinStyle(page, "phone", "cp-page-html", ["color-scheme"]),
        { "color-scheme": "dark" },
      );
      // #33435: the page's zoom lengths stop at its box, so a zoom does not
      // restyle the design inside; its keyboard ring still follows the zoom.
      await page.locator('[data-page-key="phone"] .cpc-twin').focus();
      for (const scale of [1, 0.25]) {
        await page.evaluate(
          (s) =>
            window.__view.update(() => ({ fit: false, scale: s, x: 0, y: 0 })),
          scale,
        );
        await page.waitForSelector(
          `[data-testid="plan-canvas"][data-scale="${scale}"]`,
        );
        const ring = await page
          .locator('[data-page-key="phone"]')
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.outlineStyle, parseFloat(style.outlineWidth)];
          });
        assert.deepEqual(ring, ["solid", 2 / scale]);
        assert.deepEqual(
          await twinStyle(page, "phone", ".hero", ["--cpc-focus-width"]),
          { "--cpc-focus-width": "" },
        );
      }
      // The host's own CSS does not reach in.
      await page.addStyleTag({
        content:
          "div { display: none !important } body * { color: red !important }",
      });
      assert.deepEqual(await twinStyle(page, "desk", ".hero", ["display"]), {
        display: "block",
      });
      const sharing = await page.evaluate(() => {
        const roots = [
          ...document.querySelectorAll('[data-testid="plan-canvas-twin"]'),
        ].map((h) => h.shadowRoot);
        const sheets = roots.map((r) => r.adoptedStyleSheets ?? []);
        return {
          adopted: sheets.every((list) => list.length > 0),
          phonesShare: sheets[0].at(-1) === sheets[1].at(-1),
          desktopOwn: sheets[0].at(-1) !== sheets[2].at(-1),
        };
      });
      assert.deepEqual(sharing, {
        adopted: true,
        phonesShare: true,
        desktopOwn: true,
      });
    } finally {
      await browser.close();
    }
  });

  test(`${name}: hostile HTML runs nothing as a twin; what is fixed stays in its card and animation is off (#30016)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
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
      await mount(page, {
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
      await page.waitForSelector('[data-testid="plan-canvas-twin"]');
      // Its image has tried its (broken) source: an onerror would have run.
      await page.waitForFunction(() => {
        const root = document.querySelector(
          '[data-testid="plan-canvas-twin"]',
        )?.shadowRoot;
        const img = root?.querySelector("img");
        return Boolean(img?.complete);
      });
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      const inside = await page.evaluate(() => {
        const root = document.querySelector(
          '[data-testid="plan-canvas-twin"]',
        ).shadowRoot;
        return {
          iframes: root.querySelectorAll("iframe").length,
          scripts: root.querySelectorAll("script").length,
          handlers: [...root.querySelectorAll("*")].filter((el) =>
            [...el.attributes].some((a) => a.name.startsWith("on")),
          ).length,
        };
      });
      assert.deepEqual(inside, { iframes: 0, scripts: 0, handlers: 0 });
      // Fixed far past every edge: drawn in its card and nowhere else.
      await page.waitForSelector(settledTwin("h"));
      const card = await page.locator('[data-page-key="h"]').boundingBox();
      const red = "255,0,0";
      assert.equal(await colourAt(page, card.x + 20, card.y + 100), red);
      for (const [x, y] of [
        [card.x + card.width + 6, card.y + 100],
        [card.x + 20, card.y + card.height + 6],
      ])
        assert.notEqual(await colourAt(page, x, y), red);
      const spin = await twinStyle(page, "h", ".spin", [
        "animation-name",
        "will-change",
      ]);
      assert.deepEqual(spin, {
        "animation-name": "none",
        "will-change": "auto",
      });
    } finally {
      await browser.close();
    }
  });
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

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a still copy's box clips and contains its content; the copy keeps its size, class, name and focus ring, and moves nothing going live`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 700 },
      });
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
        page.evaluate(() => {
          const twin = document.querySelector(
            '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
          );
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
        });
      for (const touch of [true, false]) {
        await mount(page, { ...config, touch });
        await page.waitForSelector(settledTwin("a"));
        const { page: card, box, twin, ...rest } = await read();
        assert.deepEqual(rest, {
          overflow: "hidden",
          contain: "paint",
          twins: 2,
          size: ["300px", "200px"],
          skips: touch ? "auto" : "visible",
          backdrop: "rgb(250, 250, 210)",
        });
        assert.deepEqual(box, card);
        assert.deepEqual(twin, card);
      }

      // Reached by the keyboard, the ring is drawn all round the card, here
      // away from the window's edges.
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 1, x: 40, y: 60 })),
      );
      await page.waitForFunction(
        () =>
          document.querySelector('[data-page-key="a"]').getBoundingClientRect()
            .y === 60,
      );
      const twin = page.locator(settledTwin("a"));
      const named = page.getByRole("button", { name: /Design a/ });
      assert.ok((await named.count()) > 0, "named for a screen reader");
      const place = (await read()).page;
      await page.keyboard.press("Tab");
      await twin.evaluate((element) => element.focus());
      const ring = await page.evaluate(() => {
        const card = document.querySelector('[data-page-key="a"]');
        const style = getComputedStyle(card);
        return {
          style: style.outlineStyle,
          at:
            parseFloat(style.outlineOffset) +
            parseFloat(style.outlineWidth) / 2,
          colour: style.outlineColor,
        };
      });
      assert.equal(ring.style, "solid");
      const [x, y, width, height] = place;
      const rgb = (colour) => colour.match(/\d+/g).slice(0, 3).map(Number);
      const apart = (one, other) =>
        Math.max(...rgb(one).map((part, i) => Math.abs(part - rgb(other)[i])));
      // Far nearer the ring's colour than the canvas just past it, not equal
      // to it: Chromium draws a frame or so of a new ring a little lighter.
      for (const [side, point, past] of [
        ["left", [x - ring.at, y + height / 2], [-12, 0]],
        ["right", [x + width + ring.at - 1, y + height / 2], [12, 0]],
        ["bottom", [x + width / 2, y + height + ring.at - 1], [0, 12]],
      ]) {
        const drawn = await settledColourAt(page, ...point);
        const canvas = await settledColourAt(
          page,
          point[0] + past[0],
          point[1] + past[1],
        );
        assert.ok(
          apart(drawn, ring.colour) * 4 < apart(drawn, canvas),
          `${side}: ${drawn} for a ring of ${ring.colour} on ${canvas}`,
        );
      }

      await page.evaluate((c) => window.__update(c), {
        ...config,
        touch: false,
        pool: 1,
        pages: config.pages.map((each) => ({
          ...each,
          pinnedLive: each.key === "a",
        })),
      });
      await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');
      const live = await read();
      assert.deepEqual(live.page, place);
      assert.deepEqual(live.box, place);
    } finally {
      await browser.close();
    }
  });

  test(`${name}: a page adds only its font rules to the document, each once`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 700 },
      });
      const html = (text) => `<!doctype html><html><head><style>
        @font-face { font-family: "Page Sans"; src: url(data:font/woff2;base64,d09GMg==) format("woff2"); font-weight: 100 900 }
        p { color: rgb(1, 2, 3) }
        @media (min-width: 1px) { @font-face { font-family: Wide; src: local("Arial") } }
      </style></head><body><p>${text}</p></body></html>`;
      await mount(page, {
        pool: 0,
        pages: ["a", "b"].map((key, index) => ({
          key,
          title: key,
          html: html(key),
          viewport: { width: 300, height: 200 },
          placement: { x: index * 400, y: 0 },
        })),
      });
      await page.waitForSelector(settledTwin("b"));
      const rules = await page.evaluate(() =>
        [
          ...document.querySelector("style[data-cpc-twin-fonts]").sheet
            .cssRules,
        ].map((rule) => [
          rule.constructor.name,
          rule.style.getPropertyValue("font-family").replace(/"/g, ""),
          rule.style.getPropertyValue("src").includes("d09GMg=="),
        ]),
      );
      assert.deepEqual(rules, [
        ["CSSFontFaceRule", "Page Sans", true],
        ["CSSFontFaceRule", "Wide", false],
      ]);
    } finally {
      await browser.close();
    }
  });
}

/** The colour drawn at a page box's empty bottom-right corner, as "r,g,b". */
/** A page's twin once drawn and done fading in over its "Drawing…"
 *  placeholder (#30586): its pixels are its own, not mid-fade. */
const settledTwin = (key) =>
  `[data-page-key="${key}"] [data-testid="plan-canvas-twin"]:not([data-fade-in])`;

async function cornerColour(page, key) {
  const box = await page.locator(`[data-page-key="${key}"]`).boundingBox();
  return colourAt(page, box.x + box.width - 12, box.y + box.height - 12);
}

/** `colourAt`, once two pictures in a row agree, or the last of 20. */
async function settledColourAt(page, x, y) {
  let colour;
  for (let tries = 0; tries < 20; tries += 1) {
    const next = await colourAt(page, x, y);
    if (next === colour) break;
    colour = next;
  }
  return colour;
}

/** The colour drawn at a point of the window, as "r,g,b". */
async function colourAt(page, x, y) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${b64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(",");
  }, png.toString("base64"));
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a logo embedded as an SVG <img> looks the same in a twin as live, and runs and loads nothing (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 600 },
      });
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
      await mount(page, pages(false));
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="plan-canvas-twin"]')
            ?.shadowRoot?.querySelector("img")?.naturalWidth > 0,
        null,
        { timeout: 5_000 },
      );
      assert.equal(await page.locator("iframe").count(), 0, "a twin only");
      const twin = await page.evaluate(layout);
      await page.evaluate((c) => window.__update(c), pages(true));
      const frame = await (
        await page.waitForSelector('[data-revealed="true"] iframe')
      ).contentFrame();
      assert.deepEqual(twin, await frame.evaluate(layout));
      assert.equal(twin.height, 30);
      assert.equal(await page.evaluate(() => window.__svgRan), undefined);
      assert.deepEqual(
        asked.filter((url) => url.includes("svg-outside")),
        [],
      );
    } finally {
      await browser.close();
    }
  });

  for (const [kept, what, cases] of [
    [
      true,
      "a design typed in, pressed, dragged in or drawn on keeps its frame past two others",
      [
        "field",
        "rich",
        "quiet",
        "answers",
        "nested",
        "shadow",
        "card",
        "drawn",
        "marked",
        "row",
        "label",
        "first",
        "again",
        "anew",
        "ticking field",
      ],
    ],
    [
      false,
      "a design is let go after two others when only its plain text was clicked, though its script keeps changing it, or once its document is a new one",
      ["text", "page", "ticking text", "reloaded"],
    ],
  ])
    test(`${name}: ${what} (#33435)`, async () => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 960 },
        });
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
        const press = async (key, id) => {
          const box = await page
            .locator(`[data-page-key="${key}"]`)
            .boundingBox();
          await page.mouse.click(box.x + 60, box.y + 20);
          await page.waitForSelector(
            `[data-page-key="${key}"][data-revealed="true"] iframe`,
          );
          const frame = await frameOfPage(page, key);
          const target = frame.locator(`#${id === "marked" ? "drawn" : id}`);
          if (id === "card") await target.dragTo(frame.locator("#slot"));
          else if (id === "first")
            await target.dragTo(frame.locator("#second"));
          else if (id === "drawn") {
            const area = await target.boundingBox();
            await page.mouse.move(area.x + 20, area.y + 20);
            await page.mouse.down();
            await page.mouse.move(area.x + 80, area.y + 30, { steps: 4 });
            await page.mouse.up();
          } else await target.click();
          return frame;
        };
        for (const each of cases) {
          const ticking = each.startsWith("ticking ");
          const id =
            each === "reloaded" ? "field" : each.replace("ticking ", "");
          await mount(page, {
            touch: false,
            pages: ["a", "b", "c"].map((key, n) => ({
              key,
              title: key,
              html: html(ticking && key === "a"),
              viewport: { width: 200, height: 860 },
              placement: { x: n * 300, y: 0 },
            })),
          });
          const frame = await press("a", id);
          if (id === "field" || id === "rich") await page.keyboard.type("Ada");
          if (each === "ticking text")
            await frame.waitForFunction(() => window.picked === true);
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
            const now = page.frameLocator('[data-page-key="a"] iframe');
            await now
              .locator("html:not([data-old]) #field")
              .waitFor({ timeout: 10_000 })
              .catch(async () => {
                const state = await now
                  .locator("html")
                  .evaluate(
                    (html) => [
                      document.readyState,
                      Math.round(performance.now()),
                      html.outerHTML.slice(0, 200),
                    ],
                    null,
                    { timeout: 5_000 },
                  )
                  .catch((error) => error.message);
                assert.fail(`not reloaded: ${JSON.stringify(state)}`);
              });
            assert.equal(await now.locator("#field").inputValue(), "");
          }
          await press("b", "text");
          await press("c", "text");
          if (!kept)
            await page
              .waitForFunction(
                () => !document.querySelector('[data-page-key="a"] iframe'),
                null,
                { timeout: 5_000 },
              )
              .catch(() => assert.fail(`${each}: still live`));
          assert.equal(
            await page.locator('[data-page-key="a"] iframe').count(),
            kept ? 1 : 0,
            each,
          );
          if (!kept) continue;
          if (id === "again" || id === "anew") {
            assert.equal(await frame.locator("#next").count(), 1, each);
            continue;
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
        }
      } finally {
        await browser.close();
      }
    });

  test(`${name}: with a mouse, a design whose web component embeds a page, fades in to stay or opens a dialog or popover looks at rest as it does live, also in a component's component and without scripts; so does one that draws on a canvas or whose SVG animation stays (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1200, height: 700 },
      });
      await hearSettled(page);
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
        mount(page, {
          touch: false,
          pages: list.map(([key, html], n) => ({
            key,
            title: key,
            html,
            viewport: { width: 200, height: 200 },
            placement: at(n),
          })),
        });
      const rest = (want) =>
        page.waitForFunction(
          (count) =>
            document.querySelectorAll(".cpc-canvas iframe").length === count &&
            document.querySelectorAll('[data-revealed="true"]').length ===
              count,
          want,
          { timeout: 15_000 },
        );
      const frameOf = async (key) =>
        (
          await page.waitForSelector(
            `[data-page-key="${key}"][data-revealed="true"] iframe`,
          )
        ).contentFrame();
      const looksLive = async (list, want) => {
        await shown(list);
        await rest(want);
        for (const [key, , colour] of list) {
          const card = await page
            .locator(`[data-page-key="${key}"]`)
            .boundingBox();
          assert.equal(
            await settledColourAt(page, card.x + 20, card.y + 150),
            colour,
            key,
          );
        }
      };
      await page.mouse.move(1190, 690);
      await looksLive(kinds, kinds.length);
      // Asking what its animation leaves starts none of its transitions.
      assert.equal(await (await frameOf("fades")).evaluate("begun"), 0);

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
      await rest(1);
      await liveOneSettled(page);
      assert.equal(
        await (
          await frameOf("opens")
        ).evaluate("root.querySelector('.list').scrollTop"),
        500,
      );
    } finally {
      await browser.close();
    }
  });

  test(`${name}: with a mouse, a design whose cards fade in to stay, that embeds a page or whose script opens a dialog or popover looks at rest as it does live, also after others were used; six at most, near the view (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1200, height: 700 },
      });
      await hearSettled(page);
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
      await mount(page, { touch: false, pages: first });
      await page.mouse.move(1190, 690);
      const live = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-revealed="true"]')].map(
            (each) => each.dataset.pageKey,
          ),
        );
      const drawn = async () => {
        const all = [];
        for (const key of keys) {
          const box = await page
            .locator(`[data-page-key="${key}"]`)
            .boundingBox();
          all.push(await settledColourAt(page, box.x + 20, box.y + 150));
        }
        return all;
      };
      const settled = () =>
        page.waitForFunction(
          (want) =>
            [...document.querySelectorAll(".cpc-canvas iframe")].length ===
              want &&
            document.querySelectorAll('[data-revealed="true"]').length === want,
          keys.length,
          { timeout: 15_000 },
        );
      await settled();
      assert.deepEqual((await live()).sort(), [...keys].sort());
      assert.deepEqual(await drawn(), colours);
      // Asking what its animation leaves starts none of its transitions.
      const slides = await (
        await page.waitForSelector('[data-page-key="slides"] iframe')
      ).contentFrame();
      assert.equal(await slides.evaluate(() => window.begun), 0);
      const box = await page.locator('[data-page-key="one"]').boundingBox();
      await page.mouse.click(box.x + 100, box.y + 150);
      await page.waitForSelector('[data-page-key="one"][data-revealed="true"]');
      await page.mouse.move(1190, 690);
      assert.deepEqual(await drawn(), colours);

      // Eight of a kind: six live, and the ones the view leaves are let go.
      await mount(page, {
        touch: false,
        pages: Array.from({ length: 8 }, (_, n) =>
          one(`f${n}`, kinds.fades, n),
        ).concat(one("far", kinds.fades, 8, { x: 0, y: 4000 })),
      });
      await page.waitForFunction(
        () => document.querySelectorAll('[data-revealed="true"]').length === 6,
      );
      assert.equal(await page.locator(".cpc-canvas iframe").count(), 6);
      assert.equal((await live()).includes("far"), false);
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 1, x: 0, y: -3900 })),
      );
      await page.waitForFunction(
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
      await mount(page, { touch: false, pages: [one("opens", opens, 0)] });
      await liveOneSettled(page);
      const frame = await (
        await page.waitForSelector('[data-revealed="true"] iframe')
      ).contentFrame();
      assert.equal(await frame.evaluate(() => scrollY), 500);
    } finally {
      await browser.close();
    }
  });

  test(`${name}: a page that styles every scrollbar is laid out as wide live as in its twin (#33435)`, async () => {
    const browser = await engine.launch({
      ignoreDefaultArgs: ["--hide-scrollbars"],
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 600 },
      });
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
      const width = (root) => root.querySelector("#tall").offsetWidth;
      await mount(page, config(false));
      const twin = await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="plan-canvas-twin"]')
            ?.shadowRoot?.querySelector("#tall")?.offsetWidth,
      );
      await page.evaluate((c) => window.__update(c), config(true));
      const frame = await (
        await page.waitForSelector('[data-revealed="true"] iframe')
      ).contentFrame();
      assert.equal(await twin.jsonValue(), 300);
      assert.equal(await frame.evaluate(`(${width})(document)`), 300);
    } finally {
      await browser.close();
    }
  });

  test(`${name}: on a dark or light canvas, a twin takes no colour, font or scheme from the page around it, so it starts from what its frame does, backdrop included; a design's own dark, by meta or CSS, is kept (#30019)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
      });
      const PROPS = ["color"];
      const FIELD = ["color", "background-color"];
      const read = async (style) => {
        const out = {};
        for (const { key } of SCHEME_PAGES)
          out[key] = {
            text: await style(key, "#p", PROPS),
            field: await style(key, "#i", FIELD),
          };
        return out;
      };
      // Dark, light, and dark only once the twins are drawn (a theme
      // switched under them).
      for (const scheme of ["dark", "light", "dark later"]) {
        const later = scheme === "dark later";
        await mount(page, { pool: 0, pages: SCHEME_PAGES }, () =>
          later ? undefined : schemeHost(page, scheme),
        );
        if (later) {
          for (const { key } of SCHEME_PAGES)
            await page.waitForSelector(settledTwin(key));
          await schemeHost(page, "dark");
        }
        for (const { key } of SCHEME_PAGES)
          await page.waitForSelector(settledTwin(key));
        const twins = await read(async (key, sel, props) => {
          const element = await page.evaluateHandle(
            ([k, s]) =>
              document
                .querySelector(
                  `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
                )
                .shadowRoot.querySelector(s),
            [key, sel],
          );
          return element.evaluate(STYLE_OF, props);
        });
        for (const { key } of SCHEME_PAGES)
          twins[key].backdrop = await cornerColour(page, key);
        await mount(
          page,
          {
            pool: 6,
            pages: SCHEME_PAGES.map((p) => ({ ...p, pinnedLive: true })),
          },
          () => schemeHost(page, later ? "dark" : scheme),
        );
        for (const { key } of SCHEME_PAGES)
          await page.waitForSelector(
            `[data-page-key="${key}"][data-revealed="true"]`,
          );
        const lives = await read(async (key, sel, props) => {
          const frame = await (
            await page.$(`iframe[title="${key}"]`)
          ).contentFrame();
          return frame.$eval(sel, STYLE_OF, props);
        });
        for (const { key } of SCHEME_PAGES)
          lives[key].backdrop = await cornerColour(page, key);
        // Its text, field and what is drawn behind the page: a frame whose
        // scheme is not the canvas's draws its own backdrop.
        assert.deepEqual(twins, lives, `${scheme} canvas`);
        if (scheme !== "light") {
          // Not the canvas's: the plain design's text is not its grey, nor
          // its field the dark one, nor its backdrop the dark box.
          assert.notEqual(twins.plain.text.color, "rgba(120, 120, 120, 0.3)");
          assert.notEqual(
            twins.plain.field["background-color"],
            twins.meta.field["background-color"],
          );
          assert.notEqual(twins.plain.backdrop, "20,20,20");
        } else assert.notEqual(twins.meta.backdrop, "255,255,255");
      }
    } finally {
      await browser.close();
    }
  });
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
 * In page, for each of `pages`: the colour at its box's empty corner and its
 * words' colour, as its twin (`live` false) or its live frame draws them.
 */
async function drawnAs(page, pages, live) {
  const out = {};
  for (const { key } of pages) {
    await page.waitForSelector(
      live
        ? `[data-page-key="${key}"][data-revealed="true"]`
        : settledTwin(key),
    );
    const text = live
      ? await (
          await (await page.$(`iframe[title="${key}"]`)).contentFrame()
        ).$eval("#p", (p) => getComputedStyle(p).color)
      : await page.evaluate(
          (k) =>
            getComputedStyle(
              document
                .querySelector(
                  `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
                )
                .shadowRoot.querySelector("#p"),
            ).color,
          key,
        );
    // Its words, as drawn: the box's top-left corner, where they are.
    const box = await page.locator(`[data-page-key="${key}"]`).boundingBox();
    const words = (
      await page.screenshot({
        clip: {
          x: box.x,
          y: box.y,
          width: Math.round(box.width * 0.4),
          height: Math.round(box.height * 0.3),
        },
      })
    ).toString("base64");
    out[key] = { backdrop: await cornerColour(page, key), text, words };
  }
  return out;
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: with the hosts' paper, a design that paints no background looks the same as a twin and live on a dark, an unschemed dark and a light canvas; a dark one is not white live and its words keep their weight, a plain one is white wherever the host sets no scheme, and a light canvas draws as before (#30289)`, async () => {
    const browser = await engine.launch();
    try {
      for (const host of ["dark", "unschemed", "light"]) {
        const page = await browser.newPage({
          viewport: { width: 1600, height: 600 },
          colorScheme: host === "light" ? "light" : "dark",
        });
        const theme = () =>
          host === "dark"
            ? schemeHost(page, "dark")
            : host === "unschemed"
              ? unschemedDarkHost(page)
              : undefined;
        const draw = async (paper, live, scale = 1) => {
          await mount(
            page,
            {
              pool: live ? 6 : 0,
              paper,
              pages: PAPER_PAGES.map((p) => ({ ...p, pinnedLive: live })),
            },
            theme,
            scale,
          );
          const drawn = await drawnAs(page, PAPER_PAGES, live);
          const words = {};
          for (const key of Object.keys(drawn)) {
            words[key] = drawn[key].words;
            delete drawn[key].words;
          }
          return { seen: drawn, words };
        };
        const { seen: twins } = await draw("page", false);
        const { seen: lives } = await draw("page", true);
        const WHITE = { backdrop: "255,255,255", text: "rgb(0, 0, 0)" };
        if (host === "unschemed")
          // #29251 stays fixed, twin and live: a plain design is black on
          // white where the host's dark theme sets no scheme.
          assert.deepEqual(
            { twin: twins.plain, live: lives.plain },
            { twin: WHITE, live: WHITE },
            `${host}: plain`,
          );
        assert.deepEqual(twins, lives, `${host} canvas: twin and live`);
        if (host === "dark") {
          // The dark designs are the dark box's, white words on it.
          for (const key of ["meta", "both", "css"])
            assert.deepEqual(
              lives[key],
              { backdrop: "20,20,20", text: "rgb(255, 255, 255)" },
              `${host}: ${key}`,
            );
          assert.deepEqual(lives.plain, WHITE, `${host}: plain`);
        }
        // The words keep their weight when they go live: a transparent frame
        // draws them heavier than the twin, which draws them over the opaque
        // box (at half size, 26–42% more ink). The ink, not a pixel count, is
        // compared: how a machine antialiases text can differ between a frame
        // and its twin without changing its weight.
        const twinWords = (await draw("page", false, 0.5)).words;
        const liveWords = (await draw("page", true, 0.5)).words;
        for (const key of Object.keys(twinWords)) {
          const ratio =
            (await wordsInk(page, liveWords[key])) /
            (await wordsInk(page, twinWords[key]));
          assert.ok(
            Math.abs(ratio - 1) < 0.1,
            `${host}: ${key}'s words carry ${ratio.toFixed(3)}× their twin's ink live`,
          );
        }
        if (host === "light")
          // As with the fixed white paper of before.
          assert.deepEqual(
            lives,
            (await draw("white", true)).seen,
            "light: as before",
          );
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
}

test("Chromium: five script-rendered designs are baked one hidden frame at a time, each drawn as a twin from its DOM (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    const scripted = (n) =>
      `<!doctype html><html><head><style>h2{color:rgb(0,128,0)}</style></head><body><div id="root"></div><script>setTimeout(function(){document.getElementById("root").innerHTML="<h2>Baked ${n}</h2>"},150)</script></body></html>`;
    await page.goto(pageUrl);
    await page.evaluate(() => {
      window.__most = 0;
      new MutationObserver(() => {
        window.__most = Math.max(
          window.__most,
          document.querySelectorAll("iframe").length,
        );
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.evaluate((c) => window.__mount(c), {
      pool: 0,
      fallbackMs: 4000,
      pages: Array.from({ length: 5 }, (_, n) => ({
        key: `s${n}`,
        title: `Scripted ${n}`,
        html: scripted(n),
        viewport: { width: 300, height: 200 },
        placement: { x: n * 340, y: 0 },
      })),
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.6, x: 0, y: 40 })),
    );
    await page.waitForFunction(
      () =>
        [
          ...document.querySelectorAll('[data-testid="plan-canvas-twin"]'),
        ].filter((h) => /Baked \d/.test(h.shadowRoot?.textContent ?? ""))
          .length === 5 &&
        // The last bake ends once its page has settled.
        document.querySelectorAll("iframe").length === 0,
      null,
      { timeout: 20_000 },
    );
    assert.equal(await page.evaluate(() => window.__most), 1);
    assert.equal(await page.locator("iframe").count(), 0);
    assert.deepEqual(await twinStyle(page, "s3", "h2", ["color"]), {
      color: "rgb(0, 128, 0)",
    });
  } finally {
    await browser.close();
  }
});

const TOGGLE = `<!doctype html><html><head><style>body{margin:0;font:20px sans-serif;background:#fff} button{display:block;width:200px;height:60px;margin:20px}</style></head><body>
<button id="b" onclick="document.getElementById('s').textContent='On'">Toggle</button><p id="s">Off</p></body></html>`;

const FORM = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:200px;height:32px}</style></head><body><input id="i" aria-label="Name"><p id="s">Short</p></body></html>`;

/** The frame of the page `key`, as Playwright drives it. */
async function frameOfPage(page, key) {
  const handle = await page.waitForSelector(`[data-page-key="${key}"] iframe`);
  return handle.contentFrame();
}

test("Chromium: a live page that grows long after it was last used keeps that size, and that DOM, as its twin when it is let go (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    // No declared viewport: each page is as tall as its content says.
    await mount(page, {
      pool: 1,
      pages: [
        { key: "a", title: "A", html: FORM, placement: { x: 0, y: 0 } },
        { key: "b", title: "B", html: FORM, placement: { x: 2400, y: 0 } },
      ],
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.3, x: 0, y: 40 })),
    );
    await page.waitForSelector('[data-testid="plan-canvas"][data-scale="0.3"]');
    const at = async (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    const boxA = await at("a");
    await page.mouse.move(boxA.x + 20, boxA.y + 20);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');
    const before = await at("a");
    // The snapshots the canvas hears from a's frame.
    await page.evaluate(() => {
      window.__grown = false;
      window.addEventListener("message", (event) => {
        if (
          event.data?.type === "cp-plan-dom-snapshot" &&
          event.data.html.includes("Loaded later")
        )
          window.__grown = true;
      });
    });
    const frame = await frameOfPage(page, "a");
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
    await page.waitForFunction(
      (h) =>
        document.querySelector('[data-page-key="a"]').getBoundingClientRect()
          .height >
        h + 150,
      before.height,
    );
    // Its DOM follows the growth, though nobody used the page.
    await page.waitForFunction(() => window.__grown === true);
    const live = await at("a");
    // The pointer reaches for b: a is let go.
    const boxB = await at("b");
    await page.mouse.move(boxB.x + 20, boxB.y + 20);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="a"] iframe'),
    );
    const twin = await at("a");
    // The same box at the swap (to a fraction of a screen pixel: 30% of a
    // content px rounds differently).
    for (const side of ["x", "y", "width", "height"])
      assert.ok(
        Math.abs(twin[side] - live[side]) < 0.5,
        `${side}: ${live[side]} → ${twin[side]}`,
      );
    const tall = await page.evaluate(
      () =>
        document
          .querySelector('[data-page-key="a"] [data-testid="plan-canvas-twin"]')
          ?.shadowRoot?.querySelector("#tall")?.textContent ?? null,
    );
    assert.equal(tall, "Loaded later");
  } finally {
    await browser.close();
  }
});

const WRAP = `<!doctype html><html><head><style>body{margin:0;font:16px/20px sans-serif;background:#fff} p{margin:0 8px}</style></head><body><p>${"Words that wrap to more lines as the page narrows. ".repeat(60)}</p></body></html>`;

test("Chromium: a page let go keeps its frame's size, but takes its twin's once the canvas width changes, and the swap back moves nothing (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, {
      pool: 1,
      pages: [
        { key: "a", title: "A", html: WRAP, placement: { x: 0, y: 0 } },
        { key: "b", title: "B", html: FORM, placement: { x: 0, y: 2400 } },
      ],
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.3, x: 0, y: 40 })),
    );
    await page.waitForSelector('[data-testid="plan-canvas"][data-scale="0.3"]');
    const at = async (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    const boxA = await at("a");
    await page.mouse.move(boxA.x + 20, boxA.y + 20);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');
    // Let go for b.
    const boxB = await at("b");
    await page.mouse.move(boxB.x + 20, boxB.y + 20);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="a"] iframe'),
    );
    const wide = await at("a");
    // The canvas narrows: the page wraps to more lines.
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForFunction(
      (h) =>
        document.querySelector('[data-page-key="a"]').getBoundingClientRect()
          .height >
        h + 20,
      wide.height,
    );
    // The box is the twin's content's, not the wide frame's old height.
    const drawn = await page.evaluate(() => {
      const box = document.querySelector('[data-page-key="a"]');
      const twin = box.querySelector('[data-testid="plan-canvas-twin"]');
      const body = twin.shadowRoot.querySelector("p");
      return {
        box: box.getBoundingClientRect().height,
        content: body.getBoundingClientRect().height,
      };
    });
    assert.ok(
      Math.abs(drawn.box - drawn.content) < 2,
      `box ${drawn.box}, twin content ${drawn.content}`,
    );
    // Wide again, then narrow again: the twin's measure stays the page's,
    // back at the frame's old width too.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(
      (h) =>
        document.querySelector('[data-page-key="a"]').getBoundingClientRect()
          .height <
        h - 20,
      drawn.box,
    );
    const back = await page.evaluate(() => {
      const box = document.querySelector('[data-page-key="a"]');
      const twin = box.querySelector('[data-testid="plan-canvas-twin"]');
      return {
        box: box.getBoundingClientRect().height,
        content: twin.shadowRoot.querySelector("p").getBoundingClientRect()
          .height,
      };
    });
    assert.ok(
      Math.abs(back.box - back.content) < 2,
      `box ${back.box}, twin content ${back.content}`,
    );
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForFunction(
      (h) =>
        document.querySelector('[data-page-key="a"]').getBoundingClientRect()
          .height >
        h + 20,
      back.box,
    );
    // Back to a: its frame measures at the new width, and the box holds.
    const narrow = await at("a");
    await page.evaluate(() => {
      window.__heights = [];
      const box = document.querySelector('[data-page-key="a"]');
      const step = () => {
        window.__heights.push(box.getBoundingClientRect().height);
        window.__raf = requestAnimationFrame(step);
      };
      step();
    });
    await page.mouse.move(narrow.x + 20, narrow.y + 20);
    await page.waitForSelector(
      '[data-page-key="a"][data-revealed="true"] iframe',
    );
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const heights = await page.evaluate(() => {
      cancelAnimationFrame(window.__raf);
      return window.__heights;
    });
    for (const h of heights)
      assert.ok(Math.abs(h - narrow.height) < 1, `${narrow.height} → ${h}`);
  } finally {
    await browser.close();
  }
});

const ROWS = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} button{margin:20px} .row{height:300px;background:#eef}</style></head><body><button id="add">Add row</button><div id="rows"></div><script>document.getElementById("add").addEventListener("click", () => { const row = document.createElement("div"); row.className = "row"; row.textContent = "Row " + (document.querySelectorAll(".row").length + 1); document.getElementById("rows").appendChild(row); });</script></body></html>`;

test("Chromium: a page its script grew is let go as its grown twin, and a new frame (which a restore cannot grow again) does not shrink the box at the swap (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, {
      pool: 1,
      pages: [
        { key: "a", title: "A", html: ROWS, placement: { x: 0, y: 0 } },
        { key: "b", title: "B", html: FORM, placement: { x: 2400, y: 0 } },
      ],
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.3, x: 0, y: 40 })),
    );
    await page.waitForSelector('[data-testid="plan-canvas"][data-scale="0.3"]');
    const at = async (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    const boxA = await at("a");
    await page.mouse.move(boxA.x + 20, boxA.y + 10);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');
    const before = await at("a");
    await page.evaluate(() => {
      window.__grown = false;
      window.addEventListener("message", (event) => {
        if (
          event.data?.type === "cp-plan-dom-snapshot" &&
          event.data.html.includes("Row 1")
        )
          window.__grown = true;
      });
    });
    // Pressed by a script: a person's press would keep the page live (#33435).
    await (
      await frameOfPage(page, "a")
    ).evaluate(() => document.getElementById("add").click());
    await page.waitForFunction(
      (h) =>
        document.querySelector('[data-page-key="a"]').getBoundingClientRect()
          .height >
        h + 50,
      before.height,
    );
    await page.waitForFunction(() => window.__grown === true);
    // Let go for b: its twin is the grown DOM, in the grown box.
    const boxB = await at("b");
    await page.mouse.move(boxB.x + 20, boxB.y + 20);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="a"] iframe'),
    );
    const grown = await at("a");
    assert.ok(grown.height > before.height + 50);
    await page.evaluate(() => {
      window.__heights = [];
      const box = document.querySelector('[data-page-key="a"]');
      const step = () => {
        window.__heights.push(box.getBoundingClientRect().height);
        window.__raf = requestAnimationFrame(step);
      };
      step();
    });
    // Back to a: a new frame of its HTML, without the row.
    await page.mouse.move(grown.x + 20, grown.y + 20);
    await page.waitForSelector(
      '[data-page-key="a"][data-revealed="true"] iframe',
    );
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const heights = await page.evaluate(() => {
      cancelAnimationFrame(window.__raf);
      return window.__heights;
    });
    assert.ok(heights.length > 1);
    for (const h of heights)
      assert.ok(Math.abs(h - grown.height) < 1, `${grown.height} → ${h}`);
  } finally {
    await browser.close();
  }
});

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
  test(`Chromium: a design whose script appends a row ${when} is drawn as a twin with that row (baked), and keeps its box when it goes live (#30016)`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      const config = (pool) => ({
        pool,
        pages: [
          { key: "a", title: "A", html, placement: { x: 0, y: 0 } },
          { key: "b", title: "B", html: FORM, placement: { x: 2400, y: 0 } },
        ],
      });
      // No live frames: only the Baker draws a.
      await mount(page, config(0));
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 0.3, x: 0, y: 40 })),
      );
      await page.waitForSelector(
        '[data-testid="plan-canvas"][data-scale="0.3"]',
      );
      await page.waitForFunction(
        () =>
          document
            .querySelector(
              '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
            )
            ?.shadowRoot?.textContent.includes("Appended row") &&
          !document.querySelector('[data-page-key="a"] iframe'),
      );
      const at = async (key) =>
        page.locator(`[data-page-key="${key}"]`).boundingBox();
      const baked = await at("a");
      // One live frame allowed now; the pointer reaches for a.
      await page.evaluate((c) => window.__update(c), config(1));
      await page.evaluate(() => {
        window.__heights = [];
        const box = document.querySelector('[data-page-key="a"]');
        const step = () => {
          window.__heights.push(box.getBoundingClientRect().height);
          window.__raf = requestAnimationFrame(step);
        };
        step();
      });
      await page.mouse.move(baked.x + 20, baked.y + 20);
      await page.waitForSelector(
        '[data-page-key="a"][data-revealed="true"] iframe',
      );
      const frame = await frameOfPage(page, "a");
      await frame.waitForFunction(
        () => document.querySelector(".late") !== null,
      );
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
          ),
      );
      const heights = await page.evaluate(() => {
        cancelAnimationFrame(window.__raf);
        return window.__heights;
      });
      assert.ok(heights.length > 1);
      for (const h of heights)
        assert.ok(Math.abs(h - baked.height) < 1, `${baked.height} → ${h}`);
    } finally {
      await browser.close();
    }
  });

test("Chromium: Tab reaches a twin, which makes its design live and hands the focus to its frame; focus moving from frame to frame is said by the pages (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    // Every focus change the pages say, from the start.
    await page.addInitScript(() => {
      window.__focus = [];
      window.addEventListener("message", (event) => {
        if (event.data?.type !== "cp-plan-focus") return;
        const frame = [...document.querySelectorAll("iframe")].find(
          (each) => each.contentWindow === event.source,
        );
        window.__focus.push(`${frame?.title}:${event.data.focused}`);
      });
    });
    await mount(page, {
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
    const standIn = await page.waitForFunction(() => {
      const twins = document.querySelectorAll(
        '[data-testid="plan-canvas-twin"][role="button"]',
      );
      return twins.length === 3 && twins[0].getAttribute("aria-label");
    });
    const target = await standIn.jsonValue();
    const inFrame = (key) =>
      page.evaluate(
        (k) =>
          document.activeElement ===
          document.querySelector(`[data-page-key="${k}"] iframe`),
        key,
      );
    // Tab as far as the target's twin, which makes it live and hands the focus
    // on to its frame.
    const reached = () =>
      page.evaluate(
        (k) =>
          document.activeElement?.matches(
            `[data-page-key="${k}"] :is(iframe, [data-testid="plan-canvas-twin"])`,
          ) === true,
        target,
      );
    for (let n = 0; n < 12 && !(await reached()); n += 1)
      await page.keyboard.press("Tab");
    await page.waitForSelector(
      `[data-page-key="${target}"][data-revealed="true"]`,
    );
    assert.equal(await inFrame(target), true);
    // From the target's frame, the pointer rests on another page, which makes
    // it live too, and clicks into its input: the
    // window hears no focus or blur, and Chromium's document keeps naming
    // the first frame, so each page says it.
    const other = await page.evaluate(
      (k) =>
        [...document.querySelectorAll("[data-page-key]")]
          .map((el) => el.dataset.pageKey)
          .find((key) => key !== k),
      target,
    );
    const box = await page.locator(`[data-page-key="${other}"]`).boundingBox();
    await page.mouse.move(box.x + 60, box.y + 36);
    await page.waitForSelector(
      `[data-page-key="${other}"][data-revealed="true"] iframe`,
    );
    const from = await page.evaluate(() => window.__focus.length);
    await page.mouse.click(box.x + 60, box.y + 36);
    await page.waitForFunction(
      ([o, start]) => window.__focus.slice(start).includes(`${o}:true`),
      [other, from],
    );
    const said = await page.evaluate(
      (start) => window.__focus.slice(start),
      from,
    );
    assert.ok(said.includes(`${target}:false`), said.join(" "));
    assert.equal(said.at(-1), `${other}:true`);
  } finally {
    await browser.close();
  }
});

const LONG = `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:90px;overflow:auto}</style></head><body><div id="area">${"<p>Inner</p>".repeat(20)}</div>${Array.from({ length: 60 }, (_, i) => `<p>Line ${i + 1}</p>`).join("")}</body></html>`;

const HELD = `<img alt="" src="https://held.test/a.svg" style="position:absolute">`;

/** Designs in a pool of one, and what is done and seen with a mouse. One may be
 *  held live, as the one being edited is (`pinned`). */
async function scrolling(engine, designs, run, pinned, launch) {
  const { held = false, ...options } = launch ?? {};
  const browser = await engine.launch(options);
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    // A design with `HELD` in it loads for as long as this picture is held.
    let answer = () => {};
    let answered = Promise.resolve();
    const hold = () => {
      answered = new Promise((resolve) => (answer = resolve));
    };
    await page.route("https://held.test/**", async (route) => {
      await answered;
      await route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" });
    });
    if (held) hold();
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__said = [];
      window.addEventListener("message", (event) => {
        const frame = [...document.querySelectorAll("iframe")].find(
          (each) => each.contentWindow === event.source,
        );
        const type = String(event.data?.type);
        if (/scrolled|dom-snapshot|changed|wheel/.test(type))
          window.__said.push({
            type,
            key: frame?.closest("[data-page-key]")?.dataset.pageKey,
            scroll: event.data.scroll,
            place: event.data.place,
            settled: event.data.settled,
            changed: event.data.changed,
            owner: event.data.owner,
          });
      });
    });
    const viewport = { width: 300, height: 300 };
    await mount(page, {
      pool: 1,
      pages: Object.entries(designs).map(([key, html]) => ({
        key,
        title: key,
        html,
        viewport,
        pinnedLive: key === pinned,
      })),
    });
    const live = (key) =>
      page.waitForSelector(
        `[data-page-key="${key}"][data-revealed="true"] iframe`,
      );
    const boxOf = (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    /** Rests the pointer on a design, over its lines or its scroll area. */
    const reach = async (key, y = 200) => {
      const box = await boxOf(key);
      await page.mouse.move(box.x + 40, box.y + y);
      await page.mouse.move(box.x + 44, box.y + y);
      const frame = await (await live(key)).contentFrame();
      // Drawn over its still copy, two frames later: a wheel before that can
      // be lost on a slow machine.
      await page.waitForFunction(
        (k) =>
          document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          )?.style.visibility === "hidden",
        key,
      );
      return frame;
    };
    const leave = () => page.mouse.move(1279, 799);
    /** Waits until it is at rest, then how far its still copy is scrolled. */
    const still = async (key) => {
      await page.waitForFunction(
        (k) =>
          !document.querySelector(`[data-page-key="${k}"] iframe`) &&
          document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          )?.style.visibility !== "hidden",
        key,
      );
      return page.evaluate((k) => {
        const root = document.querySelector(
          `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
        ).shadowRoot;
        return {
          // The page's own place, and its body's when that is what scrolls.
          y:
            Math.abs(
              parseFloat(
                root.querySelector("[data-cp-twin-box]").style.top || "0",
              ),
            ) + root.querySelector("cp-page-body").scrollTop,
          drawn:
            root.host.getBoundingClientRect().top -
            root
              .querySelector("cp-page-body p, cp-page-body div")
              ?.getBoundingClientRect().top,
          x: -parseFloat(
            root.querySelector("[data-cp-twin-box]").style.left || "0",
          ),
          inner: root.querySelector("#area")?.scrollTop ?? 0,
        };
      }, key);
    };
    const lastSaid = (key) =>
      page.evaluate(
        (k) =>
          window.__said
            .filter(
              (each) => each.type === "cp-plan-scrolled" && each.key === k,
            )
            .at(-1)?.scroll ?? null,
        key,
      );
    const count = (type) =>
      page.evaluate(
        (t) => window.__said.filter((each) => each.type === t).length,
        type,
      );
    const at = (frame, y) =>
      frame.waitForFunction((least) => window.scrollY >= least, y);

    await run({
      page,
      reach,
      leave,
      still,
      lastSaid,
      count,
      at,
      boxOf,
      hold,
      answer: () => answer(),
    });
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a design only scrolled keeps its place at rest and once live again, however soon the pointer leaves it, and is not held as changed (#33435)`, () =>
    scrolling(engine, { a: LONG, b: LONG }, async (canvas) => {
      const { page, reach, leave, still, lastSaid, count, at, boxOf } = canvas;
      // Its page has settled, so nothing but the scroll is left to say.
      let frame = await reach("a");
      await page.waitForFunction(() =>
        window.__said.some((each) => each.settled === true),
      );
      const copies = await count("cp-plan-dom-snapshot");
      // Left while it still scrolls. Each drawn frame is watched: no still
      // copy at the top is ever seen.
      await page.evaluate(() => {
        window.__tops = [];
        const look = () => {
          const box = document.querySelector('[data-page-key="a"]');
          const twin = box.querySelector('[data-testid="plan-canvas-twin"]');
          if (twin && twin.style.visibility !== "hidden")
            window.__tops.push(
              twin.shadowRoot.querySelector("[data-cp-twin-box]").style.top,
            );
          window.__look = requestAnimationFrame(look);
        };
        look();
      });
      for (let n = 0; n < 4; n += 1) await page.mouse.wheel(0, 120);
      await at(frame, 60);
      await leave();
      const left = await still("a");
      assert.ok(left.y > 0, `at rest at ${left.y}`);
      assert.equal(left.y, (await lastSaid("a")).y);
      const tops = await page.evaluate(() => {
        cancelAnimationFrame(window.__look);
        return window.__tops;
      });
      assert.deepEqual(
        tops.filter((top) => top === "" || top === "0px"),
        [],
      );
      assert.equal(await count("cp-plan-dom-snapshot"), copies);
      assert.equal(
        await page.evaluate(() =>
          window.__said.some((each) => each.changed === true),
        ),
        false,
      );

      // A message of the frame that went, heard late, moves nothing. Nor is
      // where the canvas put its new frame said back to it.
      const said = await count("cp-plan-scrolled");
      frame = await reach("a");
      await frame.waitForFunction((y) => window.scrollY === y, left.y);
      assert.equal(await count("cp-plan-scrolled"), said);
      await page.evaluate(() => {
        window.__gone = document.querySelector(
          '[data-page-key="a"] iframe',
        ).contentWindow;
      });
      await leave();
      assert.equal((await still("a")).y, left.y);
      await page.evaluate(() => {
        const data = {
          type: "cp-plan-scrolled",
          scroll: { x: 0, y: 5, inner: [] },
        };
        const late = (source) =>
          window.dispatchEvent(new MessageEvent("message", { source, data }));
        // WebKit gives such a message no source.
        try {
          late(window.__gone);
        } catch {
          late(null);
        }
      });
      assert.equal((await still("a")).y, left.y);

      // Scrolled back to its top, it stays there.
      frame = await reach("a");
      await frame.waitForFunction((y) => window.scrollY === y, left.y);
      await page.mouse.wheel(0, -4_000);
      await frame.waitForFunction(() => window.scrollY === 0);
      await page.waitForFunction(
        () =>
          window.__said
            .filter((each) => each.type === "cp-plan-scrolled")
            .at(-1)?.scroll.y === 0,
      );
      await leave();
      assert.equal((await still("a")).y, 0);
      frame = await reach("a");
      assert.equal(await frame.evaluate(() => window.scrollY), 0);
      assert.equal(
        await page.evaluate(() =>
          window.__said.some((each) => each.changed === true),
        ),
        false,
      );
    }));

  test(
    `${name}: two designs scrolled in quick succession, the second in its own list, each keep their place (#33435)`,
    withListWheel(engine, () =>
      scrolling(engine, { a: LONG, b: LONG }, async (canvas) => {
        const { page, reach, leave, still, at, boxOf } = canvas;
        const frame = await reach("a");
        await page.mouse.wheel(0, 120);
        await at(frame, 40);
        const other = await reach("b", 45);
        await page.mouse.wheel(0, 120);
        await other.waitForFunction(
          () => document.getElementById("area").scrollTop > 40,
        );
        await leave();
        const [a, b] = [await still("a"), await still("b")];
        assert.ok(a.y >= 40, `a at rest at ${a.y}`);
        assert.equal(a.inner, 0);
        assert.equal(b.y, 0);
        assert.ok(b.inner > 0, `b's area at rest at ${b.inner}`);
        const again = await reach("b");
        await again.waitForFunction(
          (top) => document.getElementById("area").scrollTop === top,
          b.inner,
        );
        assert.equal(await again.evaluate(() => window.scrollY), 0);
        const inB = await boxOf("b");
        await page.mouse.move(inB.x + 40, inB.y + 45);
        await page.mouse.wheel(0, -400);
        await again.waitForFunction(
          () => document.getElementById("area").scrollTop === 0,
        );
        await leave();
        assert.equal((await still("b")).inner, 0);
        assert.equal(
          await page.evaluate(() =>
            window.__said.some((each) => each.changed === true),
          ),
          false,
        );
      }),
    ),
  );

  for (const [what, html] of [
    [
      "that never finishes loading",
      LONG.replace(
        "<body>",
        '<body><img style="position:absolute" src="https://slow.test/a.png">',
      ),
    ],
    [
      "too large to say its page",
      LONG.replace("</body>", `<!--${"x".repeat(2_100_000)}--></body>`),
    ],
    [
      "that scrolls its body",
      LONG.replace(
        "<style>",
        "<style>html{height:100%;overflow:hidden}body{height:100%;overflow:auto}",
      ),
    ],
    [
      "that draws its lines late",
      `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body><p>First</p><script>addEventListener("load",()=>setTimeout(()=>document.body.insertAdjacentHTML("beforeend","<p>Line</p>".repeat(60)),1500))</script></body></html>`,
    ],
  ])
    test(
      `${name}: a design ${what}, only scrolled, keeps its place (#33435)`,
      (what === "that scrolls its body" ? withListWheel : (_, run) => run)(
        engine,
        () =>
          scrolling(
            engine,
            { a: html },
            async ({ page, reach, leave, still }) => {
              const top = (frame) =>
                frame.evaluate(() =>
                  Math.max(scrollY, document.body.scrollTop),
                );
              const long = (frame) =>
                frame.waitForFunction(
                  () => document.body.querySelectorAll("p").length > 60,
                );
              let frame = await reach("a");
              await long(frame);
              await page.mouse.wheel(0, 120);
              await frame.waitForFunction(
                () => Math.max(scrollY, document.body.scrollTop) >= 100,
              );
              await leave();
              const rest = await still("a");
              assert.ok(rest.y > 0, `at rest at ${rest.y}`);
              // And drawn there: its first line has gone up by as much.
              assert.ok(
                Math.abs(rest.drawn - rest.y) <= 1,
                `drawn at ${rest.drawn}`,
              );
              // Live again and left untouched, twice: it is where it was each time.
              for (let round = 0; round < 2; round += 1) {
                frame = await reach("a");
                await long(frame);
                await frame.waitForFunction(
                  (y) => Math.max(scrollY, document.body.scrollTop) === y,
                  rest.y,
                );
                await leave();
                assert.equal((await still("a")).y, rest.y);
              }
            },
          ),
      ),
    );

  test(`${name}: a design scrolled sideways keeps its place (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace(
          "<body>",
          `<body><div style="width:900px;height:30px;display:flex">${"<button style='width:100px'>Go</button>".repeat(9)}</div><script>document.querySelectorAll("button").forEach((button, n) => { button.onclick = () => { window.pressed = n; }; });</script>`,
        ),
      },
      async ({ page, reach, leave, still, boxOf }) => {
        let frame = await reach("a");
        await page.mouse.wheel(120, 0);
        await frame.waitForFunction(() => scrollX >= 100);
        await leave();
        const { x } = await still("a");
        assert.ok(x > 0, `at rest at ${x}`);
        frame = await reach("a");
        await frame.waitForFunction((at) => scrollX === at, x);
        await leave();
        assert.equal((await still("a")).x, x);
        // Pressed at rest: what is drawn there is what is pressed.
        const box = await boxOf("a");
        await page.mouse.click(box.x + 150, box.y + 15);
        frame = await reach("a");
        await frame.waitForFunction(() => window.pressed !== undefined);
        assert.equal(
          await frame.evaluate(() => window.pressed),
          Math.floor((x + 150) / 100),
        );
      },
    ));

  const AREA = (rows, script) =>
    `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:150px;overflow:auto}</style></head><body><div id="area">${rows}</div><p>Below</p><script>const area=document.getElementById("area");${script}</script></body></html>`;
  const ROWS = "<p>Row</p>".repeat(40);
  const areaAt = (frame, top) =>
    frame.waitForFunction(
      (at) => document.getElementById("area").scrollTop === at,
      top,
    );
  test(
    `${name}: a list drawn late keeps its place when its design is pressed to use it again (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            "",
            `addEventListener("load",()=>setTimeout(()=>{area.innerHTML="${ROWS}";area.scrollTop=9999},600))`,
          ),
        },
        async ({ page, reach, leave, still, boxOf }) => {
          const drawn = (frame) =>
            frame.waitForFunction(
              () => document.querySelectorAll("p").length > 40,
            );
          let frame = await reach("a", 60);
          await drawn(frame);
          // It starts at its end: scrolled up from there.
          await page.mouse.wheel(0, -300);
          await frame.waitForFunction(() => {
            const { scrollTop, scrollHeight, clientHeight } =
              document.getElementById("area");
            return scrollTop < scrollHeight - clientHeight - 250;
          });
          await leave();
          const { inner } = await still("a");
          assert.ok(inner > 0, `at rest at ${inner}`);
          const box = await boxOf("a");
          await page.mouse.click(box.x + 40, box.y + 200);
          frame = await (
            await page.waitForSelector('[data-page-key="a"] iframe')
          ).contentFrame();
          await drawn(frame);
          await areaAt(frame, inner);
          await page.waitForFunction(
            (top) =>
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top === top,
            inner,
          );
        },
      ),
    ),
  );

  test(`${name}: a design left scrolled, whose script scrolls it at a click on its still copy, stays where the script put it (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace(
          "</body>",
          '<script>addEventListener("click",()=>scrollTo(0,900))</script></body>',
        ),
        b: LONG,
      },
      async ({ page, reach, leave, still, at, boxOf }) => {
        const click = async (key) => {
          const box = await boxOf(key);
          await page.mouse.click(box.x + 60, box.y + 250);
        };
        const frame = await reach("a");
        await page.mouse.wheel(0, 400);
        await at(frame, 400);
        await click("b");
        await leave();
        assert.equal((await still("a")).y, 400);
        await click("a");
        await at(await reach("a"), 900);
        await click("b");
        await leave();
        assert.equal((await still("a")).y, 900);
      },
    ));

  for (const [when, held] of [
    ["whose script draws 0.7 s after it opens", false],
    ["that waits for a picture", true],
  ])
    test(`${name}: a design ${when} keeps its finished copy and its place when it is clicked and left before it has drawn (#33435)`, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${held ? HELD : ""}<div id="m"><p>Loading</p></div><script>const draw=()=>{m.innerHTML=Array.from({length:60},(_,i)=>"<p>Drawn line "+(i+1)+"</p>").join("")};${held ? 'addEventListener("load",draw)' : "setTimeout(draw,700)"}</script></body></html>`,
          b: LONG,
          c: LONG,
        },
        async ({ page, reach, leave, still, at, boxOf, hold, answer }) => {
          const click = async (key) => {
            const box = await boxOf(key);
            await page.mouse.click(box.x + 60, box.y + 250);
          };
          const drawnLines = () =>
            page.evaluate(
              () =>
                document
                  .querySelector(
                    '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
                  )
                  .shadowRoot.querySelectorAll("p").length,
            );
          const frame = await reach("a");
          await frame.waitForFunction(
            () => document.querySelectorAll("p").length === 60,
          );
          await page.mouse.wheel(0, 400);
          await at(frame, 400);
          await click("b");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
          if (held) hold();
          const from = await page.evaluate(() => window.__said.length);
          await click("a");
          // It has said the page it has so far, the click made again there.
          if (held)
            await page.waitForFunction(
              (start) =>
                window.__said
                  .slice(start)
                  .some(
                    (each) =>
                      each.key === "a" &&
                      each.type === "cp-plan-dom-snapshot" &&
                      !each.settled,
                  ),
              from,
            );
          await click("b");
          await click("c");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
          answer();
          await reach("c");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
        },
      ));

  for (const how of ["rested on", "clicked"])
    test(`${name}: a design ${how}, scrolled and left before it has ever drawn is prepared after all, at the place it was left (#33435)`, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${HELD}<div id="m">${"<p>Words</p>".repeat(40)}</div><script>addEventListener("load",()=>m.insertAdjacentHTML("beforeend","<p>Drawn late</p>"))</script></body></html>`,
          b: LONG,
        },
        async ({ page, reach, still, at, boxOf, answer }) => {
          if (how === "clicked") {
            const box = await boxOf("a");
            await page.mouse.click(box.x + 40, box.y + 200);
          }
          const frame = await reach("a");
          await page.mouse.wheel(0, 400);
          await at(frame, 400);
          const other = await boxOf("b");
          await page.mouse.click(other.x + 60, other.y + 250);
          await page.waitForSelector(
            '[data-page-key="b"][data-revealed="true"] iframe',
          );
          answer();
          await page.waitForFunction(() =>
            document
              .querySelector(
                '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
              )
              ?.shadowRoot.textContent.includes("Drawn late"),
          );
          assert.equal((await still("a")).y, 400);
        },
        undefined,
        { held: true },
      ));

  test(
    `${name}: a list still loading whose scrollbar the person drags stays where they dragged it (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:240px;overflow-y:scroll}#area::-webkit-scrollbar{width:14px}#area::-webkit-scrollbar-thumb{background:#888}</style></head><body>${HELD}<div id="area">${"<p>Row</p>".repeat(30)}</div><script>addEventListener("load",()=>area.insertAdjacentHTML("beforeend","<p>Row</p>".repeat(30)))</script></body></html>`,
          b: LONG,
        },
        async ({ page, reach, still, boxOf, hold, answer }) => {
          const area = (frame) =>
            frame.evaluate(() => document.getElementById("area").scrollTop);
          const drawn = (frame) =>
            frame.waitForFunction(
              () => document.querySelectorAll("p").length === 60,
            );
          let frame = await reach("a", 100);
          await drawn(frame);
          await page.mouse.wheel(0, 1_200);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 1_200,
          );
          const other = await boxOf("b");
          await page.mouse.click(other.x + 60, other.y + 250);
          assert.equal((await still("a")).inner, 1_200);
          // Half its rows are there: as far down as they go, its place owed.
          hold();
          frame = await reach("a", 100);
          assert.equal(await area(frame), 660);
          const box = await boxOf("a");
          const px = box.width / 300;
          await page.mouse.move(box.x + 293 * px, box.y + 210 * px);
          await page.mouse.down();
          await page.mouse.move(box.x + 293 * px, box.y + 110 * px, {
            steps: 5,
          });
          await page.mouse.up();
          // Once the whole drag has arrived: 100 px up a 240 px track, for 900 px
          // of rows, is 375 px from the 660 it was at.
          const left = 285;
          await frame.waitForFunction(
            (top) => document.getElementById("area").scrollTop === top,
            left,
          );
          assert.equal(
            await frame.evaluate(() => document.querySelectorAll("p").length),
            30,
          );
          answer();
          await drawn(frame);
          // Until it has said its settled DOM, which is when a place is given back.
          await page.waitForFunction((top) => {
            const said = window.__said
              .filter((each) => each.type === "cp-plan-dom-snapshot")
              .at(-1);
            return said?.settled && said.scroll.inner[0]?.top === top;
          }, left);
          assert.equal(await area(frame), left);
        },
        undefined,
        { ignoreDefaultArgs: ["--hide-scrollbars"] },
      ),
    ),
  );

  test(
    `${name}: a list that starts at its end stays at the top a person scrolled it to (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        { a: AREA(ROWS, 'addEventListener("load",()=>{area.scrollTop=9999})') },
        async ({ page, reach, leave, still }) => {
          let frame = await reach("a", 60);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop > 500,
          );
          await page.mouse.wheel(0, -4_000);
          await areaAt(frame, 0);
          for (let round = 0; round < 2; round += 1) {
            await leave();
            assert.equal((await still("a")).inner, 0);
            await page.evaluate(() => {
              window.__said.length = 0;
            });
            frame = await reach("a", 60);
            await page.waitForFunction(() =>
              window.__said.some((each) => each.settled === true),
            );
            await areaAt(frame, 0);
          }
        },
      ),
    ),
  );

  test(`${name}: a design the pointer moves onto just as another zoom shows goes live; one a wheel brings under a still pointer rests until the pointer moves a pixel (#33435)`, () =>
    scrolling(
      engine,
      // Wider than the window at 100%, so that a wheel has room to pan.
      Object.fromEntries([..."abcde"].map((key) => [key, `<p>${key}</p>`])),
      async ({ page, boxOf }) => {
        const frames = () =>
          page.evaluate(() =>
            [...document.querySelectorAll("[data-page-key]")]
              .filter((each) => each.querySelector("iframe"))
              .map((each) => each.dataset.pageKey),
          );
        const goesLive = (key) =>
          page.waitForSelector(
            `[data-page-key="${key}"][data-revealed="true"] iframe`,
          );
        // Told as the new scale is on screen, before anything else runs.
        await page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="plan-canvas"]');
          new MutationObserver((_, seen) => {
            seen.disconnect();
            const box = document
              .querySelector('[data-page-key="c"]')
              .getBoundingClientRect();
            canvas.dispatchEvent(
              new PointerEvent("pointermove", {
                bubbles: true,
                pointerType: "mouse",
                clientX: box.x + 40,
                clientY: box.y + 60,
              }),
            );
          }).observe(canvas, { attributeFilter: ["data-scale"] });
          window.__view.update((view) => ({ ...view, scale: 0.5 }));
        });
        await goesLive("c");
        // Still, between two designs. The wheel brings the second under it.
        await page.evaluate(() =>
          window.__view.update((view) => ({ ...view, scale: 1 })),
        );
        await page.waitForSelector(
          '[data-testid="plan-canvas"][data-scale="1"]',
        );
        await page.clock.install();
        const { x, y } = await boxOf("b");
        await page.mouse.move(x - 20, y + 60);
        for (let n = 0; n < 5; n += 1) await page.mouse.wheel(20, 0);
        await page.waitForFunction(
          (left) =>
            document
              .querySelector('[data-page-key="b"]')
              .getBoundingClientRect().x < left,
          x - 90,
        );
        await page.clock.runFor(3_000);
        // (The one the pointer left is at rest too, if the wheel came late.)
        assert.ok(!(await frames()).includes("b"));
        await page.mouse.move(x - 19, y + 60);
        await goesLive("b");
      },
    ));

  test(
    `${name}: a list put back to its top stays there when another is scrolled after it (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(ROWS, "area.scrollTop=9999").replace(
            "<p>Below</p>",
            `<div id="other" style="height:100px;overflow:auto">${ROWS}</div>`,
          ),
        },
        async ({ page, reach, leave, still, boxOf }) => {
          let frame = await reach("a", 60);
          await page.mouse.wheel(0, -4_000);
          await areaAt(frame, 0);
          const box = await boxOf("a");
          await page.mouse.move(box.x + 60, box.y + 200);
          await page.mouse.wheel(0, 90);
          await frame.waitForFunction(
            () => document.getElementById("other").scrollTop >= 90,
          );
          await leave();
          await still("a");
          frame = await reach("a", 60);
          await frame.waitForFunction(
            () => document.getElementById("other").scrollTop >= 90,
          );
          await areaAt(frame, 0);
        },
      ),
    ),
  );

  test(
    `${name}: a list drawn anew after it was scrolled is not put back where it was (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            ROWS,
            'window.redraw=()=>{area.outerHTML=area.outerHTML.replaceAll("Row","New");document.body.style.height="600px"}',
          ),
        },
        async ({ page, reach, leave, still }) => {
          const forget = () =>
            page.evaluate(() => {
              window.__said.length = 0;
            });
          const settled = () =>
            page.waitForFunction(() =>
              window.__said.some((each) => each.settled === true),
            );
          let frame = await reach("a", 60);
          await settled();
          await page.mouse.wheel(0, 120);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 120,
          );
          await page.waitForFunction(() =>
            window.__said.some(({ type }) => type === "cp-plan-scrolled"),
          );
          // It makes the page taller too, which is always said.
          await forget();
          await frame.evaluate(() => window.redraw());
          // No scroll is heard from the new list: the page says it stands at its
          // top, whatever the canvas has kept by now.
          await page.waitForFunction(() => {
            const { place } =
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1) ?? {};
            return place && !(place.inner[0]?.top > 0);
          });
          await leave();
          assert.equal((await still("a")).inner, 0);
          await forget();
          frame = await reach("a", 60);
          await settled();
          await areaAt(frame, 0);
        },
      ),
    ),
  );

  test(`${name}: what is fixed in a design at rest draws nothing and takes no press outside its card, whatever the canvas does (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 700 },
      });
      const ALL =
        "display:block!important;visibility:visible!important;opacity:1!important;position:fixed!important;inset:-1000px!important;margin:0!important;max-width:none!important;max-height:none!important;width:3000px!important;height:3000px!important;z-index:2147483647!important;pointer-events:auto!important;background:rgb(255,0,255)!important;clip-path:none!important";
      const html = `<!doctype html><html><head><style>.x,.x::before{content:"";${ALL}}</style></head><body><div class="x"></div><div style="${ALL}">x</div></body></html>`;
      const seen = () => settledTwin("h");
      // Pixels of its colour in its card and outside it, and what else than
      // its card a press outside it finds.
      const cardAt = () =>
        page.evaluate(() => {
          const { x, y } = document
            .querySelector(
              '[data-page-key="h"] [data-testid="plan-canvas-twin"]',
            )
            .getBoundingClientRect();
          return `${x},${y}`;
        });
      const look = async () => {
        // The canvas may still be moving: a picture it moved in is taken anew.
        let png, before;
        do {
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          before = await cardAt();
          png = (await page.screenshot()).toString("base64");
        } while ((await cardAt()) !== before);
        return page.evaluate(async (b64) => {
          const twin = document.querySelector(
            '[data-page-key="h"] [data-testid="plan-canvas-twin"]',
          );
          const card = twin.getBoundingClientRect();
          const image = new Image();
          image.src = `data:image/png;base64,${b64}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          const { data } = context.getImageData(
            0,
            0,
            image.width,
            image.height,
          );
          const within = (x, y) =>
            x >= card.left - 2 &&
            x <= card.right + 2 &&
            y >= card.top - 2 &&
            y <= card.bottom + 2;
          const found = { inside: 0, outside: 0, pressed: 0 };
          for (let y = 0; y < image.height; y += 1)
            for (let x = 0; x < image.width; x += 1) {
              const at = 4 * (y * image.width + x);
              if (data[at] > 200 && data[at + 1] < 60 && data[at + 2] > 200)
                found[within(x, y) ? "inside" : "outside"] += 1;
              if (x % 25 === 0 && y % 25 === 0 && !within(x, y))
                if (twin.contains(document.elementFromPoint(x, y)))
                  found.pressed += 1;
            }
          return found;
        }, png);
      };
      for (const touch of [false, true]) {
        const pages = [
          // A touch screen keeps one design live, the first of those as much in
          // view: this one, so the other is at rest.
          [
            "n",
            "<!doctype html><html><body>Next</body></html>",
            { x: 640, y: 200 },
          ],
          ["h", html, { x: 300, y: 200 }],
        ].map(([key, html, placement]) => ({
          key,
          title: key,
          html,
          placement,
          viewport: { width: 300, height: 200 },
        }));
        const config = { pool: 0, budget: 1, touch, movable: true, pages };
        // Nowhere near a card: the pointer stays where the last round left it.
        await page.mouse.move(999, 699);
        await mount(page, config);
        await page.waitForSelector(seen());
        const check = async (state) => {
          const { inside, outside, pressed } = await look();
          const where = `${touch ? "touch" : "mouse"}, ${state}`;
          assert.ok(inside > 0, `${where}: nothing drawn`);
          assert.deepEqual(
            { outside, pressed },
            { outside: 0, pressed: 0 },
            where,
          );
        };
        await check("at rest");
        await page.evaluate(() =>
          window.__view.update(() => ({
            fit: false,
            scale: 0.6,
            x: 90,
            y: 70,
          })),
        );
        await check("zoomed out");
        if (touch) continue;
        await page.mouse.move(500, 60);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await check("in a zoom");
        await page.keyboard.up("Control");
        await page.mouse.wheel(30, 20);
        await check("in a pan");
        const handle = await page
          .locator('[data-page-key="h"] .cpc-label-handle')
          .first()
          .boundingBox();
        await page.mouse.move(
          handle.x + handle.width / 2,
          handle.y + handle.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(handle.x + 60, handle.y + 90, { steps: 4 });
        await page.waitForSelector('[data-page-key="h"][data-lifted]');
        await check("lifted");
        await page.mouse.up();
        // Its frame over it, as while it is edited.
        await page.evaluate((c) => window.__update(c), {
          ...config,
          pages: pages.map((each) => ({
            ...each,
            pinnedLive: each.key === "h",
          })),
        });
        await page.waitForSelector('[data-page-key="h"][data-revealed="true"]');
        await check("pinned");
      }
      assert.equal(
        await page.evaluate(() => document.querySelector(":modal")),
        null,
      );
    } finally {
      await browser.close();
    }
  });

  test(`${name}: what is fixed to a design's screen stands at rest where it does live, scrolled or not (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#sticky{position:sticky;top:0;height:20px}#top{position:fixed;top:20px;left:0;right:0;height:20px}#bar{position:fixed;bottom:0;left:0;right:0;height:24px}#add{position:fixed;right:10px;bottom:34px;width:20px;height:20px}#dialog{position:fixed;inset:0;margin:auto;width:100px;height:60px}#wide{width:900px}</style></head><body><div id="sticky"></div>${"<p>Line</p>".repeat(40)}<div id="wide">Wide</div><div id="top"></div><div id="bar"></div><div id="add"></div><div id="dialog"></div></body></html>`,
      },
      async ({ page, reach, leave, still }) => {
        const places = (root, from) =>
          ["sticky", "top", "bar", "add", "dialog"].map((id) => {
            const { x, y, width, height } = root
              .querySelector(`#${id}`)
              .getBoundingClientRect();
            return [id, x - from.x, y - from.y, width, height].map((value) =>
              typeof value === "number" ? Math.round(value) : value,
            );
          });
        const atRest = () =>
          page.evaluate((read) => {
            const twin = document.querySelector(
              '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
            );
            return new Function(`return (${read})`)()(
              twin.shadowRoot,
              twin.getBoundingClientRect(),
            );
          }, String(places));
        const live = (frame) =>
          frame.evaluate(
            (read) =>
              new Function(`return (${read})`)()(document, { x: 0, y: 0 }),
            String(places),
          );
        const untouched = await atRest();
        let frame = await reach("a");
        assert.deepEqual(untouched, await live(frame));
        await page.mouse.wheel(150, 200);
        await frame.waitForFunction(() => scrollX >= 150 && scrollY >= 200);
        await leave();
        const { x, y } = await still("a");
        assert.ok(x >= 150 && y >= 200, `at rest at ${x}, ${y}`);
        const scrolled = await atRest();
        frame = await reach("a");
        await frame.waitForFunction(() => scrollX >= 150 && scrollY >= 200);
        assert.deepEqual(scrolled, await live(frame));
      },
    ));

  test(`${name}: a design at rest is laid out on its screen, as it is live (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}#app{height:100%}#app::after{content:"";display:block;height:900px}#foot{position:absolute;left:0;right:0;bottom:0;height:40px}@property --lead{syntax:"*";inherits:false}#rule{--lead:44px;line-height:var(--lead,20px)}#rule b{display:block;line-height:var(--lead,20px)}#wide{height:20px;@media (max-width:1000px){height:50px}}</style></head><body><div id="app"><div id="wide"></div><div id="rule"><b id="inner">Rule</b></div></div><div id="foot"></div></body></html>`,
      },
      async ({ page, reach }) => {
        const read = (root, from) =>
          ["app", "wide", "rule", "inner", "foot"].map((id) => {
            const element = root.querySelector(`#${id}`);
            const { x, y, width, height } = element.getBoundingClientRect();
            return [
              id,
              ...[x - from.x, y - from.y, width, height].map(Math.round),
            ];
          });
        const rest = await page.evaluate((source) => {
          const twin = document.querySelector(
            '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
          );
          return new Function(`return (${source})`)()(
            twin.shadowRoot,
            twin.getBoundingClientRect(),
          );
        }, String(read));
        const frame = await reach("a");
        const live = await frame.evaluate(
          (source) =>
            new Function(`return (${source})`)()(document, { x: 0, y: 0 }),
          String(read),
        );
        assert.deepEqual(rest, live);
      },
    ));

  test(`${name}: a design as tall as its screen whose body hides what runs past its side is drawn at rest where it was scrolled to (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}body{overflow-x:hidden}div{contain:paint;overflow:hidden;text-align:right}p{height:90px;margin:0}p:nth-child(3n){background:#c00}p:nth-child(3n+1){background:#0a0}p:nth-child(3n+2){background:#00c}</style></head><body><div>${"<p>Row</p>".repeat(20)}</div></body></html>`,
      },
      async ({ page, reach, leave, still, boxOf }) => {
        // Its colours alone, clear of its words and of the card's edges.
        const seen = async () => {
          const box = await boxOf("a");
          const clip = {
            x: Math.round(box.x) + 60,
            y: Math.round(box.y) + 60,
            width: 100,
            height: 200,
          };
          return (await page.screenshot({ clip })).toString("base64");
        };
        const frame = await reach("a");
        await page.mouse.wheel(0, 700);
        await frame.waitForFunction(() => scrollY >= 700);
        const live = await seen();
        await leave();
        assert.ok((await still("a")).y >= 700);
        assert.ok((await seen()) === live, "drawn at rest as it was live");
      },
    ));

  test(`${name}: a design with no height of its own is at rest as tall as it is live, with what is placed from its bottom or loads late (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 1400 },
      });
      let answer;
      const asked = new Promise((resolve) => {
        answer = resolve;
      });
      const picture = {
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="250"/>',
      };
      // Held the first time only: it may be asked for again.
      let asks = 0;
      await page.route("**/late.svg", (route) =>
        ++asks === 1 ? answer(route) : route.fulfill(picture),
      );
      const start = "<!doctype html><html><body style='margin:0'>";
      const designs = {
        first: `${start}<p>First</p></body></html>`,
        below: `${start}<h1 style="margin:0;height:60px">Title</h1><div id="mark" style="position:absolute;top:900px;height:20px;width:50px"></div></body></html>`,
        every: `${start}<style>div{padding:24px;border:1px solid;max-width:200px;margin:0 auto;contain:paint}</style><div style="height:600px"></div><div id="mark" style="height:20px"></div></body></html>`,
        fixed: `<!doctype html><html><body style="margin:24px;position:fixed"><p style="margin:0;height:1700px">One</p><p id="mark" style="margin:0;height:20px">Two</p></body></html>`,
        foot: `${start}<div style="height:640px"></div><div id="mark" style="position:absolute;bottom:0;left:0;right:0;height:40px"></div></body></html>`,
        late: `${start}<img id="mark" src="https://late.invalid/late.svg" style="display:block;width:100%"></body></html>`,
      };
      await mount(page, {
        pool: 0,
        // All near enough to the view to be drawn, however tall they get.
        pages: Object.entries(designs).map(([key, html], index) => ({
          key,
          title: key,
          html,
          placement: { x: (index % 3) * 1280, y: index < 3 ? 0 : 1400 },
        })),
      });
      const route = await asked;
      const card = (key) =>
        page.evaluate((k) => {
          const twin = document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          );
          const from = twin.getBoundingClientRect();
          const at = twin.shadowRoot
            .querySelector("#mark")
            .getBoundingClientRect();
          return {
            width: from.width,
            height: Math.round(from.height),
            rest: [at.x - from.x, at.y - from.y, at.height].map(Math.round),
          };
        }, key);
      await route.fulfill(picture);
      await page.waitForFunction(() => {
        const twin = document.querySelector(
          '[data-page-key="late"] [data-testid="plan-canvas-twin"]',
        );
        const mark = twin?.shadowRoot.querySelector("#mark");
        return (
          mark?.offsetHeight > 500 && twin.offsetHeight >= mark.offsetHeight
        );
      });
      // The copies are drawn a few a frame.
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll('[data-testid="plan-canvas-twin"]')
            .length === count,
        Object.keys(designs).length,
      );
      // In a frame as tall as the card, as the canvas gives it live.
      for (const key of ["below", "every", "fixed", "foot"]) {
        const { width, height, rest } = await card(key);
        const live = await page.evaluate(
          async ([html, width, cardHeight]) => {
            const frame = document.createElement("iframe");
            frame.style.cssText = `border:0;position:fixed;top:0;left:0;width:${width}px;height:${cardHeight}px`;
            frame.srcdoc = html;
            const loaded = new Promise((done) => (frame.onload = done));
            document.body.append(frame);
            await loaded;
            const { document: doc } = frame.contentWindow;
            const at = doc.querySelector("#mark").getBoundingClientRect();
            const page = doc.documentElement;
            const need = Math.max(
              page.offsetHeight,
              page.scrollHeight,
              doc.body.scrollHeight +
                2 * parseFloat(getComputedStyle(doc.body).marginTop),
            );
            frame.remove();
            return [need, at.x, at.y, at.height].map(Math.round);
          },
          [designs[key], width, height],
        );
        assert.deepEqual([height, ...rest], live, key);
      }
    } finally {
      await browser.close();
    }
  });

  test(`${name}: the design being edited keeps its frame and what was typed in it while others come and go (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace("<body>", '<body><input id="name">'),
        b: LONG,
        c: LONG,
      },
      async ({ page, reach, leave, still }) => {
        const frame = await reach("a");
        await frame.locator("#name").click();
        await page.keyboard.type("Ada");
        const own = await page.$('[data-page-key="a"] iframe');
        await frame.evaluate(() => {
          window.same = true;
        });
        const kept = async () => {
          assert.ok(await own.evaluate((element) => element.isConnected));
          assert.deepEqual(
            await frame.evaluate(() => [
              window.same,
              document.querySelector("#name").value,
            ]),
            [true, "Ada"],
          );
        };
        for (const [on, off] of [
          ["b", null],
          ["c", "b"],
          ["b", "c"],
        ]) {
          await reach(on);
          if (off) await still(off);
          await kept();
        }
        await leave();
        await kept();
      },
      "a",
    ));

  test(
    `${name}: a list that moves itself while nobody uses it keeps the person's place (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            ROWS,
            'window.reply=()=>{area.insertAdjacentHTML("beforeend","<p>Reply</p>");area.scrollTop=9999}',
          ),
        },
        async ({ page, reach, leave, still }) => {
          let frame = await reach("a", 60);
          await page.mouse.wheel(0, 120);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 120,
          );
          await leave();
          const { inner } = await still("a");
          await page.evaluate(() => {
            window.__said.length = 0;
          });
          frame = await reach("a", 60);
          await page.waitForFunction(() =>
            window.__said.some((each) => each.settled === true),
          );
          await areaAt(frame, inner);
          // Its own doing, once settled, and the canvas hears where it stands.
          await frame.evaluate(() => window.reply());
          await page.waitForFunction(
            (top) =>
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top > top,
            inner,
          );
          await leave();
          await still("a");
          frame = await reach("a", 60);
          await areaAt(frame, inner);
        },
      ),
    ),
  );

  test(`${name}: a design that scrolls itself after a wheel the canvas took is not kept there (#33435)`, () =>
    scrolling(
      engine,
      { a: LONG.replace("<style>", "<style>html{overflow:hidden}") },
      async ({ page, reach, still, count }) => {
        const frame = await reach("a");
        await page.waitForFunction(() =>
          window.__said.some((each) => each.settled === true),
        );
        await page.mouse.wheel(0, 40);
        await page.waitForFunction(() =>
          window.__said.some((each) => each.owner === "canvas"),
        );
        await frame.evaluate(
          () =>
            new Promise((done) => {
              addEventListener("scroll", () => requestAnimationFrame(done), {
                once: true,
              });
              scrollTo(0, 300);
            }),
        );
        // The canvas holds its designs while it pans: until it has stopped, a
        // move of the pointer leaves none.
        for (let n = 0; n < 200 && (await page.$("iframe")); n += 1) {
          await page.mouse.move(1278 + (n % 2), 799);
          await page.evaluate(() => new Promise(requestAnimationFrame));
        }
        assert.equal((await still("a")).y, 0);
        assert.equal(await count("cp-plan-scrolled"), 0);
      },
    ));
}

const CHANGEABLE = `<!doctype html><html><body style="margin:0;font:16px sans-serif"><input id="i" aria-label="Name" style="display:block;margin:12px;width:120px;height:32px"><input id="c" type="checkbox" style="display:block;margin:20px;width:24px;height:24px"><button id="b" style="margin:20px" onclick="n.textContent=+n.textContent+1">Add</button><span id="n">0</span></body></html>`;

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: with a mouse, six changed designs stay live; the one let go past six is given back its text and tick each time it is live again, not what its script drew, and that is no new change (#33435, #33634)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await page.addInitScript(() => {
        window.__changed = {};
        window.addEventListener("message", (event) => {
          if (event.data?.type !== "cp-plan-changed") return;
          const frame = [...document.querySelectorAll("iframe")].find(
            (each) => each.contentWindow === event.source,
          );
          const key = frame?.closest("[data-page-key]")?.dataset.pageKey;
          if (key) window.__changed[key] = event.data.changed;
        });
      });
      const keys = ["a", "b", "c", "d", "e", "f", "g"];
      await mount(page, {
        pool: 2,
        pages: keys.map((key, index) => ({
          key,
          title: key,
          html: CHANGEABLE,
          viewport: { width: 160, height: 220 },
          placement: { x: index * 180, y: 0 },
        })),
      });
      const live = () =>
        page.evaluate(() =>
          [...document.querySelectorAll("[data-page-key]")]
            .filter((el) => el.querySelector("iframe"))
            .map((el) => el.dataset.pageKey)
            .sort(),
        );
      const boxOf = (key) =>
        page.locator(`[data-page-key="${key}"]`).boundingBox();
      const reach = async (key) => {
        const box = await boxOf(key);
        await page.mouse.move(box.x + box.width - 12, box.y + box.height - 12);
        const frame = await page.waitForSelector(
          `[data-page-key="${key}"][data-revealed="true"] iframe`,
          { timeout: 5_000 },
        );
        return frame.contentFrame();
      };
      const press = async (frame, id) => {
        const box = await (await frame.$(id)).boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };
      const held = (frame) =>
        frame.evaluate(() => ({
          text: document.getElementById("i").value,
          tick: document.getElementById("c").checked,
          count: document.getElementById("n").textContent,
        }));
      for (const key of keys) {
        const frame = await reach(key);
        await press(frame, "#c");
        await press(frame, "#b");
        await press(frame, "#i");
        await page.keyboard.type(`kept ${key}`);
        await page.waitForFunction((k) => window.__changed[k] === true, key);
        assert.deepEqual(await held(frame), {
          text: `kept ${key}`,
          tick: true,
          count: "1",
        });
        if (key === "f") assert.deepEqual(await live(), keys.slice(0, 6));
      }
      await page.waitForFunction(
        () => !document.querySelector('[data-page-key="a"] iframe'),
      );
      assert.deepEqual(await live(), keys.slice(1));
      // Twice: what was given back is itself given back.
      for (let round = 0; round < 2; round += 1) {
        const frame = await reach("a");
        await frame.waitForFunction(
          () =>
            document.getElementById("i").value === "kept a" &&
            document.getElementById("c").checked,
          null,
          { timeout: 5_000 },
        );
        assert.deepEqual(await held(frame), {
          text: "kept a",
          tick: true,
          count: "0",
        });
        assert.equal(await page.evaluate(() => window.__changed.a), false);
        // The one let go for it, live again, is one more than six.
        const now = await live();
        assert.equal(now.length, 6);
        await press(await reach(keys.find((key) => !now.includes(key))), "#c");
        await page.waitForFunction(
          () => !document.querySelector('[data-page-key="a"] iframe'),
          null,
          { timeout: 5_000 },
        );
      }
    } finally {
      await browser.close();
    }
  });
}

const PLAIN = `<!doctype html><html><body style="margin:0;font:16px sans-serif">Nothing here takes the focus</body></html>`;

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  for (const [kind, html, answers] of [
    ["a field", FORM, true],
    ["nothing to focus", PLAIN, true],
    ["a page that says nothing", PLAIN, false],
  ])
    test(`${name}: a design with ${kind}, reached with Tab, keeps its box's focus ring once it is live, until the focus moves on; a press shows none (#33435)`, async () => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
        });
        if (!answers)
          await page.addInitScript(() => {
            window.addEventListener(
              "message",
              (event) => event.stopImmediatePropagation(),
              true,
            );
          });
        const canvas = {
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
        await mount(page, canvas);
        await page.mouse.move(1279, 799);
        const twin = '[data-testid="plan-canvas-twin"][role="button"]';
        const live = '[data-page-key="a"][data-revealed="true"] iframe';
        const box = page.locator('[data-page-key="a"]');
        const settled = () =>
          page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
        /** Which has the focus, and whether the box draws its ring. */
        const at = async () => {
          await settled();
          return box.evaluate((el) => ({
            frame: document.activeElement === el.querySelector("iframe"),
            ring: getComputedStyle(el).outlineStyle === "solid",
          }));
        };
        const outline = (style) =>
          page.waitForFunction(
            (wanted) =>
              getComputedStyle(document.querySelector('[data-page-key="a"]'))
                .outlineStyle === wanted,
            style,
            { timeout: 2_000 },
          );
        const tabIn = async () => {
          for (let n = 0; n < 12 && !(await at()).frame; n += 1) {
            await page.keyboard.press("Tab");
            if (
              await page.evaluate(
                (s) => document.activeElement.matches(s),
                twin,
              )
            )
              await page.waitForSelector(live);
          }
        };
        await page.waitForSelector(twin);
        await tabIn();
        const frame = await (await page.waitForSelector(live)).contentFrame();
        assert.equal(
          await frame.evaluate(() => document.activeElement === document.body),
          true,
          "nothing in the design has the focus yet",
        );
        assert.deepEqual(await at(), { frame: true, ring: true });
        if (kind === "a field") {
          await page.keyboard.press("Tab");
          await frame.waitForFunction(() => document.activeElement.id === "i");
          await outline("none");
        }
        // Back out: past the box itself, a tab stop with the same ring.
        for (let n = 0; n < 4; n += 1) {
          await page.keyboard.press("Shift+Tab");
          await settled();
          if (await box.evaluate((el) => !el.contains(document.activeElement)))
            break;
        }
        await outline("none");
        // By a press on the design: no ring.
        await mount(page, canvas);
        await page.waitForSelector(twin);
        const rect = await box.boundingBox();
        await page.mouse.click(rect.x + 60, rect.y + rect.height - 40);
        await page.waitForSelector(live);
        assert.equal((await at()).ring, false);
      } finally {
        await browser.close();
      }
    });
}

// As ROWS, but the row comes a moment after the click (a fetch's answer).
const ROWS_LATER = ROWS.replace(
  'document.getElementById("add").addEventListener("click", () => {',
  'document.getElementById("add").addEventListener("click", () => setTimeout(() => {',
).replace("appendChild(row); });", "appendChild(row); }, 150));");

test("Chromium touch: a page its script grew, promoted again by a tap on its twin, keeps its box through the replayed tap and the swap (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await mount(page, {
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
    await page.evaluate(() => {
      window.__rows = 0;
      window.addEventListener("message", (event) => {
        if (event.data?.type !== "cp-plan-dom-snapshot") return;
        const rows = (event.data.html.match(/class="row"/g) ?? []).length;
        window.__rows = Math.max(window.__rows, rows);
      });
    });
    const at = async (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    // A tap on a's "Add row" (live or its twin): a is live with one row.
    const first = await at("a");
    await page.touchscreen.tap(first.x + 40, first.y + 30);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-page-key="a"]')?.dataset.revealed ===
          "true" && document.querySelector('iframe[title="a"]'),
      null,
      { timeout: 10_000 },
    );
    await page.waitForFunction(() => window.__rows >= 1);
    // A tap on b lets a go: its twin is the grown DOM, in the grown box.
    const boxB = await page
      .locator('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
      .boundingBox();
    await page.touchscreen.tap(boxB.x + 100, boxB.y + 50);
    await page.waitForFunction(
      () => !document.querySelector('iframe[title="a"]'),
      null,
      { timeout: 10_000 },
    );
    const grown = await at("a");
    await page.evaluate(() => {
      window.__heights = [];
      const box = document.querySelector('[data-page-key="a"]');
      const step = () => {
        window.__heights.push(box.getBoundingClientRect().height);
        window.__raf = requestAnimationFrame(step);
      };
      step();
    });
    // A tap on the twin's "Add row": a new frame of a's HTML (no row),
    // whose replayed tap adds the one row again.
    await page.touchscreen.tap(grown.x + 40, grown.y + 30);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-page-key="a"]')?.dataset.revealed ===
          "true" && document.querySelector('iframe[title="a"]'),
      null,
      { timeout: 10_000 },
    );
    const frame = await (
      await page.waitForSelector('iframe[title="a"]')
    ).contentFrame();
    await frame.waitForFunction(
      () => document.querySelectorAll(".row").length === 1,
    );
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
        ),
    );
    const heights = await page.evaluate(() => {
      cancelAnimationFrame(window.__raf);
      return window.__heights;
    });
    assert.ok(heights.length > 1);
    for (const h of heights)
      assert.ok(Math.abs(h - grown.height) < 1, `${grown.height} → ${h}`);
  } finally {
    await browser.close();
  }
});

test("Chromium touch: a tap on a twin promotes it and is made again in its frame; a frame let go keeps its DOM as its twin (#30016)", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await mount(page, {
      touch: true,
      // One frame at a time: the first page in the pool is live whatever it
      // costs, and no second one fits.
      budget: 1,
      pages: [
        {
          key: "a",
          title: "A",
          html: TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 0 },
        },
        {
          key: "b",
          title: "B",
          html: TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 500 },
        },
      ],
    });
    // "a" is in view and live; "b" is a twin.
    await page.waitForSelector(
      '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
    );
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]');
    const before = await page.locator("iframe").count();
    assert.ok(before <= 2);
    const box = await page
      .locator('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
      .boundingBox();
    // The button sits 20–80 px down, 20–220 px across, in the page.
    await page.touchscreen.tap(box.x + 100, box.y + 50);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    assert.equal(
      await page.locator('[data-testid="plan-canvas-loading"]').count(),
      0,
    );
    const states = await Promise.all(
      page
        .frames()
        .filter((f) => f !== page.mainFrame())
        .map((f) =>
          f
            .evaluate(() => document.getElementById("s")?.textContent)
            .catch(() => null),
        ),
    );
    assert.deepEqual(
      states.filter(Boolean),
      ["On"],
      "only b's frame is live, and its tap was made",
    );
    // The tapped button draws no focus ring, as a direct tap on a live
    // design draws none (focus given from script would draw one).
    const rings = await Promise.all(
      page
        .frames()
        .filter((f) => f !== page.mainFrame())
        .map((f) =>
          f
            .evaluate(
              () => document.querySelector(":focus-visible")?.tagName ?? null,
            )
            .catch(() => null),
        ),
    );
    assert.deepEqual(
      rings.filter(Boolean),
      [],
      "no focus ring after a replayed tap",
    );
    // A tap on "a" (a newer reach) promotes it; "b" is let go and drawn
    // from the DOM its frame last said, the button's effect kept.
    const boxA = await page
      .locator('[data-page-key="a"] [data-testid="plan-canvas-twin"]')
      .boundingBox();
    await page.touchscreen.tap(boxA.x + 150, boxA.y + 250);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]', {
      timeout: 10_000,
    });
    await page.waitForFunction(
      () => {
        const host = document.querySelector(
          '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
        );
        return (
          document.querySelectorAll("iframe").length === 1 &&
          host?.style.visibility !== "hidden"
        );
      },
      null,
      { timeout: 10_000 },
    );
    const twinB = await page.evaluate(() => {
      const host = document.querySelector(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      return host?.shadowRoot?.querySelector("#s")?.textContent ?? null;
    });
    assert.equal(twinB, "On");
  } finally {
    await browser.close();
  }
});

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name} touch at 40%, default budgets: a first tap on a twin's text field makes its design live with no loading or box change; ${name === "Chromium" ? "the field is focused and takes typing" : "WebKit refuses focus in a frame the tap never reached, so the twin's own field takes the typing for it (the proxy, #30096)"} (#30016)`, async () => {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: name === "Chromium",
      });
      const page = await context.newPage();
      const keys = ["a", "c", "d", "e", "f", "b"];
      await mount(page, {
        touch: true,
        pages: keys.map((key, index) => ({
          key,
          title: key.toUpperCase(),
          html: key === "b" ? FORM : TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: (index % 2) * 360, y: Math.floor(index / 2) * 360 },
        })),
      });
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 0.4, x: 10, y: 10 })),
      );
      await page.waitForSelector(
        '[data-testid="plan-canvas"][data-scale="0.4"]',
      );
      await page.waitForSelector(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      // Settled, with "b" drawn as a twin, not live.
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-revealed="true"]').length > 0 &&
          !document.querySelector('iframe[title="b"]'),
        null,
        { timeout: 10_000 },
      );
      const pageBox = () => page.locator('[data-page-key="b"]').boundingBox();
      const before = await pageBox();
      const box = await page
        .locator('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
        .boundingBox();
      // The field sits 20–52 px down, 20–220 px across, in the page.
      const field = { x: box.x + 100 * 0.4, y: box.y + 36 * 0.4 };
      await page.touchscreen.tap(field.x, field.y);
      await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
        timeout: 10_000,
      });
      assert.equal(
        await page.locator('[data-testid="plan-canvas-loading"]').count(),
        0,
      );
      const after = await pageBox();
      for (const side of ["x", "y", "width", "height"])
        assert.ok(
          Math.abs(after[side] - before[side]) < 0.5,
          `the box's ${side} stays (${before[side]} → ${after[side]})`,
        );
      const frame = await (
        await page.waitForSelector('iframe[title="b"]')
      ).contentFrame();
      const focused = () =>
        frame.waitForFunction(
          () => document.activeElement?.id === "i" && document.hasFocus(),
          null,
          { timeout: 5_000 },
        );
      // In WebKit a sandboxed frame takes focus from script only once the
      // person has touched it, and this tap landed on the twin: the twin's
      // own field has the focus (#30096), and what is typed reaches the
      // frame's field. No second tap.
      if (name === "Chromium") await focused();
      await page.keyboard.type("Ada");
      await frame.waitForFunction(
        () => document.getElementById("i").value === "Ada",
        null,
        { timeout: 5_000 },
      );
    } finally {
      await browser.close();
    }
  });
}

const TALL = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} header{height:56px;background:#1e40af;color:#fff} section{height:200px;border-bottom:1px solid #ccc;box-sizing:border-box}</style></head><body><header>Tall</header>${Array.from(
  { length: 12 },
  (_, n) => `<section id="s${n}">Section ${n}</section>`,
).join("")}</body></html>`;

const SHORT = `<!doctype html><html><head><style>body{margin:0;font:15px/1.4 Arial,sans-serif;background:#f1f5f9} header{height:56px;background:#1e40af;color:#fff} button{margin:16px;padding:14px 22px;font-size:18px} input{display:block;margin:16px;font-size:18px;padding:10px}</style></head><body><header>Short</header><button id="go">Go</button><input id="nm" placeholder="Your name"><p>State A</p></body></html>`;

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
  test(`Chromium touch at 40%: ${kind}'s clipped frame, made live by a tap on its twin, draws its page where the twin drew it (#30016)`, async () => {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      await mount(page, {
        touch: true,
        // A budget no tall page fits: its frame is clipped to the part tapped.
        budget: 1,
        pages: [
          {
            key: "a",
            title: "A",
            html: TOGGLE,
            viewport: { width: 390, height: 300 },
            placement: { x: 0, y: 0 },
          },
          {
            key: "t",
            title: "T",
            html,
            viewport: { width: 390, height: 844 },
            placement: { x: 440, y: 0 },
          },
        ],
      });
      await page.evaluate(() =>
        window.__view.update(() => ({ fit: false, scale: 0.4, x: 10, y: 10 })),
      );
      await page.waitForSelector(
        '[data-testid="plan-canvas"][data-scale="0.4"]',
      );
      // A tap on "a" makes it the one live page; "t" is a twin.
      const boxA = await page.locator('[data-page-key="a"]').boundingBox();
      await page.touchscreen.tap(boxA.x + 20, boxA.y + boxA.height - 10);
      await page.waitForSelector('[data-page-key="a"][data-revealed="true"]', {
        timeout: 10_000,
      });
      await page.waitForFunction(
        () => !document.querySelector('iframe[title="t"]'),
        null,
        { timeout: 10_000 },
      );
      await page.waitForSelector(
        '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
      );
      const where = () =>
        page.evaluate((t) => {
          const host = document.querySelector(
            '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
          );
          const r = host.shadowRoot
            .querySelector("#" + t)
            .getBoundingClientRect();
          return { x: r.left, y: r.top };
        }, target);
      const twin = await where();
      // The twin's own header: outside the clip, it stays drawn where it was.
      const header = () =>
        page.evaluate(() => {
          const host = document.querySelector(
            '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
          );
          return host.shadowRoot.querySelector("header").getBoundingClientRect()
            .top;
        });
      const headerBefore = await header();
      // What the pages' frames say of their DOM, heard as the canvas hears it.
      await page.evaluate(() => {
        window.__settled = 0;
        window.addEventListener("message", (event) => {
          if (
            event.data?.type === "cp-plan-dom-snapshot" &&
            event.data.settled === true
          )
            window.__settled += 1;
        });
      });
      const box = await page
        .locator('[data-page-key="t"] [data-testid="plan-canvas-twin"]')
        .boundingBox();
      const pageBox = () => page.locator('[data-page-key="t"]').boundingBox();
      const before = await pageBox();
      // A tap on the target, down the page.
      await page.touchscreen.tap(box.x + 100 * 0.4, twin.y + into * 0.4);
      await page.waitForSelector('[data-page-key="t"][data-revealed="true"]', {
        timeout: 10_000,
      });
      const frameEl = await page.waitForSelector('iframe[title="t"]');
      const frame = await frameEl.contentFrame();
      await frame.waitForFunction((t) => document.getElementById(t), target, {
        timeout: 5_000,
      });
      // Measured once the page's scroll has stopped (a smooth scroll moves
      // over several frames).
      await frame.evaluate(
        () =>
          new Promise((done) => {
            let last = -1;
            let same = 0;
            const tick = () => {
              same = window.scrollY === last ? same + 1 : 0;
              last = window.scrollY;
              if (same >= 20) done();
              else requestAnimationFrame(tick);
            };
            tick();
          }),
      );
      const rect = await frameEl.boundingBox();
      const inner = await frame.evaluate((t) => {
        const r = document.getElementById(t).getBoundingClientRect();
        return {
          x: r.left,
          y: r.top,
          width: document.documentElement.clientWidth,
        };
      }, target);
      const ratio = rect.width / inner.width;
      const live = { x: rect.x + inner.x * ratio, y: rect.y + inner.y * ratio };
      assert.ok(
        Math.abs(live.x - twin.x) < 1 && Math.abs(live.y - twin.y) < 1,
        `${target} at ${JSON.stringify(live)} live, ${JSON.stringify(twin)} as a twin`,
      );
      const after = await pageBox();
      for (const side of ["x", "y", "width", "height"])
        assert.ok(
          Math.abs(after[side] - before[side]) < 0.5,
          `the box's ${side} stays (${before[side]} → ${after[side]})`,
        );
      // Once the frame has said its settled DOM, the twin around the clip is
      // drawn as before: the clip's scroll is not the page's.
      await page.waitForFunction(() => window.__settled > 0, null, {
        timeout: 5_000,
      });
      const headerAfter = await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const host = document.querySelector(
                  '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
                );
                done(
                  host.shadowRoot
                    .querySelector("header")
                    .getBoundingClientRect().top,
                );
              }),
            ),
          ),
      );
      assert.ok(
        Math.abs(headerAfter - headerBefore) < 0.5,
        `the twin's header stays drawn where it was (${headerBefore} → ${headerAfter})`,
      );
    } finally {
      await browser.close();
    }
  });

test("Chromium touch: a DOM said while the bridge's focus-ring repaint is on never carries the body's temporary will-change into the twin (#30019)", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await mount(page, {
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
    await page.evaluate(() => {
      window.__snaps = [];
      window.addEventListener("message", (event) => {
        if (event.data?.type === "cp-plan-dom-snapshot")
          window.__snaps.push(event.data.html);
      });
    });
    const box = await page.locator('[data-page-key="c"]').boundingBox();
    await page.touchscreen.tap(box.x + box.width - 20, box.y + box.height - 20);
    await page.waitForFunction(
      () => document.querySelector('iframe[title="c"]'),
      null,
      { timeout: 10_000 },
    );
    const frame = await (
      await page.$('iframe[title="c"]:not([data-baking])')
    ).contentFrame();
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
    await frame.waitForFunction(
      () => document.body.style.getPropertyValue("will-change") === "opacity",
      null,
      { timeout: 5_000, polling: 50 },
    );
    // A change the twin should show, said while the body is a layer.
    await frame.evaluate(() => {
      document.getElementById("count").textContent = "said";
    });
    const said = await page.waitForFunction(
      () => window.__snaps.find((html) => html.includes(">said<")) ?? null,
      null,
      { timeout: 5_000 },
    );
    const html = await said.jsonValue();
    assert.doesNotMatch(html, /will-change/);
    assert.match(html, /<body>/);
  } finally {
    await browser.close();
  }
});

// WebKit only: Chromium draws ahead of the screen by more than the canvas
// keeps mounted, so a mounted twin is never skipped there.
test("WebKit touch: a twin just panned into view from where it was not drawn (content-visibility) takes the first tap on its field at once, and typing reaches the frame (#30019)", async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const scale = 0.4;
    await mount(page, {
      touch: true,
      pages: [
        {
          key: "a",
          title: "A",
          html: TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 0 },
        },
        {
          key: "b",
          title: "B",
          html: COUNTER,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 3700 },
        },
      ],
    });
    const view = (y) =>
      page.evaluate(
        ([s, y]) =>
          window.__view.update(() => ({ fit: false, scale: s, x: 10, y })),
        [scale, y],
      );
    const boxOf = (key) =>
      page.evaluate(
        (key) =>
          document
            .querySelector(`[data-page-key="${key}"]`)
            .getBoundingClientRect()
            .toJSON(),
        key,
      );
    // a tapped first: the last-tapped page holds the one live frame, so b
    // goes live from the tap on its twin, not from coming into view.
    await view(10);
    await page.waitForSelector(
      `[data-testid="plan-canvas"][data-scale="${scale}"]`,
    );
    const a = await boxOf("a");
    await page.touchscreen.tap(a.x + a.width - 10, a.y + a.height - 10);
    await page.waitForSelector('[data-page-key="a"][data-revealed="true"]', {
      timeout: 10_000,
    });
    // b mounted, its box's top about 360 screen px under the screen's
    // bottom, and its content not drawn.
    const below = -280;
    await view(below);
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
          ?.shadowRoot?.querySelector("#i")
          ?.checkVisibility({ contentVisibilityAuto: true }) === false,
      null,
      { timeout: 10_000 },
    );
    const inView = -980;
    const from = (await boxOf("b")).y;
    // Panned into view and tapped at once: as soon as the canvas has laid
    // b out there (polled by message, so before its next frame is drawn),
    // on its field, 100 × 36 page px into its box.
    await view(inView);
    const tapAt = await page.evaluate(
      async ([from, scale]) => {
        for (let n = 0; n < 500; n += 1) {
          const box = document
            .querySelector('[data-page-key="b"]')
            .getBoundingClientRect();
          if (Math.abs(box.y - from) > 1)
            return { x: box.x + 100 * scale, y: box.y + 36 * scale };
          // One macrotask turn (a message, no timer).
          await new Promise((done) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => done();
            channel.port2.postMessage(0);
          });
        }
        return null;
      },
      [from, scale],
    );
    assert.ok(tapAt, "b moved into view");
    await page.touchscreen.tap(tapAt.x, tapAt.y);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await (
      await page.waitForSelector('iframe[title="b"]')
    ).contentFrame();
    await page.keyboard.type("Ada");
    await frame.waitForFunction(
      () =>
        document.getElementById("i").value === "Ada" &&
        document.getElementById("count").textContent === "3",
      null,
      { timeout: 5_000 },
    );
  } finally {
    await browser.close();
  }
});

// On a touch screen the canvas pans by its scroll, and a view sets that scroll
// with `scrollTo`, whose scroll event comes a frame later. A view queued before
// that event came, but committed after it, was put back by it: the page stayed
// where the first view had left it. Chromium shows it as well as WebKit; here
// the second view is queued from the event's own capture, before the canvas
// hears it, so it is the one order the race takes, not a matter of timing.
test("Chromium touch: a view queued before the scroll event of the previous view's own scroll is drawn, and that event does not put it back", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const scale = 0.4;
    await mount(page, {
      touch: true,
      pages: [
        {
          key: "a",
          title: "A",
          html: TOGGLE,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 0 },
        },
        {
          key: "b",
          title: "B",
          html: COUNTER,
          viewport: { width: 300, height: 300 },
          placement: { x: 0, y: 3700 },
        },
      ],
    });
    const view = (y) =>
      page.evaluate(
        ([s, y]) =>
          window.__view.update(() => ({ fit: false, scale: s, x: 10, y })),
        [scale, y],
      );
    await view(10);
    await page.waitForSelector(
      `[data-testid="plan-canvas"][data-scale="${scale}"]`,
    );
    const top = () =>
      page.evaluate(
        () =>
          document.querySelector('[data-page-key="b"]').getBoundingClientRect()
            .y,
      );
    const offscreen = await top();
    assert.ok(offscreen > 844, "b starts below the screen");
    // The first scroll that moves the canvas queues the view that shows b.
    await page.evaluate(
      ([scale, inView]) => {
        const canvas = document.querySelector('[data-testid="plan-canvas"]');
        const from = canvas.scrollTop;
        const queue = () => {
          if (canvas.scrollTop === from) return;
          canvas.removeEventListener("scroll", queue, true);
          window.__view.update(() => ({ fit: false, scale, x: 10, y: inView }));
        };
        canvas.addEventListener("scroll", queue, true);
      },
      [scale, -980],
    );
    await view(-280);
    const onScreen = () =>
      page.waitForFunction(
        () =>
          document.querySelector('[data-page-key="b"]').getBoundingClientRect()
            .y < window.innerHeight,
        null,
        { timeout: 5_000 },
      );
    await onScreen();
    // And it stays: the scroll's own settling, 150 ms on, does not take the
    // canvas back to the first view.
    await page.waitForSelector(
      '[data-testid="plan-canvas"][data-settled="true"]',
    );
    await onScreen();
  } finally {
    await browser.close();
  }
});

for (const [engine, launcher] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
])
  test(`${engine} touch: a tall page made live into a clipped frame at 40%, then zoomed past the clip and let go, shows its own scroll throughout (#30016)`, async () => {
    const browser = await launcher.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        // As above: WebKit's mobile emulation lays the page out wider.
        isMobile: engine === "Chromium",
      });
      const page = await context.newPage();
      await mount(page, {
        touch: true,
        budget: 1,
        pages: [
          {
            key: "a",
            title: "A",
            html: TOGGLE,
            viewport: { width: 390, height: 300 },
            placement: { x: 0, y: 0 },
          },
          {
            key: "t",
            title: "T",
            html: TALL,
            viewport: { width: 390, height: 844 },
            placement: { x: 440, y: 0 },
          },
        ],
      });
      const zoom = async (scale, x) => {
        await page.evaluate(
          ([scale, x]) =>
            window.__view.update(() => ({ fit: false, scale, x, y: 10 })),
          [scale, x],
        );
        await page.waitForSelector(
          `[data-testid="plan-canvas"][data-scale="${scale}"]`,
        );
      };
      const tapPage = async (key, dy) => {
        const box = await page
          .locator(`[data-page-key="${key}"]`)
          .boundingBox();
        // Near its right edge: zoomed in, "a" starts off the screen's left.
        await page.touchscreen.tap(box.x + box.width - 20, box.y + dy);
      };
      // The twin's header, from its page box's top.
      const twinHeader = () =>
        page.evaluate(() => {
          const box = document
            .querySelector('[data-page-key="t"]')
            .getBoundingClientRect();
          const host = document.querySelector(
            '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
          );
          return (
            host.shadowRoot.querySelector("header").getBoundingClientRect()
              .top - box.top
          );
        });
      const asTwin = async () => {
        await page.waitForFunction(
          () => !document.querySelector('iframe[title="t"]'),
          null,
          { timeout: 10_000 },
        );
        await page.waitForSelector(
          '[data-page-key="t"] [data-testid="plan-canvas-twin"]',
        );
      };
      await zoom(0.4, 10);
      // "a" is the one live page; "t" is a twin, its header at its top.
      await tapPage("a", 290 * 0.4);
      await page.waitForSelector('[data-page-key="a"][data-revealed="true"]', {
        timeout: 10_000,
      });
      await asTwin();
      assert.ok(
        Math.abs(await twinHeader()) < 0.5,
        "the twin starts at its top",
      );
      // A tap down "t" makes it live into a frame clipped to that part.
      await tapPage("t", 500 * 0.4);
      await page.waitForSelector('[data-page-key="t"][data-revealed="true"]', {
        timeout: 10_000,
      });
      const frame = await (
        await page.waitForSelector('iframe[title="t"]')
      ).contentFrame();
      await frame.waitForFunction(() => window.scrollY > 0, null, {
        timeout: 5_000,
      });
      // Zoomed past the clip, the frame is whole: its page is scrolled back,
      // at once, to where it was before it went live, and drawn on the box.
      await zoom(0.6, -120);
      await frame.waitForFunction(() => window.scrollY === 0, null, {
        timeout: 5_000,
      });
      const frameBox = await page.locator('iframe[title="t"]').boundingBox();
      const pageBox = await page.locator('[data-page-key="t"]').boundingBox();
      assert.ok(
        Math.abs(frameBox.y - pageBox.y) < 0.5,
        `the whole frame sits on its box (${frameBox.y} vs ${pageBox.y})`,
      );
      // Let go, its twin is drawn from its own scroll: the header at its top.
      await tapPage("a", 290 * 0.6);
      await asTwin();
      const header = await twinHeader();
      assert.ok(
        Math.abs(header) < 0.5,
        `the twin let go starts at its top (header at ${header})`,
      );
    } finally {
      await browser.close();
    }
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

for (const [name, engine, width, height] of [
  ["Chromium", chromium, 1280, 800],
  ["Chromium", chromium, 390, 844],
  // iOS Safari is the touch target: WebKit draws the same pair too.
  ["WebKit", webkit, 1280, 800],
  ["WebKit", webkit, 390, 844],
]) {
  test(`${name} ${width} × ${height}: a twin and its live frame draw the same pixels, with no badge, border or shift (#30016)`, async (t) => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
      });
      const design = {
        key: "d",
        title: "Design",
        html: DESIGN,
        viewport: { width, height },
        placement: { x: 0, y: 0 },
      };
      const shot = async (pinnedLive) => {
        await mount(page, {
          pool: pinnedLive ? 6 : 0,
          pages: [{ ...design, pinnedLive }],
        });
        await page.mouse.move(1279, 899);
        if (pinnedLive)
          await page.waitForSelector(
            '[data-page-key="d"][data-revealed="true"]',
          );
        else await page.waitForSelector(settledTwin("d"));
        // Its fonts loaded and two frames drawn since.
        await page.evaluate(() =>
          document.fonts.ready.then(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          ),
        );
        // In Chromium the canvas draws its scale ×1.0001 for two frames once
        // its view has been still for 150 ms, and again once a page has its
        // size, to resend a frame's transform: a box read in either window is
        // 0.01% large, and `data-settled` is true between the two. The box is
        // read in the page, at the moment the canvas is settled and the box
        // is its design's own size.
        const rect = await page
          .waitForFunction(
            ([size]) => {
              const canvas = document.querySelector(
                '[data-testid="plan-canvas"]',
              );
              const box = document
                .querySelector('[data-page-key="d"]')
                ?.getBoundingClientRect();
              return canvas?.getAttribute("data-settled") === "true" &&
                box?.width === size.width &&
                box?.height === size.height
                ? { x: box.x, y: box.y, width: box.width, height: box.height }
                : null;
            },
            [design.viewport],
            // A box that never is its design's size is a shift, not a wait:
            // the read below then says by how much.
            { timeout: 5_000 },
          )
          .then((handle) => handle.jsonValue())
          .catch(() => page.locator('[data-page-key="d"]').boundingBox());
        // What is drawn: the live shot is its frame, the twin's paint
        // hidden under it; the twin shot is the twin, with no frame at all.
        const drawn = await page.evaluate(() => ({
          frames: document.querySelectorAll("iframe").length,
          twinHidden:
            document.querySelector('[data-testid="plan-canvas-twin"]')?.style
              .visibility === "hidden",
        }));
        assert.deepEqual(
          drawn,
          pinnedLive
            ? { frames: 1, twinHidden: true }
            : { frames: 0, twinHidden: false },
        );
        const root = pinnedLive
          ? await (await page.$('[data-page-key="d"] iframe')).contentFrame()
          : page;
        return {
          rect,
          // A thin outline is far under the pixels allowed to differ below.
          ring: await root.evaluate(
            () =>
              getComputedStyle(
                (
                  document.querySelector('[data-testid="plan-canvas-twin"]')
                    ?.shadowRoot ?? document
                ).querySelector(".ring"),
              ).boxShadow,
          ),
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
      writeFileSync(
        join(
          process.env.TWIN_QA_DIR || scratch,
          `twin-${name.toLowerCase()}-${width}x${height}.png`,
        ),
        twin.png,
      );
      writeFileSync(
        join(
          process.env.TWIN_QA_DIR || scratch,
          `live-${name.toLowerCase()}-${width}x${height}.png`,
        ),
        live.png,
      );
    } finally {
      await browser.close();
    }
  });
}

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

for (const [name, engine, width, height, touch] of [
  ["WebKit", webkit, 390, 844, true],
  ["WebKit", webkit, 844, 390, true],
  ["WebKit", webkit, 1280, 800, false],
  ["Chromium", chromium, 390, 844, true],
  ["Chromium", chromium, 1280, 800, false],
]) {
  test(`${name} ${width} × ${height}${touch ? " touch" : ""}: a live frame covers its box at every zoom, its page takes the whole frame (no scrollbar), and its right and bottom edges draw what its twin does on a light, a dark and a magenta box (#30324)`, async () => {
    const browser = await engine.launch();
    try {
      // In a row where the screen is wide, else in a column.
      const row = width > height;
      const pages = EDGE_PAGES.map((page, n) => ({
        ...page,
        placement: row ? { x: n * 270, y: 0 } : { x: 0, y: n * 200 },
        pinnedLive: true,
      }));
      for (const host of ["light", "dark", "magenta"]) {
        const context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: 2,
          hasTouch: touch,
          colorScheme: host === "dark" ? "dark" : "light",
        });
        const page = await context.newPage();
        // A touch screen keeps two frames live (`PLAN_TOUCH_LIVE_POOL`).
        for (const group of touch
          ? [pages.slice(0, 2), pages.slice(2)]
          : [pages]) {
          await mount(
            page,
            { touch, pool: 6, paper: "page", pages: group },
            async () => {
              await schemeHost(page, host);
              await page.addStyleTag({
                content:
                  HOST_SCROLLBAR +
                  (host === "magenta"
                    ? ".cpc-canvas { --cpc-background: rgb(255, 0, 255); }"
                    : ""),
              });
            },
          );
          // The Plans overview's low zoom, a fractional one, 50% and 100%.
          for (const scale of [0.2884, 0.37, 0.5, 1]) {
            const where = `${host} at ${scale}`;
            await page.evaluate(
              (s) =>
                window.__view.update(() => ({
                  fit: false,
                  scale: s,
                  x: 0,
                  y: 0,
                })),
              scale,
            );
            await page.waitForSelector(
              `[data-testid="plan-canvas"][data-scale="${scale}"]`,
            );
            await page
              .waitForFunction(
                (n) =>
                  document.querySelectorAll('[data-revealed="true"]').length ===
                  n,
                group.length,
                { timeout: 8000 },
              )
              .catch(async () => {
                throw new Error(
                  `${where}: ` +
                    (await page.evaluate(() =>
                      JSON.stringify(
                        [
                          ...document.querySelectorAll(
                            '[data-testid="plan-canvas-page"]',
                          ),
                        ].map((e) => ({ ...e.dataset })),
                      ),
                    )),
                );
              });
            await page.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            const strips = [];
            for (const { key } of group) {
              const rects = await page.evaluate((k) => {
                const of = (element) => {
                  const r = element.getBoundingClientRect();
                  return [r.left, r.top, r.right, r.bottom];
                };
                return {
                  box: of(document.querySelector(`[data-page-key="${k}"]`)),
                  frame: of(document.querySelector(`iframe[title="${k}"]`)),
                };
              }, key);
              const [left, top, right, bottom] = rects.box;
              const [fl, ft, fr, fb] = rects.frame;
              assert.ok(
                fl <= left + 0.01 &&
                  ft <= top + 0.01 &&
                  fr >= right - 0.01 &&
                  fb >= bottom - 0.01,
                `${where}: ${key}'s frame ${JSON.stringify(rects.frame)} covers its box ${JSON.stringify(rects.box)}`,
              );
              // Its page's viewport is the whole frame: no bar takes its edge.
              const frame = await (
                await page.$(`iframe[title="${key}"]`)
              ).contentFrame();
              assert.deepEqual(
                await frame.evaluate(() => ({
                  right:
                    window.innerWidth - document.documentElement.clientWidth,
                  bottom:
                    window.innerHeight - document.documentElement.clientHeight,
                })),
                { right: 0, bottom: 0 },
                `${where}: ${key}'s page takes its whole frame`,
              );
              // Its right and bottom 4px, just inside the box, in view.
              const r = Math.min(Math.floor(right), width);
              const b = Math.min(Math.floor(bottom), height);
              const l = Math.max(Math.ceil(left), 0);
              const t = Math.max(Math.ceil(top), 0);
              if (r - l > 8 && b - t > 8)
                strips.push(
                  { key, edge: "right", at: [r - 4, t, 4, b - t] },
                  { key, edge: "bottom", at: [l, b - 4, r - l, 4] },
                );
            }
            assert.ok(strips.length >= 2, `${where}: a page is in view`);
            const live = await page.screenshot();
            // The twin under each frame, drawn in its place.
            await page.evaluate(() => {
              for (const frame of document.querySelectorAll("iframe"))
                frame.style.visibility = "hidden";
              for (const twin of document.querySelectorAll(
                '[data-testid="plan-canvas-twin"]',
              )) {
                twin.dataset.edgeWas = twin.style.visibility;
                twin.style.visibility = "visible";
              }
            });
            // #30586: each twin done fading in over its placeholder.
            await page.waitForFunction(
              () => !document.querySelector("[data-fade-in]"),
            );
            await page.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            const twin = await page.screenshot();
            await page.evaluate(() => {
              for (const frame of document.querySelectorAll("iframe"))
                frame.style.visibility = "";
              for (const twin of document.querySelectorAll(
                '[data-testid="plan-canvas-twin"]',
              )) {
                twin.style.visibility = twin.dataset.edgeWas;
                delete twin.dataset.edgeWas;
              }
            });
            if (process.env.TWIN_QA_DIR) {
              writeFileSync(
                join(
                  process.env.TWIN_QA_DIR,
                  `edge-${name}-${width}x${height}-${host}-${group.map((g) => g.key).join("+")}-${scale}-live.png`,
                ),
                live,
              );
              writeFileSync(
                join(
                  process.env.TWIN_QA_DIR,
                  `edge-${name}-${width}x${height}-${host}-${group.map((g) => g.key).join("+")}-${scale}-twin.png`,
                ),
                twin,
              );
              writeFileSync(
                join(
                  process.env.TWIN_QA_DIR,
                  `edge-${name}-${width}x${height}-${host}-${group.map((g) => g.key).join("+")}-${scale}.json`,
                ),
                JSON.stringify(strips),
              );
            }
            const compared = await stripsCompared(
              page,
              twin,
              live,
              strips.map((strip) => strip.at),
              2,
            );
            strips.forEach(({ key, edge }, n) => {
              assert.ok(
                compared[n].differ < 0.01,
                `${where}: ${key}'s ${edge} edge: ${(compared[n].differ * 100).toFixed(1)}% of its pixels differ from its twin's`,
              );
              assert.equal(
                compared[n].magenta,
                0,
                `${where}: ${key}'s ${edge} edge shows the box ${JSON.stringify(strips[n].at)}`,
              );
            });
          }
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
  });
}

// ---- The proxy field (#30096) ---------------------------------------------
// In WebKit a first tap on a twin's text field focuses the twin's own copy of
// it inside the tap (the keyboard opens), and the person types there, over
// the live frame's field, which takes each value as typing.

/** A field whose page script counts what was typed into it. */
const COUNTER = `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;background:#fff} input{display:block;margin:20px;width:200px;height:32px;font:16px sans-serif;caret-color:transparent;outline:none} p{margin:20px}</style></head><body><input id="i" aria-label="Name"><p id="count">0</p><p id="s">Elsewhere</p><script>var i=document.getElementById("i");i.addEventListener("input",function(){document.getElementById("count").textContent=String(i.value.length);});</script></body></html>`;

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

/** The id of the twin's focused element, in design `b`. */
const twinFocus = (page) =>
  page.evaluate(
    () =>
      document.querySelector(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      )?.shadowRoot?.activeElement?.id ?? null,
  );

/** Six 300 × 300 designs, `b` the one with `html`, at `scale`, touch on. */
async function proxyScene(
  engine,
  name,
  { html, scale, touch = true, first = false, held },
) {
  const browser = await engine.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: touch,
    isMobile: touch && name === "Chromium",
  });
  const page = await context.newPage();
  if (held) await page.route(held, () => {});
  const keys = first
    ? ["b", "a", "c", "d", "e", "f"]
    : ["a", "c", "d", "e", "f", "b"];
  await mount(page, {
    touch,
    pool: touch ? undefined : 1,
    pages: keys.map((key, index) => ({
      key,
      title: key.toUpperCase(),
      html: key === "b" ? html : TOGGLE,
      viewport: { width: 300, height: 300 },
      placement: { x: (index % 2) * 360, y: Math.floor(index / 2) * 360 },
    })),
  });
  await page.evaluate(
    (s) => window.__view.update(() => ({ fit: false, scale: s, x: 10, y: 10 })),
    scale,
  );
  await page.waitForSelector(
    `[data-testid="plan-canvas"][data-scale="${scale}"]`,
  );
  await page.waitForSelector(
    '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
  );
  await page.waitForFunction(
    ([touching, drawing]) =>
      (!touching ||
        document.querySelectorAll('[data-revealed="true"]').length > 0) &&
      (drawing || !document.querySelector('iframe[title="b"]')),
    [touch, !!held],
    { timeout: 15_000 },
  );
  // Below 50% on a touch screen a page is drawn by a hidden frame again once
  // the canvas is still (#33476), so its frame goes, comes back and goes. A
  // tap while it is there starts no proxy, on purpose (as before #33476): on
  // iOS what is typed in one was lost. So wait until that drawing is over, not
  // only between; or, for a page held loading, until it is well under way.
  if (touch && scale < 0.5)
    await page.waitForFunction(
      (drawing) => {
        if (!!document.querySelector('[data-baking="true"]') !== drawing)
          window.__since = undefined;
        else window.__since ??= performance.now();
        return performance.now() - window.__since > 500;
      },
      !!held,
      { timeout: 15_000 },
    );
  const box = await page
    .locator('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
    .boundingBox();
  /** A client point at page px (x, y) in design `b`. */
  const at = (x, y) => ({ x: box.x + x * scale, y: box.y + y * scale });
  const tap = async (x, y) => {
    const point = at(x, y);
    if (touch) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
  };
  const frame = async () =>
    (await page.waitForSelector('iframe[title="b"]')).contentFrame();
  const proxyOn = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-page-key="b"] [data-text-proxy]') !==
        null,
    );
  /** The twin's field, as the canvas's document sees it. */
  const proxyField = () =>
    page.evaluate(() => {
      const host = document.querySelector(
        '[data-page-key="b"] [data-testid="plan-canvas-twin"]',
      );
      const root = host?.shadowRoot;
      const field = root?.querySelector("#i, #ed");
      if (!field) return null;
      const rect = field.getBoundingClientRect();
      return {
        focused: root.activeElement === field,
        value: "value" in field ? field.value : field.textContent,
        start: "selectionStart" in field ? field.selectionStart : null,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        inert: root.querySelector("[data-cp-twin-box]").hasAttribute("inert"),
      };
    });
  const hole = () =>
    page.evaluate(() => {
      const frame = document.querySelector('iframe[title="b"]');
      const wrap = frame?.closest(".cpc-frame, .cpc-twin-frame");
      return wrap ? wrap.style.clipPath || wrap.style.webkitClipPath || "" : "";
    });
  // It goes with the canvas's next drawing, a moment after the proxy's mark.
  const noHole = () =>
    page.waitForFunction(
      () => {
        const wrap = document
          .querySelector('iframe[title="b"]')
          ?.closest(".cpc-frame, .cpc-twin-frame");
        return !wrap?.style.clipPath && !wrap?.style.webkitClipPath;
      },
      null,
      { timeout: 5_000 },
    );
  return { browser, page, at, tap, frame, proxyOn, proxyField, hole, noHole };
}

for (const [name, engine] of [
  ["WebKit", webkit],
  ["Chromium", chromium],
])
  for (const scale of [0.25, 0.4])
    test(`${name} touch at 390 × 844 and ${scale * 100}%: one tap on a twin's text field ${name === "WebKit" ? "focuses its proxy at the frame field's exact box, and typing reaches the frame, whose input listener updates after reveal" : "focuses the frame's field directly, with no proxy (#30016 path)"} (#30096)`, async () => {
      const scene = await proxyScene(engine, name, { html: COUNTER, scale });
      const { page } = scene;
      try {
        await scene.tap(100, 36);
        await page.waitForSelector(
          '[data-page-key="b"][data-revealed="true"]',
          {
            timeout: 10_000,
          },
        );
        const frame = await scene.frame();
        if (name === "Chromium") {
          await frame.waitForFunction(
            () => document.activeElement?.id === "i" && document.hasFocus(),
            null,
            { timeout: 5_000 },
          );
          assert.equal(await scene.proxyOn(), false, "no proxy in Chromium");
          await page.keyboard.type("Ada");
          assert.equal(
            await frame.evaluate(() => document.getElementById("i").value),
            "Ada",
          );
          assert.equal(await scene.proxyOn(), false);
          return;
        }
        // The proxy has the focus, in the canvas's document, from the one tap.
        const proxy = await scene.proxyField();
        assert.equal(proxy.focused, true, "the twin's field has the focus");
        assert.equal(await scene.proxyOn(), true);
        await page.keyboard.type("Ada");
        await frame.waitForFunction(
          () => document.getElementById("i").value === "Ada",
          null,
          { timeout: 5_000 },
        );
        // The page's own listener ran, and its counter is drawn by the frame.
        assert.equal(
          await frame.evaluate(
            () => document.getElementById("count").textContent,
          ),
          "3",
        );
        // On the frame field's exact box, the frame cut open there only.
        const live = await page.evaluate(() => {
          const iframe = document.querySelector('iframe[title="b"]');
          return iframe.getBoundingClientRect().toJSON();
        });
        const inner = await frame.evaluate(() =>
          document.getElementById("i").getBoundingClientRect().toJSON(),
        );
        const now = await scene.proxyField();
        for (const side of ["x", "y"])
          assert.ok(
            Math.abs(now.rect[side] - (live[side] + inner[side] * scale)) < 0.5,
            `the proxy's ${side} is the frame field's (${now.rect[side]} vs ${live[side] + inner[side] * scale})`,
          );
        for (const side of ["width", "height"])
          assert.ok(Math.abs(now.rect[side] - inner[side] * scale) < 0.5);
        assert.match(await scene.hole(), /polygon\(evenodd/);
        assert.equal(now.value, "Ada");
      } finally {
        await scene.browser.close();
      }
    });

test("Chromium desktop: a click on a twin's text field focuses the frame's field directly; no proxy is mounted (#30096)", async () => {
  const scene = await proxyScene(chromium, "Chromium", {
    html: COUNTER,
    scale: 0.4,
    touch: false,
    first: true,
  });
  const { page } = scene;
  try {
    await scene.tap(100, 36);
    const frame = await scene.frame();
    await frame.waitForFunction(
      () => document.activeElement?.id === "i" && document.hasFocus(),
      null,
      { timeout: 5_000 },
    );
    assert.equal(await scene.proxyOn(), false);
    await page.keyboard.type("Ada");
    assert.equal(
      await frame.evaluate(() => document.getElementById("i").value),
      "Ada",
    );
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 40%: the tap's caret is kept, a page script's reformatting is mirrored with the caret at its end, and a composition arrives as it is typed (#30096, #33904)", async () => {
  const scene = await proxyScene(webkit, "WebKit", { html: CARD, scale: 0.4 });
  const { page } = scene;
  try {
    // Between "hello" and " world" (monospace: about 9.6 px a character,
    // from the field's 20 px margin, 1 px border and 1 px padding).
    await scene.tap(20 + 2 + 9.6 * 5 + 2, 36);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await scene.frame();
    const tapped = await scene.proxyField();
    assert.equal(tapped.focused, true);
    assert.equal(tapped.start, 5, "the caret where the tap was");
    await page.keyboard.type(",");
    await frame.waitForFunction(
      () => document.getElementById("i").value === "hello, world",
      null,
      { timeout: 5_000 },
    );
    assert.equal(
      await frame.evaluate(() => document.getElementById("i").selectionStart),
      6,
      "the frame's caret follows the proxy's",
    );
    // Reformatted by the page as it is typed: the proxy shows what the
    // frame holds, its caret at the end.
    await page.evaluate(() => {
      const field = document
        .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
        .shadowRoot.querySelector("#i");
      field.select();
    });
    await page.keyboard.type("12345678");
    await frame.waitForFunction(
      () => document.getElementById("i").value === "1234 5678",
      null,
      { timeout: 5_000 },
    );
    await page.waitForFunction(() => {
      const field = document
        .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
        .shadowRoot.querySelector("#i");
      return field.value === "1234 5678" && field.selectionStart === 9;
    });
    // A composition (an IME's) is said as it is typed, as the page would hear
    // it typed there: a press on its Send may come before the end.
    const inputs = await frame.evaluate(() => {
      window.__inputs = [];
      document
        .getElementById("i")
        .addEventListener("input", (event) =>
          window.__inputs.push([event.data, event.isComposing]),
        );
      for (const type of ["start", "end"])
        document
          .getElementById("i")
          .addEventListener(`composition${type}`, (event) =>
            window.__inputs.push([type, event.data]),
          );
    });
    void inputs;
    await page.evaluate(() => {
      const field = document
        .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
        .shadowRoot.querySelector("#i");
      field.value = "";
      field.dispatchEvent(
        new CompositionEvent("compositionstart", { data: "" }),
      );
      field.value = "にほ";
      field.dispatchEvent(
        new InputEvent("input", {
          isComposing: true,
          data: "にほ",
          inputType: "insertCompositionText",
        }),
      );
      field.value = "日本";
      field.dispatchEvent(
        new InputEvent("input", {
          isComposing: true,
          data: "日本",
          inputType: "insertCompositionText",
        }),
      );
      // Safari confirms it: out, then in again.
      for (const [value, inputType] of [
        ["", "deleteCompositionText"],
        ["日本", "insertFromComposition"],
      ]) {
        field.value = value;
        field.dispatchEvent(
          new InputEvent("input", { data: value || null, inputType }),
        );
      }
      field.dispatchEvent(
        new CompositionEvent("compositionend", { data: "日本" }),
      );
    });
    await frame.waitForFunction(
      () => window.__inputs.some(([type]) => type === "end"),
      null,
      { timeout: 5_000 },
    );
    assert.deepEqual(await frame.evaluate(() => window.__inputs), [
      ["start", ""],
      ["にほ", true],
      ["日本", true],
      ["end", "日本"],
    ]);
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 390 × 844: a tap elsewhere on the design commits the value and removes the proxy with no pixel or box change; the next tap lands in the frame and focuses natively (#30096)", async (t) => {
  const scene = await proxyScene(webkit, "WebKit", {
    html: COUNTER,
    scale: 0.4,
  });
  const { page } = scene;
  try {
    await scene.tap(100, 36);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await scene.frame();
    await page.keyboard.type("Grace");
    await frame.waitForFunction(
      () => document.getElementById("count").textContent === "5",
      null,
      { timeout: 5_000 },
    );
    const clip = await page.locator('[data-page-key="b"]').boundingBox();
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    await settle();
    const before = await page.screenshot({ clip });
    // A tap on the design's text below: the frame takes it, the proxy ends.
    await scene.tap(100, 120);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="b"] [data-text-proxy]'),
      null,
      { timeout: 5_000 },
    );
    await scene.noHole();
    const field = await scene.proxyField();
    assert.equal(field.inert, true, "the twin is inert again");
    assert.equal(field.focused, false);
    assert.equal(
      await frame.evaluate(() => document.getElementById("i").value),
      "Grace",
    );
    await settle();
    const after = await page.screenshot({ clip });
    const box = await page.locator('[data-page-key="b"]').boundingBox();
    assert.deepEqual(box, clip, "no box change");
    writeFileSync(
      join(process.env.TWIN_QA_DIR || scratch, "proxy-before-removal.png"),
      before,
    );
    writeFileSync(
      join(process.env.TWIN_QA_DIR || scratch, "proxy-after-removal.png"),
      after,
    );
    // The frame drawn clipped and unclipped can round a colour channel by a
    // few levels (5/255 seen) where its layer is masked: nothing a person
    // can see. No pixel moves by more than 8/255.
    const strict = await pixelDifference(page, before, after, 0);
    const seen = await pixelDifference(page, before, after, 8);
    t.diagnostic(`${(strict * 100).toFixed(3)}% of pixels differ at all`);
    assert.equal(seen, 0, `${(seen * 100).toFixed(3)}% of pixels changed`);
    // The frame is on top: the next tap on the field focuses it natively.
    await scene.tap(100, 36);
    await frame.waitForFunction(
      () => document.activeElement?.id === "i" && document.hasFocus(),
      null,
      { timeout: 5_000 },
    );
    assert.equal(await scene.proxyOn(), false);
    await page.keyboard.type("!");
    assert.equal(
      await frame.evaluate(() => document.getElementById("i").value),
      "Grace!",
    );
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 40%: a contenteditable editor that cancels beforeinput falls back to the second tap, with no proxy or hole left (#30096)", async () => {
  const scene = await proxyScene(webkit, "WebKit", { html: RICH, scale: 0.4 });
  const { page } = scene;
  try {
    await scene.tap(100, 40);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="b"] [data-text-proxy]'),
      null,
      { timeout: 5_000 },
    );
    await scene.noHole();
    assert.equal((await scene.proxyField()).inert, true);
    const frame = await scene.frame();
    await scene.tap(100, 40);
    await frame.waitForFunction(
      () => document.activeElement?.id === "ed" && document.hasFocus(),
      null,
      { timeout: 5_000 },
    );
    await page.keyboard.type("!");
    assert.equal(
      await frame.evaluate(() => document.getElementById("ed").textContent),
      "Rich!",
    );
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 25%: the hole is the field's own box, and the frame's field draws the browser's own focus ring itself while the proxy lasts, then no more (#30096)", async () => {
  const scale = 0.25;
  const scene = await proxyScene(webkit, "WebKit", { html: RINGS, scale });
  const { page } = scene;
  try {
    await scene.tap(100, 36);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await scene.frame();
    await frame.waitForFunction(
      () => document.getElementById("i").style.outlineStyle === "auto",
      null,
      { timeout: 5_000 },
    );
    const field = await frame.evaluate(() =>
      document.getElementById("i").getBoundingClientRect().toJSON(),
    );
    const [left, top, right, bottom] = holeBox(await scene.hole());
    for (const [got, want, side] of [
      [left, field.left, "left"],
      [top, field.top, "top"],
      [right, field.right, "right"],
      [bottom, field.bottom, "bottom"],
    ])
      assert.ok(Math.abs(got - want) < 0.5, `hole ${side} ${got} vs ${want}`);
    // Ended: the frame's field is its own again.
    await scene.tap(100, 150);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="b"] [data-text-proxy]'),
    );
    await frame.waitForFunction(
      () => !document.getElementById("i").getAttribute("style"),
      null,
      { timeout: 5_000 },
    );
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 40%: a wrapper's :focus-within ring and label are drawn by the frame's own elements, and a live counter right under the field stays the frame's, outside the hole (#30096)", async () => {
  const scale = 0.4;
  const scene = await proxyScene(webkit, "WebKit", { html: RINGS, scale });
  const { page } = scene;
  try {
    // The search field, in its group below the first field.
    const at = await (async () => {
      const probe = await webkit.launch();
      try {
        const p = await probe.newPage({
          viewport: { width: 300, height: 300 },
        });
        await p.setContent(RINGS);
        return await p.evaluate(() => {
          const r = document.getElementById("q").getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
      } finally {
        await probe.close();
      }
    })();
    await scene.tap(at.x, at.y);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    assert.equal(await twinFocus(page), "q");
    const frame = await scene.frame();
    await frame.waitForFunction(
      () => {
        const group = document.querySelector(".group");
        const label = document.querySelector("label");
        return (
          /rgb/.test(group.style.boxShadow) &&
          label.style.color === "rgb(37, 99, 235)" &&
          label.style.fontWeight === "700"
        );
      },
      null,
      { timeout: 5_000 },
    );
    // What the frame says of its DOM (for its twin) from here on.
    await page.evaluate(() => {
      window.__snaps = [];
      window.addEventListener("message", (event) => {
        if (event.data?.type === "cp-plan-dom-snapshot")
          window.__snaps.push(event.data.html);
      });
    });
    await page.keyboard.type("Ada");
    await frame.waitForFunction(
      () => document.getElementById("n").textContent === "3 / 40",
    );
    // Its DOM, said while the proxy's look is on its elements, is the
    // page's own: no focus look baked into the twin it draws.
    const said = await page.waitForFunction(
      () => window.__snaps.find((html) => html.includes("3 / 40")) ?? null,
      null,
      { timeout: 5_000 },
    );
    const html = await said.jsonValue();
    assert.doesNotMatch(html, /class="group"[^>]*style=/);
    assert.doesNotMatch(html, /<label[^>]*style=/);
    const counter = await frame.evaluate(() =>
      document.getElementById("n").getBoundingClientRect().toJSON(),
    );
    const [, , , bottom] = holeBox(await scene.hole());
    assert.ok(
      counter.top >= bottom,
      `the counter (top ${counter.top}) is under the hole (bottom ${bottom})`,
    );
  } finally {
    await scene.browser.close();
  }
});

/** A button that counts, in a page still loading, so its hidden frame stays. */
const LOADING = `<!doctype html><html><head><style>body{margin:0} button{display:block;width:200px;height:60px;margin:20px}</style></head><body><button id="button">0</button><img alt="" src="http://held.test/held.png"><script>var b=document.getElementById("button");b.onclick=function(){b.textContent=Number(b.textContent)+1}</script></body></html>`;

test("WebKit touch at 40%: a tap on a page whose hidden frame is still drawing it lands on its twin, not in that frame, and presses once (#33476)", async () => {
  const scene = await proxyScene(webkit, "WebKit", {
    html: LOADING,
    scale: 0.4,
    held: "http://held.test/**", // Never answered.
  });
  const { page } = scene;
  try {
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
    await scene.tap(120, 50);
    assert.deepEqual(await page.evaluate(() => window.__tapped), {
      page: "b",
      baking: true,
    });
    const frame = await scene.frame();
    await frame.waitForFunction(
      () => document.getElementById("button").textContent !== "0",
    );
    assert.equal(await frame.textContent("#button"), "1");
  } finally {
    await scene.browser.close();
  }
});

/** A page that draws once it is seen, a frame later. */
const SEEN = `<!doctype html><html><body><div id="s" style="height:40px">Not seen</div><script>var s=document.getElementById("s");new IntersectionObserver(function(e,o){if(!e[0].isIntersecting)return;o.disconnect();requestAnimationFrame(function(){s.textContent="Seen"})}).observe(s)</script></body></html>`;

test("WebKit touch at 40%: a page that draws only once it is seen is drawn by its hidden frame, clipped as it is (#33476)", async () => {
  const scene = await proxyScene(webkit, "WebKit", { html: SEEN, scale: 0.4 });
  try {
    await scene.page.waitForFunction(() =>
      document
        .querySelector('[data-page-key="b"] [data-testid="plan-canvas-twin"]')
        .shadowRoot.textContent.includes("Seen"),
    );
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 40%: Tab moves the proxy to the next text field and Shift+Tab back, each one's typing reaching its frame field; past the last, the frame takes the focus, never the page (#30096)", async () => {
  const scale = 0.4;
  const scene = await proxyScene(webkit, "WebKit", { html: RINGS, scale });
  const { page } = scene;
  try {
    await scene.tap(100, 36);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await scene.frame();
    const value = (id) =>
      frame.evaluate((which) => document.getElementById(which).value, id);
    assert.equal(await twinFocus(page), "i");
    await page.keyboard.type("A");
    await frame.waitForFunction(
      () => document.getElementById("i").value === "A",
    );
    await page.keyboard.press("Tab");
    assert.equal(await twinFocus(page), "q", "the next text field");
    assert.equal(await scene.proxyOn(), true);
    await page.keyboard.type("B");
    await frame.waitForFunction(
      () => document.getElementById("q").value === "B",
    );
    assert.equal(await value("i"), "A");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await twinFocus(page), "i", "back to the first");
    // Tabbed into, its text is selected: typing replaces it.
    await page.keyboard.type("C");
    await frame.waitForFunction(
      () => document.getElementById("i").value === "C",
    );
    // Option+Tab (Safari's every-control Tab) is the same: never into a
    // hidden copy.
    await page.keyboard.press("Alt+Tab");
    assert.equal(await twinFocus(page), "q");
    assert.equal(await scene.proxyOn(), true);
    await page.keyboard.press("Tab");
    assert.equal(await twinFocus(page), "z");
    await page.keyboard.press("Tab");
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="b"] [data-text-proxy]'),
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.tagName),
      "IFRAME",
      "the frame has the focus, not the page",
    );
    await scene.noHole();
  } finally {
    await scene.browser.close();
  }
});

test("WebKit touch at 40%: a style the page itself writes on the field while the proxy lasts is the page's when it ends, not put back to before (#30096)", async () => {
  const scale = 0.4;
  const scene = await proxyScene(webkit, "WebKit", { html: MARKED, scale });
  const { page } = scene;
  try {
    await scene.tap(100, 36);
    await page.waitForSelector('[data-page-key="b"][data-revealed="true"]', {
      timeout: 10_000,
    });
    const frame = await scene.frame();
    // The proxy's focus look is on the frame's field.
    await frame.waitForFunction(
      () => document.getElementById("i").style.outlineStyle === "auto",
      null,
      { timeout: 5_000 },
    );
    // What the frame says of its DOM (for its twin) from here on.
    await page.evaluate(() => {
      window.__snaps = [];
      window.addEventListener("message", (event) => {
        if (event.data?.type === "cp-plan-dom-snapshot")
          window.__snaps.push(event.data.html);
      });
    });
    await page.keyboard.type("Ada");
    await frame.waitForFunction(
      () => document.getElementById("i").style.outlineColor === "red",
    );
    // Said while the proxy lasts, its DOM keeps the page's own outline and
    // drops only the proxy's look.
    const said = await page.waitForFunction(
      () =>
        window.__snaps.find((html) =>
          /id="i"[^>]*style="[^"]*red/.test(html),
        ) ?? null,
      null,
      { timeout: 5_000 },
    );
    const field = /<input[^>]*id="i"[^>]*>/.exec(await said.jsonValue())[0];
    assert.match(field, /solid/);
    assert.doesNotMatch(field, /auto/);
    await scene.tap(100, 100);
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="b"] [data-text-proxy]'),
    );
    const outline = await frame.evaluate(() => {
      const style = document.getElementById("i").style;
      return { style: style.outlineStyle, color: style.outlineColor };
    });
    assert.deepEqual(outline, { style: "solid", color: "red" });
  } finally {
    await scene.browser.close();
  }
});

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

/** In page: which state of `page` the page's twin shows. */
const twinShows = (page, key) =>
  page.evaluate((k) => {
    const root = document.querySelector(
      `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
    )?.shadowRoot;
    if (!root) return null;
    return [...root.querySelectorAll("[data-kit-state]")]
      .filter((el) => !el.hasAttribute("hidden"))
      .map((el) => el.getAttribute("data-kit-state"));
  }, key);

/** Until the page's twin shows `state` of `page` alone. */
const waitTwin = (page, key, state) =>
  page.waitForFunction(
    ([k, want]) => {
      const root = document.querySelector(
        `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
      )?.shadowRoot;
      if (!root) return false;
      const shown = [...root.querySelectorAll("[data-kit-state]")]
        .filter((el) => !el.hasAttribute("hidden"))
        .map((el) => el.getAttribute("data-kit-state"));
      return shown.length === 1 && shown[0] === want;
    },
    [key, state],
  );

/** What the strip's pills say, and which is pressed. */
const stripState = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="plan-canvas-state"]')].map(
      (b) =>
        `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`,
    ),
  );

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

test("Chromium 1280 × 800: a page's state strip switches its Static Twin, is given back to its live frame, switches the frame, and Reset puts it back (#30658)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await mount(
      page,
      {
        pool: 1,
        pages: [
          {
            key: "states",
            title: LONG_TITLE,
            html: STATES_PAGE,
            viewport: { width: 1280, height: 800 },
            placement: { x: 0, y: 0 },
          },
          {
            key: "other",
            title: "Other",
            html: sharedPage("O"),
            viewport: { width: 390, height: 844 },
            placement: { x: 1400, y: 0 },
          },
        ],
      },
      undefined,
      0.8,
    );
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.8, x: 20, y: 40 })),
    );
    await page.waitForSelector('[data-testid="plan-canvas-states"]');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-testid="plan-canvas-twin"]').length >
        0,
    );
    assert.deepEqual(await stripState(page), [
      "default*",
      "loading",
      "empty",
      "error",
    ]);
    assertNoOverlap(await labelBoxes(page), "1280");

    // The pointer on the other page: that one is the live one.
    const other = await page.locator('[data-page-key="other"]').boundingBox();
    await page.mouse.move(other.x + 20, other.y + 20);
    await page.waitForSelector('[data-page-key="other"] iframe');
    await page.waitForFunction(
      () => !document.querySelector('[data-page-key="states"] iframe'),
    );
    // On its twin (no frame): the pill switches what the twin draws.
    await page.click('[data-testid="plan-canvas-state"][data-state="empty"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="plan-canvas-state"][data-state="empty"]',
          )
          ?.getAttribute("aria-pressed") === "true",
    );
    await waitTwin(page, "states", "page:empty");

    // Live: its new frame is given the state, and says its groups.
    const box = await page.locator('[data-page-key="states"]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForSelector(
      '[data-page-key="states"][data-revealed="true"]',
    );
    const frame = await frameOfPage(page, "states");
    await frame.waitForFunction(
      () =>
        !document.getElementById("s-empty").hidden &&
        document.getElementById("s-default").hidden,
    );
    // A pill on the live frame switches it.
    await page.click('[data-testid="plan-canvas-state"][data-state="error"]');
    await frame.waitForFunction(
      () =>
        !document.getElementById("s-error").hidden &&
        document.getElementById("s-empty").hidden,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="plan-canvas-state"][data-state="error"]',
          )
          ?.getAttribute("aria-pressed") === "true",
    );
    assertNoOverlap(await labelBoxes(page), "1280 live");
    // Let go, its twin (not drawn while the frame covered it) shows it.
    const letGo = async () => {
      await page.mouse.move(other.x + 20, other.y + 20);
      await page.waitForFunction(
        () => !document.querySelector('[data-page-key="states"] iframe'),
      );
    };
    const goLive = async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForSelector(
        '[data-page-key="states"][data-revealed="true"]',
      );
      return frameOfPage(page, "states");
    };
    await letGo();
    await waitTwin(page, "states", "page:error");
    // Live again: the page's own trigger moves the strip too.
    const again = await goLive();
    await again.waitForFunction(
      () => !document.getElementById("s-error").hidden,
    );
    // Pressed by a script: a person's press would keep the page live (#33435).
    await again.evaluate(() => document.querySelector("button").click());
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="plan-canvas-state"][data-state="loading"]',
          )
          ?.getAttribute("aria-pressed") === "true",
    );
    // Reset: as it loaded, in the frame, the strip and the twin.
    await page.click('[data-testid="plan-canvas-state-reset"]');
    await again.waitForFunction(
      () =>
        !document.getElementById("s-default").hidden &&
        document.getElementById("s-loading").hidden,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="plan-canvas-state"][data-state="default"]',
          )
          ?.getAttribute("aria-pressed") === "true",
    );
    await page.screenshot({
      path: join(process.env.QA_SHOTS ?? scratch, "kit-states-1280-live.png"),
    });
    await letGo();
    await waitTwin(page, "states", "page:default");
    await page.screenshot({
      path: join(process.env.QA_SHOTS ?? scratch, "kit-states-1280.png"),
    });
  } finally {
    await browser.close();
  }
});

for (const [name, viewport, touch, scale] of [
  ["1024 × 800, a long title", { width: 1024, height: 800 }, false, 0.75],
  ["390 × 844 touch", { width: 390, height: 844 }, true, 0.85],
]) {
  test(`Chromium ${name}: the strip and the title share the label's line with no overlap or sideways spill, and a pill still switches the twin (#30658)`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport,
        // Touch, at the window's own width (the harness has no viewport
        // meta, which a mobile emulation would lay out at 980 px).
        ...(touch ? { hasTouch: true } : {}),
      });
      const width = viewport.width === 390 ? 390 : 1280;
      await mount(page, {
        pool: 0,
        touch,
        budget: touch ? 4_000_000 : undefined,
        pages: [
          {
            key: "states",
            title: LONG_TITLE,
            html: STATES_PAGE,
            viewport: { width, height: 800 },
            placement: { x: 0, y: 0 },
          },
        ],
      });
      // As wide as the window, less a margin each side.
      const fit = (viewport.width - 24) / width;
      await page.evaluate(
        (s) =>
          window.__view.update(() => ({ fit: false, scale: s, x: 12, y: 40 })),
        Math.min(scale, fit),
      );
      await page.waitForSelector('[data-testid="plan-canvas-states"]');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="plan-canvas-twin"]').length >
          0,
      );
      const first = await labelBoxes(page);
      assertNoOverlap(first, name);
      // A touch screen's pills are its label actions' touch size.
      if (touch)
        assert.ok(
          first.pillHeight >= 32,
          `${name}: pills ${first.pillHeight} tall`,
        );
      await page.evaluate(() =>
        window.addEventListener("message", (event) => {
          const html =
            event.data?.type === "cp-plan-dom-snapshot" ? event.data.html : "";
          if (
            /id="s-loading">/.test(html) &&
            /id="s-default" hidden/.test(html)
          )
            window.__twinLoading = true;
        }),
      );
      const pill = page.locator(
        '[data-testid="plan-canvas-state"][data-state="loading"]',
      );
      await pill.scrollIntoViewIfNeeded();
      if (touch) await pill.tap();
      else await pill.click();
      if (touch) {
        // A tap on the label is a tap on the page: on a touch screen it goes
        // live, its new frame is given the state, and the twin's DOM (drawn
        // once the frame lets go) is the frame's, in that state.
        const frame = await (
          await page.waitForSelector('[data-frame-key="states"] iframe')
        ).contentFrame();
        await frame.waitForFunction(
          () =>
            !document.getElementById("s-loading").hidden &&
            document.getElementById("s-default").hidden,
        );
        await page.waitForFunction(() => window.__twinLoading === true);
      } else await waitTwin(page, "states", "page:loading");
      assertNoOverlap(await labelBoxes(page), `${name} after`);
      await page.screenshot({
        path: join(
          process.env.QA_SHOTS ?? scratch,
          `kit-states-${viewport.width}.png`,
        ),
      });
    } finally {
      await browser.close();
    }
  });
}

test("Chromium: below 240 screen px, at low zoom, a label is its title alone: no strip (#30658)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await mount(page, {
      pool: 0,
      pages: [
        {
          key: "states",
          title: LONG_TITLE,
          html: STATES_PAGE,
          viewport: { width: 900, height: 600 },
          placement: { x: 0, y: 0 },
        },
        {
          key: "below",
          title: "Below",
          html: STATES_PAGE,
          viewport: { width: 900, height: 600 },
          placement: { x: 0, y: 640 },
        },
      ],
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.25, x: 20, y: 40 })),
    );
    await page.waitForSelector(
      '[data-testid="plan-canvas"][data-scale="0.25"]',
    );
    await page.waitForSelector('[data-testid="plan-canvas-states"]', {
      state: "attached",
    });
    const shown = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="plan-canvas-states"]')].map(
        (s) => getComputedStyle(s).display,
      ),
    );
    assert.deepEqual(shown, ["none", "none"]);
    // The compact label (rows close together) is still one line.
    const labels = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="plan-canvas-label"]')].map(
        (l) => ({
          compact: l.dataset.compact === "true",
          over:
            l.scrollWidth > l.clientWidth + 1 &&
            getComputedStyle(l).overflow !== "hidden",
        }),
      ),
    );
    assert.ok(labels.every((l) => !l.over));
  } finally {
    await browser.close();
  }
});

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

test("Chromium 1024 × 800, three groups: a wheel over the strip scrolls its pills, not the canvas; a fade marks the cut edge and Reset stays whole (#30658)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 800 },
    });
    await mount(page, {
      pool: 0,
      pages: [
        {
          key: "many",
          title: LONG_TITLE,
          html: MANY_GROUPS_PAGE,
          viewport: { width: 1280, height: 800 },
          placement: { x: 0, y: 0 },
        },
        // Far below and right, so the canvas has room to pan either way.
        {
          key: "far",
          title: "Far",
          html: sharedPage("far"),
          viewport: { width: 1280, height: 800 },
          placement: { x: 4000, y: 4000 },
        },
      ],
    });
    await page.evaluate(() =>
      window.__view.update(() => ({ fit: false, scale: 0.45, x: 200, y: 200 })),
    );
    // Its cut edge is marked once it has been measured.
    await page.waitForSelector(
      '[data-testid="plan-canvas-states-scroll"][data-cut-end]',
    );
    const strip = page.getByTestId("plan-canvas-states-scroll");
    const read = () =>
      strip.evaluate((el) => ({
        scroll: el.scrollLeft,
        max: el.scrollWidth - el.clientWidth,
        cutStart: el.hasAttribute("data-cut-start"),
        cutEnd: el.hasAttribute("data-cut-end"),
        label: (({ left, top }) => `${Math.round(left)},${Math.round(top)}`)(
          document
            .querySelector('[data-testid="plan-canvas-label"]')
            .getBoundingClientRect(),
        ),
      }));
    const before = await read();
    assert.ok(before.max > 0, "the pills do not all fit");
    assert.equal(before.scroll, 0);
    assert.deepEqual([before.cutStart, before.cutEnd], [false, true]);
    assertNoOverlap(await labelBoxes(page), "1024 three groups");

    // An ordinary mouse wheel (down) over the pills moves them along.
    const at = await strip.boundingBox();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(
      () => document.querySelector(".cpc-states-scroll").scrollLeft > 0,
    );
    // Any pan the canvas would draw is drawn by the next frames.
    const frames = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    await frames();
    const moved = await read();
    assert.equal(moved.label, before.label, "the canvas did not pan");
    assert.equal(moved.cutStart, true);

    // To the end: the last group's last pill and Reset are both reachable.
    await page.mouse.wheel(0, 2000);
    await page.waitForFunction(() => {
      const el = document.querySelector(".cpc-states-scroll");
      return el.scrollLeft >= el.scrollWidth - el.clientWidth - 1;
    });
    await frames();
    const end = await read();
    assert.deepEqual([end.cutStart, end.cutEnd], [true, false]);
    assert.equal(end.label, before.label, "the canvas did not pan");
    assertNoOverlap(await labelBoxes(page), "1024 three groups, scrolled");
    await page
      .locator(
        '[data-testid="plan-canvas-state"][data-group="form"][data-state="error"]',
      )
      .click();
    await page.waitForFunction(() => {
      const root = document.querySelector(
        '[data-page-key="many"] [data-testid="plan-canvas-twin"]',
      )?.shadowRoot;
      const shown = [...(root?.querySelectorAll("[data-kit-state]") ?? [])]
        .filter((el) => !el.hasAttribute("hidden"))
        .map((el) => el.getAttribute("data-kit-state"));
      return shown.join(" ") === "page:default toast:none form:error";
    });
    await page.screenshot({
      path: join(process.env.QA_SHOTS ?? scratch, "kit-states-1024-groups.png"),
    });
  } finally {
    await browser.close();
  }
});
