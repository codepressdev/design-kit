import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  wheelPixels,
  wheelZoomFactor,
  type PanZoomMetrics,
  type PanZoomPoint,
  type PanZoomScroll,
  type PanZoomView,
} from "./panZoomModel.ts";

/** One canvas's arithmetic: `panZoomModel` with its rules applied. */
export interface PanZoomOps<M extends PanZoomMetrics> {
  resolveView: (
    view: PanZoomView,
    metrics: M,
  ) => { scale: number; x: number; y: number };
  zoomTo: (
    view: PanZoomView,
    metrics: M,
    scale: number,
    point: PanZoomPoint,
  ) => PanZoomView;
  panBy: (view: PanZoomView, metrics: M, dx: number, dy: number) => PanZoomView;
  fitView: (view: PanZoomView, metrics: M) => PanZoomView;
  pinchTo: (
    start: { scale: number; x: number; y: number },
    from: PanZoomPoint,
    to: PanZoomPoint,
    ratio: number,
  ) => PanZoomView;
  settleView: (view: PanZoomView, metrics: M) => PanZoomView;
  zoomStep: (scale: number, direction: 1 | -1) => number;
  scrollForView: (
    drawn: { scale: number; x: number; y: number },
    metrics: M,
  ) => PanZoomScroll;
  viewAtScroll: (
    view: PanZoomView,
    metrics: M,
    scroll: PanZoomScroll,
  ) => PanZoomView;
}

export type PanZoomUpdate<M extends PanZoomMetrics> = (
  next: (view: PanZoomView, metrics: M) => PanZoomView,
) => void;

/** A canvas's zoom and pan, held above it so they outlive it. */
export interface PanZoomController<M extends PanZoomMetrics> {
  view: PanZoomView;
  metrics: M;
  /** The scale drawn now (Fit's, when fitting). */
  scale: number;
  setMetrics: (metrics: M) => void;
  update: PanZoomUpdate<M>;
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  /** On a touch screen, where the canvas has scrolled to and its view does
   *  not yet say: the next `update` starts from it. Absent (a controller
   *  made by hand), the canvas keeps its own. */
  pendingScroll?: MutableRefObject<PanZoomScroll | null>;
  /** #30796: a pan or zoom drawn but not yet committed, set by
   *  `usePanZoomInput` while it holds one: the next `update` commits it
   *  first, so every update starts from the view drawn. Absent (a controller
   *  made by hand), the canvas commits each zoom step as it comes. */
  heldZoom?: MutableRefObject<(() => void) | null>;
}

/**
 * A canvas's view state for the session. A new `resetKey` keeps the zoom and
 * goes back to where `initialView` starts. Never stored.
 */
export function usePanZoomView<M extends PanZoomMetrics>(
  ops: PanZoomOps<M>,
  initialView: PanZoomView,
  emptyMetrics: M,
  resetKey = "",
): PanZoomController<M> {
  const [view, setView] = useState(initialView);
  const [metrics, setMetricsState] = useState(emptyMetrics);
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const pendingScroll = useRef<PanZoomScroll | null>(null);
  const heldZoom = useRef<(() => void) | null>(null);
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    pendingScroll.current = null;
    setView((current) => ({
      ...current,
      x: initialView.x,
      y: initialView.y,
    }));
  }
  const update = useCallback<PanZoomUpdate<M>>(
    (next) => {
      // A pan or zoom drawn but not yet committed is where the canvas is now: it is
      // committed first, and this update is queued after it (#30796).
      const held = heldZoom.current;
      heldZoom.current = null;
      held?.();
      // A scroll the view has not taken in yet is where the canvas is now.
      const scrolled = pendingScroll.current;
      pendingScroll.current = null;
      setView((current) => {
        const m = metricsRef.current;
        return next(
          scrolled ? ops.viewAtScroll(current, m, scrolled) : current,
          m,
        );
      });
    },
    [ops],
  );
  const setMetrics = useCallback((next: M) => {
    setMetricsState((current) =>
      (Object.keys(next) as (keyof M)[]).every(
        (key) => current[key] === next[key],
      )
        ? current
        : next,
    );
  }, []);
  const scale = ops.resolveView(view, metrics).scale;
  return useMemo(() => {
    const centre = () => ({
      x: metricsRef.current.viewWidth / 2,
      y: metricsRef.current.viewHeight / 2,
    });
    const step = (direction: 1 | -1) =>
      update((current, m) =>
        ops.zoomTo(
          current,
          m,
          ops.zoomStep(ops.resolveView(current, m).scale, direction),
          centre(),
        ),
      );
    return {
      view,
      metrics,
      scale,
      setMetrics,
      update,
      zoomIn: () => step(1),
      zoomOut: () => step(-1),
      fit: () => update(ops.fitView),
      pendingScroll,
      heldZoom,
    };
  }, [ops, view, metrics, scale, setMetrics, update]);
}

/** Whether an element is something the person types in or presses. */
function isKeyOwner(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest("input, textarea, select, button, a[href], [role=tab]"),
  );
}

/** Whether a key press belongs to something the person is typing in or
 *  pressing, rather than to the canvas. Heard on `window`, a key from inside
 *  a shadow root is retargeted to its host (#25258): an open root still names
 *  the field first in the event's path, and a closed one hides which of its
 *  elements has focus, so a focused custom element keeps its own keys. */
export function ownsKeys(event: KeyboardEvent): boolean {
  const path = event.composedPath?.() ?? [];
  if (isKeyOwner(path[0] ?? event.target)) return true;
  const target = event.target;
  return (
    target instanceof HTMLElement &&
    target === target.ownerDocument.activeElement &&
    target.localName.includes("-")
  );
}

/** Whether the main pointer is a finger, followed live (#10356). */
export { useCoarsePointer } from "./useCoarsePointer.ts";

/** A wheel at `point` (canvas px): a pan, or a zoom with ctrl/meta. */
export interface PanZoomWheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  zoom: boolean;
  point: PanZoomPoint;
}

export type PanZoomGesturePhase = "start" | "change" | "end";

/** A two-finger pinch's steps. A `move` is drawn at the next frame; a
 *  `step` is a move drawn before the call returns, for fingers whose next
 *  reading depends on it (a page's, measured in the frame the canvas
 *  moves). `cancel` ends one like `end`, from where the canvas cannot be
 *  drawn at once (an unmount). */
export type PanZoomPinchPhase = "start" | "move" | "step" | "end" | "cancel";

/**
 * A two-finger pinch on a touch screen. `source` is whose fingers they are
 * (the canvas's own, or one page's): only its steps move the pinch. `point`
 * is the fingers' midpoint (canvas px) and `ratio` how far apart they are
 * over how far they were at its start.
 */
export type PanZoomPinch = (
  phase: PanZoomPinchPhase,
  source: unknown,
  point?: PanZoomPoint,
  ratio?: number,
) => void;

/**
 * How long a transform-drawn pan or zoom waits for more input before committing.
 */
export const ZOOM_SETTLE_MS = 150;

/** One fine-pointer gesture owns the transform until it commits. */
interface HeldView {
  kind: "pan" | "zoom";
  /** The committed view it started from (or was last committed at), and
   *  the one before a commit made mid-zoom, until that commit renders. */
  base: PanZoomView;
  prior: PanZoomView | null;
  /** The view drawn now. */
  view: PanZoomView;
  frame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** A pinch in progress. */
interface PinchState {
  source: unknown;
  /** The view drawn when it started, and the scroll then. */
  start: { scale: number; x: number; y: number };
  scroll: PanZoomScroll;
  /** The fingers' midpoint at its start and now, and their spread now. */
  from: PanZoomPoint;
  to: PanZoomPoint;
  ratio: number;
  moved: boolean;
  /** The view last drawn. */
  view: PanZoomView;
  frame: number | null;
}

/**
 * A canvas's gestures, on the element `viewportRef` names.
 *
 * Wheel and two-finger scroll pan; ⌘/Ctrl + wheel and pinch zoom around the
 * pointer, through the wheel (Chromium, WebView2) and through WebKit's
 * gesture events, and a pinch that arrives as both is counted once. The
 * listeners are not passive and prevent the default, so the window itself
 * never zooms or scrolls. A drag pans, and so does Space + drag; a
 * double-click toggles Fit and 100%.
 *
 * On a touch screen (`touch`) a plain wheel is left to the viewport's own
 * scrolling; see `useNativeScrollPan`. Two fingers there pinch (#11912):
 * the content under their midpoint stays under it as they spread, close or
 * move together (`pinchTo`), wherever the canvas could also rest
 * (`settleView`): content that fits the view, or whose end is in sight, stays
 * in its room, as it does for every other zoom. For as long as the fingers
 * are down the canvas is drawn by the transform of `contentRef`'s element
 * alone, written once a frame: nothing scrolls natively (the touches' default
 * is prevented), no scroll is set, and React state does not change, so the
 * scale, and what follows from it, holds still. WebKit's own gesture events
 * for the same fingers are ignored. When a finger lifts, the view drawn last
 * is committed once, with the scroll that draws it, so nothing moves then.
 * The caller leaves `transform` out of the content's style while `pinching`.
 *
 * Off a touch screen, given the committed `view`, the controller's
 * `heldZoom` and `contentRef`, a
 * ⌘/Ctrl-wheel or WebKit gesture zoom is drawn the same way (#30796): each
 * event moves a view held here, the content's transform draws it once a
 * frame (`onZoomDraw` for what else follows it), and React's view is
 * committed once the zoom has been quiet for `ZOOM_SETTLE_MS`, so a zoom
 * costs one render, not one per event. Any other input commits it first: a
 * pan (wheel or drag), a double-click, and any press or key anywhere (a Fit
 * button, a page's title), so nothing starts from the view before the zoom.
 * A zoom that draws more of the canvas than was rendered for
 * (`zoomOutgrows`) is committed at once and goes on from there. The
 * controller's own `update` (the host's) commits it first and starts from
 * it. A zoom from Fit leaves Fit in the render that starts it (the same
 * place, drawn the same), so a host's check of `fit` sees the person's move
 * at once; the committed scale and position follow at settle. A view the
 * zoom did not make (a new publish, an update queued before
 * it) wins over one still drawn. The caller
 * leaves `transform` out of the content's style while `zooming`, as it does
 * while `pinching`. With `holdPan`, a wheel or drag pan uses the same
 * transform and window check. A change between pan and zoom commits the
 * previous gesture first. Pan preserves the controller's Fit rules.
 *
 * From the first finger down on the canvas itself, the viewport carries
 * `data-touching`, which the caller uses to keep frames inside it from
 * taking the second. A finger whose element left the canvas before it
 * lifted (a page's still, replaced by its frame on that tap, #23055; a note
 * the pinch itself takes away, #33479) is still on the canvas: its events
 * fire on that detached element and never bubble here, so they are heard
 * there.
 */
export function usePanZoomInput<M extends PanZoomMetrics>({
  viewportRef,
  ops,
  update,
  scale,
  touch,
  ownsWheel,
  spaceActive,
  contentRef,
  metrics,
  onPinchDraw,
  view,
  heldZoom,
  holdPan = false,
  onUnmountView,
  onZoomDraw,
  zoomOutgrows,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  ops: PanZoomOps<M>;
  update: PanZoomUpdate<M>;
  /** The scale drawn now. */
  scale: number;
  touch: boolean;
  /** A wheel the canvas leaves alone (it is not prevented either). */
  ownsWheel?: (event: WheelEvent, zoom: boolean) => boolean;
  /** Whether Space is this canvas's to take now; always, when absent. */
  spaceActive?: () => boolean;
  /** The element a pinch moves by its transform (its origin `0 0`). Absent
   *  or empty, two fingers do not pinch. */
  contentRef?: RefObject<HTMLElement | null>;
  /** What the canvas measured, which a pinch is held within. */
  metrics?: M;
  /** Each frame a pinch draws, with the view drawn and the canvas's scroll,
   *  for what else follows the view; null when the pinch ends, before the
   *  view is committed. */
  onPinchDraw?: (view: PanZoomView | null, scroll: PanZoomScroll) => void;
  /** #30796: the view committed now. Given, with `contentRef`, off a touch
   *  screen, a wheel or gesture zoom is drawn once a frame and committed when
   *  it settles; absent, each event commits its view. */
  view?: PanZoomView;
  /** The controller's `heldZoom`: required with `view` for a zoom to be held,
   *  so the host's own updates commit it before they read the view. */
  heldZoom?: MutableRefObject<(() => void) | null>;
  /** Also draw wheel and drag pans through the held zoom's transform,
   *  draw callback and window check. Leave React's transform off while
   *  `panning` as well as while `zooming`. */
  holdPan?: boolean;
  /** A final held view for a host that unmounts along with this canvas. */
  onUnmountView?: (view: PanZoomView) => void;
  /** Each frame a held pan or zoom draws, with the view drawn (resolved),
   *  for what else follows it; null once it is committed or dropped. */
  onZoomDraw?: (view: { scale: number; x: number; y: number } | null) => void;
  /** Whether the view drawn now shows more than the canvas rendered for: it
   *  is committed at once and goes on from there. */
  zoomOutgrows?: (
    view: { scale: number; x: number; y: number },
    kind: "pan" | "zoom",
  ) => boolean;
}) {
  const touchRef = useRef(touch);
  touchRef.current = touch;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const ownsWheelRef = useRef(ownsWheel);
  ownsWheelRef.current = ownsWheel;
  const spaceActiveRef = useRef(spaceActive);
  spaceActiveRef.current = spaceActive;

  // A pinch in progress (Safari's gestures): its start scale, and whether
  // it owns zooming, so a ctrl-wheel from the same pinch is not counted twice.
  const gestureRef = useRef<{ startScale: number } | null>(null);
  const onPinchDrawRef = useRef(onPinchDraw);
  onPinchDrawRef.current = onPinchDraw;
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  // A two-finger pinch in progress, and how many fingers are down on the
  // canvas itself.
  const pinchRef = useRef<PinchState | null>(null);
  const touchesRef = useRef(0);
  const [pinching, setPinching] = useState(false);

  // #30796: the transform can be ahead of the controller during input.
  const viewRef = useRef(view);
  viewRef.current = view;
  const onZoomDrawRef = useRef(onZoomDraw);
  onZoomDrawRef.current = onZoomDraw;
  const zoomOutgrowsRef = useRef(zoomOutgrows);
  zoomOutgrowsRef.current = zoomOutgrows;
  const motionRef = useRef<HeldView | null>(null);
  const [motion, setMotion] = useState<HeldView["kind"] | null>(null);
  const heldZoomRef = useRef(heldZoom);
  heldZoomRef.current = heldZoom;
  // What the controller's `update` calls to commit a held view first.
  const commitHeldRef = useRef<() => void>(() => {});
  /** Stops the controller's `update` committing this view first. */
  const releaseHeld = useCallback(() => {
    const slot = heldZoomRef.current;
    if (slot?.current === commitHeldRef.current) slot.current = null;
  }, []);
  /** Updates the view for the held motion itself, without committing it. */
  const updateHeld = useCallback(
    (next: (current: PanZoomView) => PanZoomView) => {
      const slot = heldZoomRef.current;
      const hold = slot?.current ?? null;
      if (slot) slot.current = null;
      update((current) => next(current));
      if (slot && hold) slot.current = hold;
    },
    [update],
  );

  /** Draws a held view on the content's transform. */
  const paintHeld = useCallback(
    (state: HeldView) => {
      const content = contentRef?.current;
      const m = metricsRef.current;
      if (!content || !m) return null;
      const drawn = ops.resolveView(state.view, m);
      content.style.transform = `translate(${drawn.x}px, ${drawn.y}px) scale(${drawn.scale})`;
      onZoomDrawRef.current?.(drawn);
      return drawn;
    },
    [ops, contentRef],
  );

  /** Ends a held gesture: its last view drawn, then committed (once, with every
   *  update queued after it starting from it). `sync` commits it before the
   *  call returns, for input whose own handler reads the view next. */
  const commitMotion = useCallback(
    (sync = false) => {
      const state = motionRef.current;
      if (!state) return;
      if (state.frame !== null) cancelAnimationFrame(state.frame);
      if (state.timer !== null) clearTimeout(state.timer);
      motionRef.current = null;
      releaseHeld();
      paintHeld(state);
      onZoomDrawRef.current?.(null);
      const next = state.view;
      // Only onto the view the gesture started from: an update queued before
      // it and not yet rendered (the host's own) wins, as a render of it
      // would have dropped the zoom.
      const { base, prior } = state;
      const commit = () => {
        updateHeld((current) =>
          current === base || current === prior ? next : current,
        );
        setMotion(null);
      };
      if (sync) flushSync(commit);
      else commit();
    },
    [paintHeld, releaseHeld, updateHeld],
  );

  /** Apply each step in order (bounds matter on reversal), drawing once
   *  per frame. Switching gestures commits the previous step first. */
  const holdMotion = useCallback(
    (
      kind: HeldView["kind"],
      next: (current: PanZoomView, metrics: M) => PanZoomView,
    ) => {
      if (motionRef.current && motionRef.current.kind !== kind)
        commitMotion(true);
      if (kind === "pan" && !holdPan) return false;
      const committed = viewRef.current;
      const m = metricsRef.current;
      if (
        touchRef.current ||
        !committed ||
        !m ||
        !heldZoomRef.current ||
        !contentRef?.current ||
        typeof requestAnimationFrame === "undefined"
      )
        return false;
      let state = motionRef.current;
      if (!state) {
        // A zoom from Fit is the person leaving Fit: the committed view says
        // so at once, in the render that starts the zoom (the same place,
        // drawn the same), so a host's "unless the person moved it" check
        // (a link's page still to show) sees the move now, not at settle.
        const from =
          kind === "zoom" && committed.fit
            ? { ...ops.resolveView(committed, m), fit: false }
            : committed;
        state = {
          kind,
          base: from,
          prior: from === committed ? null : committed,
          view: from,
          frame: null,
          timer: null,
        };
        motionRef.current = state;
        heldZoomRef.current.current = commitHeldRef.current;
        if (from !== committed)
          updateHeld((current) => (current === committed ? from : current));
        setMotion(kind);
      }
      state.view = next(state.view, m);
      const held = state;
      if (held.timer !== null) clearTimeout(held.timer);
      held.timer = setTimeout(() => {
        held.timer = null;
        if (motionRef.current === held) commitMotion(true);
      }, ZOOM_SETTLE_MS);
      if (held.frame === null)
        held.frame = requestAnimationFrame(() => {
          held.frame = null;
          if (motionRef.current !== held) return;
          const drawn = paintHeld(held);
          // Mount the incoming window before the browser paints this frame.
          if (drawn && zoomOutgrowsRef.current?.(drawn, held.kind)) {
            const at = held.view;
            const from = held.base;
            held.prior = from;
            held.base = at;
            flushSync(() =>
              updateHeld((current) => (current === from ? at : current)),
            );
          }
        });
      return true;
    },
    [ops, contentRef, commitMotion, paintHeld, updateHeld, holdPan],
  );

  const viewportPoint = useCallback(
    (clientX: number, clientY: number) => {
      const rect = viewportRef.current?.getBoundingClientRect();
      return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
    },
    [viewportRef],
  );

  const pan = useCallback(
    (dx: number, dy: number) => {
      const step = (current: PanZoomView, m: M) =>
        ops.panBy(current, m, dx, dy);
      if (!holdMotion("pan", step)) update(step);
    },
    [ops, holdMotion, update],
  );

  const wheel = useCallback(
    (input: PanZoomWheelInput) => {
      const { dx, dy } = wheelPixels(
        input.deltaX,
        input.deltaY,
        input.deltaMode,
        viewportRef.current?.clientHeight ?? 800,
      );
      if (input.zoom) {
        if (gestureRef.current || pinchRef.current) return;
        const step = (current: PanZoomView, m: M) =>
          ops.zoomTo(
            current,
            m,
            ops.resolveView(current, m).scale * wheelZoomFactor(dy),
            input.point,
          );
        if (!holdMotion("zoom", step)) update(step);
      } else if (!touchRef.current) {
        pan(-dx, -dy);
      }
    },
    [ops, update, viewportRef, holdMotion, pan],
  );

  const gesture = useCallback(
    (phase: PanZoomGesturePhase, scale: number, point: PanZoomPoint) => {
      // Fingers on the canvas are the pinch's (below): WebKit's gesture for
      // the same fingers must not write the view too.
      if (pinchRef.current || touchesRef.current > 0) {
        gestureRef.current = null;
        return;
      }
      if (phase === "start") {
        if (motionRef.current?.kind === "pan") commitMotion(true);
        // From the scale drawn now, a zoom still held here included.
        const held = motionRef.current;
        const m = metricsRef.current;
        gestureRef.current = {
          startScale:
            held && m ? ops.resolveView(held.view, m).scale : scaleRef.current,
        };
        return;
      }
      const started = gestureRef.current;
      if (phase === "end") {
        gestureRef.current = null;
        return;
      }
      if (!started) return;
      const step = (current: PanZoomView, m: M) =>
        ops.zoomTo(current, m, started.startScale * scale, point);
      if (!holdMotion("zoom", step)) update(step);
    },
    [ops, update, holdMotion, commitMotion],
  );

  const drawPinch = useCallback(() => {
    const state = pinchRef.current;
    const viewport = viewportRef.current;
    const content = contentRef?.current;
    if (!state || !viewport || !content) return;
    const under = ops.pinchTo(state.start, state.from, state.to, state.ratio);
    const m = metricsRef.current;
    const view = m ? ops.settleView(under, m) : under;
    const scroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
    // The content's own box is where it was, less any scroll since (one
    // already under way when the fingers landed).
    const left = state.start.x - (scroll.left - state.scroll.left);
    const top = state.start.y - (scroll.top - state.scroll.top);
    content.style.transform = `translate(${view.x - left}px, ${view.y - top}px) scale(${view.scale})`;
    state.view = view;
    onPinchDrawRef.current?.(view, scroll);
  }, [ops, viewportRef, contentRef]);

  const pinch = useCallback<PanZoomPinch>(
    (phase, source, point, ratio = 1) => {
      const active = pinchRef.current;
      if (phase === "start") {
        const viewport = viewportRef.current;
        const content = contentRef?.current;
        if (!touchRef.current || !viewport || !content || !point) return;
        // With the person's own fingers on the canvas the pinch is theirs:
        // a page cannot start one over it.
        if (source !== viewport && touchesRef.current > 0) return;
        // A pinch that never said it ended (another's, or this source's own
        // last): it ends as drawn, and this one starts from there.
        if (active) pinch("end", active.source);
        const box = viewport.getBoundingClientRect();
        const rect = content.getBoundingClientRect();
        const start = {
          scale: scaleRef.current,
          x: rect.left - box.left,
          y: rect.top - box.top,
        };
        pinchRef.current = {
          source,
          start,
          scroll: { left: viewport.scrollLeft, top: viewport.scrollTop },
          from: point,
          to: point,
          ratio: 1,
          moved: false,
          view: { fit: false, ...start },
          frame: null,
        };
        gestureRef.current = null;
        // Hand the transform to the gesture before even a same-batch end
        // can draw it. Otherwise React can skip both commits and leave an
        // imperative scale on top of the pages' own scales (#32973).
        flushSync(() => setPinching(true));
        return;
      }
      if (!active || active.source !== source) return;
      if (phase === "move" || phase === "step") {
        if (point) active.to = point;
        active.ratio = ratio;
        active.moved = true;
        if (phase === "step") {
          if (active.frame !== null) cancelAnimationFrame(active.frame);
          active.frame = null;
          drawPinch();
        } else if (active.frame === null)
          active.frame = requestAnimationFrame(() => {
            active.frame = null;
            if (pinchRef.current === active) drawPinch();
          });
        return;
      }
      if (active.frame !== null) cancelAnimationFrame(active.frame);
      active.frame = null;
      // The last sample is drawn before it is committed, so the committed
      // view is the one on screen.
      drawPinch();
      pinchRef.current = null;
      const viewport = viewportRef.current;
      onPinchDrawRef.current?.(null, {
        left: viewport?.scrollLeft ?? 0,
        top: viewport?.scrollTop ?? 0,
      });
      // Two fingers that never moved, or that drew the view they started
      // on, leave it as it was (Fit too).
      const drew =
        active.moved &&
        (Math.abs(active.view.scale - active.start.scale) >
          active.start.scale * 0.001 ||
          Math.abs(active.view.x - active.start.x) > 0.5 ||
          Math.abs(active.view.y - active.start.y) > 0.5);
      const commit = () => {
        if (drew) update((_, m) => ops.settleView(active.view, m));
        setPinching(false);
      };
      // One commit, before the next paint: the scale, the extents and the
      // scroll change together, so no frame is drawn between them.
      if (phase === "end") flushSync(commit);
      else commit();
    },
    [ops, update, viewportRef, contentRef, drawPinch],
  );

  // React may write the content's style while a pinch is drawn (the caller
  // drops its own transform as the pinch starts): the pinch's is put back
  // before the paint. Each render: React may write it on any. It sets
  // state only when a held gesture ends.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (pinchRef.current) drawPinch();
    // A new publish or another external replacement wins over the held view.
    const held = motionRef.current;
    if (!held) return;
    // A render before its own commit's still shows the view before it.
    const ours =
      viewRef.current === held.base || viewRef.current === held.prior;
    if (viewRef.current === held.base) held.prior = null;
    if (ours && held.kind === "pan" && (touchRef.current || !holdPan)) {
      commitMotion();
      return;
    }
    if (!ours || touchRef.current) {
      if (held.frame !== null) cancelAnimationFrame(held.frame);
      if (held.timer !== null) clearTimeout(held.timer);
      motionRef.current = null;
      releaseHeld();
      onZoomDrawRef.current?.(null);
      setMotion(null);
      return;
    }
    // React removes its inline transform when a pan starts. Restore the
    // committed position until the scheduled frame draws the first step.
    if (held.kind === "zoom") paintHeld(held);
    else if (!contentRef?.current?.style.transform)
      paintHeld(held.frame === null ? held : { ...held, view: held.base });
  });
  // An unmounted canvas commits what it drew to the controller above it.
  const commitMotionRef = useRef(commitMotion);
  commitMotionRef.current = commitMotion;
  commitHeldRef.current = useCallback(() => commitMotionRef.current(), []);
  const onUnmountRef = useRef(onUnmountView);
  onUnmountRef.current = onUnmountView;
  useLayoutEffect(
    () => () => {
      const held = motionRef.current;
      if (held) onUnmountRef.current?.(held.view);
      commitMotionRef.current();
    },
    [],
  );
  // #30796: any press or key anywhere (a Fit or zoom button, a page's
  // title, the Pages menu, a shortcut) commits the held gesture before its
  // handler reads the view.
  useEffect(() => {
    const commitFirst = (event: Event) => {
      // ⌘ or Ctrl held for the zoom itself (Windows repeats its keydown).
      if (
        event instanceof KeyboardEvent &&
        ["Control", "Meta", "Shift", "Alt"].includes(event.key)
      )
        return;
      if (motionRef.current) commitMotionRef.current(true);
    };
    window.addEventListener("pointerdown", commitFirst, true);
    window.addEventListener("keydown", commitFirst, true);
    return () => {
      window.removeEventListener("pointerdown", commitFirst, true);
      window.removeEventListener("keydown", commitFirst, true);
    };
  }, []);
  // A canvas unmounted mid-pinch (a tab switch) commits what it drew, to
  // the view held above it.
  const endPinchRef = useRef(pinch);
  endPinchRef.current = pinch;
  useEffect(
    () => () => {
      const state = pinchRef.current;
      if (state) endPinchRef.current("cancel", state.source);
    },
    [],
  );

  // Two fingers on the canvas itself. Not passive, so the fingers' default
  // (a native scroll, the window's own zoom) can be prevented.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !touch) return;
    let pair: { a: number; b: number; distance: number } | null = null;
    const measure = (a: Touch, b: Touch) => ({
      point: viewportPoint(
        (a.clientX + b.clientX) / 2,
        (a.clientY + b.clientY) / 2,
      ),
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    });
    // Each finger's element, heard for the finger's moves and its end in case
    // it is detached first.
    const touched = new Set<EventTarget>();
    const DETACHED = ["touchmove", "touchend", "touchcancel"];
    const forget = (target: EventTarget) => {
      for (const name of DETACHED) target.removeEventListener(name, onDetached);
      touched.delete(target);
    };
    const onDetached = (event: Event) => {
      const target = event.currentTarget;
      if (!target) return;
      // Heard until the last finger on it lifts: two fingers on one still
      // may lift either side of its replacement.
      const still = Array.from((event as TouchEvent).touches ?? []).some(
        (each) => each.target === target,
      );
      if (!still) forget(target);
      // Still in the canvas, the event bubbles to `onTouch` itself.
      if (target instanceof Node && viewport.contains(target)) return;
      onTouch(event as TouchEvent);
    };
    const onTouch = (event: TouchEvent) => {
      if (event.type === "touchstart")
        for (const each of Array.from(event.changedTouches ?? [])) {
          const target = each.target;
          if (!target || touched.has(target)) continue;
          touched.add(target);
          for (const name of DETACHED)
            target.addEventListener(name, onDetached, { passive: false });
        }
      const touches = Array.from(event.touches).filter(
        (each) =>
          touched.has(each.target) ||
          (each.target instanceof Node && viewport.contains(each.target)),
      );
      touchesRef.current = touches.length;
      viewport.toggleAttribute("data-touching", touches.length > 0);
      // A page's pinch whose end never came (its page reloaded, or stopped
      // answering): a finger on the canvas itself ends it, as drawn.
      const others = pinchRef.current;
      if (others && others.source !== viewport && touches.length > 0)
        pinch("end", others.source);
      if (pair) {
        const held = pair;
        const a = touches.find((each) => each.identifier === held.a);
        const b = touches.find((each) => each.identifier === held.b);
        if (a && b) {
          if (event.cancelable) event.preventDefault();
          const now = measure(a, b);
          pinch(
            "move",
            viewport,
            now.point,
            held.distance > 0 ? now.distance / held.distance : 1,
          );
          return;
        }
        pair = null;
        pinch("end", viewport);
      }
      const [a, b] = touches;
      if (!a || !b) return;
      if (event.cancelable) event.preventDefault();
      const now = measure(a, b);
      pair = { a: a.identifier, b: b.identifier, distance: now.distance };
      pinch("start", viewport, now.point);
    };
    const names = ["touchstart", "touchmove", "touchend", "touchcancel"];
    for (const name of names)
      viewport.addEventListener(name, onTouch as EventListener, {
        passive: false,
      });
    return () => {
      for (const name of names)
        viewport.removeEventListener(name, onTouch as EventListener);
      for (const target of touched) forget(target);
      touchesRef.current = 0;
      viewport.removeAttribute("data-touching");
      if (pair) pinch("cancel", viewport);
    };
  }, [viewportRef, touch, pinch, viewportPoint]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      const zoom = event.ctrlKey || event.metaKey;
      if (ownsWheelRef.current?.(event, zoom)) return;
      // On a touch screen a plain wheel scrolls the canvas natively.
      if (touchRef.current && !zoom) return;
      event.preventDefault();
      wheel({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        zoom,
        point: viewportPoint(event.clientX, event.clientY),
      });
    };
    // WebKit's pinch over the canvas itself.
    const onGesture = (event: Event) => {
      event.preventDefault();
      const gestureEvent = event as Event & {
        scale?: number;
        clientX?: number;
        clientY?: number;
      };
      gesture(
        event.type.slice(7) as PanZoomGesturePhase,
        typeof gestureEvent.scale === "number" ? gestureEvent.scale : 1,
        viewportPoint(gestureEvent.clientX ?? 0, gestureEvent.clientY ?? 0),
      );
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    const names = ["gesturestart", "gesturechange", "gestureend"];
    for (const name of names) viewport.addEventListener(name, onGesture);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      for (const name of names) viewport.removeEventListener(name, onGesture);
    };
  }, [viewportRef, wheel, gesture, viewportPoint]);

  // Space + drag pans anywhere on the canvas.
  const [spaceHeld, setSpaceHeld] = useState(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key !== " " || event.repeat || ownsKeys(event)) return;
      if (spaceActiveRef.current && !spaceActiveRef.current()) return;
      event.preventDefault();
      setSpaceHeld(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === " ") setSpaceHeld(false);
    };
    const release = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, []);

  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
    pan(dx, dy);
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.id !== event.pointerId) return;
    dragRef.current = null;
    if (motionRef.current?.kind === "pan") commitMotion(true);
    setDragging(false);
  };
  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    const point = viewportPoint(event.clientX, event.clientY);
    commitMotion(true);
    update((current, m) =>
      current.fit ? ops.zoomTo(current, m, 1, point) : ops.fitView(current, m),
    );
  };

  return {
    wheel,
    gesture,
    pinch,
    pinching,
    zooming: motion === "zoom",
    panning: motion === "pan",
    commitMotion,
    commitZoom: commitMotion,
    viewportPoint,
    spaceHeld,
    dragging,
    onPointerDown,
    onPointerMove,
    endDrag,
    onDoubleClick,
  };
}

/** How long the canvas's scroll must be still before its view takes it in. */
const SCROLL_SETTLE_MS = 150;

const near = (a: PanZoomScroll | null, b: PanZoomScroll) =>
  a !== null && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1;

/**
 * A touch screen's canvas (#10356): the pan is the viewport's scroll. A
 * scroll is handed to the view once it has been still for a moment (and to
 * any zoom before then, through `pendingScroll`), so a fling is never set
 * back by its own echo; a view change from anywhere else (a zoom, Fit) sets
 * the scroll. Off a touch screen the viewport never scrolls: its view holds
 * the pan.
 *
 * Returns the viewport's `onScroll`.
 */
export function useNativeScrollPan<M extends PanZoomMetrics>({
  viewportRef,
  ops,
  update,
  view,
  scale,
  metrics,
  touch,
  pendingScroll,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  ops: PanZoomOps<M>;
  update: PanZoomUpdate<M>;
  view: PanZoomView;
  /** The scale drawn now. */
  scale: number;
  metrics: M;
  touch: boolean;
  pendingScroll: MutableRefObject<PanZoomScroll | null>;
}): (viewport: HTMLElement) => void {
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const settledScrollRef = useRef<PanZoomScroll | null>(null);
  // Where the viewport stood once the committed view had set its scroll.
  const appliedScrollRef = useRef<PanZoomScroll | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTouchScroll = (viewport: HTMLElement) => {
    const at = { left: viewport.scrollLeft, top: viewport.scrollTop };
    pendingScroll.current = at;
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null;
      if (pendingScroll.current !== at) return;
      settledScrollRef.current = at;
      update((current) => current);
    }, SCROLL_SETTLE_MS);
  };
  // A canvas that goes (a tab switch) before its scroll was still hands that
  // scroll to the view now: a view held above it would otherwise outlive it
  // still saying where it was before the scroll (#11401).
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(
    () => () => {
      if (!scrollTimerRef.current) return;
      clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
      if (pendingScroll.current) updateRef.current((current) => current);
    },
    [pendingScroll],
  );
  // Only a new view, scale or mode sets the scroll; content changing size
  // does not, so content that resizes mid-fling never stops it.
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (!touch) {
      // Off a touch screen the canvas never scrolls; its view holds the pan.
      viewport.scrollTop = 0;
      viewport.scrollLeft = 0;
      appliedScrollRef.current = null;
      return;
    }
    const m = metricsRef.current;
    // The scroll event of this effect's own `scrollTo` comes a frame after
    // it, and a view queued before it came but committed after it arrives
    // here with that event pending. It says where the last view put the
    // scroll, not where the canvas is to go: taken as a scroll still to be
    // taken in, it would put the new view back (and the settle timer after
    // it), and the new view would never be drawn.
    const applied = appliedScrollRef.current;
    if (applied && near(pendingScroll.current, applied))
      pendingScroll.current = null;
    // A scroll the view has not taken in yet still stands.
    const current = pendingScroll.current
      ? ops.viewAtScroll(view, m, pendingScroll.current)
      : view;
    const want = ops.scrollForView(ops.resolveView(current, m), m);
    const settledAt = settledScrollRef.current;
    settledScrollRef.current = null;
    const now = { left: viewport.scrollLeft, top: viewport.scrollTop };
    if (!(near(settledAt, want) || near(now, want)))
      viewport.scrollTo({
        left: want.left,
        top: want.top,
        behavior: "instant",
      });
    // Read back, not `want`: a scroll is held at the content's end.
    appliedScrollRef.current = {
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
    };
  }, [viewportRef, ops, view, scale, touch, pendingScroll]);

  return (viewport) => {
    if (touch) {
      onTouchScroll(viewport);
      return;
    }
    // The canvas moves by its transform alone: content that scrolls an
    // element into view must not scroll the canvas out from under it.
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
  };
}
