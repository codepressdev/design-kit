/**
 * The HTML plan's size bridge (#10088), in one DOM-free file: the script the
 * host injects into the page, and the host's reading of what it posts.
 *
 * The page runs in an opaque origin (`sandbox allow-scripts`), so the canvas
 * around it cannot measure it or see its input. The bridge reports the
 * page's size, so its frame can be as tall as the page, and forwards wheel
 * and pinch, so the canvas pans and zooms over the page too: a trackpad's
 * pinch, and two fingers on a touch screen (#11912). A click on a
 * `#cp-page:<key>` link asks the canvas to show that page (#11401). It grants
 * the page nothing: the page's own scripts can post the same messages, and
 * the host only ever reads sizes and deltas from them, clamped, and shows a
 * page only when it is one of this plan's.
 *
 * Imported by Terminal's sidecar route, which injects it into the copy it
 * serves, and by the view, which injects it into the text it draws with
 * `srcdoc`, each with a style that hides the page root's scrollbar. Both are
 * ASCII, so the route can inject them into the copy's bytes without decoding
 * them. The text half of that (reading a page's real tags, its own
 * Content-Security-Policy) is `planBridgeHtml.ts`.
 *
 * A pinch over any page has to reach the canvas whatever the page does
 * (#14205): the bridge listens first (at the start of the page, in the
 * capture phase) and holds a zoom from the page; a page's own policy lets it
 * run; a mockup in a nested `srcdoc` frame gets it too; a page that rewrites
 * itself with `document.open()` gets it back.
 */

import {
  cspEdits,
  cspHashSource,
  planInsertionPoints,
} from "./planBridgeHtml.ts";

/** The tallest a page's frame grows, in CSS px. */
export const PLAN_PAGE_MAX_HEIGHT = 40_000;
/** The widest a page's frame grows, in CSS px. */
export const PLAN_PAGE_MAX_WIDTH = 40_000;
/**
 * The tallest a page's frame grows on a touch screen (#11220), in CSS px. A
 * phone's WebView keeps a frame's whole surface, so a taller page scrolls
 * inside its frame instead.
 */
export const PLAN_PAGE_TOUCH_MAX_HEIGHT = 8_000;

/**
 * How long after a plain wheel the next one is still the same gesture
 * (#15779), in ms. A gesture moves one thing: the scroll area inside a page
 * it started on, or the canvas. The bridge latches that owner for as long as
 * wheels keep arriving within this, and the canvas keeps its pages' frames
 * from taking wheels for as long (`data-wheeling`). A page's own
 * `window.__cpPlanWheelLatchMs` (a number, 0 or more) overrides it in that
 * page, which is how a test makes a gesture last, or end.
 */
export const PLAN_WHEEL_LATCH_MS = 200;

/**
 * The frame's height for a page that reported `height`: at most
 * `touchMaxHeight` on a coarse pointer, and the bridge's cap otherwise.
 */
export function planFrameHeight(
  height: number,
  coarse: boolean,
  touchMaxHeight = PLAN_PAGE_TOUCH_MAX_HEIGHT,
): number {
  return Math.min(height, coarse ? touchMaxHeight : PLAN_PAGE_MAX_HEIGHT);
}

/**
 * Runs in the page. Sizes: the root's and body's own heights (so a page that shrinks
 * shrinks its frame), or the document's when content runs past the frame's
 * end. Two guards keep a page from looping its frame's height: a page that
 * grows straight back after shrinking stops shrinking, and one that keeps
 * growing (content sized in `vh`, which grows with the frame) stops growing
 * and scrolls inside its frame instead. A frame with no layout (in a hidden
 * view, #11454) is not measured, so neither guard learns from it. Wheel is
 * forwarded, and only a ctrl/meta wheel (a pinch) is held from the page, as
 * are Safari's gestures (#14205): the bridge hears them first (capture, on
 * the window, from the start of the page) and stops them there, so a page
 * that stops wheels, or zooms a diagram of its own, cannot hide a pinch from
 * the canvas. A plain wheel is forwarded too, with its owner (#15779): one
 * gesture moves one thing, either the scroll area under the pointer (`page`,
 * left to scroll natively) or the canvas (`canvas`, held from the page). Its listeners are put back if the page erases them with
 * `document.open()`. A mockup in a `srcdoc` frame gets a copy of this
 * script that forwards its input to this page, which says it again with the
 * frame's offset added (and only for its own frames).
 * Two fingers on the page are a pinch of the canvas (#11912), held from the
 * page so nothing scrolls or zooms natively: each step says their midpoint
 * and how far apart they are, in the page's own px. Those px are only as
 * good as the frame they were measured in: the canvas moves and scales the
 * frame as it draws the pinch, so a step measured before the last one was
 * drawn would be placed by a frame that has since moved. The page therefore
 * says one step at a time: after a step it says nothing until the canvas
 * answers that it drew it (`cp-plan-pinch-drawn`, with the step's number),
 * and the fingers' next move after that is the next step. One finger is the
 * page's own (a scroll, a tap). Safari's gesture for fingers on the page is
 * not forwarded: it would zoom the canvas a second time. All of it only on a
 * touch screen (a coarse pointer, which is when the canvas pinches): with a
 * mouse or trackpad, touches are left exactly as they were.
 * A `#cp-page:` link's click is held from the page too: it never navigates.
 * A plain E the page did not handle, outside a field, is said to the host,
 * where it toggles Edit (#22274); so is a double-click, which edits the page
 * (#22712), but never from the edit frame.
 */
export const PLAN_BRIDGE_SCRIPT = `(function () {
  var parent = window.parent;
  if (!parent || parent === window) return;
  // Run again in this window: its listeners may have gone, so look to them.
  if (window.__cpPlanBridge) {
    window.__cpPlanBridge.check();
    return;
  }
  var tag = document.currentScript;
  // Its own text, for the srcdoc frames it bridges; a copy of it that sits in
  // a frame inside this page only forwards input.
  var source = tag && tag.textContent ? tag.textContent : "";
  var nested = !!(tag && tag.hasAttribute &&
    tag.hasAttribute("data-codepress-plan-nested"));
  function post(message) {
    try { parent.postMessage(message, "*"); } catch (error) {}
  }
  var lastWidth = -1, lastHeight = -1, shrankAt = 0, growOnly = false,
    frozen = false, grows = [], queued = false;
  var observer = null, observedRoot = null, observedBody = null,
    frames = null, watchedRoot = null;
  function measure() {
    queued = false;
    if (nested) return;
    // Still parsing: the page has not finished growing, and each growth
    // counts against it. DOMContentLoaded measures it.
    if (document.readyState === "loading") return;
    watch();
    var doc = document.documentElement, body = document.body;
    if (!doc) return;
    // A frame in a hidden view has no layout (#11454): Chromium measures it
    // as empty. Nothing is measured, posted or remembered until it shows.
    if (!doc.getClientRects().length) return;
    // The root's own box takes in margins that collapse through the body.
    var height = doc.getBoundingClientRect().height;
    if (body) {
      var style = getComputedStyle(body);
      height = Math.max(height, body.scrollHeight +
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(style.marginBottom) || 0));
    }
    if (doc.scrollHeight > window.innerHeight)
      height = Math.max(height, doc.scrollHeight);
    height = Math.ceil(height);
    var width = Math.ceil(doc.scrollWidth);
    var now = Date.now();
    if (lastHeight >= 0 && height > lastHeight) {
      if (frozen) height = lastHeight;
      else {
        if (now - shrankAt < 500) growOnly = true;
        grows = grows.filter(function (at) { return now - at < 2000; });
        grows.push(now);
        if (grows.length > 20) frozen = true;
      }
    } else if (height < lastHeight) {
      if (growOnly) height = lastHeight;
      else shrankAt = now;
    }
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    post({ type: "cp-plan-size", width: width, height: height });
  }
  function schedule() {
    if (queued) return;
    queued = true;
    if (window.requestAnimationFrame) window.requestAnimationFrame(measure);
    setTimeout(function () { if (queued) measure(); }, 100);
  }
  // What it watches follows the page's root, which a rewritten page replaces.
  function watch() {
    var root = document.documentElement;
    if (!root) return;
    if (!nested && window.ResizeObserver) {
      if (observedRoot !== root) {
        if (observer) observer.disconnect();
        else observer = new ResizeObserver(schedule);
        observer.observe(root);
        observedRoot = root;
        observedBody = null;
      }
      if (document.body && observedBody !== document.body) {
        observer.observe(document.body);
        observedBody = document.body;
      }
    }
    if (source && window.MutationObserver && watchedRoot !== root) {
      if (frames) frames.disconnect();
      else frames = new MutationObserver(bridgeFrames);
      frames.observe(root, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ["srcdoc"]
      });
      watchedRoot = root;
      bridgeFrames();
    }
  }
  // A mockup in a srcdoc frame is a page of its own, so it gets this bridge
  // too; it forwards its input here and this page passes it on (below). A
  // frame with no scripts, or one that is not srcdoc, is out of reach.
  function bridgeFrames() {
    var list = document.querySelectorAll("iframe[srcdoc]");
    for (var n = 0; n < list.length; n++) bridgeFrame(list[n]);
  }
  function bridgeFrame(frame) {
    var text = frame.getAttribute("srcdoc");
    // The marker is built, so it appears once in a page that has the bridge.
    var marker = "data-codepress-" + "plan-bridge";
    if (text === null || text.indexOf(marker) !== -1) return;
    if (frame.hasAttribute("sandbox") &&
      !(frame.sandbox && frame.sandbox.contains("allow-scripts"))) return;
    var doctype = /^\\s*<!doctype[^>]*>/i.exec(text);
    var at = doctype ? doctype[0].length : 0;
    try {
      frame.setAttribute("srcdoc", text.slice(0, at) +
        "<script " + marker + " data-codepress-plan-nested>" +
        source + "</scr" + "ipt>" + text.slice(at));
    } catch (error) {}
  }
  function childFrame(win) {
    var list = document.getElementsByTagName("iframe");
    for (var n = 0; n < list.length; n++)
      if (win && list[n].contentWindow === win) return list[n];
    return null;
  }
  // WebKit also hands a wheel a frame did not use up to this page, at the
  // frame. A frame whose bridge has relayed owns its wheels from then on. A
  // wheel can arrive here before its bridge's message does, so what this page
  // forwarded for a frame is remembered, and each message from the frame
  // that says the same as one of those is dropped (one entry per message).
  // An entry older than a second was never a bridge's.
  var relayedSet = typeof WeakSet === "function" ? new WeakSet() : null;
  var relayedList = [], handedUp = [];
  function hasRelayed(frame) {
    return relayedSet ? relayedSet.has(frame) : relayedList.indexOf(frame) !== -1;
  }
  function markRelayed(frame) {
    if (relayedSet) relayedSet.add(frame);
    else if (relayedList.indexOf(frame) === -1) relayedList.push(frame);
  }
  function echoed(frame, data) {
    var now = Date.now(), zoom = !!(data.ctrlKey || data.metaKey);
    handedUp = handedUp.filter(function (seen) { return now - seen.at < 1000; });
    for (var n = 0; n < handedUp.length; n++) {
      var seen = handedUp[n];
      if (seen.frame === frame && seen.zoom === zoom &&
        Math.abs(seen.deltaX - data.deltaX) < 1 &&
        Math.abs(seen.deltaY - data.deltaY) < 1) {
        handedUp.splice(n, 1);
        return true;
      }
    }
    return false;
  }
  // A child's input, said again as this page's: its point moved by where the
  // frame is drawn. Only from this page's own frames, and only the input.
  function relay(frame, data) {
    markRelayed(frame);
    if (data.type === "cp-plan-wheel" && echoed(frame, data)) return;
    var rect = frame.getBoundingClientRect();
    var ratio = frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1;
    var message = { type: data.type };
    var fields = data.type === "cp-plan-wheel"
      ? ["deltaX", "deltaY", "deltaMode", "ctrlKey", "metaKey"]
      : ["phase", "scale"];
    for (var n = 0; n < fields.length; n++) message[fields[n]] = data[fields[n]];
    if (data.owner === "page" || data.owner === "canvas") message.owner = data.owner;
    message.clientX = rect.left + ((frame.clientLeft || 0) + Number(data.clientX)) * ratio;
    message.clientY = rect.top + ((frame.clientTop || 0) + Number(data.clientY)) * ratio;
    post(message);
  }
  // One wheel gesture moves one thing (#15779): the scroll area inside the
  // page it started on, or the canvas. A wheel within the latch window of the
  // last plain one is the same gesture and keeps its owner. A new gesture
  // goes to the first element from its target up to the root that scrolls on
  // the wheel's dominant axis and has room in its direction (the page); none
  // has, and the canvas pans. A pinch (ctrl/meta wheel, gesture*) is never
  // part of this and does not touch the latch.
  var LATCH_MS = ${PLAN_WHEEL_LATCH_MS};
  var latch = null;
  function latchMs() {
    var set = window.__cpPlanWheelLatchMs;
    return typeof set === "number" && set >= 0 ? set : LATCH_MS;
  }
  function room(el, axis, dir) {
    var at = axis === "x" ? el.scrollLeft : el.scrollTop;
    var size = axis === "x" ? el.clientWidth : el.clientHeight;
    var full = axis === "x" ? el.scrollWidth : el.scrollHeight;
    return dir > 0 ? full - size - at > 1 : at > 1;
  }
  function overflowOf(el, axis) {
    var style = getComputedStyle(el);
    return axis === "x" ? style.overflowX : style.overflowY;
  }
  // The root's overflow, or the body's when the root's is visible, is the
  // viewport's: hidden there is no scroll.
  function viewportOverflow(axis) {
    var value = overflowOf(document.documentElement, axis);
    if (value === "visible" && document.body) value = overflowOf(document.body, axis);
    return value;
  }
  function scrollerFor(event, axis, dir) {
    var path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (!path.length)
      for (var node = event.target; node; node = node.parentNode) path.push(node);
    var root = document.documentElement;
    var scrolling = document.scrollingElement || root;
    for (var n = 0; n < path.length; n++) {
      var el = path[n];
      if (!el || el.nodeType !== 1) continue;
      if (el === root || el === scrolling) {
        var value = viewportOverflow(axis);
        return value !== "hidden" && value !== "clip" && room(scrolling, axis, dir)
          ? scrolling : null;
      }
      if (el === document.body && overflowOf(root, axis) === "visible") continue;
      var overflow = overflowOf(el, axis);
      if ((overflow === "auto" || overflow === "scroll" || overflow === "overlay") &&
        room(el, axis, dir)) return el;
    }
    return null;
  }
  // Who a plain wheel belongs to: "page" (the page scrolls, natively) or
  // "canvas" (nothing in the page scrolls; the canvas pans).
  function wheelOwner(event) {
    var now = Date.now();
    var axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? "x" : "y";
    var delta = axis === "x" ? event.deltaX : event.deltaY;
    var dir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
    var held = latch && now - latch.at < latchMs() &&
      !(latch.el && latch.el.isConnected === false) ? latch : null;
    if (!held) {
      var el = dir ? scrollerFor(event, axis, dir) : null;
      held = { owner: el ? "page" : "canvas", el: el, at: now };
    }
    held.at = now;
    latch = held;
    // The canvas's gesture scrolls nothing in the page; a page's gesture
    // whose area has run out does not chain on to anything either.
    if (held.owner === "canvas" || !dir || !room(held.el, axis, dir))
      event.preventDefault();
    return held.owner;
  }
  // A wheel: a pinch (ctrl/meta) is held from the page, which the canvas
  // owns over a page. The bridge hears it first (capture, on the window,
  // before any listener the page added later), so a page that stops the
  // wheel cannot hide it. A plain wheel is prevented only when the canvas
  // owns it, and is never stopped, so the page's handlers still see it.
  function onWheel(event) {
    var zoom = !!(event.ctrlKey || event.metaKey);
    if (zoom) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    var target = event.target;
    if (target && target.tagName === "IFRAME") {
      if (hasRelayed(target)) return;
      handedUp.push({ frame: target, zoom: zoom, at: Date.now(),
        deltaX: event.deltaX, deltaY: event.deltaY });
      if (handedUp.length > 8) handedUp.shift();
    }
    post({
      type: "cp-plan-wheel",
      deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      clientX: event.clientX, clientY: event.clientY,
      owner: zoom ? undefined : wheelOwner(event)
    });
  }
  var fingers = 0, pinch = null, step = 0, drawn = true;
  var coarse = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
  function onTouch(event) {
    if (!coarse || !coarse.matches) return;
    var touches = event.touches;
    fingers = touches.length;
    var a = touches[0], b = touches[1];
    var pair = a && b ? a.identifier + ":" + b.identifier : null;
    if (pinch !== null && pinch !== pair) {
      pinch = null;
      post({ type: "cp-plan-pinch", phase: "end" });
    }
    if (pair === null) return;
    if (event.cancelable) event.preventDefault();
    var phase = pinch === null ? "start" : "move";
    pinch = pair;
    if (phase === "move" && !drawn) return;
    step += 1;
    drawn = phase === "start";
    post({
      type: "cp-plan-pinch", phase: phase, step: step,
      clientX: (a.clientX + b.clientX) / 2,
      clientY: (a.clientY + b.clientY) / 2,
      distance: Math.sqrt(Math.pow(a.clientX - b.clientX, 2) +
        Math.pow(a.clientY - b.clientY, 2))
    });
  }
  function onMessage(event) {
    var data = event.data;
    if (!data) return;
    if (event.source === parent) {
      if (data.type === "cp-plan-pinch-drawn" && data.step === step)
        drawn = true;
      return;
    }
    if (data.type !== "cp-plan-wheel" && data.type !== "cp-plan-gesture")
      return;
    var frame = childFrame(event.source);
    if (frame) relay(frame, data);
  }
  function onGesture(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (fingers > 0) return;
    post({
      type: "cp-plan-gesture", phase: event.type.slice(7), scale: event.scale,
      clientX: event.clientX, clientY: event.clientY
    });
  }
  function onClick(event) {
    // Any click in the page is a press on it (#25494): the host ends a
    // linked page's mark when another page is clicked.
    post({ type: "cp-plan-press" });
    var target = event.target;
    var link = target && target.closest &&
      target.closest('a[href^="#cp-page:"]');
    if (!link) return;
    event.preventDefault();
    var page = link.getAttribute("href").slice(9);
    try { page = decodeURIComponent(page); } catch (error) {}
    post({ type: "cp-plan-focus-page", page: page });
  }
  // E toggles Edit in the host (#22274): a plain E the page left alone, not
  // typed into a field.
  function onKey(event) {
    if (event.defaultPrevented || event.repeat || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "e" && event.key !== "E") return;
    var target = event.target;
    if (target && target.nodeType === 1 && (target.isContentEditable ||
      (target.closest && target.closest("input, textarea, select, " +
        "[role=textbox], [role=combobox], [role=searchbox]")))) return;
    post({ type: "cp-plan-key", key: "e" });
  }
  // A double-click on the page edits it in the host (#22712), in its view
  // frame only: in the edit frame (where the edit bridge runs) a double-click
  // selects a word. Not one the page handled, nor one in a field.
  function onDoubleClick(event) {
    if (event.defaultPrevented || window.__cpPlanEdit) return;
    var target = event.target;
    if (target && target.nodeType === 1 && (target.isContentEditable ||
      (target.closest && target.closest("input, textarea, select, " +
        "[role=textbox], [role=combobox], [role=searchbox]")))) return;
    post({ type: "cp-plan-dblclick" });
  }
  var alive = false;
  function probe() { alive = true; }
  // Every listener is on the window and a named function, so binding twice
  // adds none twice; a rewrite of the page (document.open) erases them all.
  function arm() {
    window.addEventListener("cp-plan-bridge-probe", probe);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    ["gesturestart", "gesturechange", "gestureend"].forEach(function (name) {
      window.addEventListener(name, onGesture, { capture: true, passive: false });
    });
    window.addEventListener("message", onMessage);
    window.addEventListener("click", onClick, true);
    if (nested) return;
    window.addEventListener("keydown", onKey);
    window.addEventListener("dblclick", onDoubleClick);
    window.addEventListener("load", schedule);
    window.addEventListener("DOMContentLoaded", schedule);
    ["touchstart", "touchmove", "touchend", "touchcancel"].forEach(
      function (name) {
        window.addEventListener(name, onTouch, { passive: false });
      });
  }
  function check() {
    alive = false;
    try { window.dispatchEvent(new Event("cp-plan-bridge-probe")); }
    catch (error) { alive = true; }
    if (!alive) {
      arm();
      schedule();
    }
    watch();
  }
  window.__cpPlanBridge = { check: check };
  arm();
  schedule();
  watch();
  if (!nested && document.fonts && document.fonts.ready)
    document.fonts.ready.then(schedule, function () {});
  // A page that rewrites itself drops the listeners (and its root); put them
  // back as soon as it has, and look again on a timer in case it did not
  // come through the call. A write to a parsed page opens it first (the
  // same thing it would do itself), so the bridge is back before any script
  // the write brings in runs.
  try {
    var open = document.open;
    if (typeof open === "function")
      document.open = function () {
        var result = open.apply(this, arguments);
        check();
        return result;
      };
    ["write", "writeln"].forEach(function (name) {
      var write = document[name];
      if (typeof write !== "function") return;
      document[name] = function () {
        if (document.readyState !== "loading") document.open();
        return write.apply(this, arguments);
      };
    });
  } catch (error) {}
  setInterval(check, 250);
})();`;

/**
 * With a mouse or trackpad (a fine pointer) the canvas pans the page, so the
 * page's root has no scrollbar of its own (#11391). WebKit styles a frame's
 * scrollbar from its `<iframe>` when the page does not, and Terminal styles
 * every scrollbar 8px wide: so each time the frame started shorter than the
 * page, an 8px scrollbar was drawn over it, and narrowing the page by 8px
 * reflowed it to a new height, which could toggle the scrollbar without
 * end. Only the scrollbar goes: a page that stops growing still scrolls to
 * its end, and the page's own scroll areas keep theirs. `scrollbar-width` is
 * set only where `::-webkit-scrollbar` is not supported: in WebKit it turns
 * the root's pseudo off, which hands the scrollbar back to the `<iframe>`.
 * A touch screen keeps it, as its frame stops at
 * `PLAN_PAGE_TOUCH_MAX_HEIGHT` and scrolls inside.
 */
export const PLAN_SCROLLBAR_STYLE =
  "@media not all and (pointer: coarse){" +
  "html::-webkit-scrollbar{display:none!important}" +
  "@supports not selector(::-webkit-scrollbar){" +
  "html{scrollbar-width:none!important}}}";

const PLAN_SCROLLBAR_TAG = `<style data-codepress-plan-scrollbar>${PLAN_SCROLLBAR_STYLE}</style>`;
const PLAN_BRIDGE_TAG = `<script data-codepress-plan-bridge>${PLAN_BRIDGE_SCRIPT}</script>`;

let cspSources: { script: string; style: string } | undefined;

/**
 * The `'sha256-…'` sources a page's own Content-Security-Policy is given so
 * the bridge's script and the scrollbar's style still run (#14205). Computed
 * once, from the exact tag bodies, so editing either cannot leave the hashes
 * behind.
 */
export function planBridgeCspSources(): { script: string; style: string } {
  cspSources ??= {
    script: cspHashSource(PLAN_BRIDGE_SCRIPT),
    style: cspHashSource(PLAN_SCROLLBAR_STYLE),
  };
  return cspSources;
}

/**
 * The page with the bridge at the start of its head, the scrollbar's style at
 * the end of it, and its own `<meta http-equiv="Content-Security-Policy">`
 * (if any) given the bridge's and the style's hashes (#14205).
 *
 * The bridge goes first, so the listeners it adds on the window are ahead of
 * any the page adds later and hear a wheel before the page can stop it. Every
 * place is found among the page's real tags (`planBridgeHtml.ts`), never in
 * text that only looks like one: a `</head>` or `<body` inside a script's
 * string, a `srcdoc` attribute that holds a whole document, a comment. A page
 * that already carries this exact bridge (text the route served) is returned
 * as it is, so each is in it once.
 */
export function injectPlanBridge(html: string): string {
  const known = injected.get(html);
  if (known !== undefined) return known;
  const out = html.includes(PLAN_BRIDGE_TAG) ? html : inject(html);
  if (html.length <= MAX_MEMO_CHARS) {
    if (injected.size >= MAX_MEMO_PAGES)
      injected.delete(injected.keys().next().value as string);
    injected.set(html, out);
  }
  return out;
}

/** The last few pages injected: the view draws a page's frame on every
 *  render of the canvas (each wheel step), and a page is read once. */
const injected = new Map<string, string>();
const MAX_MEMO_PAGES = 6;
const MAX_MEMO_CHARS = 6_000_000;

function inject(html: string): string {
  const points = planInsertionPoints(html);
  // Applied from the back, so none moves another; at one place the bridge is
  // applied first and so ends up after the style.
  const edits = [
    ...(/content-security-policy/i.test(html)
      ? cspEdits(html, planBridgeCspSources())
      : []
    ).map((edit) => ({ ...edit, rank: 0 })),
    {
      start: points.style,
      end: points.style,
      text: PLAN_SCROLLBAR_TAG,
      rank: 1,
    },
    { start: points.early, end: points.early, text: PLAN_BRIDGE_TAG, rank: 2 },
  ].sort((a, b) => b.start - a.start || b.rank - a.rank);
  let out = html;
  for (const edit of edits)
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/**
 * What the canvas answers a page's pinch step with, once it has drawn it:
 * the page says its next step only after this (see the script).
 */
export function planPinchDrawn(step: number): {
  type: "cp-plan-pinch-drawn";
  step: number;
} {
  return { type: "cp-plan-pinch-drawn", step };
}

export type PlanBridgeMessage =
  | { type: "size"; width: number; height: number }
  | {
      type: "wheel";
      deltaX: number;
      deltaY: number;
      deltaMode: 0 | 1 | 2;
      ctrlKey: boolean;
      metaKey: boolean;
      clientX: number;
      clientY: number;
      /** Who the wheel moves (#15779): the page's own scroll area, or the
       *  canvas. Absent from a pinch and from an older bridge, whose wheel
       *  the canvas pans as it always did. */
      owner?: "page" | "canvas";
    }
  | {
      type: "gesture";
      phase: "start" | "change" | "end";
      scale: number;
      clientX: number;
      clientY: number;
    }
  /** Two fingers on the page (#11912): their midpoint and how far apart
   *  they are, in the page's own px, and the step's number, which the host
   *  answers a `move` with. `end` says only that one lifted; its numbers
   *  are 0. */
  | {
      type: "pinch";
      phase: "start" | "move" | "end";
      step: number;
      clientX: number;
      clientY: number;
      distance: number;
    }
  /** A `#cp-page:<key>` link was clicked (#11401). The host shows that page
   *  only when it is one of its own plan's. */
  | { type: "focus-page"; page: string }
  /** A plain E pressed in the page, outside a field (#22274). */
  | { type: "key"; key: "e" }
  /** The page was double-clicked outside a field, in its view frame
   *  (#22712): the host edits that page. */
  | { type: "dblclick" }
  /** Anything in the page was clicked (#25494). */
  | { type: "press" };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** A finite number from `value`, clamped; null when it is not a number. */
function num(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(value, min, max)
    : null;
}

const MAX_DELTA = 10_000;
const MAX_POINT = 100_000;
/** Longer than any page key a plan publishes. */
const MAX_PAGE_KEY = 200;

/**
 * What a bridge message says, with every number clamped, or null when it is
 * not one. The caller has already checked it came from its own frame.
 */
export function parsePlanBridgeMessage(
  data: unknown,
): PlanBridgeMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type === "cp-plan-size") {
    const width = num(message.width, 1, PLAN_PAGE_MAX_WIDTH);
    const height = num(message.height, 1, PLAN_PAGE_MAX_HEIGHT);
    if (width === null || height === null) return null;
    return { type: "size", width: Math.ceil(width), height: Math.ceil(height) };
  }
  if (message.type === "cp-plan-wheel") {
    const deltaX = num(message.deltaX, -MAX_DELTA, MAX_DELTA);
    const deltaY = num(message.deltaY, -MAX_DELTA, MAX_DELTA);
    const clientX = num(message.clientX, -MAX_POINT, MAX_POINT);
    const clientY = num(message.clientY, -MAX_POINT, MAX_POINT);
    if (deltaX === null || deltaY === null) return null;
    if (clientX === null || clientY === null) return null;
    const mode = message.deltaMode;
    return {
      type: "wheel",
      deltaX,
      deltaY,
      deltaMode: mode === 1 || mode === 2 ? mode : 0,
      ctrlKey: message.ctrlKey === true,
      metaKey: message.metaKey === true,
      clientX,
      clientY,
      ...(message.owner === "page" || message.owner === "canvas"
        ? { owner: message.owner }
        : {}),
    };
  }
  if (message.type === "cp-plan-gesture") {
    const phase = message.phase;
    if (phase !== "start" && phase !== "change" && phase !== "end") return null;
    const scale = num(message.scale, 0.01, 100);
    const clientX = num(message.clientX, -MAX_POINT, MAX_POINT);
    const clientY = num(message.clientY, -MAX_POINT, MAX_POINT);
    if (scale === null || clientX === null || clientY === null) return null;
    return { type: "gesture", phase, scale, clientX, clientY };
  }
  if (message.type === "cp-plan-pinch") {
    const phase = message.phase;
    if (phase === "end")
      return {
        type: "pinch",
        phase,
        step: 0,
        clientX: 0,
        clientY: 0,
        distance: 0,
      };
    if (phase !== "start" && phase !== "move") return null;
    const step = num(message.step, 0, Number.MAX_SAFE_INTEGER);
    const clientX = num(message.clientX, -MAX_POINT, MAX_POINT);
    const clientY = num(message.clientY, -MAX_POINT, MAX_POINT);
    const distance = num(message.distance, 0, MAX_POINT);
    if (step === null || clientX === null || clientY === null) return null;
    if (distance === null) return null;
    return { type: "pinch", phase, step, clientX, clientY, distance };
  }
  if (message.type === "cp-plan-key") {
    return message.key === "e" ? { type: "key", key: "e" } : null;
  }
  if (message.type === "cp-plan-dblclick") return { type: "dblclick" };
  if (message.type === "cp-plan-press") return { type: "press" };
  if (message.type === "cp-plan-focus-page") {
    const page = message.page;
    if (typeof page !== "string") return null;
    if (page.length === 0 || page.length > MAX_PAGE_KEY) return null;
    return { type: "focus-page", page };
  }
  return null;
}
