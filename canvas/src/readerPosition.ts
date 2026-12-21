import {
  INITIAL_CANVAS_VIEW,
  pageInView,
  resolveView,
  sameView,
  scrollForView,
  viewAtScroll,
  visibleContent,
  type CanvasMetrics,
  type CanvasRect,
  type CanvasView,
} from "./canvasModel.ts";
import type { PanZoomScroll } from "./panZoomModel.ts";

/** A committed layout and the view it belonged to. Never retain page
 * objects here: they carry the documents and the host's render closures. */
export interface ReaderLayout {
  ids: string[];
  boxes: CanvasRect[];
  metrics: CanvasMetrics;
  view: CanvasView;
}

/**
 * Read the old layout with the latest native offset, including a swipe the
 * controller hasn't taken in. A fresh Fit is still automatic, even when
 * the first measurements change its scale.
 */
export function readerViewAtScroll(
  view: CanvasView,
  metrics: CanvasMetrics,
  scroll: PanZoomScroll,
): CanvasView {
  const at = viewAtScroll(view, metrics, scroll);
  if (!view.fit) return at;
  const drawn = resolveView(view, metrics);
  const expected = scrollForView(drawn, metrics);
  if (
    Math.abs(expected.left - scroll.left) < 1 &&
    Math.abs(expected.top - scroll.top) < 1
  )
    return view;
  return { ...at, scale: drawn.scale, fit: false };
}

/** Keep a visible page point at its screen offset across a passive layout.
 * No focusPage call: a passive move must never promote a preview. */
export function readerViewAfterLayout(
  before: ReaderLayout,
  after: ReaderLayout,
  viewport: HTMLElement | null,
  native: PanZoomScroll | null,
  pending: PanZoomScroll | null,
): { view: CanvasView; queued: PanZoomScroll | null } | null {
  // A new controller command, including Fit or a pinch commit, wins.
  if (!after.ids.length || !sameView(before.view, after.view)) return null;
  // In particular, never clamp the platform's rubber-band scroll because
  // a read completed or another frame of a swipe was drawn.
  if (
    before.metrics.viewWidth === after.metrics.viewWidth &&
    before.metrics.viewHeight === after.metrics.viewHeight &&
    before.metrics.insetBottom === after.metrics.insetBottom &&
    before.metrics.insetRight === after.metrics.insetRight &&
    before.metrics.contentWidth === after.metrics.contentWidth &&
    before.metrics.contentHeight === after.metrics.contentHeight &&
    before.ids.length === after.ids.length &&
    before.boxes.every((box, i) => {
      const next = after.boxes[i]!;
      return (
        before.ids[i] === after.ids[i] &&
        box.x === next.x &&
        box.y === next.y &&
        box.width === next.width &&
        box.height === next.height
      );
    })
  )
    return null;

  // DOM scrolling can precede the next scroll event. Sample only for a
  // changed layout, including a resize that coincides with a publication.
  // Apply the delta to the logical position if a fling already spans reflow.
  let at = before.view;
  let queued: PanZoomScroll | null = null;
  if (viewport?.clientWidth && viewport.clientHeight) {
    const { scrollLeft: left, scrollTop: top } = viewport;
    const prior =
      pending && native
        ? native
        : scrollForView(resolveView(at, before.metrics), before.metrics);
    const dx = left - prior.left;
    const dy = top - prior.top;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      queued = { left, top };
      at = readerViewAtScroll(at, before.metrics, {
        left: (pending ?? prior).left + dx,
        top: (pending ?? prior).top + dy,
      });
    }
  }
  if (at.fit) return null;
  const visible = visibleContent(at, at.scale, before.metrics);
  const index = pageInView(before.boxes, visible);
  const old = before.boxes[index];
  let wanted = at;
  if (old) {
    let box: CanvasRect | undefined =
      after.boxes[after.ids.indexOf(before.ids[index]!)];
    // On deletion prefer the following page, then the preceding one at
    // the same distance. Only pages in the former order are neighbors.
    if (!box) {
      const survivors = new Map(after.ids.map((id, i) => [id, after.boxes[i]]));
      for (let distance = 1; !box && distance < before.ids.length; distance++) {
        box =
          survivors.get(before.ids[index + distance]!) ??
          survivors.get(before.ids[index - distance]!);
      }
    }
    if (!box) return { view: INITIAL_CANVAS_VIEW, queued: null };
    // The top-left visible point, in page coordinates. If a revision
    // shrinks the page, use its nearest remaining point.
    const x = Math.max(0, visible.x - old.x);
    const y = Math.max(0, visible.y - old.y);
    const screenX = at.x + (old.x + x) * at.scale;
    const screenY = at.y + (old.y + y) * at.scale;
    wanted = {
      ...at,
      x: screenX - (box.x + Math.min(x, box.width)) * at.scale,
      y: screenY - (box.y + Math.min(y, box.height)) * at.scale,
    };
  }
  // Between pages the existing pan stands, subject only to the new bounds.
  const restored = viewAtScroll(
    wanted,
    after.metrics,
    scrollForView(wanted, after.metrics),
  );
  return !queued && sameView(at, restored) ? null : { view: restored, queued };
}
