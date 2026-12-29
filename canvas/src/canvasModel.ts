/**
 * The plan canvas's arithmetic (#10088), kept out of its JSX so `node --test`
 * can assert it. Screen point = content point × scale + (x, y), in the
 * canvas's own px; the content is the pages' bounding box (`layoutPages`).
 */
import * as panZoom from "./panZoomModel.ts";

export const CANVAS_MIN_SCALE = 0.25;
/**
 * Below this zoom a touch screen holds its live frames to the low-zoom
 * budget (#23116, `PLAN_TOUCH_LOW_ZOOM_BUDGET`) and clips each page's frame
 * to a share of it (`PLAN_TOUCH_LOW_ZOOM_SHARES`). WebKit backs what is on screen at full device
 * resolution however far the canvas is zoomed out, so a live frame's memory
 * grows with 1/zoom²: a ten-page plan of live frames at 25% spiked near
 * 1 GB on iOS 26.5 (#22966), and at 50% peaked near 530 MB.
 */
export const PLAN_TOUCH_LOW_ZOOM_BELOW = 0.5;

/** Whether a touch screen draws `scale` under the low-zoom budget (#23116):
 *  below `PLAN_TOUCH_LOW_ZOOM_BELOW`, with a hair's tolerance so a computed
 *  50% (Fit) is not below it. */
export function touchLowZoom(scale: number): boolean {
  return scale < PLAN_TOUCH_LOW_ZOOM_BELOW - 0.001;
}
export const CANVAS_MAX_SCALE = 2;
/** Room around the pages, in screen px. */
export const CANVAS_PAD = 24;
/** Room above the pages for their labels, in screen px. */
export const CANVAS_LABEL = 24;
/** Between pages, in content px. */
export const CANVAS_GAP = 48;
/**
 * Extra horizontal clearance reserved to the right of a page with a side
 * toolbar (#30718), in content px, added on top of `CANVAS_GAP` (48 + 96 =
 * 144 content px → 36 screen px at 25%, 72 at 50%, 144 at 100%).
 */
export const CANVAS_TOOLBAR_GUTTER = 96;
/**
 * The room a page's label takes above its frame, in content px: the label is
 * `CANVAS_LABEL` screen px tall whatever the zoom, which is this many content
 * px at the smallest allowed scale, the worst case.
 */
export const CANVAS_LABEL_BAND = CANVAS_LABEL / CANVAS_MIN_SCALE;
/**
 * How far below an earlier page's frame a page that would overlap it is put
 * (content px): the gap, then the page's own label band, so at any zoom its
 * label ends `CANVAS_GAP` short of the frame above.
 */
export const CANVAS_PAGE_CLEARANCE = CANVAS_GAP + CANVAS_LABEL_BAND;

/** Where the person left the canvas. With `fit`, the scale and the
 *  horizontal position follow the canvas's width instead. */
export type CanvasView = panZoom.PanZoomView;

/** What the canvas measured: its own size, the pages' row (unscaled), how
 *  much of its end the floating composer covers, and optional right room for
 *  outside page toolbars. */
export interface CanvasMetrics extends panZoom.PanZoomMetrics {
  insetBottom: number;
  /** Extra right room reserved for pages' outside side toolbars (#30718), in
   *  screen px, added on top of `CANVAS_PAD`. Absent or 0 when no page has
   *  actions. */
  insetRight?: number;
}

export const INITIAL_CANVAS_VIEW: CanvasView = {
  fit: true,
  scale: 1,
  x: CANVAS_PAD,
  y: CANVAS_PAD + CANVAS_LABEL,
};

export const EMPTY_CANVAS_METRICS: CanvasMetrics = {
  viewWidth: 0,
  viewHeight: 0,
  contentWidth: 0,
  contentHeight: 0,
  insetBottom: 0,
  insetRight: 0,
};

function sameMetrics(a: CanvasMetrics, b: CanvasMetrics): boolean {
  return (
    a.viewWidth === b.viewWidth &&
    a.viewHeight === b.viewHeight &&
    a.contentWidth === b.contentWidth &&
    a.contentHeight === b.contentHeight &&
    a.insetBottom === b.insetBottom &&
    (a.insetRight ?? 0) === (b.insetRight ?? 0)
  );
}

/**
 * #30320: whether `next`, measured just after `seen` (this frame's earlier
 * measures, oldest first), only flips back to the one before the last: A,
 * B, then A again. Laid out at A the canvas measures B, laid out at B it
 * measures A, and so on until React gives up; the canvas keeps B instead.
 * A measure equal to the last is no flip (setting it changes nothing).
 */
export function measureFlipsBack(
  seen: readonly CanvasMetrics[],
  next: CanvasMetrics,
): boolean {
  const last = seen[seen.length - 1];
  const before = seen[seen.length - 2];
  return (
    last !== undefined &&
    before !== undefined &&
    !sameMetrics(last, next) &&
    sameMetrics(before, next)
  );
}

/** Right toolbar reserve applied to Fit scale and default page width (#30718):
 *  honoured whenever the viewport still fits a 320 px page alongside its room
 *  (all desktop/tablet widths), and omitted on narrow phones (e.g. 390 px,
 *  where `390 - 48 - 40 = 302 < 320`) so single-column Fit stays at 100%.
 *  `PLAN_RULES.room` keeps the full `insetRight` so scrollable touch canvases
 *  and title-tap `focusView` reach past the rightmost page's toolbar cleanly. */
function fitInsetRight(metrics: CanvasMetrics): number {
  const reserve = metrics.insetRight ?? 0;
  if (reserve <= 0) return 0;
  return metrics.viewWidth - 2 * CANVAS_PAD - reserve >= 320 ? reserve : 0;
}

/** What makes this canvas the plan's: its range, the pages' room (their
 *  labels above, the floating composer below), and a Fit about the width. */
const PLAN_RULES: panZoom.PanZoomRules<CanvasMetrics> = {
  minScale: CANVAS_MIN_SCALE,
  maxScale: CANVAS_MAX_SCALE,
  room: (metrics) => ({
    left: CANVAS_PAD,
    right: CANVAS_PAD + (metrics.insetRight ?? 0),
    top: CANVAS_PAD + CANVAS_LABEL,
    bottom: CANVAS_PAD + metrics.insetBottom,
  }),
  fitScale: (metrics) =>
    metrics.contentWidth <= 0 || metrics.viewWidth <= 0
      ? 1
      : Math.min(
          1,
          (metrics.viewWidth - 2 * CANVAS_PAD - fitInsetRight(metrics)) /
            metrics.contentWidth,
        ),
  fitCentresHeight: false,
  stops: [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2],
  stopTolerance: 0.001,
};

export const clampScale = (scale: number) =>
  panZoom.clampScale(PLAN_RULES, scale);

/** A page's width before it reports its own: the canvas's, less its room. */
export function pageBaseWidth(metrics: CanvasMetrics): number {
  return Math.max(
    320,
    Math.floor(metrics.viewWidth - 2 * CANVAS_PAD - fitInsetRight(metrics)),
  );
}

/** The size a page was drawn for, in CSS px (#11392). */
export interface PageViewport {
  width: number;
  height?: number | null;
}

/** The screen heights a page drawn for a width alone reads its `vh` at. */
export const CANVAS_DEFAULT_DESKTOP_HEIGHT = 800;
export const CANVAS_DEFAULT_PHONE_HEIGHT = 844;

/**
 * The height of the screen a page `width` wide was drawn for, when it does
 * not say (#36159): a phone's under `CANVAS_PHONE_MAX_WIDTH`, else a 16:10
 * desktop's, at least 800. What `100dvh` is there, never how tall the page
 * may be: a stacked page is taller and a small mockup shorter.
 */
export function defaultViewportHeight(width: number): number {
  return width < CANVAS_PHONE_MAX_WIDTH
    ? CANVAS_DEFAULT_PHONE_HEIGHT
    : Math.max(CANVAS_DEFAULT_DESKTOP_HEIGHT, Math.round(width * 0.625));
}

/** How much of a page's HTML is looked at for its root's tag. */
const ROOT_TAG_CHARS = 4_096;

/** `digits` as a whole number from `least` to `most`, else null. */
function pxWithin(
  digits: string | undefined,
  least: number,
  most: number,
): number | null {
  const px = Number(digits);
  return Number.isInteger(px) && px >= least && px <= most ? px : null;
}

/**
 * The screen a composed page says it was drawn for (#36159), on its own
 * `<html>` tag: `data-kit-viewport="1280"` or `"1280x800"`, else the width
 * that ends the `data-kit-id` the design kit stamps (`route:chat@1280`).
 * Null for any other page. A kit figure inside a page is not its root, so a
 * plan that shows one keeps the canvas's width.
 *
 * `src/canvas/screen-viewport.mjs` is the same for the Node CLI, which
 * cannot import TypeScript; a test holds the two together.
 */
export function htmlScreenViewport(
  html: string,
): { width: number; height?: number } | null {
  const tag =
    /^\s*(?:<!doctype[^>]*>\s*)?<html(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(
      html.slice(0, ROOT_TAG_CHARS).replace(/<!--[\s\S]*?(?:-->|$)/g, ""),
    );
  if (!tag) return null;
  const said = new Map<string, string>();
  for (const [, name, double, single, bare] of tag[1]!.matchAll(
    /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
  )) {
    const key = name!.toLowerCase();
    if (!said.has(key)) said.set(key, double ?? single ?? bare ?? "");
  }
  const size = /^(\d+)(?:x(\d+))?$/.exec(said.get("data-kit-viewport") ?? "");
  if (size) {
    const width = pxWithin(size[1], 240, 3_840);
    const height = pxWithin(size[2], 240, 8_000);
    if (width !== null && size[2] === undefined) return { width };
    if (width !== null && height !== null) return { width, height };
  }
  const width = pxWithin(
    /@(\d+)$/.exec(said.get("data-kit-id") ?? "")?.[1],
    240,
    3_840,
  );
  return width === null ? null : { width };
}

/**
 * A page's frame size before it reports its own (#11392): a declared
 * viewport's width, and its height when it gives one, else its screen's
 * (`defaultViewportHeight`); with no viewport the canvas's base width and
 * `fillHeight`. The layout, and so Fit, use it.
 */
export function pageStartSize(
  viewport: PageViewport | null | undefined,
  baseWidth: number,
  fillHeight: number,
): { width: number; height: number } {
  if (!viewport) return { width: baseWidth, height: fillHeight };
  return {
    width: viewport.width,
    height: viewport.height ?? defaultViewportHeight(viewport.width),
  };
}

/**
 * The key a page's last drawn size is kept under (#11392): its id, and its
 * declared viewport when it has one, so a size drawn under a viewport never
 * seeds the page once that viewport is changed or cleared.
 */
export function pageSizeKey(
  id: string,
  viewport: PageViewport | null | undefined,
): string {
  return viewport ? `${id}@${viewport.width}x${viewport.height ?? ""}` : id;
}

/** A declared viewport as a page's label shows it: `390 × 844`, or
 *  `1280 wide` without a height. */
export function viewportLabel(viewport: PageViewport): string {
  return viewport.height
    ? `${viewport.width} × ${viewport.height}`
    : `${viewport.width} wide`;
}

/** The scale at which every page fits the canvas's width; never above 100%. */
export function fitScale(metrics: CanvasMetrics): number {
  return panZoom.fitScale(PLAN_RULES, metrics);
}

/**
 * The scale and position drawn now. Fitting, the pages are centred across
 * the width, or, when even the smallest scale cannot fit them, drawn where
 * they were panned to, within their room. Otherwise the view is drawn where
 * it was left, even when the pages have since changed size; the next pan
 * brings them back.
 */
export function resolveView(
  view: CanvasView,
  metrics: CanvasMetrics,
): { scale: number; x: number; y: number } {
  return panZoom.resolveView(PLAN_RULES, view, metrics);
}

/** Zoomed to `scale` (clamped), keeping the content under `point` there as
 *  far as the pages' room allows: a zoom never carries them out of view. */
export function zoomTo(
  view: CanvasView,
  metrics: CanvasMetrics,
  scale: number,
  point: { x: number; y: number },
): CanvasView {
  return panZoom.zoomTo(PLAN_RULES, view, metrics, scale, point);
}

/** A two-finger pinch from `start`, the view drawn when it began: the
 *  content that was under `from` is under `to`, at `start.scale × ratio`
 *  (clamped). Exact, never held to the pages' room (`panZoom.pinchTo`);
 *  the canvas draws it through `settleView`. */
export function pinchTo(
  start: { scale: number; x: number; y: number },
  from: { x: number; y: number },
  to: { x: number; y: number },
  ratio: number,
): CanvasView {
  return panZoom.pinchTo(PLAN_RULES, start, from, to, ratio);
}

/** `view` held to what a touch screen's canvas draws at rest: the nearest
 *  pan its scroll extents reach. A pinch draws through it. */
export function settleView(
  view: CanvasView,
  metrics: CanvasMetrics,
): CanvasView {
  return panZoom.settleView(PLAN_RULES, view, metrics);
}

/** Back to fitting the width, keeping the content at the canvas's top, and
 *  at its left end when it is too wide to fit even at the smallest scale. */
export function fitView(view: CanvasView, metrics: CanvasMetrics): CanvasView {
  const zoomed = zoomTo(view, metrics, fitScale(metrics), {
    x: metrics.viewWidth / 2,
    y: 0,
  });
  return { ...zoomed, fit: true, x: CANVAS_PAD };
}

/** The least scale a page is shown whole at (#11401); a page that needs
 *  less is shown at its width, from its top, instead. */
export const CANVAS_FOCUS_MIN_SCALE = 0.5;

/**
 * The view that shows one page (#11401), `box` in content px: the whole page
 * inside the canvas's room (its label above, the composer below), never
 * above 100%, centred there. A page too tall to show whole at
 * `CANVAS_FOCUS_MIN_SCALE` fits its width instead, its top at the room's.
 * One still wider than the room at the canvas's least scale (25%) is drawn
 * from its left edge, not cut on both sides (#22966). Kept within the pan's range, so the next pan never jumps; on a touch
 * screen (`scrolls`), snapped to a view its scroll can draw.
 */
export function focusView(
  box: CanvasRect,
  metrics: CanvasMetrics,
  scrolls = false,
): CanvasView {
  const room = PLAN_RULES.room(metrics);
  const roomWidth = Math.max(1, metrics.viewWidth - room.left - room.right);
  const roomHeight = Math.max(1, metrics.viewHeight - room.top - room.bottom);
  const width = Math.max(1, box.width);
  const height = Math.max(1, box.height);
  const whole = Math.min(1, roomWidth / width, roomHeight / height);
  const tall = roomHeight / height < CANVAS_FOCUS_MIN_SCALE;
  const scale = clampScale(tall ? Math.min(1, roomWidth / width) : whole);
  const wanted: CanvasView = {
    fit: false,
    scale,
    x: room.left + Math.max(0, (roomWidth - width * scale) / 2) - box.x * scale,
    y:
      (tall ? room.top : room.top + (roomHeight - height * scale) / 2) -
      box.y * scale,
  };
  // A zoom to the same scale about the origin clamps the pan to its range.
  const view = zoomTo(wanted, metrics, scale, { x: 0, y: 0 });
  return scrolls
    ? viewAtScroll(view, metrics, scrollForView(view, metrics))
    : view;
}

/** Whether two views draw the same, to within a pixel: a view a touch
 *  screen's scroll took back in is the one it was set to. */
export function sameView(a: CanvasView, b: CanvasView): boolean {
  return (
    a.fit === b.fit &&
    Math.abs(a.scale - b.scale) < 0.0001 &&
    Math.abs(a.x - b.x) <= 1 &&
    Math.abs(a.y - b.y) <= 1
  );
}

/** Moved by (dx, dy) screen px, within the content's room. */
export function panBy(
  view: CanvasView,
  metrics: CanvasMetrics,
  dx: number,
  dy: number,
): CanvasView {
  return panZoom.panBy(PLAN_RULES, view, metrics, dx, dy);
}

/**
 * The view that shows a whole section (#34777): its heading, its pages and
 * their side toolbars inside the canvas's room, centred there, never above
 * 100%. One too big for the room even at the least scale is shown from its
 * top-left. On a touch screen (`scrolls`), snapped to a view its scroll can
 * draw.
 */
export function sectionView(
  box: CanvasRect,
  metrics: CanvasMetrics,
  scrolls = false,
): CanvasView {
  const room = PLAN_RULES.room(metrics);
  const top = room.top + SECTION_HEADER;
  const roomWidth = Math.max(1, metrics.viewWidth - room.left - room.right);
  const roomHeight = Math.max(1, metrics.viewHeight - top - room.bottom);
  const width = Math.max(1, box.width);
  const height = Math.max(1, box.height);
  const scale = clampScale(Math.min(1, roomWidth / width, roomHeight / height));
  const wanted: CanvasView = {
    fit: false,
    scale,
    x: room.left + Math.max(0, (roomWidth - width * scale) / 2) - box.x * scale,
    y: top + Math.max(0, (roomHeight - height * scale) / 2) - box.y * scale,
  };
  const view = zoomTo(wanted, metrics, scale, { x: 0, y: 0 });
  return scrolls
    ? viewAtScroll(view, metrics, scrollForView(view, metrics))
    : view;
}

/** The next zoom stop above (`1`) or below (`-1`) `scale`. */
export function zoomStep(scale: number, direction: 1 | -1): number {
  return panZoom.zoomStep(PLAN_RULES, scale, direction);
}

export const wheelPixels = panZoom.wheelPixels;
export const wheelZoomFactor = panZoom.wheelZoomFactor;

/** One page as the layout sees it: its frame's size, and where the
 *  Orchestrator placed it (content px at 100%), or null to follow the
 *  previous page. */
export interface CanvasPageBox {
  width: number;
  height: number;
  placement?: { x: number; y: number } | null;
  /** Whether this page has a vertical side toolbar beside its right edge
   *  (#30718), reserving `CANVAS_TOOLBAR_GUTTER` extra horizontal clearance. */
  hasToolbar?: boolean;
  /** The section the page belongs to (#34777): pages with the same one are
   *  drawn together, under its name. None, the page is laid out as before.
   *  With one, `placement` is where the person put it. */
  section?: string | null;
}

/** Where each page is drawn in the content, and the content's size: the
 *  pages' bounding box, whose top-left is the content's origin. */
export interface CanvasLayout {
  positions: { x: number; y: number }[];
  width: number;
  height: number;
  /** Where the content's top-left is in placement px: a page's placement
   *  is its position plus this (#22281). */
  origin: { x: number; y: number };
  /** The sections, in the order of their first page (#34777); absent when no
   *  page has one. */
  sections?: CanvasSection[];
}

/** One section as laid out (#34777), in content px. */
export interface CanvasSection {
  name: string;
  /** Its pages, by index. */
  pages: number[];
  /** All its pages' frames, those the person moved away too, and its box:
   *  what its heading and its Fit bring on screen. */
  bounds: CanvasRect;
  /** The frames its box is drawn around, its heading above them; null when
   *  the person spread its pages so that no box holds one alone. */
  box: CanvasRect | null;
  /** Whether a page at the box's right edge has a side toolbar, which the
   *  box holds too. */
  boxToolbar: boolean;
}

/** The largest placement a page takes on either axis, as the record and
 *  CodePress's shared canvas accept it (`PLAN_PAGE_PLACEMENT_MAX`). */
export const CANVAS_PLACEMENT_MAX = 20_000;

type LaidBox = {
  x: number;
  y: number;
  rawX: number;
  width: number;
  height: number;
  hasToolbar?: boolean;
};

function horizontalGap(hasToolbar?: boolean): number {
  return hasToolbar ? CANVAS_GAP + CANVAS_TOOLBAR_GUTTER : CANVAS_GAP;
}

function sameVerticalBand(
  y: number,
  height: number,
  box: Pick<LaidBox, "y" | "height">,
): boolean {
  const top = y - CANVAS_LABEL_BAND;
  const bottom = y + height;
  return (
    top < box.y + box.height + CANVAS_GAP &&
    box.y - CANVAS_LABEL_BAND - CANVAS_GAP < bottom
  );
}

/**
 * In-row toolbar clearance (#30718): an explicitly placed page that sits to
 * the right of an earlier page in the same vertical band (in raw coordinates)
 * is shifted right in-row when that earlier page has a toolbar (or was itself
 * shifted right) and the gap is narrower than its required clearance, keeping
 * existing multi-page rows horizontal instead of dropping pages to a new row.
 */
function shiftRightForToolbars(
  at: { x: number; y: number },
  height: number,
  placed: readonly LaidBox[],
): { x: number; y: number } {
  const next = { ...at };
  let changed = true;
  while (changed) {
    changed = false;
    for (const box of placed) {
      if (!box.hasToolbar && box.x <= box.rawX) continue;
      if (!sameVerticalBand(next.y, height, box)) continue;
      if (at.x < box.rawX + box.width) continue;
      const minX = box.x + box.width + horizontalGap(box.hasToolbar);
      if (next.x < minX) {
        next.x = minX;
        changed = true;
      }
    }
  }
  return next;
}

/**
 * The no-overlap rule (#15790, #30718): `at` moved down, its x unchanged, past
 * every box in `placed` that its box (frame and label band, with `CANVAS_GAP`
 * around and `CANVAS_TOOLBAR_GUTTER` on the right of any page with a toolbar)
 * meets, until it meets none.
 */
function settleBelow(
  at: { x: number; y: number },
  width: number,
  height: number,
  placed: readonly LaidBox[],
  hasToolbar = false,
): { x: number; y: number } {
  const next = { ...at };
  // Each pass moves `next.y` down past at least one box, so it ends.
  for (;;) {
    const met = placed.filter(
      (box) =>
        next.x < box.x + box.width + horizontalGap(box.hasToolbar) &&
        box.x - horizontalGap(hasToolbar) < next.x + width &&
        sameVerticalBand(next.y, height, box),
    );
    if (met.length === 0) return next;
    next.y =
      Math.max(...met.map((box) => box.y + box.height)) + CANVAS_PAGE_CLEARANCE;
  }
}

const finite = (value: number) => (Number.isFinite(value) ? value : 0);

/**
 * The pages laid out (#10110, #30718): a placed page at its placement, any
 * other one after the previous page's resolved box in its row, `CANVAS_GAP`
 * apart (plus `CANVAS_TOOLBAR_GUTTER` when the previous page has a toolbar;
 * the first at the origin). A page is a box: its frame and the label band
 * above it (`CANVAS_LABEL_BAND`). An explicitly placed page sitting to the
 * right of an earlier page with a toolbar in the same vertical band shifts
 * right in-row so tight legacy rows stay horizontal with full toolbar gutters.
 * Any remaining collision moves down, its x unchanged, to
 * `CANVAS_PAGE_CLEARANCE` below the lowest frame it meets, and again until it
 * is clear; so no frame, label or toolbar ever covers another, at any zoom.
 * Earlier pages never move. A pure function of the sizes, so a page that grows
 * moves those after it down. The whole is shifted so its bounding box starts
 * at (0, 0).
 */
export function layoutPages(pages: readonly CanvasPageBox[]): CanvasLayout {
  const names = pages.map((page) => sectionName(page.section));
  if (names.some((name) => name !== null)) return layoutSections(pages, names);
  return boundLayout(layInRows(pages));
}

/** The pages in rows and at their placements, as `layoutPages` says. */
function layInRows(pages: readonly CanvasPageBox[]): LaidBox[] {
  const placed: LaidBox[] = [];
  let previous: LaidBox | undefined;
  for (const page of pages) {
    const rawAt = page.placement
      ? { x: finite(page.placement.x), y: finite(page.placement.y) }
      : previous
        ? {
            x: previous.x + previous.width + horizontalGap(previous.hasToolbar),
            y: previous.y,
          }
        : { x: 0, y: 0 };
    const { width, height, hasToolbar } = page;
    const at = page.placement
      ? shiftRightForToolbars(rawAt, height, placed)
      : rawAt;
    previous = {
      ...settleBelow(at, width, height, placed, hasToolbar === true),
      rawX: rawAt.x,
      width,
      height,
      hasToolbar,
    };
    placed.push(previous);
  }
  return placed;
}

/** `placed` shifted so its bounding box starts at (0, 0). */
function boundLayout(placed: readonly LaidBox[]): CanvasLayout {
  if (placed.length === 0)
    return { positions: [], width: 0, height: 0, origin: { x: 0, y: 0 } };
  const left = Math.min(...placed.map((box) => box.x));
  const top = Math.min(...placed.map((box) => box.y));
  return {
    positions: placed.map((box) => ({ x: box.x - left, y: box.y - top })),
    width: Math.max(...placed.map((box) => box.x - left + box.width)),
    height: Math.max(...placed.map((box) => box.y - top + box.height)),
    origin: { x: left, y: top },
  };
}

// ── Sections (#34777) ───────────────────────────────────────────────────────

/** A page narrower than this is a phone's: in a section it goes in the row
 *  under the wider ones, and with no device word in its title it has the
 *  phone's icon in the Pages menu (`planPageMenuDevice`). */
export const CANVAS_PHONE_MAX_WIDTH = 640;

/** A section's heading, in screen px at every zoom. */
export const SECTION_HEADER = 28;

/** How far a section's box is drawn outside its pages, in screen px at every
 *  zoom (less than `CANVAS_PAD`, so it stays on the canvas). */
export const SECTION_OUTSET = 12;

/** The room above a section's pages for its heading, and with their own
 *  labels, in content px: what both take at the smallest scale. */
const SECTION_HEADER_BAND = SECTION_HEADER / CANVAS_MIN_SCALE;
export const SECTION_HEAD_BAND = SECTION_HEADER_BAND + CANVAS_LABEL_BAND;

/** The least a heading is cut to by the canvas's edge, in screen px: some of
 *  its name, its page count and its Fit mark. */
const SECTION_HEADING_LEAST = 160;

/** The outset at the smallest scale, in content px. */
const SECTION_MARGIN = SECTION_OUTSET / CANVAS_MIN_SCALE;

/** The least content width a section takes, so a lone phone page's heading
 *  has room to be read. */
const SECTION_MIN_WIDTH = CANVAS_PHONE_MAX_WIDTH;

/** A page's section, or null for none (a blank name is none). */
export function sectionName(section: string | null | undefined): string | null {
  return (typeof section === "string" && section.trim()) || null;
}

/** Whether two laid boxes are nearer than the no-overlap rule allows. */
const meets = (a: LaidBox, b: LaidBox) =>
  a.x < b.x + b.width + horizontalGap(b.hasToolbar) &&
  b.x < a.x + a.width + horizontalGap(a.hasToolbar) &&
  sameVerticalBand(a.y, a.height, b);

/**
 * A section's heading as a box of the no-overlap rule, over pages whose
 * frames start at `top`. The rule keeps a label's room and `CANVAS_GAP` above
 * a box, and `CANVAS_GAP` below it; a heading has no label and its pages'
 * labels right below, so this box is short by those: a page may end
 * `CANVAS_GAP` above the heading, and one below starts where its own do.
 */
const headingBox = (x: number, top: number, width: number): LaidBox => ({
  x,
  rawX: x,
  y: top - SECTION_HEAD_BAND + CANVAS_LABEL_BAND,
  width,
  height: SECTION_HEADER_BAND - CANVAS_LABEL_BAND - CANVAS_GAP,
});

const boundsOf = (boxes: readonly CanvasRect[]): CanvasRect => {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
};

const holds = (outer: CanvasRect, inner: CanvasRect) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

/** Whether two boxes are too close for a page to lie between them. */
const near = (a: CanvasRect, b: CanvasRect) =>
  Math.max(
    a.x - b.x - b.width,
    b.x - a.x - a.width,
    a.y - b.y - b.height,
    b.y - a.y - a.height,
  ) <
  2 * CANVAS_PAGE_CLEARANCE;

/** Whether a page in `boxes` that ends at `box`'s right edge has a toolbar. */
const toolbarAtRight = (boxes: readonly LaidBox[], box: CanvasRect) =>
  boxes.some(
    (each) =>
      each.hasToolbar === true &&
      each.x + each.width >= box.x + box.width - CANVAS_TOOLBAR_GUTTER,
  );

/** What a section's box covers at the smallest scale, heading included: right
 *  of its pages, room for a side toolbar on a touch screen, the widest. */
const drawnBox = (box: CanvasRect, toolbar: boolean): CanvasRect => ({
  x: box.x - SECTION_MARGIN,
  y: box.y - SECTION_HEAD_BAND,
  width:
    box.width +
    2 * SECTION_MARGIN +
    (toolbar ? toolbarRightReserve(true) / CANVAS_MIN_SCALE : 0),
  height: box.height + SECTION_HEAD_BAND + SECTION_MARGIN,
});

/**
 * The pages laid out when some have a section (#34777).
 *
 * The pages without one are laid out as if they were alone. The sections are
 * stacked to the right of the furthest of them, from their top down, in the
 * order of their first page. In a section the pages at least
 * `CANVAS_PHONE_MAX_WIDTH` wide make one row and the narrower ones the row below,
 * in page order, with the gaps of `layoutPages`.
 *
 * A page with a placement was put there by the person: it is drawn there
 * (moved down only off a page without a section, or one placed before it),
 * its place in its section's rows left empty, so the others stay where they
 * are. A section whose heading or pages would meet such a page moves down past
 * it instead; one that lies in the rest of its box stays, as the box is only a
 * background.
 */
function layoutSections(
  pages: readonly CanvasPageBox[],
  names: readonly (string | null)[],
): CanvasLayout {
  const laid: LaidBox[] = [];
  const loose = pages.flatMap((_, index) =>
    names[index] === null ? [index] : [],
  );
  const base = layInRows(loose.map((index) => pages[index]!));
  loose.forEach((index, at) => (laid[index] = base[at]!));

  const moved: { index: number; box: LaidBox }[] = [];
  pages.forEach((page, index) => {
    if (names[index] === null || !page.placement) return;
    const { width, height, hasToolbar } = page;
    const raw = { x: finite(page.placement.x), y: finite(page.placement.y) };
    const before = [...base, ...moved.map(({ box }) => box)];
    const at = shiftRightForToolbars(raw, height, before);
    const box: LaidBox = {
      ...settleBelow(at, width, height, before, hasToolbar === true),
      rawX: raw.x,
      width,
      height,
      hasToolbar,
    };
    laid[index] = box;
    moved.push({ index, box });
  });

  const left =
    base.length === 0
      ? 0
      : Math.max(
          ...base.map(
            (box) => box.x + box.width + horizontalGap(box.hasToolbar),
          ),
        ) + SECTION_MARGIN;
  let next = base.length === 0 ? 0 : Math.min(...base.map((box) => box.y));

  const groups = new Map<string, number[]>();
  names.forEach((name, index) => {
    if (name === null) return;
    const group = groups.get(name);
    if (group) group.push(index);
    else groups.set(name, [index]);
  });
  const sections: CanvasSection[] = [];
  for (const [name, group] of groups) {
    const slots = sectionRows(pages, group);
    const extent = boundsOf(slots);
    const own = slots.filter((_, at) => !pages[group[at]!]!.placement);
    const ownWidth = Math.max(0, ...own.map((box) => box.x + box.width));
    let top = next + SECTION_HEAD_BAND;
    const at = (box: LaidBox): LaidBox => ({
      ...box,
      x: left + box.x,
      rawX: left + box.x,
      y: top + box.y,
    });
    // Its heading stays where it is while any of its pages does: the box is
    // from there around those, and each moved one still in the rows' extent.
    const boxed = () => {
      const area = { ...extent, x: left, y: top };
      const inside = [
        ...own.map(at),
        ...moved
          .filter(({ index, box }) => group.includes(index) && holds(area, box))
          .map(({ box }) => box),
      ];
      const around = boundsOf([...inside, { ...area, width: 0, height: 0 }]);
      return { box: around, toolbar: toolbarAtRight(inside, around) };
    };
    // Each pass moves the section down past at least one page, so it ends.
    while (own.length > 0) {
      const mine = [headingBox(left, top, ownWidth), ...own.map(at)];
      const past = moved.flatMap(({ box: page }) =>
        mine
          .filter((box) => meets(box, page))
          .map(
            (box) =>
              page.y + page.height + CANVAS_GAP + CANVAS_LABEL_BAND - box.y,
          ),
      );
      if (past.length === 0) break;
      top += Math.max(...past);
    }
    group.forEach((index, each) => {
      if (!pages[index]!.placement) laid[index] = at(slots[each]!);
    });
    next = top + extent.height + SECTION_MARGIN + CANVAS_GAP;
    const boxes = group.map((index) => laid[index]!);
    const drawn = own.length > 0 ? boxed() : null;
    sections.push({
      name,
      pages: group,
      bounds: boundsOf(boxes),
      box: drawn && drawn.box,
      boxToolbar: drawn !== null && drawn.toolbar,
    });
  }
  // A section whose every page the person placed: a box around its first
  // page and each other one near enough that no page fits between, if it meets
  // no other box and its heading no page. Pages of others in it change nothing:
  // it is a background. Of two that would meet, the larger is drawn, so a page put in
  // another section's box leaves that one as it was.
  const around = (section: CanvasSection, taken: readonly CanvasRect[]) => {
    let inside: LaidBox[] = [];
    let found: Pick<CanvasSection, "box" | "boxToolbar"> | null = null;
    // A page taken can bring another one near: it starts over.
    for (let at = 0; at < section.pages.length; at += 1) {
      const page = laid[section.pages[at]!]!;
      if (inside.includes(page)) continue;
      if (inside.length > 0 && !near(boundsOf(inside), page)) continue;
      const boxes = [...inside, page];
      const box = boundsOf(boxes);
      const heading = headingBox(box.x, box.y, box.width);
      const free = (toolbar: boolean) =>
        taken.every((other) => overlap(drawnBox(box, toolbar), other) <= 0);
      const toolbar = toolbarAtRight(boxes, box) && free(true);
      const covers = laid.some(
        (each) => !boxes.includes(each) && meets(heading, each),
      );
      if (!free(toolbar) || covers) continue;
      inside = boxes;
      found = { box, boxToolbar: toolbar };
      at = -1;
    }
    return found;
  };
  const taken = sections.flatMap(({ box, boxToolbar }) =>
    box ? [drawnBox(box, boxToolbar)] : [],
  );
  const size = (section: CanvasSection) => {
    const box = around(section, [])?.box;
    return box ? box.width * box.height : 0;
  };
  const placed = sections
    .filter(({ box }) => !box)
    .map((section) => ({ section, size: size(section) }))
    .sort((a, b) => b.size - a.size);
  for (const { section } of placed) {
    const found = around(section, taken);
    if (!found?.box) continue;
    section.box = found.box;
    section.boxToolbar = found.boxToolbar;
    taken.push(drawnBox(found.box, found.boxToolbar));
  }

  // The content: every page, and the headings' room above their pages (their
  // labels' is the canvas's own, as a page's at the top is).
  const heads = sections.flatMap(({ box }) =>
    box
      ? [
          {
            x: box.x,
            y: box.y - SECTION_HEADER_BAND,
            width: Math.max(box.width, SECTION_MIN_WIDTH),
            height: box.height + SECTION_HEADER_BAND,
          },
        ]
      : [],
  );
  const all = boundsOf([...laid, ...heads]);
  const shift = (rect: CanvasRect): CanvasRect => ({
    ...rect,
    x: rect.x - all.x,
    y: rect.y - all.y,
  });
  return {
    positions: laid.map((box) => ({ x: box.x - all.x, y: box.y - all.y })),
    width: all.width,
    height: all.height,
    origin: { x: all.x, y: all.y },
    sections: sections.map((section) => ({
      ...section,
      bounds: shift(
        boundsOf([section.bounds, ...(section.box ? [section.box] : [])]),
      ),
      box: section.box && shift(section.box),
    })),
  };
}

/** A section's pages in their two rows, its top-left at (0, 0): the wide
 *  ones, then the phones'. In the order of `group`. */
function sectionRows(
  pages: readonly CanvasPageBox[],
  group: readonly number[],
): LaidBox[] {
  const rows = new Map<number, LaidBox>();
  let y = 0;
  for (const phone of [false, true]) {
    const row = group.filter(
      (index) => pages[index]!.width < CANVAS_PHONE_MAX_WIDTH === phone,
    );
    let x = 0;
    for (const index of row) {
      const { width, height, hasToolbar } = pages[index]!;
      rows.set(index, { x, rawX: x, y, width, height, hasToolbar });
      x += width + horizontalGap(hasToolbar);
    }
    if (row.length > 0)
      y +=
        Math.max(...row.map((index) => pages[index]!.height)) +
        CANVAS_PAGE_CLEARANCE;
  }
  return group.map((index) => rows.get(index)!);
}

/** Where a section's heading is drawn at `scale`, in content px: just above
 *  its first row's labels, as the Scratchpad's is (`scratchpadHeaderTop`). */
export function sectionHeaderTop(box: CanvasRect, scale: number): number {
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return (
    box.y - Math.min(SECTION_HEAD_BAND, (SECTION_HEADER + CANVAS_LABEL) / at)
  );
}

/**
 * How wide a section's heading may be, in screen px at `scale`: up to the
 * next page or section beside it, never past what the canvas shows of its
 * content's end, and never wider than the canvas shows from where Fit puts it
 * (`sectionView`, with the same `scrolls`): its count and Fit mark are then on
 * screen, and a long name gives way.
 */
export function sectionHeadingRoom(
  section: CanvasSection,
  layout: CanvasLayout,
  pages: readonly CanvasRect[],
  metrics: CanvasMetrics,
  scale: number,
  scrolls = false,
): number {
  const { box } = section;
  if (!box) return 0;
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const top = sectionHeaderTop(box, at);
  const foot = top + SECTION_HEADER / at;
  const beside = [
    ...pages.map((page) => ({
      x: page.x,
      y: page.y - CANVAS_LABEL / at,
      foot: page.y + page.height,
    })),
    ...(layout.sections ?? []).flatMap((other) =>
      other.box && other !== section
        ? [
            {
              x: other.box.x - SECTION_OUTSET / at,
              y: sectionHeaderTop(other.box, at),
              foot: other.box.y + other.box.height + SECTION_OUTSET / at,
            },
          ]
        : [],
    ),
  ]
    .filter(
      (other) =>
        other.x > box.x && other.y < foot - 0.5 && top < other.foot - 0.5,
    )
    .map((other) => (other.x - box.x) * at - SECTION_OUTSET);
  // Centred, a canvas wider than its content shows half of what is left over.
  const over =
    metrics.viewWidth -
    2 * CANVAS_PAD -
    (metrics.insetRight ?? 0) -
    layout.width * at;
  const end =
    (layout.width - box.x) * at +
    (metrics.insetRight ?? 0) +
    Math.max(0, over / 2);
  const fitted = sectionView(section.bounds, metrics, scrolls);
  const start =
    Math.abs(fitted.scale - at) < 0.001 ? fitted.x + box.x * at : CANVAS_PAD;
  const from = (left: number) =>
    metrics.viewWidth - CANVAS_PAD - Math.max(CANVAS_PAD, left);
  // Off to the right there, as its first page was moved far to its left, it is
  // as wide as anywhere: the person pans to it.
  const shown = from(
    start < CANVAS_PAD || from(start) < SECTION_HEADING_LEAST
      ? CANVAS_PAD
      : start,
  );
  return Math.max(0, Math.min(end, shown, ...beside));
}

/** The height a finger wants of a heading, in screen px. */
const SECTION_TOUCH = 44;

/**
 * How far above its heading a section takes a finger's tap, in screen px at
 * `scale`: what makes it `SECTION_TOUCH` tall, less where a page above, with
 * its side toolbar, is near. It stays `SECTION_OUTSET` off that: a tap at a
 * page's edge is the page's. `room` is the heading's (`sectionHeadingRoom`);
 * `foot`, in content px, is that of the Scratchpad's header above a draft's.
 */
export function sectionTouchReach(
  section: CanvasSection,
  pages: readonly CanvasRect[],
  scale: number,
  room: number,
  foot = -Infinity,
): number {
  const { box } = section;
  if (!box) return 0;
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const top = sectionHeaderTop(box, at);
  const toolbar = toolbarRightReserve(true) / at;
  const right = box.x + room / at;
  const gaps = pages
    .filter(
      (page) =>
        page.y < top && page.x < right && box.x < page.x + page.width + toolbar,
    )
    .map(
      (page) =>
        (top - Math.max(page.y + page.height, page.y + toolbar)) * at -
        SECTION_OUTSET,
    );
  gaps.push((top - foot) * at - SECTION_OUTSET);
  return Math.max(0, Math.min(SECTION_TOUCH - SECTION_HEADER, ...gaps));
}

// ── The Scratchpad area (#31179) ────────────────────────────────────────────

/** The Scratchpad's header row, in screen px at every zoom: a page label's
 *  height, counter-scaled the same way. */
export const SCRATCHPAD_HEADER = CANVAS_LABEL;

/** How far the Scratchpad's dashed outline sits outside its drafts, in
 *  screen px at every zoom (less than `CANVAS_PAD`, so it stays on the
 *  canvas). */
export const SCRATCHPAD_OUTSET = 12;

/**
 * The room above the drafts for the Scratchpad's header and the drafts' own
 * labels, in content px: both keep their screen size at every zoom, so this
 * is what they take at the smallest scale, the worst case.
 */
export const SCRATCHPAD_HEAD_BAND =
  (SCRATCHPAD_HEADER + CANVAS_LABEL) / CANVAS_MIN_SCALE;

/** The Scratchpad band as laid out, in content px. */
export interface ScratchpadBand {
  /** The band's top at the smallest scale: where its header is at 25%, and
   *  where it always is folded. Open with no Final pages it is above the
   *  content's origin, in the canvas's top room, as a lone page's label is. */
  top: number;
  /** The drafts' top (frames), open; the band's foot, folded. */
  draftsTop: number;
  /** The band's width: the Final pages' and the drafts' widest, open; the
   *  Final pages' width (the drafts' with none), folded. */
  width: number;
  /** The drafts' own height, open; 0 folded. */
  draftsHeight: number;
  open: boolean;
  /** How many drafts the band holds, drawn or not. */
  count: number;
}

/** The Final pages and the Scratchpad laid out together: `positions` holds
 *  the Final pages', then, open, the drafts'. */
export interface CanvasAreasLayout extends CanvasLayout {
  /** Null when there are no drafts: the layout is `layoutPages`'s alone. */
  scratchpad: ScratchpadBand | null;
}

/**
 * The published pages and the Scratchpad's drafts on one canvas (#31179).
 * The Final pages are laid out exactly as `layoutPages` lays them out alone,
 * and keep their positions and the content's origin whatever the drafts do.
 * The drafts are laid out by `layoutPages` too, as their own band below the
 * lowest Final page: its header `CANVAS_GAP` below that page's frame, then
 * the header's and the drafts' labels' room (`SCRATCHPAD_HEAD_BAND`), so the
 * drafts start at least `CANVAS_PAGE_CLEARANCE` below it and nothing in the
 * band meets a Final frame, label or side toolbar at any zoom. With no Final
 * pages the band starts at the top: its drafts' labels and, at 25%, its
 * header sit in the canvas's top room, as a lone page's label does. Folded (`open` false), the band is its
 * header line alone, as wide as the Final pages. With no drafts, this is
 * `layoutPages(final)` and no band.
 */
export function layoutCanvasAreas(
  final: readonly CanvasPageBox[],
  drafts: readonly CanvasPageBox[],
  open: boolean,
): CanvasAreasLayout {
  const base = layoutPages(final);
  if (drafts.length === 0) return { ...base, scratchpad: null };
  const own = layoutPages(drafts);
  // A section's box is drawn past its pages (#34777).
  const foot = base.sections ? base.height + SECTION_MARGIN : base.height;
  const top = final.length > 0 ? foot + CANVAS_GAP : 0;
  if (!open) {
    const width = final.length > 0 ? base.width : own.width;
    const height = top + SCRATCHPAD_HEADER / CANVAS_MIN_SCALE;
    return {
      ...base,
      width: Math.max(base.width, width),
      height,
      scratchpad: {
        top,
        draftsTop: height,
        width,
        draftsHeight: 0,
        open: false,
        count: drafts.length,
      },
    };
  }
  // With no Final pages the drafts' labels sit in the canvas's own room
  // above the content, as a lone page's does, and only the header's room is
  // the content's: the band's top is above the origin by the labels' band.
  const draftsTop =
    final.length > 0
      ? top + SCRATCHPAD_HEAD_BAND
      : SCRATCHPAD_HEADER / CANVAS_MIN_SCALE;
  const width = Math.max(base.width, own.width);
  return {
    positions: [
      ...base.positions,
      ...own.positions.map((at) => ({ x: at.x, y: at.y + draftsTop })),
    ],
    width,
    height: draftsTop + own.height,
    origin: base.origin,
    ...(base.sections || own.sections
      ? {
          sections: [
            ...(base.sections ?? []),
            ...(own.sections ?? []).map((section) => ({
              ...section,
              pages: section.pages.map((index) => index + final.length),
              bounds: { ...section.bounds, y: section.bounds.y + draftsTop },
              box: section.box && {
                ...section.box,
                y: section.box.y + draftsTop,
              },
            })),
          ],
        }
      : {}),
    scratchpad: {
      top: draftsTop - SCRATCHPAD_HEAD_BAND,
      draftsTop,
      width,
      draftsHeight: own.height,
      open: true,
      count: drafts.length,
    },
  };
}

/**
 * Where the Scratchpad's header is drawn at `scale`, in content px: just
 * above the drafts' labels, open (at 25% that is the band's top); at the
 * band's top, folded.
 */
export function scratchpadHeaderTop(
  band: ScratchpadBand,
  scale: number,
): number {
  if (!band.open) return band.top;
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return Math.max(
    band.top,
    band.draftsTop - (SCRATCHPAD_HEADER + CANVAS_LABEL) / at,
  );
}

/**
 * The view after the person folds the Scratchpad (#31179): at the same zoom,
 * its header stays where it was on screen as far as the pages' room allows,
 * though folded it sits higher in the content (open, `scratchpadHeaderTop`
 * is held down to the drafts' labels) and what was below it is gone. Held to
 * that room, a fold after the reveal's pan brings the content's foot (the
 * folded line) to the canvas's end, never leaving the canvas showing nothing. `metrics` must already hold
 * the folded content's size. On a touch screen (`scrolls`), snapped to a
 * view its scroll can draw.
 */
export function scratchpadFoldView(
  view: CanvasView,
  metrics: CanvasMetrics,
  openHeaderTop: number,
  band: ScratchpadBand,
  scrolls = false,
): CanvasView {
  const now = resolveView(view, metrics);
  const shift = openHeaderTop - scratchpadHeaderTop(band, now.scale);
  const wanted: CanvasView = {
    fit: false,
    scale: now.scale,
    x: now.x,
    y: now.y + shift * now.scale,
  };
  const shown = zoomTo(wanted, metrics, now.scale, { x: 0, y: 0 });
  return scrolls
    ? viewAtScroll(shown, metrics, scrollForView(shown, metrics))
    : shown;
}

/**
 * Whether a folded Scratchpad's one line is below what the canvas shows
 * (#31179): its header's foot, drawn at `view`, past the canvas's height less
 * the floating composer's cover. The canvas then pins a hint to its foot, so
 * drafts are never out of sight unannounced. Open, the band is the person's
 * own to scroll to; none is never below.
 */
export function scratchpadBelowView(
  band: ScratchpadBand | null,
  view: { scale: number; y: number },
  metrics: Pick<CanvasMetrics, "viewHeight" | "insetBottom">,
): boolean {
  if (!band || band.open || metrics.viewHeight <= 0) return false;
  const foot = view.y + band.top * view.scale + SCRATCHPAD_HEADER;
  return foot > metrics.viewHeight - metrics.insetBottom;
}

/**
 * The view that shows an unfolded Scratchpad (#31179): its header at the
 * top of the canvas's room and its drafts below, at the current zoom when
 * they fit the room's height there, else at the largest zoom that fits
 * them, never under `CANVAS_MIN_SCALE` (a band taller even then shows its
 * top). The horizontal pan is kept while the zoom is; a new zoom starts at
 * the band's left. `metrics` must already hold the unfolded content's size,
 * so the pan reaches the band. On a touch screen (`scrolls`), snapped to a
 * view its scroll can draw.
 */
export function scratchpadRevealView(
  view: CanvasView,
  metrics: CanvasMetrics,
  band: ScratchpadBand,
  scrolls = false,
): CanvasView {
  const room = PLAN_RULES.room(metrics);
  const roomHeight = Math.max(
    1,
    metrics.viewHeight - room.top - room.bottom - SCRATCHPAD_HEADER,
  );
  const now = resolveView(view, metrics);
  const fits = roomHeight / Math.max(1, band.draftsHeight);
  const scale =
    fits >= now.scale
      ? now.scale
      : clampScale(Math.max(CANVAS_MIN_SCALE, fits));
  const wanted: CanvasView = {
    fit: false,
    scale,
    x: scale === now.scale ? now.x : room.left,
    y: room.top + SCRATCHPAD_HEADER - band.draftsTop * scale,
  };
  const shown = zoomTo(wanted, metrics, scale, { x: 0, y: 0 });
  return scrolls
    ? viewAtScroll(shown, metrics, scrollForView(shown, metrics))
    : shown;
}

/** A page's move on the canvas (#22281), in placement px. */
export interface CanvasPageMove {
  /** Where the moved page settles. */
  placement: { x: number; y: number };
  /** The pages after it whose drawn place is not their own placement (they
   *  follow the row, or were moved down off an earlier page): pinned where
   *  they are drawn now, so the move leaves them where they are. `from` is
   *  the placement they had, null for none. */
  carried: {
    index: number;
    placement: { x: number; y: number };
    from: { x: number; y: number } | null;
  }[];
}

/**
 * Page `index` dropped with its top-left at `to` (content px, as `layout`
 * draws it). It lands at the nearest free spot at or below there (the
 * no-overlap rule, against every other page as drawn, including horizontal
 * toolbar clearance), within `[0, CANVAS_PLACEMENT_MAX]` and on whole px; the
 * pages after it that would otherwise move with it are pinned where they are
 * (`carried`). Every other page keeps its place, and so no two pages overlap
 * after the move. Null when it cannot land so: the free spot, or a page it
 * would pin, lies past `CANVAS_PLACEMENT_MAX`, where clamping it would overlap
 * or move a page.
 *
 * With sections (#34777) it lands at the nearest free spot on any side,
 * clear of the others' headings too, and never moves to make room for its own. The rest of a section's box is a background:
 * a page dropped there stays. A page moved
 * out of its section leaves its place there empty, so nothing is pinned; one
 * whose move would shift the sections (a page without one that now reaches
 * further) pins their pages.
 */
export function movePage(
  pages: readonly CanvasPageBox[],
  layout: CanvasLayout,
  index: number,
  to: { x: number; y: number },
): CanvasPageMove | null {
  const clamp = (value: number) =>
    Math.min(CANVAS_PLACEMENT_MAX, Math.max(0, Math.round(finite(value))));
  const raw = (at: { x: number; y: number }) => ({
    x: at.x + layout.origin.x,
    y: at.y + layout.origin.y,
  });
  const others: LaidBox[] = [];
  pages.forEach((page, each) => {
    const at = layout.positions[each];
    if (each === index || !at) return;
    const where = raw(at);
    others.push({
      ...where,
      rawX: where.x,
      width: page.width,
      height: page.height,
      hasToolbar: page.hasToolbar,
    });
  });
  // Its own section's heading is over the pages left in their rows, if any: as
  // the section is laid out again without this one.
  const headings = (layout.sections ?? []).flatMap(({ box, pages: held }) => {
    if (!box) return [];
    const at = raw(box);
    if (!held.includes(index)) return [headingBox(at.x, at.y, box.width)];
    const left = held.filter(
      (each) => each !== index && !pages[each]!.placement,
    );
    if (left.length === 0) return [];
    const right = Math.max(
      ...left.map((each) => layout.positions[each]!.x + pages[each]!.width),
    );
    return [headingBox(at.x, at.y, right - box.x)];
  });
  const page = pages[index];
  const dropped = raw(to);
  const from = { x: clamp(dropped.x), y: clamp(dropped.y) };
  const width = page?.width ?? 0;
  const height = page?.height ?? 0;
  const down = (y: number, met: readonly LaidBox[], x = from.x) =>
    settleBelow({ x, y }, width, height, met, page?.hasToolbar === true);
  const all = [...others, ...headings];
  // Its place counts before its own heading, which is not drawn without room.
  let settled = down(from.y, all);
  // With sections, it goes to the nearest free spot on any side: below, that
  // can be past every section. The nearest is always in line with the drop or
  // with an edge of what is there. An empty list is a canvas whose only
  // sections are the Scratchpad's.
  const hasSections = (layout.sections?.length ?? 0) > 0;
  if (hasSections && settled.y > from.y) {
    const toolbar = page?.hasToolbar === true;
    // Nearest first, so most are never tried.
    const spots = (start: number, edges: number[]) =>
      [...new Set([start, ...edges])]
        .filter((at) => at >= 0 && at <= CANVAS_PLACEMENT_MAX)
        .sort((a, b) => Math.abs(a - start) - Math.abs(b - start));
    const xs = spots(
      from.x,
      all.flatMap((each) => [
        Math.floor(each.x - horizontalGap(toolbar) - width),
        Math.ceil(each.x + each.width + horizontalGap(each.hasToolbar)),
      ]),
    );
    const ys = spots(
      from.y,
      all.flatMap((each) => [
        Math.floor(each.y - CANVAS_PAGE_CLEARANCE - height),
        Math.ceil(each.y + each.height + CANVAS_PAGE_CLEARANCE),
      ]),
    );
    let nearest = settled.y - from.y;
    for (const x of xs) {
      if (Math.abs(x - from.x) >= nearest) break;
      for (const y of ys) {
        const away = Math.hypot(x - from.x, y - from.y);
        if (away >= nearest) break;
        if (down(y, all, x).y !== y) continue;
        nearest = away;
        settled = { x, y };
        break;
      }
    }
  }
  const carried: CanvasPageMove["carried"] = [];
  let outOfRange =
    settled.x > CANVAS_PLACEMENT_MAX || settled.y > CANVAS_PLACEMENT_MAX;
  pages.forEach((each, at) => {
    const drawn = layout.positions[at];
    if (at <= index || !drawn || hasSections) return;
    const where = raw(drawn);
    const own = each.placement ?? null;
    if (where.x > CANVAS_PLACEMENT_MAX || where.y > CANVAS_PLACEMENT_MAX)
      outOfRange = true;
    if (
      own !== null &&
      Math.abs(own.x - where.x) < 0.5 &&
      Math.abs(own.y - where.y) < 0.5
    )
      return;
    carried.push({
      index: at,
      placement: { x: clamp(where.x), y: clamp(where.y) },
      from: own ? { x: own.x, y: own.y } : null,
    });
  });
  if (hasSections && page) {
    // What the move would shift is pinned, until nothing else does: laid out
    // again with it, as the canvas will.
    const next = pages.map((each) => ({ ...each }));
    next[index]!.placement = settled;
    for (;;) {
      const after = layoutPages(next);
      const shifted = pages.flatMap((_, at) => {
        const was = layout.positions[at];
        const now = after.positions[at];
        if (at === index || !was || !now) return [];
        const where = raw(was);
        return (Math.abs(now.x + after.origin.x - where.x) < 1 &&
          Math.abs(now.y + after.origin.y - where.y) < 1) ||
          carried.some((each) => each.index === at)
          ? []
          : [{ at, where }];
      });
      if (shifted.length === 0) break;
      for (const { at, where } of shifted) {
        if (where.x > CANVAS_PLACEMENT_MAX || where.y > CANVAS_PLACEMENT_MAX)
          outOfRange = true;
        const own = pages[at]!.placement ?? null;
        const placement = { x: clamp(where.x), y: clamp(where.y) };
        next[at]!.placement = placement;
        carried.push({
          index: at,
          placement,
          from: own ? { x: own.x, y: own.y } : null,
        });
      }
    }
    carried.sort((a, b) => a.index - b.index);
  }
  if (outOfRange) return null;
  return { placement: settled, carried };
}

/**
 * The canvas on a touch screen (#10356) scrolls natively instead of moving
 * by its transform: a sizer as big as the scaled pages plus their room sets
 * the scroll extents, the pages sit in it at `left`/`top`, and the pan is the
 * viewport's scroll. Screen point = content point × scale + (left, top) −
 * scroll, so the transform view's (x, y) is (left, top) − scroll.
 *
 * Sideways, the sizer is never wider than the canvas while the scaled pages
 * fit inside it (`fitsWidth`, the pages centred); it is wider, by the pages'
 * room either side, only when they are genuinely wider than the screen.
 */
export type ScrollLayout = panZoom.PanZoomScrollLayout;

export function scrollLayout(
  metrics: CanvasMetrics,
  scale: number,
): ScrollLayout {
  return panZoom.scrollLayout(PLAN_RULES, metrics, scale);
}

/** The furthest the canvas scrolls on each axis at `scale`. */
export function scrollMax(
  metrics: CanvasMetrics,
  scale: number,
): { left: number; top: number } {
  return panZoom.scrollMax(PLAN_RULES, metrics, scale);
}

/** The scroll that draws `drawn` (a resolved view), within the extents. */
export function scrollForView(
  drawn: { scale: number; x: number; y: number },
  metrics: CanvasMetrics,
): { left: number; top: number } {
  return panZoom.scrollForView(PLAN_RULES, drawn, metrics);
}

/** The view a scroll position draws: its zoom kept, its pan the scroll's. */
export function viewAtScroll(
  view: CanvasView,
  metrics: CanvasMetrics,
  scroll: { left: number; top: number },
): CanvasView {
  return panZoom.viewAtScroll(PLAN_RULES, view, metrics, scroll);
}

/**
 * Zoomed to `scale` around `point` (canvas px) from a scroll position: the
 * new view, and the scroll that draws it, which keeps the content under
 * `point` there as far as the extents allow.
 */
export function zoomScroll(
  view: CanvasView,
  metrics: CanvasMetrics,
  scroll: { left: number; top: number },
  scale: number,
  point: { x: number; y: number },
): { view: CanvasView; scroll: { left: number; top: number } } {
  return panZoom.zoomScroll(PLAN_RULES, view, metrics, scroll, scale, point);
}

// ── The mount window (#11220) ───────────────────────────────────────────────

/** A box in content px. */
export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The content the canvas shows, in content px: the view drawn at `origin`
 * (where the content's top-left is, in canvas px; a touch screen's is its
 * extents' corner less its scroll) and `scale`.
 */
export function visibleContent(
  origin: { x: number; y: number },
  scale: number,
  metrics: CanvasMetrics,
): CanvasRect {
  const at = scale > 0 ? scale : 1;
  return {
    x: -origin.x / at,
    y: -origin.y / at,
    width: metrics.viewWidth / at,
    height: metrics.viewHeight / at,
  };
}

const overlap = (a: CanvasRect, b: CanvasRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

export const rectsOverlap = (a: CanvasRect, b: CanvasRect) =>
  a.x <= b.x + b.width &&
  b.x <= a.x + a.width &&
  a.y <= b.y + b.height &&
  b.y <= a.y + a.height;

/**
 * Which pages keep their frames mounted (#11220): those whose box is within
 * one viewport of the visible content, on every side. The others draw a
 * placeholder at their last size, so the layout never moves.
 */
export function mountWindow(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
): boolean[] {
  const near: CanvasRect = {
    x: visible.x - visible.width,
    y: visible.y - visible.height,
    width: visible.width * 3,
    height: visible.height * 3,
  };
  return boxes.map((box) => rectsOverlap(box, near));
}

/**
 * How far a page that was live, or that the person tapped, may drift from
 * the view and keep its frame (#22966, #23116): two viewports past the
 * view on every side, one more than the mount window.
 */
export function keepWindow(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
): boolean[] {
  const keep: CanvasRect = {
    x: visible.x - visible.width * 2,
    y: visible.y - visible.height * 2,
    width: visible.width * 5,
    height: visible.height * 5,
  };
  return boxes.map((box) => rectsOverlap(box, keep));
}

/**
 * #33478: the pages within `screens` of the view, each as large as the screen
 * is at the least zoom, whatever the zoom is. Such a page is in the document
 * at two, and is put there again at one: a fling or a pinch out finds it
 * there, and a new zoom mounts no more pages than a pan does.
 */
export function documentWindow(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  scale: number,
  screens: number,
): boolean[] {
  const reach = (screens * scale) / CANVAS_MIN_SCALE;
  const near: CanvasRect = {
    x: visible.x - visible.width * reach,
    y: visible.y - visible.height * reach,
    width: visible.width * (1 + 2 * reach),
    height: visible.height * (1 + 2 * reach),
  };
  return boxes.map((box) => rectsOverlap(box, near));
}

/**
 * How much live page a touch screen holds at once at 50% and above
 * (#22966), in device px of frame area. Measured on iOS 26.5 WebKit: a live
 * frame's layers are backed at full device resolution however far the
 * canvas is zoomed out (about 4 bytes per device px), so ten tall pages at
 * 25% held over 1 GB and iOS killed and reloaded the tab. 64M device px is
 * about 256 MB of backing.
 */
export const PLAN_TOUCH_LIVE_BUDGET = 64_000_000;

/**
 * How much live page a touch screen holds at once below 50% (#23116), in
 * device px of frame area. At 25% a whole tall page is on screen, so WebKit
 * backs all of it at full resolution. Calibrated with the probe
 * (`packages/ui/e2e/qa/plan-canvas-touch-memory/`, iPhone simulator at
 * 390 × 844 @3x, frames in their own layer): three sweeps, back to the top
 * and five taps at 25% all peak at or under 650 MB; 40M peaked at 715.
 */
export const PLAN_TOUCH_LOW_ZOOM_BUDGET = 24_000_000;

/**
 * How many pages' frames the low-zoom budget holds at once, at the least
 * (#25260): below 50% each frame is clipped to cost at most this share of
 * `PLAN_TOUCH_LOW_ZOOM_BUDGET` (`touchFrameHeight`), so the page in view and
 * the page beside it, or a page the person tapped, are live together. With
 * a whole budget per frame (#23116) one page was ever live below 50%.
 */
export const PLAN_TOUCH_LOW_ZOOM_SHARES = 2;

/** The least a frame is clipped to below 50% (#23116), in CSS px: a page so
 *  wide that its share of the budget leaves it less still shows this much. */
export const PLAN_TOUCH_MIN_CLIP_HEIGHT = 240;

/**
 * The tallest a page's frame is on a touch screen (#23116), in CSS px: at
 * 50% and up, `maxHeight`; below it (`lowZoom`), also no taller than one
 * page `width` wide can be and cost at most its share of `budget`
 * (`PLAN_TOUCH_LOW_ZOOM_SHARES`, #25260), and never under
 * `PLAN_TOUCH_MIN_CLIP_HEIGHT`. A taller page scrolls inside it.
 * A function of the page's width alone, so the clip never moves the layout
 * as frames come and go.
 */
export function touchFrameHeight(
  width: number,
  {
    budget,
    maxHeight,
    pixelRatio,
    lowZoom,
  }: {
    budget: number;
    maxHeight: number;
    pixelRatio: number;
    lowZoom: boolean;
  },
): number {
  if (!lowZoom) return maxHeight;
  const fits = Math.floor(
    budget /
      (PLAN_TOUCH_LOW_ZOOM_SHARES * Math.max(1, width) * pixelRatio ** 2),
  );
  return Math.min(maxHeight, Math.max(PLAN_TOUCH_MIN_CLIP_HEIGHT, fits));
}

/** A page frame's backing cost, in device px: its area, the frame no taller
 *  than `maxHeight`, at the screen's `pixelRatio` (#22966). */
export function rasterCost(
  box: CanvasRect,
  maxHeight: number,
  pixelRatio: number,
): number {
  return box.width * Math.min(box.height, maxHeight) * pixelRatio ** 2;
}

/** How far a box is from a point, 0 when it holds it. */
const distanceTo = (box: CanvasRect, point: { x: number; y: number }) =>
  Math.hypot(
    Math.max(box.x - point.x, 0, point.x - (box.x + box.width)),
    Math.max(box.y - point.y, 0, point.y - (box.y + box.height)),
  );

/**
 * The pages that may hold a live frame on a touch screen, best first
 * (#22966, #23116): those of the mount window (`mountWindow`), and those
 * live before (`previous`) still within `keepWindow`. First the page the
 * person tapped (`pinned`, while it is within `keepWindow`), then the page
 * in view; below 50% (`lowZoom`) then the other pages on screen, those
 * already live first (#25260), then the pages already live off screen,
 * so no page merely nearer the view evicts one; each group by distance
 * from the view's centre.
 */
export function framePriority(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  {
    previous = [],
    pinned = -1,
    lowZoom = false,
    exclude = [],
  }: {
    previous?: readonly boolean[];
    pinned?: number;
    lowZoom?: boolean;
    /** #30016: pages drawn as Static Twins, which the live pool decides
     *  (`selectLivePool`): never ranked here. */
    exclude?: readonly boolean[];
  },
): number[] {
  const near = mountWindow(boxes, visible);
  const kept = keepWindow(boxes, visible);
  const inView = pageInView(boxes, visible);
  const tapped = pinned >= 0 && kept[pinned] === true ? pinned : -1;
  const centre = {
    x: visible.x + visible.width / 2,
    y: visible.y + visible.height / 2,
  };
  const held = (index: number) => previous[index] === true && kept[index];
  const onScreen = (index: number) => overlap(boxes[index]!, visible) > 0;
  const rank = (index: number) =>
    index === tapped
      ? 0
      : index === inView
        ? 1
        : !lowZoom
          ? 2
          : onScreen(index)
            ? held(index)
              ? 2
              : 3
            : held(index)
              ? 4
              : 5;
  return boxes
    .map((box, index) => ({ index, distance: distanceTo(box, centre) }))
    .filter(
      ({ index }) =>
        exclude[index] !== true &&
        (index === tapped || index === inView || near[index] || held(index)),
    )
    .sort(
      (a, b) =>
        rank(a.index) - rank(b.index) ||
        a.distance - b.distance ||
        a.index - b.index,
    )
    .map(({ index }) => index);
}

/**
 * Which pages keep live frames on a touch screen (#22966, #23116): those
 * `framePriority` ranks, in its order, while their summed `rasterCost` stays
 * within `budget`; so the farthest go first when the budget runs out. A page
 * that was live (`previous`) stays live while it is within `keepWindow`: at
 * 50% and up unless nearer pages need its room, so scrolling back and forth
 * over the window's edge does not start it again; below 50% unless the
 * tapped page or a page on screen needs it. The rest draw placeholders, so
 * the layout never moves.
 *
 * At 50% and up the page in view, and a tapped page, are live even when
 * they alone cost more than the budget (#22966). Below 50% (`lowZoom`) each
 * page costs no more than its clipped frame (`touchFrameHeight`), a share
 * of the budget (`PLAN_TOUCH_LOW_ZOOM_SHARES`), and nothing goes over it:
 * a tapped page and the page in view are live together, and the pages
 * after them while they fit (#25260). Only a page so wide that even its
 * least clip (`PLAN_TOUCH_MIN_CLIP_HEIGHT`) is over budget is live alone,
 * when it is the first.
 */
export function liveFrames(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  {
    budget,
    maxHeight,
    pixelRatio,
    previous = [],
    pinned = -1,
    lowZoom = false,
    exclude = [],
  }: {
    budget: number;
    maxHeight: number;
    pixelRatio: number;
    previous?: readonly boolean[];
    /** The page the person tapped to load, or -1. */
    pinned?: number;
    /** Below 50% (`touchLowZoom`). */
    lowZoom?: boolean;
    /** #30016: pages drawn as Static Twins: never live here, never forced. */
    exclude?: readonly boolean[];
  },
): boolean[] {
  const order = framePriority(boxes, visible, {
    previous,
    pinned,
    lowZoom,
    exclude,
  });
  const inView = pageInView(boxes, visible);
  const tapped = pinned >= 0 && keepWindow(boxes, visible)[pinned] === true;
  const live = boxes.map(() => false);
  let spent = 0;
  for (const index of order) {
    const box = boxes[index]!;
    const cost = rasterCost(
      box,
      touchFrameHeight(box.width, { budget, maxHeight, pixelRatio, lowZoom }),
      pixelRatio,
    );
    const first =
      exclude[index] !== true &&
      ((tapped && index === pinned) || index === inView);
    const forced = lowZoom ? spent === 0 && first : first;
    if (!forced && spent + cost > budget) continue;
    live[index] = true;
    spent += cost;
  }
  return live;
}

/** How long a touch screen's canvas is still before it starts a new frame
 *  below 50% (#23116), in ms. */
export const PLAN_TOUCH_LOAD_SETTLE_MS = 300;

/**
 * Which of the frames `liveFrames` wants a touch screen mounts below 50%
 * (#23116), from those it has mounted: a page loading a frame briefly holds
 * several times its settled memory, and frames started one after another
 * while the canvas scrolls add up faster than WebKit frees them. So a wanted
 * page that is mounted stays, one that is no longer wanted unloads at once,
 * and one new frame starts at a time: the first wanted page in `order`
 * (`framePriority`), once no frame is still loading (`loading`) and the
 * canvas has been still (`settled`), or at once for the tapped page
 * (`pinned`), which still waits for a frame already loading.
 */
export function gateFrames(
  wanted: readonly boolean[],
  order: readonly number[],
  mounted: readonly boolean[],
  {
    loading,
    settled,
    pinned = -1,
  }: { loading: boolean; settled: boolean; pinned?: number },
): boolean[] {
  const next = wanted.map((on, index) => on && mounted[index] === true);
  if (loading) return next;
  const start = order.find((index) => wanted[index] && !next[index]);
  if (start !== undefined && (settled || start === pinned)) next[start] = true;
  return next;
}

/** What each page draws on a touch screen (#23116): a live frame, the
 *  titled "Tap to load" placeholder, or neither (an empty box). */
export interface TouchFrames {
  live: boolean[];
  /** In the mount window but not live: the titled placeholder. */
  tapToLoad: boolean[];
}

/**
 * Which pages a touch screen draws live, and which draw the titled "Tap to
 * load" placeholder (#23116): the budget decides the live frames
 * (`liveFrames`), at every zoom, and the pages of the mount window it leaves
 * out draw the placeholder. A page outside the window draws neither.
 */
export function touchFrames(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  budget: Parameters<typeof liveFrames>[2],
): TouchFrames {
  const near = mountWindow(boxes, visible);
  const live = liveFrames(boxes, visible, budget);
  const twins = budget.exclude ?? [];
  return {
    live,
    tapToLoad: near.map(
      (on, index) => on && !live[index] && twins[index] !== true,
    ),
  };
}

/**
 * The part of `box` on screen (`visible`), in content px from the box's
 * top-left, or null when none of it is (#25260). A "Tap to load" box
 * draws its title and hint at the top of this part, so a tall box whose
 * top is scrolled out of view still says what it is.
 */
export function shownPart(
  box: CanvasRect,
  visible: CanvasRect,
): CanvasRect | null {
  const left = Math.max(box.x, visible.x);
  const top = Math.max(box.y, visible.y);
  const right = Math.min(box.x + box.width, visible.x + visible.width);
  const bottom = Math.min(box.y + box.height, visible.y + visible.height);
  if (right <= left || bottom <= top) return null;
  return {
    x: left - box.x,
    y: top - box.y,
    width: right - left,
    height: bottom - top,
  };
}

/**
 * The page the person is looking at: the one with the most of its box in
 * view (the first, on a tie), or -1 when none is.
 */
export function pageInView(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
): number {
  let best = -1;
  let most = 0;
  boxes.forEach((box, index) => {
    const area = overlap(box, visible);
    if (area > most) {
      most = area;
      best = index;
    }
  });
  return best;
}

// ── Static Twins and the live pool (#30016) ────────────────────────────────

/**
 * How many pages hold a live frame at once with a mouse or trackpad
 * (#30016): the rest of a plan with HTML draws as Static Twins
 * (`shadowTwin.ts`). #33435: two, not six: the page being used and the one
 * used before it. A frame of a real design loads about 1 MB of HTML.
 */
export const PLAN_DESKTOP_LIVE_POOL = 2;

/**
 * #33435: how many pages at most hold a live frame at once with a mouse or
 * trackpad, pinned ones aside, counting those the person changed: a page let
 * go loads again from its own HTML, and what was typed in it is gone.
 */
export const PLAN_DESKTOP_LIVE_MOST = 6;

/** #34110: how long a live page may say that it waits for a timer of its own.
 *  Its bridge ends that 10 s after it loaded; a page that has gone elsewhere
 *  or hangs never says so, and would hold its place for ever. */
export const PLAN_TIMERS_WAIT_MS = 20_000;

/** How many live frames a touch screen holds for pages with twins, at most
 *  (#30016): the last-tapped page, or else the page in view. #30019: one,
 *  not two; on an iPhone-sized Simulator a pool of two peaked at 713–775 MB
 *  over ten taps at 25%, and one at 503–578 MB, under the 600 MB the phone
 *  allows. A pinned page (the one being edited) is beyond it, so a tap on
 *  another page still makes that page live. */
export const PLAN_TOUCH_LIVE_POOL = 1;

/** How many twins mount in one animation frame (#30016), nearest first; with
 *  a mouse one does while the canvas moves (`twinsPerTurn`). */
export const PLAN_TWINS_PER_FRAME = 4;

/** How many twins the next turn may mount. `waits`: none until something else
 *  is done. `paced`: a touch screen's twins over pictures, one at a time.
 *  With a mouse (#33435, #35582): up to `PLAN_TWINS_PER_FRAME` while the
 *  canvas rests, so many designs fill the window soon, and one while it
 *  `moves`, so a zoom begun as it opens waits for one batch at most. */
export function twinsPerTurn({
  touch,
  waits,
  paced,
  moves,
}: {
  touch: boolean;
  waits: boolean;
  paced: boolean;
  moves: boolean;
}): number {
  if (waits) return 0;
  return (touch ? paced : moves)
    ? Math.min(1, PLAN_TWINS_PER_FRAME)
    : PLAN_TWINS_PER_FRAME;
}

/** With a mouse, how long after one new twin the next may mount while the
 *  canvas zooms, in ms: each takes a frame or more, and these leave the
 *  others to the zoom. */
export const PLAN_TWIN_ZOOM_GAP_MS = 100;

/** The same while it only pans, which leaves more frames free: at a longer gap
 *  a fast pan ends on designs not drawn yet. */
export const PLAN_TWIN_PAN_GAP_MS = 33;

/** With a mouse, how long hidden frames wait at most for the pages in the view
 *  to have their twins, in ms. 48 large pages have theirs within about 3 s;
 *  past that something is wrong with one (its HTML never comes), or the canvas
 *  keeps moving, and the others are no longer held up. */
export const PLAN_BAKES_WAIT_MS = 3_000;

/** Maximum number of already-mounted twins retained on desktop via LRU
 *  (#30711): covers every 12-page Orchestrator plan with zero eviction on
 *  zoom/pan, fits inside `ShadowTwinView`'s `MAX_COMPILED` (24) cache, and
 *  bounds 40+ page local folders while never evicting `keepWindow`. */
export const PLAN_DESKTOP_TWIN_CAP = 16;

/**
 * How much Static Twin and hidden render (a bake) a touch screen holds at
 * once below 50% before it stops drawing pages outside the view (#33476), in
 * device px of page box. The most one frame may cost
 * (`PLAN_TOUCH_LOW_ZOOM_BUDGET`) is set aside of it for the bake, so 168M is
 * left for the twins. This, not how many pages a canvas has, bounds them.
 */
export const PLAN_TOUCH_TWIN_CAP = 192_000_000;

/**
 * The same for the pages in the view (#33476), which must never show a box:
 * 240M for their twins. On the probe's twelve real pages, and on 120 (the
 * twelve in ten sets, `packages/ui/e2e/qa/plan-canvas-touch-memory/`), a 3x
 * phone at 25% has at most 180M of page in view at 390 × 844, 217M at
 * 440 × 956 and 147M sideways, wherever it is panned to. Only a canvas of
 * many more very tall pages side by side reaches it.
 */
export const PLAN_TOUCH_VIEW_TWIN_CAP = 264_000_000;

/** On touch WebKit below 50% twins stay mounted once they are out of the view,
 *  while no more than this are in all (#33479), the nearest first. They draw no layer of their own there
 *  (`setTwinFlat`), and taking one out redraws the canvas around it: twelve
 *  pages panned over and over grew the tab, and peaked past 900 MB. */
export const PLAN_TOUCH_TWINS_KEPT = 12;

/** And while their HTML, those in view included, is no longer than this in all
 *  (characters): what a twin out of the view costs is its elements and styles,
 *  not what it paints. The twelve pages measured have 6.6 million. */
export const PLAN_TOUCH_TWINS_KEPT_CHARS = 8_000_000;

/** How near a page's edge (screen px) `pagesNearPointer` counts a pointer as
 *  near it, by default (#30016). */
export const PLAN_HOVER_HALO_PX = 140;

/** How long a mouse pointer must rest on a twin before hover promotes it to
 *  a live frame (#30711, #33435), in ms; clicks, taps, focus, Pages menu and
 *  pinnedLive remain immediate. */
export const PLAN_HOVER_PROMOTE_MS = 400;

/** #33478: how long a mouse pointer must rest on a page of a touch layout to
 *  make it live, in ms. */
export const PLAN_TOUCH_HOVER_PROMOTE_MS = 120;

/** How long a page the person used is never let go by nearness alone
 *  (#30016), in ms. */
export const PLAN_RECENT_USE_MS = 10_000;

/** How long after a pan, wheel or pinch ends the live pool moves again
 *  (#30016), in ms. */
export const PLAN_POOL_SETTLE_MS = 150;

/** How long after a live page last said it scrolled the canvas keeps where to
 *  (#33435), in ms. */
export const PLAN_SCROLL_GIVEN_MS = 150;

/** How long a tap made on a twin waits for its frame to replay it (#30016),
 *  in ms; an older one is dropped. */
export const PLAN_TAP_REPLAY_MS = 1_500;

/** How long a tap on a page's picture waits for the page to open, its HTML
 *  read first (#33479), in ms; then the page says that it could not. */
export const PLAN_TAP_OPEN_MS = 15_000;

/** #33479: how long the place of a tapped note keeps the taps on it, in ms:
 *  the second tap of a double tap, not a person's next one. */
export const PLAN_NOTE_TAP_MS = 500;

/**
 * Which pages mount their Static Twin (#30016): those whose box meets the
 * visible content grown by half a viewport on every side below 50%
 * (`lowZoom`, where the view already covers four times as much), else by a
 * whole one. The others draw an empty box at their size. Below 50% on a
 * touch screen `capTwins` then holds them to a cap (#33476).
 */
export function twinWindow(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  { lowZoom = false }: { lowZoom?: boolean } = {},
): boolean[] {
  const grow = lowZoom ? 0.5 : 1;
  const near: CanvasRect = {
    x: visible.x - visible.width * grow,
    y: visible.y - visible.height * grow,
    width: visible.width * (1 + 2 * grow),
    height: visible.height * (1 + 2 * grow),
  };
  return boxes.map((box) => rectsOverlap(box, near));
}

/** Which pages have any of their box in the view (#33476). */
export function pagesOnScreen(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
): boolean[] {
  return boxes.map((box) => overlap(box, visible) > 0);
}

/**
 * The twins of `wanted` (`twinWindow`) a touch screen may draw below 50%
 * (#33476). First, whatever they cost, the page in view, the one on screen
 * nearest the view's centre and those in use (`live`), so a page larger than
 * the whole cap is still drawn; then the others on screen, nearest the centre
 * first, while the summed `cost` stays within `viewCap`; then those just
 * outside it, while it stays within `cap`. One too large for the room left is
 * passed over for a farther one that fits.
 */
export function capTwins(
  wanted: readonly boolean[],
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  {
    cap,
    viewCap,
    cost,
    live = [],
  }: {
    cap: number;
    viewCap: number;
    /** What a page's twin costs, in device px (`rasterCost`). */
    cost: (index: number) => number;
    live?: readonly boolean[];
  },
): boolean[] {
  const inView = pageInView(boxes, visible);
  const onScreen = pagesOnScreen(boxes, visible);
  const centre = {
    x: visible.x + visible.width / 2,
    y: visible.y + visible.height / 2,
  };
  const order = wanted
    .map((on, index) => (on ? index : -1))
    .filter((index) => index >= 0)
    .map((index) => ({ index, distance: distanceTo(boxes[index]!, centre) }))
    .sort(
      (a, b) =>
        Number(onScreen[b.index]) - Number(onScreen[a.index]) ||
        a.distance - b.distance ||
        a.index - b.index,
    )
    .map(({ index }) => index);
  const always = (index: number) =>
    index === inView || index === order[0] || live[index] === true;
  const next = wanted.map((on, index) => on && always(index));
  let spent = next.reduce((sum, on, index) => sum + (on ? cost(index) : 0), 0);
  for (const index of order) {
    const room = onScreen[index] ? viewCap : cap;
    if (next[index] || spent + cost(index) > room) continue;
    next[index] = true;
    spent += cost(index);
  }
  return next;
}

/**
 * The twins mounted next (#30016), from those `mounted` now: a page no
 * longer `wanted` unmounts at once, and at most `perFrame` new ones mount,
 * the nearest the view's centre first, so a fling across many designs never
 * builds them all in one frame. With `onScreen` (what is on screen while the
 * canvas moves with a mouse, when they come one by one: a held pan or zoom is
 * drawn ahead of `visible`), those in it come before any outside it. With
 * `toward`, the way a pan moves the view, the furthest that way come first of
 * them: they stay in the window longest.
 *
 * #30586: a page `held` (on a fine pointer, a twin page within
 * `keepWindow`) that is mounted stays mounted though no longer `wanted`, so
 * pages just panned past stay drawn; it is never mounted for being held.
 *
 * #30711: when `maxMounted` is given (desktop: `PLAN_DESKTOP_TWIN_CAP`),
 * already-mounted twins outside `wanted` and `held` are also retained up to
 * `maxMounted` total, ordered by `lru` (most-recently-visible page indexes
 * first) and then distance to the view's centre. `wanted` and `held` twins
 * are never evicted by `maxMounted`.
 *
 * #33479: with `size` and `maxSize`, retained that way only while what is
 * mounted stays within `maxSize` in all: one too large for the room left is
 * passed over for the next.
 */
export function sliceTwinMounts(
  wanted: readonly boolean[],
  mounted: readonly boolean[],
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  {
    perFrame = PLAN_TWINS_PER_FRAME,
    onScreen,
    toward,
    held,
    lru,
    maxMounted,
    size,
    maxSize = Infinity,
  }: {
    perFrame?: number;
    onScreen?: CanvasRect;
    toward?: { x: number; y: number };
    held?: readonly boolean[];
    lru?: readonly number[];
    maxMounted?: number;
    size?: (index: number) => number;
    maxSize?: number;
  } = {},
): boolean[] {
  const next = wanted.map(
    (on, index) => (on || held?.[index] === true) && mounted[index] === true,
  );
  const centreOf = (rect: CanvasRect) => ({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  const centre = centreOf(visible);
  wanted
    .map((on, index) => ({ on, index }))
    .filter(({ on, index }) => on && !next[index])
    .map(({ index }) => {
      const box = boxes[index]!;
      const outside = onScreen !== undefined && !rectsOverlap(box, onScreen);
      return {
        index,
        outside: outside ? 1 : 0,
        along:
          toward && !outside
            ? (box.x + box.width / 2) * toward.x +
              (box.y + box.height / 2) * toward.y
            : 0,
        distance: distanceTo(box, onScreen ? centreOf(onScreen) : centre),
      };
    })
    .sort(
      (a, b) =>
        a.outside - b.outside ||
        b.along - a.along ||
        a.distance - b.distance ||
        a.index - b.index,
    )
    .slice(0, Math.max(0, perFrame))
    .forEach(({ index }) => {
      next[index] = true;
    });
  if (maxMounted !== undefined) {
    const keptCount = next.filter(Boolean).length;
    let room = Math.max(0, maxMounted - keptCount);
    if (room > 0) {
      let spare = maxSize;
      if (size)
        next.forEach((on, index) => {
          if (on) spare -= size(index);
        });
      const rank = new Map<number, number>();
      if (lru) {
        lru.forEach((index, position) => {
          if (!rank.has(index)) rank.set(index, position);
        });
      }
      wanted
        .map((_, index) => index)
        .filter((index) => mounted[index] === true && !next[index])
        .map((index) => ({
          index,
          recency: rank.get(index) ?? Infinity,
          distance: distanceTo(boxes[index]!, centre),
        }))
        .sort(
          (a, b) =>
            a.recency - b.recency ||
            a.distance - b.distance ||
            a.index - b.index,
        )
        .forEach(({ index }) => {
          const takes = size?.(index) ?? 0;
          if (room === 0 || takes > spare) return;
          room -= 1;
          spare -= takes;
          next[index] = true;
        });
    }
  }
  return next;
}

/**
 * The pages near a pointer at `point` (content px) on a fine pointer
 * (#30016): each page whose box is within `halo` screen px of it (so
 * `halo / scale` content px), nearest first, with its distance in screen
 * px (0: the pointer is over it).
 */
export function pagesNearPointer(
  boxes: readonly CanvasRect[],
  point: { x: number; y: number },
  scale: number,
  halo = PLAN_HOVER_HALO_PX,
): { index: number; distance: number }[] {
  const at = scale > 0 ? scale : 1;
  return boxes
    .map((box, index) => ({ index, distance: distanceTo(box, point) * at }))
    .filter(({ distance }) => distance <= halo)
    .sort((a, b) => a.distance - b.distance || a.index - b.index);
}

/** What `selectLivePool` ranks pages by (#30016). Every list holds page
 *  indexes; a page not `eligible` (no twin) is never in the pool. */
export interface LivePoolInput {
  /** How many frames at most, beyond the pinned pages, whose cost the budget
   *  does not count either. */
  size: number;
  /** The pages drawn as twins, which this pool decides. */
  eligible: readonly boolean[];
  /** Pages kept live whatever else (`PlanCanvasPage.pinnedLive`). */
  pinned?: readonly boolean[];
  /** A touch screen: the last tap and the page in view. */
  touch?: boolean;
  /** The page under the pointer, or -1. */
  hovered?: number;
  /** @deprecated Ignored since #33435: a page the pointer is only near is
   *  not live. */
  halo?: readonly number[];
  /** Desktop (#33435): the page the pointer has just left, which may still
   *  answer that (a tooltip that closes), or -1. It comes after every page
   *  the person reached for. */
  leaving?: number;
  /** The page shown from the Pages menu or a `#cp-page:` link, or -1. */
  focused?: number;
  /** Pages the person clicked or tapped, newest first (the last tap first
   *  on a touch screen). */
  recent?: readonly number[];
  /** Pages used in the last `PLAN_RECENT_USE_MS`, or whose frame has focus,
   *  a selection or an open input: never let go for nearness alone. */
  held?: readonly boolean[];
  /** @deprecated Ignored since #33435: it broke ties between pages that were
   *  only in view. */
  previous?: readonly number[];
  /** Touch: what each page's frame costs, and the budget they share. The
   *  first page is live whatever it costs. */
  cost?: (index: number) => number;
  budget?: number;
  /** Desktop: the pages a recent click or the Pages menu may still start,
   *  the twin window (`twinWindow`); absent, every page. */
  near?: readonly boolean[];
  /** Desktop (#33435): the pages whose live frame holds what the person typed
   *  or changed, the last used first: they stay beyond `size`, up to
   *  `PLAN_DESKTOP_LIVE_MOST` in all, wherever the view is. */
  changed?: readonly number[];
  /** Desktop (#33435): how many that is, when other frames hold some of it. */
  most?: number;
  /** Desktop (#33435): the pages that show, live, what their still copy cannot,
   *  the nearest first. They come last, while `near`, up to `unlikeMost` live
   *  in all (`most`, when absent). */
  unlike?: readonly number[];
  unlikeMost?: number;
  /** Desktop (#34110): the pages whose own timers are still to come, the
   *  nearest first. They come after `unlike`, up to the same limit. A new one
   *  joins only up to `waitingMost` live in all; one of `stay` keeps its place. */
  waiting?: readonly number[];
  waitingMost?: number;
  stay?: readonly number[];
}

/**
 * The pages that hold a live frame (#30016), best first, at most `size`
 * beyond the pinned ones.
 *
 * With a mouse or trackpad: pages kept live (`pinned`), then the page under
 * the pointer, then the pages the person used in the last ten seconds or
 * whose frame holds focus (`held`, newest first), then the page shown from
 * the Pages menu, then the other pages clicked (newest first). A held page
 * is let go only for a page the person reached for since (the pointer on it,
 * or a newer click). #33435: a page nobody reached for is never live, however
 * near the pointer or the view's centre it is: its twin draws the same.
 *
 * On a touch screen: pages kept live, then the last-tapped page, then a held
 * page, then the page with the most of it in view; the first is live
 * whatever it costs, each after it only while the frames' summed `cost`
 * stays within `budget`.
 */
export function selectLivePool(
  boxes: readonly CanvasRect[],
  visible: CanvasRect,
  input: LivePoolInput,
): number[] {
  const {
    size,
    eligible,
    pinned = [],
    touch = false,
    hovered = -1,
    leaving = -1,
    focused = -1,
    recent = [],
    held = [],
    cost,
    budget = Infinity,
    near,
    changed = [],
    most = PLAN_DESKTOP_LIVE_MOST,
    unlike = [],
    unlikeMost = most,
    waiting = [],
    waitingMost = most,
    stay = [],
  } = input;
  const ok = (index: number) =>
    index >= 0 && index < boxes.length && eligible[index] === true;
  const nearOk = (index: number) => !near || near[index] === true;
  const order: number[] = [];
  const add = (index: number) => {
    if (ok(index) && !order.includes(index)) order.push(index);
  };
  // Where the pages there only for an older click begin.
  let older = Infinity;
  pinned.forEach((on, index) => on && add(index));
  const heldByUse = recent.filter((index) => held[index] === true);
  const heldOther = held
    .map((on, index) => (on ? index : -1))
    .filter((index) => index >= 0 && !heldByUse.includes(index));
  if (touch) {
    if (recent[0] !== undefined) add(recent[0]);
    heldByUse.forEach(add);
    heldOther.forEach(add);
    add(pageInView(boxes, visible));
  } else {
    add(hovered);
    heldByUse.forEach(add);
    heldOther.forEach(add);
    if (nearOk(focused)) add(focused);
    older = order.length;
    recent.filter(nearOk).forEach(add);
    add(leaving);
  }
  // #30019, #33435: a pinned page is beyond the pool, in number and in cost,
  // so the page tapped, clicked or focused last still goes live beside the
  // page being edited: like the first page of any pool, whatever it costs.
  const beyond = order.filter((index) => pinned[index] === true);
  const pool: number[] = [...beyond];
  let taken = 0;
  let spent = 0;
  for (const [at, index] of order.entries()) {
    if (beyond.includes(index)) continue;
    if (taken >= Math.min(size, most)) break;
    // #33435: an older click never takes the place of a page the person
    // changed, whose frame holds what they did.
    if (at >= older && !changed.includes(index)) {
      const owed = changed.filter((each) => ok(each) && !pool.includes(each));
      if (taken + owed.length >= most) continue;
    }
    const each = cost ? cost(index) : 0;
    if (taken > 0 && spent + each > budget) continue;
    pool.push(index);
    taken += 1;
    spent += each;
  }
  if (!touch)
    for (const index of changed) {
      if (taken >= most) break;
      if (!ok(index) || pool.includes(index)) continue;
      pool.push(index);
      taken += 1;
    }
  if (!touch)
    for (const index of unlike) {
      if (taken >= Math.min(most, unlikeMost)) break;
      if (!ok(index) || !nearOk(index) || pool.includes(index)) continue;
      pool.push(index);
      taken += 1;
    }
  if (!touch)
    for (const index of [
      ...waiting.filter((each) => stay.includes(each)),
      ...waiting,
    ]) {
      const limit = stay.includes(index) ? most : waitingMost;
      if (taken >= Math.min(most, unlikeMost, limit)) break;
      if (!ok(index) || !nearOk(index) || pool.includes(index)) continue;
      pool.push(index);
      taken += 1;
    }
  return pool;
}

// ── Labels in a tight grid (#30019) ─────────────────────────────────────────

/** How far a linked page's ring reaches outside its box, in screen px
 *  (`cpc-linked-ring`: `inset: -3`). A label is lifted this far off its own
 *  box, so its own ring never meets it. */
export const PLAN_LABEL_RING_OUT = 3;

/** The screen px a page's whole label needs above its box: its line, a
 *  host's actions up to 32 px tall (a touch target), its padding, its lift
 *  off the box and the ring of a linked page above it. With less room the
 *  label is compact: its actions are held to its line's height. */
export const PLAN_LABEL_FULL_ROOM = 32 + 3 + PLAN_LABEL_RING_OUT * 2;

/** The least a compact label is: its 16 px line. */
export const PLAN_LABEL_LINE = 16;

/** The least a touch target is, in screen px (WCAG 2.5.8). A compact label
 *  with room for it holds a touch screen's state pills at this height
 *  rather than its 16 px line. */
export const PLAN_LABEL_TAP = 24;

/**
 * The room above each page for its label (#30019), in content px: from its
 * box's top up to the nearest box above whose width meets its own, or
 * Infinity when none does. Labels keep their screen size at every zoom, so
 * at low zoom a grid's rows can leave too little room for one.
 */
export function labelRooms(boxes: readonly CanvasRect[]): number[] {
  return boxes.map((box, index) => {
    let room = Infinity;
    boxes.forEach((other, at) => {
      if (at === index) return;
      const bottom = other.y + other.height;
      if (
        bottom <= box.y + 0.5 &&
        other.x < box.x + box.width &&
        other.x + other.width > box.x
      )
        room = Math.min(room, box.y - bottom);
    });
    return room;
  });
}

/**
 * How a page's label fits the `room` above its box (content px) at `scale`:
 * whole, or compact (its actions held to its line) and no taller than the
 * room left once a ring above and its own lift are kept clear (never under
 * its line). `tap`: the label has room for a `PLAN_LABEL_TAP` touch target,
 * so a touch screen's actions keep that height even when it is compact.
 * Laid-out rows always leave a compact label that room, even at the least
 * zoom (`CANVAS_PAGE_CLEARANCE` × `CANVAS_MIN_SCALE` is 36 screen px).
 */
export function labelFit(
  room: number,
  scale: number,
): { compact: boolean; maxHeight: number | null; tap: boolean } {
  const screen = room * scale;
  if (!Number.isFinite(screen) || screen >= PLAN_LABEL_FULL_ROOM)
    return { compact: false, maxHeight: null, tap: true };
  const maxHeight = Math.max(PLAN_LABEL_LINE, screen - PLAN_LABEL_RING_OUT * 2);
  return { compact: true, maxHeight, tap: maxHeight >= PLAN_LABEL_TAP };
}

// ── A page's side toolbar (#30590, #30718) ──────────────────────────────────

/** How far a page's side toolbar sits off its box, in screen px. */
export const PLAN_TOOLBAR_GAP = 6;

/** A toolbar button's side, in screen px: with a fine pointer (`24 px`), and
 *  on a touch screen (`44 px` when zoomed in, as large as the header's buttons
 *  beside it). */
export const PLAN_TOOLBAR_BUTTON = 24;
export const PLAN_TOOLBAR_BUTTON_COARSE = 44;

/** The toolbar's padding (`2 px` each side) and border (`1 px` each side)
 *  around its buttons, in screen px. */
const PLAN_TOOLBAR_FRAME = 2 * 2 + 1 * 2;

/** The screen px a page's label reaches above its box (its line, padding
 *  and lift): a neighbour's label is as much in the way as its box. */
export const PLAN_TOOLBAR_LABEL_REACH = 16 + 3 + PLAN_LABEL_RING_OUT;

/**
 * How much a page's side toolbar scales on screen at canvas zoom `scale`
 * (#30718):
 * - Desktop (`!coarse`): `1.0` at ≥ ~77% (`30 × 78 px` for 3 buttons),
 *   smoothly scaling down to `~0.83` at 50% (`~25 × 64 px`) and `~0.66` at
 *   25% (`~20 × 52 px`, buttons ~16 px) so toolbars stay proportional beside
 *   zoomed-out cards.
 * - Touch (`coarse`): `1.0` (44 px targets) at ≥ 50%; below 50%
 *   (`touchLowZoom`), scales down to a compact outside `⋯` button (`0.44` at
 *   25% → `22 × 22 px`) so it fits cleanly in the horizontal gutter.
 */
export function toolbarScale(scale: number, coarse: boolean): number {
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (coarse) {
    return touchLowZoom(at)
      ? Math.max(0.44, Math.min(0.64, 0.24 + 0.8 * at))
      : 1;
  }
  return Math.max(0.65, Math.min(1, 0.5 + 0.65 * at));
}

/** A page's side toolbar's width, in screen px, at canvas zoom `scale`. */
export function toolbarWidth(coarse: boolean, scale = 1): number {
  const base =
    (coarse ? PLAN_TOOLBAR_BUTTON_COARSE : PLAN_TOOLBAR_BUTTON) +
    PLAN_TOOLBAR_FRAME;
  return base * toolbarScale(scale, coarse);
}

/** A side toolbar of `count` buttons, its height in screen px at canvas zoom
 *  `scale`, before it is drawn and measured. */
export function toolbarHeight(
  count: number,
  coarse: boolean,
  scale = 1,
): number {
  const button = coarse ? PLAN_TOOLBAR_BUTTON_COARSE : PLAN_TOOLBAR_BUTTON;
  const base = count * button + PLAN_TOOLBAR_FRAME;
  return base * toolbarScale(scale, coarse);
}

/**
 * Extra right room reserved in `CanvasMetrics.insetRight` when any page has a
 * side toolbar (#30718), in screen px, added on top of `CANVAS_PAD` so Fit and
 * title-click `focusView` leave room for the rightmost/focused page's outside
 * toolbar without clipping or forcing it onto the design.
 */
export function toolbarRightReserve(coarse: boolean): number {
  const reach = toolbarWidth(coarse, 1) + PLAN_TOOLBAR_GAP;
  return coarse ? Math.max(0, reach + 8 - CANVAS_PAD) : reach;
}

/**
 * The room to the right of each page for its side toolbar (#30590), in
 * content px: from its box's right edge to the nearest other page that
 * reaches into the band the toolbar takes (from the box's top down
 * `spans[index]` content px), its label above it counted (`labelReach`,
 * content px); Infinity when none does. A page that reaches back over the
 * box's right edge leaves no room.
 */
export function toolbarRooms(
  boxes: readonly CanvasRect[],
  spans: readonly number[],
  labelReach = 0,
): number[] {
  return boxes.map((box, index) => {
    const right = box.x + box.width;
    const top = box.y;
    const bottom = box.y + (spans[index] ?? box.height);
    let room = Infinity;
    boxes.forEach((other, at) => {
      if (at === index) return;
      if (other.x + other.width <= right + 0.5) return;
      if (other.y - labelReach >= bottom || other.y + other.height <= top)
        return;
      room = Math.min(room, Math.max(0, other.x - right));
    });
    return room;
  });
}

/**
 * Where a page's side toolbar is drawn (#30718):
 * - `"outside"`: always visible beside its box's right edge, with clearance on
 *   both sides (own page and neighbour / viewport edge).
 * - `"collapsed-outside"`: on touch below 50%, folded to a single compact
 *   outside `⋯` button whose menu holds the actions.
 * - `"outside-hover"`: still positioned outside the right edge (never inside
 *   over the design!), hidden at rest when room is insufficient, and revealed
 *   on hover, keyboard focus-within, editing, or active touch tap.
 */
export type ToolbarPlacement =
  | "outside"
  | "outside-hover"
  | "collapsed-outside";

/**
 * Where a page's side toolbar goes (#30590, #30718): outside its box's right
 * edge, top-aligned, when the `room` to its right (content px, `toolbarRooms`)
 * at `scale` holds the scaled `width` plus `PLAN_TOOLBAR_GAP` on BOTH sides
 * (clearance from its own page and from any neighbour page) AND the canvas's
 * visible right edge (`edge`, screen px from the box's right edge; Infinity
 * when not known) holds `width + PLAN_TOOLBAR_GAP`. On touch below 50%, folds
 * to a compact outside `⋯` button (`"collapsed-outside"`). When clearance is
 * still insufficient (e.g. extreme viewport/edge state), returns
 * `"outside-hover"` instead of ever overlapping onto the design.
 */
export function toolbarPlacement({
  room,
  edge = Infinity,
  scale,
  width,
  coarse = false,
}: {
  room: number;
  edge?: number;
  scale: number;
  width: number;
  height?: number;
  boxHeight?: number;
  coarse?: boolean;
}): ToolbarPlacement {
  const needBetweenPages = width + PLAN_TOOLBAR_GAP * 2;
  const needAtEdge = width + PLAN_TOOLBAR_GAP;
  const fits = room * scale >= needBetweenPages && edge >= needAtEdge;
  if (!fits) return "outside-hover";
  return coarse && touchLowZoom(scale) ? "collapsed-outside" : "outside";
}
