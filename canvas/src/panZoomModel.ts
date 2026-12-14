/**
 * Pan and zoom arithmetic for content on a canvas, kept out of JSX so
 * `node --test` can assert it. Screen point = content point × scale + (x, y),
 * in the view's own px. What differs between canvases (the plan canvas's
 * pages, the image viewer's one image) is a `PanZoomRules`.
 */

/** Where the person left the canvas. With `fit`, the scale and the fitted
 *  axes' position follow the view's size instead. */
export interface PanZoomView {
  fit: boolean;
  scale: number;
  x: number;
  y: number;
}

/** What the canvas measured: its own size and its content's (unscaled). */
export interface PanZoomMetrics {
  viewWidth: number;
  viewHeight: number;
  contentWidth: number;
  contentHeight: number;
}

/** Room kept between the content and each edge of the view, in screen px. */
export interface PanZoomRoom {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PanZoomRules<M extends PanZoomMetrics = PanZoomMetrics> {
  minScale: number;
  maxScale: number;
  room: (metrics: M) => PanZoomRoom;
  /** The scale Fit draws at, before it is clamped to the range. */
  fitScale: (metrics: M) => number;
  /** Whether Fit also centres the content down the view. Otherwise Fit is
   *  about the width alone, and the content stays where it was panned to. */
  fitCentresHeight: boolean;
  /** The zoom buttons' stops, ascending. */
  stops: readonly number[];
  /** How close to a stop a scale counts as being on it. */
  stopTolerance: number;
}

export interface PanZoomPoint {
  x: number;
  y: number;
}

export interface PanZoomScroll {
  left: number;
  top: number;
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function clampScale<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  scale: number,
): number {
  return clamp(scale, rules.minScale, rules.maxScale);
}

/** The scale Fit draws at. */
export function fitScale<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  metrics: M,
): number {
  return clampScale(rules, rules.fitScale(metrics));
}

/** Where one axis may pan to: the content fully in view when it fits,
 *  otherwise neither of its ends past its room. */
function axisRange(
  view: number,
  size: number,
  start: number,
  end: number,
): [number, number] {
  const far = view - end - size;
  return [Math.min(start, far), Math.max(start, far)];
}

function horizontal<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  metrics: M,
  scale: number,
) {
  const room = rules.room(metrics);
  return axisRange(
    metrics.viewWidth,
    metrics.contentWidth * scale,
    room.left,
    room.right,
  );
}

function vertical<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  metrics: M,
  scale: number,
) {
  const room = rules.room(metrics);
  return axisRange(
    metrics.viewHeight,
    metrics.contentHeight * scale,
    room.top,
    room.bottom,
  );
}

/** A fitted axis: centred inside its room, or, when even the fitted scale
 *  cannot fit it, where it was panned to, within its room. */
function fittedAxis(
  view: number,
  size: number,
  start: number,
  end: number,
  panned: number,
): number {
  return size > view - start - end
    ? clamp(panned, ...axisRange(view, size, start, end))
    : start + (view - start - end - size) / 2;
}

/**
 * The scale and position drawn now. Fitting, the content is centred across
 * the width (and down the height, when the rules say so). Otherwise the view
 * is drawn where it was left, even when the content has since changed size;
 * the next pan brings it back.
 */
export function resolveView<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
): { scale: number; x: number; y: number } {
  if (!view.fit) {
    return { scale: clampScale(rules, view.scale), x: view.x, y: view.y };
  }
  const scale = fitScale(rules, metrics);
  const room = rules.room(metrics);
  return {
    scale,
    x: fittedAxis(
      metrics.viewWidth,
      metrics.contentWidth * scale,
      room.left,
      room.right,
      view.x,
    ),
    y: rules.fitCentresHeight
      ? fittedAxis(
          metrics.viewHeight,
          metrics.contentHeight * scale,
          room.top,
          room.bottom,
          view.y,
        )
      : view.y,
  };
}

/** Zoomed to `scale` (clamped), keeping the content under `point` there as
 *  far as its room allows: a zoom never carries it out of view. */
export function zoomTo<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
  scale: number,
  point: PanZoomPoint,
): PanZoomView {
  const now = resolveView(rules, view, metrics);
  const next = clampScale(rules, scale);
  return {
    fit: false,
    scale: next,
    x: clamp(
      point.x - ((point.x - now.x) / now.scale) * next,
      ...horizontal(rules, metrics, next),
    ),
    y: clamp(
      point.y - ((point.y - now.y) / now.scale) * next,
      ...vertical(rules, metrics, next),
    ),
  };
}

/**
 * A two-finger pinch, from `start` (the view drawn when the second finger
 * landed): the content that was under `from`, the fingers' midpoint then, is
 * under `to`, their midpoint now, at `start.scale × ratio` (clamped), where
 * `ratio` is how far apart the fingers are now over how far they were. Fingers
 * that move together pan by the same vector; at a scale limit they only pan.
 *
 * It is exact, never held to the content's room: the content stays under the
 * fingers whether or not the scaled content fits the view's width, so nothing
 * jumps as a pinch crosses that. A canvas draws it through `settleView`,
 * which holds it to where the canvas can also rest.
 */
export function pinchTo<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  start: { scale: number; x: number; y: number },
  from: PanZoomPoint,
  to: PanZoomPoint,
  ratio: number,
): PanZoomView {
  const next = clampScale(
    rules,
    start.scale * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1),
  );
  return {
    fit: false,
    scale: next,
    x: to.x - ((from.x - start.x) / start.scale) * next,
    y: to.y - ((from.y - start.y) / start.scale) * next,
  };
}

/** `value` moved toward `target`, never further out of `[lo, hi]` than it
 *  already is. */
function softClamp(value: number, target: number, [lo, hi]: [number, number]) {
  return clamp(target, Math.min(lo, value), Math.max(hi, value));
}

/** Moved by (dx, dy) screen px, within the content's room. */
export function panBy<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
  dx: number,
  dy: number,
): PanZoomView {
  const now = resolveView(rules, view, metrics);
  return {
    ...view,
    x: softClamp(now.x, now.x + dx, horizontal(rules, metrics, now.scale)),
    y: softClamp(now.y, now.y + dy, vertical(rules, metrics, now.scale)),
  };
}

/** The next zoom stop above (`1`) or below (`-1`) `scale`. */
export function zoomStep<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  scale: number,
  direction: 1 | -1,
): number {
  const next =
    direction === 1
      ? rules.stops.find((stop) => stop > scale + rules.stopTolerance)
      : [...rules.stops]
          .reverse()
          .find((stop) => stop < scale - rules.stopTolerance);
  return next ?? (direction === 1 ? rules.maxScale : rules.minScale);
}

/** A wheel's movement in px, whatever unit it came in. */
export function wheelPixels(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  pageHeight: number,
): { dx: number; dy: number } {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? pageHeight : 1;
  return { dx: deltaX * unit, dy: deltaY * unit };
}

/** How much a ctrl/meta wheel (a pinch) zooms by: up is out. */
export function wheelZoomFactor(dy: number): number {
  return Math.exp(-clamp(dy, -50, 50) * 0.01);
}

/**
 * A canvas on a touch screen scrolls natively instead of moving by its
 * transform: a sizer as big as the scaled content plus its room sets the
 * scroll extents, the content sits in it at `left`/`top`, and the pan is the
 * viewport's scroll. Screen point = content point × scale + (left, top) −
 * scroll, so the transform view's (x, y) is (left, top) − scroll.
 *
 * Sideways, the sizer is never wider than the view while the scaled content
 * fits inside it (`fitsWidth`, the content centred); it is wider, by the
 * content's room either side, only when the content is genuinely wider than
 * the screen. Rules that centre the height do the same down the view.
 */
export interface PanZoomScrollLayout {
  /** The sizer, in screen px. */
  width: number;
  height: number;
  /** The content's top-left in the sizer, in screen px. */
  left: number;
  top: number;
  /** The scaled content fits the view's width: nothing scrolls sideways. */
  fitsWidth: boolean;
}

export function scrollLayout<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  metrics: M,
  scale: number,
): PanZoomScrollLayout {
  const room = rules.room(metrics);
  const width = metrics.contentWidth * scale;
  const height = metrics.contentHeight * scale;
  const fitsWidth = width <= metrics.viewWidth + 0.5;
  const centresHeight =
    rules.fitCentresHeight && height <= metrics.viewHeight + 0.5;
  const left = fitsWidth
    ? width <= metrics.viewWidth - room.left - room.right
      ? room.left + (metrics.viewWidth - room.left - room.right - width) / 2
      : Math.max(0, (metrics.viewWidth - width) / 2)
    : room.left;
  return {
    width: fitsWidth
      ? metrics.viewWidth
      : Math.ceil(width + room.left + room.right),
    height: centresHeight
      ? metrics.viewHeight
      : Math.ceil(height + room.top + room.bottom),
    left,
    top: centresHeight
      ? Math.max(0, (metrics.viewHeight - height) / 2)
      : room.top,
    fitsWidth,
  };
}

/** The furthest the canvas scrolls on each axis at `scale`. */
export function scrollMax<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  metrics: M,
  scale: number,
): PanZoomScroll {
  const layout = scrollLayout(rules, metrics, scale);
  return {
    left: Math.max(0, layout.width - metrics.viewWidth),
    top: Math.max(0, layout.height - metrics.viewHeight),
  };
}

/** The scroll that draws `drawn` (a resolved view), within the extents. */
export function scrollForView<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  drawn: { scale: number; x: number; y: number },
  metrics: M,
): PanZoomScroll {
  const layout = scrollLayout(rules, metrics, drawn.scale);
  const max = scrollMax(rules, metrics, drawn.scale);
  return {
    left: clamp(layout.left - drawn.x, 0, max.left),
    top: clamp(layout.top - drawn.y, 0, max.top),
  };
}

/** The view a scroll position draws: its zoom kept, its pan the scroll's. */
export function viewAtScroll<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
  scroll: PanZoomScroll,
): PanZoomView {
  const layout = scrollLayout(
    rules,
    metrics,
    resolveView(rules, view, metrics).scale,
  );
  return { ...view, x: layout.left - scroll.left, y: layout.top - scroll.top };
}

/**
 * Where one axis of a touch screen's canvas may be drawn at rest, for a
 * pinch: the single place `layout` puts it while it scrolls nowhere, else
 * what its scroll reaches. On an axis that centres content that fits, the
 * room at either end opens only as fast as the content outgrows the view
 * (`spare`), so the range grows from that centre instead of jumping to the
 * whole room the moment the content stops fitting.
 */
function restRange(
  at: number,
  maxScroll: number,
  centred: boolean,
  spare: number,
): [number, number] {
  const lo = at - maxScroll;
  if (!centred || maxScroll <= 0) return [lo, at];
  const open = Math.max(0, spare / 2);
  return [Math.max(lo, -spare - open), Math.min(at, open)];
}

/**
 * `view` held to what a touch screen's canvas draws at rest: its zoom kept,
 * its pan the nearest its scroll extents reach (`restRange`). A pinch draws
 * through it, so the content follows the fingers wherever the canvas could
 * also rest, stays in its room where it could not (it fits the view, or its
 * end is already in sight), and is exactly where it will stay when a finger
 * lifts: nothing moves then. It is continuous in the scale, across the width
 * the content fits too.
 */
export function settleView<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
): PanZoomView {
  const drawn = resolveView(rules, view, metrics);
  const layout = scrollLayout(rules, metrics, drawn.scale);
  const max = scrollMax(rules, metrics, drawn.scale);
  const width = metrics.contentWidth * drawn.scale;
  const height = metrics.contentHeight * drawn.scale;
  return {
    ...view,
    x: clamp(
      drawn.x,
      ...restRange(layout.left, max.left, true, width - metrics.viewWidth),
    ),
    y: clamp(
      drawn.y,
      ...restRange(
        layout.top,
        max.top,
        rules.fitCentresHeight,
        height - metrics.viewHeight,
      ),
    ),
  };
}

/**
 * Zoomed to `scale` around `point` (canvas px) from a scroll position: the
 * new view, and the scroll that draws it, which keeps the content under
 * `point` there as far as the extents allow.
 */
export function zoomScroll<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  view: PanZoomView,
  metrics: M,
  scroll: PanZoomScroll,
  scale: number,
  point: PanZoomPoint,
): { view: PanZoomView; scroll: PanZoomScroll } {
  const next = zoomTo(
    rules,
    viewAtScroll(rules, view, metrics, scroll),
    metrics,
    scale,
    point,
  );
  return {
    view: next,
    scroll: scrollForView(rules, resolveView(rules, next, metrics), metrics),
  };
}

/**
 * The arithmetic with one canvas's rules applied. Fit is the rules' own
 * unless `fitView` says how this canvas goes back to it.
 */
export function bindPanZoom<M extends PanZoomMetrics>(
  rules: PanZoomRules<M>,
  fitView: (view: PanZoomView, metrics: M) => PanZoomView = (view) => ({
    ...view,
    fit: true,
  }),
) {
  return {
    rules,
    clampScale: (scale: number) => clampScale(rules, scale),
    fitScale: (metrics: M) => fitScale(rules, metrics),
    resolveView: (view: PanZoomView, metrics: M) =>
      resolveView(rules, view, metrics),
    zoomTo: (
      view: PanZoomView,
      metrics: M,
      scale: number,
      point: PanZoomPoint,
    ) => zoomTo(rules, view, metrics, scale, point),
    panBy: (view: PanZoomView, metrics: M, dx: number, dy: number) =>
      panBy(rules, view, metrics, dx, dy),
    pinchTo: (
      start: { scale: number; x: number; y: number },
      from: PanZoomPoint,
      to: PanZoomPoint,
      ratio: number,
    ) => pinchTo(rules, start, from, to, ratio),
    settleView: (view: PanZoomView, metrics: M) =>
      settleView(rules, view, metrics),
    fitView,
    zoomStep: (scale: number, direction: 1 | -1) =>
      zoomStep(rules, scale, direction),
    scrollLayout: (metrics: M, scale: number) =>
      scrollLayout(rules, metrics, scale),
    scrollForView: (
      drawn: { scale: number; x: number; y: number },
      metrics: M,
    ) => scrollForView(rules, drawn, metrics),
    viewAtScroll: (view: PanZoomView, metrics: M, scroll: PanZoomScroll) =>
      viewAtScroll(rules, view, metrics, scroll),
  };
}
