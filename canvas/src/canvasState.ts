import { useEffect, useRef, type RefObject } from "react";

/**
 * #33475: what the plan canvas on screen is drawing, for a host that wants to
 * say why its page was stopped (the phone app's WebView, whose process iOS
 * and Android stop when it uses too much memory). Numbers only: nothing here
 * names a page or a project.
 *
 * A module of its own, with no canvas code in it: a host listens without
 * loading the canvas, and hears every canvas on the page however deep in the
 * tree it is drawn.
 */
export interface PlanCanvasState {
  /** The zoom, to two decimals: 0.25 is 25%. */
  zoom: number;
  /** Every page on the canvas, drawn or not. */
  pages: number;
  /** The Static Twins mounted (HTML previews, not running). */
  previews: number;
  /** The pages with their picture (#33478) on screen, over a preview
   *  included. */
  pictures: number;
  /** The page frames mounted (each runs its page's HTML). */
  liveFrames: number;
  /** Drawn as on a touch screen. */
  touch: boolean;
}

/** How long the canvas is unchanged before a new state is reported. */
export const PLAN_CANVAS_STATE_SETTLE_MS = 250;
/** The longest a canvas that never settles waits: a page that is stopped in
 *  the middle of a long pan still left a recent state. */
export const PLAN_CANVAS_STATE_MAX_WAIT_MS = 1_000;

type PlanCanvasStateListener = (state: PlanCanvasState | null) => void;

/** The canvases on screen, the one that changed last at the end. */
const onScreen = new Map<object, PlanCanvasState>();
let listener: PlanCanvasStateListener | null = null;

function latest(): PlanCanvasState | null {
  return [...onScreen.values()].at(-1) ?? null;
}

/**
 * Calls `next` with the state of the canvas on screen (null: none) now and
 * whenever it changes. A host forgets it when another document starts, so one
 * that comes back from the page cache says its own again. One listener at a
 * time; returns the stop.
 */
export function listenToPlanCanvasState(
  next: PlanCanvasStateListener,
): () => void {
  // This call's own, so an earlier call's stop leaves a later one listening
  // even with the same function (StrictMode starts, stops and starts).
  const own: PlanCanvasStateListener = (state) => next(state);
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted && listener === own) own(latest());
  };
  window.addEventListener("pageshow", onShow);
  listener = own;
  own(latest());
  return () => {
    if (listener === own) listener = null;
    window.removeEventListener("pageshow", onShow);
  };
}

const sameState = (a: PlanCanvasState | undefined, b: PlanCanvasState) =>
  a !== undefined &&
  a.zoom === b.zoom &&
  a.pages === b.pages &&
  a.previews === b.previews &&
  a.pictures === b.pictures &&
  a.liveFrames === b.liveFrames &&
  a.touch === b.touch;

function report(canvas: object, state: PlanCanvasState | null): void {
  if (state === null) {
    if (!onScreen.delete(canvas)) return;
  } else {
    if (sameState(onScreen.get(canvas), state)) return;
    onScreen.delete(canvas);
    onScreen.set(canvas, state);
  }
  listener?.(latest());
}

/**
 * Reports the canvas's state: at once when it comes on screen, then when it
 * changes and settles, never per frame; and that it is gone when `shown` is
 * null (its host hides it) or it unmounts. The previews, pictures and frames
 * are counted in the document when the state is reported, so the count is what
 * is mounted, whatever decided it.
 */
export function useReportPlanCanvasState(
  viewportRef: RefObject<HTMLElement | null>,
  shown: Pick<PlanCanvasState, "zoom" | "pages" | "touch"> | null,
): void {
  const canvas = useRef({}).current;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWait = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (settle.current !== null) clearTimeout(settle.current);
    if (maxWait.current !== null) clearTimeout(maxWait.current);
    settle.current = null;
    maxWait.current = null;
  };
  // After every render: what the canvas mounts changes only in one.
  useEffect(() => {
    const send = () => {
      cancel();
      const now = shownRef.current;
      const viewport = viewportRef.current;
      if (!now || !viewport) return;
      report(canvas, {
        zoom: Math.round(now.zoom * 100) / 100,
        pages: now.pages,
        previews: viewport.querySelectorAll(".cpc-twin").length,
        pictures: viewport.querySelectorAll(".cpc-picture[data-scale]").length,
        liveFrames: viewport.querySelectorAll("iframe").length,
        touch: now.touch,
      });
    };
    if (shown === null) {
      cancel();
      report(canvas, null);
    } else if (!onScreen.has(canvas)) {
      send();
    } else {
      if (settle.current !== null) clearTimeout(settle.current);
      settle.current = setTimeout(send, PLAN_CANVAS_STATE_SETTLE_MS);
      maxWait.current ??= setTimeout(send, PLAN_CANVAS_STATE_MAX_WAIT_MS);
    }
  });
  useEffect(
    () => () => {
      cancel();
      report(canvas, null);
    },
    [canvas],
  );
}
