import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import vm from "node:vm";

import { loadCanvas } from "./helpers/canvas.mjs";

const {
  PLAN_BRIDGE_SCRIPT,
  PLAN_PAGE_MAX_HEIGHT,
  PLAN_PAGE_TOUCH_MAX_HEIGHT,
  PLAN_SCROLLBAR_STYLE,
  PLAN_TEXT_SIZE_STYLE,
  injectPlanBridge,
  parsePlanBridgeMessage,
  planBridgeCspSources,
  planFrameHeight,
  planPinchDrawn,
  CANVAS_LABEL,
  CANVAS_PAD,
  CANVAS_GAP,
  CANVAS_LABEL_BAND,
  CANVAS_PAGE_CLEARANCE,
  INITIAL_CANVAS_VIEW,
  fitScale,
  layoutPages,
  fitView,
  focusView,
  CANVAS_FOCUS_MIN_SCALE,
  mountWindow,
  pageInView,
  pageSizeKey,
  pageStartSize,
  htmlScreenViewport,
  holdPlanPageHtml,
  pageHtmlScreenViewport,
  viewportLabel,
  visibleContent,
  panBy,
  resolveView,
  sameView,
  scrollForView,
  scrollLayout,
  scrollMax,
  viewAtScroll,
  zoomScroll,
  zoomStep,
  zoomTo,
} = await loadCanvas();
const { htmlScreenViewport: nodeScreenViewport } =
  await import("../src/canvas/screen-viewport.mjs");

/**
 * The plan canvas (#10088) before any of it becomes layout: the bridge the
 * page is served with, what the host accepts from it, and the zoom and pan
 * arithmetic. The DOM half is CodePress's
 * `packages/ui/e2e/orchestrator-plan-canvas.spec.ts`.
 */

const count = (text, part) => text.split(part).length - 1;

const BRIDGE_TAG = `<script data-codepress-plan-bridge>${PLAN_BRIDGE_SCRIPT}</script>`;
const STYLE_TAG = `<style data-codepress-plan-scrollbar>${PLAN_SCROLLBAR_STYLE}${PLAN_TEXT_SIZE_STYLE}</style>`;

/** `served` with the bridge's two tags taken out: the page as it was. */
const withoutBridge = (served) =>
  served.replace(BRIDGE_TAG, "").replace(STYLE_TAG, "");

test("the bridge goes in once, first in the head (or at the start of a fragment), so it listens before the page's own scripts (#14205)", () => {
  const page =
    "<html><head><title>a</title></head><body><p>a</p></BODY></html>";
  const served = injectPlanBridge(page);
  assert.equal(count(served, BRIDGE_TAG), 1);
  assert.ok(served.startsWith(`<html><head>${BRIDGE_TAG}<title>`));
  assert.equal(withoutBridge(served), page);
  // Text that already carries it (the route served it) is left alone.
  assert.equal(injectPlanBridge(served), served);
  // No head: after the root's tag; neither: at the start (after a doctype).
  assert.ok(
    injectPlanBridge("<html lang=en><body>b</body></html>").startsWith(
      `<html lang=en>${STYLE_TAG}${BRIDGE_TAG}<body>`,
    ),
  );
  assert.ok(
    injectPlanBridge("<!doctype html><p>c</p>").startsWith(
      `<!doctype html>${STYLE_TAG}${BRIDGE_TAG}<p>c</p>`,
    ),
  );
  assert.equal(
    injectPlanBridge("<p>v1</p>"),
    `${STYLE_TAG}${BRIDGE_TAG}<p>v1</p>`,
  );
  // ASCII, so the route can inject it into bytes it never decodes; and no
  // end tag of its own, which would end the page's script early.
  assert.match(PLAN_BRIDGE_SCRIPT, /^[\x00-\x7f]*$/);
  assert.doesNotMatch(PLAN_BRIDGE_SCRIPT, /<\/script/i);
  assert.doesNotMatch(PLAN_BRIDGE_SCRIPT, /<!--/);
});

const SCROLLBAR_TAG = "<style data-codepress-plan-scrollbar>";

test("the root's scrollbar style goes in once, in the head, so the page is first laid out without it (#11391)", () => {
  const page =
    "<!doctype html><html><HEAD><title>a</title></HEAD><body><p>a</p></body></html>";
  const served = injectPlanBridge(page);
  assert.equal(count(served, SCROLLBAR_TAG), 1);
  assert.ok(served.indexOf(SCROLLBAR_TAG) > served.indexOf("<title>"));
  assert.ok(served.indexOf(SCROLLBAR_TAG) < served.indexOf("</HEAD>"));
  assert.ok(served.startsWith("<!doctype html>"));
  // Served again (the route's text, drawn with srcdoc): still once.
  assert.equal(count(injectPlanBridge(served), SCROLLBAR_TAG), 1);
  // No head: before the body; neither: after the doctype, never before it.
  const noHead = injectPlanBridge("<!doctype html><body><p>b</p></body>");
  assert.ok(noHead.indexOf(SCROLLBAR_TAG) < noHead.indexOf("<body>"));
  assert.ok(noHead.startsWith("<!doctype html>"));
  const bare = injectPlanBridge("<!DOCTYPE html><p>c</p>");
  assert.ok(bare.startsWith("<!DOCTYPE html>" + SCROLLBAR_TAG));
  assert.ok(bare.includes(`</style>${BRIDGE_TAG}<p>c</p>`));
  const fragment = injectPlanBridge("<p>v1</p>");
  assert.ok(fragment.startsWith(SCROLLBAR_TAG));
  assert.ok(fragment.includes(`</style>${BRIDGE_TAG}<p>v1</p>`));
  assert.match(PLAN_SCROLLBAR_STYLE, /^[\x00-\x7f]*$/);
});

test("the rule that stops iOS enlarging a live page's text comes after the page's own in the head (#33478)", () => {
  const served = injectPlanBridge(
    "<html><head><style>html{-webkit-text-size-adjust:auto!important}</style></head><body>a</body></html>",
  );
  const own = served.indexOf("auto!important");
  // Later in the head, as strong and as specific: it wins.
  assert.ok(served.indexOf(PLAN_TEXT_SIZE_STYLE) > own);
  assert.match(PLAN_TEXT_SIZE_STYLE, /adjust:100%!important/);
});

test("text that only looks like a tag is never where the bridge or the style goes, and the page comes back whole (#14205)", () => {
  const target =
    '<iframe id="t" srcdoc="<html><head></head><body>m</body></html>"></iframe>';
  const pages = [
    // No `</body>` of its own: one inside a srcdoc attribute, one in a string.
    `${target}<script>var tpl = "<html><head></head><body>x</body></html>"; window.ok = 1;</script>`,
    // A `</head>` and a `<body` in a head script's string, in a comment, in
    // a template, in a textarea and in a style.
    `<!doctype html><html><head><script>var a = "</head><body>";</script><!-- </head><body> --><template><body>t</body></template><textarea></head></textarea><style>/* </head> */</style></head><body>${target}</body></html>`,
    // Single-quoted and unquoted attribute values holding tags.
    `<div title='</head><body>' data-x=</body>>hi</div><p>tail</p>`,
    "<p>a</p><!-- <body> -->",
  ];
  for (const page of pages) {
    const served = injectPlanBridge(page);
    assert.equal(count(served, BRIDGE_TAG), 1);
    assert.equal(withoutBridge(served), page);
    assert.equal(injectPlanBridge(served), served);
  }
  // The head's own end is the style's place, not the one in the script.
  const head = injectPlanBridge(pages[1]);
  assert.ok(
    head.indexOf(STYLE_TAG) > head.indexOf("/* </head> */</style>"),
    "after the head's last child",
  );
  assert.ok(head.indexOf(STYLE_TAG) < head.indexOf("<body>" + target));
  // A page with no real tag at all: both at the start.
  const fragment = injectPlanBridge(pages[0]);
  assert.ok(fragment.startsWith(STYLE_TAG + BRIDGE_TAG + "<iframe"));
});

const metaCsp = (content, attrs = 'http-equiv="Content-Security-Policy"') =>
  `<meta ${attrs} content="${content}">`;

/** The policy in the first CSP meta of the served page. */
function servedPolicy(page) {
  const found =
    /http-equiv=["']?content-security-policy["']?\s+content="([^"]*)"/i.exec(
      injectPlanBridge(page),
    );
  assert.ok(found, "a CSP meta is still there");
  return found[1];
}

const HASH = /'sha256-[A-Za-z0-9+/]{43}='/g;

test("the page's own Content-Security-Policy gets the bridge's and the style's hashes, and keeps everything else (#14205)", () => {
  const sources = planBridgeCspSources();
  // The hashes are those of the exact text injected, whatever it says.
  assert.equal(
    sources.script,
    `'sha256-${createHash("sha256").update(PLAN_BRIDGE_SCRIPT).digest("base64")}'`,
  );
  assert.equal(
    sources.style,
    `'sha256-${createHash("sha256")
      .update(PLAN_SCROLLBAR_STYLE + PLAN_TEXT_SIZE_STYLE)
      .digest("base64")}'`,
  );

  // default-src 'none' is copied for the script, minus its 'none'; the
  // page's inline styles stay allowed, which a hash would end.
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("default-src 'none'; style-src 'unsafe-inline'")}</head>`,
    ),
    `default-src 'none'; style-src 'unsafe-inline'; script-src ${sources.script}`,
  );
  // script-src 'self': the hash joins it; the rest is kept as it was.
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("script-src 'self'; img-src data: https://a.test; connect-src 'none'")}</head>`,
    ),
    `script-src 'self' ${sources.script}; img-src data: https://a.test; connect-src 'none'`,
  );
  // A lone 'none' on a directive is replaced by the hash.
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("script-src 'none'; style-src 'none'")}</head>`,
    ),
    `script-src ${sources.script}; style-src ${sources.style}`,
  );
  // With no style-src, default-src is what governs styles: copied.
  assert.equal(
    servedPolicy(`<head>${metaCsp("default-src 'self'")}</head>`),
    `default-src 'self'; script-src 'self' ${sources.script}; style-src 'self' ${sources.style}`,
  );
  // script-src-elem governs script elements first.
  assert.equal(
    servedPolicy(`<head>${metaCsp("script-src-elem 'self'")}</head>`),
    `script-src-elem 'self' ${sources.script}`,
  );
  // 'unsafe-inline' already lets the bridge run; a hash would end it for the
  // page's own scripts, so none is added.
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("script-src 'unsafe-inline' https://a.test")}</head>`,
    ),
    "script-src 'unsafe-inline' https://a.test",
  );
  // No script-src and no default-src: scripts are not restricted.
  assert.equal(
    servedPolicy(`<head>${metaCsp("img-src 'none'")}</head>`),
    "img-src 'none'",
  );
  // Case-insensitive name and value, other quotes, other order, a policy list.
  assert.equal(
    servedPolicy(
      `<head><META HTTP-EQUIV='content-security-policy' content="script-src 'self'"></head>`,
    ),
    `script-src 'self' ${sources.script}`,
  );
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("script-src 'self', style-src 'none'")}</head>`,
    ),
    `script-src 'self' ${sources.script}, style-src ${sources.style}`,
  );
  // Entities in the attribute are read, and the quote the new value is in is
  // the one it is written with.
  assert.equal(
    servedPolicy(`<head>${metaCsp("script-src &#39;self&#39;")}</head>`),
    `script-src 'self' ${sources.script}`,
  );
});

test("every CSP meta of the page is edited; one in a script's string or a comment is not a meta (#14205)", () => {
  const sources = planBridgeCspSources();
  const page = `<head>${metaCsp("script-src 'self'")}<script>var m = '<meta http-equiv="Content-Security-Policy" content="script-src 'self'">';</script><!-- ${metaCsp("script-src 'self'")} -->${metaCsp("script-src 'none'")}</head>`;
  const served = injectPlanBridge(page);
  assert.equal(count(served, sources.script), 2);
  assert.ok(
    served.includes(
      `<script>var m = '<meta http-equiv="Content-Security-Policy" content="script-src 'self'">';</script>`,
    ),
  );
  assert.ok(served.includes(`<!-- ${metaCsp("script-src 'self'")} -->`));
  // Injecting the served page again changes nothing: one bridge, one style,
  // and the hashes once.
  const again = injectPlanBridge(served);
  assert.equal(again, served);
  assert.equal(count(again, BRIDGE_TAG), 1);
  assert.equal(count(again, SCROLLBAR_TAG), 1);
  // Only sha256 sources were added, and they are those of this bridge.
  for (const hash of served.match(HASH) ?? [])
    assert.ok(hash === sources.script || hash === sources.style);
});

test("on any pointer the page root's scrollbar is hidden, and nothing else's (#11391, #30324)", () => {
  assert.equal(
    PLAN_SCROLLBAR_STYLE,
    // Under every pointer: a touch screen's root scrollbar took 8px on the
    // frame's right and bottom, a strip of its paper at the swap (#30324).
    // The root's only, so the page's own scroll areas keep theirs.
    // The body's too: WebKit draws it as the root's (#33435).
    "html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important}" +
      // Never in WebKit, where it would hand the scrollbar to the <iframe>.
      "@supports not selector(::-webkit-scrollbar){" +
      "html{scrollbar-width:none!important}}",
  );
  // It hides the bar only: scrolling stays, so a page the vh guard stopped
  // growing still reaches its end.
  assert.doesNotMatch(PLAN_SCROLLBAR_STYLE, /overflow/);
});

test("sizes are clamped, malformed messages are refused", () => {
  assert.deepEqual(
    parsePlanBridgeMessage({
      type: "cp-plan-size",
      width: 1400.2,
      height: 1e9,
    }),
    { type: "size", width: 1401, height: 40_000 },
  );
  // How wide the page's frame was (#35954): a number above 0, or not said.
  for (const [frameWidth, read] of [
    [756, { frameWidth: 756 }],
    [undefined, {}],
    ["756", {}],
    [Number.NaN, {}],
    [0, {}],
    [-756, {}],
  ])
    assert.deepEqual(
      parsePlanBridgeMessage({
        type: "cp-plan-size",
        width: 756,
        height: 585,
        frameWidth,
      }),
      { type: "size", width: 756, height: 585, ...read },
    );
  assert.equal(PLAN_PAGE_MAX_HEIGHT, 40_000);
  for (const bad of [
    null,
    "cp-plan-size",
    { type: "cp-plan-size", width: "900", height: 10 },
    // A frame not laid out yet: 1px of it would hold a 100dvh page at 1px.
    { type: "cp-plan-size", width: 0, height: 0 },
    { type: "cp-plan-size", width: 390, height: 0 },
    { type: "cp-plan-size", width: -5, height: 10 },
    { type: "cp-plan-size", width: Number.NaN, height: 10 },
    { type: "cp-plan-size", width: 10, height: Number.POSITIVE_INFINITY },
    { type: "cp-plan-wheel", deltaX: 0, deltaY: 1 },
    {
      type: "cp-plan-gesture",
      phase: "spin",
      scale: 1,
      clientX: 0,
      clientY: 0,
    },
    { type: "something-else" },
  ])
    assert.equal(parsePlanBridgeMessage(bad), null, JSON.stringify(bad));
  assert.deepEqual(
    parsePlanBridgeMessage({
      type: "cp-plan-wheel",
      deltaX: 0,
      deltaY: 1e12,
      deltaMode: 7,
      ctrlKey: "yes",
      metaKey: true,
      clientX: 10,
      clientY: -1e9,
    }),
    {
      type: "wheel",
      deltaX: 0,
      deltaY: 10_000,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: true,
      clientX: 10,
      clientY: -100_000,
    },
  );
  assert.deepEqual(
    parsePlanBridgeMessage({
      type: "cp-plan-gesture",
      phase: "change",
      scale: 1e6,
      clientX: 1,
      clientY: 2,
    }),
    { type: "gesture", phase: "change", scale: 100, clientX: 1, clientY: 2 },
  );
});

test("a #cp-page: link's request names a page; anything else is refused (#11401)", () => {
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-focus-page", page: "design" }),
    { type: "focus-page", page: "design" },
  );
  for (const bad of [
    { type: "cp-plan-focus-page" },
    { type: "cp-plan-focus-page", page: "" },
    { type: "cp-plan-focus-page", page: 7 },
    { type: "cp-plan-focus-page", page: { key: "design" } },
    { type: "cp-plan-focus-page", page: "x".repeat(201) },
    // The parsed shape is not the wire's: a page cannot skip the prefix.
    { type: "focus-page", page: "design" },
  ])
    assert.equal(parsePlanBridgeMessage(bad), null, JSON.stringify(bad));
  // The bridge's side (it holds the link's navigation and posts the wire
  // message) is run, with every other link, in the #30681 tests below.
});

const metrics = (over = {}) => ({
  viewWidth: 860,
  viewHeight: 700,
  contentWidth: 1400,
  contentHeight: 3000,
  insetBottom: 96,
  ...over,
});

test("Fit fits the widest row of pages into the width, never above 100%", () => {
  const wide = metrics();
  assert.equal(fitScale(wide), (860 - 2 * CANVAS_PAD) / 1400);
  const fitted = resolveView(INITIAL_CANVAS_VIEW, wide);
  assert.equal(fitted.x, CANVAS_PAD);
  assert.equal(fitted.y, CANVAS_PAD + CANVAS_LABEL);
  // A narrow page stays at 100%, centred.
  const narrow = metrics({ contentWidth: 400 });
  assert.equal(fitScale(narrow), 1);
  assert.equal(resolveView(INITIAL_CANVAS_VIEW, narrow).x, 230);
  // Two pages side by side (48px apart) fit together.
  const two = metrics({ contentWidth: 812 * 2 + 48 });
  assert.ok(Math.abs(fitScale(two) * (812 * 2 + 48) - 812) < 1e-9);
  // Never past the range.
  assert.equal(fitScale(metrics({ contentWidth: 40_000 })), 0.25);
});

test("zoom keeps the content under the pointer, within 25%-200%", () => {
  const m = metrics();
  const point = { x: 300, y: 400 };
  const before = resolveView(INITIAL_CANVAS_VIEW, m);
  const contentAt = (v) => {
    const r = resolveView(v, m);
    return { x: (point.x - r.x) / r.scale, y: (point.y - r.y) / r.scale };
  };
  const zoomed = zoomTo(INITIAL_CANVAS_VIEW, m, 1.5, point);
  assert.equal(zoomed.fit, false);
  assert.equal(resolveView(zoomed, m).scale, 1.5);
  const a = contentAt(INITIAL_CANVAS_VIEW);
  const b = contentAt(zoomed);
  assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6);
  assert.notEqual(resolveView(zoomed, m).x, before.x);
  assert.equal(zoomTo(zoomed, m, 9, point).scale, 2);
  assert.equal(zoomTo(zoomed, m, 0.01, point).scale, 0.25);
  // Fit restores the fitted width.
  const back = fitView(zoomed, m);
  assert.equal(back.fit, true);
  assert.equal(resolveView(back, m).scale, fitScale(m));
  assert.equal(resolveView(back, m).x, CANVAS_PAD);
});

test("pan stops at the content's ends; the composer's inset is room at the end", () => {
  const m = metrics();
  const down = panBy(INITIAL_CANVAS_VIEW, m, 0, -1e6);
  const drawn = resolveView(down, m);
  const scale = fitScale(m);
  assert.equal(drawn.y, 700 - CANVAS_PAD - 96 - 3000 * scale);
  const up = panBy(down, m, 0, 1e6);
  assert.equal(resolveView(up, m).y, CANVAS_PAD + CANVAS_LABEL);
  // At Fit the width already fits: sideways is a no-op.
  assert.equal(
    resolveView(panBy(INITIAL_CANVAS_VIEW, m, -200, 0), m).x,
    CANVAS_PAD,
  );
});

test("a zoom never carries a short page out of view; a pan brings back pages that shrank, never further out", () => {
  const short = metrics({ contentHeight: 300 });
  // Seven steps in around the canvas's centre, as + does.
  let view = INITIAL_CANVAS_VIEW;
  for (let i = 0; i < 7; i += 1)
    view = zoomTo(view, short, zoomStep(resolveView(view, short).scale, 1), {
      x: 430,
      y: 350,
    });
  assert.equal(view.scale, 1.5);
  // Taller than the canvas less its room now? No: 450px fits in 700 - 168.
  assert.ok(view.y >= CANVAS_PAD + CANVAS_LABEL);
  assert.ok(view.y + 300 * 1.5 <= 700 - CANVAS_PAD - 96);
  // The page shrank under a view left far down it: a pan only moves back.
  const stranded = { ...view, y: -2000 };
  assert.equal(panBy(stranded, short, 0, -50).y, -2000);
  assert.equal(panBy(stranded, short, 0, 1e6).y, 700 - CANVAS_PAD - 96 - 450);
});

test("a row too wide to fit even at 25% still pans sideways at Fit, to its right edge", () => {
  // 4000px in an 860px canvas: Fit stops at 25%, a 1000px row in 812px.
  const m = metrics({ contentWidth: 4000 });
  assert.equal(fitScale(m), 0.25);
  const start = resolveView(INITIAL_CANVAS_VIEW, m);
  assert.equal(start.x, CANVAS_PAD);
  const right = panBy(INITIAL_CANVAS_VIEW, m, -1e6, 0);
  assert.equal(right.fit, true);
  const drawn = resolveView(right, m);
  assert.equal(drawn.scale, 0.25);
  // The row's right edge sits at the canvas's right, less its room.
  assert.equal(drawn.x + 4000 * 0.25, 860 - CANVAS_PAD);
  // And back to its left end.
  assert.equal(resolveView(panBy(right, m, 1e6, 0), m).x, CANVAS_PAD);
  // Fit again starts at the left end.
  assert.equal(resolveView(fitView(right, m), m).x, CANVAS_PAD);
  // A row that fits stays centred whatever x was left.
  const narrow = metrics({ contentWidth: 400 });
  assert.equal(resolveView({ ...right, fit: true }, narrow).x, 230);
});

// ── Several pages (#10110) ──────────────────────────────────────────────────

test("pages with no placement lie side by side in publish order, 48px apart", () => {
  const layout = layoutPages([
    { width: 900, height: 2000 },
    { width: 1400, height: 600, placement: null },
    { width: 500, height: 300 },
  ]);
  assert.equal(CANVAS_GAP, 48);
  assert.deepEqual(layout.positions, [
    { x: 0, y: 0 },
    { x: 948, y: 0 },
    { x: 948 + 1400 + 48, y: 0 },
  ]);
  assert.equal(layout.width, 948 + 1400 + 48 + 500);
  assert.equal(layout.height, 2000);
  // One page is the page itself, at the origin: as before #10110.
  assert.deepEqual(layoutPages([{ width: 836, height: 700 }]), {
    positions: [{ x: 0, y: 0 }],
    width: 836,
    height: 700,
    origin: { x: 0, y: 0 },
  });
  assert.deepEqual(layoutPages([]), {
    positions: [],
    width: 0,
    height: 0,
    origin: { x: 0, y: 0 },
  });
});

test("a placed page sits at its placement; the next unplaced one follows it", () => {
  const layout = layoutPages([
    { width: 900, height: 2000 },
    { width: 1000, height: 800, placement: { x: 1600, y: 0 } },
    { width: 400, height: 400 },
    { width: 700, height: 500, placement: { x: 0, y: 2300 } },
  ]);
  assert.deepEqual(layout.positions, [
    { x: 0, y: 0 },
    { x: 1600, y: 0 },
    { x: 2648, y: 0 },
    { x: 0, y: 2300 },
  ]);
  // The bounding box of all of them.
  assert.equal(layout.width, 3048);
  assert.equal(layout.height, 2800);
});

/** Whether any two pages' boxes (frame plus its label band above) come
 *  closer than `CANVAS_GAP`. */
function boxesMeet(pages, positions) {
  const boxes = pages.map((page, index) => ({
    left: positions[index].x,
    right: positions[index].x + page.width,
    top: positions[index].y - CANVAS_LABEL_BAND,
    bottom: positions[index].y + page.height,
  }));
  return boxes.some((a, i) =>
    boxes.some(
      (b, j) =>
        j > i &&
        a.left < b.right + CANVAS_GAP &&
        b.left < a.right + CANVAS_GAP &&
        a.top < b.bottom + CANVAS_GAP &&
        b.top < a.bottom + CANVAS_GAP,
    ),
  );
}

test("a label band is the label's height at the smallest zoom, and a page that would overlap moves down", () => {
  assert.equal(CANVAS_LABEL_BAND, 96);
  assert.equal(CANVAS_PAGE_CLEARANCE, CANVAS_GAP + CANVAS_LABEL_BAND);
  // The reported arrangement: a 1280-wide page placed over a row of phones.
  const pages = [
    { width: 390, height: 844 },
    { width: 390, height: 844 },
    { width: 390, height: 844 },
    { width: 1280, height: 800, placement: { x: 0, y: 0 } },
  ];
  const layout = layoutPages(pages);
  assert.deepEqual(layout.positions.slice(0, 3), [
    { x: 0, y: 0 },
    { x: 390 + CANVAS_GAP, y: 0 },
    { x: 2 * (390 + CANVAS_GAP), y: 0 },
  ]);
  // The fourth keeps its x and sits below the row, its label clear of it.
  assert.deepEqual(layout.positions[3], {
    x: 0,
    y: 844 + CANVAS_PAGE_CLEARANCE,
  });
  assert.equal(layout.height, 844 + CANVAS_PAGE_CLEARANCE + 800);
  assert.equal(boxesMeet(pages, layout.positions), false);
  // The label of the moved page, ~24 screen px counter-scaled, ends short of
  // the page above at the smallest zoom.
  const labelTop = layout.positions[3].y - CANVAS_LABEL / 0.25;
  assert.ok(labelTop >= 844 + CANVAS_GAP);
});

test("pages that do not collide are left exactly where they chain", () => {
  const layout = layoutPages([
    { width: 390, height: 844 },
    { width: 1280, height: 300 },
  ]);
  assert.deepEqual(layout.positions, [
    { x: 0, y: 0 },
    { x: 390 + CANVAS_GAP, y: 0 },
  ]);
  // A placed page clear of the others (a row below, and beside) stays put.
  const clear = layoutPages([
    { width: 400, height: 400 },
    {
      width: 400,
      height: 400,
      placement: { x: 0, y: 400 + CANVAS_PAGE_CLEARANCE },
    },
    { width: 400, height: 400, placement: { x: 400 + CANVAS_GAP, y: 0 } },
  ]);
  assert.deepEqual(clear.positions, [
    { x: 0, y: 0 },
    { x: 0, y: 400 + CANVAS_PAGE_CLEARANCE },
    { x: 400 + CANVAS_GAP, y: 0 },
  ]);
});

test("earlier pages never move; a later page placed over one is the one that moves, and others chain after its resolved box", () => {
  const pages = [
    { width: 900, height: 600, placement: { x: 100, y: 100 } },
    { width: 900, height: 600, placement: { x: 200, y: 150 } },
    { width: 300, height: 300 },
    { width: 500, height: 500, placement: { x: 150, y: 120 } },
  ];
  const layout = layoutPages(pages);
  const first = { x: 0, y: 0 };
  assert.deepEqual(layout.positions[0], first);
  // The second moves down below the first, x as asked.
  assert.deepEqual(layout.positions[1], {
    x: 100,
    y: 600 + CANVAS_PAGE_CLEARANCE,
  });
  // The third follows the second's resolved box.
  assert.deepEqual(layout.positions[2], {
    x: 100 + 900 + CANVAS_GAP,
    y: 600 + CANVAS_PAGE_CLEARANCE,
  });
  // The fourth meets both and goes below the lowest.
  assert.deepEqual(layout.positions[3], {
    x: 50,
    y: 600 + CANVAS_PAGE_CLEARANCE + 600 + CANVAS_PAGE_CLEARANCE,
  });
  assert.equal(boxesMeet(pages, layout.positions), false);
  // Re-laying out the earlier pages alone gives them the same positions.
  assert.deepEqual(layoutPages(pages.slice(0, 1)).positions[0], first);
});

test("a page that grows pushes the page below it further down", () => {
  const sizes = (height) => [
    { width: 600, height },
    { width: 600, height: 400, placement: { x: 0, y: 700 } },
  ];
  assert.equal(layoutPages(sizes(300)).positions[1].y, 700);
  const grown = layoutPages(sizes(1000));
  assert.equal(grown.positions[1].y, 1000 + CANVAS_PAGE_CLEARANCE);
  assert.equal(boxesMeet(sizes(1000), grown.positions), false);
});

test("a placement that is not a number is drawn at 0, not NaN", () => {
  const odd = layoutPages([
    { width: 10, height: 10, placement: { x: Number.NaN, y: 5 } },
  ]);
  assert.deepEqual(odd.positions, [{ x: 0, y: 0 }]);
});

test("Fit fits the pages' bounding box, and a box too wide at 25% still pans", () => {
  const two = layoutPages([
    { width: 836, height: 3000 },
    { width: 1000, height: 800, placement: { x: 1600, y: 0 } },
  ]);
  const metrics = {
    viewWidth: 860,
    viewHeight: 800,
    contentWidth: two.width,
    contentHeight: two.height,
    insetBottom: 0,
  };
  const scale = fitScale(metrics);
  assert.equal(scale, (860 - 2 * CANVAS_PAD) / 2600);
  const fitted = resolveView(INITIAL_CANVAS_VIEW, metrics);
  // Both pages in view: the box's right end within the canvas's room.
  assert.ok(fitted.x + two.width * scale <= 860 - CANVAS_PAD + 1e-9);
  assert.ok(fitted.x >= CANVAS_PAD - 1e-9);

  const row = layoutPages(
    Array.from({ length: 8 }, () => ({ width: 1400, height: 900 })),
  );
  const wide = { ...metrics, contentWidth: row.width, contentHeight: 900 };
  assert.equal(fitScale(wide), 0.25);
  const panned = panBy(INITIAL_CANVAS_VIEW, wide, -800, 0);
  assert.equal(resolveView(panned, wide).x, CANVAS_PAD - 800);
});

// ── Touch screens (#10356): the canvas scrolls natively ─────────────────────

/** A phone: a 390px-wide canvas, one 342px page 6000px tall. */
const phone = (over = {}) => ({
  viewWidth: 390,
  viewHeight: 700,
  contentWidth: 342,
  contentHeight: 6000,
  insetBottom: 96,
  ...over,
});

test("touch: the scroll extents are the scaled pages plus their room, never more", () => {
  const m = phone();
  const layout = scrollLayout(m, 1);
  assert.equal(
    layout.height,
    6000 + 2 * CANVAS_PAD + CANVAS_LABEL + 96,
    "the end: the last page, its room, and the composer's cover",
  );
  assert.equal(scrollMax(m, 1).top, layout.height - 700);
  // Scrolled to the end, the last page's bottom is drawn its room (and the
  // composer) above the canvas's end, not further.
  const atEnd = viewAtScroll(INITIAL_CANVAS_VIEW, m, scrollMax(m, 1));
  const bottom = atEnd.y + 6000;
  assert.equal(700 - bottom, CANVAS_PAD + 96);
  // Zoomed out, the extents shrink with the pages.
  assert.equal(
    scrollLayout(m, 0.5).height,
    Math.ceil(3000 + 2 * CANVAS_PAD + CANVAS_LABEL + 96),
  );
  // Pages shorter than the canvas: no scroll at all.
  assert.equal(scrollMax(phone({ contentHeight: 200 }), 1).top, 0);
});

test("touch: nothing scrolls sideways while the scaled pages fit the canvas", () => {
  // At Fit on a phone: a 342px page, and a 1400px page at 25% (350px, wider
  // than the room inside the padding but not than the screen).
  for (const m of [phone(), phone({ contentWidth: 1400 })]) {
    const scale = resolveView(INITIAL_CANVAS_VIEW, m).scale;
    const layout = scrollLayout(m, scale);
    assert.equal(layout.fitsWidth, true);
    assert.ok(layout.width <= m.viewWidth, `${layout.width} <= ${m.viewWidth}`);
    assert.equal(scrollMax(m, scale).left, 0);
    // Centred, within the canvas.
    assert.ok(layout.left >= 0);
    assert.ok(layout.left + m.contentWidth * scale <= m.viewWidth + 1e-9);
  }
  // Exactly as wide as the screen is still no sideways scroll.
  assert.equal(scrollMax(phone({ contentWidth: 390 }), 1).left, 0);
});

test("touch: once zoomed wider than the screen, it scrolls sideways by the pages plus their room", () => {
  const m = phone({ contentWidth: 1354 });
  const fit = resolveView(INITIAL_CANVAS_VIEW, m).scale;
  assert.equal(scrollMax(m, fit).left, 0, "two pages in a row fit at Fit");
  const layout = scrollLayout(m, 0.5);
  assert.equal(layout.fitsWidth, false);
  assert.equal(layout.left, CANVAS_PAD);
  assert.equal(layout.width, Math.ceil(1354 * 0.5 + 2 * CANVAS_PAD));
  assert.equal(scrollMax(m, 0.5).left, layout.width - 390);
  // Scrolled to the right end, the pages' right edge is its room from the
  // canvas's edge.
  const atEnd = viewAtScroll(
    { fit: false, scale: 0.5, x: 0, y: 0 },
    m,
    scrollMax(m, 0.5),
  );
  assert.ok(Math.abs(390 - (atEnd.x + 1354 * 0.5) - CANVAS_PAD) <= 1);
});

test("touch: a view and its scroll convert both ways, within the extents", () => {
  const m = phone();
  const view = { fit: false, scale: 1, x: 24, y: -1200 };
  const scroll = scrollForView(resolveView(view, m), m);
  assert.deepEqual(scroll, { left: 0, top: CANVAS_PAD + CANVAS_LABEL + 1200 });
  const back = viewAtScroll(view, m, scroll);
  assert.equal(back.y, view.y);
  // Past the end clamps to the end; above the top, to the top.
  assert.equal(
    scrollForView({ scale: 1, x: 24, y: -1e6 }, m).top,
    scrollMax(m, 1).top,
  );
  assert.equal(scrollForView({ scale: 1, x: 24, y: 1e6 }, m).top, 0);
});

test("touch: + while scrolled halfway down keeps the content at the canvas's centre", () => {
  const m = phone();
  const half = { left: 0, top: Math.round(scrollMax(m, 1).top / 2) };
  const view = viewAtScroll({ ...INITIAL_CANVAS_VIEW }, m, half);
  const centre = { x: m.viewWidth / 2, y: m.viewHeight / 2 };
  const drawnBefore = resolveView(view, m);
  // The content point under the centre before.
  const contentY = (centre.y - drawnBefore.y) / drawnBefore.scale;
  const next = zoomStep(drawnBefore.scale, 1);
  const zoomed = zoomScroll(view, m, half, next, centre);
  assert.equal(resolveView(zoomed.view, m).scale, next);
  // Drawn from the new scroll, the same content point is at the centre.
  const layout = scrollLayout(m, next);
  const y = contentY * next + layout.top - zoomed.scroll.top;
  assert.ok(
    Math.abs(y - centre.y) <= 0.1 * m.viewHeight,
    `${y} near ${centre.y}`,
  );
  assert.ok(Math.abs(y - centre.y) <= 1, "and in fact within a pixel");
  // Sideways, now wider than the screen: the centre holds there too.
  const contentX = (centre.x - drawnBefore.x) / drawnBefore.scale;
  const x = contentX * next + layout.left - zoomed.scroll.left;
  assert.ok(Math.abs(x - centre.x) <= 1, `${x} near ${centre.x}`);
});

test("touch: a zoom near the end never scrolls past the extents", () => {
  const m = phone();
  const end = scrollMax(m, 1);
  const view = viewAtScroll({ ...INITIAL_CANVAS_VIEW }, m, end);
  const out = zoomScroll(view, m, end, 0.5, { x: 195, y: 350 });
  const max = scrollMax(m, 0.5);
  assert.ok(out.scroll.top <= max.top && out.scroll.top >= 0);
  assert.ok(out.scroll.left <= max.left && out.scroll.left >= 0);
});

// ── Light and stable on phones (#11220) ─────────────────────────────────────

test("coarse pointer: a 30,000px page's frame is capped at 8,000px; a fine pointer keeps 30,000px", () => {
  assert.equal(PLAN_PAGE_TOUCH_MAX_HEIGHT, 8_000);
  assert.equal(planFrameHeight(30_000, true), 8_000);
  // Negative: the desktop keeps the bridge's own cap.
  assert.equal(planFrameHeight(30_000, false), 30_000);
  assert.equal(planFrameHeight(50_000, false), PLAN_PAGE_MAX_HEIGHT);
  // A page shorter than the cap is its own height, and the cap is a knob.
  assert.equal(planFrameHeight(1_200, true), 1_200);
  assert.equal(planFrameHeight(30_000, true, 500), 500);
});

/** Twelve 2,400px pages in a column, 48px apart, at a 390x844 phone. */
const PHONE = {
  viewWidth: 390,
  viewHeight: 844,
  contentWidth: 342,
  contentHeight: 12 * 2_400 + 11 * CANVAS_GAP,
  insetBottom: 0,
};
const column = Array.from({ length: 12 }, (_, index) => ({
  x: 0,
  y: index * (2_400 + CANVAS_GAP),
  width: 342,
  height: 2_400,
}));
const mounted = (flags) => flags.flatMap((on, index) => (on ? [index] : []));

test("the mount window: pages within one viewport of the view keep their frames", () => {
  // At the top (the view's own room above the pages): the first page and
  // the next, which starts within a viewport of the bottom edge.
  const top = visibleContent({ x: CANVAS_PAD, y: 48 }, 1, PHONE);
  assert.deepEqual(top, { x: -CANVAS_PAD, y: -48, width: 390, height: 844 });
  assert.deepEqual(mounted(mountWindow(column, top)), [0]);
  // Just into the fourth page: it, and the third, whose end is within 844px
  // of the view's top; the fifth starts further than that below.
  const fourth = visibleContent(
    { x: CANVAS_PAD, y: -(3 * 2_448 + 200) },
    1,
    PHONE,
  );
  assert.deepEqual(mounted(mountWindow(column, fourth)), [2, 3]);
  const seam = visibleContent(
    { x: CANVAS_PAD, y: -(4 * 2_448 - 400) },
    1,
    PHONE,
  );
  assert.deepEqual(mounted(mountWindow(column, seam)), [3, 4]);
  // Far down: the last page mounts, and the first is long gone.
  const last = visibleContent({ x: CANVAS_PAD, y: -11 * 2_448 }, 1, PHONE);
  assert.deepEqual(mounted(mountWindow(column, last)), [10, 11]);
  // A box exactly one viewport past the view's edge still counts.
  const edge = [{ x: 0, y: 844 * 2, width: 10, height: 10 }];
  assert.deepEqual(mountWindow(edge, { x: 0, y: 0, width: 390, height: 844 }), [
    true,
  ]);
  assert.deepEqual(
    mountWindow(edge, { x: 0, y: -1, width: 390, height: 844 }),
    [false],
  );
});

test("the mount window widens with the zoom: at 25% a phone keeps more pages near", () => {
  const zoomedOut = visibleContent({ x: CANVAS_PAD, y: 48 }, 0.25, PHONE);
  assert.deepEqual(zoomedOut, {
    x: -CANVAS_PAD * 4,
    y: -48 * 4,
    width: 390 * 4,
    height: 844 * 4,
  });
  // 3,376px of content in view, and as much again below it.
  assert.deepEqual(mounted(mountWindow(column, zoomedOut)), [0, 1, 2]);
  // Sideways too: a row of pages off to the right mounts only near ones.
  const row = Array.from({ length: 6 }, (_, index) => ({
    x: index * 1_000,
    y: 0,
    width: 900,
    height: 600,
  }));
  assert.deepEqual(
    mounted(mountWindow(row, { x: 0, y: 0, width: 900, height: 600 })),
    [0, 1],
  );
});

test("the page in view is the one with the most of its box showing, else -1", () => {
  const seam = { x: 0, y: 2_448 - 300, width: 390, height: 844 };
  // 300px of the first page, 496px of the second.
  assert.equal(pageInView(column, seam), 1);
  assert.equal(
    pageInView(column, { x: 0, y: 2_448 - 600, width: 390, height: 844 }),
    0,
  );
  assert.equal(
    pageInView(column, { x: 5_000, y: 0, width: 390, height: 844 }),
    -1,
  );
  assert.equal(pageInView([], seam), -1);
});

test("a declared viewport (#11392) is a page's start size, and its label", () => {
  // Without one, the canvas's base width and the fill height, as before.
  assert.deepEqual(pageStartSize(null, 812, 640), { width: 812, height: 640 });
  assert.deepEqual(pageStartSize(undefined, 812, 640), {
    width: 812,
    height: 640,
  });
  // Its width, never the column's; its height, or its screen's (#36159).
  assert.deepEqual(pageStartSize({ width: 390, height: 844 }, 812, 640), {
    width: 390,
    height: 844,
  });
  for (const [viewport, height] of [
    [{ width: 1280 }, 800],
    [{ width: 1280, height: null }, 800],
    [{ width: 1024 }, 800],
    [{ width: 1440 }, 900],
    [{ width: 640 }, 800],
    [{ width: 639 }, 844],
    [{ width: 390 }, 844],
  ])
    for (const fill of [240, 3312])
      assert.deepEqual(pageStartSize(viewport, 812, fill), {
        width: viewport.width,
        height,
      });
  // The layout puts the declared sizes in a row, and Fit fits their width.
  const layout = layoutPages([
    { width: 812, height: 640, placement: null },
    {
      ...pageStartSize({ width: 390, height: 844 }, 812, 640),
      placement: null,
    },
    { ...pageStartSize({ width: 1280 }, 812, 640), placement: null },
  ]);
  assert.deepEqual(layout.positions, [
    { x: 0, y: 0 },
    { x: 812 + CANVAS_GAP, y: 0 },
    { x: 812 + 390 + 2 * CANVAS_GAP, y: 0 },
  ]);
  assert.equal(layout.width, 812 + 390 + 1280 + 2 * CANVAS_GAP);
  assert.equal(layout.height, 844);
  assert.equal(viewportLabel({ width: 390, height: 844 }), "390 × 844");
  assert.equal(viewportLabel({ width: 1280 }), "1280 wide");
  assert.equal(viewportLabel({ width: 1280, height: null }), "1280 wide");
});

test("a page's size is kept under its declared viewport (#11392), so a cleared one starts afresh", () => {
  assert.equal(pageSizeKey("desktop", null), "desktop");
  assert.equal(pageSizeKey("desktop", undefined), "desktop");
  assert.equal(pageSizeKey("desktop", { width: 1280 }), "desktop@1280x");
  assert.equal(
    pageSizeKey("phone", { width: 390, height: 844 }),
    "phone@390x844",
  );
  assert.notEqual(
    pageSizeKey("phone", { width: 390, height: 844 }),
    pageSizeKey("phone", { width: 390 }),
  );
});

test("a composed page says on its root which screen it was drawn for (#36159), also once its text is let go", () => {
  const page = (attrs, body = "") =>
    `<!doctype html>\n<html lang="en"${attrs}><head></head><body>${body}</body></html>`;
  for (const [html, viewport] of [
    [page(' data-kit-id="route:chat@1280"'), { width: 1280 }],
    [page(" data-kit-id='route:chat@390'"), { width: 390 }],
    [page(' data-kit-viewport="1280x800"'), { width: 1280, height: 800 }],
    [
      page(' data-kit-id="route:chat@390" data-kit-viewport="1440"'),
      { width: 1440 },
    ],
    // What no screen is, is passed over.
    [
      page(' data-kit-viewport="9x9" data-kit-id="route:chat@390"'),
      { width: 390 },
    ],
    [page(' data-kit-id="route:chat@99999"'), null],
    [page(' data-kit-id="button--primary"'), null],
    // A `>` or another attribute's name inside a value is only text.
    [page(' title="a > b" data-kit-id="route:chat@1280"'), { width: 1280 }],
    [page(` title="data-kit-id='route:chat@1280'"`), null],
    // A figure, or a page in a frame, is not the page's own root.
    [page("", '<cp-page-html data-kit-id="route:chat@1280">'), null],
    [`<iframe srcdoc="<html data-kit-id='a@1280'>"></iframe>`, null],
    [`<!-- <html data-kit-id="a@1280"> -->${page("")}`, null],
    [page(""), null],
    ["", null],
  ]) {
    assert.deepEqual(htmlScreenViewport(html), viewport, html);
    assert.deepEqual(nodeScreenViewport(html), viewport, `CLI: ${html}`);
    assert.deepEqual(pageHtmlScreenViewport(html), viewport);
    const held = holdPlanPageHtml(html);
    held.release();
    assert.equal(held.read(), null);
    assert.deepEqual(pageHtmlScreenViewport(held), viewport);
  }
  // No text to tell by is not the same as a page that says nothing.
  assert.equal(pageHtmlScreenViewport(undefined), undefined);
  assert.equal(
    pageHtmlScreenViewport({ key: "0:0", read: () => null }),
    undefined,
  );
});

// ── Focusing a page (#11401) ───────────────────────────────────────────────

/** Where `box` is drawn on screen under `view`. */
const onScreen = (box, view) => ({
  left: view.x + box.x * view.scale,
  top: view.y + box.y * view.scale,
  right: view.x + (box.x + box.width) * view.scale,
  bottom: view.y + (box.y + box.height) * view.scale,
});

test("focusing a page shows it whole, centred in the room, never above 100%", () => {
  // Three 1,400 x 900 pages in a row, in an 860 x 700 canvas with a composer.
  const m = metrics({ contentWidth: 3 * 1400 + 2 * 48, contentHeight: 900 });
  const second = { x: 1448, y: 0, width: 1400, height: 900 };
  const view = focusView(second, m);
  const roomWidth = 860 - 2 * CANVAS_PAD;
  const roomHeight = 700 - (CANVAS_PAD + CANVAS_LABEL) - (CANVAS_PAD + 96);
  assert.equal(view.fit, false);
  assert.equal(view.scale, Math.min(roomWidth / 1400, roomHeight / 900));
  const drawn = onScreen(second, view);
  assert.ok(
    drawn.left >= CANVAS_PAD - 1e-9 && drawn.right <= 860 - CANVAS_PAD + 1e-9,
  );
  assert.ok(drawn.top >= CANVAS_PAD + CANVAS_LABEL - 1e-9);
  // Clear of the composer's inset at the end.
  assert.ok(drawn.bottom <= 700 - CANVAS_PAD - 96 + 1e-9);
  // Centred across the room's width (the height bound it here).
  assert.ok(
    Math.abs(drawn.left - CANVAS_PAD - (860 - CANVAS_PAD - drawn.right)) < 1e-6,
  );
  // A small page is drawn at 100%, never larger.
  const small = focusView({ x: 1448, y: 0, width: 300, height: 200 }, m);
  assert.equal(small.scale, 1);
});

test("a page too tall to show whole at the least useful scale fits its width, from its top", () => {
  const m = metrics({ contentWidth: 2 * 800 + 48, contentHeight: 6000 });
  const tall = { x: 848, y: 0, width: 800, height: 6000 };
  const view = focusView(tall, m);
  assert.ok((700 - 48 - 120) / 6000 < CANVAS_FOCUS_MIN_SCALE);
  assert.equal(view.scale, Math.min(1, (860 - 2 * CANVAS_PAD) / 800));
  const drawn = onScreen(tall, view);
  assert.equal(drawn.top, CANVAS_PAD + CANVAS_LABEL);
  assert.ok(drawn.left >= CANVAS_PAD - 1e-9);
  assert.ok(drawn.right <= 860 - CANVAS_PAD + 1e-9);
  // A page just short enough to show whole at that scale is shown whole.
  const roomHeight = 700 - 48 - 120;
  const fits = focusView(
    { x: 0, y: 0, width: 800, height: roomHeight / CANVAS_FOCUS_MIN_SCALE },
    m,
  );
  assert.equal(fits.scale, CANVAS_FOCUS_MIN_SCALE);
});

test("a focused view stays within the pan's range, so the next pan never jumps", () => {
  // The first of two pages: centring it alone would leave the content's
  // start past its room, so it is drawn from the room's edge instead.
  const m = metrics({ contentWidth: 2 * 600 + 48, contentHeight: 400 });
  const first = { x: 0, y: 0, width: 600, height: 400 };
  const view = focusView(first, m);
  assert.equal(view.scale, 1);
  assert.deepEqual(panBy(view, m, 0, 0), view);
  const drawn = onScreen(first, view);
  assert.ok(drawn.left >= CANVAS_PAD - 1e-9);
  assert.ok(drawn.right <= 860 - CANVAS_PAD + 1e-9);
});

test("touch: a focused view is one the scroll can draw, so taking the scroll back in keeps it", () => {
  // Short enough that centring it would draw it below where the scroll can
  // put it: the content is shorter than the canvas, so it scrolls nowhere.
  const m = phone({ contentWidth: 3 * 390 + 2 * 48, contentHeight: 600 });
  const box = { x: 438, y: 0, width: 390, height: 600 };
  const centred = focusView(box, m);
  assert.ok(
    !sameView(
      viewAtScroll(centred, m, scrollForView(resolveView(centred, m), m)),
      centred,
    ),
  );
  const view = focusView(box, m, true);
  const back = viewAtScroll(view, m, scrollForView(resolveView(view, m), m));
  assert.ok(sameView(back, view));
  const drawn = onScreen(box, view);
  assert.ok(drawn.left >= 0 && drawn.right <= m.viewWidth + 1e-9);
});

test("sameView holds to within a pixel, and never across Fit or a new scale", () => {
  const view = { fit: false, scale: 0.5, x: 10, y: 20 };
  assert.ok(sameView(view, { ...view, x: 10.8, y: 19.2 }));
  assert.ok(!sameView(view, { ...view, x: 12 }));
  assert.ok(!sameView(view, { ...view, scale: 0.51 }));
  assert.ok(!sameView(view, { ...view, fit: true }));
});

/**
 * #11912: the bridge script run in a stand-in page, with the listeners it
 * adds and the messages it posts.
 */
function runBridge({
  coarse = true,
  frames = [],
  script = null,
  nested = false,
  root = null,
  body = null,
  later = null,
  ids = {},
  names = {},
  figures = [],
} = {}) {
  let listeners = {};
  const clock = { t: 1_000_000 };
  const written = [];
  class MutationObserver {
    observe() {}
    disconnect() {}
  }
  const registered = [];
  const posted = [];
  // Each document says as it starts that nobody changed it yet (#33435).
  const started = [];
  const timers = [];
  const parent = {
    // Copied out of the script's realm, as a real post is.
    postMessage: (message) =>
      (message.type === "cp-plan-changed" && message.changed === false
        ? started
        : posted
      ).push(JSON.parse(JSON.stringify(message))),
  };
  // The listeners added for the capture phase, for a click run in order.
  const capturing = new WeakSet();
  const window = {
    parent,
    // As a real window: the same function twice is added once.
    addEventListener: (name, listener, options) => {
      const list = (listeners[name] ??= []);
      if (!list.includes(listener)) list.push(listener);
      if (options === true || options?.capture) capturing.add(listener);
      registered.push({ name, options });
    },
    removeEventListener: (name, listener) => {
      const list = listeners[name] ?? [];
      if (list.includes(listener)) list.splice(list.indexOf(listener), 1);
    },
    MutationObserver,
    dispatchEvent: (event) => {
      for (const listener of listeners[event.type] ?? []) listener(event);
    },
    innerHeight: 600,
    ...(later
      ? { requestAnimationFrame: (act) => later.push({ act, ms: 16 }) }
      : {}),
    matchMedia: (query) => ({
      matches: query === "(pointer: coarse)" && coarse,
    }),
  };
  const document = {
    documentElement: root ?? (script ? {} : null),
    scrollingElement: root,
    body,
    currentScript: script
      ? {
          textContent: script,
          hasAttribute: (name) =>
            nested && name === "data-codepress-plan-nested",
        }
      : null,
    // The page's elements by id and by name, for its #anchors.
    getElementById: (id) => ids[id] ?? null,
    getElementsByName: (name) => names[name] ?? [],
    // The page's iframes: all of them, and those with a srcdoc.
    getElementsByTagName: () => frames,
    querySelectorAll: (selector) =>
      selector === "[data-kit-figure-page]"
        ? figures
        : frames.filter((f) => f.getAttribute("srcdoc") !== null),
    addEventListener: () => {},
    readyState: "loading",
    write: (text) => written.push(text),
    // What `document.open()` does to a page's listeners (#14205).
    open: () => {
      listeners = {};
    },
  };
  vm.runInNewContext(PLAN_BRIDGE_SCRIPT, {
    window,
    document,
    setTimeout: later ? (act, ms = 0) => later.push({ act, ms }) : () => 0,
    clearTimeout: () => {},
    setInterval: (tick) => timers.push(tick),
    MutationObserver,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    Date: { now: () => clock.t },
    Math,
    getComputedStyle: (el) => el.style ?? {},
  });
  const dispatch = (name, event) => {
    for (const listener of listeners[name] ?? []) listener(event);
  };
  /** The window's listeners for one phase of `name`, as they are when the
   *  phase starts (one added during dispatch joins a later phase). */
  const dispatchPhase = (name, event, phase) => {
    const now = (listeners[name] ?? []).filter(
      (listener) => capturing.has(listener) === (phase === "capture"),
    );
    for (const listener of now) {
      if (event.immediate) return;
      listener(event);
    }
  };
  /** Fires `name` with these fingers down; whether it was prevented. */
  const fire = (name, fingers, extra = {}) => {
    let prevented = false;
    dispatch(name, {
      type: name,
      cancelable: true,
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation: () => {},
      touches: fingers.map(([identifier, clientX, clientY]) => ({
        identifier,
        clientX,
        clientY,
        // Its frame is drawn at half size, 10 px in.
        screenX: clientX / 2 + 10,
        screenY: clientY / 2 + 10,
      })),
      ...extra,
    });
    return prevented;
  };
  /** A message to the page: the canvas's, unless `source` says whose. */
  const hear = (data, source = parent) => dispatch("message", { data, source });
  const erase = () => {
    listeners = {};
  };
  return {
    posted,
    started,
    fire,
    hear,
    dispatch,
    dispatchPhase,
    timers,
    document,
    registered,
    erase,
    clock,
    written,
    window,
  };
}

test("a page says its size with its frame's width, and not again when only its frame got narrower (#35954)", () => {
  const later = [];
  /** A page with content `content` wide, in a frame. */
  const page = { content: 756, frame: 0, height: 585 };
  const root = {
    ...fakeScroller(),
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ height: page.height }),
    get scrollWidth() {
      return Math.max(page.content, page.frame);
    },
  };
  const { posted, dispatch, document, window } = runBridge({ later, root });
  Object.defineProperty(window, "innerWidth", { get: () => page.frame });
  document.readyState = "complete";
  /** The sizes said once the page is `changed`, measured again. */
  const saysOnce = (changed) => {
    Object.assign(page, changed);
    posted.length = 0;
    for (const type of ["resize", "load"]) dispatch(type, { type });
    // All that waits, and what that starts.
    for (const { act } of later.splice(0)) act();
    for (const { act } of later.splice(0)) act();
    return posted
      .filter(({ type }) => type === "cp-plan-size")
      .map(({ width, height, frameWidth }) => [width, height, frameWidth]);
  };
  // A frame just started can have no width yet.
  assert.deepEqual(saysOnce({}), [[756, 585, 0]]);
  assert.deepEqual(saysOnce({ frame: 756, height: 813 }), [[756, 813, 756]]);
  // Not said again: a design may draw itself to the new width a moment later,
  // and the canvas would keep it at the old one for good.
  assert.deepEqual(saysOnce({ frame: 342 }), []);
  assert.deepEqual(saysOnce({ content: 342 }), [[342, 813, 342]]);
});

test("a person's press in the page is said once at its start, a tap and a cancelled press too, but never a click the page's own script makes (#33879)", () => {
  const child = { contentWindow: { name: "child" } };
  const { posted, dispatchPhase, hear } = runBridge({ frames: [child] });
  const presses = () =>
    posted.filter((message) => message.type === "cp-plan-pointer").length;
  // Timed by the event's clock, never the page's Date.now (which a page
  // may stop: the harness's stays put throughout).
  let at = 5_000;
  const event = (type, isTrusted = true) => ({
    type,
    isTrusted,
    timeStamp: at,
    cancelable: true,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    touches: [],
    target: null,
  });
  // A tap: touchstart, pointerdown and mousedown, said once.
  dispatchPhase("touchstart", event("touchstart"), "capture");
  dispatchPhase("pointerdown", event("pointerdown"), "capture");
  dispatchPhase("mousedown", event("mousedown"), "capture");
  assert.equal(presses(), 1);
  // A later press is said again, heard in the capture phase before the
  // page's own listeners can cancel it.
  at += 1_000;
  dispatchPhase("pointerdown", event("pointerdown"), "capture");
  assert.equal(presses(), 2);
  // A touch alone says it too.
  at += 1_000;
  dispatchPhase("touchstart", event("touchstart"), "capture");
  assert.equal(presses(), 3);
  // The page's script clicking or dispatching a press: nothing said.
  at += 1_000;
  dispatchPhase("pointerdown", event("pointerdown", false), "capture");
  dispatchPhase("click", event("click", false), "capture");
  assert.equal(presses(), 3);
  // A press said by a frame in the page is passed on, once; the same from
  // the canvas (no frame of the page) or a stranger is not.
  hear({ type: "cp-plan-pointer" }, child.contentWindow);
  assert.equal(presses(), 4);
  hear({ type: "cp-plan-pointer" });
  hear({ type: "cp-plan-pointer" }, { name: "stranger" });
  assert.equal(presses(), 4);
});

test("the bridge stills each kit figure once the page is parsed: the 250 ms check skips the ones already done, and a root still being parsed is read again (#33879, #30155)", () => {
  /** A `figure --page` host; its shadow root counts the reads made of it. */
  const figure = ({ withRoot = true, withModal = true } = {}) => {
    const reads = { count: 0 };
    const modal = {
      attributes: { "aria-modal": "true" },
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
    };
    const sheet = { textContent: "[aria-modal]{color:red}" };
    const state = { modalIn: withModal };
    const root = {
      querySelectorAll: (selector) => {
        reads.count += 1;
        if (selector !== "[aria-modal]") return [sheet];
        return state.modalIn && Object.hasOwn(modal.attributes, "aria-modal")
          ? [modal]
          : [];
      },
    };
    return {
      host: { shadowRoot: withRoot ? root : null },
      root,
      reads,
      modal,
      sheet,
      state,
    };
  };
  const first = figure();
  // Mid-parse: its root is there, its dialog not yet.
  const parsing = figure({ withModal: false });
  const late = figure({ withRoot: false });
  const figures = [first.host, parsing.host, late.host];
  const { window, document } = runBridge({ figures });
  // Stilled when the bridge starts: renamed, its sheet following.
  assert.deepEqual(first.modal.attributes, { "data-kit-aria-modal": "true" });
  assert.equal(first.sheet.textContent, "[data-kit-aria-modal]{color:red}");
  // The parser adds the dialog; the next check, still while loading, reads
  // the root again and stills it.
  parsing.state.modalIn = true;
  window.__cpPlanBridge.check();
  assert.deepEqual(parsing.modal.attributes, {
    "data-kit-aria-modal": "true",
  });
  // Parsed: the next check marks each figure done, and later ones skip it.
  document.readyState = "interactive";
  window.__cpPlanBridge.check();
  const once = first.reads.count;
  const parsedOnce = parsing.reads.count;
  for (let tick = 0; tick < 5; tick += 1) window.__cpPlanBridge.check();
  assert.equal(first.reads.count, once);
  assert.equal(parsing.reads.count, parsedOnce);
  // A figure whose root came later, and a new figure, are each read once.
  late.host.shadowRoot = late.root;
  const added = figure();
  figures.push(added.host);
  window.__cpPlanBridge.check();
  window.__cpPlanBridge.check();
  assert.deepEqual(late.modal.attributes, { "data-kit-aria-modal": "true" });
  assert.deepEqual(added.modal.attributes, { "data-kit-aria-modal": "true" });
  assert.equal(late.reads.count, 2);
  assert.equal(added.reads.count, 2);
  assert.equal(first.reads.count, once);
});

test("a double-click is said to the host from a view frame only, never the edit frame's or a field's (#22712)", () => {
  assert.deepEqual(parsePlanBridgeMessage({ type: "cp-plan-dblclick" }), {
    type: "dblclick",
  });
  // The parsed shape is not the wire's.
  assert.equal(parsePlanBridgeMessage({ type: "dblclick" }), null);

  /** An element the double-click lands on: a field, or a link or button. (What
   *  an element has is its prototype's, as in a browser.) */
  const element = (field = false) =>
    Object.create({
      nodeType: 1,
      isContentEditable: false,
      closest: (selector) =>
        field && selector.startsWith("input, textarea") ? {} : null,
    });
  const dblclick = (target, extra = {}) => ({
    type: "dblclick",
    target,
    defaultPrevented: false,
    ...extra,
  });

  const { posted, dispatch, window } = runBridge();
  // On the page, a link or a button on it: the host edits the page.
  dispatch("dblclick", dblclick(element()));
  assert.deepEqual(posted.splice(0), [{ type: "cp-plan-dblclick" }]);
  // In a field, or one the page handled itself: the page's.
  dispatch("dblclick", dblclick(element(true)));
  dispatch("dblclick", dblclick(element(), { defaultPrevented: true }));
  assert.deepEqual(posted, []);
  // The edit frame (its edit bridge runs): a double-click selects a word.
  window.__cpPlanEdit = {};
  dispatch("dblclick", dblclick(element()));
  assert.deepEqual(posted, []);

  // A nested frame's copy only forwards input.
  const nested = runBridge({ nested: true, script: "x" });
  nested.dispatch("dblclick", dblclick(element()));
  assert.deepEqual(nested.posted, []);
});

/** A body whose inline style is kept as the browser keeps it: the style
 *  attribute is absent until a property is written. */
function styledBody(attribute = null) {
  const props = new Map();
  for (const part of (attribute ?? "").split(";")) {
    const [name, value] = part.split(":").map((x) => x?.trim());
    if (name && value) props.set(name, value);
  }
  let present = attribute !== null;
  const text = () => [...props].map(([n, v]) => `${n}: ${v};`).join(" ");
  return {
    style: {
      getPropertyValue: (name) => props.get(name) ?? "",
      setProperty: (name, value) => {
        props.set(name, value);
        present = true;
      },
      removeProperty: (name) => props.delete(name),
    },
    getAttribute: (name) => (name === "style" && present ? text() : null),
    removeAttribute: (name) => {
      if (name === "style") {
        present = false;
        props.clear();
      }
    },
  };
}

test("touch: a focus leaving a field redraws the page by a compositing nudge, and leaves the body's style as it was (#30019)", () => {
  // iOS leaves its own focus ring's last stroke on screen in a scaled frame
  // (the keyboard's next, previous, then Done): the body is its own layer
  // for two frames, now and once the ring's animation is over.
  /** A fake clock: frames are 16 ms; each callback runs when it is due. */
  const clock = () => {
    let now = 0;
    const queue = [];
    return {
      push: ({ act, ms }) => queue.push({ act, due: now + ms }),
      advance: (by) => {
        const until = now + by;
        for (;;) {
          queue.sort((x, y) => x.due - y.due);
          if (!queue.length || queue[0].due > until) break;
          const next = queue.shift();
          now = next.due;
          next.act();
        }
        now = until;
      },
    };
  };
  const focusOut = (body, options = {}) => {
    const later = clock();
    const { dispatch } = runBridge({ body, later, ...options });
    dispatch("focusout", { type: "focusout", target: {} });
    return later;
  };

  const body = styledBody();
  const willChange = () => body.style.getPropertyValue("will-change");
  const later = focusOut(body);
  assert.equal(willChange(), "");
  // The frame after the focus moved: the body is a layer...
  later.advance(16);
  assert.equal(willChange(), "opacity");
  // ...for two frames, then its style is as it was: no attribute at all.
  later.advance(32);
  assert.equal(willChange(), "");
  assert.equal(body.getAttribute("style"), null);
  // Once more after the ring's animation, and put back again.
  later.advance(450 - 48);
  assert.equal(willChange(), "opacity");
  later.advance(32);
  assert.equal(body.getAttribute("style"), null);

  // The body's own inline style is kept, and a style the page writes
  // meanwhile stays.
  const own = styledBody("color: red");
  const page = focusOut(own);
  page.advance(16);
  own.style.setProperty("background", "blue");
  page.advance(1000);
  assert.equal(own.getAttribute("style"), "color: red; background: blue;");

  // A page that gives the body a will-change of its own: untouched.
  const layered = styledBody("will-change: transform");
  const writes = [];
  const set = layered.style.setProperty;
  layered.style.setProperty = (...args) => {
    writes.push(args);
    set(...args);
  };
  focusOut(layered).advance(1000);
  assert.deepEqual(writes, []);
  assert.equal(layered.getAttribute("style"), "will-change: transform;");

  // A fine pointer: no nudge at all.
  const desk = styledBody();
  const fine = focusOut(desk, { coarse: false });
  fine.advance(16);
  assert.equal(desk.style.getPropertyValue("will-change"), "");
  fine.advance(1000);
  assert.equal(desk.getAttribute("style"), null);
});

test("the bridge forwards two fingers on the page as a pinch, and leaves one finger to the page", () => {
  const { posted, fire } = runBridge();
  // One finger: the page's own scroll or tap. Nothing held, nothing said.
  assert.equal(fire("touchstart", [[7, 100, 200]]), false);
  assert.equal(fire("touchmove", [[7, 100, 180]]), false);
  assert.deepEqual(posted, []);

  // A second finger: held from the page, and forwarded.
  assert.equal(
    fire("touchstart", [
      [7, 100, 180],
      [9, 300, 180],
    ]),
    true,
  );
  assert.deepEqual(posted.splice(0), [
    {
      type: "cp-plan-pinch",
      phase: "start",
      step: 1,
      clientX: 200,
      clientY: 180,
      distance: 200,
      screenX: 110,
      screenY: 100,
      screenDistance: 100,
    },
  ]);
  assert.equal(
    fire("touchmove", [
      [7, 60, 150],
      [9, 360, 550],
    ]),
    true,
  );
  assert.deepEqual(posted.splice(0), [
    {
      type: "cp-plan-pinch",
      phase: "move",
      step: 2,
      clientX: 210,
      clientY: 350,
      distance: 500,
      screenX: 115,
      screenY: 185,
      screenDistance: 250,
    },
  ]);
  // Safari's gesture for the same fingers is held, and not forwarded: the
  // canvas would zoom twice.
  assert.equal(fire("gesturechange", [], { scale: 2 }), true);
  assert.deepEqual(posted, []);

  // One lifts: the pinch ends, and the finger left is the page's again.
  assert.equal(fire("touchend", [[9, 360, 550]]), false);
  assert.deepEqual(posted.splice(0), [{ type: "cp-plan-pinch", phase: "end" }]);
  assert.equal(fire("touchmove", [[9, 350, 500]]), false);
  assert.equal(fire("touchend", []), false);
  assert.deepEqual(posted, []);

  // With no finger down, a trackpad's gesture is forwarded as before.
  assert.equal(
    fire("gesturechange", [], { scale: 1.5, clientX: 3, clientY: 4 }),
    true,
  );
  assert.deepEqual(posted, [
    {
      type: "cp-plan-gesture",
      phase: "change",
      scale: 1.5,
      clientX: 3,
      clientY: 4,
    },
  ]);
});

test("the last move of a pinch made before the canvas drew the step ahead is said once it has, unless a newer one comes first (#33904)", () => {
  const later = [];
  const { posted, fire, hear } = runBridge({ later });
  const at = (spread) => [
    [1, 100 - spread, 50],
    [2, 100 + spread, 50],
  ];
  const said = () =>
    posted
      .splice(0)
      .map(({ step, screenDistance, late }) => [step, screenDistance, !!late]);
  const wait = () => {
    for (const { act } of later.splice(0)) act();
  };
  fire("touchstart", at(20));
  fire("touchmove", at(22));
  fire("touchmove", at(24));
  fire("touchmove", at(26));
  said();
  later.splice(0);
  hear(planPinchDrawn(2));
  assert.deepEqual(said(), []);
  wait();
  assert.deepEqual(said(), [[3, 26, true]]);
  // A newer move, measured in the frame as it now is, takes its place.
  fire("touchmove", at(28));
  hear(planPinchDrawn(3));
  fire("touchmove", at(30));
  wait();
  assert.deepEqual(said(), [[4, 30, false]]);
});

test("the bridge says a pinch one step at a time: the next only once the canvas drew the last", () => {
  const { posted, fire, hear } = runBridge();
  const at = (spread) => [
    [1, 100 - spread, 50],
    [2, 100 + spread, 50],
  ];
  const steps = () => posted.splice(0).map((message) => message.step);
  fire("touchstart", at(20));
  // The first move needs no answer: the canvas is at rest until it draws.
  fire("touchmove", at(22));
  assert.deepEqual(steps(), [1, 2]);
  // Moves measured before the canvas drew step 2 are held from the page all
  // the same, and not said: the frame they were measured in is moving.
  assert.equal(fire("touchmove", at(24)), true);
  assert.equal(fire("touchmove", at(26)), true);
  assert.deepEqual(steps(), []);
  // Not the canvas's answer: another step's, another window's, another
  // message.
  hear(planPinchDrawn(1));
  hear(planPinchDrawn(2), {});
  hear({ type: "cp-plan-size", step: 2 });
  hear(null);
  fire("touchmove", at(28));
  assert.deepEqual(steps(), []);
  // Drawn: the next move is the next step, and it waits in its turn.
  hear(planPinchDrawn(2));
  fire("touchmove", at(30));
  fire("touchmove", at(32));
  assert.deepEqual(
    posted.splice(0).map((message) => [message.step, message.distance]),
    [[3, 60]],
  );
  // Lifting never waits: the last move is said first, as measured before the
  // step ahead of it was drawn. A new pinch starts afresh, unanswered or not.
  fire("touchend", [[2, 132, 50]]);
  fire("touchstart", [
    [2, 132, 50],
    [5, 172, 50],
  ]);
  fire("touchmove", [
    [2, 132, 50],
    [5, 182, 50],
  ]);
  assert.deepEqual(
    posted
      .splice(0)
      .map(({ phase, step, screenDistance, late }) => [
        phase,
        step,
        screenDistance,
        late,
      ]),
    [
      ["move", 4, 32, true],
      ["end", undefined, undefined, undefined],
      ["start", 5, 20, undefined],
      ["move", 6, 25, undefined],
    ],
  );
  // An answer to the pinch before is not this one's.
  hear(planPinchDrawn(3));
  fire("touchmove", [
    [2, 132, 50],
    [5, 192, 50],
  ]);
  assert.deepEqual(steps(), []);
});

test("with a mouse or trackpad the bridge leaves every touch as it was", () => {
  const { posted, fire } = runBridge({ coarse: false });
  const pair = [
    [1, 0, 0],
    [2, 30, 40],
  ];
  assert.equal(fire("touchstart", pair), false);
  assert.equal(fire("touchmove", pair), false);
  assert.deepEqual(posted, []);
  // And a trackpad's gesture is forwarded with fingers on the screen too.
  fire("gesturechange", [], { scale: 1.5, clientX: 3, clientY: 4 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, "cp-plan-gesture");
});

test("a third finger does not move the pinch; a new pair starts a new one", () => {
  const { posted, fire } = runBridge();
  const pair = [
    [1, 0, 0],
    [2, 30, 40],
  ];
  fire("touchstart", pair);
  fire("touchstart", [...pair, [3, 500, 500]]);
  assert.deepEqual(
    posted.map((message) => [message.phase, message.distance]),
    [
      ["start", 50],
      ["move", 50],
    ],
  );
  posted.length = 0;
  // The first lifts: the two left are another pinch.
  fire("touchend", [
    [2, 30, 40],
    [3, 500, 500],
  ]);
  assert.deepEqual(
    posted.map((message) => message.phase),
    ["end", "start"],
  );
});

test("the host reads a pinch's numbers clamped, and nothing else as one", () => {
  const pinch = {
    type: "cp-plan-pinch",
    phase: "move",
    step: 7,
    clientX: 10,
    clientY: -1e9,
    distance: 1e9,
  };
  assert.deepEqual(parsePlanBridgeMessage(pinch), {
    type: "pinch",
    phase: "move",
    step: 7,
    clientX: 10,
    clientY: -100_000,
    distance: 100_000,
  });
  assert.equal(
    parsePlanBridgeMessage({ ...pinch, phase: "start", distance: -4 }).distance,
    0,
  );
  // Its end says only that it ended.
  assert.deepEqual(
    parsePlanBridgeMessage({ type: "cp-plan-pinch", phase: "end" }),
    {
      type: "pinch",
      phase: "end",
      step: 0,
      clientX: 0,
      clientY: 0,
      distance: 0,
    },
  );
  for (const bad of [
    { ...pinch, phase: "change" },
    { ...pinch, clientX: "5" },
    { ...pinch, step: Number.NaN },
    { ...pinch, step: undefined },
    { ...pinch, distance: undefined },
    { type: "cp-plan-pinch", phase: "start" },
  ])
    assert.equal(parsePlanBridgeMessage(bad), null, JSON.stringify(bad));
});

/** A stand-in iframe in the page: what the bridge reads of one. */
function fakeFrame({ srcdoc = null, sandbox = null, rect, offsetWidth }) {
  const attributes = { srcdoc, sandbox };
  return {
    tagName: "IFRAME",
    contentWindow: { name: "child" },
    clientLeft: 0,
    clientTop: 0,
    offsetWidth: offsetWidth ?? rect?.width ?? 0,
    getBoundingClientRect: () => rect,
    getAttribute: (name) => attributes[name] ?? null,
    setAttribute: (name, value) => {
      attributes[name] = value;
    },
    hasAttribute: (name) => (attributes[name] ?? null) !== null,
    sandbox: {
      contains: (token) =>
        (attributes.sandbox ?? "").split(" ").includes(token),
    },
  };
}

/**
 * A stand-in element: what the bridge reads of one to decide who a wheel
 * moves (#15779): its overflow, scroll position and extents.
 */
function fakeScroller({
  overflow = "visible",
  overflowX = overflow,
  top = 0,
  left = 0,
  height = 200,
  full = 200,
  width = 300,
  fullWidth = 300,
} = {}) {
  return {
    nodeType: 1,
    style: { overflowX, overflowY: overflow },
    scrollTop: top,
    scrollLeft: left,
    clientHeight: height,
    scrollHeight: full,
    clientWidth: width,
    scrollWidth: fullWidth,
  };
}

/** A page: its root and body (neither scrolls unless told), `wheelOver`
 *  wheels at an element in the body, with the path up to the root. */
function scrollPage({ root = {}, body = {}, areas = {} } = {}) {
  const rootEl = fakeScroller({ overflow: "auto", ...root });
  const bodyEl = fakeScroller(body);
  const scrollers = Object.fromEntries(
    Object.entries(areas).map(([name, over]) => [name, fakeScroller(over)]),
  );
  const bridge = runBridge({ coarse: false, root: rootEl, body: bodyEl });
  /** A wheel at `where` ("body", or the name of an area); the result. */
  const wheel = (where, extra = {}) => {
    const el = where === "body" ? bodyEl : scrollers[where];
    return {
      ...fireWheel(bridge.dispatch, {
        target: el,
        composedPath: () => [el, ...(el === bodyEl ? [] : [bodyEl]), rootEl],
        ...extra,
      }),
      owner: bridge.posted.at(-1)?.owner,
    };
  };
  return { ...bridge, rootEl, bodyEl, areas: scrollers, wheel };
}

/** Fires a wheel at the stand-in page; whether it was held and stopped. */
function fireWheel(dispatch, extra = {}) {
  const result = { prevented: false, stopped: false };
  dispatch("wheel", {
    type: "wheel",
    deltaX: 0,
    deltaY: -100,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 5,
    clientY: 6,
    preventDefault: () => {
      result.prevented = true;
    },
    stopImmediatePropagation: () => {
      result.stopped = true;
    },
    ...extra,
  });
  return result;
}

test("the bridge hears wheels and gestures first (capture, not passive); a pinch is held and stopped, a plain wheel never stopped (#14205, #15779)", () => {
  const { registered, dispatch, posted } = runBridge({ coarse: false });
  for (const name of ["wheel", "gesturestart", "gesturechange", "gestureend"]) {
    const entry = registered.find((r) => r.name === name);
    assert.ok(entry, name);
    assert.equal(entry.options.capture, true, `${name} in the capture phase`);
    assert.equal(entry.options.passive, false, `${name} may be prevented`);
  }

  assert.deepEqual(fireWheel(dispatch, { ctrlKey: true }), {
    prevented: true,
    stopped: true,
  });
  assert.deepEqual(fireWheel(dispatch, { metaKey: true }), {
    prevented: true,
    stopped: true,
  });
  // Plain wheel over nothing that scrolls (#15779): the canvas's. Held from
  // the page's scroll, but never stopped: the page's handlers still see it.
  assert.deepEqual(fireWheel(dispatch), { prevented: true, stopped: false });
  assert.deepEqual(
    posted.map((m) => [m.type, m.ctrlKey, m.metaKey, m.owner]),
    [
      ["cp-plan-wheel", true, false, undefined],
      ["cp-plan-wheel", false, true, undefined],
      ["cp-plan-wheel", false, false, "canvas"],
    ],
  );

  // Safari's gesture: held and stopped, and said once.
  posted.length = 0;
  const gesture = { prevented: false, stopped: false };
  dispatch("gesturechange", {
    type: "gesturechange",
    scale: 1.5,
    clientX: 7,
    clientY: 8,
    preventDefault: () => {
      gesture.prevented = true;
    },
    stopImmediatePropagation: () => {
      gesture.stopped = true;
    },
  });
  assert.deepEqual(gesture, { prevented: true, stopped: true });
  assert.deepEqual(posted, [
    {
      type: "cp-plan-gesture",
      phase: "change",
      scale: 1.5,
      clientX: 7,
      clientY: 8,
    },
  ]);
});

test("a plain wheel over a scroll area with room is the page's: not held, posted as the page's, and the canvas is not panned (#15779)", () => {
  const { wheel, areas, posted } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  const result = wheel("panel", { deltaY: 100 });
  assert.deepEqual(
    { prevented: result.prevented, stopped: result.stopped },
    { prevented: false, stopped: false },
  );
  assert.deepEqual(
    posted.map((m) => [m.type, m.owner]),
    [["cp-plan-wheel", "page"]],
  );
  // Either direction, and sideways, by the axis the wheel mostly moves.
  areas.panel.scrollTop = 300;
  assert.equal(wheel("panel", { deltaY: -100 }).owner, "page");
  const wide = scrollPage({
    areas: { strip: { overflow: "auto", overflowX: "auto", fullWidth: 900 } },
  });
  assert.equal(wide.wheel("strip", { deltaX: 80, deltaY: 10 }).owner, "page");
  // Mostly vertical: the strip does not scroll that way. A new gesture.
  wide.clock.t += 1_000;
  assert.equal(wide.wheel("strip", { deltaX: 10, deltaY: 80 }).owner, "canvas");
});

test("a plain wheel over content nothing scrolls is the canvas's: held from the page, posted as the canvas's (#15779)", () => {
  const { wheel, clock, posted } = scrollPage({
    areas: {
      fit: { overflow: "auto", full: 200 }, // scrolls, but has no room
      clipped: { overflow: "hidden", full: 1000 }, // room, but does not scroll
      top: { overflow: "auto", full: 1000, top: 0 },
      end: { overflow: "auto", full: 1000, top: 800 },
    },
  });
  for (const [where, deltaY] of [
    ["body", 100],
    ["fit", 100],
    ["clipped", 100],
    ["top", -100], // at its top, going up
    ["end", 100], // at its end, going down
  ]) {
    clock.t += 1_000; // a new gesture each
    const result = wheel(where, { deltaY });
    assert.equal(result.prevented, true, `${where} ${deltaY}`);
    assert.equal(result.owner, "canvas", `${where} ${deltaY}`);
  }
  assert.equal(posted.length, 5);
});

test("a page-owned wheel walks up to the first area with room: past a spent panel to the page, and not past a hidden root (#15779)", () => {
  const spent = scrollPage({
    root: { overflow: "auto", full: 3000, height: 800 },
    areas: { panel: { overflow: "auto", full: 1000, top: 800 } },
  });
  assert.equal(spent.wheel("panel", { deltaY: 100 }).owner, "page");
  // The root scrolls natively, so a wheel the page's root can take is the page's.
  const root = scrollPage({
    root: { overflow: "auto", full: 3000, height: 800 },
  });
  assert.equal(root.wheel("body", { deltaY: 100 }).owner, "page");
  // A root that is hidden (or has no room) does not.
  for (const over of [
    { overflow: "hidden", full: 3000, height: 800 },
    { overflow: "auto", full: 800, height: 800 },
  ]) {
    const held = scrollPage({ root: over });
    assert.equal(held.wheel("body", { deltaY: 100 }).owner, "canvas");
  }
  // The body's overflow is the viewport's when the root's is visible.
  const body = scrollPage({
    root: { overflow: "visible", full: 3000, height: 800 },
    body: { overflow: "hidden" },
  });
  assert.equal(body.wheel("body", { deltaY: 100 }).owner, "canvas");
});

test("within one gesture latched to the page, a wheel at the area's edge is held and still the page's (#15779)", () => {
  const { wheel, areas, clock, posted } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  assert.equal(wheel("panel", { deltaY: 100 }).prevented, false);
  // The panel reached its end mid-gesture: nothing chains to the page.
  areas.panel.scrollTop = 800;
  clock.t += 50;
  const edge = wheel("panel", { deltaY: 100 });
  assert.deepEqual(
    { prevented: edge.prevented, owner: edge.owner },
    { prevented: true, owner: "page" },
  );
  // Going back is its room again.
  clock.t += 50;
  assert.deepEqual(
    (({ prevented, owner }) => ({ prevented, owner }))(
      wheel("panel", { deltaY: -100 }),
    ),
    { prevented: false, owner: "page" },
  );
  assert.deepEqual(
    posted.map((m) => m.owner),
    ["page", "page", "page"],
  );
});

test("within one gesture latched to the canvas, a wheel over a scroll area with room is held and still the canvas's (#15779)", () => {
  const { wheel, clock } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  assert.equal(wheel("body", { deltaY: 100 }).owner, "canvas");
  clock.t += 50;
  const over = wheel("panel", { deltaY: 100 });
  assert.deepEqual(
    { prevented: over.prevented, owner: over.owner },
    { prevented: true, owner: "canvas" },
  );
});

test("a gesture ends when the next wheel is not within the latch window, which a page can override; each wheel extends it (#15779)", () => {
  const { wheel, clock, window } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  assert.equal(wheel("body", { deltaY: 100 }).owner, "canvas");
  // A wheel every 150ms keeps one gesture going, however long it lasts.
  for (let i = 0; i < 5; i += 1) {
    clock.t += 150;
    assert.equal(wheel("panel", { deltaY: 100 }).owner, "canvas");
  }
  clock.t += 250;
  assert.equal(wheel("panel", { deltaY: 100 }).owner, "page");
  // 0: every wheel is its own gesture. Long: none ends.
  window.__cpPlanWheelLatchMs = 0;
  assert.equal(wheel("body", { deltaY: 100 }).owner, "canvas");
  assert.equal(wheel("panel", { deltaY: 100 }).owner, "page");
  window.__cpPlanWheelLatchMs = 60_000;
  clock.t += 30_000;
  assert.equal(wheel("body", { deltaY: 100 }).owner, "page");
  assert.equal(wheel("body", { deltaY: 100 }).owner, "page");
});

test("a pinch is never part of a scroll gesture: a ctrl/meta wheel inside a page-latched gesture is held, stopped and the canvas's zoom, and does not extend the latch (#15779)", () => {
  const { wheel, clock, posted } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  assert.equal(wheel("panel", { deltaY: 100 }).owner, "page");
  clock.t += 150;
  for (const key of ["ctrlKey", "metaKey"]) {
    const pinch = wheel("panel", { deltaY: -40, [key]: true });
    assert.deepEqual(
      {
        prevented: pinch.prevented,
        stopped: pinch.stopped,
        owner: pinch.owner,
      },
      { prevented: true, stopped: true, owner: undefined },
    );
  }
  // It did not keep the gesture going: 250ms after the last plain wheel, a
  // plain wheel over nothing that scrolls is a new gesture, the canvas's.
  clock.t += 100;
  assert.equal(wheel("body", { deltaY: 100 }).owner, "canvas");
  assert.deepEqual(
    posted.map((m) => [m.ctrlKey || m.metaKey, m.owner]),
    [
      [false, "page"],
      [true, undefined],
      [true, undefined],
      [false, "canvas"],
    ],
  );
  // And inside a canvas-latched gesture a pinch is the canvas's zoom too.
  const next = scrollPage({});
  next.wheel("body", { deltaY: 100 });
  assert.equal(
    next.wheel("body", { deltaY: 5, ctrlKey: true }).prevented,
    true,
  );
});

test("Safari's gestures while a plain-wheel gesture is latched to the page are still a pinch of the canvas, and leave the latch alone (#15779)", () => {
  const { wheel, clock, dispatch, posted, areas } = scrollPage({
    areas: { panel: { overflow: "auto", full: 1000 } },
  });
  assert.equal(wheel("panel", { deltaY: 100 }).owner, "page");
  posted.length = 0;
  const seen = { prevented: 0, stopped: 0 };
  for (const [name, scale] of [
    ["gesturestart", 1],
    ["gesturechange", 1.4],
    ["gestureend", 1.4],
  ]) {
    clock.t += 20;
    dispatch(name, {
      type: name,
      scale,
      clientX: 7,
      clientY: 8,
      preventDefault: () => (seen.prevented += 1),
      stopImmediatePropagation: () => (seen.stopped += 1),
    });
  }
  assert.deepEqual(seen, { prevented: 3, stopped: 3 });
  assert.deepEqual(
    posted.map((m) => [m.type, m.phase, m.scale, m.owner]),
    [
      ["cp-plan-gesture", "start", 1, undefined],
      ["cp-plan-gesture", "change", 1.4, undefined],
      ["cp-plan-gesture", "end", 1.4, undefined],
    ],
  );
  // The scroll goes on in its panel afterwards (within the latch window of
  // its last wheel), as it did before the pinch.
  areas.panel.scrollTop = 100;
  clock.t += 20;
  assert.equal(wheel("panel", { deltaY: 100 }).owner, "page");
});

test("the host reads a wheel's owner (#15779): page or canvas, and nothing else; a wheel without one reads as before", () => {
  const wheel = {
    type: "cp-plan-wheel",
    deltaX: 0,
    deltaY: 5,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 1,
    clientY: 2,
  };
  assert.equal(
    parsePlanBridgeMessage({ ...wheel, owner: "page" }).owner,
    "page",
  );
  assert.equal(
    parsePlanBridgeMessage({ ...wheel, owner: "canvas" }).owner,
    "canvas",
  );
  for (const owner of [undefined, null, "both", 1, ""]) {
    const read = parsePlanBridgeMessage({ ...wheel, owner });
    assert.ok(!("owner" in read), String(owner));
  }
});

test("a nested frame's wheel is said again with its owner, and only a real owner (#15779)", () => {
  const child = fakeFrame({
    rect: { left: 100, top: 50, width: 300, height: 100 },
  });
  const { hear, posted } = runBridge({ frames: [child] });
  const wheel = {
    type: "cp-plan-wheel",
    deltaX: 0,
    deltaY: 40,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 10,
    clientY: 20,
  };
  hear({ ...wheel, owner: "page" }, child.contentWindow);
  hear({ ...wheel, deltaY: 41, owner: "canvas" }, child.contentWindow);
  hear({ ...wheel, deltaY: 42, owner: "everyone" }, child.contentWindow);
  hear({ ...wheel, deltaY: 43 }, child.contentWindow);
  assert.deepEqual(
    posted.map((m) => [m.deltaY, m.owner]),
    [
      [40, "page"],
      [41, "canvas"],
      [42, undefined],
      [43, undefined],
    ],
  );
});

test("a paste, a drag and a drop count as the person's change; a script's do not (#33435)", () => {
  for (const type of ["paste", "dragstart", "drop"])
    for (const isTrusted of [true, false]) {
      const { dispatch, posted } = runBridge({ coarse: false });
      dispatch(type, { type, isTrusted, target: {} });
      assert.deepEqual(
        posted,
        isTrusted ? [{ type: "cp-plan-changed", changed: true }] : [],
        type,
      );
    }
});

test("a press in a nested frame of a changed page says the change again, as the canvas hears no press there (#33435)", () => {
  const changed = { type: "cp-plan-changed", changed: true };
  const button = { matches: () => true, getAttribute: () => null };
  const click = { type: "click", isTrusted: true, target: button };
  const said = (posted) => posted.filter((m) => m.type === changed.type);

  const inner = runBridge({ nested: true, script: "x" });
  inner.dispatch("click", click);
  assert.deepEqual(said(inner.posted), [changed]);
  inner.dispatch("click", click);
  assert.deepEqual(said(inner.posted), [changed, changed]);

  const child = fakeFrame({ rect: { left: 0, top: 0, width: 9, height: 9 } });
  const page = runBridge({ frames: [child] });
  // Not changed: a press there holds nothing.
  page.hear({ ...changed, changed: false }, child.contentWindow);
  assert.deepEqual(said(page.posted), []);
  page.hear(changed, child.contentWindow);
  page.hear({ ...changed, changed: false }, child.contentWindow);
  assert.deepEqual(said(page.posted), [changed, changed]);
});

test("a page that rewrites itself with document.open() gets its listeners back at once, and a tick finds them gone otherwise (#14205)", () => {
  const { dispatch, posted, started, document, timers, erase } = runBridge({
    coarse: false,
  });
  fireWheel(dispatch);
  assert.equal(posted.length, 1);
  const unchanged = { type: "cp-plan-changed", changed: false };
  assert.deepEqual(started, [unchanged]);

  // The page opens its document: every listener goes; the bridge's wrapper
  // puts them back before the page writes anything.
  document.open();
  posted.length = 0;
  assert.equal(fireWheel(dispatch, { ctrlKey: true }).prevented, true);
  assert.equal(posted.length, 1);
  // The window is the same one, with what the person did in it (#33435).
  assert.deepEqual(started, [unchanged]);

  // Gone some other way: the next tick binds them again...
  erase();
  posted.length = 0;
  fireWheel(dispatch);
  assert.equal(posted.length, 0, "nothing hears it while they are gone");
  assert.equal(timers.length, 1);
  timers[0]();
  fireWheel(dispatch);
  assert.equal(posted.length, 1);

  // ...and a tick while they are there adds none: a wheel is said once.
  timers[0]();
  timers[0]();
  posted.length = 0;
  fireWheel(dispatch);
  assert.equal(posted.length, 1);
});

test("a mockup in a srcdoc frame is forwarded through its page, moved by where the frame is drawn, and only from the page's own frames (#14205)", () => {
  const child = fakeFrame({
    rect: { left: 100, top: 50, width: 150, height: 100 },
    offsetWidth: 300,
  });
  const { hear, posted } = runBridge({ frames: [child] });
  const wheel = {
    type: "cp-plan-wheel",
    deltaX: 1,
    deltaY: 40,
    deltaMode: 0,
    ctrlKey: true,
    metaKey: false,
    clientX: 10,
    clientY: 20,
    stray: "not forwarded",
  };
  hear(wheel, child.contentWindow);
  // A frame drawn at half size: its px are halved before the offset.
  assert.deepEqual(posted.splice(0), [
    {
      type: "cp-plan-wheel",
      deltaX: 1,
      deltaY: 40,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      clientX: 105,
      clientY: 60,
    },
  ]);
  hear(
    {
      type: "cp-plan-gesture",
      phase: "change",
      scale: 2,
      clientX: 4,
      clientY: 6,
    },
    child.contentWindow,
  );
  assert.deepEqual(posted.splice(0), [
    {
      type: "cp-plan-gesture",
      phase: "change",
      scale: 2,
      clientX: 102,
      clientY: 53,
    },
  ]);
  // Not from a frame of this page, and not input: nothing is said.
  hear(wheel, { name: "elsewhere" });
  hear(wheel, undefined);
  hear(
    { ...wheel, type: "cp-plan-size", width: 1, height: 1 },
    child.contentWindow,
  );
  hear({ type: "cp-plan-focus-page", page: "x" }, child.contentWindow);
  assert.deepEqual(posted, []);
});

test("srcdoc frames that can run script get the bridge (as a nested copy), once; others are left alone (#14205)", () => {
  const plain = fakeFrame({ srcdoc: "<p>mock</p>" });
  const doctype = fakeFrame({ srcdoc: "<!DOCTYPE html><p>mock</p>" });
  const sandboxed = fakeFrame({ srcdoc: "<p>m</p>", sandbox: "allow-forms" });
  const scripted = fakeFrame({
    srcdoc: "<p>m</p>",
    sandbox: "allow-scripts allow-forms",
  });
  const bridged = fakeFrame({
    srcdoc: "<script data-codepress-plan-bridge>x</script><p>m</p>",
  });
  const external = fakeFrame({ srcdoc: null });
  const frames = [plain, doctype, sandboxed, scripted, bridged, external];
  const { timers } = runBridge({ frames, script: "BRIDGE()" });
  const tag =
    "<script data-codepress-plan-bridge data-codepress-plan-nested>BRIDGE()</scr" +
    "ipt>";
  assert.equal(plain.getAttribute("srcdoc"), `${tag}<p>mock</p>`);
  assert.equal(
    doctype.getAttribute("srcdoc"),
    `<!DOCTYPE html>${tag}<p>mock</p>`,
  );
  assert.equal(scripted.getAttribute("srcdoc"), `${tag}<p>m</p>`);
  assert.equal(sandboxed.getAttribute("srcdoc"), "<p>m</p>");
  assert.equal(
    bridged.getAttribute("srcdoc"),
    "<script data-codepress-plan-bridge>x</script><p>m</p>",
  );
  assert.equal(external.getAttribute("srcdoc"), null);
  // Looked at again (a tick, or the observer): none is bridged twice.
  const before = plain.getAttribute("srcdoc");
  timers[0]();
  assert.equal(plain.getAttribute("srcdoc"), before);
});

test("a nested copy forwards wheels and gestures but neither sizes the page nor reads touches (#14205, #11912)", () => {
  const { registered, posted, dispatch } = runBridge({
    script: "BRIDGE()",
    nested: true,
  });
  const names = registered.map((r) => r.name);
  assert.ok(names.includes("wheel"));
  assert.ok(!names.includes("touchstart"));
  assert.ok(!names.includes("load"));
  fireWheel(dispatch, { ctrlKey: true });
  assert.deepEqual(
    posted.map((m) => m.type),
    ["cp-plan-wheel"],
  );
});

test("a wheel WebKit hands up from a nested frame is said once: by its bridge once it has, by this page until then (#14205)", () => {
  const rect = { left: 100, top: 50, width: 300, height: 100 };
  const relayed = (child) => ({
    type: "cp-plan-wheel",
    deltaX: 0,
    deltaY: 200,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 10,
    clientY: 20,
    ...child,
  });

  // The hand-up first: this page says it; the frame's bridge's message for
  // the same wheel is dropped; then only the bridge's wheels count.
  const first = fakeFrame({ rect });
  const a = runBridge({ frames: [first] });
  fireWheel(a.dispatch, { target: first, deltaY: 200 });
  assert.equal(a.posted.splice(0).length, 1);
  a.hear(relayed(), first.contentWindow);
  assert.deepEqual(a.posted, []);
  fireWheel(a.dispatch, { target: first, deltaY: 200 });
  assert.deepEqual(a.posted, []);
  a.hear(relayed(), first.contentWindow);
  assert.deepEqual(
    a.posted.splice(0).map((m) => [m.type, m.deltaY, m.clientX, m.clientY]),
    [["cp-plan-wheel", 200, 110, 70]],
  );
  // A different wheel from the bridge is not the one already said.
  fireWheel(a.dispatch, { target: first, deltaY: 200 });
  a.hear(relayed({ deltaY: 40 }), first.contentWindow);
  assert.equal(a.posted.length, 1);

  // The bridge's message first: the hand-up is the frame's to say, not ours.
  const second = fakeFrame({ rect });
  const b = runBridge({ frames: [second] });
  b.hear(relayed(), second.contentWindow);
  assert.equal(b.posted.splice(0).length, 1);
  fireWheel(b.dispatch, { target: second, deltaY: 200 });
  assert.deepEqual(b.posted, []);

  // A frame that has no bridge (it never relays) is this page's to forward.
  const bare = fakeFrame({ rect });
  const c = runBridge({ frames: [bare] });
  fireWheel(c.dispatch, { target: bare, deltaY: 200 });
  fireWheel(c.dispatch, { target: bare, deltaY: 200 });
  assert.equal(c.posted.length, 2);
});

test("injection is byte-safe: a latin1 page (the route's bytes) comes back with only the bridge's pieces added (#14205)", () => {
  // Bytes above 0x7f are in a script string, an attribute and the text.
  const bytes = Buffer.concat([
    Buffer.from(
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src \'self\'">',
    ),
    Buffer.from([0xc3, 0xa9, 0xff, 0x80]),
    Buffer.from('</head><body title="'),
    Buffer.from([0xe9]),
    Buffer.from('"><script>var s = "</body>'),
    Buffer.from([0xfe]),
    Buffer.from('";</script><p>'),
    Buffer.from([0xa0, 0xdf]),
    Buffer.from("</p></body></html>"),
  ]);
  const served = Buffer.from(
    injectPlanBridge(bytes.toString("latin1")),
    "latin1",
  );
  const text = served.toString("latin1");
  assert.equal(count(text, BRIDGE_TAG), 1);
  const stripped = Buffer.from(
    // (The policy's added source is the one other edit.)
    withoutBridge(text).replace(` ${planBridgeCspSources().script}`, ""),
    "latin1",
  );
  assert.deepEqual(stripped, bytes);
});

test("a script never goes ahead of the page's doctype, even behind comments (#14205)", () => {
  const page = "  <!-- a --> <!-- b -->\n<!DOCTYPE html><p>x</p>";
  const served = injectPlanBridge(page);
  assert.ok(
    served.startsWith("  <!-- a --> <!-- b -->\n<!DOCTYPE html>" + STYLE_TAG),
  );
  assert.equal(withoutBridge(served), page);
  // An unclosed comment, and many of them with no doctype, are plain text.
  assert.equal(
    withoutBridge(injectPlanBridge("<!-- never closed")),
    "<!-- never closed",
  );
  const comments = "<!-- x -->".repeat(5000) + "<p>y</p>";
  assert.equal(withoutBridge(injectPlanBridge(comments)), comments);
  // The same text is served from the memo, unchanged.
  assert.equal(injectPlanBridge(page), served);
});

test("a burst of wheels handed up before their bridge speaks is paid off one message at a time; an old hand-up is no one's echo (#14205)", () => {
  const rect = { left: 0, top: 0, width: 300, height: 100 };
  const wheel = (extra) => ({
    type: "cp-plan-wheel",
    deltaX: 0,
    deltaY: 100,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 1,
    clientY: 2,
    ...extra,
  });
  const frame = fakeFrame({ rect });
  const a = runBridge({ frames: [frame] });
  // Two wheels handed up, each said by this page...
  fireWheel(a.dispatch, { target: frame, deltaY: 100 });
  fireWheel(a.dispatch, { target: frame, deltaY: 100 });
  assert.equal(a.posted.splice(0).length, 2);
  // ...then the frame's bridge says both: neither is said a second time.
  a.hear(wheel(), frame.contentWindow);
  a.hear(wheel(), frame.contentWindow);
  assert.deepEqual(a.posted, []);
  // The third is the bridge's own.
  a.hear(wheel(), frame.contentWindow);
  assert.equal(a.posted.length, 1);

  // A hand-up from long ago (before the bridge ran) is not echoed by it.
  const old = fakeFrame({ rect });
  const b = runBridge({ frames: [old] });
  fireWheel(b.dispatch, { target: old, deltaY: 100 });
  b.posted.length = 0;
  b.clock.t += 5_000;
  b.hear(wheel(), old.contentWindow);
  assert.equal(b.posted.length, 1);
});

test("a write to a finished page opens it first, so the bridge is back before the written script runs (#14205)", () => {
  const { dispatch, posted, document, written, registered } = runBridge({
    coarse: false,
  });
  // While the page is parsing, a write is the page's own and is left alone.
  document.write("a");
  fireWheel(dispatch);
  assert.equal(posted.splice(0).length, 1);
  const wheelListeners = registered.filter((r) => r.name === "wheel").length;
  assert.equal(wheelListeners, 1);
  // Once it is complete, the write opens it (which erases every listener),
  // the bridge puts its own back, and only then is the text written.
  document.readyState = "interactive";
  document.write("b");
  assert.deepEqual(written, ["a", "b"]);
  assert.equal(fireWheel(dispatch, { ctrlKey: true }).prevented, true);
  assert.equal(posted.length, 1);
});

test("the bridge goes ahead of every script the parser puts in the head, even before a late <head> tag, and the policy's own spelling is kept unless a hash is needed (#14205)", () => {
  const late = "<html><script>A()</script><head></head><body></body></html>";
  const served = injectPlanBridge(late);
  assert.ok(served.indexOf(BRIDGE_TAG) < served.indexOf("<script>A()"));
  assert.equal(withoutBridge(served), late);
  const meta = "<html><meta charset=utf-8><head></head></html>";
  assert.ok(
    injectPlanBridge(meta).indexOf(BRIDGE_TAG) <
      injectPlanBridge(meta).indexOf("<meta"),
  );

  // A policy that needs nothing is not rewritten, byte for byte.
  for (const content of [
    "img-src 'none';",
    "img-src   'none'  ;  connect-src 'self'",
    "script-src 'unsafe-inline' &#039;x&#039;",
    "script-src &eacute;",
  ]) {
    const page = `<head><meta http-equiv="Content-Security-Policy" content="${content}"></head>`;
    // (An entity this does not read leaves the policy as written, too.)
    assert.equal(withoutBridge(injectPlanBridge(page)), page, content);
  }
  // Numeric references to ASCII are read: the policy is edited, once decoded.
  assert.equal(
    servedPolicy(
      `<head>${metaCsp("script-src &#039;self&#039; &#x27;a&#x27;")}</head>`,
    ),
    `script-src 'self' 'a' ${planBridgeCspSources().script}`,
  );
  // A latin1 page's 0xA0 byte is no white space: a token holding one keeps it.
  const nbsp = `<head><meta http-equiv="Content-Security-Policy" content="script-src 'self' a\xa0b"></head>`;
  assert.ok(injectPlanBridge(nbsp).includes("'self' a\xa0b '"));
});

const XLINK = "http://www.w3.org/1999/xlink";

/**
 * #30681: a stand-in element for the bridge's click listener, with just
 * enough of `closest` for the selectors it asks (`tag[attr]` lists), and
 * attributes kept as a browser keeps them: `attrs` in no namespace, and each
 * of `namespaced` (`{ ns, qualified, local, value }`) in its namespace, which
 * `[attr]` never matches and `[*|attr]` does. All of it is its prototype's.
 */
function node(tag, attrs = {}, parent = null, namespaced = []) {
  const element = Object.create({
    nodeType: 1,
    tagName: tag.toUpperCase(),
    parentElement: parent,
    // By qualified name, in any namespace, as `Element.getAttribute`.
    getAttribute: (name) =>
      Object.prototype.hasOwnProperty.call(attrs, name)
        ? attrs[name]
        : (namespaced.find((a) => a.qualified === name)?.value ?? null),
    getAttributeNS: (ns, local) =>
      namespaced.find((a) => a.ns === ns && a.local === local)?.value ?? null,
    matches: (selector) =>
      selector.split(",").some((part) => {
        const match = /^\s*([a-z]*)\[(\*\|)?([a-z-]+)\]\s*$/i.exec(part);
        if (!match) return false;
        const [, wanted, anyNamespace, attr] = match;
        if (wanted && wanted.toLowerCase() !== tag.toLowerCase()) return false;
        if (Object.prototype.hasOwnProperty.call(attrs, attr)) return true;
        return !!anyNamespace && namespaced.some((a) => a.local === attr);
      }),
    closest: (selector) => {
      for (let at = element; at; at = at.parentElement)
        if (at.matches(selector)) return at;
      return null;
    },
  });
  return element;
}

/** An SVG link by its old attribute, under `prefix` in the XLink namespace. */
const svgLink = (value, prefix = "xlink") =>
  node("a", {}, null, [
    { ns: XLINK, qualified: `${prefix}:href`, local: "href", value },
  ]);

/** A text node in `parent`: no `closest` of its own, as in a browser. */
const textIn = (parent) => ({ nodeType: 3, parentElement: parent });

/**
 * A click on `target` as a browser runs it: the window's capture listeners
 * (the bridge's) first, then the page's own (the kit's `data-kit-*`
 * triggers, an author's), then the window's bubbling listeners, unless
 * propagation was stopped. A microtask a listener queues runs after the
 * click: `await settled()` for it.
 */
function clickOn(bridge, target, pageListeners = []) {
  const event = {
    type: "click",
    target,
    defaultPrevented: false,
    stopped: false,
    immediate: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
      this.immediate = true;
    },
  };
  bridge.dispatchPhase("click", event, "capture");
  for (const listener of pageListeners) {
    if (event.stopped) break;
    listener(event);
  }
  if (!event.stopped) bridge.dispatchPhase("click", event, "bubble");
  return event;
}

/** Lets the microtasks a click queued run. */
const settled = async () => {
  for (let i = 0; i < 3; i++) await Promise.resolve();
};

test("a link that would take the frame off the plan is held; a #cp-page: link focuses its page (#30681)", () => {
  const bridge = runBridge();
  const held = [
    node("a", { href: "/dashboard/test-org/apps" }),
    node("a", { href: "" }),
    node("a", { href: "?x=1" }),
    node("a", { href: "./foo" }),
    node("a", { href: "foo.html" }),
    node("a", { href: "https://example.com" }),
    node("a", { href: "mailto:a@example.com" }),
    node("area", { href: "/foo" }),
    // SVG's link, by its old attribute.
    svgLink("/bar"),
    // One a script gave another prefix: read by its namespace.
    svgLink("/baz", "x"),
  ];
  for (const link of held) {
    const event = clickOn(bridge, link);
    assert.equal(
      event.defaultPrevented,
      true,
      JSON.stringify(
        link.getAttribute("href") ?? link.getAttributeNS(XLINK, "href"),
      ),
    );
    assert.equal(event.stopped, false);
  }
  // A click on a link's text: its text node is the target.
  const apps = node("a", { href: "/dashboard/apps" });
  const span = node("span", {}, apps);
  assert.equal(clickOn(bridge, textIn(span)).defaultPrevented, true);
  assert.equal(clickOn(bridge, span).defaultPrevented, true);

  // Every one of them is still a press on the page.
  assert.ok(bridge.posted.every((m) => m.type === "cp-plan-press"));
  assert.equal(bridge.posted.length, held.length + 2);
  bridge.posted.length = 0;

  // A #cp-page: link focuses its page in the host and navigates nowhere.
  const design = clickOn(bridge, node("a", { href: "#cp-page:design" }));
  assert.equal(design.defaultPrevented, true);
  // It says when it was pressed.
  assert.ok(Number.isFinite(bridge.posted[0].at));
  delete bridge.posted[0].at;
  assert.deepEqual(bridge.posted.splice(0), [
    { type: "cp-plan-press" },
    { type: "cp-plan-focus-page", page: "design" },
  ]);
  const encoded = clickOn(
    bridge,
    textIn(node("a", { href: "#cp-page:next%20one" })),
  );
  assert.equal(encoded.defaultPrevented, true);
  // It says when it was pressed.
  assert.ok(Number.isFinite(bridge.posted[0].at));
  delete bridge.posted[0].at;
  assert.deepEqual(bridge.posted.splice(0), [
    { type: "cp-plan-press" },
    { type: "cp-plan-focus-page", page: "next one" },
  ]);

  // Not a link at all, or one with no address: nothing to hold.
  assert.equal(clickOn(bridge, node("button")).defaultPrevented, false);
  assert.equal(clickOn(bridge, node("a")).defaultPrevented, false);
  assert.deepEqual(
    bridge.posted.splice(0).map((m) => m.type),
    Array(2).fill("cp-plan-press"),
  );
});

test("a #anchor scrolls its element into view in the page itself, never loading the host's address into the frame", () => {
  /** An element a #anchor can scroll to, noting each scroll. */
  const scrolled = [];
  const at = (name) => ({ scrollIntoView: () => scrolled.push(name) });
  const bridge = runBridge({
    ids: { target: at("target"), café: at("café"), "a.b:c": at("a.b:c") },
    names: { named: [at("named"), at("second")] },
  });
  bridge.window.scrollTo = (x, y) => scrolled.push(`top ${x},${y}`);
  const cases = [
    ["#target", "target"],
    ["  #target", "target"],
    ["#caf%C3%A9", "café"],
    ["#a.b:c", "a.b:c"],
    ["#named", "named"],
    ["#", "top 0,0"],
    ["#top", "top 0,0"],
  ];
  for (const [href, expected] of cases) {
    const event = clickOn(bridge, node("a", { href }));
    assert.equal(event.defaultPrevented, true, href);
    assert.equal(event.stopped, false, href);
    assert.deepEqual(scrolled.splice(0), [expected], href);
  }
  // An SVG link's old attribute, and a link's text, follow it too.
  clickOn(bridge, svgLink("#target"));
  clickOn(bridge, textIn(node("a", { href: "#target" })));
  assert.deepEqual(scrolled.splice(0), ["target", "target"]);
  // One with no element (or a broken escape) does nothing, and throws nothing.
  for (const href of ["#missing", "#%E0%A4%A"]) {
    assert.equal(clickOn(bridge, node("a", { href })).defaultPrevented, true);
  }
  assert.deepEqual(scrolled, []);
  // #cp-page: is still the host's, never an anchor.
  bridge.posted.length = 0;
  clickOn(bridge, node("a", { href: "#cp-page:design" }));
  // It says when it was pressed.
  assert.ok(Number.isFinite(bridge.posted[0].at));
  delete bridge.posted[0].at;
  assert.deepEqual(bridge.posted.splice(0), [
    { type: "cp-plan-press" },
    { type: "cp-plan-focus-page", page: "design" },
  ]);
  assert.deepEqual(scrolled, []);
});

test("a #anchor click the page cancels itself is left alone; one whose propagation it stops is still followed, once", async () => {
  const scrolled = [];
  const at = (name) => ({ scrollIntoView: () => scrolled.push(name) });
  const bridge = runBridge({ ids: { tab2: at("tab2"), target: at("target") } });
  bridge.window.scrollTo = (x, y) => scrolled.push(`top ${x},${y}`);
  const cancel = (event) => event.preventDefault();
  // A tab widget's own #tab2 link, and an href="#" button.
  for (const href of ["#tab2", "#"]) {
    const event = clickOn(bridge, node("a", { href }), [cancel]);
    assert.equal(event.defaultPrevented, true, href);
  }
  await settled();
  assert.deepEqual(scrolled, []);

  // A page listener that stops the click but does not cancel it: the
  // window's listener never runs, and the frame still scrolls, not loads.
  for (const stop of ["stopPropagation", "stopImmediatePropagation"]) {
    const event = clickOn(bridge, node("a", { href: "#target" }), [
      (e) => e[stop](),
    ]);
    await settled();
    assert.equal(event.defaultPrevented, true, stop);
  }
  assert.deepEqual(scrolled, ["target", "target"]);
  // A page listener that stops it and then cancels it: left alone.
  clickOn(bridge, node("a", { href: "#target" }), [
    (e) => {
      e.stopPropagation();
      e.preventDefault();
    },
  ]);
  await settled();
  assert.deepEqual(scrolled, ["target", "target"]);
});

test("a held link's click still reaches the kit's data-kit-set trigger and the page's own click listeners (#30681)", () => {
  const bridge = runBridge();
  const states = [];
  const seen = [];
  // What the kit's behaviour script does on a click: a trigger's state.
  const kit = (event) => {
    const trigger = event.target.closest?.("[data-kit-set]");
    if (trigger) states.push(trigger.getAttribute("data-kit-set"));
  };
  const author = (event) => seen.push(event.target);
  const link = node("a", {
    href: "/dashboard/test-org/apps",
    "data-kit-set": "view:open",
  });
  const label = node("span", {}, link);
  const event = clickOn(bridge, label, [kit, author]);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopped, false);
  assert.deepEqual(states, ["view:open"]);
  assert.deepEqual(seen, [label]);
});

test("a form's submit never navigates the frame, after the page's own submit listeners have run (#30681)", () => {
  const bridge = runBridge();
  // Bubbling on the window: the form's own listeners come first.
  const on = bridge.registered.filter((r) => r.name === "submit");
  assert.equal(on.length, 1);
  assert.ok(!on[0].options, "not in the capture phase");

  const form = node("form", { action: "/dashboard/test-org/apps" });
  const order = [];
  const submit = () => ({
    type: "submit",
    target: form,
    defaultPrevented: false,
    calls: 0,
    preventDefault() {
      order.push("bridge");
      this.calls += 1;
      this.defaultPrevented = true;
    },
  });
  const event = submit();
  // The author's listener on the form runs (and lets it go on) ...
  order.push("author");
  bridge.dispatch("submit", event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(order, ["author", "bridge"]);
  // ... and one that already held it is left alone.
  const handled = submit();
  handled.defaultPrevented = true;
  bridge.dispatch("submit", handled);
  assert.equal(handled.calls, 0);

  // A nested frame's copy holds its forms and links too.
  const nested = runBridge({ nested: true, script: "x" });
  const inner = submit();
  nested.dispatch("submit", inner);
  assert.equal(inner.defaultPrevented, true);
  assert.equal(
    clickOn(nested, node("a", { href: "/dashboard/apps" })).defaultPrevented,
    true,
  );
});
