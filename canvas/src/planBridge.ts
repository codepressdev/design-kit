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
import { parseKitGroups, type PlanKitGroup } from "./kitStates.ts";
import { CLICKED_ON_SCRIPT, type ClickedOn } from "./clickedOn.ts";
import { PAGE_CONTROL_SCRIPT, type PageControlTap } from "./pageControls.ts";
import type { PagePictureControlName } from "./pagePicture.ts";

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
 * and the fingers' next move after that is the next step. A move made
 * meanwhile is held, the last one only (#33904): with none after it, or with
 * the fingers lifted, it is said as a `late` step, by how far the fingers
 * went on the screen since the step before, which no frame moves. One finger is the
 * page's own (a scroll, a tap). Safari's gesture for fingers on the page is
 * not forwarded: it would zoom the canvas a second time. All of it only on a
 * touch screen (a coarse pointer, which is when the canvas pinches): with a
 * mouse or trackpad, touches are left exactly as they were.
 * A `#cp-page:` link's click is held from the page too: it never navigates.
 * A plain E the page did not handle, outside a field, is said to the host,
 * where it toggles Edit (#22274); so is a double-click, which edits the page
 * (#22712), but never from the edit frame.
 */
/** What of an element's look a focus may change (`:focus`, `:focus-within`,
 *  a sibling's `:focus +`): compared before and after the proxy's focus,
 *  and what changed is drawn by the frame's own element (#30096): the
 *  frame's bridge takes these names only. */
export const PLAN_PROXY_LOOK = [
  "outline-style",
  "outline-width",
  "outline-color",
  "outline-offset",
  "box-shadow",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "color",
  "background-color",
  "font-weight",
  "transform",
  "opacity",
  "visibility",
  "top",
  "left",
] as const;

/** How a field is drawn, for the canvas's own stand-in over a page's picture
 *  (#33478), which has none of the page's CSS: the frame's bridge says these
 *  names only, and the canvas takes no other. */
export const PLAN_PROXY_DRAWN = [
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-stretch",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "text-align",
  "text-indent",
  "text-transform",
  "direction",
  "white-space",
  "color",
  "-webkit-text-fill-color",
  "caret-color",
  "background-color",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
] as const;

// The browser's own timers, whatever the page puts in their place: the ones it
// uses itself are never taken for the page's.
export const PLAN_BRIDGE_SCRIPT = `(function (setTimeout, clearTimeout) {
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
  // The page's timers that are still to come (#34110), by id: when each is
  // due. A page that waits for one when it goes quiet is not finished. Only the
  // calls are noted: the browser gets them as they are, and nothing is put
  // around what they run. Null once it no longer matters.
  var noted = nested ? null : {}, notes = 0;
  var steady = window.performance, readSteady = steady && steady.now;
  function ticks() { return readSteady ? readSteady.call(steady) : Date.now(); }
  function noteTimer(id, delay) {
    if (!noted || !id || (delay !== undefined && typeof delay !== "number" &&
      typeof delay !== "string")) return;
    var at = ticks();
    if (capture.limitAt && at > capture.limitAt) { noted = null; return; }
    // (A browser takes the delay as a 32-bit integer.)
    noted[id] = at + Math.max(0, delay | 0);
    if (++notes < 1000) return;
    notes = 0;
    for (var each in noted) if (noted[each] < at - 60000) delete noted[each];
  }
  function forgetTimer(id) {
    if (!noted || (typeof id !== "number" && typeof id !== "string") ||
      noted[id] === undefined) return;
    delete noted[id];
    // One less to wait for.
    if (capture.waitTimer !== null && !awaitTimers()) quieten();
  }
  function noteTimers() {
    if (!noted || typeof window.setTimeout !== "function") return;
    // (Whatever the page puts in its place later. A proxy, so that the page
    // sees the browser's own function when it looks at one.)
    var call = Reflect.apply;
    function wrap(name, after) {
      var own = window[name];
      if (typeof own !== "function") return;
      window[name] = new Proxy(own, {
        __proto__: null,
        apply: function (target, self, given) {
          var result = call(target, self, given);
          try { after(result, given); } catch (error) {}
          return result;
        }
      });
    }
    wrap("setTimeout", function (id, given) { noteTimer(id, given[1]); });
    // Either ends a timer of the other's.
    wrap("clearTimeout", function (_, given) { forgetTimer(given[0]); });
    wrap("clearInterval", function (_, given) { forgetTimer(given[0]); });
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
    // Before the page's own sizes: reading it can lay the canvas out, and so
    // give this frame another width (#35954).
    var frameWidth = window.innerWidth;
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
    // Nor when only the frame got narrower: a design may draw itself to that
    // width a moment later, and the canvas would keep it too wide for good.
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    post({
      type: "cp-plan-size", width: width, height: height, frameWidth: frameWidth
    });
    keepPlace();
    // A page that changed size changed its DOM: the canvas's copy follows,
    // used or not, so a frame let go keeps its last size as its twin. (A
    // change, too, for the quiet that says the page settled.)
    snapshotSoon();
    armSettle();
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
    var owner = zoom ? undefined : wheelOwner(event);
    if (owner === "page" && event.isTrusted === true)
      reached = placeEnds = true;
    post({
      type: "cp-plan-wheel",
      deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      clientX: event.clientX, clientY: event.clientY,
      owner: owner
    });
  }
  var fingers = 0, pinch = null, step = 0, drawn = true;
  // The last move while a step was not drawn yet, and how long one drawn
  // waits for a newer one before it is said.
  var held = null, HELD_MS = 20;
  function sayHeld() {
    if (!held || pinch === null) return;
    var late = held;
    held = null;
    late.step = step += 1;
    late.late = true;
    drawn = false;
    post(late);
  }
  var coarse = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
  function onTouch(event) {
    if (!coarse || !coarse.matches) return;
    var touches = event.touches;
    fingers = touches.length;
    var a = touches[0], b = touches[1];
    var pair = a && b ? a.identifier + ":" + b.identifier : null;
    if (pinch !== null && pinch !== pair) {
      sayHeld();
      pinch = null;
      post({ type: "cp-plan-pinch", phase: "end" });
    }
    if (pair === null) return;
    if (event.cancelable) event.preventDefault();
    var phase = pinch === null ? "start" : "move";
    pinch = pair;
    var said = {
      type: "cp-plan-pinch", phase: phase,
      clientX: (a.clientX + b.clientX) / 2,
      clientY: (a.clientY + b.clientY) / 2,
      distance: Math.sqrt(Math.pow(a.clientX - b.clientX, 2) +
        Math.pow(a.clientY - b.clientY, 2)),
      screenX: (a.screenX + b.screenX) / 2,
      screenY: (a.screenY + b.screenY) / 2,
      screenDistance: Math.sqrt(Math.pow(a.screenX - b.screenX, 2) +
        Math.pow(a.screenY - b.screenY, 2))
    };
    held = null;
    if (phase === "move" && !drawn) {
      if (said.screenDistance > 0) held = said;
      return;
    }
    said.step = step += 1;
    drawn = phase === "start";
    post(said);
  }
  // What the canvas asks of this page, in the order it asks.
  function take(data) {
    if (data.type === "cp-plan-capture") startCapture(data);
    else if (data.type === "cp-plan-look") sayLook(data);
    else if (data.type === "cp-plan-restore") restore(data);
    else if (data.type === "cp-plan-name-controls") nameAhead(data);
    else if (data.type === "cp-plan-replay-tap") replayTap(data);
    // A Tab was pressed after the click just made, while it waited (#33435).
    else if (data.type === "cp-plan-leave-field") leaveField();
    else if (data.type === "cp-plan-proxy-begin") proxyBegin(data);
    else if (data.type === "cp-plan-proxy-input") proxyInput(data);
    else if (data.type === "cp-plan-proxy-end") proxyEnd(data);
    else if (data.type === "cp-plan-proxy-look") proxyLook(data);
    else if (data.type === "cp-plan-set-kit-state") kitSet(data);
    else if (data.type === "cp-plan-reset-kit-state") kitReset(data);
  }
  function onMessage(event) {
    var data = event.data;
    if (!data) return;
    if (event.source === parent) {
      if (data.type === "cp-plan-pinch-drawn" && data.step === step) {
        drawn = true;
        if (held) setTimeout(function () { if (drawn) sayHeld(); }, HELD_MS);
      } else if (nested) return;
      else if (behindTap) waitBehindTap(data);
      else take(data);
      return;
    }
    // A press in a frame of this page is a press in this page.
    if (data.type === "cp-plan-pointer") {
      if (!childFrame(event.source)) return;
      capture.used = true;
      post({ type: "cp-plan-pointer" });
      return;
    }
    // A mockup in a nested frame: what was typed there is in this page too.
    // A press there says it again: this page was used.
    if (data.type === "cp-plan-changed" && childFrame(event.source)) {
      if (data.changed === true) saidChanged = true;
      if (saidChanged || nested) sayChange();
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
  // #33879: a person's press anywhere in the page, said at its start (a
  // tap on plain content fires no click on a touch screen, and a page may
  // cancel the press), and only for real input: a page's own script
  // clicking (a slideshow that advances itself) is no press. The host
  // closes an open menu on it.
  // Timed by the event's own clock: a page may stop or replace Date.now.
  var pressedAt = -1;
  function onPressStart(event) {
    if (event.isTrusted !== true) return;
    var now = Number(event.timeStamp);
    if (now === now && pressedAt >= 0 && now >= pressedAt &&
      now - pressedAt < 300) return;
    pressedAt = now;
    post({ type: "cp-plan-pointer" });
  }

  // #33435: the person changed something here: typed, pressed a control,
  // drew, dragged, or pressed anything the page answered by changing. The
  // canvas then keeps this frame, as the page loaded again would not have it.
  // What this can't tell counts as a change: that costs one more live page,
  // and the other mistake costs the person's work.
  var CONTROL = "button, input, select, textarea, option, label, summary, " +
    "a[href], a[*|href], area[href], [onclick], " +
    "[contenteditable]:not([contenteditable=false]), " +
    ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem",
      "menuitemcheckbox", "menuitemradio", "option", "treeitem", "combobox",
      "textbox", "searchbox", "slider", "spinbutton"].map(function (role) {
      return "[role=" + role + "]";
    }).join(", ");
  var saidChanged = false, replaying = false, acted = false;
  function sayChange() {
    post({ type: "cp-plan-changed", changed: saidChanged });
  }
  function sayChanged() {
    if (saidChanged) return;
    saidChanged = true;
    sayChange();
  }
  // The person's own, or their tap made again here: not a script's, nor what
  // giving a field back makes (#33634), which a new frame is given again.
  function byPerson(event) {
    return !givingBack && (replaying || event.isTrusted === true);
  }
  // From what was pressed outwards, through open shadow roots.
  function pressedPath(event) {
    var path = event.composedPath ? event.composedPath() : [];
    return path.length ? path : [event.target || document];
  }
  // A script's click on a checkbox, and its own edit of rich text, fire these
  // as if the person had: not in a page the person has not touched.
  function onEdit(event) { if (acted && byPerson(event)) sayChanged(); }
  function onUse(event) {
    if (!byPerson(event)) return;
    if (event.type === "pointermove" &&
      (!event.buttons || event.pointerType === "touch")) return;
    acted = true;
    if (event.isTrusted === true) {
      reached = true;
      if (!/^(pointer|mouse|click|dblclick)/.test(event.type) ||
        (coarse && coarse.matches)) placeEnds = true;
    }
    // The canvas hears no press in a nested frame but this.
    if (nested && event.type === "click") sayChange();
    if (saidChanged) return;
    var path = pressedPath(event), roots = [document.documentElement];
    var control = null;
    path.forEach(function (node) {
      if (!control && typeof node.matches === "function" &&
        node.matches(CONTROL)) control = node;
      if (node.nodeType === 11) roots.push(node);
    });
    // A link to another page of the plan changes nothing here. What is drawn
    // on a <canvas>, pasted or dragged may show in no element.
    if ((event.type === "click" && control &&
        String(control.getAttribute("href")).indexOf("#cp-page:")) ||
      (event.type === "pointerdown" && path[0].tagName === "CANVAS") ||
      event.type === "paste" || event.type === "dragstart" ||
      event.type === "drop") {
      sayChanged();
      return;
    }
    // Only what the page does as it handles this event, and in the promises
    // it settles there (as frameworks draw): a page that moves by itself is
    // not changed by a press on it.
    if (!roots[0] || !window.MutationObserver) return;
    // What a script puts in a field is no mutation.
    var fields = function () {
      return JSON.stringify(roots.map(function (root) {
        return Array.from(root.querySelectorAll("input, select, textarea"),
          function (field) { return [field.value, field.checked]; });
      }));
    };
    var before = fields(), seen = false, turns = 16;
    var watch = new MutationObserver(function (records) {
      if (differs(records)) seen = true;
    });
    roots.forEach(function (root) {
      watch.observe(root, { childList: true, subtree: true,
        characterData: true, attributes: true, attributeOldValue: true });
    });
    afterListeners(event, function end() {
      turns -= 1;
      if (turns > 0) { Promise.resolve().then(end); return; }
      if (differs(watch.takeRecords()) || seen || fields() !== before)
        sayChanged();
      watch.disconnect();
    });
  }
  function differs(records) {
    return records.some(function (record) {
      return record.type !== "attributes" ||
        record.target.getAttribute(record.attributeName) !== record.oldValue;
    });
  }
  var replayingLiveClick = false;
  // When the person clicked (ms since 1970): now, less what the click waited
  // here. The page may stop or replace its own clock later.
  var clock = Date.now, since = window.performance;
  function clickedAt(event) {
    var waited = since && since.now ? since.now() - Number(event.timeStamp) : 0;
    return clock.call(Date) - (waited > 0 ? waited : 0);
  }
  function onClick(event) {
    // Any click in the page is a press on it (#25494): the host ends a
    // linked page's mark when another page is clicked.
    // A click intercepted by the wheel latch already pressed its page box, and
    // a checkbox given back (\`giveField\`) is no press.
    if (givingBack) return;
    if (!replayingLiveClick) post({ type: "cp-plan-press", at: clickedAt(event) });
    var target = event.target;
    if (target && target.nodeType === 3) target = target.parentElement;
    var link = target && callOwn(target, "closest", "a[href], a[*|href], area[href]");
    if (!link) return;
    // An SVG link's xlink:href is in the XLink namespace: \`*|href\` finds
    // it, and its qualified name (or, by any other prefix, its namespace)
    // reads it.
    var href = link.getAttribute("href");
    if (href === null) href = link.getAttribute("xlink:href");
    if (href === null && link.getAttributeNS)
      href = link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (href === null) return;
    if (href.indexOf("#cp-page:") === 0) {
      event.preventDefault();
      var page = href.slice(9);
      try { page = decodeURIComponent(page); } catch (error) {}
      post({ type: "cp-plan-focus-page", page: page });
      return;
    }
    // #30681: a captured route's own link (its sidebar's "/dashboard/...")
    // would take the frame away from the plan: to a route the host's origin
    // guard refuses (Terminal's 403) or one that is not the mockup (Web).
    // The click itself goes on, so the kit's data-kit-* triggers and the
    // page's own listeners still run.
    href = href.trim();
    if (href.charAt(0) === "#") {
      followLater(event, href.slice(1));
      return;
    }
    event.preventDefault();
  }
  // A #anchor is followed here: a srcdoc page's base URL is its host's, so
  // the browser would load the host's address, not scroll. The page decides
  // first, as a browser lets it: a tab or an href="#" button that cancels
  // its own click is left alone. So the decision waits for the page's
  // listeners.
  function followLater(event, fragment) {
    afterListeners(event, function () {
      if (event.defaultPrevented) return;
      event.preventDefault();
      followFragment(fragment);
    });
  }
  // A listener on the window, added as the event is captured, runs after all
  // the page's, and a page listener that stops the event's propagation (which
  // would skip it) queues the same act as a microtask, which a person's event
  // runs before the browser acts on it. Taken once.
  function afterListeners(event, act) {
    var done = false;
    function settle() {
      if (done) return;
      done = true;
      window.removeEventListener(event.type, settle);
      act();
    }
    window.addEventListener(event.type, settle);
    ["stopPropagation", "stopImmediatePropagation"].forEach(function (name) {
      var stop = event[name];
      if (typeof stop !== "function") return;
      event[name] = function () {
        stop.call(event);
        Promise.resolve().then(settle);
      };
    });
  }
  // # and #top go to the top; another fragment scrolls its element (by id,
  // else by name) into view, as the page's CSS scroll-behavior says; one
  // with no element does nothing.
  function followFragment(fragment) {
    var id = fragment;
    try { id = decodeURIComponent(fragment); } catch (error) {}
    if (id === "" || id.toLowerCase() === "top") {
      if (window.scrollTo) window.scrollTo(0, 0);
    } else {
      var element = document.getElementById(id) ||
        document.getElementsByName(id)[0];
      if (!element) return;
      element.scrollIntoView();
    }
    try { window.history.replaceState(null, "", "#" + fragment); }
    catch (error) {}
  }
  // #30681: a form never navigates the frame either; the page's own submit
  // listeners run first (this one is on the window, bubbling).
  function onSubmit(event) {
    if (!event.defaultPrevented) event.preventDefault();
  }
  // Nor does a page submit because its fields were given back (\`giveBack\`).
  function holdSubmit(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  // E toggles Edit in the host (#22274): a plain E the page left alone, not
  // typed into a field.
  function onKey(event) {
    if (event.defaultPrevented || event.repeat || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "e" && event.key !== "E") return;
    var target = event.target;
    if (target && target.nodeType === 1 && (target.isContentEditable ||
      callOwn(target, "closest", "input, textarea, select, " +
        "[role=textbox], [role=combobox], [role=searchbox]"))) return;
    post({ type: "cp-plan-key", key: "e" });
  }
  // A double-click on the page edits it in the host (#22712), in its view
  // frame only: in the edit frame (where the edit bridge runs) a double-click
  // selects a word. Not one the page handled, nor one in a field.
  function onDoubleClick(event) {
    if (event.defaultPrevented || window.__cpPlanEdit) return;
    var target = event.target;
    if (target && target.nodeType === 1 && (target.isContentEditable ||
      callOwn(target, "closest", "input, textarea, select, " +
        "[role=textbox], [role=combobox], [role=searchbox]"))) return;
    post({ type: "cp-plan-dblclick" });
  }
  // ---- The kit's state groups (#30658) ------------------------------
  // A composed page's \`data-kit-state\` groups are said to the canvas
  // ("cp-plan-kit-states") at load and after each change, so its chrome can
  // show them; the canvas switches one ("cp-plan-set-kit-state") or puts
  // them back as the page loaded ("cp-plan-reset-kit-state"). The kit's own
  // runtime does it where the page has one; else the DOM is switched here.
  var KIT_MAX_GROUPS = 24, KIT_MAX_STATES = 24, KIT_MAX_NAME = 200;
  var kitLast = "", kitBoot = null;
  function kitRuntime() {
    var runtime = window.__designKitRuntime;
    return runtime && typeof runtime.groups === "function" ? runtime : null;
  }
  function kitPair(value) {
    var at = (value || "").indexOf(":");
    return at > 0 ? [value.slice(0, at), value.slice(at + 1)] : null;
  }
  function kitScan() {
    var out = [], at = {};
    var list = document.querySelectorAll("[data-kit-state]");
    for (var n = 0; n < list.length && n < 5000; n++) {
      var state = kitPair(list[n].getAttribute("data-kit-state"));
      if (!state) continue;
      var entry = Object.prototype.hasOwnProperty.call(at, state[0]) ? at[state[0]] : null;
      if (!entry) {
        entry = at[state[0]] = { group: state[0], states: [], active: "" };
        out.push(entry);
      }
      if (entry.states.indexOf(state[1]) < 0) entry.states.push(state[1]);
      if (!entry.active && !list[n].hasAttribute("hidden")) entry.active = state[1];
    }
    return out;
  }
  function kitName(value) {
    return typeof value === "string" && value.length > 0 &&
      value.length <= KIT_MAX_NAME ? value : null;
  }
  function kitGroups() {
    var runtime = kitRuntime(), raw = null;
    try { raw = runtime ? runtime.groups() : null; } catch (error) {}
    if (!raw || !raw.length) raw = kitScan();
    if (!kitBoot) {
      kitBoot = {};
      for (var b = 0; b < raw.length; b++) kitBoot[raw[b].group] = raw[b].active;
    }
    var out = [];
    for (var i = 0; i < raw.length && out.length < KIT_MAX_GROUPS; i++) {
      var group = kitName(raw[i] && raw[i].group);
      if (!group) continue;
      var states = [], from = raw[i].states || [];
      for (var j = 0; j < from.length && states.length < KIT_MAX_STATES; j++)
        if (kitName(from[j])) states.push(from[j]);
      out.push({ group: group, states: states,
        active: kitName(raw[i].active) || "" });
    }
    return out;
  }
  function kitSay() {
    if (nested || document.readyState === "loading") return;
    // Never in the way of the rest of the bridge, whatever the page holds.
    var groups, text;
    try {
      groups = kitGroups();
      text = JSON.stringify(groups);
    } catch (error) { return; }
    if (text === kitLast || (!groups.length && !kitLast)) return;
    kitLast = text;
    post({ type: "cp-plan-kit-states", groups: groups });
  }
  function kitShow(group, state) {
    var list = document.querySelectorAll("[data-kit-state]");
    for (var n = 0; n < list.length; n++) {
      var pair = kitPair(list[n].getAttribute("data-kit-state"));
      if (pair && pair[0] === group) list[n].hidden = pair[1] !== state;
    }
  }
  function kitSet(data) {
    var group = kitName(data.group), state = kitName(data.state);
    if (!group || !state) return;
    var runtime = kitRuntime(), done = false;
    try { done = !!(runtime && typeof runtime.set === "function" &&
      runtime.set(group, state)); } catch (error) {}
    if (!done) kitShow(group, state);
    kitSay();
    // The canvas's twin of the page follows, as after a click in it.
    choose();
  }
  function kitReset(data) {
    var group = data.group === undefined ? null : kitName(data.group);
    if (data.group !== undefined && !group) return;
    var runtime = kitRuntime(), done = false;
    try {
      if (runtime && typeof runtime.reset === "function") {
        runtime.reset(group ? [group] : null);
        done = true;
      }
    } catch (error) {}
    if (!done && kitBoot) {
      for (var name in kitBoot)
        if (Object.prototype.hasOwnProperty.call(kitBoot, name) &&
          (!group || group === name)) kitShow(name, kitBoot[name]);
    }
    // The kit's own reset puts every field back too.
    if (done && !group) { byHand = []; owed = []; }
    kitSay();
    choose();
  }
  // (One given as the page starts is the canvas's own.)
  function choose() {
    if (capture.waiting) capture.used = true;
    used();
  }

  // ---- The canvas's twin (#30016) --------------------------------------
  // Once the canvas asks ("cp-plan-capture"), the page's DOM as it is drawn
  // is said to it ("cp-plan-dom-snapshot"): at once, then shortly after each
  // click, input or change, and after the DOM changes while the page is
  // settling or was just used. Live values are written into the copy, a
  // canvas the page drew becomes an image, scripts go, and the state of the
  // kit's interactive parts and the scroll are said beside it, so a page the
  // canvas lets go keeps its exact state as its twin, and gets it back
  // ("cp-plan-restore") when it is live again. A tap the person made on the
  // twin is made again here ("cp-plan-replay-tap") before the page is shown.
  var SNAPSHOT_MAX = 2000000, SNAPSHOT_DEBOUNCE = 120, SNAPSHOT_MAX_WAIT = 1000;
  var capture = { armed: false, until: 0, timer: null, first: 0, last: "",
    observer: null, root: null, loaded: false, settled: false,
    settleTimer: null, settleBy: 0, told: false, paint: "", painted: null,
    settleAt: 0, waiting: false, quiet: false, ran: 0, waitTimer: null,
    limitTimer: null, limitAt: 0, used: false };
  noteTimers();
  // Settled (#30016): loaded, then no change for SETTLE_QUIET ms (what a
  // load-time timer, fetch or mount adds is in), or SETTLE_MAX ms after load
  // whatever changes.
  var SETTLE_QUIET = 800, SETTLE_MAX = 1800;
  // Settled while a timer of the page is still to come (#34110), it is
  // \`waiting\`: it settles again once the last one has run, and at the latest
  // this long after it loaded, so that a clock ends too. One due later is not
  // waited for. Only where \`look\` is asked for: with a mouse.
  var WAIT_MAX = 10000;
  // Waits for the last of them, if there is one: with a timer of its own, due
  // after it, as a browser can run them all late. (\`ran\`: those due by then
  // have run.)
  function awaitTimers() {
    clearTimeout(capture.waitTimer);
    capture.waitTimer = null;
    var last = 0;
    if (capture.look && noted) for (var id in noted)
      if (noted[id] > capture.ran && noted[id] <= capture.limitAt)
        last = Math.max(last, noted[id]);
    if (!last) return false;
    capture.waitTimer = setTimeout(function () {
      capture.waitTimer = null;
      capture.ran = last;
      quieten();
    }, Math.max(0, Math.ceil(last - ticks())) + 1);
    // (A moment later, so that one due just then has run.)
    if (capture.limitTimer === null) capture.limitTimer =
      setTimeout(stopWaiting, Math.max(0, capture.limitAt - ticks()) + 20);
    return true;
  }
  // The last one ran: what it changes is in once the page is quiet again.
  function quieten() {
    capture.quiet = true;
    capture.settleBy = Date.now() + SETTLE_MAX;
    armSettle();
  }
  function waited() {
    noted = null;
    capture.waiting = capture.quiet = false;
    [capture.waitTimer, capture.limitTimer, capture.settleTimer].forEach(
      function (timer) { if (timer !== null) clearTimeout(timer); });
    capture.waitTimer = capture.limitTimer = capture.settleTimer = null;
  }
  function stopWaiting() {
    var was = capture.waiting;
    waited();
    if (was && capture.armed) snapshotNow();
  }
${PAGE_CONTROL_SCRIPT}
${CLICKED_ON_SCRIPT}
  var KIT_PARTS = [
    ["state", "[data-kit-state]", "hidden"],
    ["tab", "[data-kit-tab]", "selected"],
    ["panel", "[data-kit-panel]", "hidden"],
    ["details", "details", "open"]
  ];
  function kitStates() {
    var out = {};
    for (var k = 0; k < KIT_PARTS.length; k++) {
      var list = document.querySelectorAll(KIT_PARTS[k][1]), values = [];
      for (var n = 0; n < list.length && n < 5000; n++) {
        var el = list[n], how = KIT_PARTS[k][2];
        values.push(how === "hidden" ? !!el.hidden : how === "open" ? !!el.open :
          el.getAttribute("aria-selected") === "true");
      }
      out[KIT_PARTS[k][0]] = values;
    }
    return out;
  }
  // The areas in the page that are scrolled, as last looked for or heard of.
  // \`ours\`: those the person or the canvas scrolled, named at their top too.
  var MAX_AREAS = 16, areas = [], ours = [];
  // (Sideways below 0 in a page that reads from right to left.)
  function isScrolled(el) { return el.scrollTop > 0 || el.scrollLeft !== 0; }
  function makeOurs(el) {
    if (ours.indexOf(el) < 0)
      ours = ours.filter(pathOf).concat(el).slice(-MAX_AREAS);
  }
  function scrollsOf(list) {
    var inner = [];
    list.forEach(function (el) {
      var path = isScrolled(el) || ours.indexOf(el) >= 0 ? pathOf(el) : null;
      if (path) inner.push({ path: path, top: el.scrollTop, left: el.scrollLeft });
    });
    return { x: window.scrollX || 0, y: window.scrollY || 0, inner: inner };
  }
  function scrolls() {
    var body = document.body, all = body ? body.getElementsByTagName("*") : [];
    // The body too, where the page scrolls it and not the window.
    areas = ours.filter(pathOf);
    if (body && body !== document.scrollingElement && isScrolled(body) &&
      areas.indexOf(body) < 0) areas.push(body);
    for (var n = 0; n < all.length && areas.length < MAX_AREAS; n++)
      if (isScrolled(all[n]) && areas.indexOf(all[n]) < 0 && pathOf(all[n]))
        areas.push(all[n]);
    return scrollsOf(areas);
  }
  // ---- The fields the person changed (#33634) ---------------------------
  // Said with each snapshot, in document order, and given back to a new frame
  // of the page by \`restore\`: what a person typed or chose here or in the
  // canvas's proxy, with the value the field has now. What a script filled is
  // the script's to fill again. \`byHand\`: each such field, its place now, for
  // a page that draws it anew, and where it was when the person first changed
  // it (\`first\`), which is where it is given back. \`owed\`: those given to
  // this frame, until the page settles.
  var FIELDS = "input, textarea, select, [contenteditable]", MAX_FIELDS = 500;
  var byHand = [], owed = [], givingBack = false, personActs = false,
    fieldsActed = false;
  // Fields seen as a password: shown as text, one still is one.
  var secrets = window.WeakSet ? new window.WeakSet() : null;
  function noteSecrets() {
    var list = secrets ? document.querySelectorAll("input[type=password]") : [];
    for (var n = 0; n < list.length; n++) secrets.add(list[n]);
  }
  function checks(el) {
    return el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio");
  }
  // What a field is, so that its value is never put in another: null for one
  // that is not kept (a password, a file, a slider), and for a form, which
  // answers for its fields in place of its own text.
  function fieldKind(el) {
    var tag = own(el, "tagName");
    if (tag === "FORM") return null;
    if (secrets && secrets.has(el)) return null;
    if (tag === "INPUT" ? el.type === "password" || !(checks(el) || takesText(el)) :
      tag !== "SELECT" && !takesText(el)) return null;
    return (tag + ":" + (tag === "INPUT" ? el.type : "") + ":" +
      ["name", "id", "placeholder"].map(function (name) {
        return own(el, "getAttribute").call(el, name) || "";
      }).join("|")).slice(0, 200);
  }
  function fieldValue(el) {
    if (checks(el)) return el.checked;
    if (own(el, "tagName") !== "SELECT") return proxyValue(el);
    var chosen = [];
    for (var n = 0; n < el.options.length; n++)
      if (el.options[n].selected) chosen.push(el.options[n].value);
    return chosen;
  }
  function fieldCount() { return document.querySelectorAll(FIELDS).length; }
  function samePlace(a, b) {
    return a.kind === b.kind && sameValue(a.path, b.path);
  }
  function heldByHand(el) {
    return byHand.filter(function (held) { return held.el === el; })[0];
  }
  // A field now at the place of one the page took out stands for it.
  function holdByHand(el, place, value, first) {
    var held = heldByHand(el);
    byHand = byHand.filter(function (held) {
      return held.el !== el && (pathOf(held.el) || !samePlace(held.place, place));
    });
    byHand.push({ el: el, place: place, value: value, there: true,
      first: first || (held ? held.first : place) });
  }
  // A page may draw its fields anew when one changes: the field there right
  // after, with the same value, is that field. Any other, or one there later,
  // may be its neighbor. \`noteHeld\` before the page hears of the change,
  // \`followHeld\` once it has.
  function noteHeld() {
    byHand.forEach(function (held) {
      held.there = own(held.el, "isConnected");
      if (held.there) held.value = fieldValue(held.el);
    });
  }
  function followHeld() {
    byHand.forEach(function (held) {
      if (!held.there || own(held.el, "isConnected")) return;
      var anew = fieldFor(held.place);
      if (!anew || heldByHand(anew) || !sameValue(fieldValue(anew), held.value))
        return;
      owed.forEach(function (field) {
        if (field.el === held.el) field.el = anew;
      });
      held.el = anew;
    });
  }
  // What the person does now stands: nothing older goes in that field.
  function changedByHand(el) {
    var place = { path: pathOf(el), kind: fieldKind(el), nth: Array.prototype
      .indexOf.call(document.querySelectorAll(FIELDS), el), of: fieldCount() };
    holdByHand(el, place, fieldValue(el));
    noteHeld();
    owed = owed.filter(function (field) {
      return field.el !== el && !samePlace(field, place);
    });
  }
  // A click a script makes changes a checkbox as a person's does, trusted
  // events and all: only one made while the person's own act is handled counts.
  function onPersonAct(event) {
    if (!event.isTrusted) return;
    noteSecrets();
    personActs = true;
    noteHeld();
    var stand = letStand();
    setTimeout(function () {
      personActs = false;
      followHeld();
      stand();
      giveBack();
    }, 0);
  }
  function onPersonInput(event) {
    var el = event.target;
    if (givingBack || !event.isTrusted || !el || el.nodeType !== 1) return;
    if (checks(el) && !personActs) return;
    if (!fieldKind(el)) return;
    if (own(el, "tagName") !== "SELECT" && !editsValue(el))
      for (var up = own(el, "parentElement"); up && own(up, "isContentEditable");
        up = own(up, "parentElement")) el = up;
    changedByHand(el);
    var done = event.type === "change";
    // Once the page's own listeners have run; a change is its last word on
    // that field.
    setTimeout(function () {
      followHeld();
      if (done) snapshotWaiting();
    }, 0);
  }
  // What waits for the debounce is said at once: the person has left the
  // field, or the page, and may use another right after.
  function snapshotWaiting() {
    if (capture.armed && capture.timer !== null) snapshotNow();
  }
  function changedFields() {
    var all = Array.prototype.slice.call(document.querySelectorAll(FIELDS));
    var out = [];
    all.forEach(function (el, nth) {
      var held = heldByHand(el), path = held && pathOf(el), kind = fieldKind(el);
      if (!path || !path.length || !kind) return;
      held.place = { path: path, kind: kind, nth: nth, of: all.length };
      held.said = fieldValue(el);
      var first = held.first;
      out.push({ path: first.path, kind: first.kind, nth: first.nth,
        of: first.of, value: held.said });
    });
    owed.forEach(function (field) {
      if (!field.el || !own(field.el, "isConnected"))
        out.push({ path: field.path, kind: field.kind,
        nth: field.nth, of: field.of, value: field.value });
    });
    return out.slice(0, MAX_FIELDS);
  }
  // The field at that path, and only if it is the same kind of field, with as
  // many fields before it and in the page as it had.
  function fieldFor(field) {
    var el = field.path && field.path.length ? atPath(field.path) : null;
    return el && fieldKind(el) === field.kind && fieldCount() === field.of &&
      document.querySelectorAll(FIELDS)[field.nth] === el ? el : null;
  }
  function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  // Puts a value in a field as typing or choosing does, with the events those
  // make. False: the field can't take it yet. \`again\`: it was given before,
  // so a choice that holds it already is not made twice; a text is only said
  // once more, as each key typed says it.
  function giveField(el, value, again) {
    var select = own(el, "tagName") === "SELECT", changed = true;
    if (el.disabled === true || el.readOnly === true) return false;
    if (again && sameValue(fieldValue(el), value)) {
      if (!select && !checks(el)) proxyInputEvent(el, "insertText", String(value));
      return true;
    }
    if (select) {
      var options = Array.prototype.slice.call(el.options);
      var left = Array.isArray(value) ? value.slice() : [];
      var picks = options.filter(function (option) {
        var at = left.indexOf(option.value);
        if (at >= 0) left.splice(at, 1);
        return at >= 0;
      });
      if (left.length) return false;
      if (!picks.length) el.selectedIndex = -1;
      options.forEach(function (option) {
        option.selected = picks.indexOf(option) >= 0;
      });
    } else if (checks(el)) {
      // The click itself makes the events, and is what frameworks listen to.
      // One that holds the value (a radio button another took the choice
      // from) gets none: the browser says nothing there either.
      if (el.checked !== value && (value || el.type === "checkbox")) el.click();
      return true;
    } else if (editsValue(el)) setProxyValue(el, String(value));
    else {
      // An editor that writes its own DOM is left as it loaded.
      if (!proxyAllows(el, "insertText", "")) return true;
      if (proxyValue(el) !== value) setProxyValue(el, String(value));
      changed = false;
    }
    proxyInputEvent(el, "insertText", select ? null : String(value));
    if (changed) el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  // What the person's act changes stands: it is not given again. Taken
  // before the act, called after it. A radio button is let go before its
  // group's click is heard. An act that adds or takes out fields ends it all:
  // whose a value is can't be told from then on.
  function letStand() {
    fieldsActed = true;
    var list = owed, count = fieldCount(), was = owed.map(function (field) {
      return field.el && fieldValue(field.el);
    });
    return function () {
      if (fieldCount() !== count) owed = [];
      owed = owed.filter(function (field) {
        var at = list.indexOf(field), el = field.el;
        if (!el || at < 0) return true;
        var now = own(el, "isConnected") ? fieldValue(el) : null;
        return now !== null && sameValue(now, was[at]) &&
          (el.type !== "radio" || now === field.value);
      });
    };
  }
  // Each is given as soon as the page is as it was when the person typed, and
  // stays with the field it went to. Owed until the page settles: one a script
  // draws anew is given again, unless the person acted here (\`fieldsActed\`: it may
  // be another field, drawn for that act), and one given before the page loaded
  // is looked at again after (\`again\`), as the page's load listeners may have
  // filled it, or only then listen to it. In document order, so what one brings
  // into the page is there for the next.
  var MAX_GIVEN = 4;
  function giveBack(again) {
    if (givingBack || personActs || !owed.length) return;
    givingBack = true;
    window.addEventListener("submit", holdSubmit, true);
    owed = owed.filter(function (field) {
      var was = field.el, here = was && own(was, "isConnected");
      if (here && (!again || field.loaded)) return true;
      if (here ? fieldKind(was) !== field.kind : was && fieldsActed) return false;
      try {
        var el = here ? was : fieldFor(field);
        if (!el) return true;
        // The person was there first.
        if (el !== was && heldByHand(el)) return false;
        noteHeld();
        // One drawn anew with its value hears nothing of it.
        if (!(was && !here && sameValue(fieldValue(el), field.value)) &&
          !giveField(el, field.value, here)) return true;
        field.el = el;
        field.loaded = again;
        field.given = (field.given || 0) + 1;
        holdByHand(el, field, field.value, field);
        followHeld();
      } catch (error) { return false; }
      return field.given < MAX_GIVEN;
    });
    window.removeEventListener("submit", holdSubmit, true);
    givingBack = false;
    setTimeout(followHeld, 0);
  }
  // #33435: where the person scrolled this page to, said at each frame it
  // scrolls in and apart from its DOM (which is slow to say): the canvas may
  // let this frame go as soon as the pointer leaves it, too soon to say
  // anything then. Where the canvas put it (\`restore\`) is not said back, nor
  // is a page that scrolls itself before the person did anything in it, or
  // after a tap made again here that did nothing.
  // \`theirs\`: this frame has a place of the person's, given to it or said.
  var scrollSaid = "", reached = false, theirs = false;
  function onScrolled(event) {
    if (!(reached || saidChanged) || !capture.armed) return;
    var el = event.target;
    if (el && el.nodeType === 1 && el !== document.scrollingElement) {
      makeOurs(el);
      if (areas.indexOf(el) < 0)
        areas = areas.filter(function (area) {
          return ours.indexOf(area) >= 0 || isScrolled(area);
        }).concat(el).slice(-MAX_AREAS);
    }
    var scroll = scrollsOf(areas), key = JSON.stringify(scroll);
    if (key === scrollSaid) return;
    place = null;
    theirs = true;
    scrollSaid = key;
    post({ type: "cp-plan-scrolled", scroll: scroll });
  }
  function reflect(live, copy, swaps) {
    var name = String(live.localName).toLowerCase();
    if (name === "input") {
      var type = String(live.type || "").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if (live.checked) copy.setAttribute("checked", "");
        else copy.removeAttribute("checked");
      } else if (type !== "password" && type !== "file") {
        copy.setAttribute("value", live.value);
      }
    } else if (name === "textarea") {
      copy.textContent = live.value;
    } else if (name === "select") {
      for (var n = 0; n < live.options.length && n < copy.options.length; n++) {
        if (live.options[n].selected) copy.options[n].setAttribute("selected", "");
        else copy.options[n].removeAttribute("selected");
      }
    } else if (name === "canvas") {
      try {
        var url = live.toDataURL("image/png");
        if (url && url.indexOf("data:image/png") === 0) swaps.push([copy, url, live]);
      } catch (error) {}
    }
  }
  function rulesOf(sheet) {
    try {
      var rules = sheet.cssRules, text = "";
      for (var n = 0; n < rules.length; n++) text += rules[n].cssText + "\\n";
      return text;
    } catch (error) { return ""; }
  }
  // #30585: an element's open shadow root (a kit figure's) as the
  // declarative \`<template shadowrootmode="open">\` it was written as, so the
  // snapshot, and the twin drawn from it, keep it. Nested ones too.
  function shadowMarkup(shadow) {
    var box = document.createElement("div");
    var adopted = shadow.adoptedStyleSheets || [], text = "";
    for (var a = 0; a < adopted.length; a++) text += rulesOf(adopted[a]);
    if (text) {
      var sheet = document.createElement("style");
      sheet.textContent = text;
      box.appendChild(sheet);
    }
    for (var c = shadow.firstChild; c; c = c.nextSibling)
      box.appendChild(c.cloneNode(true));
    var inner = [], live = shadow.querySelectorAll("*"),
      copy = box.getElementsByTagName("*"), skip = text ? 1 : 0;
    if (live.length + skip === copy.length)
      for (var n = 0; n < live.length; n++) {
        if (String(live[n].localName).toLowerCase() !== "canvas")
          reflect(live[n], copy[n + skip], []);
        if (live[n].shadowRoot) inner.push([copy[n + skip], live[n].shadowRoot]);
      }
    embedShadows(inner);
    var drop = box.querySelectorAll("script");
    for (var d = 0; d < drop.length; d++)
      if (drop[d].parentNode) drop[d].parentNode.removeChild(drop[d]);
    return box.innerHTML;
  }
  // Each [copy, shadow root] pair's template, first in its copy. Put in last:
  // the copy's element indexes are read before (\`reflect\`, the focus look).
  // \`shadowRoots\`: every open one the last snapshot met.
  var shadowRoots = [];
  function embedShadows(pairs) {
    for (var n = 0; n < pairs.length; n++) {
      shadowRoots.push(pairs[n][1]);
      var template = document.createElement("template");
      template.setAttribute("shadowrootmode", "open");
      try { template.innerHTML = shadowMarkup(pairs[n][1]); } catch (error) { continue; }
      pairs[n][0].insertBefore(template, pairs[n][0].firstChild);
    }
  }
  function serialize() {
    var root = document.documentElement;
    shadowRoots = [];
    if (!root) return null;
    var clone = root.cloneNode(true);
    var live = root.getElementsByTagName("*"), copy = clone.getElementsByTagName("*");
    var swaps = [], shadows = [];
    if (live.length === copy.length)
      for (var n = 0; n < live.length; n++) {
        reflect(live[n], copy[n], swaps);
        if (live[n].shadowRoot) shadows.push([copy[n], live[n].shadowRoot]);
      }
    // The canvas proxy's focus look (#30096) is never the page's own.
    if (proxy && proxy.looks.length && live.length === copy.length)
      for (var k = proxy.looks.length - 1; k >= 0; k--) {
        var look = proxy.looks[k], at = Array.prototype.indexOf.call(live, look[0]);
        if (at >= 0) try { unlookOn(copy[at], look); } catch (error) {}
      }
    // Nor the focus-ring repaint's layer (#30019, \`nudgeRepaint\`).
    if (ringNudges > 0 && document.body && live.length === copy.length) {
      var bodyAt = Array.prototype.indexOf.call(live, document.body);
      var bodyCopy = bodyAt >= 0 ? copy[bodyAt] : null;
      if (bodyCopy && bodyCopy.style &&
        bodyCopy.style.getPropertyValue("will-change") === "opacity") {
        bodyCopy.style.removeProperty("will-change");
        if (ringOwn === null && !bodyCopy.getAttribute("style"))
          bodyCopy.removeAttribute("style");
      }
    }
    for (var s = 0; s < swaps.length; s++) {
      var img = document.createElement("img"), from = swaps[s][0];
      img.setAttribute("src", swaps[s][1]);
      img.setAttribute("width", String(swaps[s][2].width));
      img.setAttribute("height", String(swaps[s][2].height));
      ["id", "class", "style"].forEach(function (attr) {
        if (from.hasAttribute(attr)) img.setAttribute(attr, from.getAttribute(attr));
      });
      if (from.parentNode) from.parentNode.replaceChild(img, from);
    }
    // Sheets the page built with the CSSOM (no text) or linked: their rules.
    var styles = root.getElementsByTagName("style"),
      copies = clone.getElementsByTagName("style"), extra = "";
    for (var t = 0; t < styles.length && t < copies.length; t++)
      if (!styles[t].textContent.trim() && styles[t].sheet)
        copies[t].textContent = rulesOf(styles[t].sheet);
    var sheets = document.styleSheets || [];
    for (var u = 0; u < sheets.length; u++) {
      var owner = sheets[u].ownerNode;
      if (owner && String(owner.localName).toLowerCase() === "link")
        extra += rulesOf(sheets[u]);
    }
    var adopted = document.adoptedStyleSheets || [];
    for (var v = 0; v < adopted.length; v++) extra += rulesOf(adopted[v]);
    var drop = clone.querySelectorAll("script, [data-codepress-" + "plan-bridge], " +
      "[data-codepress-" + "plan-scrollbar], link[rel~=stylesheet]");
    for (var d = 0; d < drop.length; d++)
      if (drop[d].parentNode) drop[d].parentNode.removeChild(drop[d]);
    if (extra) {
      var style = document.createElement("style");
      style.textContent = extra;
      var head = clone.querySelector("head") || clone;
      head.appendChild(style);
    }
    embedShadows(shadows);
    return "<!doctype html>" + clone.outerHTML;
  }
  // What a still copy cannot show (#33435): a page embedded in this one, a
  // drawing on a canvas (its picture misses WebGL, what is drawn late and the
  // rules for \`canvas\`), a dialog or popover only a script opened, and what an
  // animation leaves in place at its end (a copy has no animations). Said with a settled DOM, so
  // the canvas keeps such a page live while it is near the view. Looked for in
  // the open shadow roots too.
  function inPage(selector) {
    return [document].concat(shadowRoots).reduce(function (all, root) {
      return all.concat(Array.prototype.slice.call(root.querySelectorAll(selector)));
    }, []);
  }
  function pageAnimations() {
    var all = document.getAnimations();
    shadowRoots.forEach(function (root) {
      if (root.getAnimations) root.getAnimations().forEach(function (each) {
        if (all.indexOf(each) < 0) all.push(each);
      });
    });
    return all;
  }
  function embeds() {
    return inPage("iframe, object, embed, canvas").some(function (each) {
      var box = each.getBoundingClientRect();
      return box.width > 1 && box.height > 1 &&
        getComputedStyle(each).visibility === "visible";
    });
  }
  function opened(selector) {
    try { return inPage(selector).length > 0; }
    catch (error) { return false; }
  }
  var AT_REST = { translate: "0px", rotate: "0deg", scale: "1", filter: "blur(0px)" };
  function shownValue(style, name) {
    var value = style.getPropertyValue(name);
    if (AT_REST[name] === value) return "none";
    if (name === "transform" && value !== "none")
      try { if (new DOMMatrixReadOnly(value).isIdentity) return "none"; } catch (error) {}
    return value;
  }
  // Whether each animation that stays at its end changes anything: its fill is
  // taken away for one read, in one go for all, and given back before a paint.
  var stays = typeof WeakMap === "function" ? new WeakMap() : null;
  function animationStays(scroll) {
    if (!stays || !document.getAnimations) return false;
    var asked = [], found = false, before = pageAnimations(), held = [];
    before.forEach(function (each) {
      var effect = each.effect, timing = effect && effect.getComputedTiming();
      if (!timing || !effect.target || !effect.getKeyframes ||
        each.timeline !== document.timeline || timing.endTime === Infinity ||
        (timing.fill !== "forwards" && timing.fill !== "both")) return;
      // Not over yet: it is taken to stay until it has said otherwise.
      if (each.playState !== "finished") {
        if (each.playState !== "running") return;
        found = true;
        if (!stays.has(each)) each.finished.then(function () {
          stays.delete(each);
          snapshotSoon();
        }, function () {});
        stays.set(each, true);
        return;
      }
      if (stays.has(each)) { found = found || stays.get(each); return; }
      var names = {};
      effect.getKeyframes().forEach(function (frame) {
        Object.keys(frame).forEach(function (name) {
          if (name === "offset" || name === "computedOffset" || name === "easing" ||
            name === "composite") return;
          names[name === "cssOffset" ? "offset" : name.slice(0, 2) === "--" ? name :
            name.replace(/[A-Z]/g, function (c) { return "-" + c.toLowerCase(); })] = 1;
        });
      });
      var style = getComputedStyle(effect.target, effect.pseudoElement || null);
      asked.push({ each: each, effect: effect, fill: timing.fill, style: style,
        names: Object.keys(names), was: null });
    });
    function read(one) {
      return one.names.map(function (name) { return shownValue(one.style, name); }).join("|");
    }
    asked.forEach(function (one) { one.was = read(one); });
    // (Places in a shadow root have no path in \`scroll\`.)
    if (asked.length > 0) shadowRoots.forEach(function (root) {
      Array.prototype.filter.call(root.querySelectorAll("*"), isScrolled)
        .forEach(function (el) {
          held.push({ el: el, top: el.scrollTop, left: el.scrollLeft });
        });
    });
    try {
      asked.forEach(function (one) { one.effect.updateTiming({ fill: "none" }); });
      asked.forEach(function (one) {
        var differs = read(one) !== one.was;
        stays.set(one.each, differs);
        found = found || differs;
      });
    } finally {
      asked.forEach(function (one) { one.effect.updateTiming({ fill: one.fill }); });
      // A page that has transitions on everything started some for it (WebKit).
      if (asked.length > 0) {
        asked.forEach(read);
        pageAnimations().forEach(function (each) {
          if (each.transitionProperty && before.indexOf(each) < 0) each.cancel();
        });
        // Shorter for that read, the page can have lost its place.
        scroll.inner.concat(held).forEach(function (area) {
          var el = area.el || atPath(area.path);
          if (el && (el.scrollTop !== area.top || el.scrollLeft !== area.left))
            instantly(el, area.left, area.top);
        });
        if (window.scrollX !== scroll.x || window.scrollY !== scroll.y)
          instantly(window, scroll.x, scroll.y);
      }
    }
    return found;
  }
  function unlikeCopy(scroll) {
    try {
      return embeds() || opened("dialog:modal") || opened(":popover-open") ||
        opened("svg [fill=freeze]") || animationStays(scroll);
    } catch (error) { return false; }
  }
  // What a person sees of the page (#33435), as a hash: its text, pictures and
  // filled or framed boxes, each with its size. Not what is hidden, however it
  // is, nor a name, a state or a place: closing a tooltip leaves some behind.
  // With it, how all that is drawn (\`paint\`, #34653): each thing's place, colors,
  // font and picture. A page that is the same in this too can stand where its
  // copy did, though it still loads: none while something in it may be missing.
  // It costs more than the rest, so it is read only where it is asked for, and
  // of each thing only what it has.
  var PAINTED = ["backgroundColor", "backgroundImage", "boxShadow", "transform",
    "filter", "clipPath", "zIndex", "overflow"];
  var PLACED = ["backgroundPosition", "backgroundSize"];
  var EDGED = ["borderTopWidth", "borderRightWidth", "borderBottomWidth",
    "borderLeftWidth", "borderTopStyle", "borderRightStyle", "borderBottomStyle",
    "borderLeftStyle", "borderTopColor", "borderRightColor", "borderBottomColor",
    "borderLeftColor"];
  var OUTLINED = ["outlineStyle", "outlineWidth", "outlineColor", "outlineOffset"];
  var CORNERS = ["borderTopLeftRadius", "borderBottomRightRadius"];
  var WRITTEN = ["color", "fontFamily", "fontSize", "fontWeight", "fontStyle",
    "textDecorationLine", "textAlign", "lineHeight", "letterSpacing", "textShadow",
    "webkitTextFillColor"];
  var FILLED = ["fill", "stroke"];
  var BESIDE = ["content", "display", "visibility", "opacity", "position", "top",
    "left", "width", "height"].concat(PAINTED, PLACED, EDGED, OUTLINED, CORNERS,
    WRITTEN);
  // What is inside an SVG is drawn by its style as well as its attributes.
  var DRAWN = ["display", "visibility", "opacity", "transform", "strokeWidth",
    "strokeDasharray", "strokeDashoffset"].concat(FILLED);
  var PICTURED = ["backgroundImage", "maskImage", "webkitMaskImage",
    "borderImageSource", "listStyleImage", "content"];
  function comes(style) {
    return PICTURED.some(function (name) {
      return /url\\((?!["']?(data:|#))/i.test(style[name] || ""); });
  }
  function missing(el, name, style) {
    if (name === "img") return !el.complete;
    if (name === "svg" && Array.prototype.some.call(
      el.querySelectorAll("image, feImage, foreignObject, use"), function (each) {
        return each.localName !== "use" || missing(each, "use", style); })) return true;
    // (Nor can it be read how full a bar is drawn, or a control of the browser's.)
    return /^(image|video|audio|canvas|iframe|object|embed|progress|meter)$/.test(name) ||
      (name === "use" && !/^#/.test(el.getAttribute("href") ||
        el.getAttribute("xlink:href") || "#")) ||
      (name === "input" && /^(image|range|color|file|date|time|month|week)/.test(el.type)) ||
      comes(style);
  }
  function othersCome() {
    var coming = false;
    if (document.fonts) document.fonts.forEach(function (face) {
      coming = coming || face.status === "loading"; });
    // (One SVG may draw a picture that is in another.)
    return coming || !!document.querySelector("svg image, svg feImage, svg foreignObject") ||
      Array.prototype.some.call(
      document.querySelectorAll("link[rel~=stylesheet]"), function (link) {
        return !link.disabled && !link.sheet; });
  }
  function look(painting) {
    var hash = 0, count = 0, chars = 0, ends = new Map();
    var paint = 0, whole = true, loads = document.readyState !== "complete";
    function mix(into, what) {
      for (var i = 0; i < what.length; i++)
        into = (into * 31 + what.charCodeAt(i)) | 0;
      return into;
    }
    function add(what) {
      hash = mix(hash, what);
      count++;
    }
    // (What is smaller than 4 px is no picture a person would miss.)
    function said(style, names) {
      var all = "";
      for (var n = 0; n < names.length; n++) {
        var value = String(style[names[n]]);
        all += "|" + (value.length > 400 ? value.length + value.slice(0, 400) : value);
      }
      return all;
    }
    function mixIn(style, names, what) { paint = mix(paint, what + said(style, names)); }
    function draw(el, name, style, words) {
      // What it has before and after it can be larger than itself: a cover.
      ["::before", "::after"].concat(name === "dialog" || el.popover ? "::backdrop" : [])
        .forEach(function (each) {
          var beside = getComputedStyle(el, each);
          if (each !== "::backdrop" && /^(none|normal|)$/.test(beside.content)) return;
          if (loads && comes(beside)) whole = false;
          mixIn(beside, BESIDE, each);
        });
      if (style.display === "list-item") {
        mixIn(style, ["listStyleType", "listStylePosition"], "li" + el.value);
        mixIn(getComputedStyle(el, "::marker"), ["content", "color", "fontSize"], "");
      }
      if (el.placeholder && !el.value)
        mixIn(getComputedStyle(el, "::placeholder"), ["color", "opacity"], "");
      var box = el.getBoundingClientRect();
      if (box.width < 4 || box.height < 4) return;
      if (loads && missing(el, name, style)) whole = false;
      var all = name + "|" + words + "|" + Math.round(box.left + window.scrollX) +
        "|" + Math.round(box.top + window.scrollY) + "|" + Math.round(box.width) +
        "|" + Math.round(box.height) + "|" + style.opacity;
      function read(names) { all += said(style, names); }
      read(PAINTED);
      if (style.backgroundImage !== "none") read(PLACED);
      var edged = el.clientTop || el.clientLeft || el.offsetWidth !== el.clientWidth ||
        el.offsetHeight !== el.clientHeight;
      if (edged) read(EDGED);
      if (style.outlineStyle !== "none") read(OUTLINED);
      if (edged || !/, 0\\)$/.test(style.backgroundColor)) read(CORNERS);
      if (words || /^(svg|input|textarea|select)$/.test(name)) read(WRITTEN);
      if (name === "svg") read(FILLED);
      paint = mix(paint, all +
        (name === "img" ? el.currentSrc || el.src : name === "svg" ? el.outerHTML : "") +
        (/^(input|textarea|select)$/.test(name) ?
          [el.type === "password" ? el.value.length : el.value, el.checked,
            el.indeterminate, el.placeholder] : "") +
        (name !== "select" ? "" : Array.prototype.map.call(el.options, function (each) {
          return each.selected + each.text; })));
      if (name === "svg") Array.prototype.forEach.call(el.querySelectorAll("*"), function (each) {
        mixIn(getComputedStyle(each), DRAWN, ""); });
    }
    // A fade counts as over: what it goes to is what stays.
    try {
      pageAnimations().forEach(function (each) {
        var name = each.transitionProperty, at = each.effect && each.effect.target;
        if ((name !== "opacity" && name !== "visibility") || !at ||
          each.effect.pseudoElement) return;
        // (Not for \`paint\`: a cover that fades away still covers.)
        if (loads) whole = false;
        var to = ends.get(at) || {};
        to[name] = each.effect.getKeyframes().pop()[name];
        ends.set(at, to);
      });
    } catch (error) {}
    function walk(el) {
      var style = getComputedStyle(el), to = ends.get(el) || {};
      if (style.display === "none" || Number(to.opacity || style.opacity) === 0)
        return;
      var name = el.localName, picture = /^(img|svg|canvas|video|iframe|input|select|textarea)$/.test(name);
      if ((to.visibility || style.visibility) === "visible") {
        var words = "";
        for (var node = el.firstChild; node; node = node.nextSibling)
          if (node.nodeType === 3) words += node.data;
        words = words.replace(/\\s+/g, " ").trim();
        if (painting) draw(el, name, style, words);
        var box = picture || (!words && !el.firstElementChild &&
          (style.backgroundImage !== "none" || style.boxShadow !== "none" ||
            !/^(transparent|rgba\\(.*, 0\\))$/.test(style.backgroundColor) ||
            parseFloat(style.borderTopWidth) > 0));
        if (words || box) {
          var size = el.offsetWidth === undefined ? el.getBoundingClientRect() :
            { width: el.offsetWidth, height: el.offsetHeight };
          if (style.display === "contents" || (size.width > 1 && size.height > 1)) {
            chars += words.length;
            add((picture ? name : "") + "|" + words + "|" + (box ?
              Math.round(size.width) + "x" + Math.round(size.height) : ""));
          }
        }
      }
      if (picture) return;
      for (var child = (el.shadowRoot || el).firstElementChild; child;
        child = child.nextElementSibling) walk(child);
      if (el.shadowRoot)
        for (child = el.firstElementChild; child; child = child.nextElementSibling)
          if (child.assignedSlot) walk(child);
    }
    if (document.body) walk(document.body);
    if (painting) {
      draw(document.documentElement, "html", getComputedStyle(document.documentElement), "");
      // What these have behind them fills the page, whatever their own size.
      if (loads) [document.documentElement, document.body].forEach(function (each) {
        if (each && missing(each, "", getComputedStyle(each))) whole = false; });
    }
    return { look: count + ":" + hash, chars: chars,
      paint: painting && whole && !(loads && othersCome()) ? String(paint) : "" };
  }
  // #36475: how much is seen now, for a check of the canvas's alone. Nothing of
  // it is noted: what the page says of its DOM, and when, stays as it was.
  function sayLook(asked) {
    if (!capture.armed || !capture.look) return;
    try {
      var seen = look(false);
      post({ type: "cp-plan-looked", question: asked.question, look: seen.look,
        chars: seen.chars, settled: capture.settled, waiting: capture.waiting });
    } catch (error) {}
  }
  function snapshot() {
    capture.timer = null;
    capture.first = 0;
    capture.told = false;
    if (nested || !capture.armed) return;
    keepPlace();
    var html;
    try { html = serialize(); } catch (error) {}
    // What it said last is older than what the fields hold now (#33634).
    if (!html || html.length > SNAPSHOT_MAX) {
      if (capture.last !== "lost") post({ type: "cp-plan-fields-lost" });
      capture.last = "lost";
      return;
    }
    var states = kitStates(), scroll = scrolls(), fields = "[]";
    // A page they use can move with no scroll to hear: a list drawn anew.
    var left = place || (theirs && (reached || saidChanged) ? scroll : null);
    try { fields = JSON.stringify(changedFields()); } catch (error) {}
    var hasFields = fields !== "[]" && html.length + fields.length <= SNAPSHOT_MAX;
    var unlike = capture.settled && unlikeCopy(scroll);
    var seen = null;
    if (capture.look) try {
      // "now", while it loads: it was clicked. Else once, as it comes to rest.
      var painting = capture.settled ?
        !!capture.paint && !capture.painted && !capture.waiting :
        capture.paint === "now" && !capture.loaded;
      seen = look(painting);
      var as = seen.look + html;
      if (painting && capture.settled) capture.painted = { as: as, paint: seen.paint };
      else if (capture.painted && capture.painted.as === as) seen.paint = capture.painted.paint;
    } catch (error) {}
    var key = html + JSON.stringify(states) + JSON.stringify([scroll, left]) +
      fields + (seen ? seen.look + seen.paint : "") +
      (capture.settled ? "|settled" : "") + (unlike ? "|unlike" : "") +
      (capture.waiting ? "|waiting" : "");
    noteShot(key !== capture.last);
    if (key === capture.last) return;
    capture.last = key;
    var doc = document.documentElement;
    var message = {
      type: "cp-plan-dom-snapshot", html: html, kitStates: states, scroll: scroll,
      width: Math.ceil(doc.scrollWidth), height: lastHeight,
      settled: capture.settled, shot: shotBase + shotCount
    };
    if (unlike) message.unlike = true;
    if (capture.waiting) message.waiting = true;
    if (seen) { message.look = seen.look; message.chars = seen.chars; }
    if (seen && seen.paint) message.paint = seen.paint;
    if (hasFields) message.fields = JSON.parse(fields);
    if (left) message.place = left;
    // A filled effect (such as a finished fade-in) still changes what the
    // person sees. The static twin disables both playing and filled effects.
    if (capture.checkAnimations && capture.settled) {
      try { message.animationFree = document.getAnimations().length === 0; }
      catch (_) { /* Without confirmation the canvas starts a live frame. */ }
    }
    post(message);
  }
  function snapshotSoon() {
    if (!capture || !capture.armed) return;
    var now = Date.now();
    if (capture.timer !== null) {
      if (now - capture.first >= SNAPSHOT_MAX_WAIT) return;
      clearTimeout(capture.timer);
    } else capture.first = now;
    capture.timer = setTimeout(snapshot, SNAPSHOT_DEBOUNCE);
  }
  // Said at once, not after the debounce: the canvas may let this frame go
  // right after (a replayed tap, then a tap on another page).
  function snapshotNow() {
    if (capture.timer !== null) clearTimeout(capture.timer);
    snapshot();
  }
  function used() {
    if (!capture.armed) return;
    capture.until = Date.now() + 1500;
    snapshotSoon();
  }
  function changed() {
    giveBack();
    armSettle();
    if (!capture.armed) return;
    if (Date.now() < capture.until) snapshotSoon();
    // What comes later is the page's too (#33435). The canvas asks for it when
    // it holds still: a page that never rests (a clock) would say it always.
    // One that waits says it all once it has settled again; one the person used
    // says it too, as it can be let go before, and is not loaded anew (#34110).
    else if (capture.settled && !capture.told &&
      (!capture.waiting || acted || saidChanged || capture.used)) {
      capture.told = true;
      post({ type: "cp-plan-later" });
    }
  }
  function armSettle() {
    if (!capture.loaded || (capture.settled && !capture.quiet)) return;
    if (capture.settleTimer !== null) clearTimeout(capture.settleTimer);
    var left = Math.max(0, capture.settleBy - Date.now());
    left = Math.min(SETTLE_QUIET, left);
    // (Less what the two clocks may round away.)
    capture.settleAt = ticks() + left - 2;
    capture.settleTimer = setTimeout(settle, left);
  }
  function settle() {
    capture.settleTimer = null;
    if (capture.settled && !capture.quiet) return;
    capture.settled = true;
    capture.quiet = false;
    capture.ran = capture.settleAt;
    owed = [];
    capture.waiting = awaitTimers();
    // (Not asked yet, it may still be.)
    if (!capture.waiting && capture.look) waited();
    if (!capture.armed) return;
    if (capture.timer !== null) clearTimeout(capture.timer);
    snapshot();
  }
  function markLoaded() {
    if (capture.loaded) return;
    capture.loaded = true;
    capture.settleBy = Date.now() + SETTLE_MAX;
    capture.limitAt = ticks() + WAIT_MAX;
    armSettle();
  }
  function observeChanges() {
    var root = document.documentElement;
    if (!capture.armed || !root || !window.MutationObserver ||
      capture.root === root) return;
    if (capture.observer) capture.observer.disconnect();
    else capture.observer = new MutationObserver(changed);
    capture.observer.observe(root, { childList: true, subtree: true,
      attributes: true, characterData: true });
    capture.root = root;
  }
  // Loaded: what the page's own scripts drew on load is in, so its DOM is
  // said again; it is said settled once quiet (#30016).
  function onLoaded() {
    markLoaded();
    // After the page's own load listeners, which come after this one.
    setTimeout(function () { giveBack(true); }, 0);
    if (capture.armed) snapshotSoon();
  }
  function startCapture(asked) {
    if (nested) return;
    capture.checkAnimations = asked.checkAnimations === true;
    capture.look = asked.look === true;
    capture.paint = asked.paint;
    var first = !capture.armed;
    capture.armed = true;
    capture.until = Math.max(capture.until, Date.now() + (first ? 3000 : 0));
    // Asked after the page loaded: its quiet window starts now.
    if (document.readyState === "complete") markLoaded();
    // It settled before it was asked.
    if (capture.settled && !capture.waiting) capture.waiting = awaitTimers();
    observeChanges();
    giveBack();
    if (capture.timer !== null) clearTimeout(capture.timer);
    snapshot();
  }
  // Ask for an instant scroll without touching the page's inline styles.
  // Even a temporary CSSOM write can reformat a snapshot or run page code.
  function instantly(target, left, top) {
    var x = Number(left) || 0, y = Number(top) || 0;
    var root = document.documentElement;
    // Pick the legacy path up front. A page can wrap scrollTo and throw
    // after scrolling, so retrying the call could run its hook twice.
    if (typeof target.scrollTo === "function" && root && root.style &&
        "scrollBehavior" in root.style) {
      target.scrollTo({ left: x, top: y, behavior: "instant" });
    } else if (target === window) {
      window.scrollTo(x, y);
    } else {
      target.scrollTop = y;
      target.scrollLeft = x;
    }
  }
  function goTo(scroll) {
    var inner = scroll.inner || [];
    for (var i = 0; i < inner.length && i < 16; i++) {
      var target = inner[i] && inner[i].path ? atPath(inner[i].path) : null;
      if (!target) continue;
      makeOurs(target);
      // A page hook can throw after scrolling. Continue with the other
      // targets and acknowledge the window position without retrying it.
      try { instantly(target, inner[i].left, inner[i].top); }
      catch (error) {}
    }
    // At once, whatever the page's scroll-behavior: where it stands is
    // read just after, and a clipped frame is drawn there.
    if (window.scrollTo) {
      try { instantly(window, scroll.x, scroll.y); }
      catch (error) {}
    }
    scrollSaid = JSON.stringify(scrolls());
  }
  // #33435: where the person left this page, as the canvas gives it back. It is
  // theirs: owed until the page has settled standing there (one that draws its
  // content late is as yet too short), or until they use this frame. A press,
  // theirs or made again here, ends it only by scrolling or changing the page;
  // on a touch screen any use does.
  var place = null, placeEnds = false;
  function stands(scroll) {
    var near = function (a, b) { return Math.abs((a || 0) - (b || 0)) < 1; };
    return near(window.scrollX, scroll.x) && near(window.scrollY, scroll.y) &&
      (scroll.inner || []).every(function (area) {
        var el = atPath(area.path);
        return !!el && near(el.scrollTop, area.top) &&
          near(el.scrollLeft, area.left);
      });
  }
  function keepPlace() {
    if (placeEnds || saidChanged) place = null;
    if (place && !stands(place)) goTo(place);
    if (place && capture.settled && stands(place)) place = null;
  }
  function restore(data) {
    var states = data.kitStates;
    if (states && typeof states === "object") {
      for (var k = 0; k < KIT_PARTS.length; k++) {
        var values = states[KIT_PARTS[k][0]];
        if (!values || !values.length) continue;
        var list = document.querySelectorAll(KIT_PARTS[k][1]), how = KIT_PARTS[k][2];
        for (var n = 0; n < list.length && n < values.length; n++) {
          var on = values[n] === true, el = list[n];
          if (how === "hidden") el.hidden = on;
          else if (how === "open") el.open = on;
          else el.setAttribute("aria-selected", on ? "true" : "false");
        }
      }
    }
    // Before the scroll: what a field brings into the page moves it.
    if (Array.isArray(data.fields)) {
      owed = data.fields.slice(0, MAX_FIELDS).map(function (field) {
        return { path: field.path, kind: field.kind, nth: field.nth,
          of: field.of, value: field.value, el: null };
      });
      giveBack();
      if (capture.settled) owed = [];
    }
    var scroll = data.scroll;
    if (scroll && typeof scroll === "object") {
      place = data.keep === true ? scroll : null;
      theirs = place !== null;
      goTo(scroll);
    }
    // Where the page is scrolled now: a page shorter than the scroll asked
    // for stops short, and a clipped frame is drawn where it stopped.
    post({ type: "cp-plan-restored", scrollY: window.scrollY || 0 });
    kitSay();
    schedule();
  }
  var FOCUSABLE = "input, textarea, select, button, a[href], [tabindex], " +
    "[contenteditable], summary";
  var NOT_TEXT = { button: 1, submit: 1, reset: 1, checkbox: 1, radio: 1,
    image: 1, file: 1, range: 1, color: 1, hidden: 1 };
  function takesText(node) {
    var tag = node.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT")
      return !NOT_TEXT[String(node.type || "text").toLowerCase()];
    return !!node.isContentEditable;
  }
  // The text control a replayed tap focused. When the canvas then hands the
  // focus to this frame, WebKit has refused it (a sandboxed frame takes focus
  // only once the person's tap has reached it), so the control is focused
  // again when this window gains focus: tried for a short while, and only
  // while nothing else here has the focus.
  var replayedFocus = null, replayedAt = 0, refocusing = null;
  // The text field the last click made here put the focus in, and where what
  // was clicked was in the copy it was clicked on.
  var clickedField = null, clickedBox = null;
  function boxOf(el, shot) {
    var box = el.getBoundingClientRect(), left = window.scrollX || 0,
      top = window.scrollY || 0;
    return { shot: shot, left: box.left + left, right: box.right + left,
      top: box.top + top, bottom: box.bottom + top };
  }
  // The person has left the field they had clicked, also one that was to be
  // focused again. One a script gave the focus keeps it.
  function leaveField() {
    var left = clickedField;
    clickedField = clickedBox = replayedFocus = refocusing = null;
    if (left && left.getRootNode().activeElement === left) left.blur();
  }
  function refocusReplayed() {
    var target = replayedFocus;
    replayedFocus = null;
    if (!target || Date.now() - replayedAt > 3000) return;
    refocusing = target;
    var tries = [0, 50, 150, 400], index = 0;
    var attempt = function () {
      if (refocusing !== target) return;
      var active = document.activeElement;
      if (active === target || !target.isConnected) return;
      if (active && active !== document.body && active !== document.documentElement)
        return;
      try { target.focus({ preventScroll: true }); } catch (error) {}
      index += 1;
      if (document.activeElement !== target && index < tries.length)
        setTimeout(attempt, tries[index]);
    };
    attempt();
  }
  // The control a tap on the page's picture was for (#33479), and where in it:
  // the only one of those the picture showed there that is on top here. The
  // press is given to the control itself: at that place in it, laid out here,
  // can be another one inside it.
  // Each one found is kept: the press can change the page it is named by, and
  // what was typed on the picture comes after it.
  var namedOnes = {}, tapNamed = false, typedIn = [], saidAhead = "";
  function keyOf(name) { return [name.path, name.is, name.of].join(); }
  // Before text typed on the picture goes in, which changes the page all these
  // are named by: its fields, and what is tapped after it.
  function nameAhead(data) {
    var controls = data.controls || [], says = pageSays();
    namedOnes = {};
    typedIn = [];
    for (var n = 0; n < controls.length; n++) {
      var el = controlNamed(controls[n], says);
      if (el) namedOnes[keyOf(controls[n])] = el;
      if (el && takesText(el)) typedIn.push(el);
    }
    tapNamed = data.tap === true;
    saidAhead = tapNamed ? pageSays(typedIn) : "";
  }
  function pointOn(controls) {
    var found = [], ahead = tapNamed;
    var says = controls.length && !ahead ? pageSays() : "";
    tapNamed = false;
    if (!ahead) namedOnes = {};
    // A page can put another row in the same button for what was typed.
    else if (pageSays(typedIn) !== saidAhead) return null;
    for (var n = 0; n < controls.length; n++) {
      var tap = controls[n];
      var el = ahead ? namedOnes[keyOf(tap)] : controlNamed(tap, says);
      if (!el) return null;
      namedOnes[keyOf(tap)] = el;
      var boxes = el.getClientRects(), same = boxes.length === tap.boxes;
      var box = boxes[same ? tap.box : 0];
      if (!box) continue;
      var x = box.left + box.width * (same ? Number(tap.x) : 0.5),
        y = box.top + box.height * (same ? Number(tap.y) : 0.5);
      var on = document.elementFromPoint(x, y);
      if (on && (on === el || el.contains(on)))
        found.push({ el: el, x: x, y: y });
    }
    return found.length === 1 ? found[0] : null;
  }
  // #33435: a frame just loaded can still be 0 by 0 (WebKit on Linux), and
  // nothing is found under a tap in it. The tap waits until the frame has its
  // size, and what the canvas asks after it waits behind it, so that a second
  // tap or what is typed does not come first. The same tap sent again (its
  // step; a live click has none) takes the place of the one that waits. One
  // as old as the canvas waits for (PLAN_TAP_REPLAY_MS) finds nothing: the
  // page is shown by then.
  var TAP_LOOK = 16, TAP_LOOKS = 30, TAP_OLD = 1500;
  var behindTap = null, tapWaited = false;
  function waitBehindTap(data) {
    if (data.type === "cp-plan-replay-tap" && data.step)
      for (var i = 0; i < behindTap.length; i++) {
        var each = behindTap[i].data;
        if (each.type === data.type && each.step === data.step) {
          behindTap[i] = { data: data, at: Date.now() };
          return;
        }
      }
    behindTap.push({ data: data, at: Date.now() });
  }
  function waitForSize(tap) {
    var looks = 0;
    behindTap = [{ data: tap, at: Date.now() }];
    var look = function () {
      looks += 1;
      if (window.innerWidth === 0 && looks < TAP_LOOKS &&
        Date.now() - behindTap[0].at <= TAP_OLD) {
        setTimeout(look, TAP_LOOK);
        return;
      }
      var all = behindTap;
      behindTap = null;
      tapWaited = true;
      try {
        for (var i = 0; i < all.length; i++) {
          var data = all[i].data;
          if (data.type === "cp-plan-replay-tap")
            replayTap(data, Date.now() - all[i].at > TAP_OLD);
          else take(data);
        }
      } finally { tapWaited = false; }
    };
    setTimeout(look, TAP_LOOK);
  }
  // \`double\` (#33435): the second press of a double click, and how many clicks
  // of it this page has yet to get. The double click comes after its answer:
  // the canvas is done with the tap by then, and starts Edit on it (#22712).
  // \`on\` (#33435): made on the copy after a click this page was sent unseen.
  // It is made only if the page shows what it did before that one, and says at
  // its place what the copy said there (clickedOn.ts). The same button again is
  // no exception: a person who sees nothing happen and clicks again wants one.
  // A field that takes text is one: a form marks the field it is in, and what
  // is typed next would go into the one before.
  var unseen = null;
  function showing() {
    // What a script puts in a field no person can type in is no mutation.
    var fixed = Array.prototype.map.call(
      document.querySelectorAll("input[readonly],textarea[readonly],:disabled"),
      function (el) { return own(el, "value"); });
    return JSON.stringify([scrolls(), fixed]) +
      (document.body ? own(document.body, "innerText") : "");
  }
  // The text fields by their place in each copy of the page. The canvas names
  // the one a click or a Tab is for by its place in the copy it shows, and says
  // that copy's number: the page can have moved since. A copy not of this
  // document has none, and is the page as it was before what is first done to
  // it. Of the numbered ones, the last SHOTS are kept, and the one last named,
  // which the canvas holds while the person types; one past that finds nothing.
  // None keeps alive what the page has drawn anew since; where a page cannot
  // say so of an element, only the newest two hold theirs.
  var SHOTS = 20, shotBase = Math.floor(Math.random() * 1e9) * 1e6;
  var shotCount = 0, shotNamed = 0, shots = {}, firstCopy = null, firstTyped = false;
  var weak = typeof WeakRef === "function";
  function noteFields() {
    var all = textFields(), note = { at: {}, of: all.length }, places = new Map();
    // As \`pathOf\`, but each parent's children are counted once.
    function placeOf(el) {
      if (el === document.body) return "";
      if (!places.has(el)) {
        var up = own(el, "parentElement"), place = up ? placeOf(up) : null;
        if (place === null) return null;
        kidsOf(up).forEach(function (kid, nth) {
          places.set(kid, place ? place + "," + nth : String(nth));
        });
      }
      return places.has(el) ? places.get(el) : null;
    }
    all.forEach(function (el, nth) {
      var place = placeOf(el);
      if (place) note.at[place] =
        { el: weak ? new WeakRef(el) : el, kind: fieldKind(el), nth: nth };
    });
    return note;
  }
  function noteShot(another) {
    if (another) shotCount += 1;
    shots[shotCount] = noteFields();
    if (shotCount - SHOTS !== shotNamed) delete shots[shotCount - SHOTS];
    var older = !weak && shots[shotCount - 2];
    if (older) for (var place in older.at) older.at[place].el = null;
  }
  function shotOf(data) {
    var shot = Number(data.shot) - shotBase;
    if (!(shot > 0 && shot <= shotCount)) return 0;
    if (shotNamed !== shot && shotNamed <= shotCount - SHOTS) delete shots[shotNamed];
    return (shotNamed = shot);
  }
  function copiedAt(path, shot) {
    var note = shot ? shots[shot] : firstCopy;
    if (!note) return shot ? null : atPath(path);
    var was = note.at[path.join()];
    if (!was) return atPath(path);
    var el = weak ? was.el.deref() : was.el;
    if (el && el.isConnected) return el;
    // Drawn anew: the one in its turn. Where there are more fields now, or
    // fewer: the only one that says the same, if it was the only one.
    var all = textFields(), alike = function (each) { return each === was.kind; };
    el = all.length === note.of ? all[was.nth] : null;
    if (all.length !== note.of && was.kind && was.kind.slice(-3) !== ":||" &&
      Object.keys(note.at).filter(function (at) {
        return alike(note.at[at].kind);
      }).length === 1) {
      var same = all.filter(function (each) { return alike(fieldKind(each)); });
      if (same.length === 1) el = same[0];
    }
    return el && fieldKind(el) === was.kind ? el : null;
  }
  // The page is watched from a click on. One on a button may be there to change
  // it: after that, any change counts. One on a field a person types in is not:
  // then only what is at a control itself does (\`controls\`), and never what
  // the page does with a letter they type.
  function watchUnseen(typed) {
    if (unseen && unseen.watch) unseen.watch.disconnect();
    var seen = unseen = { changed: false, shown: typed ? "" : showing(),
      controls: typed ? noteControls() : null, near: [], mine: [], letter: false,
      watch: null };
    if (!window.MutationObserver) { seen.changed = true; return; }
    seen.look = function (records) {
      if (seen.letter && seen.mine.length < 500)
        records.forEach(function (each) { seen.mine.push(each.target); });
      if (seen.changed || seen.letter) return;
      records = records.filter(function (each) {
        return differs([each]) && (!typed || each.type !== "attributes" ||
          SAYS.test(each.attributeName)); });
      if (typed) records.forEach(function (each) { seen.near.push(each.target); });
      if (typed ? seen.near.length < 500 : !records.length) return;
      seen.changed = true;
      seen.near = [];
      seen.watch.disconnect();
    };
    seen.watch = new MutationObserver(seen.look);
    (function watch(root) {
      seen.watch.observe(root, { childList: true, subtree: true,
        characterData: true, attributes: true, attributeOldValue: true });
      root.querySelectorAll("*").forEach(function (el) {
        var inner = own(el, "shadowRoot");
        if (inner) watch(inner);
      });
    })(document);
  }
  var SAYS = /^(type|aria-label|title|placeholder|alt|value|src|disabled|hidden)$/;
  function changedUnseen() {
    if (unseen.watch) unseen.look(unseen.watch.takeRecords());
    return unseen.changed;
  }
  // What the page does as it handles a letter's \`input\` event, and in the
  // promises it settles there (as frameworks draw). No timer or request runs in
  // between. One whose end is not heard leaves \`letter\` on: nothing is made.
  var typing = false;
  function onLetter(event) {
    var seen = unseen, turns = 16;
    if (!seen || !seen.controls || seen.letter ||
      !(typing || event.isTrusted === true) || changedUnseen()) return;
    seen.letter = true;
    afterListeners(event, function end() {
      if (turns-- > 0) { Promise.resolve().then(end); return; }
      seen.look(seen.watch.takeRecords());
      seen.letter = false;
    });
  }
  function placeOn(el) {
    var box = callOwn(el, "getBoundingClientRect");
    return [box.left + window.scrollX, box.top + window.scrollY, box.width,
      box.height].map(Math.round).join();
  }
  function noteControls() {
    var note = new Map();
    document.querySelectorAll(PRESSED_ON).forEach(function (el) {
      note.set(el, { own: ownOf(el), place: placeOn(el) });
    });
    return note;
  }
  // Whether it is the very control that was there at the click on the field, and
  // says what the person saw, or did before they typed. In its place, unless it
  // alone said that and still does: then a letter may have moved it. Of some
  // that say the same, only beside the words the person saw. Words beside it
  // that no letter changed are another item's.
  function sameControl(control, on, now) {
    var was = unseen.controls.get(control), up = own(control, "parentElement");
    function beside(each) { return callOwn(up, "contains", each); }
    if (!was || changedUnseen() || unseen.letter || now.off ||
      now.ticked !== on.ticked ||
      (now.own !== on.own && was.own !== on.own) ||
      unseen.near.some(beside) ||
      (now.around !== on.around && !unseen.mine.some(beside))) return false;
    var alike = 0;
    unseen.controls.forEach(function (each) { if (each.own === was.own) alike++; });
    if (placeOn(control) !== was.place)
      return alike === 1 && now.own === on.own;
    return alike === 1 || (now.own === on.own && now.around === on.around &&
      now.which === on.which && now.among === on.among);
  }
  function stillThere(on, el) {
    var now = clickedOn(el);
    if (!now || !unseen) return false;
    var control = callOwn(el, "closest", PRESSED_ON);
    var field = callOwn(el, "closest", FOCUSABLE);
    var types = !!field && takesText(field) && !own(field, "readOnly");
    if (unseen.controls && control && !types) return sameControl(control, on, now);
    if (now.own !== on.own || now.off !== on.off || now.ticked !== on.ticked ||
      now.which !== on.which || now.around !== on.around) return false;
    return types || (!changedUnseen() && !unseen.near.length && now.among === on.among &&
      (!!unseen.controls || showing() === unseen.shown));
  }
  function replayTap(data, late) {
    if (window.innerWidth === 0 && !tapWaited) { waitForSize(data); return; }
    var made = pressOn(data, late);
    // The two presses of one double click go to one place, whatever the first
    // changes, as in a page that is shown.
    if (data.double === 2 && made) made = pressOn(data, late, true);
    post({ type: "cp-plan-replayed", step: data.step, hit: !!made });
    if (made && data.double) made();
    schedule();
    used();
  }
  // Presses and clicks what the tap is on; gives what double clicks it, or null
  // where there is nothing.
  function pressOn(data, late, again) {
    // A live click intercepted by the wheel latch (step zero) is already
    // in viewport coordinates. A twin supplies a document point instead.
    var live = data.step === 0;
    var x = Number(data.x) - (live ? 0 : window.scrollX || 0),
      y = Number(data.y) - (live ? 0 : window.scrollY || 0);
    var point = null;
    if (data.controls) {
      point = document.elementFromPoint ? pointOn(data.controls) : null;
      x = point ? point.x : NaN;
      y = point ? point.y : NaN;
    }
    var el = late ? null : point ? point.el :
      isFinite(x) && isFinite(y) && document.elementFromPoint ?
      document.elementFromPoint(x, y) : null;
    var shot = shotOf(data);
    if (!late && !again && data.on && !(el && stillThere(data.on, el))) {
      el = null;
      // One more on that field, which has moved away, is no leaving it.
      if (!clickedBox || clickedBox.shot !== shot ||
        data.x < clickedBox.left || data.x > clickedBox.right ||
        data.y < clickedBox.top || data.y > clickedBox.bottom) leaveField();
    }
    var field = el && callOwn(el, "closest", FOCUSABLE);
    if (field && !takesText(field)) field = null;
    // Neither takes the focus, so the field before would keep it.
    if (data.on && el &&
      (own(el, "shadowRoot") || (field && callOwn(field, "matches", ":disabled"))))
      leaveField();
    // A disabled button hears no mouse and no click, nor does what is around
    // it, wherever in it a person presses. One made from script on what is
    // in it, as an icon, would reach them all.
    var off = !!el && !!callOwn(el, "closest", "button:disabled");
    // In an open shadow root, what is pressed is what is there. The copy says
    // only what holds the root, so not for a click that is compared with it.
    // Only ever further in: a root can answer with what is outside it.
    for (var root = el && !data.on && own(el, "shadowRoot"); root;) {
      var deep = root.elementFromPoint(x, y);
      if (!deep || !root.contains(deep)) break;
      el = deep;
      off = off || !!callOwn(el, "closest", "button:disabled");
      root = own(el, "shadowRoot");
    }
    if (el) {
      var typed = !!field && !own(field, "readOnly");
      if (!live && !again && !data.on && data.double !== 1) {
        // (What was typed before this click has gone in already.)
        if (!firstTyped) firstCopy = noteFields();
        firstTyped = false;
        watchUnseen(typed);
      } else if (!live && !again && data.on && unseen.controls && !typed)
        watchUnseen(false);
      // Only a control that takes text is focused (so its keyboard opens):
      // focus given from script to a button or link draws a focus ring in a
      // frame nobody has touched, which a real tap never does.
      // A tap whose field the canvas keeps as its proxy (#30096) focuses
      // nothing here: the person types in the canvas's copy of it.
      var focus = data.focus !== false ? callOwn(el, "closest", FOCUSABLE) : null;
      if (focus && focus.focus && takesText(focus) &&
        !callOwn(focus, "matches", ":disabled")) {
        clickedBox = boxOf(focus, shot);
        try { focus.focus({ preventScroll: true }); } catch (error) {}
        // Typing goes on after a rich text's own, as it does in a field. Only
        // once this frame has the focus: a selection a script places in a
        // frame that has not takes it in WebKit, which then types into a
        // region a first tap meant to leave to its frame (#30096).
        if (!editsValue(focus) && window.getSelection)
          try {
            if (document.hasFocus()) {
              window.getSelection().selectAllChildren(focus);
              window.getSelection().collapseToEnd();
            }
          } catch (error) {}
        clickedField = replayedFocus = focus;
        replayedAt = Date.now();
      }
      var init = { bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, button: 0, buttons: 1 };
      for (var held in data.keys) init[held] = true;
      var fire = function (Type, name, extra) {
        if (typeof Type !== "function" || (off && Type === window.MouseEvent))
          return;
        var options = {};
        for (var key in init) options[key] = init[key];
        for (var more in extra) options[more] = extra[more];
        try {
          return callOwn(el, "dispatchEvent", new Type(name, options));
        } catch (error) {}
      };
      var pointer = { pointerId: 1, isPrimary: true, pointerType: "touch" };
      var stood = JSON.stringify(scrolls());
      replaying = true;
      var stopped = fire(window.PointerEvent, "pointerdown", pointer) === false;
      // A press on what takes no text leaves the field before, as a browser's
      // does, unless the page cancels it (a button that keeps the caret). Its
      // own label gives it the focus again.
      var kept = fire(window.MouseEvent, "mousedown", {}) === false || stopped;
      var on = callOwn(el, "closest", FOCUSABLE), of = callOwn(el, "closest", "label");
      if (!live && !kept && !(on && takesText(on)) &&
        !(of && of.control === clickedField)) leaveField();
      fire(window.PointerEvent, "pointerup", pointer);
      fire(window.MouseEvent, "mouseup", { buttons: 0 });
      replayingLiveClick = live;
      // A click on a label puts the focus in its field, also where the form is
      // in something that can have the focus itself.
      var label = !(focus && takesText(focus)) && callOwn(el, "closest", "label");
      var labelBox = label && boxOf(label, shot);
      noteHeld();
      var stand = letStand();
      personActs = true;
      try {
        // An SVG part has no click of its own (#34808), and one made that way
        // holds no key. (A disabled control answers none made from an event.)
        if (!off && own(el, "click") &&
          (!data.keys || callOwn(el, "matches", ":disabled"))) callOwn(el, "click");
        else fire(window.MouseEvent, "click", { buttons: 0 });
      } finally {
        replayingLiveClick = personActs = replaying = false;
      }
      followHeld();
      if (labelBox && label.control && takesText(label.control) &&
        label.getRootNode().activeElement === label.control) {
        clickedField = label.control;
        clickedBox = labelBox;
      }
      stand();
      if (JSON.stringify(scrolls()) !== stood) reached = placeEnds = true;
      snapshotNow();
    }
    return el ? function () {
      personActs = replaying = true;
      try {
        fire(window.MouseEvent, "dblclick", { buttons: 0, detail: 2 });
      } finally { personActs = replaying = false; }
    } : null;
  }
  // ---- The canvas's proxy field (#30096) --------------------------------
  // WebKit lets a sandboxed frame take focus only once the person has
  // touched it, and iOS opens its keyboard only for a focus given in a real
  // tap; a first tap on a twin landed on the canvas. So the canvas focuses
  // its twin's own copy of the field in that tap, and keeps it over this
  // frame's field as the person types: it says the field ("cp-plan-proxy-
  // begin", by the same path the scroll uses), then each value, caret and
  // composition ("cp-plan-proxy-input"), and the end ("cp-plan-
  // proxy-end"). The field here takes each as typing does: its value set
  // and an input event, a change at the end, so the page's scripts react.
  // It says back where the field is and what it holds ("cp-plan-proxy-sync",
  // at most once a frame, when either changes: a script may reformat it),
  // or that it is gone ("cp-plan-proxy-missing").
  var proxy = null;
  function proxyRect(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
  function editsValue(el) {
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA";
  }
  function proxyValue(el) {
    return editsValue(el) ? String(el.value) : String(el.innerHTML);
  }
  function setProxyValue(el, value) {
    if (!editsValue(el)) { el.innerHTML = value; return; }
    // The prototype's own setter: a framework that tracks the value it set
    // (React's controlled inputs) then sees this as the person's typing.
    var proto = el.tagName === "INPUT" ? window.HTMLInputElement :
      window.HTMLTextAreaElement;
    var own = proto && Object.getOwnPropertyDescriptor(proto.prototype, "value");
    if (own && own.set) own.set.call(el, value); else el.value = value;
  }
  function proxySelect(el, data) {
    var start = Number(data.selectionStart), end = Number(data.selectionEnd);
    if (!isFinite(start) || !isFinite(end)) return;
    // An editable region's caret stays the proxy's: placing a selection in
    // it from script would focus it, taking the focus off the proxy.
    if (!editsValue(el)) return;
    try { el.setSelectionRange(start, end); } catch (error) {}
  }
  // Whether the field takes this edit the way typing would: an editor that
  // cancels beforeinput writes its own DOM, which a proxy cannot speak to.
  function proxyAllows(el, inputType, data) {
    if (editsValue(el)) return true;
    var InputEventType = window.InputEvent || window.Event;
    var before;
    try {
      before = new InputEventType("beforeinput", { bubbles: true,
        cancelable: true, composed: true, inputType: inputType || "insertText",
        data: typeof data === "string" ? data : null });
    } catch (error) { return true; }
    el.dispatchEvent(before);
    return !before.defaultPrevented;
  }
  function proxyInputEvent(el, inputType, data) {
    var InputEventType = window.InputEvent || window.Event;
    try {
      el.dispatchEvent(new InputEventType("input", { bubbles: true,
        composed: true, inputType: inputType || "insertText",
        isComposing: !!proxy && proxy.composing !== null,
        data: typeof data === "string" ? data : null }));
    } catch (error) {}
  }
  // The start, a step or the end of a composition (an IME's), as a browser
  // says it: a page leaves its field alone meanwhile (#33904).
  function proxyComposes(name, data) {
    var el = proxy.el, text = typeof data === "string" ? data : "";
    proxy.composing = name === "end" ? null : text;
    try {
      el.dispatchEvent(new window.CompositionEvent("composition" + name,
        { bubbles: true, cancelable: name === "start", composed: true,
          data: name === "start" ? "" : text }));
    } catch (error) {}
  }
  function proxyComposed(data) {
    if (proxy && proxy.composing !== null)
      proxyComposes("end", typeof data === "string" ? data : proxy.composing);
  }
  function proxyMissing(reason) {
    var id = proxy ? proxy.id : 0;
    proxyStop();
    post({ type: "cp-plan-proxy-missing", reason: reason, id: id });
  }
  function proxySay(ended) {
    if (!proxy) return;
    var el = proxy.el;
    var message = { type: "cp-plan-proxy-sync", rect: proxyRect(el),
      value: proxyValue(el), seq: proxy.seq, id: proxy.id };
    var key = JSON.stringify(message);
    if (!ended && key === proxy.said) return;
    proxy.said = key;
    if (ended) message.ended = true;
    post(message);
  }
  function proxyTick() {
    if (!proxy) return;
    proxy.timer = null;
    if (!proxyThere()) { proxyMissing("gone"); return; }
    proxySay(false);
    proxy.timer = window.requestAnimationFrame ?
      window.requestAnimationFrame(proxyTick) : setTimeout(proxyTick, 50);
  }
  // A press in this page while the proxy is in use: the person tapped
  // elsewhere on the design (a touch need make no click or focus here).
  function proxyUsed() {
    if (!proxy) return;
    proxy.pressed = true;
    post({ type: "cp-plan-proxy-used" });
  }
  // The focus look the canvas's proxy has (#30096), drawn by this page's
  // own elements while it lasts, as inline styles: each element's own
  // inline value kept, and put back when it ends.
  var PROXY_LOOK = ${JSON.stringify(PLAN_PROXY_LOOK)};
  // Each look is [element, name, its own value, its own priority, its own
  // style attribute, the value the look set]. Put back on \`target\` (the
  // element, or its copy in a snapshot) only where the look's value still
  // stands: a value the page itself wrote since is the page's.
  function unlookOn(target, look) {
    if (target.style.getPropertyValue(look[1]) !== look[5] ||
      target.style.getPropertyPriority(look[1]) !== "important") return;
    if (look[2]) target.style.setProperty(look[1], look[2], look[3]);
    else target.style.removeProperty(look[1]);
    if (look[4] === null && !target.getAttribute("style"))
      target.removeAttribute("style");
  }
  function proxyUnlook() {
    if (!proxy) return;
    var looks = proxy.looks;
    proxy.looks = [];
    for (var n = looks.length - 1; n >= 0; n--) {
      try { unlookOn(looks[n][0], looks[n]); } catch (error) {}
    }
  }
  function proxyLook(data) {
    if (!proxy || Number(data.id) !== proxy.id) return;
    proxyUnlook();
    var list = data.looks && data.looks.length !== undefined ? data.looks : [];
    for (var n = 0; n < list.length && n < 61; n++) {
      var each = list[n] || {};
      var path = each.path;
      var el = path && path.length !== undefined && path.length <= 64 ?
        atPath(path) : null;
      if (!el || !el.style || typeof each.style !== "object" || !each.style)
        continue;
      for (var p = 0; p < PROXY_LOOK.length; p++) {
        var name = PROXY_LOOK[p], value = each.style[name];
        if (typeof value !== "string" || value.length > 300) continue;
        var look = [el, name, el.style.getPropertyValue(name),
          el.style.getPropertyPriority(name), el.getAttribute("style"), null];
        try { el.style.setProperty(name, value, "important"); } catch (error) {}
        // As the element says it back (an engine may write it its own way).
        look[5] = el.style.getPropertyValue(name);
        proxy.looks.push(look);
      }
    }
  }
  // The change a browser says as a press takes the focus from a field: before
  // the page hears of the click, which may send what was typed.
  function proxyChange() {
    proxyComposed();
    if (!proxy || !proxy.typed) return;
    var el = proxy.el;
    proxy.typed = false;
    if (proxyValue(el) === proxy.changed) return;
    proxy.changed = proxyValue(el);
    noteHeld();
    try { el.dispatchEvent(new Event("change", { bubbles: true })); }
    catch (error) {}
    followHeld();
  }
  function proxyStop() {
    window.removeEventListener("pointerdown", proxyUsed, true);
    window.removeEventListener("mousedown", proxyChange, true);
    proxyUnlook();
    proxyComposed();
    if (!proxy) return;
    if (proxy.timer !== null) {
      if (window.cancelAnimationFrame) window.cancelAnimationFrame(proxy.timer);
      clearTimeout(proxy.timer);
    }
    proxy = null;
  }
  var PROXY_DRAWN = ${JSON.stringify(PLAN_PROXY_DRAWN)};
  // How the field is drawn here, for a stand-in with none of this page's CSS:
  // with what is behind a see-through one, and its placeholder.
  function proxyDrawn(el) {
    var style = getComputedStyle(el), out = {}, behind = "";
    for (var n = 0; n < PROXY_DRAWN.length; n++)
      out[PROXY_DRAWN[n]] = style.getPropertyValue(PROXY_DRAWN[n]);
    for (var up = el.parentElement; up && !behind; up = up.parentElement) {
      var color = getComputedStyle(up).backgroundColor;
      if (/^rgb\\(/.test(color)) behind = color;
    }
    return { style: out, behind: behind,
      placeholder: String(el.getAttribute("placeholder") || "").slice(0, 300),
      placeholderColor: getComputedStyle(el, "::placeholder").color };
  }
  // The part of a search field its clear button takes while it has text, 0 at
  // its left edge and 1 at its right, or null: as twinTextProxy.ts has it.
  function searchClear(el) {
    if (el.tagName !== "INPUT" || el.type !== "search" || !canStyle())
      return null;
    var had = Array.prototype.slice.call(document.adoptedStyleSheets);
    var sheet = new window.CSSStyleSheet(), own = 0;
    var field = "input[type=search]:not(#a#a#a)";
    var button = field + "::-webkit-search-cancel-button";
    function size(name, css, more) {
      sheet.replaceSync(field + "{transition:none!important;" + css + "}" +
        (more || ""));
      return el[name];
    }
    document.adoptedStyleSheets = had.concat(sheet);
    try {
      if (proxyValue(el)) {
        var wide = "letter-spacing:9999px!important";
        own = size("scrollWidth", wide) - size("scrollWidth", wide,
          button + "{display:none!important}");
      } else if (size("offsetHeight", "height:auto!important;max-height:none!important",
        button + "{height:999px!important}") > 900) own = 16;
      size("offsetWidth", "");
    } finally { document.adoptedStyleSheets = had; }
    var style = getComputedStyle(el), width = el.offsetWidth;
    if (own < 3 || own > width) return null;
    var from = style.direction === "rtl" ?
      (parseFloat(style.borderLeftWidth) || 0) +
        (parseFloat(style.paddingLeft) || 0) :
      width - own - (parseFloat(style.borderRightWidth) || 0) -
        (parseFloat(style.paddingRight) || 0);
    return [from / width, (from + own) / width];
  }
  function canStyle() {
    return !!document.adoptedStyleSheets && !!window.CSSStyleSheet &&
      !!window.CSSStyleSheet.prototype.replaceSync;
  }
  function textFields() {
    return Array.prototype.slice.call(
      document.querySelectorAll("input, textarea"));
  }
  // Whether the proxy's field is there. A page may draw it anew as it sends
  // (#33904): of the fields not there before, the one in its place, or the only
  // one of its kind, takes what is typed from then on.
  function proxyThere() {
    if (!proxy || proxy.el.isConnected) return !!proxy;
    var all = textFields(), same = all.filter(function (each) {
      return proxy.fields.indexOf(each) < 0 && proxy.kind &&
        fieldKind(each) === proxy.kind && editsValue(each) &&
        !each.disabled && !each.readOnly;
    });
    var at = same.indexOf(proxy.path && atPath(proxy.path));
    var el = at >= 0 ? same[at] : same.length === 1 ? same[0] : null;
    if (!el) return false;
    proxyUnlook();
    proxy.el = el;
    proxy.fields = all;
    proxy.apart = true;
    proxy.changed = proxyValue(el);
    return true;
  }
  function proxyBegin(data) {
    proxyStop();
    // Typed before the first click is made here, and the page may answer it.
    if (!firstCopy) {
      firstCopy = noteFields();
      firstTyped = true;
      watchUnseen(true);
    }
    var kept = data.control && namedOnes[keyOf(data.control)];
    var el = kept && kept.isConnected ? kept :
      data.control ? controlNamed(data.control) :
      data.path && data.path.length !== undefined && data.path.length <= 64 ?
      copiedAt(Array.prototype.slice.call(data.path), shotOf(data)) : null;
    // (Never an editable region: its markup stays here.)
    if (el && !editsValue(el)) el = null;
    if (!el || !takesText(el) || el.disabled || el.readOnly) {
      post({ type: "cp-plan-proxy-missing", reason: "none",
        id: Number(data.id) || 0 });
      return;
    }
    if (!proxyAllows(el, "insertText", "")) {
      post({ type: "cp-plan-proxy-missing", reason: "editor",
        id: Number(data.id) || 0 });
      return;
    }
    proxy = { el: el, seq: Number(data.seq) || 0, said: null, timer: null,
      began: proxyValue(el), changed: proxyValue(el), theirs: null,
      apart: false, pressed: false, typed: false, composing: null, taken: null, id: Number(data.id) || 0, looks: [],
      path: pathOf(el), kind: fieldKind(el), fields: textFields() };
    var drawn = null;
    var button = data.control ? searchClear(el) : null;
    if (data.control) try {
      drawn = proxyDrawn(el);
      drawn.clears = !!button || !canStyle();
    } catch (error) {}
    // A tap on its picture, where its clear button is: of the text the page
    // came with, not of one the person has typed there since.
    if (button && proxy.began && !heldByHand(el) && data.clear >= button[0] &&
      data.clear <= button[1]) {
      proxyApply({ value: "", inputType: "deleteContentBackward" });
      if (!proxy) return;
      proxy.began = "";
    }
    window.addEventListener("pointerdown", proxyUsed, true);
    window.addEventListener("mousedown", proxyChange, true);
    if (!proxyApply(data)) return;
    post({ type: "cp-plan-proxy-ready", rect: proxyRect(el),
      value: proxyValue(el), seq: proxy.seq, id: proxy.id, drawn: drawn });
    proxyTick();
  }
  // What the field holds after an edit made on a value the page has changed
  // since (#33904: a Send that empties it): the page's value, with what the
  // person changed at the end, where the page still has what that replaces.
  // The rest was of a text the page took.
  function proxyRebased(now, from, value, inputType) {
    if (inputType === "insertReplacementText") return now;
    // Typed on inside such a text: only what is between its two parts.
    var was = proxyBetween(from), is = proxyBetween(value), around = ["", ""];
    if (was !== null && is !== null) {
      around = proxy.taken;
      from = was;
      value = is;
    }
    var kept = 0, most = Math.min(from.length, value.length);
    while (kept < most && from.charAt(kept) === value.charAt(kept)) kept++;
    // Typed inside a text the page took whole: that alone.
    var after = value.length - (from.length - kept);
    if (now === "" && after > kept && value.slice(after) === from.slice(kept)) {
      proxy.taken = [around[0] + value.slice(0, kept),
        value.slice(after) + around[1], false];
      return value.slice(kept, after);
    }
    var stays = now.length - (from.length - kept);
    if (stays < 0 || now.slice(stays).toLowerCase() !==
      from.slice(kept).toLowerCase()) return now;
    return now.slice(0, stays) + value.slice(kept);
  }
  // What is between the two parts of the text the page took, or null.
  function proxyBetween(text) {
    var taken = proxy.taken, end = taken && text.length - taken[1].length;
    return taken && end >= taken[0].length &&
      text.slice(0, taken[0].length) === taken[0] &&
      text.slice(end) === taken[1] ? text.slice(taken[0].length, end) : null;
  }
  function proxyApply(data) {
    var el = proxy.el, value = typeof data.value === "string" ? data.value : null;
    var from = typeof data.from === "string" ? data.from : null;
    // Typed over a picture, which can't say what the field held (#33478): it
    // goes after that, until the canvas has been told it.
    if (data.append === true) {
      var held = proxy.began.length;
      if (value !== null) value = proxy.began + value;
      if (from !== null) from = proxy.began + from;
      data = { value: value, inputType: data.inputType, data: data.data,
        enter: data.enter, composing: data.composing,
        selectionStart: Number(data.selectionStart) + held,
        selectionEnd: Number(data.selectionEnd) + held };
    }
    // Enter in a textarea: the page's own key listener comes first, and one
    // that takes the key (to send) leaves no new line.
    var enter = value !== null && data.enter && el.tagName === "TEXTAREA";
    var before = proxyValue(el);
    var takes = !enter || (proxyKey(el, "keydown", data.enter) &&
      proxyKey(el, "keypress", data.enter));
    if (enter && proxyThere()) el = proxy.el;
    var composed = proxy.composing !== null;
    if (data.composing === true) {
      if (!composed) proxyComposes("start", data.data);
      proxyComposes("update", data.data);
    }
    // \`from\`: the value the edit was made on. While that is still the last
    // one said, the canvas has not taken a value the page put there since.
    if (value !== null) {
      var now = proxyValue(el), known = from !== null && from === proxy.theirs;
      proxy.theirs = value;
      if (!known) { proxy.apart = false; proxy.taken = null; }
      else if (now !== from && (proxy.pressed || now === ""))
        proxy.apart = true;
      if (enter && now !== before) proxy.apart = true;
      if (!takes) { proxy.apart = true; value = null; }
      else if (known && value === from) value = null;
      else if (proxy.apart) {
        // Emptied while text is composed: what came before that text is what
        // the page took (sent, or nothing where a filter takes no half letter).
        // All after it is said whole while it is composed, as it may drop more.
        // (It may be composed inside that text: up to the caret.)
        var part = -1, composes = composed || data.composing === true;
        if (composes && now === "" && typeof data.data === "string") {
          var caret = Number(data.selectionEnd), end = value.length;
          if (value.slice(0, caret).slice(-data.data.length) === data.data)
            end = caret;
          part = end - data.data.length;
          if (part >= 0 && value.slice(part, end) === data.data)
            proxy.taken = [value.slice(0, part), value.slice(end), true];
        }
        var between = composes && proxy.taken && proxy.taken[2] ?
          proxyBetween(value) : null;
        value = between !== null ? between : part >= 0 ? data.data :
          proxyRebased(now, from, value, data.inputType);
        data = { value: value, inputType: data.inputType, data: data.data,
          enter: data.enter, composing: data.composing,
          selectionStart: value.length, selectionEnd: value.length };
      }
    }
    if (value !== null && value !== proxyValue(el)) {
      if (!proxyAllows(el, data.inputType, data.data)) {
        proxyMissing("editor");
        return false;
      }
      setProxyValue(el, value);
      proxy.typed = true;
      if (fieldKind(el)) changedByHand(el);
      sayChanged();
      proxySelect(el, data);
      typing = true;
      proxyInputEvent(el, data.inputType, data.data);
      typing = false;
      followHeld();
    } else if (!proxy.apart) proxySelect(el, data);
    if (data.composing === false) proxyComposed(data.data);
    if (enter) proxyKey(el, "keyup", data.enter);
    return true;
  }
  function proxyInput(data) {
    if (!proxy) return;
    proxy.seq = Number(data.seq) || proxy.seq;
    if (!proxyThere()) { proxyMissing("gone"); return; }
    if (!proxyApply(data)) return;
    if (!proxyThere()) { proxyMissing("gone"); return; }
    proxySay(false);
  }
  function proxyKey(el, name, held) {
    var KeyboardEventType = window.KeyboardEvent || window.Event;
    var event;
    try {
      event = new KeyboardEventType(name, { bubbles: true, cancelable: true,
        composed: true, key: "Enter", code: "Enter", keyCode: 13, which: 13,
        shiftKey: !!(held && held.shift), altKey: !!(held && held.alt) });
    } catch (error) { return true; }
    return el.dispatchEvent(event);
  }
  // Enter in a one-line field submits its form as a browser does: a click
  // on its default button, else a submit when it is the form's only field.
  function proxySubmit(el) {
    var form = el.form;
    if (!form || el.tagName !== "INPUT") return;
    var button = form.querySelector("button:not([type]), button[type=submit], " +
      "input[type=submit], input[type=image]");
    if (button) { if (!button.disabled) button.click(); return; }
    var fields = form.querySelectorAll("input"), text = 0;
    for (var n = 0; n < fields.length; n++) if (takesText(fields[n])) text += 1;
    if (text === 1) {
      try {
        if (form.requestSubmit) form.requestSubmit(); else form.submit();
      } catch (error) {}
    }
  }
  // Tab in the proxy (#30096): the focus goes on from this page's field,
  // to the next (or, with Shift, the previous) control in its tab order.
  function proxyTab(el, back) {
    var all = document.querySelectorAll("a[href], button, input, select, " +
      "textarea, [tabindex], [contenteditable]"), order = [];
    for (var n = 0; n < all.length; n++) {
      var each = all[n];
      if (each.disabled || each.getAttribute("tabindex") === "-1") continue;
      if (each.tagName === "INPUT" && String(each.type).toLowerCase() ===
        "hidden") continue;
      if (each.getClientRects && !each.getClientRects().length) continue;
      order.push(each);
    }
    var at = order.indexOf(el), next = order[at + (back ? -1 : 1)];
    if (at < 0 || !next) return;
    try { next.focus(); } catch (error) {}
  }
  function proxyEnd(data) {
    if (!proxy) {
      post({ type: "cp-plan-proxy-sync", rect: { x: 0, y: 0, width: 0,
        height: 0 }, value: "", seq: Number(data.seq) || 0, ended: true,
        id: Number(data.id) || 0 });
      return;
    }
    proxy.seq = Number(data.seq) || proxy.seq;
    if (data.commit !== false && proxyThere()) {
      fieldsActed = true;
      if (proxyApply(data) && proxyThere()) {
        var el = proxy.el;
        proxyChange();
        if (data.key === "Enter") {
          var go = proxyKey(el, "keydown") && proxyKey(el, "keypress");
          proxyKey(el, "keyup");
          if (go) proxySubmit(el);
        }
        if (data.key === "Tab" || data.key === "ShiftTab")
          proxyTab(el, data.key === "ShiftTab");
      }
    }
    if (!proxy) return;
    proxySay(true);
    proxyStop();
    used();
    // The person has left the field, as a change says.
    snapshotWaiting();
  }
  var alive = false;
  function probe() { alive = true; }
  // Every listener is on the window and a named function, so binding twice
  // adds none twice; a rewrite of the page (document.open) erases them all.
  // The page's own window gaining or losing the focus (an input, a
  // selection): the host's document does not always see focus move from
  // one frame to another, so the page says so itself.
  // From the events, not document.hasFocus() (which an emulated or embedded
  // window may always answer true): gaining it (focus, focusin) or losing it
  // (blur, focusout), the last before the focus settles winning, so moving
  // from one input to the next in the page stays focused. Said only when it
  // changes.
  // Said with whether that focus is in a field that takes text (#33634): only
  // someone who may be typing holds the live place against a mouse at rest.
  // A field keeps it while the person is in another app or window.
  var saidFocus = null, saidTyping = false, focusTimer = null, focusNow = false;
  function typingNow() {
    var el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement)
      el = el.shadowRoot.activeElement;
    if (!el) return false;
    // What has the focus inside a frame of the page's own is not known here.
    return el.tagName === "IFRAME" ||
      (takesText(el) && el.disabled !== true && el.readOnly !== true);
  }
  function sayFocus() {
    focusTimer = null;
    var typing = typingNow();
    if (focusNow === saidFocus && typing === saidTyping) return;
    saidFocus = focusNow;
    saidTyping = typing;
    post({ type: "cp-plan-focus", focused: focusNow, typing: typing });
  }
  // Something in the page took the focus, not just its window: said once
  // until the window loses it (the host's own ring then goes, #33435).
  var saidWithin = false;
  function sayFocusWithin(event) {
    if (event.type === "blur" && event.target === window) saidWithin = false;
    var at = event.type === "focusin" ? event.target : null;
    if (saidWithin || !at || at.nodeType !== 1 || at === document.body ||
      at === document.documentElement) return;
    saidWithin = true;
    post({ type: "cp-plan-focus-within" });
  }
  function onFocusEvent(event) {
    if (event.type === "focus" && event.target === window) refocusReplayed();
    if (event.type === "focusout") repaintFocusRing();
    sayFocusWithin(event);
    focusNow = event.type === "focus" || event.type === "focusin";
    if (event.type === "blur" && event.target === window) snapshotWaiting();
    if (focusTimer === null) focusTimer = setTimeout(sayFocus, 0);
  }
  // #30019: iOS WebKit leaves its own focus ring's last stroke on screen
  // when the focus leaves a field it moved back to (the keyboard's next,
  // then previous, then Done) in a scaled frame, until the frame is drawn
  // again. A compositing nudge redraws the page: the body is its own layer
  // for two frames, after the focus moves and again once the ring's
  // animation is over. Nothing laid out changes, and the body's style is
  // put back as it was (a style the page wrote meanwhile stays). Not when
  // the page gives the body a will-change of its own.
  // The body's style attribute before the nudge (for a DOM said meanwhile).
  var REPAINT_RING_MS = 450, ringNudges = 0, ringOwn = null;
  function nudgeRepaint() {
    var body = document.body;
    if (!body || !body.style || ringNudges > 0 ||
      body.style.getPropertyValue("will-change")) return;
    var own = body.getAttribute("style");
    ringOwn = own;
    ringNudges += 1;
    body.style.setProperty("will-change", "opacity");
    nextFrame(function () {
      nextFrame(function () {
        ringNudges -= 1;
        if (body.style.getPropertyValue("will-change") !== "opacity") return;
        body.style.removeProperty("will-change");
        if (own === null && !body.getAttribute("style"))
          body.removeAttribute("style");
      });
    });
  }
  function nextFrame(act) {
    if (window.requestAnimationFrame) window.requestAnimationFrame(act);
    else setTimeout(act, 16);
  }
  function repaintFocusRing() {
    if (!coarse || !coarse.matches) return;
    nextFrame(nudgeRepaint);
    setTimeout(nudgeRepaint, REPAINT_RING_MS);
  }
  function arm() {
    // A page rewritten once the person has acted in it may be their doing.
    if (acted) sayChanged();
    window.addEventListener("cp-plan-bridge-probe", probe);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    ["gesturestart", "gesturechange", "gestureend"].forEach(function (name) {
      window.addEventListener(name, onGesture, { capture: true, passive: false });
    });
    window.addEventListener("message", onMessage);
    window.addEventListener("click", onClick, true);
    ["pointerdown", "mousedown"].forEach(function (name) {
      window.addEventListener(name, onPressStart, true);
    });
    ["pointerdown", "mousedown", "pointermove", "pointerup", "mouseup", "click",
      "dblclick", "keydown", "keyup", "paste", "dragstart",
      "drop"].forEach(function (name) {
      window.addEventListener(name, onUse, true);
    });
    window.addEventListener("input", onLetter, true);
    window.addEventListener("input", onEdit, true);
    window.addEventListener("change", onEdit, true);
    window.addEventListener("submit", onSubmit);
    window.addEventListener("DOMContentLoaded", stillFigures);
    if (nested) return;
    // A nested copy reads no touches (its pointerdown says its presses).
    window.addEventListener("touchstart", onPressStart,
      { capture: true, passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("dblclick", onDoubleClick);
    window.addEventListener("scroll", onScrolled, { capture: true, passive: true });
    window.addEventListener("click", used);
    window.addEventListener("input", used, true);
    window.addEventListener("change", used, true);
    ["click", "keydown"].forEach(function (name) {
      window.addEventListener(name, onPersonAct, true);
    });
    window.addEventListener("pointerdown", function (event) {
      if (event.isTrusted) fieldsActed = true;
    }, true);
    window.addEventListener("input", onPersonInput, true);
    window.addEventListener("change", onPersonInput, true);
    window.addEventListener("focus", onFocusEvent);
    window.addEventListener("blur", onFocusEvent);
    window.addEventListener("focusin", onFocusEvent);
    window.addEventListener("focusout", onFocusEvent);
    window.addEventListener("load", schedule);
    window.addEventListener("load", onLoaded);
    window.addEventListener("load", kitSay);
    window.addEventListener("DOMContentLoaded", kitSay);
    window.addEventListener("design-kit:states", kitSay);
    window.addEventListener("DOMContentLoaded", schedule);
    ["touchstart", "touchmove", "touchend", "touchcancel"].forEach(
      function (name) {
        window.addEventListener(name, onTouch, { passive: false });
      });
  }
  // #30155: a kit figure (\`figure --page\`) is a picture (role "img", its
  // box inert), so a modal dialog drawn in it has no accessible content.
  // WebKit then never settles on a current modal: with an accessibility
  // client attached it searches for one again for every object it reads,
  // which froze the app for seconds with a few such pages on the canvas,
  // exposed or not. Its aria-modal is renamed, as the kit now writes it.
  // #33879: each figure is stilled once: the check every 250 ms skips the
  // ones already done, and looks only at new ones whose root is there.
  var stilledFigures = typeof WeakSet === "function" ? new WeakSet() : null;
  function stillFigures() {
    var figures = document.querySelectorAll("[data-kit-figure-page]");
    for (var i = 0; i < figures.length; i++) {
      if (stilledFigures && stilledFigures.has(figures[i])) continue;
      var root = figures[i].shadowRoot;
      if (!root) continue;
      // Marked once the page is parsed: a root the parser is still filling
      // may not hold its dialogs yet.
      if (stilledFigures && document.readyState !== "loading")
        stilledFigures.add(figures[i]);
      var modals = root.querySelectorAll("[aria-modal]");
      if (!modals.length) continue;
      for (var j = 0; j < modals.length; j++) {
        modals[j].setAttribute("data-kit-aria-modal",
          modals[j].getAttribute("aria-modal"));
        modals[j].removeAttribute("aria-modal");
      }
      // Its style sheet selects the new name, so it draws the same.
      var sheets = root.querySelectorAll("style");
      for (var k = 0; k < sheets.length; k++) {
        var text = sheets[k].textContent;
        var renamed = text.replace(/\\[(\\s*)aria-modal(?=[\\s\\]=~|^$*])/gi,
          "[$1data-kit-aria-modal");
        if (renamed !== text) sheets[k].textContent = renamed;
      }
    }
  }
  function check() {
    stillFigures();
    alive = false;
    try { window.dispatchEvent(new Event("cp-plan-bridge-probe")); }
    catch (error) { alive = true; }
    if (!alive) {
      arm();
      schedule();
    }
    watch();
    observeChanges();
    noteSecrets();
    // A script emptied a field, which no event tells (a message sent), or drew
    // another in its place. The page is read for that once, though it may be
    // too large to say it.
    if (capture.armed && byHand.filter(function (held) {
      if (held.said === undefined || (own(held.el, "isConnected") &&
        sameValue(fieldValue(held.el), held.said))) return false;
      held.said = undefined;
      return true;
    }).length) snapshotSoon();
    // A field that left the page with the focus in it says nothing of it, nor
    // does one that takes text only from now on.
    if (saidFocus !== null && saidTyping !== typingNow() && focusTimer === null)
      sayFocus();
  }
  window.__cpPlanBridge = { check: check };
  // A new page in this frame holds nothing the person did in the last.
  if (!nested) sayChange();
  arm();
  stillFigures();
  schedule();
  watch();
  kitSay();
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
})(setTimeout, clearTimeout);`;

/**
 * The page's root draws no scrollbar of its own, so its viewport is its box,
 * as its Static Twin's is (#11391, #30324). With a mouse or trackpad the
 * canvas pans the page; WebKit styles a frame's scrollbar from its
 * `<iframe>` when the page does not, and the hosts style every scrollbar
 * 8px wide: so each time the frame started shorter than the page, an 8px
 * scrollbar was drawn over it, and narrowing the page by 8px reflowed it to
 * a new height, which could toggle the scrollbar without end. On a touch
 * screen too (#30324): a page a hair wider than its box, or a tall one its
 * frame stops at `PLAN_PAGE_TOUCH_MAX_HEIGHT`, took those 8px on the right
 * and the bottom, laid out 8px narrower than its twin, and showed the
 * frame's paper through the transparent track, a strip at the twin→live
 * swap. Only the scrollbar goes: a page still scrolls to its end (a finger,
 * the wheel), and the page's own scroll areas keep theirs. The body's too
 * (#33435): a page that styles every scrollbar styles its body's, which
 * WebKit draws as the root's before the root's own.
 * `scrollbar-width` is set only where `::-webkit-scrollbar` is not
 * supported: in WebKit it turns the root's pseudo off, which hands the
 * scrollbar back to the `<iframe>`.
 */
export const PLAN_SCROLLBAR_STYLE =
  "html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important}" +
  "@supports not selector(::-webkit-scrollbar){" +
  "html{scrollbar-width:none!important}}";

/**
 * iOS enlarges the text of a page wider than the screen in a frame, but not in
 * the page's picture or Static Twin, so a wide page changed its lines and grew
 * when it went live (#33478). A page's own `none` or `100%` draws the same;
 * any other value would enlarge the live page alone, so this one wins.
 */
export const PLAN_TEXT_SIZE_STYLE =
  "html,body{-webkit-text-size-adjust:100%!important}";

const PLAN_FRAME_STYLE = PLAN_SCROLLBAR_STYLE + PLAN_TEXT_SIZE_STYLE;
const PLAN_SCROLLBAR_TAG = `<style data-codepress-plan-scrollbar>${PLAN_FRAME_STYLE}</style>`;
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
    style: cspHashSource(PLAN_FRAME_STYLE),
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
  const out = withPlanBridge(html);
  if (html.length <= MAX_MEMO_CHARS) {
    if (injected.size >= MAX_MEMO_PAGES)
      injected.delete(injected.keys().next().value as string);
    injected.set(html, out);
  }
  return out;
}

/** As `injectPlanBridge`, keeping nothing: for a text nobody lets go of by
 *  name, as the copy of a page being edited. */
export const withPlanBridge = (html: string): string =>
  html.includes(PLAN_BRIDGE_TAG) ? html : inject(html);

/** Lets go of what is kept of a page's HTML here, once its host has no more
 *  use of it (#33479). */
export function forgetPlanBridge(html: string): void {
  injected.delete(html);
}

/** The last few pages injected: the view draws a page's frame on every
 *  render of the canvas (each wheel step), and a page is read once. */
const injected = new Map<string, string>();
// As many as the frames there can be with a mouse (`PLAN_DESKTOP_LIVE_MOST`, one
// being prepared, one being edited). With fewer, asked for in turn, each would
// push out the next one asked for, and every render would read them all anew.
const MAX_MEMO_PAGES = 8;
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

/** Two fingers on the screen: their midpoint and how far apart they are. */
export interface PlanPinchScreen {
  x: number;
  y: number;
  distance: number;
}

export type PlanBridgeMessage =
  /** `frameWidth`: how wide the page's frame was when it measured (#35954).
   *  An older bridge does not say it. */
  | { type: "size"; width: number; height: number; frameWidth?: number }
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
      /** The same on the screen, which no frame moves (#33904). An older
       *  bridge says none. */
      screen?: PlanPinchScreen;
      /** Measured before the step ahead of it was drawn: placed by `screen`,
       *  from that step. */
      late?: true;
    }
  /** A `#cp-page:<key>` link was clicked (#11401). The host shows that page
   *  only when it is one of its own plan's. */
  | { type: "focus-page"; page: string }
  /** A plain E pressed in the page, outside a field (#22274). */
  | { type: "key"; key: "e" }
  /** The page was double-clicked outside a field, in its view frame
   *  (#22712): the host edits that page. */
  | { type: "dblclick" }
  /** Anything in the page was clicked (#25494), and when (ms since 1970). */
  | { type: "press"; at?: number }
  /** #33435: the person typed in the page, pressed a control in it, or
   *  pressed something it answered by changing: once for each document, and
   *  again at each press in a nested frame. Each says `false` as it starts. */
  | { type: "changed"; changed: boolean }
  /** The page's DOM as it is drawn (#30016), once the canvas asked for it
   *  (`planCapture`): what its twin is drawn from when the canvas lets the
   *  frame go, and what `planRestore` gives back to a new frame. */
  | ({ type: "dom-snapshot" } & PlanDomSnapshot)
  /** Where the person scrolled the page to (#33435), its DOM not said again. */
  | { type: "scrolled"; scroll: PlanScrollState }
  /** The page applied a `planRestore` (#30016). */
  | { type: "restored"; scrollY?: number }
  /** The page's window gained or lost the focus (#30016): an input or a
   *  selection in it is in use. The canvas holds the last page that gained
   *  it until the focus lands elsewhere it can see; a loss alone (to
   *  another app) lets nothing go. `typing`: it is in a field that takes text
   *  (#33634); absent from an older bridge. */
  | { type: "focus"; focused: boolean; typing?: boolean }
  /** Something in the page took the focus, not just its window (#33435). */
  | { type: "focus-within" }
  /** The page made a replayed tap (#30016): `hit` when something was there. */
  | { type: "replayed"; step: number; hit: boolean }
  /** The page found the field a proxy stands in for (#30096,
   *  `planProxyBegin`): where it is in the frame and what it holds, as of
   *  the proxy's input `seq`. */
  | ({ type: "proxy-ready"; drawn?: PlanProxyDrawn } & PlanProxyField)
  /** The field's place or value changed (#30096), at most once a frame;
   *  `ended` answers `planProxyEnd`. */
  | ({ type: "proxy-sync"; ended: boolean } & PlanProxyField)
  /** No field there takes the proxy's typing (#30096): none at that path,
   *  it went, or it is an editor that writes its own DOM (`editor`). */
  | { type: "proxy-missing"; reason: "none" | "gone" | "editor"; id: number }
  /** The page was pressed while a proxy was in use (#30096): a tap
   *  elsewhere on the design, which ends the proxy. */
  | { type: "proxy-used" }
  /** The page has grown past what a snapshot may say: the fields it said last
   *  are not to be given back (#33634). */
  | { type: "fields-lost" }
  /** Its DOM changed after it had settled, and is not said yet. */
  | { type: "later" }
  /** How much is seen of it now, as it was asked (`planLook`, #36475). */
  | {
      type: "looked";
      question: number;
      look: string;
      chars: number;
      settled: boolean;
      waiting: boolean;
    }
  /** The page's `data-kit-state` groups (#30658): at load, and after each
   *  change. */
  | { type: "kit-states"; groups: PlanKitGroup[] };

/** A field a proxy stands in for, as its frame says it (#30096): its border
 *  box in the frame's own CSS px, its value (an editable region's markup),
 *  the last proxy input it had taken, and which proxy asked (its `id`). */
export interface PlanProxyField {
  rect: { x: number; y: number; width: number; height: number };
  value: string;
  seq: number;
  id: number;
}

/** How a field is drawn in its frame (#33478), for a stand-in over the page's
 *  picture: `PLAN_PROXY_DRAWN` values, the color behind it, and its
 *  placeholder. */
export interface PlanProxyDrawn {
  style: Record<string, string>;
  behind: string;
  placeholder: string;
  placeholderColor: string;
  /** It shows a clear button while it has text (#33904). */
  clears: boolean;
}

/** What the proxy says of its field (#30096): its value (an editable
 *  region's markup) and caret, the input's number, and the proxy's own
 *  `id`, which every answer carries back (an answer to an earlier proxy is
 *  never taken for the one in use). */
export interface PlanProxyState {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  seq: number;
  id: number;
  /** The value and caret go after what the field held when the proxy began
   *  (#33478): a proxy over a picture does not know that until told. */
  append?: true;
  /** The value this one was made from (#33904). While it is the last one said,
   *  the page may have changed the field since, and that stands. */
  from?: string;
}

/**
 * The state of the kit's interactive parts in a page (#30016), each list in
 * document order: `[data-kit-state]` and `[data-kit-panel]` hidden,
 * `[data-kit-tab]` selected, `<details>` open.
 */
export interface PlanKitStates {
  state: boolean[];
  tab: boolean[];
  panel: boolean[];
  details: boolean[];
}

/** Where a page and its scrolled areas are scrolled to (#30016): an area is
 *  named by its path of child indexes from the body (`TWIN_PATH_SKIP`
 *  elements not counted). */
export interface PlanScrollState {
  x: number;
  y: number;
  inner: { path: number[]; top: number; left: number }[];
}

/** A field the person changed (#33634), for the same page to be given back:
 *  where it is (a path as `PlanScrollState`'s), what it is, how many fields
 *  come before it and are in the page (`of`), when the person first changed
 *  it, and its value now: a text, a rich text region's markup, a
 *  select's chosen values, or whether it is checked. The canvas only keeps it
 *  and hands it to a frame of the same page; the markup is never parsed in the
 *  canvas's own document. */
export interface PlanField {
  path: number[];
  kind: string;
  nth: number;
  of: number;
  value: string | string[] | boolean;
}

/** A page's DOM snapshot (#30016, `cp-plan-dom-snapshot`). */
export interface PlanDomSnapshot {
  /** The document, scripts gone, live values written in. */
  html: string;
  kitStates: PlanKitStates;
  scroll: PlanScrollState;
  /** The page's size when it was taken (CSS px), or null. */
  width: number | null;
  height: number | null;
  /** Taken once the page had loaded and then gone quiet: no DOM or size
   *  change for 800 ms, or 1.8 s after load whatever changes. What a page's
   *  scripts add later than that is not in it. */
  settled?: boolean;
  /** Settled, it shows something its still copy cannot (#33435): an embedded
   *  page, a dialog or popover a script opened, or an animation's end. */
  unlike?: boolean;
  /** Settled, but a timer of the page is still to come (#34110): it settles
   *  again after its last one, 10 s after it loaded at the latest. */
  waiting?: boolean;
  /** A hash of what a person sees of it (#33435), when it was asked for: the
   *  same for two drawings that differ only in what is hidden. */
  look?: string;
  /** How many characters of text a person sees of it, said with `look`
   *  (#36475). */
  chars?: number;
  /** How it is drawn, as a hash (#34653), where it was asked for: absent while
   *  a picture, a font or a style sheet it may show is still to come. */
  paint?: string;
  /** Positive confirmation from the live document, including filled effects. */
  animationFree?: boolean;
  /** The fields the person changed (#33634); absent when there are none, or
   *  past `PLAN_SNAPSHOT_MAX_CHARS` with the document. */
  fields?: PlanField[];
  /** Where the person left the page, when it is theirs to say: not where it
   *  stands (`scroll`) while it can't stand there yet (#33435). */
  place?: PlanScrollState;
  /** Its number, which no other document's has (#33435): a click or typing on
   *  it says it, so that the page finds what stood there in this copy. */
  shot?: number;
}

/** The longest snapshot a page may say (#30016), in characters: a hostile
 *  page cannot flood the canvas. */
export const PLAN_SNAPSHOT_MAX_CHARS = 2_000_000;

/** What the canvas asks a page's bridge for its DOM with (#30016): from then
 *  on the page says it after each use. `paint` (#34653): with how it is drawn,
 *  while it loads (`now`), or only once it is at rest. */
export function planCapture(
  checkAnimations = false,
  look = false,
  paint?: "now" | "rest",
): {
  type: "cp-plan-capture";
  checkAnimations?: boolean;
  look?: boolean;
  paint?: "now" | "rest";
} {
  return {
    type: "cp-plan-capture",
    ...(checkAnimations ? { checkAnimations } : {}),
    ...(look ? { look } : {}),
    ...(paint ? { paint } : {}),
  };
}

/** What the canvas asks a page that has said its DOM how much is seen of it now
 *  with (#36475). It says the number back, and is otherwise as if not asked. */
export const planLook = (question: number) => ({
  type: "cp-plan-look" as const,
  question,
});

/** What the canvas gives a new frame of a page it had let go (#30016): the
 *  kit's parts, the scroll and the fields the person changed (#33634), as the
 *  page last had them. */
export function planRestore(snapshot: {
  kitStates: PlanKitStates;
  scroll: PlanScrollState;
  fields?: PlanField[] | null;
  /** The scroll is where the person left the page (not a clip's): kept while
   *  the page is still drawing (#33435). */
  keep?: boolean;
}): {
  type: "cp-plan-restore";
  kitStates: PlanKitStates;
  scroll: PlanScrollState;
  keep?: true;
  fields?: PlanField[];
} {
  return {
    type: "cp-plan-restore",
    kitStates: snapshot.kitStates,
    scroll: snapshot.scroll,
    ...(snapshot.fields?.length ? { fields: snapshot.fields } : {}),
    ...(snapshot.keep ? { keep: true as const } : {}),
  };
}

/** The keys held in a click made on a page's still copy (#33435). */
export type PlanTapKeys = Partial<
  Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", true>
>;
/** Those `event` holds; none, and it is a plain click. */
export function tapKeys(
  event: Record<keyof PlanTapKeys, boolean>,
): PlanTapKeys | undefined {
  const keys: PlanTapKeys = {};
  for (const key of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const)
    if (event[key]) keys[key] = true;
  return Object.keys(keys).length > 0 ? keys : undefined;
}

/** A twin tap uses a positive step and document coordinates in CSS px.
 *  Step zero delivers a click to a live frame in its viewport coordinates.
 *  One made on the page's picture gives `controls`, those it showed there, and
 *  is made on one of them or on nothing (#33479): it has no point, which a
 *  bridge that knows no `controls` would press, whatever is there. */
export function planReplayTap(
  tap: {
    x: number;
    y: number;
    controls?: readonly PageControlTap[];
    keys?: PlanTapKeys;
    on?: ClickedOn;
    shot?: number;
  },
  step: number,
  focus = true,
  /** The second press of a double click: the clicks still to be made. */
  double?: 1 | 2,
): {
  type: "cp-plan-replay-tap";
  x: number;
  y: number;
  controls?: readonly PageControlTap[];
  step: number;
  focus?: false;
  double?: 1 | 2;
  keys?: PlanTapKeys;
  on?: ClickedOn;
  shot?: number;
} {
  const { x, y, controls, keys, on, shot } = tap;
  return {
    type: "cp-plan-replay-tap",
    ...(controls ? { x: NaN, y: NaN, controls } : { x, y }),
    step,
    // A tap whose field the canvas keeps as its proxy (#30096) focuses
    // nothing in the frame.
    ...(focus ? {} : { focus: false as const }),
    ...(double ? { double } : {}),
    ...(keys ? { keys } : {}),
    ...(on ? { on } : {}),
    ...(shot ? { shot } : {}),
  };
}

/** The controls to find in the page before text typed on its picture goes in
 *  (#33479): the text changes what they are named by. `tap`: those of the tap
 *  made after it are among them. */
export function planNameControls(
  controls: readonly PagePictureControlName[],
  tap: boolean,
): {
  type: "cp-plan-name-controls";
  controls: PagePictureControlName[];
  tap: boolean;
} {
  return {
    type: "cp-plan-name-controls",
    controls: controls.map(({ path, is, of }) => ({ path, is, of })),
    tap,
  };
}

/** The longest value a proxy forwards (#30096), in characters. */
export const PLAN_PROXY_MAX_CHARS = 200_000;

/** A proxy's field for its frame to find (#30096): by its path of child
 *  indexes from the body (as a scroll path), with what the person has typed
 *  in it so far, or a null value when they have typed nothing yet (the
 *  frame's own value then stands, and the proxy takes it). A field tapped in
 *  the page's picture has no path: `control` names it, as the picture does
 *  (#33479), and `clear` is where across a search field the tap was: on its
 *  clear button, it clears the field first. `shot`: the number of the copy
 *  the path is of (`PlanDomSnapshot`). An older bridge never answers. */
export function planProxyBegin(
  path: readonly number[],
  state: Omit<PlanProxyState, "value"> & { value: string | null },
  control?: PagePictureControlName,
  clear?: number,
  shot?: number,
): {
  type: "cp-plan-proxy-begin";
  path: number[];
  value: string | null;
  selectionStart: number;
  selectionEnd: number;
  seq: number;
  id: number;
  append?: true;
  control?: PagePictureControlName;
  clear?: number;
  shot?: number;
} {
  const begin = {
    type: "cp-plan-proxy-begin" as const,
    path: [...path],
    ...state,
    ...(shot ? { shot } : {}),
  };
  return control
    ? { ...begin, control, ...(clear !== undefined && { clear }) }
    : begin;
}

/** The edit a proxy's input was: `inputType` and `data` as its input event
 *  had them, and for Enter in a textarea the keys held with it (#33904): the
 *  page's own key listener is asked first. */
export interface PlanProxyEdit {
  inputType?: string;
  data?: string | null;
  enter?: { shift: boolean; alt: boolean };
  /** Text still being composed (an IME's), and false at the end of it. */
  composing?: boolean;
}

/** The proxy's value and caret, for its frame's field to take as typing
 *  (#30096): `inputType` and `data` as the proxy's input event had them. */
export function planProxyInput(
  state: PlanProxyState,
  input: PlanProxyEdit = {},
): { type: "cp-plan-proxy-input" } & PlanProxyEdit & PlanProxyState {
  return { type: "cp-plan-proxy-input", ...state, ...input };
}

/** The focus look of one element near a proxy's field (#30096): its path
 *  from the body and the changed values, by `PLAN_PROXY_LOOK` name. */
export interface PlanProxyLook {
  path: number[];
  style: Record<string, string>;
}

/** The look the proxy's focus gave its field and the elements near it
 *  (#30096), for the frame's own elements to draw while it lasts (the
 *  frame's hole shows the field only). Each says replaces the last. */
export function planProxyLook(
  id: number,
  looks: readonly PlanProxyLook[],
): { type: "cp-plan-proxy-look"; id: number; looks: PlanProxyLook[] } {
  return {
    type: "cp-plan-proxy-look",
    id,
    looks: looks.map((look) => ({
      path: [...look.path],
      style: { ...look.style },
    })),
  };
}

/** The key a proxy ended on (#30096): Enter presses Enter in the frame's
 *  field; Tab and ShiftTab move the frame's focus on from it. */
export type PlanProxyEndKey = "Enter" | "Tab" | "ShiftTab";

/** The proxy ends (#30096): with `commit`, its value is put in the field
 *  and a change said; `key` "Enter" also presses Enter there (a one-line
 *  field's form submits), and "Tab" or "ShiftTab" focuses the control after
 *  (or before) it. A null value: the frame has been said it all, and what
 *  the page did with it since stands (#33904). Answered by a sync with
 *  `ended`. */
export function planProxyEnd(
  state: Omit<PlanProxyState, "value"> & { value: string | null },
  commit: boolean,
  key?: PlanProxyEndKey,
): {
  type: "cp-plan-proxy-end";
  commit: boolean;
  key?: PlanProxyEndKey;
  value: string | null;
} & Omit<PlanProxyState, "value"> {
  return key
    ? { type: "cp-plan-proxy-end", ...state, commit, key }
    : { type: "cp-plan-proxy-end", ...state, commit };
}

function proxyField(message: Record<string, unknown>): PlanProxyField | null {
  const value = message.value;
  if (typeof value !== "string" || value.length > PLAN_PROXY_MAX_CHARS)
    return null;
  const raw = (
    typeof message.rect === "object" && message.rect !== null
      ? message.rect
      : {}
  ) as Record<string, unknown>;
  const x = num(raw.x, -PLAN_PAGE_MAX_WIDTH, PLAN_PAGE_MAX_WIDTH);
  const y = num(raw.y, -PLAN_PAGE_MAX_HEIGHT, PLAN_PAGE_MAX_HEIGHT);
  const width = num(raw.width, 0, PLAN_PAGE_MAX_WIDTH);
  const height = num(raw.height, 0, PLAN_PAGE_MAX_HEIGHT);
  if (x === null || y === null || width === null || height === null)
    return null;
  return {
    rect: { x, y, width, height },
    value,
    seq: Math.floor(num(message.seq, 0, Number.MAX_SAFE_INTEGER) ?? 0),
    id: proxyId(message),
  };
}

/** The functions a field's own look is written with. None of them loads. */
const PLAIN_FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "calc",
]);

/** Whether a style value is written so that it can load nothing: no escape
 *  (which spells a function another way), and no function but a plain one. */
function loadsNothing(value: string): boolean {
  const bare = value.replace(/"[^"\\\n]*"|'[^'\\\n]*'/g, "");
  return (
    value.length <= 300 &&
    /^[\w\s#%.,+/()\-\u0080-\uffff]*$/.test(bare) &&
    [...bare.matchAll(/([^\s,()]*)\s*\(/g)].every(([, name]) =>
      PLAIN_FUNCTIONS.has(name!.toLowerCase()),
    )
  );
}

/** A value the browser takes for the property, that can load nothing; else
 *  "". A color is one color, not a word that stands for another value. */
function plainStyle(name: string, value: unknown): string {
  return typeof value === "string" &&
    loadsNothing(value) &&
    !(
      name.endsWith("color") &&
      /^\s*(inherit|initial|unset|revert(-layer)?)\s*$/i.test(value)
    ) &&
    typeof CSS !== "undefined" &&
    CSS.supports(name, value)
    ? value
    : "";
}

/** What a frame says of its field's look, kept to plain values: it is set on
 *  the canvas's own element, and nothing in it may load anything. */
function proxyDrawn(value: unknown): PlanProxyDrawn | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const said = (
    typeof raw.style === "object" && raw.style !== null ? raw.style : {}
  ) as Record<string, unknown>;
  const style: Record<string, string> = {};
  for (const name of PLAN_PROXY_DRAWN) {
    const each = plainStyle(name, said[name]);
    if (each) style[name] = each;
  }
  return {
    style,
    behind: plainStyle("background-color", raw.behind),
    placeholder:
      typeof raw.placeholder === "string" ? raw.placeholder.slice(0, 300) : "",
    placeholderColor: plainStyle("color", raw.placeholderColor),
    clears: raw.clears === true,
  };
}

function proxyId(message: Record<string, unknown>): number {
  return Math.floor(num(message.id, 0, Number.MAX_SAFE_INTEGER) ?? 0);
}

const MAX_KIT_PARTS = 5_000;

function booleans(value: unknown): boolean[] {
  return Array.isArray(value)
    ? value.slice(0, MAX_KIT_PARTS).map((entry) => entry === true)
    : [];
}

function scrollState(value: unknown): PlanScrollState {
  const raw = (typeof value === "object" && value !== null ? value : {}) as {
    x?: unknown;
    y?: unknown;
    inner?: unknown;
  };
  const inner = Array.isArray(raw.inner) ? raw.inner.slice(0, 16) : [];
  return {
    x: num(raw.x, -PLAN_PAGE_MAX_WIDTH, PLAN_PAGE_MAX_WIDTH) ?? 0,
    y: num(raw.y, 0, PLAN_PAGE_MAX_HEIGHT) ?? 0,
    inner: inner.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const { path, top, left } = entry as Record<string, unknown>;
      if (!Array.isArray(path) || path.length > 64) return [];
      const steps = path.map((step) => num(step, 0, 100_000));
      if (steps.some((step) => step === null)) return [];
      return [
        {
          path: steps.map((step) => Math.floor(step!)),
          top: num(top, 0, PLAN_PAGE_MAX_HEIGHT) ?? 0,
          left: num(left, -PLAN_PAGE_MAX_WIDTH, PLAN_PAGE_MAX_WIDTH) ?? 0,
        },
      ];
    }),
  };
}

const MAX_FIELDS = 500;

/** The changed fields a page says (#33634), or undefined when there are none
 *  or their text, with the document's, is past the snapshot's limit. */
function changedFields(value: unknown, room: number): PlanField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields: PlanField[] = [];
  let left = room;
  for (const entry of value.slice(0, MAX_FIELDS)) {
    if (typeof entry !== "object" || entry === null) continue;
    const {
      path,
      kind,
      value: held,
      ...place
    } = entry as Record<string, unknown>;
    const nth = num(place["nth"], 0, 100_000);
    const of = num(place["of"], 0, 100_000);
    if (!Array.isArray(path) || path.length === 0 || path.length > 64) continue;
    const steps = path.map((step) => num(step, 0, 100_000));
    if (steps.some((step) => step === null) || nth === null || of === null)
      continue;
    if (typeof kind !== "string" || kind.length > 200) continue;
    const texts = Array.isArray(held) ? held : [held];
    if (
      typeof held !== "boolean" &&
      !texts.every((text): text is string => typeof text === "string")
    )
      continue;
    left -= typeof held === "boolean" ? 0 : texts.join("").length;
    if (left < 0) return undefined;
    fields.push({
      path: steps.map((step) => Math.floor(step!)),
      kind,
      nth: Math.floor(nth),
      of: Math.floor(of),
      value: held as PlanField["value"],
    });
  }
  return fields.length > 0 ? fields : undefined;
}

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
    // A frame not laid out yet says 0x0 (#36159). Drawn 1px tall, a 100dvh
    // page would then measure 1px and stay there.
    if (Number(message.width) <= 0 || Number(message.height) <= 0) return null;
    const frameWidth = num(message.frameWidth, 0, PLAN_PAGE_MAX_WIDTH);
    return {
      type: "size",
      width: Math.ceil(width),
      height: Math.ceil(height),
      ...(frameWidth ? { frameWidth } : {}),
    };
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
    const x = num(message.screenX, -MAX_POINT, MAX_POINT);
    const y = num(message.screenY, -MAX_POINT, MAX_POINT);
    const apart = num(message.screenDistance, 0, MAX_POINT);
    return {
      type: "pinch",
      phase,
      step,
      clientX,
      clientY,
      distance,
      ...(x !== null &&
        y !== null &&
        apart !== null && { screen: { x, y, distance: apart } }),
      ...(message.late === true && { late: true as const }),
    };
  }
  if (message.type === "cp-plan-key") {
    return message.key === "e" ? { type: "key", key: "e" } : null;
  }
  if (message.type === "cp-plan-dblclick") return { type: "dblclick" };
  if (message.type === "cp-plan-press")
    return {
      type: "press",
      ...(Number.isFinite(message.at) && { at: Number(message.at) }),
    };
  if (message.type === "cp-plan-changed")
    return { type: "changed", changed: message.changed === true };
  if (message.type === "cp-plan-restored") {
    const scrollY = num(message.scrollY, 0, PLAN_PAGE_TOUCH_MAX_HEIGHT * 4);
    return scrollY === null
      ? { type: "restored" }
      : { type: "restored", scrollY };
  }
  if (message.type === "cp-plan-focus-within") return { type: "focus-within" };
  if (message.type === "cp-plan-focus")
    return {
      type: "focus",
      focused: message.focused === true,
      ...(typeof message.typing === "boolean"
        ? { typing: message.typing }
        : {}),
    };
  if (message.type === "cp-plan-replayed") {
    const step = num(message.step, 0, Number.MAX_SAFE_INTEGER);
    if (step === null) return null;
    return { type: "replayed", step, hit: message.hit === true };
  }
  if (message.type === "cp-plan-proxy-ready") {
    const field = proxyField(message);
    const drawn = proxyDrawn(message.drawn);
    return field
      ? { type: "proxy-ready", ...field, ...(drawn && { drawn }) }
      : null;
  }
  if (message.type === "cp-plan-proxy-sync") {
    const field = proxyField(message);
    return field
      ? { type: "proxy-sync", ...field, ended: message.ended === true }
      : null;
  }
  if (message.type === "cp-plan-proxy-used") return { type: "proxy-used" };
  if (message.type === "cp-plan-proxy-missing") {
    const reason = message.reason;
    return {
      type: "proxy-missing",
      reason: reason === "gone" || reason === "editor" ? reason : "none",
      id: proxyId(message),
    };
  }
  if (message.type === "cp-plan-fields-lost") return { type: "fields-lost" };
  if (message.type === "cp-plan-later") return { type: "later" };
  if (message.type === "cp-plan-looked") {
    const question = num(message.question, 1, Number.MAX_SAFE_INTEGER);
    const chars = num(message.chars, 0, PLAN_SNAPSHOT_MAX_CHARS);
    const { look } = message;
    return question === null ||
      chars === null ||
      typeof look !== "string" ||
      look.length > 32
      ? null
      : {
          type: "looked",
          question,
          look,
          chars: Math.round(chars),
          settled: message.settled === true,
          waiting: message.waiting === true,
        };
  }
  if (message.type === "cp-plan-scrolled")
    return { type: "scrolled", scroll: scrollState(message.scroll) };
  if (message.type === "cp-plan-dom-snapshot") {
    const html = message.html;
    if (typeof html !== "string" || html.length > PLAN_SNAPSHOT_MAX_CHARS)
      return null;
    const states = (
      typeof message.kitStates === "object" && message.kitStates !== null
        ? message.kitStates
        : {}
    ) as Record<string, unknown>;
    const width = num(message.width, 1, PLAN_PAGE_MAX_WIDTH);
    const height = num(message.height, 1, PLAN_PAGE_MAX_HEIGHT);
    const chars = num(message.chars, 0, PLAN_SNAPSHOT_MAX_CHARS);
    const fields = changedFields(
      message.fields,
      PLAN_SNAPSHOT_MAX_CHARS - html.length,
    );
    return {
      type: "dom-snapshot",
      html,
      kitStates: {
        state: booleans(states.state),
        tab: booleans(states.tab),
        panel: booleans(states.panel),
        details: booleans(states.details),
      },
      scroll: scrollState(message.scroll),
      width: width === null ? null : Math.ceil(width),
      height: height === null ? null : Math.ceil(height),
      settled: message.settled === true,
      ...(message.unlike === true && message.settled === true
        ? { unlike: true }
        : {}),
      ...(message.waiting === true && message.settled === true
        ? { waiting: true }
        : {}),
      ...(typeof message.look === "string" && message.look.length <= 32
        ? { look: message.look }
        : {}),
      ...(chars !== null ? { chars: Math.round(chars) } : {}),
      ...(typeof message.paint === "string" && message.paint.length <= 32
        ? { paint: message.paint }
        : {}),
      ...(message.animationFree === true ? { animationFree: true } : {}),
      ...(fields ? { fields } : {}),
      ...(message.place ? { place: scrollState(message.place) } : {}),
      ...(Number.isSafeInteger(message.shot)
        ? { shot: message.shot as number }
        : {}),
    };
  }
  if (message.type === "cp-plan-kit-states") {
    const groups = parseKitGroups(message.groups);
    return groups ? { type: "kit-states", groups } : null;
  }
  if (message.type === "cp-plan-focus-page") {
    const page = message.page;
    if (typeof page !== "string") return null;
    if (page.length === 0 || page.length > MAX_PAGE_KEY) return null;
    return { type: "focus-page", page };
  }
  return null;
}
