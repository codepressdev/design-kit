import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { loadCanvas } from "./helpers/canvas.mjs";

/**
 * #30016: the Static Twin's compiler (`shadowTwin.ts`), the live pool's
 * arithmetic (`canvasModel.ts`) and the bridge's new messages
 * (`planBridge.ts`). The DOM half (shared sheets, the parsed-tree sweep, the
 * swap) runs in a real browser: `test/browser/canvas-twin.test.mjs`.
 */

const {
  compileTwin,
  compileTwinCss,
  inertStyleText,
  hasStartupScript,
  isScriptRenderedHtml,
  isRiskyUrl,
  planPagePaper,
  planPagePaperCacheForTest,
  sanitizeTwinMarkup,
  twinDrawsSomething,
  twinMediaMatches,
  twinSelector,
  twinViewportToPixels,
  twinHash,
  TWIN_INERT_CSS,
  PLAN_DESKTOP_LIVE_POOL,
  PLAN_DESKTOP_TWIN_CAP,
  PLAN_TWINS_PER_FRAME,
  PLAN_TOUCH_LIVE_POOL,
  PLAN_HOVER_PROMOTE_MS,
  PLAN_TOUCH_HOVER_PROMOTE_MS,
  twinWindow,
  keepWindow,
  mayBeUnlikeCopy,
  capTwins,
  pagesOnScreen,
  PLAN_TOUCH_LOW_ZOOM_BUDGET,
  PLAN_TOUCH_TWIN_CAP,
  PLAN_TOUCH_VIEW_TWIN_CAP,
  rasterCost,
  sliceTwinMounts,
  twinsPerTurn,
  PLAN_HOVER_HALO_PX,
  twinFlatLayers,
  pagesNearPointer,
  selectLivePool,
  touchFrames,
  PLAN_BRIDGE_SCRIPT,
  PLAN_SNAPSHOT_MAX_CHARS,
  PLAN_PAGE_MAX_HEIGHT,
  parsePlanBridgeMessage,
  planCapture,
  planLook,
  planReplayTap,
  planRestore,
} = await loadCanvas();

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

/** Two designs from one kit: the same CSS, drawn at a phone's and a
 *  desktop's viewport. */
const SHARED_CSS = `
:root { --brand: #0090ff; }
html.dark { color-scheme: dark; --surface: #111; }
body { margin: 0; background: var(--surface, #fff); }
.hero { height: 50vh; width: 100vw; }
.sidebar { display: none; }
@media (min-width: 768px) { .sidebar { display: block; } .stack { flex-direction: row; } }
@media (max-width: 767px) { .stack { flex-direction: column; } }
@media (orientation: portrait) { .tall-only { display: block; } }
@media (prefers-color-scheme: dark) { .auto { color: white; } }
`;
const page = (body) =>
  `<!doctype html><html class="dark" lang="en"><head><style>${SHARED_CSS}</style></head><body class="app">${body}</body></html>`;

test("a page's @media width, height and orientation queries are decided against its own viewport, not the window's (#30016)", () => {
  const phone = compileTwin(page("<div class=sidebar></div>"), PHONE);
  const desktop = compileTwin(page("<div class=sidebar></div>"), DESKTOP);
  // At 390 px the sidebar's min-width rule is gone and the column rule is in.
  assert.ok(!phone.css.includes(".sidebar { display: block; }"));
  assert.ok(phone.css.includes(".stack { flex-direction: column; }"));
  assert.ok(phone.css.includes(".tall-only { display: block; }"));
  // At 1280 px the reverse, and no longer portrait.
  assert.ok(desktop.css.includes(".sidebar { display: block; }"));
  assert.ok(!desktop.css.includes("flex-direction: column"));
  assert.ok(!desktop.css.includes(".tall-only"));
  // A query that is not about the box is left to the browser, as in the frame.
  for (const twin of [phone, desktop])
    assert.match(twin.css, /@media \(prefers-color-scheme: dark\)/);
  assert.equal(twinMediaMatches("@media (min-width: 48rem)", 390, 844), false);
  assert.equal(twinMediaMatches("@media (width >= 48rem)", 1280, 800), true);
  assert.equal(
    twinMediaMatches("@media screen and (40rem <= width < 64rem)", 800, 600),
    true,
  );
  assert.equal(twinMediaMatches("@media print", 1280, 800), false);
  assert.equal(twinMediaMatches("@media (hover: hover)", 1280, 800), null);
});

test("viewport units become px of the page's box, in its CSS and its inline styles; class names and strings are left alone (#30016)", () => {
  const phone = compileTwin(
    page(
      '<div class="hero h-\\[100vh\\]" style="min-height: 100dvh; width: 50vw">x</div>',
    ),
    PHONE,
  );
  assert.ok(phone.css.includes(".hero { height: 422px; width: 390px; }"));
  assert.match(phone.markup, /style="min-height: 844px; width: 195px"/);
  assert.match(phone.markup, /class="hero h-\\\[100vh\\\]"/);
  const desktop = compileTwin(page('<div class="hero">x</div>'), DESKTOP);
  assert.ok(desktop.css.includes(".hero { height: 400px; width: 1280px; }"));
  assert.equal(
    twinViewportToPixels(
      'a::after{content:"10vh"} .x{margin:2vmin 1vmax}',
      390,
      844,
    ),
    'a::after{content:"10vh"} .x{margin:7.8px 8.44px}',
  );
});

test(":root, html and body (themes included) follow the stand-ins at the same specificity (#30016)", () => {
  const twin = compileTwin(page("<p>Hi</p>"), DESKTOP);
  assert.ok(twin.css.includes(".cp-page-root { --brand: #0090ff; }"));
  assert.ok(twin.css.includes("cp-page-html.dark { color-scheme: dark;"));
  assert.ok(twin.css.includes("cp-page-body { margin: 0;"));
  assert.equal(
    twinSelector(":root:not(.light) body > .x"),
    ".cp-page-root:not(.light) cp-page-body > .x",
  );
  assert.equal(
    twinSelector(".body-copy, #html, [data-x=body]"),
    ".body-copy, #html, [data-x=body]",
  );
  // The <html> and <body> keep their classes and safe attributes.
  assert.match(
    twin.markup,
    /^<cp-page-html class="cp-page-root dark" lang="en"><cp-page-body class="app"><p>Hi<\/p><\/cp-page-body><\/cp-page-html>$/,
  );
  // The base layer comes first, the inert override last.
  assert.match(twin.css, /^@layer cp-page-base\{/);
  assert.ok(twin.css.endsWith(TWIN_INERT_CSS));
});

test("a live page frame takes white paper unless its page may be dark, by its meta or a root color-scheme rule, which then draws its own backdrop as its twin does (#30289)", () => {
  const WHITE = { backgroundColor: "#fff" };
  // The page box's colour, the one its twin shows through.
  const BOX = { backgroundColor: "var(--cpc-background, transparent)" };
  const page = (head, html = "<html>") =>
    planPagePaper(
      `<!doctype html>${html}<head>${head}</head><body><p>Hi</p></body></html>`,
    );
  // No text (a URL alone): white, as before.
  for (const none of [undefined, null, ""])
    assert.deepEqual(planPagePaper(none), WHITE);
  // Light or unstated: white, so a host whose dark theme sets no scheme
  // still draws black on white (#29251).
  assert.deepEqual(page(""), WHITE);
  assert.deepEqual(page('<meta name="color-scheme" content="light">'), WHITE);
  assert.deepEqual(
    page('<meta name="color-scheme" content="only light">'),
    WHITE,
  );
  assert.deepEqual(
    page("<style>:root { color-scheme: light; }</style>"),
    WHITE,
  );
  // A meta the browser refuses (as `twinColorScheme` reads it) is light.
  assert.deepEqual(
    page('<meta name="color-scheme" content="light, dark">'),
    WHITE,
  );
  assert.deepEqual(page('<meta name="color-scheme" content="normal">'), WHITE);
  // Dark, by meta or root CSS: the page box's colour.
  for (const head of [
    '<meta name="color-scheme" content="dark">',
    '<meta name="Color-Scheme" content="light dark">',
    '<meta name="color-scheme" content="only dark">',
    "<style>:root { color-scheme: dark; }</style>",
    "<style>html{color-scheme:light dark !important}</style>",
    "<style>body { margin: 0 }\n:root, .x { --c: 1; color-scheme: dark }</style>",
  ])
    assert.deepEqual(page(head), BOX, head);
  // The root rule wins over the meta, the last one over earlier ones.
  assert.deepEqual(
    page(
      '<meta name="color-scheme" content="dark"><style>:root{color-scheme:light}</style>',
    ),
    WHITE,
  );
  assert.deepEqual(
    page(
      '<meta name="color-scheme" content="light"><style>:root{color-scheme:dark}</style>',
    ),
    BOX,
  );
  assert.deepEqual(
    page(
      "<style>:root{color-scheme:dark}</style><style>html{color-scheme:light}</style>",
    ),
    WHITE,
  );
  // Dark only sometimes (a class on <html>, a media query): it may be dark,
  // and white paper behind a dark page is what breaks, so the box's colour.
  for (const head of [
    "<style>html.dark { color-scheme: dark; }</style>",
    '<style>:root[data-theme="dark"] { color-scheme: dark; }</style>',
    "<style>@media (prefers-color-scheme: dark) { :root { color-scheme: dark; } }</style>",
    '<style media="(prefers-color-scheme: dark)">:root { color-scheme: dark; }</style>',
  ])
    assert.deepEqual(page(head), BOX, head);
  // The root's own style attribute wins over its rules.
  assert.deepEqual(page("", '<html style="color-scheme: dark">'), BOX);
  assert.deepEqual(
    page(
      "<style>html.dark{color-scheme:dark}</style>",
      '<html class="dark" style="color-scheme:light">',
    ),
    WHITE,
  );
  // Not the root's: a descendant, another element, a comment, another
  // property's name.
  for (const head of [
    "<style>html body { color-scheme: dark; }</style>",
    "<style>body, .card { color-scheme: dark; }</style>",
    "<style>:root { /* color-scheme: dark; */ color: red; }</style>",
    "<style>:root { --color-scheme: dark; }</style>",
  ])
    assert.deepEqual(page(head), WHITE, head);
});

test("planPagePaper reads a page once: its cache is keyed by length and hash, holds no HTML, keeps the last 64 and answers as a fresh read does (#33879)", () => {
  const WHITE = { backgroundColor: "#fff" };
  const BOX = { backgroundColor: "var(--cpc-background, transparent)" };
  const dark = (n) =>
    `<!doctype html><html><head><style>:root{color-scheme:dark}</style></head><body><p>${n}${"d".repeat(512)}</p></body></html>`;
  const light = (n) =>
    `<!doctype html><html><head><meta name="color-scheme" content="light"></head><body><p>${n}${"l".repeat(512)}</p></body></html>`;
  const metaDark = (n) =>
    `<!doctype html><html><head><meta name="color-scheme" content="dark"></head><body><p>${n}</p></body></html>`;
  const keyOf = (html) => `${html.length}:${twinHash(html)}`;
  const pages = Array.from({ length: 80 }, (_, n) =>
    n % 3 === 0 ? dark(n) : n % 3 === 1 ? light(n) : metaDark(n),
  );
  for (const html of pages) planPagePaper(html);
  // Read again: the same paper, and the same object, as the first read.
  for (const [n, html] of pages.entries()) {
    const want = n % 3 === 1 ? WHITE : BOX;
    assert.deepEqual(planPagePaper(html), want, `page ${n}`);
    assert.equal(planPagePaper(html), planPagePaper(html));
  }
  const keys = planPagePaperCacheForTest();
  assert.equal(keys.length, 64);
  for (const key of keys) {
    assert.match(key, /^\d+:[0-9a-z]+$/);
    assert.ok(key.length < 40, key);
  }
  // Negative: no page's HTML is a key, nor part of one.
  for (const html of pages) {
    assert.ok(!keys.includes(html));
    assert.ok(keys.every((key) => !key.includes("<html")));
  }
  // The last 64 read are kept, the 16 read before them let go.
  assert.ok(!keys.includes(keyOf(pages[15])));
  assert.ok(keys.includes(keyOf(pages[16])));
  assert.ok(keys.includes(keyOf(pages[79])));
  // A page read again is kept over one read less recently.
  planPagePaper(pages[16]);
  planPagePaper(light(1000));
  const after = planPagePaperCacheForTest();
  assert.ok(after.includes(keyOf(pages[16])));
  assert.ok(!after.includes(keyOf(pages[17])));
  assert.equal(after.at(-1), keyOf(light(1000)));
  // Pages differing only in length or scheme are told apart.
  const a = light(2000);
  const b = a.replace('content="light"', 'content="dark"');
  assert.deepEqual(planPagePaper(a), WHITE);
  assert.deepEqual(planPagePaper(b), BOX);
  // A page that says no scheme is answered without a hash or a cache entry
  // (#33879: a document of megabytes cost a full hash on each first read);
  // one that spells its meta with numeric entities still reads dark.
  const plain = `<!doctype html><html><body><p>${"p".repeat(4096)}</p></body></html>`;
  const plainBefore = planPagePaperCacheForTest().length;
  assert.deepEqual(planPagePaper(plain), WHITE);
  assert.equal(planPagePaperCacheForTest().length, plainBefore);
  assert.ok(!planPagePaperCacheForTest().includes(keyOf(plain)));
  const spelled = `<!doctype html><html><head><meta name="color-&#115;cheme" content="dark"></head><body></body></html>`;
  assert.deepEqual(planPagePaper(spelled), BOX);
  const upper = `<!doctype html><html><head><style>:root{COLOR-SCHEME:dark}</style></head><body></body></html>`;
  assert.deepEqual(
    planPagePaper(upper),
    planPagePaper(upper.replace("COLOR-SCHEME", "color-scheme")),
  );
  // No text is never cached.
  const before = planPagePaperCacheForTest().length;
  planPagePaper("");
  planPagePaper(null);
  assert.equal(planPagePaperCacheForTest().length, before);
});

test("a twin's root starts light, as a frame's document does, unless the page's color-scheme meta asks for another (#30019)", () => {
  const scheme = (head) =>
    compileTwin(
      `<!doctype html><html><head>${head}</head><body><p>Hi</p></body></html>`,
      DESKTOP,
    ).css.match(/cp-page-html\{all:initial;color-scheme:([^;]*);/)?.[1];
  assert.equal(scheme(""), "light");
  assert.equal(scheme('<meta name="color-scheme" content="dark">'), "dark");
  assert.equal(
    scheme('<meta name="Color-Scheme" content="light dark">'),
    "light dark",
  );
  assert.equal(
    scheme('<meta name="color-scheme" content="only light">'),
    "only light",
  );
  // Nothing but keywords reaches the CSS.
  assert.equal(
    scheme('<meta name="color-scheme" content="dark;}*{color:red">'),
    "light",
  );
  assert.equal(scheme('<meta name="color-scheme" content="normal">'), "light");
  // As the browser reads it, a value CSS would refuse is no scheme at all:
  // commas, normal with others, only twice or in the middle, only alone.
  for (const content of [
    "light, dark",
    "normal dark",
    "only light only",
    "light only dark",
    "only",
  ])
    assert.equal(
      scheme(`<meta name="color-scheme" content="${content}">`),
      "light",
      content,
    );
  // An unknown word is allowed and ignored; only may come last.
  assert.equal(
    scheme('<meta name="color-scheme" content="dark sepia">'),
    "dark",
  );
  assert.equal(
    scheme('<meta name="color-scheme" content="dark only">'),
    "dark only",
  );
  assert.equal(scheme('<meta name="theme-color" content="dark">'), "light");
});

test("two pages with the same CSS at the same viewport share one transformed sheet; a different viewport is a different one (#30016)", () => {
  const a = compileTwin(page("<h1>One</h1>"), PHONE);
  const b = compileTwin(page("<h2>Two</h2>"), PHONE);
  const c = compileTwin(page("<h1>One</h1>"), DESKTOP);
  assert.equal(a.cssKey, b.cssKey);
  assert.equal(a.css, b.css);
  assert.notEqual(a.cssKey, c.cssKey);
  // #33435: read once: the second has the first's own lists.
  assert.equal(b.fonts, a.fonts);
  // Not for another scheme, or another sheet as long.
  const sheet = (css, meta = "") =>
    compileTwin(`${meta}<style>${css}</style><p>`, PHONE);
  const red = sheet("p{height:10vh;color:red}");
  const dark = sheet(
    "p{height:10vh;color:red}",
    '<meta name="color-scheme" content="dark">',
  );
  assert.match(dark.css, /color-scheme:dark/);
  assert.doesNotMatch(red.css, /color-scheme:dark/);
  assert.match(sheet("p{height:10vh;color:tan}").css, /color:tan/);
  assert.equal(twinHash("abc"), twinHash("abc"));
  assert.notEqual(twinHash("abc"), twinHash("abd"));
});

test("negative: hostile markup runs nothing in its twin: scripts, frames, handlers and script URLs are dropped, animation is off (#30016)", () => {
  const hostile = `<!doctype html><html onload="window.__xss=1"><head>
<meta http-equiv="refresh" content="0;url=https://evil.invalid"><base href="https://evil.invalid/">
<style>.bar { position: fixed; inset: 0; } .spin { will-change: transform; animation: spin 1s infinite; } @import url(https://evil.invalid/x.css);</style>
</head><body onclick="window.__xss=1">
<script>window.__xss=1</script>
<img src=x onerror="window.__xss=1">
<iframe src="https://evil.invalid"></iframe>
<object data="https://evil.invalid"><p>inside</p></object><embed src="https://evil.invalid">
<a href="javascript:window.__xss=1">js</a><a href=" &#106;avascript:alert(1)">entity</a><a href="#cp-page:p2">next</a>
<div class="bar" style="position:fixed;top:0">bar</div><div class="spin">spin</div>
<svg><a xlink:href="javascript:alert(1)"><text>svg</text></a><set attributeName="href" to="javascript:alert(1)"/></svg>
<input autofocus onfocus="window.__xss=1"><noscript><img src=x onerror=alert(1)></noscript>
<svg><title><img src=x onerror=alert(1)></title></svg>
</body></html>`;
  const twin = compileTwin(hostile, DESKTOP);
  const markup = twin.markup;
  for (const banned of [
    /<script/i,
    /<iframe/i,
    /<object/i,
    /<embed/i,
    /<meta/i,
    /<base/i,
    /<noscript/i,
    /<set\b/i,
    /\son[a-z]+=/i,
    /javascript:/i,
    /autofocus/i,
    /inside/,
    /<title/i,
  ])
    assert.doesNotMatch(markup, banned, String(banned));
  assert.match(markup, /<img src="x">/);
  assert.match(markup, /<a href="#">js<\/a>/);
  assert.match(markup, /<a href="#">entity<\/a>/);
  assert.match(markup, /<a href="#cp-page:p2">next<\/a>/);
  assert.doesNotMatch(twin.css, /@import/);
  assert.ok(
    twin.css.includes(
      "animation:none !important;transition:none !important;will-change:auto !important",
    ),
  );
  assert.ok(isRiskyUrl("JaVaScRiPt:alert(1)"));
  assert.ok(isRiskyUrl("java\tscript:alert(1)"));
  assert.ok(isRiskyUrl("data:text/html,<script>"));
  assert.ok(!isRiskyUrl("https://example.com/a.png"));
  assert.ok(!isRiskyUrl("data:image/png;base64,AAAA"));
  assert.ok(!isRiskyUrl("#cp-page:p2"));
});

test("an embedded SVG stays only as an HTML <img>'s src; any other place, and any other risky URL there, is dropped (#33435)", () => {
  const svg = "data:image/svg+xml;base64,PHN2Zy8+";
  const kept = (markup) => sanitizeTwinMarkup(markup, DESKTOP);
  for (const url of [
    svg,
    "data:image/svg+xml,%3Csvg%3E%3Cscript%3Ex()%3C/script%3E%3C/svg%3E",
    "DATA:Image/SVG+xml;utf8,%3Csvg/%3E",
    " data:image/svg+xml;base64,PHN2Zy8+",
    "&#100;ata&colon;image/svg&#43;xml;base64,PHN2Zy8+",
  ])
    assert.equal(kept(`<img src="${url}">`), `<img src="${url}">`, url);
  assert.equal(kept(`<IMG SRC="${svg}">`), `<img src="${svg}">`);
  for (const url of [
    "data:text/html,<b>x</b>",
    "data:text/xml,<a/>",
    "data:application/xml,<a/>",
    "data:application/xhtml+xml,<a/>",
    "data:image/svg,x",
    "data:image/svg+xmlx,x",
    "javascript:x()",
    "java&#9;script:x()",
    "data:image/svg+xml,&unknown;",
  ])
    assert.equal(kept(`<img src="${url}">`), "<img>", url);
  for (const url of [svg, svg.toUpperCase(), svg.replace("d", "&#100;")])
    for (const [tag, attribute] of [
      ["a", "href"],
      ["img", "srcset"],
      ["img", "lowsrc"],
      ["img", "longdesc"],
      ["source", "src"],
      ["source", "srcset"],
      ["video", "poster"],
      ["video", "src"],
      ["input", "src"],
      ["table", "background"],
      ["image", "src"],
      ["svg", "href"],
    ])
      assert.doesNotMatch(
        kept(`<${tag} ${attribute}="${url}">`),
        /svg\+xml|SVG\+XML/,
        `${tag} ${attribute}`,
      );
  assert.doesNotMatch(
    kept(
      `<svg><image href="${svg}"/><image xlink:href="${svg}"/><use href="${svg}"/></svg>`,
    ),
    /svg\+xml/,
  );
});

test("sanitizing keeps text exactly and closes what it drops (#30016)", () => {
  assert.equal(
    sanitizeTwinMarkup("<p>a &amp; b</p><script>x</script><b>c</b>", DESKTOP),
    "<p>a &amp; b</p><b>c</b>",
  );
  assert.equal(
    sanitizeTwinMarkup("<object><object>x</object>y</object><i>z</i>", DESKTOP),
    "<i>z</i>",
  );
});

test("an SVG's self-closed shapes stay self-closed, so each draws beside the others, not inside the first (#30019)", () => {
  assert.equal(
    sanitizeTwinMarkup(
      '<svg viewBox="0 0 9 9"><rect width="9" height="9" fill="#eee"/><path d="M0 0L9 9" stroke="#333" /><circle r=3/></svg>',
      DESKTOP,
    ),
    '<svg viewbox="0 0 9 9"><rect width="9" height="9" fill="#eee"/><path d="M0 0L9 9" stroke="#333"/><circle r="3/"></svg>',
  );
  // An unquoted value keeps its slash, as the parser reads it.
  assert.equal(
    sanitizeTwinMarkup("<svg><path d=M0/></svg><br/>", DESKTOP),
    '<svg><path d="M0/"></svg><br/>',
  );
  // As the HTML tokenizer has it: a `/` then a space is no self-closing,
  // and a valueless attribute's `/` is.
  assert.equal(
    sanitizeTwinMarkup(
      '<svg><g fill="red"/ ><rect width="5" height="5"/></g><circle cx="1" hidden/><circle cx="2"/></svg>',
      DESKTOP,
    ),
    '<svg><g fill="red"><rect width="5" height="5"/></g><circle cx="1" hidden/><circle cx="2"/></svg>',
  );
});

test("only static controls and simple handler declarations can resume without running startup code (#32973)", () => {
  const handler = `function change(item) { if (item) { item.textContent = '}' } }`;
  assert.equal(
    hasStartupScript(
      `<button onclick="change(this)">Add</button><script>${handler}</script>`,
    ),
    false,
  );
  for (const html of [
    `<script>${handler} change(document.body)</script>`,
    `<script>function f(){ /* } */ } f()</script>`,
    '<script src="mockup.js"></script>',
    '<img onerror="change(this)">',
    "<script>render(Date.now())</script>",
  ])
    assert.equal(hasStartupScript(html), true, html);
});

test("a page that draws only once its scripts run is script-only; one with content, or no script, is not (#30016)", () => {
  assert.deepEqual(
    isScriptRenderedHtml(
      '<html><body><div id="root"></div><script data-cpc-runtime="jsx"></script></body></html>',
    ),
    { scriptOnly: true, runtime: "jsx", runsScripts: true, runsAtStart: true },
  );
  assert.deepEqual(
    isScriptRenderedHtml(
      '<body><div id="root"></div><script>render()</script></body>',
    ),
    { scriptOnly: true, runtime: null, runsScripts: true, runsAtStart: true },
  );
  // A script a browser would run (inline, src or a module), on a page that
  // draws without it too, is baked: what it draws may differ from its HTML.
  for (const runs of [
    "<body><h1>Rows</h1><script>add()</script></body>",
    '<body><h1>Rows</h1><script src="app.js"></script></body>',
    '<body><h1>Rows</h1><script type="application/x-javascript">add()</script></body>',
    '<body><h1>Rows</h1><script type="text/javascript1.0">add()</script></body>',
    '<body><h1>Rows</h1><script type="module">add()</script></body>',
    '<body><h1>Rows</h1><script type="text/javascript">add()</script></body>',
    // No script element, but a handler that runs without the person (#33435).
    '<body onload="add()"><h1>Rows</h1></body>',
    '<body ONLOAD="add()"><h1>Rows</h1></body>',
    '<body onpageshow="add()"><h1>Rows</h1></body>',
    '<body><h1>Rows</h1><img src="a.png" onload="add()"></body>',
    '<body><h1>Rows</h1><img src="a.png" onerror="this.remove()"></body>',
  ])
    assert.deepEqual(
      isScriptRenderedHtml(runs),
      {
        scriptOnly: false,
        runtime: null,
        runsScripts: true,
        runsAtStart: true,
      },
      runs,
    );
  // Data blocks and the canvas's own bridge run nothing of the page's.
  for (const still of [
    "<body><h1>Rows</h1></body>",
    '<body><h1>Rows</h1><script type="application/json">{"a":1}</script></body>',
    '<body><h1>Rows</h1><script type="importmap">{}</script></body>',
    '<body><h1>Rows</h1><script type="text/template"><p>x</p></script></body>',
    "<head><script data-codepress-plan-bridge>(function(){})()</script></head><body><h1>Rows</h1></body>",
    // Handlers that wait for the person, or that nothing sets off (#33435).
    '<body><button onclick="add()">Rows</button><input oninput="add()"></body>',
    '<body onload=""><h1 onpageshow="add()">Rows</h1></body>',
    // The words alone, outside a tag's own attribute names.
    `<body><h1>onload="add()"</h1><!-- <body onload="add()"> --></body>`,
    `<body title='onload="add()"' data-onload="add()"><h1>Rows</h1></body>`,
    '<head><style>/* <img onerror="add()"> */</style></head><body><h1>Rows</h1></body>',
  ])
    assert.equal(isScriptRenderedHtml(still).runsScripts, false, still);
  assert.equal(
    isScriptRenderedHtml('<body onload="draw()"><div id="root"></div></body>')
      .scriptOnly,
    true,
  );
  for (const drawn of [
    "<body><h1>Title</h1><script>x()</script></body>",
    "<body><img src=a.png><script>x()</script></body>",
    '<body><div style="background: red"></div><script>x()</script></body>',
    "<body><div id=root></div></body>",
  ])
    assert.equal(isScriptRenderedHtml(drawn).scriptOnly, false, drawn);
  // A baked snapshot (scripts gone) draws once its runtime has drawn.
  assert.equal(
    twinDrawsSomething('<html><body><div id="root"></div></body></html>'),
    false,
  );
  assert.equal(
    twinDrawsSomething(
      '<html><body><div id="root"><svg></svg></div></body></html>',
    ),
    true,
  );
});

test("@font-face rules are kept for the document, not the shadow root; @property initial values reach the stand-ins (#30016)", () => {
  const { css, fonts } = compileTwinCss(
    "@font-face{font-family:X;src:url(x.woff2)}@property --tw{syntax:'*';inherits:false;initial-value:0}.a{color:red}",
    DESKTOP,
  );
  assert.deepEqual(fonts, ["@font-face{font-family:X;src:url(x.woff2)}"]);
  assert.doesNotMatch(css, /@font-face/);
  assert.match(css, /\*,::before,::after,::backdrop\{--tw:0\}/);
});

test("a registered length's bare zero is set as `0px`, as the browser computes it, so a calc() with it stays valid; other types keep their zero (#33435)", () => {
  const initial = (syntax, value) =>
    /::backdrop\{--x:([^}]*)\}/.exec(
      compileTwinCss(
        `@property --x{syntax:${syntax};inherits:false;initial-value:${value}}`,
        DESKTOP,
      ).css,
    )?.[1];
  for (const syntax of [
    '"<length>"',
    "'<length>'",
    '"\\3c length>"',
    '"<length-percentage>"',
    '"<length> | auto"',
  ])
    assert.equal(initial(syntax, "0"), "0px", syntax);
  assert.equal(initial('"<length>"', "2px"), "2px");
  for (const syntax of [
    '"*"',
    '"<number>"',
    '"<integer>"',
    '"<length> | <number>"',
  ])
    assert.equal(initial(syntax, "0"), "0", syntax);
});

/** A Tailwind v4 sheet's head: `@property` syntaxes, a data: SVG and a
 *  comment, each holding text that looks like a tag (#30680). */
const TAILWIND_CSS = `@layer properties{@supports ((-webkit-hyphens:none) and (not (margin-trim:inline))){*,:before,:after{--tw-border-spacing-x:0}}}
@property --tw-border-spacing-x { syntax: "<length>"; inherits: false; initial-value: 0; }
@property --tw-ring-color { syntax: "<color>"; inherits: false; initial-value: transparent; }
@property --tw-scale-x { syntax: "<number>"; inherits: false; initial-value: 1; }
/* <div> */
.check { background-image: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }
.label { color: rgb(1, 2, 3); }`;

test("a size query nested in a rule follows the page's own box, and a property that does not inherit is unset on each element (#33435)", () => {
  const { css } = compileTwinCss(
    '@property --lead{syntax:"*";inherits:false}.a{@media (max-width:500px){top:0}@media (min-width:501px){top:9px}@media (hover:hover){left:0}}',
    { width: 390, height: 844 },
  );
  assert.ok(
    css.includes(
      ".a{@media all{top:0}@media not all{top:9px}@media (hover:hover){left:0}}",
    ),
  );
  assert.ok(css.includes("*,::before,::after,::backdrop{--lead:initial}"));
  // Not one the browser ignores: it inherits, as any other property does.
  for (const ignored of [
    '@property --ink{syntax:"<color>";inherits:false}',
    '@property --ink{syntax:"*"}',
  ])
    assert.doesNotMatch(
      compileTwinCss(ignored, { width: 390, height: 844 }).css,
      /--ink:initial/,
    );
});

test("an HTML style holding Tailwind v4 @property syntaxes, a data: SVG or a tag in a comment keeps all its CSS, @property values hoisted (#30680)", () => {
  const twin = compileTwin(
    `<!doctype html><html><head><style>${TAILWIND_CSS}</style></head><body><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><p class="label">x</p></body></html>`,
    DESKTOP,
  );
  assert.match(twin.css, /^@layer cp-page-base\{/);
  const base = /^@layer cp-page-base\{[\s\S]*?\n\}/.exec(twin.css)?.[0] ?? "";
  assert.match(base, /--tw-border-spacing-x:0/);
  assert.match(base, /--tw-ring-color:transparent/);
  assert.match(base, /--tw-scale-x:1/);
  assert.match(twin.css, /\.label \{ color: rgb\(1, 2, 3\); \}/);
  assert.ok(
    twin.css.includes(
      `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>")`,
    ),
  );
  // A style after an inline SVG (closed) is HTML, and stays too.
  const late = compileTwin(
    `<body><svg><title>t</title><path/></svg><style>.late{content:"<b>"}</style></body>`,
    DESKTOP,
  );
  assert.match(late.css, /\.late\{content:"<b>"\}/);
});

test("a kit figure's HTML style keeps its Tailwind v4 CSS in the twin's markup (#30680)", () => {
  const out = sanitizeTwinMarkup(
    `<div data-kit-figure-page><template shadowrootmode="open"><style>${TAILWIND_CSS}</style><p class="label">x</p></template></div>`,
    DESKTOP,
  );
  // The same CSS, its tag-like text inert as markup (test/browser/style-text).
  assert.ok(
    out.includes(`<style>${inertStyleText(TAILWIND_CSS)}</style>`),
    out,
  );
  assert.match(out, /syntax: "\\3c length>"/);
  assert.match(out, /url\("data:image\/svg\+xml,\\3c svg /);
  assert.match(out, /\/\* < div> \*\//);
});

test("inertStyleText leaves no tag-like text, even with any text written after it (#30680)", () => {
  // A seeded generator: the same strings on every run.
  let seed = 30680;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const alphabet = [
    "<",
    "/",
    "!",
    "?",
    "\\",
    '"',
    "'",
    "(",
    ")",
    "*",
    "-",
    "a",
    "u",
    "r",
    "l",
    "U",
    "R",
    "L",
    "\n",
    "\r",
    " ",
    "{",
    "}",
    ":",
    "\u0130",
    "\ud800",
    "<!--",
    "-->",
    "/*",
    "*/",
    "url(",
    "<<",
    "style",
    "img",
  ];
  for (let n = 0; n < 20000; n += 1) {
    let css = "";
    const length = Math.floor(next() * 24);
    for (let k = 0; k < length; k += 1)
      css += alphabet[Math.floor(next() * alphabet.length)];
    const inert = inertStyleText(css);
    assert.doesNotMatch(inert, /<[a-z!/?]/i, JSON.stringify(css));
    assert.doesNotMatch(`${inert}img`, /<[a-z!/?]/i, JSON.stringify(css));
    assert.equal(
      (`${inert}</style>`.match(/<\/style/gi) ?? []).length,
      1,
      JSON.stringify(css),
    );
    assert.equal(inertStyleText(inert), inert, JSON.stringify(css));
  }
  assert.equal(inertStyleText("a<"), "a< ");
  assert.equal(inertStyleText('"a<'), '"a\\3c ');
});

/** Markup the scanner reads otherwise than the browser (#30680): an end tag
 *  of the wrong name, a bogus comment, `--!>`, CDATA, `<select>`. */
const MISREAD_STYLES = [
  `<svg></math><style><img src=x onerror=1></style>`,
  `<math></svg><style><img src=x onerror=1></style>`,
  `<svg></ </svg><style><img src=x onerror=1></style>`,
  `<!-- --!> <svg> --> <style><img src=x onerror=1></style>`,
  `<svg><![CDATA[ > </svg> ]]><style><img src=x onerror=1></style>`,
  `<select><style><input autofocus onfocus=x></style></select>`,
];

test("negative: a figure's style kept where the scanner may misread its place holds no tag-like text (#30680)", () => {
  // `</math>` no longer closes an `<svg>`: that style goes.
  assert.doesNotMatch(
    sanitizeTwinMarkup(
      `<div data-kit-figure-page><template shadowrootmode="open">${MISREAD_STYLES[0]}</template></div>`,
      DESKTOP,
    ),
    /<style/,
  );
  for (const markup of MISREAD_STYLES) {
    const out = sanitizeTwinMarkup(
      `<div data-kit-figure-page><template shadowrootmode="open">${markup}</template></div>`,
      DESKTOP,
    );
    for (const [, text] of out.matchAll(/<style>([\s\S]*?)<\/style>/g))
      assert.doesNotMatch(text, /<[a-z!/?]/i, markup);
  }
});

/** Foreign-content styles a browser parses as markup: each must be dropped. */
const FOREIGN_STYLES = [
  `<svg><style><img src=x onerror="window.__xss=1"></style></svg>`,
  `<svg><style><!--</style><img src=x onerror="window.__xss=1">--></style></svg>`,
  `<math><style><script>window.__xss=1</script></style></math>`,
  // Unclosed: everything after it is foreign.
  `<svg><path/><style><img src=x onerror=1></style>`,
  // A </svg> the browser ignores (an HTML element is open in foreignObject).
  `<svg><foreignObject><div></svg></div></foreignObject><style><img src=x onerror=1></style>`,
];

test("negative: a style inside SVG or MathML holding markup is dropped from the twin's CSS and from a figure; nothing runs (#30680)", () => {
  for (const markup of FOREIGN_STYLES) {
    const twin = compileTwin(
      `<!doctype html><html><body>${markup}</body></html>`,
      DESKTOP,
    );
    assert.doesNotMatch(twin.css, /onerror|<img|<script|__xss/i, markup);
    assert.doesNotMatch(twin.markup, /onerror|<script|__xss|<style/i, markup);
    const figure = sanitizeTwinMarkup(
      `<div data-kit-figure-page><template shadowrootmode="open"><style>.a{color:red}</style>${markup}</template></div>`,
      DESKTOP,
    );
    assert.doesNotMatch(figure, /onerror|<script|__xss/i, markup);
    // The figure's own HTML style, before the foreign content, stays.
    assert.match(figure, /<style>\.a\{color:red\}<\/style>/, markup);
    assert.equal((figure.match(/<style>/g) ?? []).length, 1, markup);
  }
  // A figure whose host sits in unclosed SVG is foreign inside too.
  const inSvg = sanitizeTwinMarkup(
    `<svg><article><template shadowrootmode="open"><style><img src=x onerror=1></style></template></article>`,
    DESKTOP,
  );
  assert.doesNotMatch(inSvg, /onerror|<style/i);
});

// ── The live pool's arithmetic ──────────────────────────────────────────────

/** Twenty 400 × 300 pages, five to a row, 100 px apart. */
const GRID = Array.from({ length: 20 }, (_, index) => ({
  x: (index % 5) * 500,
  y: Math.floor(index / 5) * 400,
  width: 400,
  height: 300,
}));
const all = GRID.map(() => true);

test("a flat twin (touch WebKit) scrolls nothing and keeps no 3D translate without depth (#33476)", () => {
  for (const [css, flat] of [
    [".a{overflow:auto}", ".a{overflow:hidden}"],
    [
      ".a{overflow-y: scroll !important;color:red}",
      ".a{overflow-y: hidden !important;color:red}",
    ],
    ["overflow:hidden auto", "overflow:hidden hidden"],
    ["transform:translateZ(0)", "transform:translate(0)"],
    [
      "transform:rotate(3deg) translate3d(calc(1px + 2px), var(--y), 0px)",
      "transform:rotate(3deg) translate(calc(1px + 2px),var(--y))",
    ],
  ])
    assert.equal(twinFlatLayers(css), flat);
});

test("negative: a flat twin leaves real depth, other properties, strings, comments and url()s as they are (#33476)", () => {
  for (const css of [
    "transform:translateZ(20px)",
    "transform:translate3d(0,0,-1em)",
    "transform:translate3d(0,0,var(--z))",
    "transform:translate3d(0,0",
    "transform:perspective(400px) rotateY(30deg)",
    "transform-style:preserve-3d;backface-visibility:hidden;perspective:300px",
    "overflow:hidden;overflow-anchor:auto;--overflow:auto;overflow-wrap:anywhere",
    "overflow:var(--auto)",
    '.a::after{content:"overflow:auto translateZ(0)"}',
    "/* overflow:auto translateZ(0) */",
    "background:url(overflow:auto)",
  ])
    assert.equal(twinFlatLayers(css), css);
});

test("the twin window is the view and one viewport around it, half a viewport below 50% (#30016)", () => {
  const view = { x: 0, y: 0, width: 900, height: 700 };
  const wide = twinWindow(GRID, view);
  const low = twinWindow(GRID, view, { lowZoom: true });
  assert.ok(wide.filter(Boolean).length > low.filter(Boolean).length);
  // Two viewports away is out of both.
  assert.equal(
    twinWindow([{ x: 3000, y: 0, width: 100, height: 100 }], view)[0],
    false,
  );
  assert.equal(
    twinWindow([{ x: 1700, y: 0, width: 100, height: 100 }], view)[0],
    true,
  );
  assert.equal(
    twinWindow([{ x: 1700, y: 0, width: 100, height: 100 }], view, {
      lowZoom: true,
    })[0],
    false,
  );
});

/** `copies` sets of twelve pages (two of them tall), one set below another. */
const twelve = (copies) =>
  Array.from({ length: copies }, (_, copy) =>
    [
      [0, 0, 1232, 4711],
      [1420, 0, 1280, 800],
      [2850, 0, 1280, 800],
      [1420, 1000, 390, 844],
      [2000, 1000, 390, 844],
      [2850, 1000, 1280, 828],
      [1420, 2100, 1280, 4447],
      [2850, 2100, 1280, 800],
      [2850, 3100, 1280, 800],
      [2850, 4100, 1280, 800],
      [2850, 5100, 1280, 800],
      [0, 5100, 1280, 800],
    ].map(([x, y, width, height]) => ({
      x,
      y: y + copy * 7000,
      width,
      height,
    })),
  ).flat();

const TWIN_ROOM = PLAN_TOUCH_TWIN_CAP - PLAN_TOUCH_LOW_ZOOM_BUDGET;
const VIEW_ROOM = PLAN_TOUCH_VIEW_TWIN_CAP - PLAN_TOUCH_LOW_ZOOM_BUDGET;

/** The twins a 3x touch screen of `width` × `height` holds at `scale`, with
 *  its top left at `x`, `y` of the content, and the pages on it. */
const heldAt = (
  boxes,
  { x, y, width, height, scale },
  cap = TWIN_ROOM,
  viewCap = cap === TWIN_ROOM ? VIEW_ROOM : cap,
) => {
  const view = { x, y, width: width / scale, height: height / scale };
  const cost = (index) => rasterCost(boxes[index], 8000, 3);
  const drawn = capTwins(
    twinWindow(boxes, view, { lowZoom: true }),
    boxes,
    view,
    { cap, viewCap, cost },
  );
  const area = drawn.reduce((sum, on, i) => sum + (on ? cost(i) : 0), 0);
  return { onScreen: pagesOnScreen(boxes, view), drawn, area };
};

test("wherever a phone is panned over 12 or 120 pages, every page in view is drawn, and margin pages only within their cap (#33476)", () => {
  for (const [boxes, tall] of [
    [twelve(1), 6500],
    // A set and the seams on both sides of it: the rest repeat it.
    [twelve(10), 14_000],
  ])
    for (const [width, height] of [
      [390, 844],
      [844, 390],
      [440, 956],
      [956, 440],
    ])
      for (const scale of [0.25, 0.33, 0.49])
        for (let x = 0; x <= 4000; x += 400)
          for (let y = 0; y <= tall; y += 500) {
            const { onScreen, drawn, area } = heldAt(boxes, {
              x,
              y,
              width,
              height,
              scale,
            });
            onScreen.forEach((on, index) => assert.ok(!on || drawn[index]));
            const margin = drawn.some((on, index) => on && !onScreen[index]);
            assert.ok(area <= (margin ? TWIN_ROOM : VIEW_ROOM));
          }
});

test("over the cap the pages on screen are drawn nearest the centre first, then those just outside it, never past the cap (#33476)", () => {
  // Ten tall pages in a row, 200 px apart; the view holds five of them.
  const row = Array.from({ length: 10 }, (_, index) => ({
    x: index * 600,
    y: 0,
    width: 400,
    height: 4000,
  }));
  const each = rasterCost(row[0], 8000, 3);
  const at = { x: 1200, y: 0, width: 700, height: 900, scale: 0.25 };
  const held = (cap) => {
    const { drawn, area } = heldAt(row, at, cap);
    assert.ok(area <= cap);
    return row.map((_, index) => index).filter((index) => drawn[index]);
  };
  assert.deepEqual(
    heldAt(row, at)
      .onScreen.map((on, i) => (on ? i : -1))
      .filter((i) => i >= 0),
    [2, 3, 4, 5, 6],
  );
  // 2 is the first of the equally large pages in view, 4 is in the centre.
  assert.deepEqual(held(each * 2.5), [2, 4]);
  assert.deepEqual(held(each * 5), [2, 3, 4, 5, 6]);
  // 1 and 7 are as far from the centre: the earlier page goes first.
  assert.deepEqual(held(each * 6), [1, 2, 3, 4, 5, 6]);
  // Pages in view have a cap of their own, and take the margin's first.
  const { drawn } = heldAt(row, at, each * 3, each * 5);
  assert.deepEqual(
    drawn.map((on, i) => (on ? i : -1)).filter((i) => i >= 0),
    [2, 3, 4, 5, 6],
  );
});

test("over the cap the page nearest the centre and a page in use are drawn all the same (#33476)", () => {
  const boxes = [
    { x: 0, y: 0, width: 1000, height: 2000 },
    { x: 1100, y: 900, width: 200, height: 200 },
    { x: 1500, y: 0, width: 200, height: 200 },
    { x: 1500, y: 1800, width: 200, height: 200 },
  ];
  const drawn = capTwins(
    boxes.map(() => true),
    boxes,
    { x: 0, y: 0, width: 2400, height: 2000 },
    { cap: 1, viewCap: 1, cost: () => 10, live: [false, false, true, false] },
  );
  assert.deepEqual(drawn, [true, true, true, false]);
});

test("negative: one page larger than the whole cap is still drawn when it is the one in view, and alone (#33476)", () => {
  const boxes = [
    { x: 0, y: 0, width: 1200, height: 8000 },
    { x: 1300, y: 0, width: 200, height: 200 },
  ];
  const at = { x: 0, y: 0, width: 390, height: 844, scale: 0.25 };
  const { onScreen, drawn } = heldAt(boxes, at, 1_000_000);
  assert.deepEqual(onScreen, [true, true]);
  assert.deepEqual(drawn, [true, false]);
});

test("twins mount at most four per step, nearest the centre first; one no longer wanted goes at once (#30016)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const step1 = sliceTwinMounts(all, [], GRID, view);
  assert.equal(step1.filter(Boolean).length, 4);
  const step2 = sliceTwinMounts(all, step1, GRID, view);
  assert.equal(step2.filter(Boolean).length, 8);
  const gone = sliceTwinMounts(
    all.map((_, i) => i !== 0),
    step2.map(() => true),
    GRID,
    view,
  );
  assert.equal(gone[0], false);
  assert.equal(gone.filter(Boolean).length, 19);
});

/** The order the twins of `boxes` mount in, one a turn. */
const mountOrder = (boxes, view, options) => {
  const came = [];
  let mounted = [];
  while (came.length < boxes.length) {
    const next = sliceTwinMounts(
      boxes.map(() => true),
      mounted,
      boxes,
      view,
      { perFrame: 1, ...options },
    );
    came.push(next.findIndex((on, index) => on && !mounted[index]));
    mounted = next;
  }
  return came;
};

test("while the canvas moves a twin in view mounts before a nearer one outside it, at its edge too; at rest the nearest does (#33857)", () => {
  const view = { x: 0, y: 0, width: 1600, height: 400 };
  const size = { width: 200, height: 100 };
  const boxes = [
    // Just above the view.
    { x: 700, y: -110, ...size },
    // At its far ends, the second with only its edge in it.
    { x: 0, y: 150, ...size },
    { x: 1590, y: 150, ...size },
  ];
  const at = (options) => mountOrder(boxes, view, options);
  assert.deepEqual(at({ onScreen: view }), [1, 2, 0]);
  assert.deepEqual(at({}), [0, 1, 2]);
});

test("while a pan moves the view, the twins on screen furthest along it mount first, and what is on screen is not what was last drawn (#33857)", () => {
  const size = { width: 200, height: 100 };
  const boxes = [0, 400, 800, 1200, 1600].map((x) => ({ x, y: 150, ...size }));
  const drawn = { x: 0, y: 0, width: 1000, height: 400 };
  const onScreen = { ...drawn, x: 700 };
  // Right: those on screen from its far end, then the others nearest first.
  assert.deepEqual(
    mountOrder(boxes, drawn, { onScreen, toward: { x: 700, y: 0 } }),
    [4, 3, 2, 1, 0],
  );
  // Left, over the same designs.
  assert.deepEqual(
    mountOrder(boxes, drawn, { onScreen, toward: { x: -300, y: 0 } }),
    [2, 3, 4, 1, 0],
  );
  // A zoom goes no way: nearest the centre of what is on screen.
  assert.deepEqual(mountOrder(boxes, drawn, { onScreen }), [3, 2, 4, 1, 0]);
});

const turnOf = (now) =>
  twinsPerTurn({
    touch: false,
    waits: false,
    paced: false,
    moves: false,
    ...now,
  });

test("with a mouse a turn mounts up to four twins while the canvas rests and one while it moves, and none while it waits (#35582)", () => {
  assert.equal(turnOf({}), PLAN_TWINS_PER_FRAME);
  assert.equal(turnOf({ moves: true }), 1);
  assert.equal(turnOf({ waits: true }), 0);
  assert.equal(turnOf({ waits: true, moves: true }), 0);
});

test("a touch screen's turns are as they were, moving or not: four twins, one over pictures (#35582)", () => {
  for (const moves of [false, true]) {
    assert.equal(turnOf({ touch: true, moves }), PLAN_TWINS_PER_FRAME);
    assert.equal(turnOf({ touch: true, paced: true, moves }), 1);
    assert.equal(turnOf({ touch: true, waits: true, moves }), 0);
  }
});

test("negative: a canvas that starts to move in the middle of a turn mounts one twin the next turn, and four again once it rests (#35582)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  let mounted = [];
  const turn = (now) => {
    const before = mounted.filter(Boolean).length;
    mounted = sliceTwinMounts(all, mounted, GRID, view, {
      perFrame: turnOf(now),
    });
    return mounted.filter(Boolean).length - before;
  };
  assert.equal(turn({}), 4);
  // It starts to move while React still draws those four.
  assert.equal(turn({ waits: true, moves: true }), 0);
  assert.equal(turn({ moves: true }), 1);
  assert.equal(turn({ moves: true }), 1);
  assert.equal(turn({}), 4);
});

test("held twins (#30586): a mounted twin within the keep window stays past the twin window and goes past two viewports; one never mounted is not mounted for it, and with nothing held (touch) it goes at the twin window", () => {
  const boxes = [{ x: 0, y: 0, width: 400, height: 300 }];
  const at = (x) => ({ x, y: 0, width: 1000, height: 700 });
  const step = (x, mounted, held) =>
    sliceTwinMounts(
      twinWindow(boxes, at(x)),
      mounted,
      boxes,
      at(x),
      held ? { held: keepWindow(boxes, at(x)) } : {},
    )[0];
  // A viewport and a half on: out of the twin window, within the keep one.
  assert.equal(twinWindow(boxes, at(1500))[0], false);
  assert.equal(step(1500, [true], true), true);
  assert.equal(step(1500, [false], true), false);
  assert.equal(step(1500, [true], false), false);
  // Past two viewports: out of the keep window too.
  assert.equal(step(2500, [true], true), false);
});

test("desktop bounded-LRU twin retention (#30711): keeps keepWindow plus up to PLAN_DESKTOP_TWIN_CAP (16) most-recently-visible mounted twins while pacing new mounts at 4/frame", () => {
  assert.equal(PLAN_DESKTOP_TWIN_CAP, 16);
  assert.equal(PLAN_TWINS_PER_FRAME, 4);
  assert.equal(PLAN_HOVER_PROMOTE_MS, 400);
  assert.equal(PLAN_TOUCH_HOVER_PROMOTE_MS, 120);
  // 32 pages in one row, 500 px apart.
  const row32 = Array.from({ length: 32 }, (_, index) => ({
    x: index * 500,
    y: 0,
    width: 400,
    height: 300,
  }));
  const view = { x: 11_000, y: 0, width: 1000, height: 700 };
  const wanted = twinWindow(row32, view);
  const held = keepWindow(row32, view);
  // Suppose pages 0..23 were previously mounted (0..17 are outside keepWindow;
  // 18..23 are inside keepWindow, 24..27 are wanted and not yet mounted).
  const mounted = row32.map((_, i) => i < 24);
  // LRU says 5, 2, 10, 1 were most recently visible among the old pages.
  const lru = [23, 22, 21, 20, 19, 18, 5, 2, 10, 1, 0, 3, 4, 6, 7, 8, 9];
  const next = sliceTwinMounts(wanted, mounted, row32, view, {
    held,
    lru,
    maxMounted: PLAN_DESKTOP_TWIN_CAP,
  });
  // Total mounted is capped at 16 (unless keepWindow + new wanted exceeds 16).
  assert.equal(next.filter(Boolean).length, PLAN_DESKTOP_TWIN_CAP);
  // Every previously mounted page inside keepWindow stays mounted.
  row32.forEach((_, i) => {
    if (mounted[i] && held[i]) assert.equal(next[i], true, `keepWindow ${i}`);
  });
  // New wanted pages mount at most 4 per step.
  const newlyMounted = row32
    .map((_, i) => i)
    .filter((i) => !mounted[i] && next[i]);
  assert.ok(newlyMounted.length <= PLAN_TWINS_PER_FRAME);
  assert.ok(newlyMounted.length > 0);
  // Among off-keepWindow already-mounted pages, LRU order wins: 5, 2, 10, 1
  // are kept ahead of older pages like 11..17; unmounted pages (28..31) are
  // never mounted by LRU.
  assert.equal(next[5], true);
  assert.equal(next[2], true);
  assert.equal(next[17], false);
  for (let i = 28; i < 32; i += 1) assert.equal(next[i], false);
  // Never evicts keepWindow even when keepWindow alone has > 16 mounted pages.
  const wideView = { x: 0, y: 0, width: 5000, height: 700 };
  const wideHeld = keepWindow(row32, wideView);
  const allMounted = row32.map(() => true);
  const wideNext = sliceTwinMounts(
    twinWindow(row32, wideView),
    allMounted,
    row32,
    wideView,
    { held: wideHeld, lru, maxMounted: PLAN_DESKTOP_TWIN_CAP },
  );
  const heldCount = wideHeld.filter(Boolean).length;
  assert.ok(heldCount > PLAN_DESKTOP_TWIN_CAP);
  row32.forEach((_, i) => {
    assert.equal(wideNext[i], wideHeld[i]);
  });
});

test("twins kept out of the view share a size with those in it, and one too large for what is left is passed over (#33479)", () => {
  const boxes = Array.from({ length: 6 }, (_, index) => ({
    x: index * 500,
    y: 0,
    width: 400,
    height: 300,
  }));
  const view = { x: 0, y: 0, width: 400, height: 300 };
  const wanted = boxes.map((_, index) => index === 0);
  const kept = (sizes, maxMounted = 6) =>
    sliceTwinMounts(
      wanted,
      boxes.map(() => true),
      boxes,
      view,
      {
        maxMounted,
        size: (index) => sizes[index],
        maxSize: 10,
      },
    ).flatMap((on, index) => (on ? [index] : []));
  assert.deepEqual(kept([1, 1, 1, 1, 1, 1]), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(kept([1, 1, 1, 1, 1, 1], 3), [0, 1, 2]);
  assert.deepEqual(kept([4, 3, 9, 3, 1, 0]), [0, 1, 3, 5]);
  // The one in view is drawn whatever its size, and leaves no room.
  assert.deepEqual(kept([40, 1, 1, 1, 1, 1]), [0]);
});

test("canvas.css applies content-visibility: auto only on touch (.cpc-canvas--touch .cpc-twin), never on desktop .cpc-twin (#30711)", () => {
  const cssPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../canvas/src/canvas.css",
  );
  const css = readFileSync(cssPath, "utf8");
  const baseTwin = css.match(/(?:^|\n)\.cpc-twin\s*\{([^}]*)\}/);
  assert.ok(baseTwin, "expected base .cpc-twin rule");
  assert.doesNotMatch(baseTwin[1], /content-visibility\s*:/);
  const touchTwin = css.match(
    /(?:^|\n)\.cpc-canvas--touch\s+\.cpc-twin\s*\{([^}]*)\}/,
  );
  assert.ok(touchTwin, "expected .cpc-canvas--touch .cpc-twin rule");
  assert.match(touchTwin[1], /content-visibility\s*:\s*auto\s*;/);
});

test("the pointer's halo: pages within 140 screen px of their edge, nearest first, with the zoom accounted for (#30016)", () => {
  assert.equal(PLAN_HOVER_HALO_PX, 140);
  // At 50%, 140 screen px is 280 content px.
  const near = pagesNearPointer(GRID, { x: 450, y: 150 }, 0.5);
  assert.deepEqual(near.map((entry) => entry.index).slice(0, 2), [0, 1]);
  assert.equal(near[0].distance, 25);
  assert.deepEqual(pagesNearPointer(GRID, { x: 200, y: 100 }, 1)[0], {
    index: 0,
    distance: 0,
  });
  assert.equal(pagesNearPointer(GRID, { x: 5000, y: 5000 }, 1).length, 0);
  // The page under the pointer alone: a halo of 0.
  assert.deepEqual(pagesNearPointer(GRID, { x: 450, y: 150 }, 1, 0), []);
});

test("desktop: at most two live, beyond the pinned ones, ranked hovered, used, focused, then clicked (#30016, #33435)", () => {
  assert.equal(PLAN_DESKTOP_LIVE_POOL, 2);
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const reached = {
    eligible: all,
    pinned: GRID.map((_, i) => i === 19),
    hovered: 3,
    focused: 10,
    recent: [12, 7],
    held: GRID.map((_, i) => i === 7),
  };
  assert.deepEqual(
    selectLivePool(GRID, view, { ...reached, size: 6 }),
    [19, 3, 7, 10, 12],
  );
  assert.deepEqual(
    selectLivePool(GRID, view, { ...reached, size: PLAN_DESKTOP_LIVE_POOL }),
    [19, 3, 7],
  );
});

test("desktop: changed pages stay live beyond the two last used, six in all, wherever the view is; the one used longest ago goes first, and pinned ones are on top (#33435)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const pool = (reached) =>
    selectLivePool(GRID, view, {
      size: PLAN_DESKTOP_LIVE_POOL,
      eligible: all,
      ...reached,
    });
  // Two others clicked since page 1 was changed, and it is far from the view.
  assert.deepEqual(
    pool({
      recent: [3, 2, 1],
      changed: [1],
      near: GRID.map((_, i) => i !== 1),
    }),
    [3, 2, 1],
  );
  // The seventh changed page: the first one goes.
  const used = [7, 6, 5, 4, 3, 2, 1];
  assert.deepEqual(pool({ recent: used, changed: used }), [7, 6, 5, 4, 3, 2]);
  assert.deepEqual(
    pool({
      recent: used,
      changed: used,
      pinned: GRID.map((_, i) => i === 1),
    }),
    [1, 7, 6, 5, 4, 3, 2],
  );
  // Negative: with nothing changed, two.
  assert.deepEqual(pool({ recent: used }), [7, 6]);
  // Not eligible, or on a touch screen: as before.
  assert.deepEqual(
    pool({ changed: [1], eligible: GRID.map((_, i) => i !== 1) }),
    [],
  );
  assert.deepEqual(
    pool({ touch: true, size: 1, recent: [3], changed: [1] }),
    [3],
  );
});

test("desktop: pages that show live what their copy cannot come last, near the view, up to the limit the others leave (#33435)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const unlike = [0, 1, 2, 3, 4, 5, 6, 7];
  const pool = (reached) =>
    selectLivePool(GRID, view, {
      size: PLAN_DESKTOP_LIVE_POOL,
      eligible: all,
      unlike,
      ...reached,
    });
  assert.deepEqual(pool({}), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(
    pool({ hovered: 9, recent: [11, 10], changed: [10] }),
    [9, 11, 10, 0, 1, 2],
  );
  assert.deepEqual(pool({ near: GRID.map((_, i) => i > 5) }), [6, 7]);
  assert.deepEqual(pool({ unlikeMost: 2 }), [0, 1]);
  assert.deepEqual(pool({ unlikeMost: 0, recent: [3] }), [3]);
  // Those that wait for a timer come after these (#34110), up to the same
  // limit; one that is live already keeps its place, a new one leaves room.
  const waits = { unlike: [7], waiting: [0, 1, 2, 3, 4, 5, 6] };
  assert.deepEqual(pool(waits), [7, 0, 1, 2, 3, 4]);
  assert.deepEqual(pool({ ...waits, waitingMost: 3 }), [7, 0, 1]);
  assert.deepEqual(
    pool({ ...waits, waitingMost: 3, stay: [4, 5, 6] }),
    [7, 4, 5, 6],
  );
  assert.deepEqual(
    pool({ ...waits, stay: [6], recent: [3] }),
    [3, 7, 6, 0, 1, 2],
  );
  assert.deepEqual(pool({ ...waits, waitingMost: 0 }), [7]);
  assert.deepEqual(pool({ ...waits, unlikeMost: 2 }), [7, 0]);
  // Pinned ones are on top; a touch screen has none.
  assert.deepEqual(
    pool({ pinned: GRID.map((_, i) => i === 19) }),
    [19, 0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(pool({ touch: true, size: 1, recent: [3] }), [3]);
});

test("a page is looked at live when its HTML says its copy may miss something: an embedded page, a dialog a script opens, or an animation that stays (#33435)", () => {
  for (const html of [
    '<iframe src="x"></iframe>',
    "<object data=x></object>",
    "<dialog id=d></dialog><script>d.showModal()</script>",
    "<p id=p popover></p><script>p . showPopover ()</script>",
    "<style>p{animation:in 1s ease forwards}</style>",
    "<style>p{animation : in 1s both}</style>",
    "<style>p{animation-fill-mode:forwards}</style>",
    '<p style="animation: var(--in)">',
    '<style>@layer u{@media all{.a.md\\:in,.b{animation:in 1s both}}}</style><p class="a md:in">',
    '<style>.in:not(.off) [Data-X=".y"]{animation:in 1s both}</style><p class="in"><b data-x=".y">',
    '<svg><style><![CDATA[ .bar{animation:grow 1s forwards} ]]></style><path class="bar"/></svg>',
    // Its first sheet is broken.
    '<style>.gone{</style><style>.in{animation:in 1s both}</style><p class="in">',
    '<style>.in{&:not(.off){animation:in 1s both}}</style><p class="in">',
    '<style>.c{grid-template-columns:[full] 1fr}.in{animation:in 1s both}</style><p class="in">',
    '<style>.c{animation:in 1s both}.in/* .c{ */{color:red;/* } */animation:in 1s both}</style><p class="in">',
    '<style>.an-animation:first-of-type{animation:in 1s both}</style><p class="an-animation">',
    '<style>.in{.b{color:red}animation:in 1s both}</style><p class="in">',
    '<style>[accept="image/*"]{color:red}.in{animation:in 1s both}/* end */</style><p class="in">',
    // (Its sheet is read once: the page below with the same one has no .x1.)
    '<style>.x1{animation:in 1s both}</style><p class="x1">',
    '<svg><rect><animate attributeName="opacity" to="1" dur="1s" fill="freeze"/></rect></svg>',
    // In a component it writes out, and in that one's own.
    '<div><template shadowrootmode="open"><iframe src=x></iframe></template></div>',
    '<div><template shadowrootmode="open"><p><template shadowrootmode="open"><style>.in{animation:in 1s both}</style><b class="in"></b></template></p></template></div>',
  ])
    assert.equal(mayBeUnlikeCopy(html), true, html);
  for (const html of [
    "<p>both forwards</p>",
    "<dialog id=d></dialog><p popover></p><script>const showModal = 1</script>",
    '<p title="fill=freeze"><svg><rect fill="none"/></svg>',
    "<style>p{animation:spin 1s infinite}b{clear:both}</style>",
    "<style>p{transition:opacity 1s}</style>",
    // A shared stylesheet's rule for what this page does not have.
    '<style>.x1{animation:in 1s both}</style><p class="x2">',
    '<style>.in,.a .b{animation:in 1s both}</style><p class="a">',
    '<style>[data-pulse]{animation:in 1s both}</style><p class="a">',
    '<style>.a{color:red}@media all{.c{color:red;animation:in 1s both}.a{top:0}}</style><p class="a">',
    '<style>/* .c{animation:in 1s both} */p{color:red}</style><p class="c">',
    // A template nothing draws, and a component's rule for what is not in it.
    "<template><iframe src=x></iframe></template>",
    '<p class="in"><template shadowrootmode="open"><style>.in{animation:in 1s both}</style></template></p>',
  ])
    assert.equal(mayBeUnlikeCopy(html), false, html);
  const said = (more) =>
    parsePlanBridgeMessage({
      type: "cp-plan-dom-snapshot",
      html: "<p>",
      ...more,
    }).unlike;
  assert.equal(said({ unlike: true, settled: true }), true);
  assert.equal(said({ unlike: true }), undefined);
  assert.equal(said({ unlike: "yes", settled: true }), undefined);
  // Nor waits for a timer before it has (#34110).
  const waits = (message) =>
    parsePlanBridgeMessage({
      type: "cp-plan-dom-snapshot",
      html: "<html></html>",
      ...message,
    }).waiting;
  assert.equal(waits({ waiting: true, settled: true }), true);
  assert.equal(waits({ waiting: true }), undefined);
  assert.equal(waits({ waiting: "yes", settled: true }), undefined);
});

test("desktop: a page in view that nobody reached for is never live; the pointer on it, a click, the focus and a pin each make it (#33435)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const only = (index) => GRID.map((_, i) => i === index);
  const pool = (reached, eligible = all) =>
    selectLivePool(GRID, view, { size: 6, eligible, ...reached });
  assert.deepEqual(pool({}), []);
  for (const [how, reached] of Object.entries({
    hovered: { hovered: 1 },
    clicked: { recent: [1] },
    "holding the focus": { held: only(1) },
    "picked in the Pages menu": { focused: 1 },
    pinned: { pinned: only(1) },
  })) {
    assert.deepEqual(pool(reached), [1], how);
    // Not eligible (no twin): never pooled.
    assert.deepEqual(pool(reached, only(0)), [], how);
  }
});

test("negative: a page used in the last ten seconds is let go only for a page reached for since (#30016)", () => {
  const view = { x: 0, y: 0, width: 2500, height: 1600 };
  const held = GRID.map((_, i) => i < 6);
  // The page the pointer has just left has a place only where one is free.
  const left = (more) =>
    selectLivePool(GRID, view, {
      size: PLAN_DESKTOP_LIVE_POOL,
      eligible: GRID.map(() => true),
      hovered: 1,
      leaving: 0,
      ...more,
    });
  assert.deepEqual(left(), [1, 0]);
  assert.deepEqual(left({ recent: [3] }), [1, 3]);
  assert.deepEqual(
    left({ touch: true, leaving: 5 }),
    left({ touch: true, leaving: -1 }),
  );
  const before = selectLivePool(GRID, view, {
    size: 6,
    eligible: all,
    recent: [0, 1, 2, 3, 4, 5],
    held,
    focused: 10,
  });
  assert.deepEqual(
    before.sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 5],
  );
  // Hovering a seventh page is reaching for it: the oldest used one goes.
  const hovered = selectLivePool(GRID, view, {
    size: 6,
    eligible: all,
    recent: [0, 1, 2, 3, 4, 5],
    held,
    hovered: 15,
  });
  assert.deepEqual(hovered, [15, 0, 1, 2, 3, 4]);
});

test("touch: the last tap, then the page in view, within the budget; the first is live whatever it costs (#30016)", () => {
  const view = { x: 0, y: 0, width: 900, height: 700 };
  const cost = () => 10;
  assert.deepEqual(
    selectLivePool(GRID, view, {
      size: 2,
      eligible: all,
      touch: true,
      cost,
      budget: 20,
      recent: [6],
    }),
    [6, 0],
  );
  assert.deepEqual(
    selectLivePool(GRID, view, {
      size: 2,
      eligible: all,
      touch: true,
      cost,
      budget: 15,
      recent: [6],
    }),
    [6],
  );
  assert.deepEqual(
    selectLivePool(GRID, view, {
      size: 2,
      eligible: all,
      touch: true,
      cost: () => 99,
      budget: 15,
    }),
    [0],
  );
});

test("touch: a pool of one (#30019) is the last tap, else the page in view; a pinned page is beyond it, so the tap still goes live", () => {
  const view = { x: 0, y: 0, width: 900, height: 700 };
  assert.equal(PLAN_TOUCH_LIVE_POOL, 1);
  const touch = { size: PLAN_TOUCH_LIVE_POOL, eligible: all, touch: true };
  assert.deepEqual(selectLivePool(GRID, view, touch), [0]);
  assert.deepEqual(selectLivePool(GRID, view, { ...touch, recent: [6] }), [6]);
  const pinned = GRID.map((_, i) => i === 19);
  assert.deepEqual(
    selectLivePool(GRID, view, { ...touch, pinned, recent: [6] }),
    [19, 6],
  );
  assert.deepEqual(selectLivePool(GRID, view, { ...touch, pinned }), [19, 0]);
  // Beyond it in cost too: a pinned page and the tapped one that together
  // pass the budget (two 1280 × 1500 pages at dpr 3 against 24M) still both
  // go live; the first unpinned page is live whatever it costs.
  const costly = { ...touch, pinned, cost: () => 20, budget: 24 };
  assert.deepEqual(
    selectLivePool(GRID, view, { ...costly, recent: [6] }),
    [19, 6],
  );
  assert.deepEqual(selectLivePool(GRID, view, costly), [19, 0]);
  // With a mouse too: the page focused still goes live beside the page being
  // edited and the one the pointer rests on (#33435).
  assert.deepEqual(
    selectLivePool(GRID, view, {
      size: 2,
      eligible: all,
      pinned,
      hovered: 3,
      recent: [6],
      held: GRID.map((_, i) => i === 6),
    }),
    [19, 3, 6],
  );
});

test("touchFrames leaves twin pages to the pool: never live there, never Tap to load (#30016)", () => {
  const view = { x: 0, y: 0, width: 900, height: 700 };
  const exclude = GRID.map((_, i) => i % 2 === 0);
  const frames = touchFrames(GRID, view, {
    budget: 1e12,
    maxHeight: 8000,
    pixelRatio: 1,
    exclude,
  });
  exclude.forEach((twin, i) => {
    if (!twin) return;
    assert.equal(frames.live[i], false);
    assert.equal(frames.tapToLoad[i], false);
  });
  assert.ok(frames.live.some(Boolean));
});

// ── The bridge's new messages ───────────────────────────────────────────────

test("where a page says it was scrolled to is taken as finite numbers within bounds, of sixteen areas at most (#33435)", () => {
  const said = (scroll) =>
    parsePlanBridgeMessage({ type: "cp-plan-scrolled", scroll });
  assert.deepEqual(said({ x: 3, y: 480, inner: [] }), {
    type: "scrolled",
    scroll: { x: 3, y: 480, inner: [] },
  });
  for (const scroll of [
    null,
    "480",
    { x: NaN, y: Infinity },
    { x: "3", y: { valueOf: () => 480 }, inner: "all" },
  ])
    assert.deepEqual(said(scroll).scroll, { x: 0, y: 0, inner: [] });
  const far = said({
    x: -5,
    y: 1e12,
    inner: Array.from({ length: 40 }, () => ({
      path: [1],
      top: 1e12,
      left: NaN,
    })),
  }).scroll;
  assert.equal(far.x, -5);
  assert.equal(far.y, PLAN_PAGE_MAX_HEIGHT);
  assert.equal(far.inner.length, 16);
  assert.deepEqual(far.inner[0], {
    path: [1],
    top: PLAN_PAGE_MAX_HEIGHT,
    left: 0,
  });
});

test("the host reads a DOM snapshot clamped, refuses an oversized one, and reads the restore and replay acks (#30016)", () => {
  const snapshot = parsePlanBridgeMessage({
    type: "cp-plan-dom-snapshot",
    html: "<html><body>x</body></html>",
    kitStates: { state: [true, "yes", false], tab: [true], panel: null },
    scroll: {
      x: -5,
      y: 120,
      inner: [{ path: [0, 2], top: 40, left: 0 }, { path: ["x"] }, null],
    },
    width: 390,
    height: 900.2,
    settled: true,
  });
  assert.deepEqual(snapshot, {
    type: "dom-snapshot",
    html: "<html><body>x</body></html>",
    kitStates: {
      state: [true, false, false],
      tab: [true],
      panel: [],
      details: [],
    },
    scroll: { x: -5, y: 120, inner: [{ path: [0, 2], top: 40, left: 0 }] },
    width: 390,
    height: 901,
    settled: true,
  });
  // A page that had not loaded (or a bridge that does not say) is not
  // settled.
  assert.equal(
    parsePlanBridgeMessage({
      type: "cp-plan-dom-snapshot",
      html: "<html><body>x</body></html>",
      settled: "yes",
    }).settled,
    false,
  );
  assert.equal(
    parsePlanBridgeMessage({
      type: "cp-plan-dom-snapshot",
      html: "x".repeat(PLAN_SNAPSHOT_MAX_CHARS + 1),
    }),
    null,
  );
  assert.equal(
    parsePlanBridgeMessage({ type: "cp-plan-dom-snapshot", html: 5 }),
    null,
  );
  assert.deepEqual(parsePlanBridgeMessage({ type: "cp-plan-restored" }), {
    type: "restored",
  });
  // Where the page scrolled to (a clipped frame is drawn there).
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-restored", scrollY: 120 }),
    { type: "restored", scrollY: 120 },
  );
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-restored", scrollY: "x" }),
    { type: "restored" },
  );
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-focus", focused: true }),
    {
      type: "focus",
      focused: true,
    },
  );
  assert.deepEqual(parsePlanBridgeMessage({ type: "cp-plan-focus-within" }), {
    type: "focus-within",
  });
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-focus", focused: "yes" }),
    {
      type: "focus",
      focused: false,
    },
  );
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-replayed", step: 3, hit: true }),
    {
      type: "replayed",
      step: 3,
      hit: true,
    },
  );
  assert.equal(parsePlanBridgeMessage({ type: "cp-plan-replayed" }), null);
  assert.deepEqual(planCapture(), { type: "cp-plan-capture" });
  assert.deepEqual(planReplayTap({ x: 10, y: 20 }, 1), {
    type: "cp-plan-replay-tap",
    x: 10,
    y: 20,
    step: 1,
  });
  // Made on a picture (#33479): none is said too, for a tap on no control.
  assert.deepEqual(
    planReplayTap({ x: 10, y: 20, controls: [] }, 1).controls,
    [],
  );
  assert.equal(
    planRestore({ kitStates: {}, scroll: {} }).type,
    "cp-plan-restore",
  );
});

/** The bridge in a stand-in window: enough for capture, restore and replay. */
function runTwinBridge(options = {}) {
  const posted = [];
  const listeners = {};
  const parent = { postMessage: (message) => posted.push(message) };
  const timers = [];
  const kitEls = [{ hidden: false }, { hidden: true }];
  const scrolled = [];
  const clicked = [];
  // What an element has is its prototype's, as in a browser.
  const target = Object.create({
    closest: () => null,
    dispatchEvent: (event) => clicked.push(event.type),
    click: () => clicked.push("click"),
  });
  const root = {
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ height: 100 }),
    scrollHeight: 100,
    scrollWidth: 390,
    cloneNode: () => ({
      getElementsByTagName: () => [],
      querySelectorAll: () => [],
      querySelector: () => null,
      outerHTML: '<html><body><p data-kit-state="a">x</p></body></html>',
    }),
    getElementsByTagName: () => [],
  };
  const window = {
    parent,
    addEventListener: (name, fn) => (listeners[name] ??= []).push(fn),
    removeEventListener: () => {},
    dispatchEvent: () => {},
    scrollTo: (x, y) => scrolled.push([x, y]),
    scrollX: options.scrollX ?? 0,
    scrollY: options.scrollY ?? 0,
    innerHeight: 100,
    matchMedia: () => ({ matches: options.coarse === true }),
    MutationObserver: options.MutationObserver,
    ...options.browser,
    MouseEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
  };
  const document = {
    documentElement: root,
    body: { getElementsByTagName: () => [] },
    readyState: options.readyState ?? "complete",
    currentScript: null,
    addEventListener: () => {},
    querySelectorAll: (selector) =>
      selector === "[data-kit-state]" ? kitEls : [],
    getElementsByTagName: () => [],
    elementFromPoint: (x, y) => (x === 30 && y === 40 ? target : null),
    createElement: () => ({ setAttribute() {} }),
    styleSheets: [],
  };
  vm.runInNewContext(PLAN_BRIDGE_SCRIPT, {
    window,
    document,
    setTimeout: options.browser?.setTimeout ?? ((fn) => timers.push(fn)),
    clearTimeout: options.browser?.clearTimeout ?? (() => {}),
    setInterval: () => 0,
    Date: { now: options.now ?? (() => 0) },
    Math,
    JSON,
    Number,
    String,
    isFinite,
    getComputedStyle: () => ({}),
    Event: class {},
    MutationObserver: options.MutationObserver,
  });
  const hear = (data) => {
    for (const fn of listeners.message ?? []) fn({ data, source: parent });
  };
  const fire = (name, event = {}) => {
    for (const fn of listeners[name] ?? []) fn({ type: name, ...event });
  };
  /** Runs the timers set so far, and those they set, in turn. */
  const runTimers = () => {
    for (let n = 0; n < 50 && timers.length > 0; n += 1) timers.shift()();
  };
  return {
    posted,
    hear,
    kitEls,
    scrolled,
    clicked,
    document,
    window,
    fire,
    runTimers,
  };
}

test("the bridge says its DOM settled once the page has loaded and gone quiet, even when loading changed nothing it draws (#30016)", () => {
  const bridge = runTwinBridge({ readyState: "interactive" });
  bridge.hear({ type: "cp-plan-capture" });
  const snapshots = () =>
    bridge.posted.filter((m) => m.type === "cp-plan-dom-snapshot");
  assert.equal(snapshots().length, 1);
  assert.equal(snapshots()[0].settled, false);
  bridge.runTimers();
  assert.ok(snapshots().every((m) => m.settled === false));
  // Loaded, with the same DOM: once quiet it is said again, settled.
  bridge.document.readyState = "complete";
  bridge.fire("load");
  bridge.runTimers();
  assert.equal(snapshots().at(-1).settled, true);
  assert.equal(snapshots().at(-1).html, snapshots()[0].html);
  // And once: settled, the same DOM is not said again.
  const count = snapshots().length;
  bridge.fire("load");
  bridge.runTimers();
  assert.equal(snapshots().length, count);
});

/** A browser's timers on a clock of its own, and a page that draws. */
function runTimedPage(script, { look = true, readyState = "complete" } = {}) {
  let at = 0;
  let ids = 0;
  let mutate = () => {};
  const due = new Map();
  const calls = [];
  const start = (run, delay) => {
    due.set(++ids, { run, at: at + Math.max(0, delay | 0) });
    return ids;
  };
  const browser = {
    performance: { now: () => at },
    setTimeout(run, delay, ...rest) {
      calls.push({ self: this, given: [...arguments] });
      return start(typeof run === "string" ? run : () => run(...rest), delay);
    },
    clearTimeout: (id) => void due.delete(Number(id)),
    clearInterval: (id) => void due.delete(Number(id)),
  };
  const bridge = runTwinBridge({
    readyState,
    browser,
    now: () => at,
    MutationObserver: class {
      constructor(changed) {
        mutate = changed;
      }
      observe() {}
    },
  });
  const { window, document } = bridge;
  const root = document.documentElement;
  const clone = root.cloneNode();
  let drawn = "Loading";
  root.cloneNode = () => ({ ...clone, outerHTML: `<p>${drawn}</p>` });
  const draw = (words) => {
    drawn = words;
    mutate();
  };
  /** Runs what is due by `until`, in the order it is due. */
  const run = (until) => {
    for (;;) {
      const [next] = [...due]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      if (!next) break;
      due.delete(next[0]);
      at = Math.max(at, next[1].at);
      next[1].run();
    }
    at = Math.max(at, until);
  };
  script?.(window, draw);
  bridge.hear(planCapture(false, look));
  const said = () =>
    bridge.posted
      .filter((m) => m.type === "cp-plan-dom-snapshot")
      .map((m) => ({
        words: m.html.replace(/<[^>]*>/g, ""),
        state: !m.settled ? "loading" : m.waiting ? "waiting" : "finished",
      }));
  return {
    bridge,
    calls,
    window,
    draw,
    said,
    last: () => said().at(-1),
    to: run,
    /** The page is busy until \`until\`: no timer runs, then all that are due. */
    stall: (until) => {
      at = until;
    },
  };
}
const LOADING = { words: "Loading", state: "waiting" };
const CONTENT = { words: "Content", state: "finished" };

for (const [what, script, content] of [
  [
    "one timer",
    (window, draw) => window.setTimeout(() => draw("Content"), 3000),
    3000,
  ],
  [
    "a timer that sets another",
    (window, draw) =>
      window.setTimeout(
        () => window.setTimeout(() => draw("Content"), 1000),
        1000,
      ),
    2000,
  ],
  [
    "two timers, one cancelled",
    (window, draw) => {
      window.setTimeout(() => draw("Content"), 3000);
      window.clearTimeout(window.setTimeout(() => draw("Never"), 8000));
    },
    3000,
  ],
])
  test(`a page that waits for ${what} says so when it settles, and settles again with the content (#34110)`, () => {
    const page = runTimedPage(script);
    page.to(content - 1);
    assert.deepEqual(page.last(), LOADING);
    page.to(content + 790);
    assert.ok(page.said().every(({ state }) => state !== "finished"));
    page.to(content + 830);
    assert.deepEqual(page.last(), CONTENT);
    // Once: nothing is said after it.
    const count = page.said().length;
    page.to(20_000);
    assert.equal(page.said().length, count);
  });

for (const [what, script] of [
  ["no timer", () => {}],
  [
    "a cancelled timer",
    (window) => window.clearTimeout(window.setTimeout(() => {}, 3000)),
  ],
  [
    "a timer cancelled as an interval",
    (window) => window.clearInterval(window.setTimeout(() => {}, 3000)),
  ],
  [
    "a timer due after the limit",
    (window) => window.setTimeout(() => {}, 10_500),
  ],
  [
    "a delay too long for a browser, which runs it at once",
    (window) => window.setTimeout(() => {}, 2 ** 32),
  ],
])
  test(`a page with ${what} is finished as soon as it settles (#34110)`, () => {
    const page = runTimedPage(script);
    page.to(1000);
    assert.equal(page.last().state, "finished");
    assert.ok(page.said().every(({ state }) => state !== "waiting"));
  });

for (const clear of ["clearTimeout", "clearInterval"])
  test(`a page whose timer goes by ${clear} while it waits settles at once (#34110)`, () => {
    let id;
    const page = runTimedPage((window) => {
      id = window.setTimeout(() => {}, 9000);
    });
    page.to(1500);
    assert.deepEqual(page.last(), LOADING);
    page.window[clear](id);
    page.to(2400);
    assert.equal(page.last().state, "finished");
  });

test("a clock that sets itself again is let go 10 s after it loaded, and says no more until asked (#34110)", () => {
  let tick = 0;
  const page = runTimedPage((window, draw) => {
    const next = () => {
      draw(`Tick ${(tick += 1)}`);
      window.setTimeout(next, 1000);
    };
    next();
  });
  page.to(9990);
  assert.equal(page.last().state, "waiting");
  page.to(10_030);
  assert.deepEqual(page.last(), { words: `Tick ${tick}`, state: "finished" });
  const count = page.said().length;
  page.to(30_000);
  assert.equal(page.said().length, count);
});

/** The canvas's word on a page's states, in one that has the kit's runtime. */
const chooseState =
  (type) =>
  ({ window, bridge }) => {
    const done = () => true;
    window.__designKitRuntime = { groups: () => [], set: done, reset: done };
    bridge.hear({ type, group: "tab", state: "two" });
  };
/** Said by the bridge of a frame in the page. */
const nestedSays =
  (message) =>
  ({ bridge }) => {
    const contentWindow = {};
    bridge.document.getElementsByTagName = () => [{ contentWindow }];
    bridge.fire("message", { source: contentWindow, data: message });
  };
for (const [what, act] of [
  [
    "pressed",
    ({ window, bridge }) => {
      // (What the press itself changes is not looked for.)
      window.MutationObserver = undefined;
      bridge.fire("click", { isTrusted: true, target: {} });
    },
  ],
  ["chose a state of", chooseState("cp-plan-set-kit-state")],
  ["put back the states of", chooseState("cp-plan-reset-kit-state")],
  ["pressed in a frame of", nestedSays({ type: "cp-plan-pointer" })],
  [
    "typed in a frame of",
    nestedSays({ type: "cp-plan-changed", changed: true }),
  ],
])
  test(`a page the person ${what} while it waits says what comes later too, once until asked, and goes on waiting (#34110)`, () => {
    const page = runTimedPage((window, draw) =>
      window.setTimeout(() => draw("Content"), 9000),
    );
    const { bridge, draw, window } = page;
    const later = () =>
      bridge.posted.filter((m) => m.type === "cp-plan-later").length;
    page.to(2000);
    assert.deepEqual(page.last(), LOADING);
    act(page);
    draw("Saving");
    window.setTimeout(() => draw("Saved"), 2000);
    page.to(3990);
    assert.deepEqual(page.last(), { words: "Saving", state: "waiting" });
    assert.equal(later(), 0);
    page.to(4010);
    assert.equal(later(), 1);
    bridge.hear(planCapture(false, true));
    assert.deepEqual(page.last(), { words: "Saved", state: "waiting" });
    draw("Saved");
    assert.equal(later(), 2);
    page.to(9850);
    assert.deepEqual(page.last(), CONTENT);
  });

test("a page nobody used that changes all the time says nothing while it waits (#34110)", () => {
  const page = runTimedPage((window, draw) => {
    window.setTimeout(() => draw("Content"), 9000);
  });
  // As the canvas gives a state to a page that starts.
  chooseState("cp-plan-set-kit-state")(page);
  // As a frame in it says when it starts.
  nestedSays({ type: "cp-plan-changed", changed: false })(page);
  for (let at = 100; at < 8900; at += 100) {
    page.to(at);
    page.draw(`Tick ${at}`);
  }
  assert.equal(page.last().state, "waiting");
  assert.ok(page.bridge.posted.every((m) => m.type !== "cp-plan-later"));
});

test("a page whose timers run late is not finished until they ran (#34110)", () => {
  // Late while it waits; and late as it first goes quiet, the content's timer
  // due after the page should have settled and before it did.
  for (const [due, from, until] of [
    [3000, 1000, 6000],
    [1000, 500, 4000],
  ]) {
    const page = runTimedPage((window, draw) =>
      window.setTimeout(() => draw("Content"), due),
    );
    page.to(from);
    page.stall(until);
    assert.ok(page.said().every(({ state }) => state !== "finished"));
    page.to(until + 900);
    assert.deepEqual(page.last(), CONTENT, `due at ${due}`);
    assert.ok(
      page
        .said()
        .every(
          ({ words, state }) => state !== "finished" || words === "Content",
        ),
    );
  }
});

test("a page's timers get what it gave them: this, arguments, words to run, and its ids back (#34110)", () => {
  const page = runTimedPage();
  const { window, calls } = page;
  calls.length = 0;
  const run = () => {};
  const delay = {
    asked: 0,
    valueOf() {
      this.asked += 1;
      return 5;
    },
  };
  const given = [
    [run],
    [run, 20, "a", window],
    ["draw()", 10],
    ["draw()", "10"],
    [run, delay],
  ];
  const ids = given.map((each) => window.setTimeout(...each));
  assert.deepEqual(
    calls.map((call) => call.given),
    given,
  );
  assert.ok(calls.every(({ self }) => self === window));
  assert.equal(calls[0].given[0], run);
  // Read by the browser alone (here once).
  assert.equal(delay.asked, 1);
  assert.deepEqual(
    ids,
    ids.map((_, n) => ids[0] + n),
  );
  const other = {};
  window.setTimeout.call(other, run, 1);
  assert.equal(calls.at(-1).self, other);
  assert.equal(window.setTimeout.name, "setTimeout");
  assert.equal(window.setTimeout.length, 2);
  assert.match(String(window.setTimeout), /\[native code\]/);
});

test("a page that replaces its timers, or whose script throws, is finished as without the bridge's (#34110)", () => {
  // Its own never run: the bridge does not wait for them, nor use them.
  const own = runTimedPage((window) => {
    window.setTimeout = () => 7;
    window.setTimeout(() => {}, 3000);
  });
  own.to(1000);
  assert.equal(own.last().state, "finished");
  const kept = runTimedPage((window, draw) => {
    window.setTimeout(() => draw("Content"), 3000);
    window.setTimeout = window.clearTimeout = () => {
      throw new Error("not yours");
    };
  });
  kept.to(3850);
  assert.deepEqual(kept.last(), CONTENT);
  // What the browser throws, the page gets.
  const page = runTimedPage();
  assert.throws(() => {
    page.window.setTimeout(Symbol("no"), Symbol("no"));
  }, TypeError);
});

test("on a touch screen a page is said settled as before, whatever timers it has (#34110)", () => {
  const page = runTimedPage(
    (window, draw) => window.setTimeout(() => draw("Content"), 3000),
    { look: false },
  );
  page.to(1000);
  assert.deepEqual(page.last(), { words: "Loading", state: "finished" });
  const count = page.said().length;
  page.to(20_000);
  assert.equal(page.said().length, count);
});

test("a page that changes long after it settled says so once, and its DOM when asked, its animations still checked (#33435)", () => {
  let now = 0;
  let mutate;
  const bridge = runTwinBridge({
    now: () => now,
    MutationObserver: class {
      constructor(changed) {
        mutate = changed;
      }
      observe() {}
    },
  });
  bridge.document.getAnimations = () => [];
  bridge.hear(planCapture(true));
  bridge.runTimers();
  const said = (type) => bridge.posted.filter((m) => m.type === type);
  assert.equal(said("cp-plan-dom-snapshot").at(-1).settled, true);
  const before = said("cp-plan-dom-snapshot").length;
  // A clock: each tick is a change.
  now = 10_000;
  const { documentElement } = bridge.document;
  const clone = documentElement.cloneNode();
  documentElement.cloneNode = () => ({ ...clone, outerHTML: "<p>9:01</p>" });
  for (let tick = 0; tick < 5; tick += 1) mutate();
  bridge.runTimers();
  assert.equal(said("cp-plan-later").length, 1);
  assert.deepEqual(parsePlanBridgeMessage(said("cp-plan-later")[0]), {
    type: "later",
  });
  assert.equal(said("cp-plan-dom-snapshot").length, before);
  bridge.hear(planCapture(true));
  assert.equal(said("cp-plan-dom-snapshot").length, before + 1);
  assert.equal(said("cp-plan-dom-snapshot").at(-1).animationFree, true);
  mutate();
  assert.equal(said("cp-plan-later").length, 2);
});

test("a page asked how much is seen of it says that and the number back, and its DOM as if it was not asked (#36475)", () => {
  /** What a page says that changes after it settled, and is asked for its DOM. */
  const said = (...questions) => {
    let now = 0;
    let mutate;
    const bridge = runTwinBridge({
      now: () => now,
      MutationObserver: class {
        constructor(changed) {
          mutate = changed;
        }
        observe() {}
      },
    });
    const ask = () =>
      questions.forEach((question) => bridge.hear(planLook(question)));
    // Before it is asked for its DOM it has nothing to be compared with.
    ask();
    bridge.hear(planCapture(false, true));
    bridge.runTimers();
    now = 10_000;
    ask();
    bridge.kitEls[1].hidden = false;
    mutate();
    ask();
    mutate();
    bridge.runTimers();
    bridge.hear(planCapture(false, true));
    ask();
    bridge.hear(planCapture(false, true));
    // (A copy's number begins at random for each page. And each page runs in a
    // realm of its own.)
    return JSON.parse(JSON.stringify(bridge.posted)).map(
      ({ shot, ...message }) => parsePlanBridgeMessage(message),
    );
  };
  const isLook = (message) => message?.type === "looked";
  const asked = said(7);
  assert.deepEqual(
    asked.filter((each) => !isLook(each)),
    said(),
  );
  const snapshots = asked.filter((each) => each?.type === "dom-snapshot");
  assert.ok(asked.some((each) => each?.type === "later"));
  const looks = asked.filter(isLook);
  assert.equal(looks.length, 3);
  for (const each of looks)
    assert.deepEqual(each, {
      type: "looked",
      question: 7,
      look: snapshots.at(-1).look,
      chars: snapshots.at(-1).chars,
      settled: true,
      waiting: false,
    });
  const good = { type: "cp-plan-looked", question: 7, look: "1:2", chars: 3 };
  assert.ok(parsePlanBridgeMessage(good));
  for (const bad of [{ question: "7" }, { look: 1 }, { chars: null }])
    assert.equal(parsePlanBridgeMessage({ ...good, ...bad }), null);
});

test("the place a page still loading is owed outlives a mouse press, moved a little or not; a key or a touch ends it (#33435)", () => {
  const PRESS = ["pointerdown", "pointermove", "pointerup", "click"];
  for (const [names, coarse, top] of [
    [PRESS, false, 400],
    [["keydown"], false, 0],
    [["pointerdown"], true, 0],
  ]) {
    // Its window stands at its top, too short to go where it was left.
    const bridge = runTwinBridge({ readyState: "interactive", coarse });
    const scroll = { x: 0, y: 400, inner: [] };
    bridge.hear({ type: "cp-plan-restore", scroll, keep: true });
    for (const name of names)
      bridge.fire(name, { isTrusted: true, buttons: 1, pointerType: "mouse" });
    bridge.hear({ type: "cp-plan-capture" });
    const said = bridge.posted.findLast(
      (m) => m.type === "cp-plan-dom-snapshot",
    );
    assert.equal(said.place.y, top, `${names} ${coarse}`);
  }
});

test("a static return requires the settled frame to confirm there are no applied animations (#32973)", () => {
  for (const effects of [[], [{ playState: "finished" }], undefined]) {
    const bridge = runTwinBridge();
    if (effects) bridge.document.getAnimations = () => effects;
    bridge.hear(planCapture(true));
    bridge.runTimers();
    const settled = bridge.posted.find(
      (m) => m.type === "cp-plan-dom-snapshot" && m.settled,
    );
    assert.ok(settled);
    assert.equal(
      parsePlanBridgeMessage(settled).animationFree === true,
      effects?.length === 0,
    );
  }
});

test("restoring scroll leaves absent and authored style attributes distinct (#32973)", () => {
  const bridge = runTwinBridge();
  const { documentElement, body } = bridge.document;
  const restore = (y, inner = []) =>
    bridge.hear({ type: "cp-plan-restore", scroll: { x: 12, y, inner } });
  // Model the CSSOM reformatting unrelated declarations on property writes.
  let writes = 0;
  function withStyle(element, initial) {
    let attribute = initial;
    const write = (value) => {
      writes++;
      attribute = value;
    };
    Object.assign(element, {
      hasAttribute: () => attribute !== null,
      getAttribute: () => attribute,
      setAttribute: (_, value) => write(value),
      removeAttribute: () => write(null),
      style: {
        scrollBehavior: "",
        getPropertyValue: () =>
          attribute?.match(/scroll-behavior:\s*(\w+)/)?.[1] ?? "",
        getPropertyPriority: () =>
          attribute?.includes("!important") ? "important" : "",
        setProperty(name, value, priority) {
          const rest = (attribute ?? "")
            .replace(/scroll-behavior:\s*\w+\s*(!important)?;?/, "")
            .replace("margin:0", "margin: 0px;");
          write(
            rest +
              (value
                ? `${name}: ${value}${priority ? " !" + priority : ""};`
                : ""),
          );
        },
      },
    });
  }

  const compact = "margin:0";
  const duplicate = "color:red;color:blue;scroll-behavior:smooth!important";
  const automatic = "scroll-behavior: auto !important;";
  // On the prototype, where the browser has them.
  const inner = Object.create({ localName: "sample-scroller" });
  Object.setPrototypeOf(body, { firstElementChild: inner });
  withStyle(documentElement, null);
  withStyle(body, compact);
  withStyle(inner, duplicate);
  const calls = [];
  inner.scrollTo = ({ left, top, behavior }) => {
    calls.push(["inner", left, top, behavior]);
  };
  bridge.window.scrollTo = ({ left, top, behavior }) => {
    calls.push(["window", left, top, behavior]);
    bridge.window.scrollY = Math.min(top, 60);
  };
  for (const y of [64, 0]) {
    restore(y, [{ path: [1] }, { path: [0], top: y, left: 7 }]);
    assert.equal(body.getAttribute("style"), compact);
    assert.equal(documentElement.getAttribute("style"), null);
    assert.equal(inner.getAttribute("style"), duplicate);
    assert.deepEqual(calls.splice(0), [
      ["inner", 7, y, "instant"],
      ["window", 12, y, "instant"],
    ]);
    bridge.document.scrollingElement = body;
  }
  assert.deepEqual(
    bridge.posted
      .filter((m) => m.type === "cp-plan-restored")
      .map((m) => m.scrollY),
    [60, 0],
  );
  withStyle(body, "");
  withStyle(inner, automatic);
  restore(0, [{ path: [0] }]);
  assert.equal(body.getAttribute("style"), "");
  assert.equal(inner.getAttribute("style"), automatic);
  assert.equal(writes, 0, "a custom scroller must not see temporary styles");

  calls.length = 0;
  restore(
    0,
    Array.from({ length: 17 }, (_, top) => ({ path: [0], top })),
  );
  assert.equal(calls.length, 17);
  assert.deepEqual(calls.at(-2), ["inner", 0, 15, "instant"]);
  assert.deepEqual(calls.at(-1), ["window", 12, 0, "instant"]);

  // Page hooks own even a replacement identical to the old bridge's override.
  withStyle(inner, "scroll-behavior:smooth!important");
  calls.length = 0;
  inner.scrollTo = ({ top }) => {
    calls.push(["inner", top]);
    inner.scrollTop = top;
    inner.removeAttribute("style");
    inner.setAttribute("style", automatic);
    documentElement.setAttribute("style", "");
    body.removeAttribute("style");
    throw new Error("inner scroll interrupted");
  };
  const next = Object.create({ localName: "div" });
  next.scrollTo = ({ top }) => calls.push(["next", top]);
  Object.getPrototypeOf(inner).nextElementSibling = next;
  const before = bridge.posted.length;
  const acknowledgments = () =>
    bridge.posted
      .slice(before)
      .filter((m) => m.type === "cp-plan-restored")
      .map((m) => m.scrollY);
  restore(80, [
    { path: [0], top: 9 },
    { path: [1], top: 27 },
  ]);
  assert.equal(inner.scrollTop, 9);
  assert.deepEqual(calls.splice(0), [
    ["inner", 9],
    ["next", 27],
    ["window", 12, 80, "instant"],
  ]);
  assert.deepEqual(acknowledgments(), [60]);
  assert.equal(inner.getAttribute("style"), automatic);
  assert.equal(documentElement.getAttribute("style"), "");
  assert.equal(body.getAttribute("style"), null);

  bridge.window.scrollTo = () => {
    calls.push("window");
    body.setAttribute(
      "style",
      "color:red;color:blue;scroll-behavior:auto!important",
    );
    throw new Error("scroll interrupted");
  };
  restore(80);
  assert.deepEqual(calls, ["window"]);
  assert.deepEqual(acknowledgments(), [60, 60]);
  assert.equal(
    body.getAttribute("style"),
    "color:red;color:blue;scroll-behavior:auto!important",
  );

  // A numeric-only window and an inner target without scrollTo.
  const legacy = runTwinBridge();
  const target = Object.create({ localName: "div" });
  Object.setPrototypeOf(legacy.document.body, { firstElementChild: target });
  legacy.hear({
    type: "cp-plan-restore",
    scroll: { x: 3, y: 14, inner: [{ path: [0], top: 27, left: 5 }] },
  });
  assert.deepEqual(legacy.scrolled, [[3, 14]]);
  assert.deepEqual([target.scrollLeft, target.scrollTop], [5, 27]);
});

test("the bridge says its DOM only once the canvas asks, then restores state and replays a tap, saying each (#30016)", () => {
  const bridge = runTwinBridge();
  assert.ok(!bridge.posted.some((m) => m.type === "cp-plan-dom-snapshot"));
  bridge.hear({ type: "cp-plan-capture" });
  const snap = JSON.parse(
    JSON.stringify(
      bridge.posted.find((m) => m.type === "cp-plan-dom-snapshot"),
    ),
  );
  assert.ok(snap, "a snapshot once asked");
  assert.match(snap.html, /^<!doctype html><html>/);
  assert.deepEqual(snap.kitStates.state, [false, true]);
  bridge.hear({
    type: "cp-plan-restore",
    kitStates: { state: [true, false] },
    scroll: { x: 0, y: 64, inner: [] },
  });
  assert.deepEqual(
    bridge.kitEls.map((el) => el.hidden),
    [true, false],
  );
  assert.deepEqual([...bridge.scrolled.at(-1)], [0, 64]);
  assert.ok(
    bridge.posted.some(
      (m) => m.type === "cp-plan-restored" && typeof m.scrollY === "number",
    ),
  );
  bridge.hear({ type: "cp-plan-replay-tap", x: 30, y: 40, step: 7 });
  assert.deepEqual([...bridge.clicked], ["mousedown", "mouseup", "click"]);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(bridge.posted.find((m) => m.type === "cp-plan-replayed")),
    ),
    { type: "cp-plan-replayed", step: 7, hit: true },
  );
});

test("a tap made again in a frame that is still 0 by 0 waits for its size, and what the canvas asks after it comes after it (#33435)", () => {
  let now = 0;
  const open = () => {
    const bridge = runTwinBridge({ now: () => now });
    const { elementFromPoint } = bridge.document;
    bridge.window.innerWidth = 0;
    bridge.document.elementFromPoint = (x, y) =>
      bridge.window.innerWidth === 0 ? null : elementFromPoint(x, y);
    const tap = (step) =>
      bridge.hear({ type: "cp-plan-replay-tap", x: 30, y: 40, step });
    const type = () =>
      bridge.hear({ type: "cp-plan-proxy-begin", path: [3, 1], id: 5 });
    const said = () =>
      bridge.posted.flatMap((m) =>
        m.type === "cp-plan-replayed"
          ? [`${m.step} ${m.hit}`]
          : m.type === "cp-plan-proxy-missing"
            ? ["typed"]
            : [],
      );
    const clicks = () => bridge.clicked.filter((type) => type === "click");
    return { ...bridge, tap, type, said, clicks };
  };

  // Two taps and what is typed: each once, in turn, as soon as it has a size.
  let bridge = open();
  bridge.tap(7);
  bridge.tap(8);
  bridge.type();
  assert.deepEqual(bridge.said(), []);
  bridge.window.innerWidth = 300;
  bridge.runTimers();
  assert.deepEqual(bridge.said(), ["7 true", "8 true", "typed"]);
  assert.equal(bridge.clicks().length, 2);
  bridge.tap(9);
  assert.equal(bridge.said().at(-1), "9 true", "at once from then on");

  // The same tap sent again while it waits is one tap, in its first place.
  bridge = open();
  bridge.tap(7);
  bridge.tap(8);
  bridge.tap(7);
  bridge.tap(8);
  bridge.window.innerWidth = 300;
  bridge.runTimers();
  assert.deepEqual(bridge.said(), ["7 true", "8 true"]);
  assert.equal(bridge.clicks().length, 2);

  // Hidden for good: said as a tap that found nothing, and not made once it is
  // back.
  bridge = open();
  bridge.document.elementFromPoint = () => null;
  bridge.window.innerWidth = 300;
  bridge.tap(7);
  const answers = () =>
    JSON.stringify(bridge.posted.filter((m) => m.type === "cp-plan-replayed"));
  const nothing = answers();
  bridge = open();
  bridge.tap(7);
  bridge.runTimers();
  assert.equal(answers(), nothing);
  bridge.type();
  assert.deepEqual(bridge.said(), ["7 false", "typed"]);
  bridge.window.innerWidth = 300;
  bridge.runTimers();
  assert.equal(bridge.clicks().length, 0);

  // A hidden page's timers can come seconds late: too old by then.
  bridge = open();
  bridge.tap(7);
  bridge.type();
  now = 2_000;
  bridge.window.innerWidth = 300;
  bridge.runTimers();
  assert.deepEqual(bridge.said(), ["7 false", "typed"]);
  assert.equal(bridge.clicks().length, 0);
});

test("a double click made again is each click its page has yet to get, then the double click, once the tap is answered (#33435)", () => {
  const CLICK = ["mousedown", "mouseup", "click"];
  const open = () => {
    const bridge = runTwinBridge();
    const heard = [];
    const { push } = bridge.clicked;
    bridge.clicked.push = (type) => {
      heard.push(type);
      return push.call(bridge.clicked, type);
    };
    bridge.posted.push = (message) => {
      if (message.type === "cp-plan-replayed")
        heard.push(`${message.step} ${message.hit}`);
      return push.call(bridge.posted, message);
    };
    const { elementFromPoint } = bridge.document;
    bridge.document.elementFromPoint = (x, y) =>
      bridge.window.innerWidth === 0 ? null : elementFromPoint(x, y);
    const tap = (step, double, x = 30) =>
      bridge.hear({
        type: "cp-plan-replay-tap",
        x,
        y: 40,
        step,
        ...(double ? { double } : {}),
      });
    return { ...bridge, heard, tap };
  };

  // The first click never came here.
  let bridge = open();
  bridge.tap(8, 2);
  assert.deepEqual(bridge.heard, [...CLICK, ...CLICK, "8 true", "dblclick"]);

  // It came, and was answered.
  bridge = open();
  bridge.tap(7);
  bridge.tap(8, 1);
  const both = [...CLICK, "7 true", ...CLICK, "8 true", "dblclick"];
  assert.deepEqual(bridge.heard, both);

  // It came, and still waits for the frame's size, sent once or again.
  bridge = open();
  bridge.window.innerWidth = 0;
  bridge.tap(7);
  bridge.tap(8, 1);
  bridge.tap(8, 1);
  assert.deepEqual(bridge.heard, []);
  bridge.window.innerWidth = 300;
  bridge.runTimers();
  assert.deepEqual(bridge.heard, both);

  // Where there is nothing, nothing is clicked.
  bridge = open();
  bridge.tap(8, 2, 31);
  assert.deepEqual(bridge.heard, ["8 false"]);
});

test("the bridge's answers to a proxy carry back the id its begin or end had (#30096)", () => {
  const bridge = runTwinBridge();
  bridge.hear({
    type: "cp-plan-proxy-begin",
    path: [3, 1],
    value: null,
    selectionStart: 0,
    selectionEnd: 0,
    seq: 0,
    id: 5,
  });
  const missing = bridge.posted.find((m) => m.type === "cp-plan-proxy-missing");
  assert.ok(missing, "no field at that path");
  assert.equal(missing.reason, "none");
  assert.equal(missing.id, 5);
  bridge.hear({
    type: "cp-plan-proxy-end",
    value: "Ada",
    selectionStart: 3,
    selectionEnd: 3,
    seq: 2,
    id: 6,
    commit: true,
  });
  const ended = bridge.posted.find((m) => m.type === "cp-plan-proxy-sync");
  assert.ok(ended, "an end with no proxy is still answered");
  assert.equal(ended.ended, true);
  assert.equal(ended.id, 6);
});

test("a page's scripts may add to it as it opens, unless they plainly only wait for the person (#33435)", () => {
  const starts = (script, more = "") =>
    isScriptRenderedHtml(`<body${more}><h1>Shop</h1>${script}</body>`)
      .runsAtStart;
  const click = `document.addEventListener("click",function(e){if(e.target.id==="a"){go("}")}},true);`;
  const waits = `<script>${click}</script>`;
  for (const script of [
    waits,
    "<script>window.addEventListener('submit', function (e) { e.preventDefault(); });</script>",
    "<script>function pick(el) { el.hidden = true; }</script>",
    '<script type="application/json">{"a":1}</script>',
    "",
  ])
    assert.equal(starts(script), false, script);
  for (const script of [
    "<script>list.innerHTML = rows()</script>",
    "<script>document.body.classList.add('ready')</script>",
    '<script src="shop.js"></script>',
    '<script type="module">go()</script>',
    "<script>window.addEventListener('load', function () { go(); });</script>",
    `<script>${click}go()</script>`,
    `<script>go();${click}</script>`,
    "<script>document.addEventListener('click', go())</script>",
    `${waits}<script>go()</script>`,
    "<script>go()",
  ])
    assert.equal(starts(script), true, script);
  assert.equal(starts(waits, ' onload="go()"'), true);
  assert.equal(starts(waits, ' onsubmit="return false"'), false);
});
