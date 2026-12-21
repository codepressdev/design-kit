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
 * - each value, caret and committed composition goes over the bridge to the
 *   frame's field, which takes it as typing (an input event, a change at
 *   the end), and the frame says back the field's value (a script may
 *   reformat it) and box;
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
  planProxyBegin,
  planProxyEnd,
  planProxyInput,
  type PlanBridgeMessage,
  type PlanProxyField,
  planProxyLook,
  PLAN_PROXY_LOOK,
  type PlanProxyEndKey,
  type PlanProxyLook,
  type PlanProxyState,
} from "./planBridge.ts";
import { pathOfElement } from "./shadowTwin.ts";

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

const editsValue = (
  el: Element,
): el is HTMLInputElement | HTMLTextAreaElement =>
  el.localName === "input" || el.localName === "textarea";

/** The text control a tap on a twin hit (a text input, a textarea or an
 *  editable region's root), or null: a button, select, checkbox or picker
 *  needs no keyboard, and a disabled or read-only field takes none. */
export function twinTextControl(hit: Element | null): HTMLElement | null {
  if (!hit) return null;
  const field = hit.closest("input, textarea");
  if (field) {
    const control = field as HTMLInputElement | HTMLTextAreaElement;
    if (control.disabled || control.readOnly) return null;
    if (
      control.localName === "input" &&
      NOT_TEXT.has((control.getAttribute("type") ?? "text").toLowerCase())
    )
      return null;
    return control;
  }
  // An editable region: its root (the outermost editable element).
  let editable: Element | null = hit.closest("[contenteditable]");
  if (!editable || !isEditableAttr(editable)) return null;
  for (
    let up = editable.parentElement?.closest("[contenteditable]") ?? null;
    up && isEditableAttr(up);
    up = up.parentElement?.closest("[contenteditable]") ?? null
  )
    editable = up;
  return editable as HTMLElement;
}

function isEditableAttr(el: Element): boolean {
  const value = (el.getAttribute("contenteditable") ?? "").toLowerCase();
  return value === "" || value === "true" || value === "plaintext-only";
}

/** A field's value, as its frame says it: an editable region's markup. */
export function proxyValueOf(el: HTMLElement): string {
  return editsValue(el) ? el.value : el.innerHTML;
}

function setProxyValue(el: HTMLElement, value: string) {
  if (editsValue(el)) el.value = value;
  else el.innerHTML = value;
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
  const range = doc.createRange();
  if (at) range.setStart(at.node, at.offset);
  else {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  range.collapse(true);
  const selection = doc.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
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
    const up = top.parentElement;
    if (
      !up ||
      up.localName === "cp-page-body" ||
      up.hasAttribute("data-cp-twin-box")
    )
      break;
    top = up;
  }
  const near = [top, ...Array.from(top.querySelectorAll("*"))]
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
    if ((el as HTMLInputElement).disabled) return false;
    if (el.getAttribute("tabindex") === "-1") return false;
    if (el.localName === "input" && (el as HTMLInputElement).type === "hidden")
      return false;
    // Within an editable region: the region is the stop.
    const region = el.parentElement?.closest("[contenteditable]");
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

/** The proxies started so far, each one's `id`. */
let proxyCount = 0;

/** A proxy in use. */
interface Live {
  el: HTMLElement;
  host: HTMLElement;
  box: HTMLElement | null;
  path: number[];
  /** The field's value when the proxy started: typing nothing leaves the
   *  frame's own value standing. */
  startValue: string;
  /** The pending tap when it started: begin waits for the tap that
   *  promoted it to be replayed first. */
  since: unknown;
  tapSeen: boolean;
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

interface Queued {
  path: number[];
  state: PlanProxyState;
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
  /** Whether a proxy is in use now (for a replayed tap: focus nothing). */
  isActive: () => boolean;
  /** Whether an event came from the proxy itself (its own caret moves). */
  owns: (event: Event) => boolean;
  /** The frame's bridge can take messages: the proxy's begin is sent once
   *  the tap that promoted it was replayed. */
  bridgeReady: (state: { pendingTap: unknown; replayed: boolean }) => void;
  /** A bridge message from the frame; true when it was the proxy's. */
  onMessage: (message: PlanBridgeMessage) => boolean;
  /** The frame went (eviction, a new frame): the proxy ends at once. */
  frameGone: () => void;
  /** The person used the frame itself (a press in it, or it took the
   *  focus): a tap elsewhere on the design, which blurs the proxy. */
  frameUsed: () => void;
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
  onFocus,
  onRestart = () => {},
}: {
  enabled: boolean;
  frameRef: RefObject<HTMLIFrameElement | null>;
  showing: boolean;
  mounted: boolean;
  gestures: PlanGestureBus | null;
  /** How long the frame may take to be heard before the proxy gives up. */
  loadMs: number;
  /** The proxy took the focus: its page holds it, as a focused frame does. */
  onFocus: () => void;
  /** A Tab moved the proxy to another field: say it to the frame, as
   *  after a tap (`bridgeReady`). */
  onRestart?: () => void;
}): TwinTextProxy {
  const liveRef = useRef<Live | null>(null);
  const queueRef = useRef<Queued[]>([]);
  const [active, setActive] = useState(false);
  const [hole, setHole] = useState<string | undefined>(undefined);
  const showingRef = useRef(showing);
  showingRef.current = showing;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const onRestartRef = useRef(onRestart);
  onRestartRef.current = onRestart;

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
        const typed = state.value !== live.startValue;
        if (commit && (typed || key))
          queueRef.current.push({ path: live.path, state, typed, key });
        finish();
        return;
      }
      live.phase = "ending";
      post(planProxyEnd(state, commit, key));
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
      if (!el.isConnected) continue;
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

  const send = (
    live: Live,
    input: { inputType?: string; data?: string | null } = {},
  ) => {
    if (live.phase !== "begun" && live.phase !== "ready") return;
    const selection = proxySelectionOf(live.el);
    const value = proxyValueOf(live.el);
    const sent = live.sent;
    if (
      sent &&
      sent.value === value &&
      sent.start === selection.start &&
      sent.end === selection.end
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
    ): boolean => {
      if (!enabled) return false;
      const root = control.getRootNode();
      if (!(root instanceof ShadowRoot)) return false;
      const host = root.host as HTMLElement;
      const body = root.querySelector("cp-page-body");
      const path = body ? pathOfElement(body, control) : null;
      if (!path) return false;
      // One proxy at a time: a tap on another field ends the last.
      endRef.current(true);
      finish();
      // Its neighbours' look before the focus: what the focus changes shows
      // through the hole too.
      const around = lookAround(control);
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
        startValue: proxyValueOf(control),
        since: pendingTap,
        // Moved here by a Tab: no tap of its own to wait for.
        tapSeen: viaKey,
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
      const onInput = (event: Event) => {
        if ((event as InputEvent).isComposing || live.composing) return;
        const input = event as InputEvent;
        send(live, {
          inputType: input.inputType || "insertText",
          data: input.data ?? null,
        });
      };
      const onCompositionStart = () => {
        live.composing = true;
      };
      const onCompositionEnd = (event: Event) => {
        live.composing = false;
        send(live, {
          inputType: "insertCompositionText",
          data: (event as CompositionEvent).data ?? null,
        });
      };
      const onSelect = () => send(live);
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          event.key === "Tab" &&
          !event.isComposing &&
          !live.composing &&
          !event.ctrlKey &&
          !event.metaKey
        ) {
          // Never into the twin's hidden copies: the next text field takes
          // the proxy, else the frame takes the focus on from its own field.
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
        if (
          event.key !== "Enter" ||
          event.isComposing ||
          live.composing ||
          control.localName !== "input"
        )
          return;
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
        control.removeEventListener("keydown", onKeyDown);
        control.removeEventListener("blur", onBlur);
        root.removeEventListener("submit", onSubmit, true);
      };
      liveRef.current = live;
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

  const bridgeReady = useCallback(
    ({ pendingTap, replayed }: { pendingTap: unknown; replayed: boolean }) => {
      // What ended before the frame was heard goes in first.
      for (const queued of queueRef.current.splice(0)) {
        post(
          planProxyBegin(queued.path, {
            ...queued.state,
            value: queued.typed ? queued.state.value : null,
          }),
        );
        post(planProxyEnd(queued.state, true, queued.key));
      }
      const live = liveRef.current;
      if (!live || live.phase !== "local") return;
      if (pendingTap !== live.since) live.tapSeen = true;
      if (!live.tapSeen || !replayed) return;
      const state = stateOf(live);
      const typed = state.value !== live.startValue;
      live.phase = "begun";
      live.sent = {
        value: state.value,
        start: state.selectionStart,
        end: state.selectionEnd,
      };
      post(
        planProxyBegin(live.path, {
          ...state,
          value: typed ? state.value : null,
        }),
      );
      // An older bridge never answers: #30016's second tap.
      later(live, PLAN_PROXY_ANSWER_MS, finish);
    },
    // stateOf and later read their arguments only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [finish, post],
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
      queueRef.current = [];
      finish();
    }
  }, [mounted, finish]);
  useEffect(() => () => finish(), [finish]);

  const frameGone = useCallback(() => {
    queueRef.current = [];
    finish();
  }, [finish]);

  const frameUsed = useCallback(() => {
    // Only once the frame has the field: the replayed tap's own press comes
    // before that.
    if (liveRef.current?.phase === "ready") endRef.current(true);
  }, []);

  return {
    active,
    hole,
    start,
    isActive: useCallback(() => liveRef.current !== null, []),
    owns: useCallback((event: Event) => {
      const live = liveRef.current;
      return live !== null && event.composedPath().includes(live.el);
    }, []),
    bridgeReady,
    onMessage,
    frameGone,
    frameUsed,
  };
}
