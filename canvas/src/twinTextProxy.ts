/**
 * The proxy field (#30096): the first tap on a text field in a Static Twin
 * types, in WebKit too.
 *
 * WebKit lets a sandboxed cross-origin frame take focus only once the person
 * has touched that frame, and iOS raises its keyboard only for a focus given
 * during a real tap. A tap on a twin lands in the canvas's document, so the
 * live frame it promotes can't focus its field. The twin's own copy of the
 * field is focused instead, inside the tap (the keyboard opens), and the
 * person types there:
 *
 * - while the frame loads it is simply the twin's field;
 * - once the frame is shown, the frame gets a hole (`clip-path`) exactly over
 *   its own field, and the proxy is moved onto that field's box, so the
 *   person sees and touches the proxy through the frame. It sits in canvas
 *   space, so it follows pan and zoom, and it is drawn by the page's own CSS
 *   in the twin (`:focus`, `::placeholder` and all);
 * - each value and caret goes over the bridge to the frame's field, which
 *   takes it as typing (an input event, a change at the end), and the frame
 *   says back the field's value (a script may reformat it) and box. What the
 *   page does to a text it has stands (#33904): one it sent and emptied is
 *   not said again;
 * - blur, Enter, a pan or pinch, eviction, the field going or the frame
 *   failing end it: the value is committed, then the hole closes and the twin
 *   is inert again, with no visible change. The frame is on top from then
 *   on, so the next tap lands in it and focuses natively.
 *
 * Only in WebKit (`planTextProxyWanted`): Chromium hands the focus to the
 * frame itself (#30016).
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { isWebKit } from "./engine.ts";
import {
  planNameControls,
  planProxyBegin,
  planProxyEnd,
  planProxyInput,
  type PlanBridgeMessage,
  type PlanProxyField,
  planProxyLook,
  PLAN_PROXY_LOOK,
  type PlanProxyDrawn,
  type PlanProxyEndKey,
  type PlanField,
  type PlanProxyEdit,
  type PlanProxyLook,
  type PlanProxyState,
} from "./planBridge.ts";
import type { PageControlTap } from "./pageControls.ts";
import { callOwn, closestOwn, readOwn } from "./domRead.ts";
import type { PagePictureField } from "./pagePicture.ts";
import { pathOfElement, twinShot } from "./shadowTwin.ts";

/** How long the canvas waits for a frame to answer a proxy's begin or end
 *  (ms): an older bridge never does, and the proxy then ends as #30016's
 *  second tap. */
export const PLAN_PROXY_ANSWER_MS = 1_000;

/** iOS zooms the page in to focus a field whose text is smaller than this
 *  (CSS px): at the canvas's zoom that would show the stand-in. */
export const PLAN_PROXY_IOS_LEGIBLE_PX = 16;

/** Input types that open no keyboard (a picker, a button): not proxied. */
const NOT_TEXT = new Set([
  "button",
  "submit",
  "reset",
  "checkbox",
  "radio",
  "image",
  "file",
  "range",
  "color",
  "hidden",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
]);

/**
 * Whether this browser needs the proxy: its engine is WebKit (Safari, every
 * iOS browser), whose focus rule for frames nothing can test inside the tap
 * itself (the frame answers only after the tap is over, too late for the
 * keyboard). `navigator.vendor` names the engine, not the browser: every
 * WebKit port says "Apple Computer, Inc." (`GestureEvent`, the other marker,
 * is missing from WebKit's Linux builds). A page may force it either way
 * with `window.__CODEPRESS_PLAN_TEXT_PROXY__` (a boolean).
 */
export function planTextProxyWanted(): boolean {
  if (typeof window === "undefined") return false;
  const forced = (window as { __CODEPRESS_PLAN_TEXT_PROXY__?: unknown })
    .__CODEPRESS_PLAN_TEXT_PROXY__;
  if (typeof forced === "boolean") return forced;
  return isWebKit();
}

/** (By what it is: markup can give another kind of element the same name.) */
const editsValue = (
  el: Element,
): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

/** The text control a tap on a twin hit (a text input or a textarea), or
 *  null: a button, select, checkbox or picker needs no keyboard, and a
 *  disabled or read-only field takes none. Nor is an editable region one: its
 *  markup stays in its own frame, where a second tap types. */
export function twinTextControl(hit: Element | null): HTMLElement | null {
  if (!hit) return null;
  const control = closestOwn(hit, "input, textarea");
  if (control && editsValue(control)) {
    if (control.disabled || control.readOnly) return null;
    if (
      control.localName === "input" &&
      NOT_TEXT.has((control.getAttribute("type") ?? "text").toLowerCase())
    )
      return null;
    return control;
  }
  return null;
}

/** The nearest `[contenteditable]` above `el`, or null. */
function editableAround(el: Element): Element | null {
  const up = readOwn(el, "parentElement");
  return up && closestOwn(up, "[contenteditable]");
}

function isEditableAttr(el: Element): boolean {
  const value = (
    callOwn(el, "getAttribute", "contenteditable") ?? ""
  ).toLowerCase();
  return value === "" || value === "true" || value === "plaintext-only";
}

/** Whether what is typed after a click on a twin is meant for what it hit
 *  (#33435): a field or an editable region, as Edit's key tells them, that is
 *  not disabled. */
export function takesTyping(hit: Element | null): boolean {
  if (!hit) return false;
  const control = closestOwn(
    hit,
    "input, textarea, select, [role=textbox], [role=combobox], [role=searchbox]",
  );
  if (control) return !callOwn(control, "matches", ":disabled");
  const region = closestOwn(hit, "[contenteditable]");
  return !!region && isEditableAttr(region);
}

/** A field's value. The proxy is a text field: never an element's markup. */
export function proxyValueOf(el: HTMLElement): string {
  return editsValue(el) ? el.value : "";
}

function setProxyValue(el: HTMLElement, value: string) {
  if (editsValue(el)) el.value = value;
}

/** The caret and selection: an editable region's as text offsets. */
export function proxySelectionOf(el: HTMLElement): {
  start: number;
  end: number;
} {
  if (editsValue(el)) {
    try {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (start !== null && end !== null) return { start, end };
    } catch {
      // A type with no selection (email, number): the end.
    }
    return { start: el.value.length, end: el.value.length };
  }
  const length = el.textContent?.length ?? 0;
  const root = el.getRootNode() as Document | ShadowRoot;
  const selection =
    "getSelection" in root && typeof root.getSelection === "function"
      ? root.getSelection()
      : el.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0)
    return { start: length, end: length };
  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer)) return { start: length, end: length };
  const offset = (node: Node, at: number) => {
    const before = el.ownerDocument.createRange();
    before.selectNodeContents(el);
    before.setEnd(node, at);
    return before.toString().length;
  };
  return {
    start: offset(range.startContainer, range.startOffset),
    end: offset(range.endContainer, range.endOffset),
  };
}

function setProxySelection(el: HTMLElement, start: number, end: number) {
  if (editsValue(el)) {
    try {
      el.setSelectionRange(start, end);
    } catch {
      // A type with no selection.
    }
    return;
  }
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let count = 0;
  let at: { node: Node; offset: number } | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).data.length;
    if (end <= count + length) {
      at = { node, offset: end - count };
      break;
    }
    count += length;
  }
  // Never by `addRange`: WebKit drops a range inside a shadow root, and with
  // no selection what is typed goes nowhere.
  const selection = doc.getSelection();
  if (at) selection?.collapse(at.node, at.offset);
  else selection?.collapse(el, el.childNodes.length);
}

const significant = (char: string) => /[\p{L}\p{N}]/u.test(char);

/**
 * Where a caret goes when a script reformats the value it stood in
 * (`before` → `after`, a mask inserting spaces, say): after as many letters
 * and digits as stood before it, and at the end when it was at the end.
 */
export function mapCaret(before: string, caret: number, after: string): number {
  if (caret >= before.length) return after.length;
  let count = 0;
  for (let n = 0; n < caret; n += 1) if (significant(before[n]!)) count += 1;
  if (count === 0) return 0;
  for (let n = 0; n < after.length; n += 1) {
    if (significant(after[n]!)) count -= 1;
    if (count === 0) return n + 1;
  }
  return after.length;
}

/**
 * The caret a tap at a client point places in a one-line field (a text
 * offset), measured with the field's own font: a focus given from script
 * puts it elsewhere. Null where it can't be measured.
 */
export function caretAtPoint(el: HTMLElement, clientX: number): number | null {
  if (el.localName !== "input") return null;
  const input = el as HTMLInputElement;
  const view = el.ownerDocument.defaultView;
  if (!view) return null;
  const style = view.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const ratio = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
  if (!(ratio > 0)) return null;
  const left =
    (parseFloat(style.borderLeftWidth) || 0) +
    (parseFloat(style.paddingLeft) || 0);
  const x = (clientX - rect.left) / ratio - left + input.scrollLeft;
  const value = input.value;
  if (value.length === 0) return 0;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = el.ownerDocument.createElement("canvas").getContext("2d");
  } catch {
    context = null;
  }
  if (!context) return null;
  context.font = style.font || `${style.fontSize} ${style.fontFamily}`;
  const spacing = parseFloat(style.letterSpacing) || 0;
  const width = (text: string) =>
    context!.measureText(text).width + spacing * text.length;
  let best = 0;
  let bestGap = Infinity;
  for (let n = 0; n <= value.length; n += 1) {
    const gap = Math.abs(width(value.slice(0, n)) - x);
    if (gap < bestGap) {
      bestGap = gap;
      best = n;
    }
  }
  return best;
}

/** Where a tap at a client point is across a field: 0 at its left edge, 1 at
 *  its right. */
function acrossField(el: HTMLElement, clientX: number): number {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 ? (clientX - rect.left) / rect.width : Number.NaN;
}

/**
 * The part of a search field its clear button takes while it has text
 * (#33904), as `acrossField` says it; null where it has none. No engine says
 * where the button is, but it takes its room from the text's: a text too long
 * for the field scrolls that much further with it than without. Asked with a
 * style sheet for an instant, so nothing in the page changes: no script hears
 * of it, and the field keeps its caret and what is being composed. The bridge
 * has the same (`searchClear`).
 */
export function searchClear(el: HTMLElement): [number, number] | null {
  if (el.localName !== "input" || (el as HTMLInputElement).type !== "search")
    return null;
  const view = el.ownerDocument.defaultView;
  const root = el.getRootNode() as Document | ShadowRoot;
  const Sheet = (view as (Window & typeof globalThis) | null)?.CSSStyleSheet;
  if (!view || !root.adoptedStyleSheets || !Sheet?.prototype.replaceSync)
    return null;
  const had = [...root.adoptedStyleSheets];
  const sheet = new Sheet();
  const field = "input[type=search]:not(#a#a#a)";
  const button = `${field}::-webkit-search-cancel-button`;
  const scrolls = (css: string, more = "") => {
    sheet.replaceSync(`${field}{transition:none!important;${css}}${more}`);
    return el.scrollWidth;
  };
  let own = 0;
  root.adoptedStyleSheets = [...had, sheet];
  try {
    const wide = "letter-spacing:9999px!important";
    own = scrolls(wide) - scrolls(wide, `${button}{display:none!important}`);
    scrolls("");
  } finally {
    root.adoptedStyleSheets = had;
  }
  const style = view.getComputedStyle(el);
  const width = el.offsetWidth;
  if (own < 3 || own > width) return null;
  const from =
    style.direction === "rtl"
      ? (parseFloat(style.borderLeftWidth) || 0) +
        (parseFloat(style.paddingLeft) || 0)
      : width -
        own -
        (parseFloat(style.borderRightWidth) || 0) -
        (parseFloat(style.paddingRight) || 0);
  return [from / width, (from + own) / width];
}

/** Whether a tap at a client point is on the clear button a search field
 *  shows. */
function onClearButton(el: HTMLElement, clientX: number): boolean {
  const button = proxyValueOf(el) === "" ? null : searchClear(el);
  const at = acrossField(el, clientX);
  return button !== null && at >= button[0] && at <= button[1];
}

/** How long after the frame has the field its look is said again: a
 *  focus style that transitions has reached its end by then. */
export const PLAN_PROXY_LOOK_SETTLE_MS = 400;

/** The field's own look the proxy sets itself (its place, and its hiding
 *  when out of view): never said to the frame. */
const OWN = new Set<string>(["transform", "opacity"]);

function lookOf(view: Window, el: Element): string[] {
  const style = view.getComputedStyle(el);
  return PLAN_PROXY_LOOK.map((name) => style.getPropertyValue(name));
}

/** The field and the elements near it whose look its focus may change, with
 *  their look now: its parents up to three levels (within the page body)
 *  and everything under the highest, at most 61 in all. */
export function lookAround(
  control: HTMLElement,
): { el: Element; look: string[] }[] {
  const view = control.ownerDocument.defaultView;
  if (!view) return [];
  let top: Element = control;
  for (let n = 0; n < 3; n += 1) {
    const up = readOwn(top, "parentElement");
    if (
      !up ||
      readOwn(up, "localName") === "cp-page-body" ||
      callOwn(up, "hasAttribute", "data-cp-twin-box")
    )
      break;
    top = up;
  }
  const near = [top, ...Array.from(callOwn(top, "querySelectorAll", "*"))]
    .filter((el) => el !== control)
    .slice(0, 60);
  return [control, ...near].map((el) => ({ el, look: lookOf(view, el) }));
}

/** The twin's controls a Tab moves between, in document order. */
function tabOrder(control: HTMLElement): HTMLElement[] {
  const root = control.getRootNode() as ShadowRoot;
  const body = root.querySelector("cp-page-body") ?? root;
  return Array.from(
    body.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, [tabindex], [contenteditable]",
    ),
  ).filter((el) => {
    if (readOwn(el as HTMLInputElement, "disabled")) return false;
    if (callOwn(el, "getAttribute", "tabindex") === "-1") return false;
    if (
      readOwn(el, "localName") === "input" &&
      (el as HTMLInputElement).type === "hidden"
    )
      return false;
    // Within an editable region: the region is the stop.
    const region = editableAround(el);
    return !region || !isEditableAttr(region);
  });
}

/** A clip path that keeps a box all but `hole` (its own px). */
export function holeClipPath(hole: {
  x: number;
  y: number;
  width: number;
  height: number;
}): string {
  const px = (n: number) => `${Math.round(n * 100) / 100}px`;
  const left = px(hole.x);
  const top = px(hole.y);
  const right = px(hole.x + hole.width);
  const bottom = px(hole.y + hole.height);
  return (
    `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ` +
    `${left} ${top}, ${right} ${top}, ${right} ${bottom}, ${left} ${bottom}, ${left} ${top})`
  );
}

/** The text field a tap on a page's picture hit (#33478), in the page's CSS
 *  px: the last drawn of those there, as the one on top. */
export function pictureFieldAt(
  fields: readonly PagePictureField[],
  point: { x: number; y: number },
): PagePictureField | null {
  return (
    fields.findLast(
      (field) =>
        point.x >= field.x &&
        point.x <= field.x + field.width &&
        point.y >= field.y &&
        point.y <= field.y + field.height,
    ) ?? null
  );
}

/**
 * A stand-in for a field a picture shows (#33478): a picture has no field to
 * focus, and the keyboard opens only for a focus given in the tap. It is
 * see-through until something is typed, then has `paper` behind it, and is
 * drawn as the page draws the field once the frame says how. Appended to
 * `layer`, whose top left is the page's; `drawn` is the layer's px for each of
 * the page's.
 */
function pictureControl(
  layer: HTMLElement,
  field: PagePictureField,
  drawn: number,
  paper: string,
): { host: HTMLElement; control: HTMLElement } {
  const doc = layer.ownerDocument;
  const host = doc.createElement("div");
  host.dataset.testid = "plan-canvas-picture-field";
  host.style.cssText =
    "position:absolute;left:0;top:0;transform-origin:0 0;" +
    `transform:scale(${drawn})`;
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent =
    "::placeholder{color:var(--cp-placeholder);opacity:1}" +
    "[data-no-clear]::-webkit-search-cancel-button{display:none}" +
    "[data-field]{position:absolute;box-sizing:border-box;margin:0;" +
    "appearance:none;-webkit-appearance:none;outline:none;resize:none;" +
    "overflow:hidden;background:transparent;border:0 solid transparent;" +
    "border-radius:0;padding:0 8px;font:16px sans-serif}";
  const box = doc.createElement("div");
  box.setAttribute("data-cp-twin-box", "");
  const body = doc.createElement("cp-page-body");
  const control = doc.createElement(
    field.kind === "textarea" ? "textarea" : "input",
  );
  if (control.localName === "input")
    control.setAttribute(
      "type",
      NOT_TEXT.has(field.kind) ? "text" : field.kind,
    );
  control.setAttribute("data-field", "");
  control.style.left = `${field.x}px`;
  control.style.top = `${field.y}px`;
  control.style.width = `${field.width}px`;
  control.style.height = `${field.height}px`;
  control.addEventListener(
    "input",
    () => {
      if (!control.style.backgroundColor)
        control.style.backgroundColor = paper || "Canvas";
    },
    { once: true },
  );
  body.append(control);
  box.append(body);
  root.append(style, box);
  layer.append(host);
  return { host, control };
}

/** Draws a picture's stand-in as its frame draws the field. */
function drawPictureControl(
  live: { el: HTMLElement; host: HTMLElement },
  drawn: PlanProxyDrawn,
) {
  for (const [name, value] of Object.entries(drawn.style))
    live.el.style.setProperty(name, value);
  // The hole shows what is under the frame, so nothing of the picture may
  // come through a field with a see-through background of its own.
  const own = drawn.style["background-color"];
  if (drawn.behind) {
    live.el.style.setProperty("background-color", drawn.behind);
    if (own)
      live.el.style.setProperty(
        "background-image",
        `linear-gradient(${own}, ${own})`,
      );
  }
  if (drawn.placeholder) live.el.setAttribute("placeholder", drawn.placeholder);
  live.host.style.setProperty("--cp-placeholder", drawn.placeholderColor);
  live.el.toggleAttribute("data-no-clear", !drawn.clears);
}

/** The proxies started so far, each one's `id`. */
let proxyCount = 0;

/** A proxy in use. */
interface Live {
  el: HTMLElement;
  host: HTMLElement;
  box: HTMLElement | null;
  path: number[];
  /** The number of the copy the path is of. */
  shot?: number;
  /** Where a page's picture showed the field, for one started there. */
  picture: PagePictureField | null;
  /** What is typed goes after what the frame's field held, not known here
   *  until the frame has said it (`PlanProxyState.append`). */
  append: boolean;
  /** The field's value when the proxy started: typing nothing leaves the
   *  frame's own value standing. */
  startValue: string;
  /** The pending tap when it started: begin waits for the tap that
   *  promoted it to be replayed first. */
  since: unknown;
  tapSeen: boolean;
  /** The Enter in a textarea it ends on, before its frame was heard. */
  step: PlanTypedStep | null;
  /** Where across a picture's search field the tap was (`acrossField`): on its
   *  clear button, which only the frame can tell, it clears the field. */
  clear?: number;
  seq: number;
  /** Its own number: the frame's answers carry it back. */
  id: number;
  phase: "local" | "begun" | "ready" | "ending";
  composing: boolean;
  field: PlanProxyField | null;
  sent: { value: string; start: number; end: number } | null;
  style: string | null;
  boxInert: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  detach: () => void;
  /** It and its neighbours, with their look before the focus
   *  (`lookAround`). */
  around: { el: Element; look: string[] }[];
  /** The last look said to the frame. */
  lookSent: string | null;
  lookTimer: ReturnType<typeof setTimeout> | null;
}

/** An Enter in a textarea, the last thing typed: the page may send the text
 *  (#33904), so what was there before it is said first, and the key with the
 *  new line it made. One with more typed after it is that new line only: the
 *  page, live long after, would send at once and take the rest with it. */
interface PlanTypedStep {
  at: number;
  before: PlanProxyState;
  after: PlanProxyState;
  edit: PlanProxyEdit;
}

/** What was typed in a proxy that ended before its frame was heard. */
export interface PlanTypedAhead {
  /** When it ended. */
  at: number;
  path: number[];
  shot?: number;
  picture: PagePictureField | null;
  state: PlanProxyState;
  step: PlanTypedStep | null;
  clear?: number;
  typed: boolean;
  key?: PlanProxyEndKey;
}

/** A canvas's gestures (a pan, a pinch, a wheel, a carried page): each ends
 *  any proxy (`dispatchEvent(new Event("gesture"))`). */
export type PlanGestureBus = EventTarget;

export interface TwinTextProxy {
  /** A proxy is in use (its twin is held, and drawn under its frame). */
  active: boolean;
  /** The clip path cut into the shown frame over its field, if any. */
  hole: string | undefined;
  /** Focuses `control` (a twin's text control, from `twinTextControl`) as
   *  the proxy, inside the person's tap; false when it can't be. */
  start: (
    control: HTMLElement,
    clientX: number,
    pendingTap: unknown,
    viaKey?: boolean,
  ) => boolean;
  /** As `start`, for a field a tap hit in the page's picture (#33478): a
   *  stand-in for it is put in `layer`, and goes with the proxy. */
  startOnPicture: (tap: {
    layer: HTMLElement;
    field: PagePictureField;
    /** The layer's px for each of the page's. */
    drawn: number;
    /** What is behind the text typed before the frame is heard. */
    paper?: string;
    clientX: number;
    pendingTap: unknown;
  }) => boolean;
  /** Whether a proxy is in use now (for a replayed tap: focus nothing). */
  isActive: () => boolean;
  /** Whether it is there still taking what is typed: one the person has left,
   *  which waits for the frame's answer, gives way to the next. */
  isTaking: () => boolean;
  /** Whether what was typed in one that ended still waits for its frame. */
  isWaiting: () => boolean;
  /** Whether an event came from the proxy itself (its own caret moves). */
  owns: (event: Event) => boolean;
  /** The frame's bridge can take messages: the proxy's begin is sent once
   *  the tap that promoted it was replayed. */
  bridgeReady: (state: { pendingTap: unknown; replayed: boolean }) => void;
  /** The frame's bridge can take messages: what was typed in a proxy that has
   *  ended goes in. Before a tap is made there, on one of `controls`: that may
   *  send it. `until`: only what ended by then, as more taps follow. */
  flush: (
    controls?: readonly PageControlTap[],
    tappedAt?: number,
    until?: number,
  ) => void;
  /** A bridge message from the frame; true when it was the proxy's. */
  onMessage: (message: PlanBridgeMessage) => boolean;
  /** The frame went (eviction, a new frame): the proxy it had ends at once. */
  frameGone: () => void;
  /** The person used the frame itself (a press in it, or it took the
   *  focus): a tap elsewhere on the design, which blurs the proxy. */
  frameUsed: () => void;
  /** The person went elsewhere (#33479): the proxy ends, and what they typed
   *  goes in its field, but no Enter or Tab is made after it. `gone`: from
   *  the page, so a tap on a clear button is not made either. */
  leave: (gone?: boolean) => void;
}

/** The text the person left in the field at that path, if it is that kind of
 *  field (the bridge's `fieldKind`) in a page with as many (its `FIELDS`). */
function heldValue(
  fields: readonly PlanField[] | null,
  body: Element,
  path: readonly number[],
  control: HTMLInputElement | HTMLTextAreaElement,
): string | undefined {
  const at = path.join();
  const tag = control.localName.toUpperCase();
  const type = tag === "INPUT" ? control.type : "";
  const names = ["name", "id", "placeholder"]
    .map((name) => control.getAttribute(name) ?? "")
    .join("|");
  const kind = `${tag}:${type}:${names}`;
  const of = callOwn(
    body,
    "querySelectorAll",
    "input, textarea, select, [contenteditable]",
  ).length;
  const value = fields?.find(
    (field) =>
      field.kind === kind.slice(0, 200) &&
      field.of === of &&
      field.path.join() === at,
  )?.value;
  return typeof value === "string" ? value : undefined;
}

/**
 * The proxy field of one page (`CanvasPage`): `enabled` where the canvas
 * needs one (WebKit, a page in the twin engine).
 */
export function useTwinTextProxy({
  enabled,
  frameRef,
  showing,
  mounted,
  gestures,
  loadMs,
  held = () => null,
  typedAhead,
  onFocus,
  onRestart = () => {},
  onGive = () => {},
  leftFor = () => false,
}: {
  enabled: boolean;
  frameRef: RefObject<HTMLIFrameElement | null>;
  showing: boolean;
  mounted: boolean;
  gestures: PlanGestureBus | null;
  /** How long the frame may take to be heard before the proxy gives up. */
  loadMs: number;
  /** The fields the person changed in the page, which its frame is given back
   *  (#33634): its twin may be a copy from before. */
  held?: () => readonly PlanField[] | null;
  /** What waits for a frame to be heard. On a picture it is the page's, not
   *  its frame's (#33479): that can be let go, or started again, first. */
  typedAhead: PlanTypedAhead[];
  /** The proxy took the focus: its page holds it, as a focused frame does. */
  onFocus: () => void;
  /** A Tab moved the proxy to another field: say it to the frame, as
   *  after a tap (`bridgeReady`). */
  onRestart?: () => void;
  /** What the person typed here is about to go into the frame's fields. */
  onGive?: (before: boolean) => void;
  /** What takes the focus of a page that is let go while it is typed in: the
   *  frame of the page the person went to, null when that has none for them,
   *  false when they went to no other page. */
  leftFor?: () => HTMLIFrameElement | null | false;
}): TwinTextProxy {
  const liveRef = useRef<Live | null>(null);
  const queueRef = useRef(typedAhead);
  queueRef.current = typedAhead;
  // A twin's field is known by its place alone, and is of its frame.
  const keepPictured = () => {
    const kept = queueRef.current.filter((each) => each.picture);
    queueRef.current.splice(0, Infinity, ...kept);
  };
  const [active, setActive] = useState(false);
  const [hole, setHole] = useState<string | undefined>(undefined);
  const showingRef = useRef(showing);
  showingRef.current = showing;
  const heldRef = useRef(held);
  heldRef.current = held;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const onRestartRef = useRef(onRestart);
  onRestartRef.current = onRestart;
  const onGiveRef = useRef(onGive);
  onGiveRef.current = onGive;
  const mountedRef = useRef(mounted);
  mountedRef.current = mounted;
  const leftForRef = useRef(leftFor);
  leftForRef.current = leftFor;

  const post = useCallback(
    (message: unknown) => {
      try {
        frameRef.current?.contentWindow?.postMessage(message, "*");
      } catch {
        // A frame that went: nothing to say.
      }
    },
    [frameRef],
  );

  const stateOf = (live: Live): PlanProxyState => {
    const selection = proxySelectionOf(live.el);
    return {
      value: proxyValueOf(live.el),
      selectionStart: selection.start,
      selectionEnd: selection.end,
      seq: live.seq,
      id: live.id,
      ...(live.append && { append: true as const }),
    };
  };

  // Everything the proxy changed, put back: the twin inert, the field's own
  // style, no hole. Its value stays as typed until the twin is drawn again.
  const finish = useCallback(() => {
    const live = liveRef.current;
    if (!live) return;
    liveRef.current = null;
    if (live.timer !== null) clearTimeout(live.timer);
    if (live.lookTimer !== null) clearTimeout(live.lookTimer);
    live.detach();
    const root = live.el.getRootNode();
    if ((root as ShadowRoot).activeElement === live.el) live.el.blur();
    if (live.style === null) live.el.removeAttribute("style");
    else live.el.setAttribute("style", live.style);
    if (live.boxInert) live.box?.setAttribute("inert", "");
    live.host.removeAttribute("data-text-proxy");
    if (live.picture) live.host.remove();
    // #34646: React gives the focus back to the twin when the typing ends in
    // the commit that lets the page go for another one. There it is a black
    // frame around the twin, and iOS stops drawing it once the other page
    // takes the focus. So it goes to that page, at once or not at all, unless
    // something else has taken it meanwhile. A picture's stand-in is gone by
    // then and leaves it on nothing, unless its typing had ended before.
    const { host } = live;
    const held = live.picture && live.phase !== "ending" ? document.body : host;
    queueMicrotask(() => {
      if (
        mountedRef.current ||
        document.activeElement !== held ||
        host.shadowRoot?.activeElement ||
        liveRef.current?.host === host
      )
        return;
      const next = leftForRef.current();
      if (next === false) return;
      host.blur();
      next?.focus({ preventScroll: true });
    });
    setHole(undefined);
    setActive(false);
  }, []);

  const later = (live: Live, ms: number, act: () => void) => {
    if (live.timer !== null) clearTimeout(live.timer);
    live.timer = setTimeout(() => {
      live.timer = null;
      if (liveRef.current === live) act();
    }, ms);
  };

  /** Ends the proxy: with `commit`, the value goes into the frame's field
   *  first (now, or once its bridge is heard). */
  const end = useCallback(
    (commit: boolean, key?: PlanProxyEndKey) => {
      const live = liveRef.current;
      if (!live || live.phase === "ending") return;
      const state = stateOf(live);
      if (live.phase === "local") {
        const typed = live.step !== null || state.value !== live.startValue;
        if (commit && (typed || key || live.clear !== undefined))
          queueRef.current.push({
            at: Date.now(),
            path: live.path,
            shot: live.shot,
            picture: live.picture,
            state,
            step: live.step,
            clear: live.clear,
            typed,
            key,
          });
        finish();
        return;
      }
      live.phase = "ending";
      // What it was all said is not said again: the page may have done
      // something with it since (#33904).
      const value = live.sent?.value === state.value ? null : state.value;
      post(
        planProxyEnd({ ...state, value, from: live.sent?.value }, commit, key),
      );
      // Its listeners go now; its pixels stay until the frame has the value.
      live.detach();
      live.detach = () => {};
      if (live.lookTimer !== null) clearTimeout(live.lookTimer);
      live.lookTimer = null;
      const root = live.el.getRootNode() as ShadowRoot;
      if (root.activeElement === live.el) live.el.blur();
      // And the twin is out of reach again at once: a focus moving into it
      // (a key the proxy left to the browser) finds nothing to take it.
      if (live.boxInert) live.box?.setAttribute("inert", "");
      queueMicrotask(() => {
        // (A field a Tab moved the proxy to is the proxy's own.)
        const now = root.activeElement as HTMLElement | null;
        if (now && now !== liveRef.current?.el && live.box?.contains(now))
          now.blur();
      });
      later(live, PLAN_PROXY_ANSWER_MS, finish);
    },
    // stateOf and later read their arguments only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [finish, post],
  );
  const endRef = useRef(end);
  endRef.current = end;

  // Onto the frame's field: the proxy drawn on its box, and the frame's
  // hole cut there. A field the frame scrolled out of its view, even in
  // part, gets no hole: the frame's own field (which has the value) shows.
  const align = useCallback(() => {
    const live = liveRef.current;
    const frame = frameRef.current;
    if (!live || !frame || !live.field || !showingRef.current) return;
    const el = live.el;
    const { rect } = live.field;
    if (live.picture) {
      el.style.width = `${rect.width}px`;
      el.style.height = `${rect.height}px`;
    }
    el.style.removeProperty("transform");
    el.style.removeProperty("opacity");
    const view = { width: frame.clientWidth, height: frame.clientHeight };
    const inView =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.x >= -0.5 &&
      rect.y >= -0.5 &&
      rect.x + rect.width <= view.width + 0.5 &&
      rect.y + rect.height <= view.height + 0.5;
    if (!inView) {
      el.style.setProperty("opacity", "0");
      setHole(undefined);
      return;
    }
    const frameBox = frame.getBoundingClientRect();
    const ratio =
      frame.offsetWidth > 0 && frameBox.width > 0
        ? frameBox.width / frame.offsetWidth
        : 1;
    const own = el.getBoundingClientRect();
    const dx = (frameBox.left + rect.x * ratio - own.left) / ratio;
    const dy = (frameBox.top + rect.y * ratio - own.top) / ratio;
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01)
      el.style.setProperty("transform", `translate(${dx}px, ${dy}px)`);
    // The field's own box only: anything else there is the frame's, live
    // (a counter, a message), and the frame draws the focus look around
    // the field itself (`sayLook`).
    setHole(holeClipPath(rect));
  }, [frameRef]);

  // The look the focus gave the field and its neighbours (a ring, a
  // wrapper's :focus-within border, a label's colour), for the frame's own
  // elements to draw while the proxy lasts: its hole shows the field only.
  const sayLook = (live: Live) => {
    if (live.phase !== "begun" && live.phase !== "ready") return;
    const page = live.el.ownerDocument.defaultView;
    const body = (live.el.getRootNode() as ShadowRoot).querySelector(
      "cp-page-body",
    );
    if (!page || !body) return;
    const looks: PlanProxyLook[] = [];
    for (const { el, look } of live.around) {
      if (!readOwn(el, "isConnected")) continue;
      const now = lookOf(page, el);
      const style: Record<string, string> = {};
      PLAN_PROXY_LOOK.forEach((name, n) => {
        if (now[n] === look[n]) return;
        if (el === live.el && OWN.has(name)) return;
        style[name] = now[n]!;
      });
      if (Object.keys(style).length === 0) continue;
      const path = pathOfElement(body, el);
      if (path) looks.push({ path, style });
    }
    const key = JSON.stringify(looks);
    if (key === live.lookSent) return;
    live.lookSent = key;
    post(planProxyLook(live.id, looks));
  };

  // What the frame says the field holds stands (a script may reformat it):
  // taken once the frame has every input the proxy sent.
  const mirror = (live: Live, field: PlanProxyField) => {
    if (live.composing || field.seq !== live.seq) return;
    // It has all that was typed after its own value: whole from here on.
    live.append = false;
    const value = proxyValueOf(live.el);
    if (field.value === value) return;
    const selection = proxySelectionOf(live.el);
    const plain = editsValue(live.el);
    const caret = plain ? mapCaret(value, selection.end, field.value) : null;
    // What the frame has already: the select event a new caret fires (at
    // once in some engines) sends nothing back.
    live.sent = { value: field.value, start: caret ?? 0, end: caret ?? 0 };
    setProxyValue(live.el, field.value);
    if (caret !== null) setProxySelection(live.el, caret, caret);
    else {
      const text = live.el.textContent ?? "";
      setProxySelection(live.el, text.length, text.length);
    }
    const now = proxySelectionOf(live.el);
    live.sent = { value: field.value, start: now.start, end: now.end };
  };

  const send = (live: Live, input: PlanProxyEdit = {}) => {
    if (live.phase !== "begun" && live.phase !== "ready") return;
    const selection = proxySelectionOf(live.el);
    const value = proxyValueOf(live.el);
    const sent = live.sent;
    if (
      sent &&
      sent.value === value &&
      sent.start === selection.start &&
      sent.end === selection.end &&
      input.composing !== false
    )
      return;
    live.seq += 1;
    live.sent = { value, start: selection.start, end: selection.end };
    post(
      planProxyInput(
        {
          value,
          selectionStart: selection.start,
          selectionEnd: selection.end,
          seq: live.seq,
          id: live.id,
          ...(live.append && { append: true as const }),
          ...(sent && { from: sent.value }),
        },
        input,
      ),
    );
  };

  const start = useCallback(
    (
      control: HTMLElement,
      clientX: number,
      pendingTap: unknown,
      viaKey = false,
      picture: PagePictureField | null = null,
    ): boolean => {
      if (!enabled || !editsValue(control as Element)) return false;
      const root = control.getRootNode();
      if (!(root instanceof ShadowRoot)) return false;
      const host = root.host as HTMLElement;
      const body = root.querySelector("cp-page-body");
      // A stand-in's place says nothing of the page's: its box does.
      const path = picture ? [] : body ? pathOfElement(body, control) : null;
      if (!path) return false;
      // One proxy at a time: a tap on another field ends the last.
      endRef.current(true);
      finish();
      // A copy with none of the person's text yet (#33634).
      if (!picture && body && editsValue(control)) {
        const typed = heldValue(heldRef.current(), body, path, control);
        if (typed !== undefined && control.value === control.defaultValue)
          setProxyValue(control, typed);
      }
      // Its neighbours' look before the focus: what the focus changes shows
      // through the hole too.
      const around = picture ? [] : lookAround(control);
      const box = root.querySelector<HTMLElement>("[data-cp-twin-box]");
      const boxInert = box?.hasAttribute("inert") ?? false;
      box?.removeAttribute("inert");
      const style = control.getAttribute("style");
      // Touchable and selectable (the twin's box takes neither), and its
      // text at least legible size while it takes the focus: iOS zooms the
      // page in to a smaller field's text, and at the canvas's zoom that
      // would show the stand-in. Put back before anything is drawn.
      control.style.setProperty("pointer-events", "auto");
      control.style.setProperty("user-select", "text");
      control.style.setProperty("-webkit-user-select", "text");
      const view = control.ownerDocument.defaultView;
      const fontSize = view
        ? parseFloat(view.getComputedStyle(control).fontSize) || 0
        : 0;
      const small = fontSize > 0 && fontSize < PLAN_PROXY_IOS_LEGIBLE_PX;
      const ownFont = control.style.getPropertyValue("font-size");
      const ownFontPriority = control.style.getPropertyPriority("font-size");
      if (small)
        control.style.setProperty(
          "font-size",
          `${PLAN_PROXY_IOS_LEGIBLE_PX}px`,
          "important",
        );
      host.setAttribute("data-text-proxy", "");
      const caret = caretAtPoint(control, clientX);
      const clears = !picture && onClearButton(control, clientX);
      try {
        control.focus({ preventScroll: true });
      } catch {
        // An element that can't take the focus: no proxy.
      }
      if (small) {
        if (ownFont)
          control.style.setProperty("font-size", ownFont, ownFontPriority);
        else control.style.removeProperty("font-size");
      }
      if ((root as ShadowRoot).activeElement !== control) {
        if (style === null) control.removeAttribute("style");
        else control.setAttribute("style", style);
        if (boxInert) box?.setAttribute("inert", "");
        host.removeAttribute("data-text-proxy");
        return false;
      }
      const length = proxyValueOf(control).length;
      if (editsValue(control)) {
        // Tabbed into, its text is selected, as a browser does.
        if (viaKey) setProxySelection(control, 0, length);
        else {
          const at = caret ?? length;
          setProxySelection(control, at, at);
        }
      } else {
        const text = control.textContent?.length ?? 0;
        setProxySelection(control, text, text);
      }
      const live: Live = {
        el: control,
        host,
        box,
        path,
        shot: picture ? undefined : twinShot(host),
        picture,
        append: picture !== null,
        startValue: proxyValueOf(control),
        since: pendingTap,
        // Moved here by a Tab: no tap of its own to wait for.
        tapSeen: viaKey,
        step: null,
        ...(picture?.kind === "search" && {
          clear: acrossField(control, clientX),
        }),
        seq: 0,
        id: (proxyCount += 1),
        phase: "local",
        composing: false,
        field: null,
        sent: null,
        style,
        boxInert,
        timer: null,
        detach: () => {},
        around,
        lookSent: null,
        lookTimer: null,
      };
      // An Enter in a textarea, until the new line it makes is there.
      let enter: {
        before: PlanProxyState;
        keys: PlanProxyEdit["enter"];
      } | null = null;
      // Text still being composed goes too (#33904): a press in the page may
      // send it, and the page hears of that press first.
      const onInput = (event: Event) => {
        const input = event as InputEvent;
        const inputType = input.inputType || "insertText";
        // Safari takes a composed text out as it is confirmed, and puts it
        // back: said once, at the composition's end.
        if (inputType === "deleteCompositionText") return;
        const edit: PlanProxyEdit = { inputType, data: input.data ?? null };
        if (live.composing) edit.composing = true;
        live.step = null;
        if (enter && /^insert(LineBreak|Paragraph)$/.test(inputType)) {
          edit.enter = enter.keys;
          if (live.phase === "local")
            live.step = {
              at: Date.now(),
              before: enter.before,
              after: stateOf(live),
              edit,
            };
        }
        enter = null;
        send(live, edit);
      };
      const onCompositionStart = () => {
        live.composing = true;
      };
      const onCompositionEnd = (event: Event) => {
        live.composing = false;
        send(live, {
          inputType: "insertCompositionText",
          data: (event as CompositionEvent).data ?? null,
          composing: false,
        });
        // Said while it was composed, and nothing sent since.
        if (live.field) mirror(live, live.field);
      };
      const onSelect = () => send(live);
      const clearField = () => {
        setProxyValue(control, "");
        control.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "deleteContentBackward",
          }),
        );
      };
      // Its clear button, where the browser gives the tap to the field alone
      // (iOS). A click is the tap's last event.
      const onClick = (event: MouseEvent) => {
        if (onClearButton(control, event.clientX)) clearField();
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          event.key === "Tab" &&
          !event.isComposing &&
          !live.composing &&
          !event.ctrlKey &&
          !event.metaKey
        ) {
          // Never into the twin's hidden copies: the next text field takes
          // the proxy, else (an editable region too) the frame takes the
          // focus on from its own field.
          event.preventDefault();
          const order = tabOrder(control);
          const at = order.indexOf(control);
          const next =
            at < 0 ? undefined : order[at + (event.shiftKey ? -1 : 1)];
          if (
            next &&
            twinTextControl(next) === next &&
            startRef.current(next, Number.NaN, live.since, true)
          ) {
            onRestartRef.current();
            return;
          }
          endRef.current(true, event.shiftKey ? "ShiftTab" : "Tab");
          try {
            frameRef.current?.focus({ preventScroll: true });
          } catch {
            // No frame to hand the focus to.
          }
          return;
        }
        enter = null;
        // (229: WebKit says the Enter that ends a composition after its end.)
        if (
          event.key !== "Enter" ||
          event.isComposing ||
          event.keyCode === 229 ||
          live.composing
        )
          return;
        if (control.localName === "textarea") {
          enter = {
            before: stateOf(live),
            keys: { shift: event.shiftKey, alt: event.altKey },
          };
          return;
        }
        // Never the twin's own form: the frame's field submits instead.
        event.preventDefault();
        endRef.current(true, "Enter");
      };
      const onBlur = () => endRef.current(true);
      // The twin's form never submits (it would navigate the canvas).
      const onSubmit = (event: Event) => event.preventDefault();
      control.addEventListener("input", onInput);
      control.addEventListener("compositionstart", onCompositionStart);
      control.addEventListener("compositionend", onCompositionEnd);
      control.addEventListener("select", onSelect);
      control.addEventListener("keyup", onSelect);
      control.addEventListener("pointerup", onSelect);
      control.addEventListener("click", onClick);
      control.addEventListener("keydown", onKeyDown);
      control.addEventListener("blur", onBlur);
      root.addEventListener("submit", onSubmit, true);
      live.detach = () => {
        control.removeEventListener("input", onInput);
        control.removeEventListener("compositionstart", onCompositionStart);
        control.removeEventListener("compositionend", onCompositionEnd);
        control.removeEventListener("select", onSelect);
        control.removeEventListener("keyup", onSelect);
        control.removeEventListener("pointerup", onSelect);
        control.removeEventListener("click", onClick);
        control.removeEventListener("keydown", onKeyDown);
        control.removeEventListener("blur", onBlur);
        root.removeEventListener("submit", onSubmit, true);
      };
      liveRef.current = live;
      if (clears) clearField();
      // A frame not heard from in time (slow, or it failed to load): the
      // proxy ends; what was typed waits for the frame, if it comes.
      later(live, loadMs, () => endRef.current(true));
      setActive(true);
      onFocusRef.current();
      return true;
    },
    // send and later read their arguments only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, finish, loadMs],
  );

  const startRef = useRef(start);
  startRef.current = start;

  const startOnPicture = useCallback<TwinTextProxy["startOnPicture"]>(
    ({ layer, field, drawn, paper = "", clientX, pendingTap }) => {
      // One its page cannot be asked for (#33479) would take what is typed
      // and lose it.
      if (!enabled || field.kind === "editable" || !field.control) return false;
      const { host, control } = pictureControl(layer, field, drawn, paper);
      if (startRef.current(control, clientX, pendingTap, false, field))
        return true;
      host.remove();
      return false;
    },
    [enabled],
  );

  // A proxy's begin: what was typed, up to an Enter it ends on, and that. The
  // last value it says.
  const sayBegin = (
    {
      path,
      shot,
      picture,
      step,
      clear,
    }: Pick<PlanTypedAhead, "path" | "shot" | "picture" | "step" | "clear">,
    value: string | null,
    state: PlanProxyState,
  ): string | null => {
    post(
      planProxyBegin(
        path,
        step ? { ...step.before, seq: state.seq } : { ...state, value },
        picture?.control,
        clear,
        shot,
      ),
    );
    if (!step) return value;
    const { before, after, edit } = step;
    post(
      planProxyInput({ ...after, seq: state.seq, from: before.value }, edit),
    );
    return after.value;
  };

  const flush = useCallback<TwinTextProxy["flush"]>(
    (controls, tappedAt = 0, until = Infinity) => {
      const later = queueRef.current.findIndex(({ at }) => at > until);
      const typed = queueRef.current.splice(0, later < 0 ? Infinity : later);
      if (typed.length > 0)
        onGiveRef.current(typed[0]!.at <= (tappedAt || Infinity));
      const names = [
        ...(controls ?? []),
        ...[...typed, liveRef.current].flatMap(
          (each) => each?.picture?.control ?? [],
        ),
      ];
      if (typed.length > 0 && names.length > 0)
        post(planNameControls(names, controls !== undefined));
      for (const queued of typed) {
        const { state, typed: any, key, step } = queued;
        // Something came after that Enter: more typing, or a press.
        if (
          queued !== typed.at(-1) ||
          liveRef.current ||
          (step && tappedAt > step.at)
        )
          queued.step = null;
        const said = sayBegin(queued, any ? state.value : null, state);
        const value = !any || said === state.value ? null : state.value;
        post(
          planProxyEnd({ ...state, value, from: said ?? undefined }, true, key),
        );
      }
    },
    [post],
  );

  const bridgeReady = useCallback(
    ({ pendingTap, replayed }: { pendingTap: unknown; replayed: boolean }) => {
      // What ended before the frame was heard goes in first.
      flush();
      const live = liveRef.current;
      if (!live || live.phase !== "local") return;
      if (pendingTap !== live.since) live.tapSeen = true;
      if (!live.tapSeen || !replayed) return;
      const state = stateOf(live);
      const typed = state.value !== live.startValue;
      onGiveRef.current(false);
      live.phase = "begun";
      const said = sayBegin(live, typed ? state.value : null, state);
      const stepped = live.step !== null;
      live.sent = {
        value: said ?? state.value,
        start: stepped ? -1 : state.selectionStart,
        end: stepped ? -1 : state.selectionEnd,
      };
      live.step = null;
      if (stepped) send(live);
      // An older bridge never answers: #30016's second tap.
      later(live, PLAN_PROXY_ANSWER_MS, finish);
    },
    // stateOf and later read their arguments only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [finish, flush, post],
  );

  const onMessage = useCallback(
    (message: PlanBridgeMessage): boolean => {
      if (
        message.type !== "proxy-ready" &&
        message.type !== "proxy-sync" &&
        message.type !== "proxy-missing"
      )
        return false;
      const live = liveRef.current;
      // An answer to an earlier proxy (one queued, or one that timed out)
      // is not this one's.
      if (!live || live.phase === "local" || message.id !== live.id)
        return true;
      if (message.type === "proxy-missing") {
        finish();
        return true;
      }
      if (live.phase === "ending") {
        if (message.type === "proxy-sync" && message.ended) finish();
        return true;
      }
      if (message.type === "proxy-ready") {
        if (live.phase !== "begun") return true;
        live.phase = "ready";
        if (live.timer !== null) clearTimeout(live.timer);
        live.timer = null;
        // The frame's value replaces the twin's when nothing was typed, and
        // is the typed value (perhaps reformatted) otherwise; once it has
        // every input sent since, as each sync is.
        live.field = message;
        if (live.picture && message.drawn)
          drawPictureControl(live, message.drawn);
        mirror(live, message);
        // Once more when a focus style that transitions has settled.
        live.lookTimer = setTimeout(() => {
          live.lookTimer = null;
          if (liveRef.current === live) sayLook(live);
        }, PLAN_PROXY_LOOK_SETTLE_MS);
      } else {
        live.field = message;
        mirror(live, message);
      }
      sayLook(live);
      align();
      return true;
    },
    // mirror reads its arguments only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [align, finish],
  );

  // Shown: onto the frame's field.
  useLayoutEffect(() => {
    if (showing) align();
  }, [showing, align]);

  // A pan, a pinch, a wheel or a carried page ends it.
  useEffect(() => {
    if (!gestures || !active) return;
    const onGesture = () => endRef.current(true);
    gestures.addEventListener("gesture", onGesture);
    return () => gestures.removeEventListener("gesture", onGesture);
  }, [gestures, active]);

  // Let go (evicted): its frame is gone with the value it had.
  useEffect(() => {
    if (!mounted) {
      if (liveRef.current?.picture) endRef.current(true);
      keepPictured();
      finish();
    }
  }, [mounted, finish]);
  useEffect(() => () => finish(), [finish]);

  const frameGone = useCallback(() => {
    keepPictured();
    // One on a picture that no frame has heard of goes on without it.
    const live = liveRef.current;
    if (!live?.picture || live.phase !== "local") finish();
  }, [finish]);

  const leave = useCallback((gone = false) => {
    endRef.current(true);
    const kept = queueRef.current.filter((each) => each.typed || !gone);
    for (const queued of kept) {
      queued.key = undefined;
      queued.step = null;
    }
    queueRef.current.splice(0, Infinity, ...kept);
  }, []);

  const frameUsed = useCallback(() => {
    // Only once the frame has the field: the replayed tap's own press comes
    // before that.
    if (liveRef.current?.phase === "ready") endRef.current(true);
  }, []);

  return {
    active,
    hole,
    start,
    startOnPicture,
    isActive: useCallback(() => liveRef.current !== null, []),
    isWaiting: useCallback(() => queueRef.current.length > 0, []),
    isTaking: useCallback(
      () => liveRef.current !== null && liveRef.current.phase !== "ending",
      [],
    ),
    owns: useCallback((event: Event) => {
      const live = liveRef.current;
      return live !== null && event.composedPath().includes(live.el);
    }, []),
    bridgeReady,
    flush,
    onMessage,
    frameGone,
    frameUsed,
    leave,
  };
}
