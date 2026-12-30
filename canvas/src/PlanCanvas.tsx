import {
  Fragment,
  createContext,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import {
  ownsKeys,
  useCoarsePointer,
  useNativeScrollPan,
  usePanZoomInput,
  usePanZoomView,
  type PanZoomController,
  type PanZoomOps,
  type PanZoomPinch,
} from "./usePanZoom.ts";
import { useDarkScheme, useReducedMotion } from "./useCoarsePointer.ts";
import { useReportPlanCanvasState } from "./canvasState.ts";
import {
  CANVAS_LABEL,
  CANVAS_PAD,
  EMPTY_CANVAS_METRICS,
  INITIAL_CANVAS_VIEW,
  fitView,
  measureFlipsBack,
  focusView,
  PLAN_TOUCH_LIVE_BUDGET,
  layoutCanvasAreas,
  movePage,
  mountWindow,
  panBy,
  CANVAS_DEFAULT_DESKTOP_HEIGHT,
  pageBaseWidth,
  pageInView,
  rectsOverlap,
  pageSizeKey,
  pageStartSize,
  pinchTo,
  resolveView,
  sameView,
  SCRATCHPAD_HEADER,
  SCRATCHPAD_OUTSET,
  scratchpadBelowView,
  scratchpadFoldView,
  scratchpadHeaderTop,
  scratchpadRevealView,
  type CanvasSection,
  type ScratchpadBand,
  SECTION_HEADER,
  SECTION_OUTSET,
  sectionHeaderTop,
  sectionHeadingRoom,
  sectionTouchReach,
  sectionView,
  scrollForView,
  scrollLayout,
  settleView,
  framePriority,
  gateFrames,
  documentWindow,
  keepWindow,
  pagesNearPointer,
  PLAN_DESKTOP_LIVE_MOST,
  PLAN_DESKTOP_LIVE_POOL,
  PLAN_TIMERS_WAIT_MS,
  PLAN_DESKTOP_TWIN_CAP,
  PLAN_BAKES_WAIT_MS,
  PLAN_HOVER_PROMOTE_MS,
  PLAN_POOL_SETTLE_MS,
  PLAN_TOUCH_HOVER_PROMOTE_MS,
  PLAN_RECENT_USE_MS,
  PLAN_SCROLL_GIVEN_MS,
  PLAN_NOTE_TAP_MS,
  PLAN_TAP_OPEN_MS,
  PLAN_TAP_REPLAY_MS,
  PLAN_LABEL_RING_OUT,
  PLAN_TOUCH_LIVE_POOL,
  labelFit,
  labelRooms,
  PLAN_TOOLBAR_GAP,
  PLAN_TOOLBAR_LABEL_REACH,
  toolbarHeight,
  toolbarPlacement,
  toolbarRightReserve,
  toolbarRooms,
  toolbarScale,
  toolbarWidth,
  type ToolbarPlacement,
  rasterCost,
  selectLivePool,
  capTwins,
  pagesOnScreen,
  PLAN_TOUCH_TWIN_CAP,
  PLAN_TOUCH_TWINS_KEPT,
  PLAN_TOUCH_TWINS_KEPT_CHARS,
  PLAN_TOUCH_VIEW_TWIN_CAP,
  sliceTwinMounts,
  PLAN_TWIN_PAN_GAP_MS,
  PLAN_TWIN_ZOOM_GAP_MS,
  twinsPerTurn,
  twinWindow,
  PLAN_TOUCH_LOAD_SETTLE_MS,
  PLAN_TOUCH_LOW_ZOOM_BUDGET,
  shownPart,
  touchFrameHeight,
  touchFrames,
  touchLowZoom,
  viewAtScroll,
  viewportLabel,
  visibleContent,
  zoomStep,
  zoomTo,
  type CanvasMetrics,
  type CanvasRect,
  type CanvasView,
  type PageViewport,
} from "./canvasModel.ts";
import {
  readerViewAfterLayout,
  readerViewAtScroll,
  type ReaderLayout,
} from "./readerPosition.ts";
import { clickedOn, type ClickedOn } from "./clickedOn.ts";
import { closestOwn } from "./domRead.ts";
import { isChromium, isLinuxWebKit, isWebKit } from "./engine.ts";
import { cx, LinkIcon, PlanSkeleton } from "./parts.tsx";
import {
  PLAN_PAGE_TOUCH_MAX_HEIGHT,
  PLAN_WHEEL_LATCH_MS,
  parsePlanBridgeMessage,
  planCapture,
  planLook,
  planFrameHeight,
  planPinchDrawn,
  type PlanPinchScreen,
  planReplayTap,
  tapKeys,
  type PlanTapKeys,
  planRestore,
  type PlanDomSnapshot,
  type PlanField,
  type PlanKitStates,
  type PlanScrollState,
} from "./planBridge.ts";
import {
  applyKitStatesToHtml,
  kitGroupsOfHtml,
  kitStateHiddenOfHtml,
  planResetKitState,
  planSetKitState,
  switchableKitGroups,
  type PlanKitGroup,
} from "./kitStates.ts";
import {
  hasPageHtml,
  isPlanPageHtml,
  pageHtmlLength,
  pageHtmlScreenViewport,
  pageHtmlSource,
  planHtmlKey,
  readPageHtml,
  type PlanPageHtml,
} from "./pageHtml.ts";
import {
  hasStartupScript,
  mayBeUnlikeCopy,
  drawsBeforeScripts,
  isScriptRenderedHtml,
  twinDrawsSomething,
  twinElementAt,
  twinShot,
  type PlanPagePaper,
} from "./shadowTwin.ts";
import {
  ShadowTwin,
  dropCompiledTwins,
  retainTwinCaches,
  TRANSPARENT,
} from "./ShadowTwinView.tsx";
import { pictureControlsAt, type PageControlTap } from "./pageControls.ts";
import {
  createPictureViewport,
  PagePictureView,
  PLAN_PICTURE_OPEN_MS,
  pictureDrawnAt,
  type PictureViewport,
} from "./PagePictureView.tsx";
import {
  listedCssSize,
  pictureSizeFor,
  pictureSizeUnder,
  samePicturedPage,
  usablePictureSizes,
  type PlanPagePicture,
  type PlanPictureSize,
} from "./pictureModel.ts";
import { pictureRefused } from "./pictureFonts.ts";
import { createPictureStore, type PictureStore } from "./pictureStore.ts";
import { REST_ASK_MS, REST_ASK_SOON_MS, RestCheck } from "./restCheck.ts";
import { TypedCheck } from "./typedCheck.ts";
import {
  planTextProxyWanted,
  pictureFieldAt,
  takesTyping,
  twinTextControl,
  useTwinTextProxy,
  type PlanTypedAhead,
  type PlanGestureBus,
} from "./twinTextProxy.ts";

/** A store that never changes: the engine the page runs in. */
const neverChanges = () => () => {};

export { planHtmlKey };

/** What a page's `render` draws its frame with: the canvas sizes it and
 *  listens to its bridge through `ref`. An `<iframe>` also takes `reveal`
 *  into its style and `onLoad` (#11454): it is drawn once its page has said
 *  its size or loaded, over the loading placeholder until then, never on a
 *  timer (#19694). What else
 *  a page draws in its place (a note, an error) uses `style`, and `inView`
 *  for its words: they keep to the part of the page on screen (#33904). */
export interface PlanCanvasFrame {
  ref: (frame: HTMLIFrameElement | null) => void;
  style: CSSProperties;
  reveal: CSSProperties;
  inView: CSSProperties;
  onLoad: () => void;
}

/** One page on the canvas, labelled the way Figma labels a frame. */
export interface PlanCanvasPage {
  /** A new key starts the page's frame afresh. */
  key: string;
  /** The page itself, across new keys: its last size is kept under it, so
   *  a frame that restarts keeps its place until it says its new size.
   *  Absent, the key. */
  id?: string;
  title: string;
  /** Beside the title, e.g. the page's age. */
  meta?: string | null;
  /** #31179: a small live dot before `meta`, for a page being drawn now
   *  (a Scratchpad draft's "Drafting · saved 12s ago"). Nothing is drawn on
   *  the page itself. */
  metaLive?: boolean;
  /** The page's own actions (#10110), e.g. its links: icon buttons, each
   *  named, stacked in its side toolbar beside its box (#30590). Absent, it
   *  has no toolbar. */
  actions?: ReactNode;
  /** Its top-left in content px at 100% zoom; absent or null, after the
   *  previous page in a row (#10110). */
  placement?: { x: number; y: number } | null;
  /** #34777: the part of the product the page shows. Pages with the same one
   *  are arranged by the canvas in one labelled block, right of the pages
   *  without one; `placement` is then where the person dragged the page. */
  section?: string | null;
  /** The size the page was drawn for (#11392): its frame is exactly this
   *  wide, and this tall when `height` is given; absent or null, the
   *  canvas's width, widened once to the page's own. */
  viewport?: PageViewport | null;
  /** The viewport is the host's layout, not the page's own: its label omits it. */
  hideSize?: boolean;
  render: (frame: PlanCanvasFrame) => ReactNode;
  /**
   * #30016: the page's self-contained HTML. Given (a string), the page is
   * drawn as its Static Twin (`ShadowTwin`) whenever it is not in the live
   * pool, so the canvas holds only a few frames whatever the plan's size,
   * and its frame's DOM is kept (`cp-plan-dom-snapshot`) so a page let go
   * keeps its state. Null: no HTML, but the page's frame is still kept as a
   * twin once it has been live. Absent: the page is drawn as before, its
   * frame mounted near the view ("Tap to load" on a touch screen).
   *
   * #33479: lent (`holdPlanPageHtml`), a host can let the text go while the
   * canvas is open: the canvas keeps no other copy of it.
   */
  html?: string | PlanPageHtml | null;
  /** #30289: the paper the host draws this page's live frame on
   *  (`planPagePaper`): its twin is drawn on the same, under a page that
   *  paints no background of its own, so the two look the same. */
  paper?: PlanPagePaper | null;
  /** #30016: keep this page's frame in the live pool (while it is being
   *  hand-edited, say). */
  pinnedLive?: boolean;
  /**
   * #30659: the state the host wants each of the page's `data-kit-state`
   * groups in (group → state), such as a kit canvas's Global State. Each
   * time it changes, every named group the page has, with that state, is
   * switched as its strip would switch it: its live frame (through the
   * bridge's `cp-plan-set-kit-state`) and its Static Twin, in place, with
   * nothing mounted again. A group or state the page lacks is left as it is.
   */
  kitState?: Readonly<Record<string, string>> | null;
  /** #30711: the page's HTML is still being fetched: keep it inside the twin
   *  engine as its `PendingPage` placeholder ("Drawing…") with no iframe
   *  mount and no "Tap to load" box until `html` arrives. */
  loading?: boolean;
  /** #33479: the page's HTML could not be read; asks for it again. While its
   *  picture stands for it the page says so, and a tap on it asks. */
  onReadAgain?: () => void;
  /** #33479: gives up the read of the page's HTML still in flight, and reads
   *  it again. Asked for by a tap on a picture that says the page could not
   *  be opened, its HTML never having come. */
  onReadStuck?: () => void;
  /** #33478: names the content `html` is (its content sha), so a picture of
   *  another version is never taken for it. */
  contentSha?: string | null;
  /**
   * #33478: pictures of the page as published. On a touch screen the page is
   * drawn from the tiles of it near the view until the person uses it: a tap,
   * a press, the focus or a mouse over it makes it live, and from 50% so does
   * being the page in view. Where no size has a picture px for every screen
   * px (above 100% on a 3x screen) a picture covers the page only until its
   * HTML has painted. Drawn only while it is of this `contentSha`, at the
   * width the page is drawn at and in the person's color scheme, and this
   * device has its fonts; else, or when it cannot be loaded or the person
   * changed the page, the page is drawn as without it. For a page in the twin
   * engine (`html` a string, or `loading`).
   */
  picture?: PlanPagePicture | null;
}

/** #33478: how a page's picture is drawn now. */
interface CanvasPicture {
  picture: PlanPagePicture;
  size: PlanPictureSize;
  /** What is drawn where `size` is not yet (`pictureSizeUnder`). */
  under: PlanPictureSize | null;
  /** Its page is live, or is the next to be: no large tile is decoded for it
   *  unless its frame is slow to paint (`PLAN_PICTURE_OPEN_MS`). */
  opens: boolean;
  /** It is the page, not a cover until its HTML has painted. */
  stands: boolean;
  /** A size of it could not be drawn: what is on screen is an earlier one. */
  failed: boolean;
  /** The page's scripts draw it, and none has yet: its HTML is not it. */
  waitsBake: boolean;
}

/** A picture, for remembering that it could not be drawn: listed again with
 *  other URLs, it is tried again. */
const pictureKey = (picture: PlanPagePicture) =>
  [picture.contentSha, ...picture.sizes.map((size) => size.url)].join("\n");

/**
 * #31179: the Scratchpad, a second set of pages (drafts) drawn as their own
 * band below the published ones (`layoutCanvasAreas`), behind a faint
 * dashed outline and tint, under a header at its top-left that folds it.
 * Folded, the band is that header's line alone and its pages are not drawn.
 * Its pages never carry a side toolbar and are never moved.
 */
export interface PlanCanvasScratchpad {
  pages: PlanCanvasPage[];
  open: boolean;
  /** The header was pressed: fold (false) or unfold (true). Unfolding also
   *  brings the band into view (`scratchpadRevealView`). */
  onOpenChange: (open: boolean) => void;
  /** The header's name, e.g. "Scratchpad". */
  title: string;
  /** After the name, e.g. "drafts on this machine" open, "2 drafts on this
   *  machine" folded. */
  detail: string;
}

/** #30016: a page's last DOM snapshot, with the HTML it was taken under:
 *  a new `html` (a new publish) makes it stale. `useHtml` (#30711) marks
 *  whether the snapshot should replace `page.html` on `ShadowTwin` (true when
 *  interacted with, script-only, baked, mutated, or `html: null`). */
interface TwinSnapshot extends PlanDomSnapshot {
  source: string | null | undefined;
  useHtml: boolean;
  /** #33478: the person changed the page, so its picture is no longer it. */
  changed?: boolean;
  /** #33435: its frame has said where it is scrolled to, and no DOM yet: the
   *  HTML is the page's own, before its scripts. */
  unsaid?: boolean;
  /** #34110: the person pressed or changed something in the load it is of, or
   *  chose a state in it once settled: another load may not have what they did.
   *  Any press: a page can answer it later, and does not say that as a change. */
  theirs?: boolean;
  /** #34110: which load of its page it is of (`nextLoad`). */
  load?: number;
}

/** #30658: a state chosen in a page's state strip, or Reset (`state` null:
 *  every group, or `group` alone, back as the page loaded). */
export interface PlanKitStateChange {
  group: string | null;
  state: string | null;
}

/** #30849: a small least-recently-used map: a read moves its entry to the
 *  newest end, and a write past `max` drops the oldest. */
function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}
function lruSet<V>(map: Map<string, V>, key: string, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as string);
}

/** #30658: the state groups of the last pages' HTML read, by the HTML's key
 *  (`planHtmlKey`, #30849): a page's twin is not read again on each render. */
const kitGroupsRead = new Map<string, PlanKitGroup[]>();
// Of a canvas with more pages than this (or than `MAX_SCRIPT_INFO`), each
// render pushes out what the next one asks for, and reads every page again.
const MAX_KIT_GROUPS_READ = 256;
/** One list for every page with none: its card is given the same each time. */
const NO_KIT_GROUPS: PlanKitGroup[] = [];
function kitGroupsOf(
  html: string | PlanPageHtml | null,
  keyOf: (html: string) => string = planHtmlKey,
): PlanKitGroup[] {
  if (!html) return NO_KIT_GROUPS;
  const key = isPlanPageHtml(html) ? html.key : keyOf(html);
  const known = lruGet(kitGroupsRead, key);
  if (known) return known;
  const text = readPageHtml(html);
  // Let go by its host: nothing was read that says what it has.
  if (!text) return NO_KIT_GROUPS;
  const groups = text.includes("data-kit-state")
    ? kitGroupsOfHtml(text)
    : NO_KIT_GROUPS;
  lruSet(kitGroupsRead, key, groups, MAX_KIT_GROUPS_READ);
  return groups;
}

/** #30016: a tap made on a page's twin, for its frame to make again. */
interface PendingTap {
  id: string;
  x: number;
  y: number;
  /** Made on its picture (#33479): the controls it showed there. */
  controls?: readonly PageControlTap[];
  at: number;
  step: number;
  /** #33435: the second press of a double click, and the step of the first. */
  doubles?: number;
  /** The keys held in it, if any. */
  keys?: PlanTapKeys;
  /** #33435: what a mouse's click on its copy was on. */
  on?: ClickedOn | null;
  /** The number of the copy it was made on (`PlanDomSnapshot.shot`). */
  shot?: number;
  /** #33435: the mouse's clicks on the same page before it that its frame has
   *  yet to answer, the first one first. Each is made after the one before. */
  before?: readonly PendingTap[];
  /** A Tab was pressed after it while it waits: its field is left once it is
   *  made, and what is typed goes to none. */
  tabbed?: boolean;
  /** Kept until its page is live (#33479, #33904), however slow that is. */
  opens?: {
    /** The page tapped, and the view: another of either, and the person has
     *  moved on. */
    key: string;
    contentSha: string | null;
    /** The HTML its twin was drawn from; none for a picture, whose page's
     *  HTML is read for the tap. */
    source: string | null;
    fit: boolean;
    focused: string | null;
    /** Of a section, whether a draft's or not, as `focusedSectionId`. */
    focusedSection: string | null;
    /** It asked for a read that had failed, and that is not under way yet. */
    again: boolean;
    /** The page did not open in time: the tap is made no more. */
    late: boolean;
    /** #33435: a mouse's click. One the person moved on from (`left`) is
     *  still made if its page is live within `PLAN_TAP_REPLAY_MS` of it. */
    mouse: boolean;
    left?: boolean;
  };
}

/** The keys that type, or move in what is typed, beside those of one letter. */
const TYPING_KEYS = new Set([
  "Enter",
  "Backspace",
  "Delete",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** How many clicks wait on a page before one more. */
const MAX_CLICKS_BEFORE = 10;
/** #33435: `tap` behind the mouse's clicks that wait on the same page. By
 *  touch, on a picture or on another page, it takes their place. */
function tapAfter(current: PendingTap | null, tap: PendingTap): PendingTap {
  const was = current?.opens;
  const is = tap.opens;
  if (
    !current ||
    !was?.mouse ||
    was.late ||
    !is?.mouse ||
    current.controls ||
    tap.controls ||
    current.id !== tap.id ||
    was.key !== is.key ||
    was.contentSha !== is.contentSha ||
    was.source !== is.source
  )
    return tap;
  const { before = [], ...last } = current;
  // Full, it takes no more; a double click is never cut in half.
  return before.length >= MAX_CLICKS_BEFORE && tap.doubles !== last.step
    ? current
    : { ...tap, before: [...before, last] };
}
/** The person moved on from it. */
const leftTap = (tap: PendingTap): PendingTap =>
  tap.opens ? { ...tap, opens: { ...tap.opens, left: true } } : tap;

const EMPTY_KIT_STATES: PlanKitStates = {
  state: [],
  tab: [],
  panel: [],
  details: [],
};

/** Whether each page's HTML has a script a browser would run, whether it is
 *  script-only, and whether it draws nothing until its script has run
 *  (#33435), by the HTML's key (`planHtmlKey`, #30849): read once per text. */
interface ScriptInfo {
  runsScripts: boolean;
  scriptOnly: boolean;
  /** #33435: they may add to what its HTML draws as it opens. */
  runsAtStart: boolean;
  blank: boolean;
  /** #33435: a `<canvas>` in it is empty until its script draws on it. */
  canvas: boolean;
  /** #33435: its still copy may miss something, until its page has said. */
  unlike: boolean;
}
const scriptInfoCache = new Map<string, ScriptInfo>();
const MAX_SCRIPT_INFO = 256;
function scriptInfoOf(
  html: string | PlanPageHtml,
  keyOf: (html: string) => string = planHtmlKey,
): ScriptInfo {
  const key = isPlanPageHtml(html) ? html.key : keyOf(html);
  const known = lruGet(scriptInfoCache, key);
  if (known !== undefined) return known;
  const text = readPageHtml(html);
  const { runsScripts, scriptOnly, runsAtStart } = isScriptRenderedHtml(text);
  const blank = runsScripts && !drawsBeforeScripts(text);
  const canvas = /<canvas[\s>]/i.test(text);
  const unlike = mayBeUnlikeCopy(text);
  const value = { runsScripts, scriptOnly, runsAtStart, blank, canvas, unlike };
  // Let go by its host meanwhile: nothing was read.
  if (isPlanPageHtml(html) && html.read() === null) return value;
  lruSet(scriptInfoCache, key, value, MAX_SCRIPT_INFO);
  return value;
}

/** #30849: what the canvas's per-HTML caches hold now, for tests: their keys
 *  (never a page's HTML) and how many entries each has. */
export function planHtmlCachesForTest(): {
  kitGroups: string[];
  scriptInfo: string[];
} {
  return {
    kitGroups: [...kitGroupsRead.keys()],
    scriptInfo: [...scriptInfoCache.keys()],
  };
}

/** #33879: how many times a canvas has run its render, for tests: a commit
 *  that ran it twice threw a render away (a state set while rendering). */
let canvasRenders = 0;
export function planCanvasRendersForTest(): number {
  return canvasRenders;
}

/** #30849: the canvas's per-HTML caches read for a page's HTML, for tests:
 *  as a render reads them. */
export function readPlanHtmlCachesForTest(html: string): void {
  kitGroupsOf(html);
  scriptInfoOf(html);
}

function runsScriptsOf(
  html: string | PlanPageHtml,
  keyOf: (html: string) => string = planHtmlKey,
): boolean {
  return scriptInfoOf(html, keyOf).runsScripts;
}
function scriptOnlyOf(html: string | PlanPageHtml): boolean {
  return scriptInfoOf(html).scriptOnly;
}

/** #33435: the drawings a page of this HTML (`of`) went on from by itself, such
 *  as its loading screen, by their hashes. Not one it came back to
 *  (`returned`): a tooltip closed, or a carousel went round. */
interface EarlyDrawings {
  of: string | null | undefined;
  early: string[];
  returned: string[];
  /** What its frame now has drawn, and gone on from; `early` once it ends. */
  drawn: string[];
  left: string[];
  /** It waited behind its copy as long as it may, and has drawn nothing since. */
  waited: boolean;
  /** When its frame began, and how long one took to go on from the last. */
  began: number;
  took: number;
}
const noDrawings = (of?: string | null): EarlyDrawings => ({
  of,
  early: [],
  returned: [],
  drawn: [],
  left: [],
  waited: false,
  began: Date.now(),
  took: 0,
});
const MAX_EARLY = 6;
/** #33435: how long after a settled page changed it is asked for its DOM, at
 *  first: twice as long each time, to the most. */
const LATER_MS = 120;
const LATER_MAX_MS = 10_000;
/** How long a page that changed under the pointer keeps its frame, where there
 *  is room, once the pointer left it: to close its tooltip, and say so. */
const LEAVING_MS = 1_000;
/** How long a page the pointer rests on may stay behind its finished copy, and
 *  how much longer than it took the last time. */
const BEHIND_MAX_MS = 10_000;
const BEHIND_MORE_MS = 1_000;
const drawingKeys = new WeakMap<object, string>();
/** What names a DOM a page said. Read once per DOM. */
function drawingKey(said: { html: string }): string {
  let key = drawingKeys.get(said);
  if (key === undefined) {
    let hash = 0;
    for (let n = 0; n < said.html.length; n += 1)
      hash = (Math.imul(hash, 31) + said.html.charCodeAt(n)) | 0;
    key = `${said.html.length}:${hash}`;
    drawingKeys.set(said, key);
  }
  return key;
}
/** A page drew `key`; `alone`: with nothing of the person's in it. */
function noteDrawing(drawings: EarlyDrawings, key: string, alone: boolean) {
  const { drawn, returned } = drawings;
  const last = drawn.at(-1);
  if (last === key) return;
  drawings.waited = false;
  if (drawn.includes(key)) {
    if (!returned.includes(key)) returned.push(key);
  } else if (last !== undefined && alone) {
    drawings.left.push(last);
    drawings.took = Date.now() - drawings.began;
  }
  drawings.drawn = [...drawn.filter((each) => each !== key), key].slice(-20);
}
/** Its frame ended. One that waited in vain rests at what it drew. */
function endDrawings(drawings: EarlyDrawings) {
  if (drawings.waited) drawings.returned.push(...drawings.drawn.slice(-1));
  drawings.waited = false;
  drawings.returned = drawings.returned.slice(-20);
  drawings.early = [...new Set([...drawings.early, ...drawings.left])]
    .filter((key) => !drawings.returned.includes(key))
    .slice(0, MAX_EARLY);
  drawings.drawn = [];
  drawings.left = [];
  drawings.began = Date.now();
}

/** #33435: how long the canvas waits for an animation frame. A browser can
 *  hold them back from a page that is on screen. */
const FRAME_WAIT_MS = 500;

/** #33879: runs `act` on the next animation frame, or after
 *  `FRAME_WAIT_MS` when none comes; returns what cancels it, for an effect's
 *  cleanup. */
function nextAnimationFrame(act: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    const timer = setTimeout(act, 16);
    return () => clearTimeout(timer);
  }
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const run = () => {
    cancel();
    act();
  };
  const frame = requestAnimationFrame(run);
  const timer = setTimeout(run, FRAME_WAIT_MS);
  return cancel;
}

/** `act` after `ms`; returns the cancel. */
function timeout(act: () => void, ms: number): () => void {
  const timer = setTimeout(act, ms);
  return () => clearTimeout(timer);
}

/** The next frame after a new twin was drawn while the canvas moves, and how
 *  long the canvas then rests before the next one: the `drew` ms it took to draw
 *  the twin and what that frame took. The time between the two is not counted.
 *  It is the frame that shows the twin, but for one drawn in a pan's own frame:
 *  that one shows it, and the frame after it is timed. Ends also when no frame
 *  comes (`FRAME_WAIT_MS`), and the rest is never longer than that: `drew`
 *  counts the time a canvas was hidden when its twin was drawn meanwhile. All of
 *  it, and the gap, by a clock that is never set back (#34110). */
interface TwinFrame {
  /** When the frame was over; null until then. */
  over: number | null;
  rest: number;
  /** What to do once it is over. */
  waiting: (() => void) | null;
  cancel: () => void;
}
/** #34110: each document a frame loads has its number. */
let lastLoad = 0;
const nextLoad = () => (lastLoad += 1);

function measureTwinFrame(drew: number): TwinFrame {
  let cancel = nextAnimationFrame(() => {
    const began = performance.now();
    cancel = timeout(() => {
      frame.over = performance.now();
      frame.rest = Math.min(drew + frame.over - began, FRAME_WAIT_MS);
      frame.waiting?.();
    }, 0);
  });
  const frame: TwinFrame = {
    over: null,
    rest: 0,
    waiting: null,
    cancel: () => cancel(),
  };
  return frame;
}

/** #33435: how long the next twin waits at most for React to turn to an update
 *  that can wait. While a hand zooms or a host draws itself all the time, on a
 *  slow machine, there can be something more urgent for seconds. */
const AFTER_UPDATES_MS = 100;

/** #33435: runs what `runRef` is given once React has drawn every update that
 *  waits. Drawing a page leaves some behind (its size, the host's). A page
 *  drawn together with them leaves its own, and so on: React counts such a
 *  chain across animation frames, and throws at the 51st. An update that can
 *  wait, in a component that draws nothing, comes after all the others. After
 *  `AFTER_UPDATES_MS` it is made an ordinary one, which is drawn together with
 *  those that wait: the page itself still comes after them. */
const AfterUpdates = memo(function AfterUpdates({
  runRef,
}: {
  runRef: { current: ((act: () => void) => void) | null };
}) {
  const [turn, setTurn] = useState<{ act: () => void } | null>(null);
  // As long as the effects that use it: a layout effect is undone while a
  // host's `<Suspense>` hides the canvas, and theirs are not.
  useEffect(() => {
    let last: ReturnType<typeof setTimeout> | undefined;
    runRef.current = (act) => {
      // One that a newer has overtaken would be put back in its place.
      clearTimeout(last);
      const next = {
        act: () => {
          clearTimeout(timer);
          act();
        },
      };
      const timer = setTimeout(() => setTurn(next), AFTER_UPDATES_MS);
      last = timer;
      startTransition(() => setTurn(next));
    };
    return () => {
      clearTimeout(last);
      runRef.current = null;
    };
  }, [runRef]);
  useEffect(() => turn?.act(), [turn]);
  return null;
});

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** A page's frame size, as it last drew it. */
interface PageSize {
  width: number;
  height: number;
  /** It only filled the canvas: the width is the canvas's then, not its own,
   *  and at another canvas width it starts at that one (#35954). A size kept
   *  without this note may be either, and is taken as its own. */
  fits?: true;
}

/** How long a page's frame loads before its box says so, with Try again
 *  (#19694). */
export const PLAN_STILL_LOADING_MS = 8_000;

/** The room an error's words and its Try again are given at a page's end. */
const PLAN_WORDS_HEIGHT = 140;

/** How long a touch screen's canvas is still before it starts a new frame
 *  below 50% (#23116): a host's test override
 *  (`window.__CODEPRESS_PLAN_TOUCH_LOAD_SETTLE_MS__`, a number of ms), else
 *  `PLAN_TOUCH_LOAD_SETTLE_MS`. */
export function planTouchLoadSettleMs(): number {
  const override =
    typeof window === "undefined"
      ? undefined
      : (window as { __CODEPRESS_PLAN_TOUCH_LOAD_SETTLE_MS__?: unknown })
          .__CODEPRESS_PLAN_TOUCH_LOAD_SETTLE_MS__;
  return typeof override === "number" && override >= 0
    ? override
    : PLAN_TOUCH_LOAD_SETTLE_MS;
}

/** The "Still loading" delay: a host's test override
 *  (`window.__CODEPRESS_PLAN_STILL_LOADING_MS__`, a number of ms), else
 *  `PLAN_STILL_LOADING_MS`. */
export function planStillLoadingMs(): number {
  const override =
    typeof window === "undefined"
      ? undefined
      : (window as { __CODEPRESS_PLAN_STILL_LOADING_MS__?: unknown })
          .__CODEPRESS_PLAN_STILL_LOADING_MS__;
  return typeof override === "number" && override >= 0
    ? override
    : PLAN_STILL_LOADING_MS;
}

/** How long a finger rests on a page's label before it picks the page up
 *  (#22281); a swipe sooner pans the canvas. */
export const PLAN_PAGE_PRESS_MS = 250;

/** The press delay: a host's test override
 *  (`window.__CODEPRESS_PLAN_PAGE_PRESS_MS__`, a number of ms), else
 *  `PLAN_PAGE_PRESS_MS`. */
export function planPagePressMs(): number {
  const override =
    typeof window === "undefined"
      ? undefined
      : (window as { __CODEPRESS_PLAN_PAGE_PRESS_MS__?: unknown })
          .__CODEPRESS_PLAN_PAGE_PRESS_MS__;
  return typeof override === "number" && override >= 0
    ? override
    : PLAN_PAGE_PRESS_MS;
}

/** How far from the canvas's edge a dragged page starts panning it, and the
 *  most it pans per frame (screen px). */
const PAGE_DRAG_EDGE = 40;
const PAGE_DRAG_EDGE_SPEED = 18;

/** A page moved on the canvas (#22281): where it settles, and the pages
 *  after it pinned where they are drawn (see `movePage`). */
export interface PlanCanvasMove {
  placement: { x: number; y: number };
  carried: {
    id: string;
    placement: { x: number; y: number };
    from: { x: number; y: number } | null;
  }[];
}

const samePlacement = (
  a: { x: number; y: number } | null | undefined,
  b: { x: number; y: number } | null | undefined,
) =>
  a == null || b == null
    ? (a ?? null) === (b ?? null)
    : Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** The plan canvas's arithmetic, for the shared pan and zoom hooks. */
const PLAN_OPS: PanZoomOps<CanvasMetrics> = {
  resolveView,
  zoomTo,
  panBy,
  fitView,
  pinchTo,
  settleView,
  zoomStep,
  scrollForView,
  viewAtScroll,
};

const READER_OPS = { ...PLAN_OPS, viewAtScroll: readerViewAtScroll };

/** The view that shows one page (its `id`, else its key), and whether that
 *  page has measured itself yet, or null when it is not on the canvas: the
 *  canvas says, as it is laid out now. `measureKey` is what its measuring
 *  is kept under: its id and declared viewport (#11392), as its size is. */
type PageFocuser = (id: string) => {
  view: CanvasView;
  measured: boolean;
  measureKey: string;
  /** For a section (`sectionFocusId`): every page of the canvas, as
   *  `measureKey`: any of them that measures may move the section. */
  measureKeys?: string[];
} | null;

/** #34777: a section as the canvas's focuser takes it, in place of a page's
 *  id (which holds no line break); `draft` for one of the Scratchpad's. */
const SECTION_FOCUS = "\nsection\n";
const sectionFocusId = (name: string, draft = false) =>
  `${SECTION_FOCUS}${draft ? "draft" : "final"}\n${name}`;
const isSectionFocus = (id: string) => id.startsWith(SECTION_FOCUS);

/** How many pages have measured, as a section's focus's measure key: each one
 *  more shows the section again, where it then is, unless the view moved. */
const measuredCount = (
  keys: readonly string[],
  measured: Record<string, true>,
) => String(keys.filter((key) => measured[key]).length);

/** The canvas's zoom and pan, held above it so they outlive a tab switch,
 *  with the size each page last drew at (#11220): a canvas mounted again
 *  lays its pages out where they were, so its mount window is the one the
 *  person left. A controller without them (made by hand) keeps its own.
 *
 *  `focusPage` shows one page whole (#11401), and `focused` names it until
 *  the view moves any other way (a pan, a zoom, Fit), then null. A page that
 *  has not measured itself yet (one far from the view, its frame not yet
 *  started) is shown at the size it is laid out at, and shown again, once,
 *  when it first measures, unless the view has moved since. `measuredPages`
 *  are the pages that have, held with their sizes and keyed as they are: by
 *  id, and by declared viewport too (#11392), so a page whose viewport
 *  changed has not measured until it measures again. */
export type PlanCanvasController = PanZoomController<CanvasMetrics> & {
  /** Opted-in touch readers retain only the last visible page geometry. */
  reader?: {
    layout: MutableRefObject<ReaderLayout | null>;
    restore: (from: CanvasView, to: CanvasView, ids: string[]) => void;
  };
  /** Preserve the last held view even if the controller unmounts too. */
  rememberView?: (view: CanvasView) => void;
  pageSizes?: Record<string, PageSize>;
  setPageSizes?: Dispatch<SetStateAction<Record<string, PageSize>>>;
  measuredPages?: Record<string, true>;
  setMeasuredPages?: Dispatch<SetStateAction<Record<string, true>>>;
  focusPage?: (id: string) => void;
  /** #34777: shows a whole section, by its name, as its heading does. */
  focusSection?: (name: string) => void;
  focused?: string | null;
  /** #34777: the section last shown whole, until the view moves. */
  focusedSection?: string | null;
  /** That section and no other: a draft's and a published one can share a
   *  name. */
  focusedSectionId?: string | null;
  /** The page to show again now that it has measured itself, or null. */
  refocus?: string | null;
  /** Shows `refocus` again, unless the view has moved since it was shown. */
  refocusPage?: (id: string) => void;
  focuser?: MutableRefObject<PageFocuser | null>;
  /** #25494: the page a `?node=` link pointed at, marked on the canvas
   *  (a ring and a Linked chip) until another page or the empty canvas is
   *  clicked. Unlike `focused` it outlives a pan or a zoom. */
  linked?: string | null;
  setLinked?: (id: string | null) => void;
};

/**
 * #30849: whether the canvas is on screen. A host that keeps the canvas
 * mounted while it is hidden (the Plans view behind the thread) says false:
 * the canvas then mounts no page's live frame (no `<iframe>`, no bake), and
 * its twins stay as they were. A low-zoom touch WebKit view can resume a
 * settled twin without starting its frame again until the person uses it.
 */
export const PlanCanvasActiveContext = createContext(true);

/**
 * #30849: told whether the canvas holds a page pinned live (a page being
 * hand-edited: `pinnedLive`), keyed by the canvas. A host that lets a hidden
 * canvas go keeps it while it holds one, so no unsaved edit is dropped; such
 * a page also keeps its live frame while hidden.
 */
export const PlanCanvasHoldContext = createContext<
  ((canvas: object, held: boolean) => void) | null
>(null);

/**
 * #30849: where a canvas's view was when it was last drawn, kept by its host
 * so a canvas that is unmounted (the hidden Plans view let go) and mounted
 * again opens at the same pan and zoom. Touch readers also keep page IDs
 * and boxes, never page contents.
 */
export interface PlanCanvasViewMemory {
  current: {
    view: CanvasView;
    resetKey: string;
    reader?: ReaderLayout | null;
    /** #34792: sizes to lay pages out at until they measure, for a canvas
     *  opened in a new document, which has measured none. */
    pageSizes?: Record<string, PageSize>;
  } | null;
}

/** #30849: the memory the canvases under it open from and write back to. */
export const PlanCanvasViewMemoryContext =
  createContext<PlanCanvasViewMemory | null>(null);

/**
 * The canvas's view state for the session. A new `resetKey` (a new publish)
 * keeps the zoom and goes back to the top. Never stored, apart from a host's
 * `PlanCanvasViewMemoryContext` (#30849): with one (and `remember`), the view
 * opens where the memory says, for the same `resetKey`, and is written back.
 * With `preserveTouchPosition`, a scoped touch reader follows the page in
 * view through passive reflow. Its host keeps `resetKey` stable on publish.
 */
export function usePlanCanvasView(
  resetKey = "",
  remember = true,
  preserveTouchPosition = false,
): PlanCanvasController {
  const memoryContext = useContext(PlanCanvasViewMemoryContext);
  const memory = remember ? memoryContext : null;
  const [initialView] = useState(() => {
    const kept = memory?.current;
    return kept && kept.resetKey === resetKey ? kept.view : INITIAL_CANVAS_VIEW;
  });
  const lastLayout = useRef(
    memory?.current?.resetKey === resetKey
      ? (memory.current.reader ?? null)
      : null,
  );
  const ops = preserveTouchPosition ? READER_OPS : PLAN_OPS;
  const view = usePanZoomView(ops, initialView, EMPTY_CANVAS_METRICS, resetKey);
  // #30849: the view, with a scroll not yet taken in, written back as it
  // changes and once more as the canvas goes.
  const viewForMemory = useRef({ view: view.view, resetKey });
  viewForMemory.current = { view: view.view, resetKey };
  const { pendingScroll, metrics: viewMetrics } = view;
  const metricsForMemory = useRef(viewMetrics);
  metricsForMemory.current = viewMetrics;
  useEffect(() => {
    if (memory) memory.current = { view: view.view, resetKey };
  }, [memory, view.view, resetKey]);
  useEffect(() => {
    if (!memory) return;
    // The latest scroll not yet taken in, read as the canvas goes: the ref
    // is the view's, not a node's, and its value then is the one wanted.
    const pending = pendingScroll;
    const layout = lastLayout;
    return () => {
      const scrolled = pending?.current ?? null;
      const latest = viewForMemory.current;
      const saved = scrolled
        ? ops.viewAtScroll(latest.view, metricsForMemory.current, scrolled)
        : latest.view;
      memory.current = {
        view: saved,
        resetKey: latest.resetKey,
        reader:
          preserveTouchPosition && layout.current
            ? { ...layout.current, view: saved }
            : undefined,
      };
    };
  }, [memory, pendingScroll, preserveTouchPosition, ops]);
  const [pageSizes, setPageSizes] = useState<Record<string, PageSize>>(
    () =>
      (memory?.current?.resetKey === resetKey && memory.current.pageSizes) ||
      {},
  );
  const [measuredPages, setMeasuredPages] = useState<Record<string, true>>({});
  const measuredRef = useRef(measuredPages);
  measuredRef.current = measuredPages;
  const focuser = useRef<PageFocuser | null>(null);
  // `pending`: shown at the size it was laid out at before it measured.
  const [focus, setFocus] = useState<{
    id: string;
    measureKey: string;
    view: CanvasView;
    pending: boolean;
  } | null>(null);
  const { update } = view;
  const [linked, setLinked] = useState<string | null>(null);
  const focusPage = useCallback(
    (id: string) => {
      const next = focuser.current?.(id);
      if (!next) return;
      update(() => next.view);
      setFocus({
        id,
        measureKey: next.measureKeys
          ? measuredCount(next.measureKeys, measuredRef.current)
          : next.measureKey,
        view: next.view,
        pending: !next.measured,
      });
    },
    [update],
  );
  const focusSection = useCallback(
    (name: string) => focusPage(sectionFocusId(name)),
    [focusPage],
  );
  // The second showing is decided against the view as it stands when it is
  // applied: a touch pan not yet taken in, or a pan queued meanwhile, is the
  // person moving on, and stands. A scroll that only echoes the view (the
  // canvas set it) draws the same view, so it is no pan.
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const refocusPage = useCallback(
    (id: string) => {
      const shown = focusRef.current;
      const next = focuser.current?.(id);
      if (!next || shown?.id !== id) return;
      update((current) =>
        sameView(current, shown.view) ? next.view : current,
      );
      // Likewise the focus: another page shown meanwhile keeps its own.
      setFocus((current) =>
        current === shown
          ? {
              id,
              measureKey: next.measureKeys
                ? measuredCount(next.measureKeys, measuredRef.current)
                : next.measureKey,
              view: next.view,
              // A section is shown again as each page measures.
              pending: next.measureKeys !== undefined && !next.measured,
            }
          : current,
      );
    },
    [update],
  );
  const reader = useMemo(
    () =>
      preserveTouchPosition
        ? {
            layout: lastLayout,
            restore(from: CanvasView, to: CanvasView, ids: string[]) {
              // A newer explicit command wins. Moving an already focused page
              // keeps its pending measurement without requesting a new focus.
              update((current) => (sameView(current, from) ? to : current));
              setFocus((current) =>
                current && sameView(current.view, from)
                  ? ids.includes(current.id)
                    ? { ...current, view: to }
                    : null
                  : current,
              );
            },
          }
        : undefined,
    [preserveTouchPosition, update],
  );
  const shownFocus = focus && sameView(view.view, focus.view) ? focus.id : null;
  const onSection = shownFocus !== null && isSectionFocus(shownFocus);
  const focused = onSection ? null : shownFocus;
  const focusedSection = onSection
    ? shownFocus.slice(shownFocus.indexOf("\n", SECTION_FOCUS.length) + 1)
    : null;
  const focusedSectionId = onSection ? shownFocus : null;
  // The page shown before it measured is shown again from its measured box,
  // once (the canvas does, once it has laid that box out); a pan, a zoom,
  // Fit or another page shown first (no longer `focused`) drops that.
  // Measured under the key it has now, as the canvas lays it out (#11392):
  // a viewport declared, changed or cleared while it was waiting to measure
  // is a new key, measured when its new frame says its size.
  const target = focus ? (focuser.current?.(focus.id) ?? null) : null;
  const measureKey = focus ? (target?.measureKey ?? focus.measureKey) : null;
  const refocus =
    focus?.pending &&
    shownFocus === focus.id &&
    (target?.measureKeys
      ? measuredCount(target.measureKeys, measuredPages) !== focus.measureKey
      : measureKey !== null && measuredPages[measureKey])
      ? focus.id
      : null;
  // The view leaving the one the page was shown at drops that for good: a
  // view that later comes back never shows the page again by itself.
  useEffect(() => {
    if (focus?.pending && shownFocus !== focus.id)
      setFocus((current) =>
        current === focus ? { ...current, pending: false } : current,
      );
  }, [focus, shownFocus]);
  return useMemo(
    () => ({
      ...view,
      reader,
      rememberView: (last: CanvasView) => {
        viewForMemory.current.view = last;
      },
      pageSizes,
      setPageSizes,
      measuredPages,
      setMeasuredPages,
      focusPage,
      focusSection,
      focused,
      focusedSection,
      focusedSectionId,
      refocus,
      refocusPage,
      focuser,
      linked,
      setLinked,
    }),
    [
      view,
      reader,
      pageSizes,
      measuredPages,
      focusPage,
      focusSection,
      refocusPage,
      focused,
      focusedSection,
      focusedSectionId,
      refocus,
      linked,
    ],
  );
}

/**
 * The canvas's transform nudge and its settling (see PlanCanvas): once the
 * view (`viewKey`) has been still for 150 ms, or on `request` (a page's
 * first size), the scale is drawn a hair off (`nudge`) for two frames, then
 * the view is `settled`. Requests are counted, not flagged (#11454): one
 * that lands in the same render as the previous nudge's end would leave a
 * flag unchanged, its frames never scheduled again, and the canvas stuck
 * mid-nudge, never settled.
 *
 * While `frozen` (a pinch is drawing the transform itself, #11912) the scale
 * is never drawn off and the view is not settled; the nudge runs once after.
 */
export function useTransformNudge(
  viewKey: string,
  frozen = false,
): {
  nudge: boolean;
  settled: boolean;
  request: () => void;
} {
  const [asked, setAsked] = useState(0);
  const [done, setDone] = useState(0);
  const [settled, setSettled] = useState(false);
  const request = useCallback(() => {
    setSettled(false);
    setAsked((count) => count + 1);
  }, []);
  useEffect(() => {
    setSettled(false);
    if (frozen) return;
    const timer = setTimeout(() => setAsked((count) => count + 1), 150);
    return () => clearTimeout(timer);
  }, [viewKey, frozen]);
  useEffect(() => {
    // A request made while frozen waits here, and runs when that ends.
    if (asked === 0 || frozen) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        setDone(asked);
        setSettled(true);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [asked, frozen]);
  // Settled only once the last request's nudge has run, never between.
  return {
    nudge: !frozen && asked !== done,
    settled: !frozen && settled && asked === done,
    request,
  };
}

/** Whether `element` is inside a hidden view (#11454), where Space is not
 *  the canvas's: one kept mounted behind another (the Plans view behind the
 *  thread, the Overview behind Technical), or hidden by a class (Home over
 *  the thread), where the engine can say. */
function inHiddenView(element: Element): boolean {
  if (element.closest("[hidden]") !== null) return true;
  return (
    typeof element.checkVisibility === "function" && !element.checkVisibility()
  );
}

/**
 * What the canvas has seen of one frame's wheels (#14205): whether the
 * frame's bridge has forwarded one, and the wheels it took from the frame
 * itself that the bridge may yet forward.
 */
interface FrameWheels {
  forwarded: boolean;
  taken: { deltaX: number; deltaY: number; zoom: boolean; at: number }[];
}

interface WheelOrigin {
  start: ReturnType<typeof resolveView>;
  now: ReturnType<typeof resolveView>;
}

const frameWheels = new WeakMap<HTMLIFrameElement, FrameWheels>();

const wheelsOf = (frame: HTMLIFrameElement): FrameWheels => {
  let wheels = frameWheels.get(frame);
  if (!wheels) {
    wheels = { forwarded: false, taken: [] };
    frameWheels.set(frame, wheels);
  }
  return wheels;
};

/** The most wheels held back, for a bridge to say again, per frame. */
const MAX_TAKEN_WHEELS = 8;
/**
 * How long a wheel the canvas took from a frame can wait for its bridge's
 * message (ms): the two arrive within a task or two of each other. A taken
 * wheel older than this was never a bridge's, so it cannot swallow a later
 * wheel that happens to have the same delta.
 */
const FRAME_WHEEL_ECHO_MS = 1_000;

/**
 * A wheel over a page's frame that is not the canvas's. WebKit also hands a
 * wheel the page did not use to this document, at the frame. A frame whose
 * bridge has forwarded a wheel owns its wheels: the bridge forwards each, so
 * this one would be a second. A frame whose bridge has not (the page defeats
 * it, a nested frame it cannot reach, a page that has no bridge) forwards
 * nothing, so the canvas takes what is handed up. The first wheel from a
 * frame can arrive here before its bridge's message does, so the canvas
 * remembers what it took and drops the message that says the same.
 */
function frameOwnsWheel(event: WheelEvent, zoom: boolean): boolean {
  if (!(event.target instanceof HTMLIFrameElement)) return false;
  const wheels = wheelsOf(event.target);
  if (wheels.forwarded) return true;
  wheels.taken.push({
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    zoom,
    at: performance.now(),
  });
  if (wheels.taken.length > MAX_TAKEN_WHEELS) wheels.taken.shift();
  return false;
}

/**
 * Whether a wheel its bridge forwarded is still to be applied: false when it
 * is one the canvas already took from the frame (see `frameOwnsWheel`). Either
 * way the frame's bridge is known to forward from now on.
 */
function acceptForwardedWheel(
  frame: HTMLIFrameElement,
  wheel: { deltaX: number; deltaY: number; zoom: boolean },
): boolean {
  const wheels = wheelsOf(frame);
  wheels.forwarded = true;
  // Each message accounts for one wheel taken: a burst taken before the first
  // message is paid off one message at a time, and the rest wait.
  const now = performance.now();
  wheels.taken = wheels.taken.filter(
    (seen) => now - seen.at < FRAME_WHEEL_ECHO_MS,
  );
  const match = wheels.taken.findIndex(
    (seen) =>
      seen.zoom === wheel.zoom &&
      Math.abs(seen.deltaX - wheel.deltaX) < 1 &&
      Math.abs(seen.deltaY - wheel.deltaY) < 1,
  );
  if (match === -1) return true;
  wheels.taken.splice(match, 1);
  return false;
}

/**
 * The plan's pages on a pannable, zoomable canvas (#10088) on a dotted
 * ground: each at its placement, or after the previous one in a row
 * (#10110). Each page's frame is as tall as its page, which says so
 * through the bridge (`planBridge.ts`); a page that never does keeps its
 * frame the canvas's height and scrolls inside it, as before.
 *
 * Wheel and two-finger scroll pan, over a page too (its bridge forwards
 * them); ⌘/Ctrl + wheel and pinch zoom around the pointer. Dragging the
 * empty canvas pans it, and so does Space + drag anywhere. A double-click on
 * the empty canvas toggles Fit and 100%. Clicks and keys inside a page are
 * the page's own.
 *
 * On a touch screen (a coarse pointer) the canvas scrolls natively instead
 * (#10356): a swipe anywhere, over a page too, pans it with the OS's
 * momentum, and it scrolls sideways only when the zoomed pages are wider
 * than it. Zoom and Fit keep their place by setting the scroll. There a
 * page's frame is at most `touchMaxHeight` tall, and a taller page scrolls
 * inside it (#11220). Two fingers pinch (#11912), on the canvas or on one
 * page (its bridge forwards them): see `usePanZoomInput`. While they are
 * down the canvas's state holds still, so the pages' fill height, the mount
 * window and the transform nudge do too.
 *
 * Only the pages within one viewport of the view keep their frames mounted
 * (#11220); the others draw a placeholder at their last size, so the
 * layout and the scroll never move, and start their frames again when they
 * come back near the view. On a touch screen those frames also share a
 * memory budget, `touchLiveBudget` device px of frame (#22966; see
 * `liveFrames`): the page in view first, then the nearest, and a page that
 * was live stays so within one more viewport while the budget allows.
 * Below 50% the budget is `touchLowZoomBudget`, and each page's frame is
 * clipped to a share of it (#23116, #25260, `touchFrameHeight`), so the
 * page in view and its neighbour, or a tapped page, are live together; a
 * taller page scrolls inside. A page near the view that is not live draws a
 * placeholder titled "Tap to load": a tap on it (or Enter or Space) loads it
 * live in place at the same zoom, first in the budget (`liveFrames`'s
 * `pinned`), and the farthest others unload until the total fits. Below 50%
 * new frames start one at a time, once the canvas has been still for
 * `touchLoadSettleMs` (`gateFrames`; a tapped page does not wait for that);
 * a page waiting its turn shows its title and "Loading…".
 *
 * A canvas kept mounted in a hidden view (#11454) measures 0×0; it keeps
 * its last size then, so its pages are not laid out again at the least
 * width and the view is unchanged when it shows again. Hidden, it takes no
 * Space.
 *
 * With `onMovePage` (Edit mode on a host that records moves, #22281), each
 * page's label is a drag handle (⠿): dragging it moves the page, zoom
 * accounted for, over a dashed outline of where it was, and a pointer near
 * the canvas's edge pans it. On a touch screen a finger rests on the label
 * for `planPagePressMs()` first; a swipe sooner pans. The drop settles at the
 * nearest free spot at or below it (`movePage`) and shows there at once; the
 * host records it, and a move it could not record goes back.
 */
export function PlanCanvas({
  pages: givenPages,
  scratchpad: givenScratchpad = null,
  view: heldView,
  fallbackMs = 2_000,
  stillLoadingMs,
  touchMaxHeight = PLAN_PAGE_TOUCH_MAX_HEIGHT,
  touchLiveBudget = PLAN_TOUCH_LIVE_BUDGET,
  touchLowZoomBudget = PLAN_TOUCH_LOW_ZOOM_BUDGET,
  touchLoadSettleMs,
  wheelLatchMs = PLAN_WHEEL_LATCH_MS,
  coarsePointer,
  onPageInView,
  onPagesInView,
  onHtmlWanted,
  onMovePage,
  linkedPageId,
  onPressPage,
  desktopLivePool = PLAN_DESKTOP_LIVE_POOL,
}: {
  pages: PlanCanvasPage[];
  /** #31179: drafts drawn as their own band below `pages`; absent or with
   *  no pages, the canvas is the published pages alone, as before. */
  scratchpad?: PlanCanvasScratchpad | null;
  /** Held above, so the zoom outlives this canvas; its own otherwise. */
  view?: PlanCanvasController;
  /** How long a page has to report its size before it scrolls inside. */
  fallbackMs?: number;
  /** How long a frame loads before its box says "Still loading this page…"
   *  with Try again (#19694); absent, `planStillLoadingMs()`. */
  stillLoadingMs?: number;
  /** The tallest a page's frame grows on a touch screen. */
  touchMaxHeight?: number;
  /** How much page frame, in device px, a touch screen keeps live at once
   *  (#22966): `PLAN_TOUCH_LIVE_BUDGET`. */
  touchLiveBudget?: number;
  /** The same below 50% (#23116): `PLAN_TOUCH_LOW_ZOOM_BUDGET`. */
  touchLowZoomBudget?: number;
  /** Below 50% on a touch screen, how long the canvas is still before it
   *  starts a new frame (#23116); absent, `planTouchLoadSettleMs()`. */
  touchLoadSettleMs?: number;
  /** How long after a wheel pans the canvas its pages' frames take no wheel
   *  (#15779): the bridge's gesture latch, `PLAN_WHEEL_LATCH_MS`. */
  wheelLatchMs?: number;
  /** Draw as on a touch screen (true) or not (false) whatever the pointer
   *  says; absent, the `(pointer: coarse)` media query. For a story, whose
   *  capture has no touch. */
  coarsePointer?: boolean;
  /** The page with the most of it in view (its `id`, else its key), or null
   *  when none is, whenever that changes once the canvas is laid out. */
  onPageInView?: (id: string | null) => void;
  /** #31248: every page any of whose box is in view (their `id`, else their
   *  key), in page order, whenever that set changes once the canvas is laid
   *  out. A host that lets page HTML go keeps these. */
  onPagesInView?: (ids: string[]) => void;
  /** #33479: on a touch screen, the pages with a `picture` whose HTML the
   *  canvas needs now, the ones in use first, then the nearest the view: a
   *  page the person uses or has changed, the page in view at 50% and above,
   *  and one near the view whose picture is not sharp enough or cannot be
   *  used. Every other such page can be given
   *  as `loading`, its HTML never read, or let go (`holdPlanPageHtml`). Called
   *  once the canvas is laid out and whenever the list changes, but not while
   *  the canvas moves. Never called with a mouse. */
  onHtmlWanted?: (ids: string[]) => void;
  /** #22281: records a page's move (its `id`, else its key); resolves true
   *  once recorded, false to put it back. Absent, no page is dragged. */
  onMovePage?: (id: string, move: PlanCanvasMove) => Promise<boolean>;
  /** #25494: the page to mark as linked (a ring and a Linked chip); absent,
   *  the controller's `linked`. */
  linkedPageId?: string | null;
  /** #25494: a page was clicked or tapped (its `id`, else its key): its
   *  frame, inside it too, or its label; null for the empty canvas. A pan,
   *  a scroll or a pinch is none. Any other page than the linked one clears
   *  the controller's mark first. */
  onPressPage?: (id: string | null) => void;
  /** #30016: how many pages with `html` hold a live frame at once with a
   *  mouse or trackpad (`PLAN_DESKTOP_LIVE_POOL`), beyond the pinned ones;
   *  the rest are twins. */
  desktopLivePool?: number;
}) {
  // #36159: a page that declares no viewport but says on its root which screen
  // it was drawn for is laid out as if it declared that one. Kept by page, as
  // a host may give the page without its HTML again (#33479).
  const screens = useRef(new Map<string, PageViewport | null>()).current;
  const finalPages = useMemo(
    () => withScreens(givenPages, screens),
    [givenPages, screens],
  );
  const scratchpad = useMemo(
    () =>
      givenScratchpad && {
        ...givenScratchpad,
        pages: withScreens(givenScratchpad.pages, screens),
      },
    [givenScratchpad, screens],
  );
  useEffect(() => {
    const drawn = givenPages.length + (givenScratchpad?.pages.length ?? 0);
    if (screens.size <= drawn) return;
    const keys = new Set(
      [...givenPages, ...(givenScratchpad?.pages ?? [])].map(({ key }) => key),
    );
    for (const key of screens.keys()) if (!keys.has(key)) screens.delete(key);
  }, [givenPages, givenScratchpad, screens]);
  // #31179: the pages drawn: the published pages, then, while the Scratchpad
  // is open, its drafts. Everything indexed by page below covers both; only
  // the published pages are ever moved.
  const finalCount = finalPages.length;
  const scratchpadPages =
    scratchpad && scratchpad.pages.length > 0 ? scratchpad.pages : null;
  const scratchpadOpen = scratchpadPages !== null && scratchpad!.open;
  const pages = scratchpadOpen
    ? [...finalPages, ...scratchpadPages!]
    : finalPages;
  // A held view writes the host's memory (#30849); the canvas's own only
  // when it is the one drawn.
  const ownView = usePlanCanvasView("", heldView === undefined);
  canvasRenders += 1;
  const controller = heldView ?? ownView;
  // #30849: hidden by its host, the canvas mounts no live frame.
  const active = useContext(PlanCanvasActiveContext);
  // #31247: the twins' caches are let go when the last canvas unmounts.
  useEffect(() => retainTwinCaches(), []);
  const reportHeld = useContext(PlanCanvasHoldContext);
  const holdToken = useRef({}).current;
  const holdsEdit = pages.some((page) => page.pinnedLive === true);
  useEffect(() => {
    if (!reportHeld) return;
    reportHeld(holdToken, holdsEdit);
    return () => reportHeld(holdToken, false);
  }, [reportHeld, holdToken, holdsEdit]);
  // #30849: each page's HTML key (`planHtmlKey`) for this render, from the
  // last committed render's when the text is the same string: a multi-MB
  // page is hashed once, not on every render. Only the texts the last render
  // drew are held, and none once the canvas goes.
  const htmlKeys = useRef(new Map<string, string>());
  const renderHtmlKeys = new Map<string, string>();
  const keyOfHtml = (html: string): string => {
    let key = renderHtmlKeys.get(html) ?? htmlKeys.current.get(html);
    if (key === undefined) key = planHtmlKey(html);
    renderHtmlKeys.set(html, key);
    return key;
  };
  useLayoutEffect(() => {
    htmlKeys.current = renderHtmlKeys;
  });
  useEffect(
    () => () => {
      htmlKeys.current = new Map();
    },
    [],
  );
  const { metrics, setMetrics, update } = controller;
  const linked =
    linkedPageId !== undefined ? linkedPageId : (controller.linked ?? null);
  // #25494: a click on another page, or on the empty canvas, ends the mark;
  // it never moves to the page clicked.
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const setLinkedRef = useRef(controller.setLinked);
  setLinkedRef.current = controller.setLinked;
  const onPressPageRef = useRef(onPressPage);
  onPressPageRef.current = onPressPage;
  // #30016: the pages the person used, newest first: a page clicked or
  // tapped in the last ten seconds is never let go for nearness alone.
  const [recent, setRecent] = useState<{ id: string; at: number }[]>([]);
  // #33435: the pages whose live frame holds what the person typed or changed,
  // the last used first. Letting such a frame go would lose it.
  const [changedPages, setChangedPages] = useState<string[]>([]);
  const onFrameChanged = useCallback(
    (id: string, changed: boolean) =>
      setChangedPages((current) => {
        if (changed && current[0] === id) return current;
        const rest = current.filter((entry) => entry !== id);
        if (changed) return [id, ...rest];
        return rest.length === current.length ? current : rest;
      }),
    [],
  );
  // One automatic frame on touch. The live frame owns eligibility, so
  // using or replacing it invalidates even a still-pending DOM capture.
  const unusedFrame = useRef<string | null>(null);
  const [deferredPage, setDeferredPage] = useState<string | null>(null);
  /** The page last tapped or reached for, or whose label was. */
  const usedId = useRef<string | null>(null);
  const noteUse = useCallback((id: string) => {
    usedId.current = id;
    unusedFrame.current = null;
    setDeferredPage(null);
    const at = Date.now();
    setRecent((current) =>
      current[0]?.id === id && at - current[0].at < 50
        ? current
        : [{ id, at }, ...current.filter((entry) => entry.id !== id)].slice(
            0,
            12,
          ),
    );
    setChangedPages((current) => {
      const index = current.indexOf(id);
      return index <= 0
        ? current
        : [current[index]!, ...current.filter((_, each) => each !== index)];
    });
  }, []);
  // #30718: the last page pressed on a touch screen, so a tight-gap outside
  // toolbar on touch reveals only for the active/tapped page (never carpeting
  // miniature cards).
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [madeTap, setPendingTap] = useState<PendingTap | null>(null);
  /** The person moved on, to page `id` or off the pages: a tap that waits for
   *  another page to open (#33479) is not made there any more; a mouse's click
   *  only for a moment (#33435). */
  const moveOn = useCallback(
    (id: string | null = null) =>
      setPendingTap((current) => {
        if (!current?.opens || current.id === id) return current;
        const { opens } = current;
        if (!opens.mouse || Date.now() - current.at > PLAN_TAP_REPLAY_MS)
          return null;
        return opens.left
          ? current
          : { ...leftTap(current), before: current.before?.map(leftTap) };
      }),
    [],
  );
  /** The page whose copy was last tapped, and when. */
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  // `at`: when, for a press its page's frame says later. One from before the
  // last tap on another page counts for nothing: the person is there by now.
  const pressPage = useCallback(
    (id: string | null, at = Infinity) => {
      const last = lastTap.current;
      if (last && last.id !== id && at <= last.at) return;
      moveOn(id);
      if (linkedRef.current !== null && id !== linkedRef.current)
        setLinkedRef.current?.(null);
      setActivePageId(id);
      if (id !== null) noteUse(id);
      onPressPageRef.current?.(id);
    },
    [moveOn, noteUse],
  );
  // #30016: the page whose frame holds the focus (an input, a selection) is
  // never let go for nearness, however long ago it was clicked. It is read
  // from the document at render (`focusedFramePage`); this state only makes
  // a focus change render.
  const [, setFocusedFrame] = useState<string | null>(null);
  // A page framed with no bridge says nothing of its clicks; the window
  // losing focus to its frame does (#25494). A bridged frame says both, and
  // a second press on the same page changes nothing.
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  // #30016: the page whose bridged frame last said it gained the focus. It
  // holds it until the focus is seen to land elsewhere: another frame's page
  // says it gained it, or the canvas's own document takes it, or its frame
  // goes. A page's window losing the focus is not that: the person may have
  // gone to another app with their input still open in it.
  const [frameFocus, setFrameFocus] = useState<string | null>(null);
  // #33634: whether that focus is in a field that takes text, as the page
  // said (undefined: its bridge does not say).
  const frameTyping = useRef<{ id: string; typing?: boolean } | null>(null);
  const onFrameFocus = useCallback(
    (id: string, focused: boolean | null, typing?: boolean) => {
      if (focused === null) {
        // Still the last page used: only what it says of its fields is news.
        if (frameTyping.current?.id === id)
          frameTyping.current = { id, typing };
        return;
      }
      if (focused) {
        unusedFrame.current = null;
        frameTyping.current = { id, typing };
      } else if (frameTyping.current?.id === id) frameTyping.current = null;
      setFrameFocus((current) =>
        focused ? id : current === id ? null : current,
      );
    },
    [],
  );
  useEffect(() => {
    // Focus moving between frames: the document's focusin on the frame.
    const onFocusIn = (event: FocusEvent) => {
      // The focus is the canvas's own (a twin, a control): no frame has it.
      if (!(event.target instanceof HTMLIFrameElement)) setFrameFocus(null);
      if (event.target instanceof HTMLIFrameElement)
        setFocusedFrame(
          (event.target.closest<HTMLElement>(
            "[data-page-key], [data-frame-key]",
          )?.dataset.pageKey ?? null) as string | null,
        );
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => {
    let timer: number | null = null;
    const onBlur = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const active = document.activeElement;
        if (!(active instanceof HTMLIFrameElement)) return;
        const viewport = viewportRef.current;
        if (!viewport?.contains(active)) return;
        const holder = active.closest<HTMLElement>(
          "[data-page-key], [data-frame-key]",
        );
        const key = holder?.dataset.pageKey ?? holder?.dataset.frameKey;
        const page = pagesRef.current.find((each) => each.key === key);
        if (page) {
          pressPage(page.id ?? page.key);
          setFocusedFrame(page.id ?? page.key);
        }
      }, 0);
    };
    const onFocus = () => {
      // The window back in front with the focus still in a frame (an
      // alt-tab back to it) is not the canvas taking it.
      const active = document.activeElement;
      if (
        active instanceof HTMLIFrameElement &&
        viewportRef.current?.contains(active)
      )
        return;
      setFocusedFrame(null);
      setFrameFocus(null);
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [pressPage]);
  // Where the last press on the canvas went down: a click that ends far from
  // it was a drag (a pan), not a click on the empty canvas.
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const ownPendingScroll = useRef<{ left: number; top: number } | null>(null);
  const pendingScroll = controller.pendingScroll ?? ownPendingScroll;
  const drawn = resolveView(controller.view, metrics);
  const coarse = useCoarsePointer();
  const touch = coarsePointer ?? coarse;
  const reader = touch ? controller.reader : undefined;
  // Read as an external store, so a server-rendered canvas (which cannot know)
  // takes the class below once it hydrates.
  const webkit = useSyncExternalStore(neverChanges, isWebKit, () => false);
  // #33478: a page drawn from a picture is laid out at its size on screen, so
  // the pages' layer then has no scale of its own in any engine.
  const separatePages = touch && (webkit || pages.some((page) => page.picture));
  const flatPinch = useRef(0);
  // #30718: reserve right room in canvas metrics whenever any page has a side
  // toolbar so desktop Fit, scrollable touch canvases, and title-click focus
  // all leave room for the rightmost/focused page's outside toolbar (`fitScale`
  // and `pageBaseWidth` omit the reserve on narrow 390 px phones so single-
  // column overview Fit stays at 100%).
  const anyToolbar = pages.some((page) => Boolean(page.actions));
  const insetRight = anyToolbar ? toolbarRightReserve(touch) : 0;
  const insetRightRef = useRef(insetRight);
  insetRightRef.current = insetRight;
  // #30586: a twin fades in over its "Drawing…" placeholder, unless the
  // person asked for less motion.
  const reducedMotion = useReducedMotion();
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const insetRef = useRef<HTMLDivElement>(null);
  // #23116: on a touch screen the pages' frames are drawn in a layer of their
  // own beside the content, drawn at the same place and scale (`FrameLayer`).
  const frameLayerRef = useRef<HTMLDivElement | null>(null);
  const [frameLayer, setFrameLayer] = useState<HTMLDivElement | null>(null);
  const frameLayerCallback = useCallback((layer: HTMLDivElement | null) => {
    frameLayerRef.current = layer;
    setFrameLayer(layer);
  }, []);
  // #31247: and over it, frame-free, the toolbars of the pages whose frames
  // are in that layer (and a toolbar whose menu is open), so the frames'
  // layer itself paints nothing.
  const toolbarsLayerRef = useRef<HTMLDivElement | null>(null);
  const [toolbarsLayer, setToolbarsLayer] = useState<HTMLDivElement | null>(
    null,
  );
  const toolbarsLayerCallback = useCallback((layer: HTMLDivElement | null) => {
    toolbarsLayerRef.current = layer;
    setToolbarsLayer(layer);
  }, []);

  // Measured before paint, so the first frame is drawn at the right width.
  // Until then no page mounts its frame: none is yet known to be near.
  const [measured, setMeasured] = useState(false);
  // In a hidden view (#11454): measured 0×0, so no page falls back (to the
  // canvas's height) until it shows and can say its size.
  const [viewHidden, setViewHidden] = useState(false);
  const measureRef = useRef<() => void>(() => {});
  // #30320: this frame's measures so far, and the frame that forgets them.
  const seenRef = useRef<CanvasMetrics[]>([]);
  const seenFrame = useRef<number | null>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    // The frames' layer always has the full unscaled layout, even when
    // the pages are scaled separately and their parent has no size.
    const content = separatePages ? frameLayerRef.current : contentRef.current;
    if (!viewport || !content) return;
    setMeasured(true);
    const measure = () => {
      // Hidden (#11454): not a size to lay the pages out at.
      if (
        reader
          ? !viewport.clientWidth || !viewport.clientHeight
          : !viewport.clientWidth && !viewport.clientHeight
      ) {
        setViewHidden(true);
        return;
      }
      setViewHidden(false);
      const next = {
        viewWidth: viewport.clientWidth,
        viewHeight: viewport.clientHeight,
        contentWidth: content.offsetWidth,
        contentHeight: content.offsetHeight,
        insetBottom: insetRef.current?.offsetHeight ?? 0,
        insetRight: insetRightRef.current,
      };
      // #30320: a size that only flips back to the one before the last, in
      // the same frame, is the canvas measuring its own layout (a scrollbar
      // coming and going, say), not a resize: it keeps the last, so it
      // settles there rather than looping until React gives up. The next
      // frame forgets them, so a resize then is taken. With no frames to
      // forget them by, nothing is kept.
      if (typeof requestAnimationFrame !== "undefined") {
        const seen = seenRef.current;
        if (measureFlipsBack(seen, next)) return;
        seenRef.current = [...seen.slice(-1), next];
        seenFrame.current ??= requestAnimationFrame(() => {
          seenFrame.current = null;
          seenRef.current = [];
        });
      }
      setMetrics(next);
    };
    measureRef.current = measure;
    measure();
    const forget = () => {
      if (seenFrame.current !== null) cancelAnimationFrame(seenFrame.current);
      seenFrame.current = null;
      seenRef.current = [];
    };
    if (typeof ResizeObserver === "undefined") return forget;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    if (insetRef.current) observer.observe(insetRef.current);
    return () => {
      observer.disconnect();
      forget();
    };
  }, [reader, setMetrics, separatePages]);

  // Wheel, pinch, drag, Space + drag and double-click, over the canvas
  // itself; over a page, its bridge sends the wheel and the pinch (`wheel`,
  // `gesture`). While Space is held, a sheet over the pages takes the pointer
  // from them.
  // While a wheel is panning the canvas (#15779), its pages' frames take no
  // wheel (`data-wheeling` on the viewport), for as long as the bridge's
  // gesture latch: a scroll area sliding under the pointer must not start
  // scrolling in the middle of the gesture. The wheel then lands on the
  // canvas, which pans it, and a pinch there zooms as it does anywhere.
  const wheelOrigin = useRef<WheelOrigin | null>(null);
  const layerView = useRef(drawn);
  const wheelingTimer = useRef<number | null>(null);
  // #30016: while a pan, a wheel or a pinch moves the canvas, the live pool
  // holds still: no frame starts or is let go until it has settled for
  // `PLAN_POOL_SETTLE_MS`, however many designs pass under the pointer.
  const [gesturing, setGesturing] = useState(false);
  const gestureTimer = useRef<number | null>(null);
  // Commits the held motion as the gesture settles (set below).
  const settleMotionRef = useRef<() => void>(() => {});
  // #30096: each gesture that moves the canvas ends a page's proxy field.
  const [gestureBus] = useState<PlanGestureBus>(() => new EventTarget());
  const sayGesture = useCallback(
    () => gestureBus.dispatchEvent(new Event("gesture")),
    [gestureBus],
  );
  // #30711: hover-intent debounce timer for desktop pointer moves; cancelled
  // on unmount, gesture start, or an explicit tap.
  const hoverTimer = useRef<number | null>(null);
  const cancelHover = useCallback(() => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }, []);
  useEffect(() => cancelHover, [cancelHover]);
  // The page the mouse was last moved over, until it leaves the canvas or the
  // canvas moves under it. A ref: it is read when the canvas next draws.
  const pointedKey = useRef<string | null>(null);
  // The canvas moved since the pointer last did (#33435).
  const slid = useRef(false);
  const pointerUnheard = useRef(false);
  const markGesture = useCallback(() => {
    cancelHover();
    slid.current = true;
    pointedKey.current = null;
    sayGesture();
    setGesturing(true);
    if (gestureTimer.current !== null)
      window.clearTimeout(gestureTimer.current);
    gestureTimer.current = window.setTimeout(() => {
      gestureTimer.current = null;
      settleMotionRef.current();
      setGesturing(false);
    }, PLAN_POOL_SETTLE_MS);
  }, [cancelHover, sayGesture]);
  const markGestureRef = useRef(markGesture);
  markGestureRef.current = markGesture;
  useEffect(
    () => () => {
      if (gestureTimer.current !== null)
        window.clearTimeout(gestureTimer.current);
    },
    [],
  );
  const markWheeling = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    wheelOrigin.current ??= {
      start: layerView.current,
      now: layerView.current,
    };
    viewport.setAttribute("data-wheeling", "true");
    if (wheelingTimer.current !== null)
      window.clearTimeout(wheelingTimer.current);
    wheelingTimer.current = window.setTimeout(() => {
      wheelingTimer.current = null;
      wheelOrigin.current = null;
      viewportRef.current?.removeAttribute("data-wheeling");
    }, wheelLatchMs);
  }, [wheelLatchMs]);
  useEffect(
    () => () => {
      if (wheelingTimer.current !== null)
        window.clearTimeout(wheelingTimer.current);
    },
    [],
  );
  // #22281: a page dragged by its label (see below). Here so a wheel zoom
  // while one is carried commits each step (#30796): the drag reads the view.
  const [pageDrag, setPageDrag] = useState<{
    index: number;
    from: { x: number; y: number };
    at: { x: number; y: number };
  } | null>(null);
  // #30796: what the view committed now shows (content px), for a zoom drawn
  // ahead of it to tell when it shows more than the canvas rendered for.
  const committedVisible = useRef<CanvasRect | null>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  // What the sizer's ground was last rendered with: a pinch draws it by hand
  // and puts this back when it ends.
  const groundRef = useRef({ size: "", position: "" });
  const {
    wheel,
    gesture,
    pinch,
    pinching,
    zooming,
    panning,
    commitMotion,
    viewportPoint,
    spaceHeld,
    dragging,
    onPointerDown,
    onPointerMove,
    endDrag,
    onDoubleClick,
  } = usePanZoomInput({
    viewportRef,
    ops: PLAN_OPS,
    update,
    scale: drawn.scale,
    touch,
    ownsWheel: (event, zoom) => {
      // #30658: a page's state strip scrolls its own pills.
      if (kitStripWheels.has(event) || kitStripTakesWheel(event, zoom) !== null)
        return true;
      const owned = frameOwnsWheel(event, zoom);
      if (!owned && !zoom && !touch) markWheeling();
      if (!owned) markGestureRef.current();
      return owned;
    },
    // Hidden behind another view, Space is the page's in front.
    spaceActive: () =>
      viewportRef.current !== null && !inHiddenView(viewportRef.current),
    contentRef,
    metrics,
    // The frames' layer and the dotted ground follow the pages through a
    // pinch.
    onPinchDraw: (view, scroll) => {
      if (view) {
        const transform = contentRef.current?.style.transform ?? "";
        for (const layer of [frameLayerRef.current, toolbarsLayerRef.current])
          if (layer) layer.style.transform = transform;
        // #33478: with pictures the pages stay laid out at the zoom the pinch
        // began at, so only the change since is drawn.
        const from = flatPinch.current;
        if (contentRef.current && from > 0)
          contentRef.current.style.transform = `${transform.slice(0, transform.lastIndexOf("scale("))}scale(${view.scale / from})`;
      }
      const sizer = sizerRef.current;
      if (!sizer) return;
      const size = view ? Math.max(8, 16 * view.scale) : 0;
      sizer.style.backgroundSize = view
        ? `${size}px ${size}px`
        : groundRef.current.size;
      sizer.style.backgroundPosition = view
        ? `${view.x + scroll.left}px ${view.y + scroll.top}px`
        : groundRef.current.position;
    },
    // #30796: off a touch screen a wheel or gesture zoom is drawn by the
    // content's transform once a frame and committed when it settles, so a
    // zoom step never renders every page and toolbar. A carried page reads
    // the view, so each step commits while one is. The controller's own
    // updates (a page's refocus, a moved origin) commit it first.
    view: pageDrag ? undefined : controller.view,
    heldZoom: controller.heldZoom,
    holdPan: active && !pageDrag,
    onUnmountView: controller.rememberView,
    // The dotted ground follows it.
    onZoomDraw: (drawn) => {
      const viewport = viewportRef.current;
      if (!viewport || !drawn) return;
      layerView.current = drawn;
      if (wheelOrigin.current) wheelOrigin.current.now = drawn;
      const size = Math.max(8, 16 * drawn.scale);
      viewport.style.backgroundSize = `${size}px ${size}px`;
      viewport.style.backgroundPosition = `${drawn.x}px ${drawn.y}px`;
    },
    // The pages near the view mount (`twinWindow`, `mountWindow`): one
    // viewport past it on every side. A zoom that shows past that is
    // committed, so no page on screen is left unmounted.
    zoomOutgrows: (drawn, kind) => {
      const was = committedVisible.current;
      if (!was) return false;
      const now = visibleContent(drawn, drawn.scale, metrics);
      return (
        // A host decides whether a publish resets the view from the
        // leading page. Report a change even inside the mounted window.
        (kind === "pan" &&
          onPageInView !== undefined &&
          pageInView(boxes, now) !== inViewIndex) ||
        now.x < was.x - was.width ||
        now.y < was.y - was.height ||
        now.x + now.width > was.x + 2 * was.width ||
        now.y + now.height > was.y + 2 * was.height
      );
    },
  });
  // #30096, #30711: a pinch or a drag moving the canvas ends a proxy field
  // and cancels any pending hover-intent promotion.
  useEffect(() => {
    if (pinching || dragging) sayGesture();
  }, [pinching, dragging, sayGesture]);

  useLayoutEffect(() => {
    if (!panning && !zooming) layerView.current = drawn;
  });

  // #33435: a move no wheel made (WebKit's pinch, a zoom button or key, a
  // page shown from a menu) slides the pages under a still pointer too. The
  // start of a gesture ends the pointer's rest, and so does a change at once
  // (a zoom button); a gesture's end does not, as the pointer may have moved
  // since.
  const moving = gesturing || dragging || pinching || zooming || panning;
  // A page carried to the canvas's edge pans the canvas under it too.
  const carried = !touch && pageDrag !== null;
  // In the commit that draws it: later, it could end the rest of a pointer that
  // has moved onto a page since, and nothing would start that again. A change
  // nobody asked for (Fit making room for a page that grew) ends none.
  const lastView = useRef(drawn);
  const lastAsked = useRef(controller.view);
  const wasMoving = useRef(false);
  useLayoutEffect(() => {
    if (moving) cancelHover();
  }, [moving, cancelHover]);
  useLayoutEffect(() => {
    const settling = moving || wasMoving.current;
    wasMoving.current = moving;
    const asked = lastAsked.current !== controller.view;
    lastAsked.current = controller.view;
    const last = lastView.current;
    if (last.x === drawn.x && last.y === drawn.y && last.scale === drawn.scale)
      return;
    lastView.current = drawn;
    slid.current = true;
    pointedKey.current = null;
    if (!settling && asked) cancelHover();
  });

  // A wheel a page's bridge forwarded for the canvas. The canvas heard no
  // pointer move over that page's frame, so it does not know where it is now.
  const panWheel = useCallback(
    (input: Parameters<typeof wheel>[0]) => {
      pointerUnheard.current = true;
      if (!input.zoom && !touch) markWheeling();
      markGesture();
      wheel(input);
    },
    [wheel, markWheeling, touch, markGesture],
  );

  const baseWidth = pageBaseWidth(metrics);
  const laidOut = metrics.viewWidth > 0 && metrics.viewHeight > 0;
  const roomHeight = metrics.viewHeight - 2 * CANVAS_PAD - CANVAS_LABEL;
  // A page with no viewport that has not said its size fills the canvas's
  // height.
  const fillHeight = laidOut
    ? Math.max(240, roomHeight / drawn.scale)
    : CANVAS_DEFAULT_DESKTOP_HEIGHT;
  // The screen such a page's `vh` is read at (#36159): the canvas's own, at
  // 100% whatever the zoom, and never a sliver of one.
  const fillReference = laidOut
    ? Math.max(CANVAS_DEFAULT_DESKTOP_HEIGHT, Math.round(roomHeight))
    : CANVAS_DEFAULT_DESKTOP_HEIGHT;
  // Each page says the size it draws at; until it has, it is laid out at the
  // size it starts at. The sizes are held with the view when it is held, so
  // they outlive this canvas too.
  const [ownSizes, setOwnSizes] = useState<Record<string, PageSize>>({});
  const sizes = controller.pageSizes ?? ownSizes;
  const setSizes = controller.setPageSizes ?? setOwnSizes;
  // #11401: the pages that have measured themselves (reported their size,
  // or given up on it), held with the sizes when they are.
  const [ownMeasured, setOwnMeasured] = useState<Record<string, true>>({});
  const measuredPages = controller.measuredPages ?? ownMeasured;
  const setMeasuredPages = controller.setMeasuredPages ?? setOwnMeasured;
  const onMeasured = useCallback(
    (id: string) =>
      setMeasuredPages((current) =>
        current[id] ? current : { ...current, [id]: true },
      ),
    [setMeasuredPages],
  );
  const onSize = useCallback(
    (key: string, size: PageSize) => {
      setSizes((current) =>
        current[key]?.width === size.width &&
        current[key]?.height === size.height &&
        current[key]?.fits === size.fits
          ? current
          : { ...current, [key]: size },
      );
    },
    [setSizes],
  );
  // #23116: below 50% a touch screen spends the low-zoom budget, and each
  // page's frame is clipped to a share of it (#25260, `touchFrameHeight`,
  // a function of its width alone, so the layout never follows the live set).
  const lowZoom = touch && touchLowZoom(drawn.scale);
  const pixelRatio =
    typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const budget = lowZoom ? touchLowZoomBudget : touchLiveBudget;
  const frameHeightFor = (width: number) =>
    touchFrameHeight(width, {
      budget,
      maxHeight: touchMaxHeight,
      pixelRatio,
      lowZoom,
    });
  const startSize = (page: PlanCanvasPage) =>
    pageStartSize(page.viewport, baseWidth, fillHeight);
  // #33478: a touch canvas leaves the pages far from the view out of the
  // document: each costs WebKit about 0.4 MB however little of it is drawn.
  // This is the one place that says which canvases do; `leftOut` (below) says
  // which pages. What such a page has to come back with is in `pageMemory`.
  const leavesFarOut = touch;
  const scheme = useDarkScheme() ? "dark" : "light";
  const pageMemory = useRef(new Map<string, PageMemory>()).current;
  const memoryOf = (page: PlanCanvasPage) => {
    const key = pageSizeKey(page.key, page.viewport);
    let memory = pageMemory.get(key);
    if (!memory) {
      const known =
        sizes[pageSizeKey(page.id ?? page.key, page.viewport)] ?? null;
      memory = newPageMemory(
        known,
        page.viewport
          ? startSize(page).height
          : (known?.height ?? fillReference),
      );
      memory.referenceProvisional = !page.viewport && !known && !laidOut;
      pageMemory.set(key, memory);
    } else if (memory.referenceProvisional && laidOut) {
      memory.referenceProvisional = false;
      if (memory.state.kind === "measuring") memory.reference = fillReference;
    }
    return memory;
  };
  // A folded Scratchpad's drafts keep theirs (#33904).
  const remembered = scratchpadPages
    ? [...finalPages, ...scratchpadPages]
    : pages;
  useEffect(() => {
    if (pageMemory.size <= remembered.length) return;
    const keys = new Set(
      remembered.map((page) => pageSizeKey(page.key, page.viewport)),
    );
    for (const key of pageMemory.keys())
      if (!keys.has(key)) pageMemory.delete(key);
  });
  // #33479: text typed in a page's older HTML is let go once the new one is
  // read, or its host, whose page is its picture again, would be asked for
  // that HTML each time it lets it go.
  useEffect(() => {
    for (const page of pages) {
      if (!page.picture || !hasPageHtml(page.html)) continue;
      const memory = pageMemory.get(pageSizeKey(page.key, page.viewport));
      if (memory?.fields && !fieldsHeld(memory, page.html))
        memory.fields = null;
    }
  });
  const idOf = (page: PlanCanvasPage) => page.id ?? page.key;
  // What the pages' frames said last (#30016), by page.
  const [snapshots, setSnapshots] = useState<Record<string, TwinSnapshot>>({});
  const snapshotOf = (page: PlanCanvasPage): TwinSnapshot | null => {
    const snapshot = snapshots[page.key];
    return snapshot && snapshot.source === sourceOf(page) ? snapshot : null;
  };
  // Of a page drawn `width` wide: what a page's height follows from is read
  // here alone, in the document or out of it.
  const listedSizes = (page: PlanCanvasPage, width: number) =>
    touch && leavable(page)
      ? usablePictureSizes(page.picture, {
          contentSha: page.contentSha,
          width,
          scheme,
        })
      : [];
  /** The person changed it, or what they typed is kept for it (#33634), which
   *  outlives its DOM. That may be of this HTML until the HTML is read. */
  const changedByPerson = (page: PlanCanvasPage) => {
    const said = snapshotOf(page);
    // #33435: or where they scrolled it to.
    if (said?.changed === true || isScrolled(said?.place)) return true;
    const memory = pageMemory.get(pageSizeKey(page.key, page.viewport));
    return (
      !!memory?.fields &&
      (!hasPageHtml(page.html) || fieldsHeld(memory, page.html) !== null)
    );
  };
  /** Its picture is not what this device, or the person, sees there now. */
  const pictureBarred = (page: PlanCanvasPage, picture: PlanPagePicture) =>
    changedByPerson(page) || pictureRefused(picture.contentSha);
  /** The page's size as its picture lists it, drawn from it or not. */
  const listedSizeOf = (
    page: PlanCanvasPage,
    pictureSizes: readonly PlanPictureSize[],
  ): PageSize | null =>
    page.picture && !pictureBarred(page, page.picture)
      ? listedCssSize(pictureSizes)
      : null;
  const [picturesFailed, setPicturesFailed] = useState<Record<string, string>>(
    {},
  );
  const pictureFailed = (page: PlanCanvasPage) =>
    !!page.picture && picturesFailed[idOf(page)] === pictureKey(page.picture);
  // A page in the document says its size. One left out of it is laid out at
  // the size it will say when it is back, so nothing moves then.
  const sizeOf = (page: PlanCanvasPage): PageSize => {
    const memory = memoryOf(page);
    const said = sizes[pageSizeKey(page.id ?? page.key, page.viewport)];
    if (!leavesFarOut || memory.mounted || !leavable(page))
      return said ?? startSize(page);
    const shared = {
      viewport: page.viewport ?? null,
      baseWidth,
      fillHeight: startSize(page).height,
    };
    const { width } = drawnPageSize({ ...shared, memory });
    const pictureSizes = listedSizes(page, width);
    const css = listedSizeOf(page, pictureSizes);
    if (css)
      sizeFromPicture(memory, page, css, baseWidth, !pictureFailed(page));
    return drawnPageSize({
      ...shared,
      memory,
      maxHeight:
        hasPageHtml(page.html) || pictureSizes.length > 0
          ? touchMaxHeight
          : frameHeightFor((said ?? startSize(page)).width),
    });
  };
  // #22281: a page moved here is drawn where it was dropped while the host
  // records it, until the host's own placement for it changes (it took the
  // move, or something else placed it) or it says the move failed.
  const [moves, setMoves] = useState<
    Record<
      string,
      {
        placement: { x: number; y: number };
        base: { x: number; y: number } | null;
      }
    >
  >({});
  const placementOf = (page: PlanCanvasPage) => {
    const move = moves[page.id ?? page.key];
    return move && samePlacement(move.base, page.placement)
      ? move.placement
      : page.placement;
  };
  const layoutInput = pages.map((page) => ({
    ...sizeOf(page),
    placement: placementOf(page),
    hasToolbar: Boolean(page.actions),
    section: page.section,
  }));
  const layout = layoutCanvasAreas(
    layoutInput.slice(0, finalCount),
    scratchpadPages === null
      ? []
      : scratchpadOpen
        ? layoutInput.slice(finalCount)
        : scratchpadPages.map((page) => ({
            ...sizeOf(page),
            placement: page.placement,
            section: page.section,
          })),
    scratchpadOpen,
  );
  // The published pages alone, as `movePage` takes them (#22281): a move
  // never considers or pins a draft.
  const finalLayout = {
    ...layout,
    positions: layout.positions.slice(0, finalCount),
    ...(layout.sections && {
      sections: layout.sections.filter(({ pages }) => pages[0]! < finalCount),
    }),
  };
  // A move the host has since placed otherwise is dropped (drawn from the
  // host's placement already, above).
  const liveMoves = Object.fromEntries(
    Object.entries(moves).filter(([id, move]) => {
      const page = pages.find((each) => (each.id ?? each.key) === id);
      return page !== undefined && samePlacement(move.base, page.placement);
    }),
  );
  if (Object.keys(liveMoves).length !== Object.keys(moves).length)
    setMoves(liveMoves);
  // The content's size is the layout's: measured as soon as it changes,
  // before paint, not when the observer next reports. A view set just after
  // (a page shown again once it measures, #11401) then scrolls within the
  // content's real extents on a touch screen.
  // After a hidden publication the layout may already have its final size.
  // Measure on reveal too, before the observer's first visible frame.
  const readerActive = reader && active;
  useLayoutEffect(() => {
    measureRef.current();
  }, [layout.width, layout.height, insetRight, readerActive]);
  // #31179: the person unfolded the Scratchpad: once it is laid out open,
  // the view pans down (zooming out only as far as it must, never under
  // 25%) to show it. The content's new size is given here, before the canvas
  // has measured it, so the pan reaches the band.
  const revealAsked = useRef(false);
  const band = layout.scratchpad;
  useLayoutEffect(() => {
    if (!revealAsked.current || !band?.open) return;
    revealAsked.current = false;
    const width = layout.width;
    const height = layout.height;
    update((current, m) =>
      scratchpadRevealView(
        current,
        { ...m, contentWidth: width, contentHeight: height, insetRight },
        band,
        touch,
      ),
    );
    // Only on the band opening; what it reads is read as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band?.open]);
  // #31179: the person folded it: its header keeps its place on screen and
  // the view is held to the shorter content, so the canvas never shows
  // nothing (the reveal may have panned far below the Final pages).
  const foldFrom = useRef<number | null>(null);
  const scaleNow = useRef(drawn.scale);
  scaleNow.current = drawn.scale;
  useLayoutEffect(() => {
    const openTop = foldFrom.current;
    if (openTop === null || !band || band.open) return;
    foldFrom.current = null;
    const width = layout.width;
    const height = layout.height;
    update((current, m) =>
      scratchpadFoldView(
        current,
        { ...m, contentWidth: width, contentHeight: height, insetRight },
        openTop,
        band,
        touch,
      ),
    );
    // Only on the band folding; what it reads is read as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band?.open]);
  const toggleScratchpad = useCallback(
    (open: boolean) => {
      revealAsked.current = open;
      foldFrom.current =
        !open && band?.open
          ? scratchpadHeaderTop(band, scaleNow.current)
          : null;
      scratchpad?.onOpenChange(open);
    },
    [scratchpad, band],
  );
  const dots = Math.max(8, 16 * drawn.scale);

  // On touch the pan is native scroll (#10356). Default canvases keep
  // the raw offset when pages resize, including during a fling.
  // Use the same bounds for anchoring, the native sizer and the visible
  // window in this commit. The observer's metrics are one layout behind.
  const scrollMetrics =
    reader && laidOut
      ? {
          ...metrics,
          contentWidth: layout.width,
          contentHeight: layout.height,
          insetRight,
        }
      : metrics;
  const extents = scrollLayout(scrollMetrics, drawn.scale);

  // #11220: the pages near the view keep their frames. On a touch screen
  // the view takes in a scroll only once it is still, so until then the
  // window and the page in view follow the scroll itself, re-drawn only when
  // a page enters or leaves the window or the view. A scroll taken under an
  // earlier view is the view's now.
  const boxes = pages.map((page, index) => ({
    ...(layout.positions[index] ?? { x: 0, y: 0 }),
    ...sizeOf(page),
  }));
  const followOrigin = useRef(false);
  const previous = reader?.layout.current;
  const pending = pendingScroll.current;
  // Rank previews against the projected position even while hidden. Using
  // the old scroll with new boxes could discard the reusable preview before
  // reveal. Only a visible layout may commit that projection.
  const geometry: ReaderLayout | null =
    reader && laidOut && pages.length > 0
      ? {
          ids: pages.map((page) => page.id ?? page.key),
          boxes,
          metrics: scrollMetrics,
          view: pending
            ? readerViewAtScroll(
                controller.view,
                previous?.metrics ?? metrics,
                pending,
              )
            : controller.view,
        }
      : null;
  const reading = geometry !== null && active && !viewHidden;
  // A newly mounted or revealed scroller can report zero until restored.
  const wasReading = useRef(false);
  // A gesture, a move, Scratchpad navigation or a deferred focus already
  // owns this layout. Adopt its result instead of restoring over it.
  const nativePending = reader ? ownPendingScroll : pendingScroll;
  const reflow =
    previous &&
    geometry &&
    !pinching &&
    !pageDrag &&
    !followOrigin.current &&
    !revealAsked.current &&
    foldFrom.current === null &&
    !controller.refocus &&
    !holdsEdit
      ? readerViewAfterLayout(
          previous,
          geometry,
          reading && wasReading.current ? viewportRef.current : null,
          nativePending.current,
          pending,
        )
      : null;
  const restored = reflow?.view;
  const queued = reflow?.queued;

  // A scrollTo during a fling would cancel it. Until native scrolling
  // settles, shift the layers by the reflow and give the controller the
  // equivalent scroll in the new layout. Its next command (including the
  // normal settle) consumes that offset and removes the shift before paint.
  const swiping = useRef(false);
  const native = queued ?? nativePending.current;
  const coast =
    reading &&
    (queued || (swiping.current && pending)) &&
    native &&
    !restored?.fit;
  const logical = restored
    ? scrollForView(resolveView(restored, scrollMetrics), scrollMetrics)
    : pending;
  const shiftX = coast && logical ? native.left - logical.left : 0;
  const shiftY = coast && logical ? native.top - logical.top : 0;
  const correction = reading && !coast ? restored : null;
  // Remember every committed layout, even a reorder with identical bounds.
  useLayoutEffect(() => {
    wasReading.current = reading;
    if (!reader) return;
    if (!pendingScroll.current) {
      nativePending.current = null;
      swiping.current = false;
    }
    const viewport = viewportRef.current;
    if (
      !reading ||
      !viewport?.clientWidth ||
      !viewport.clientHeight ||
      pendingScroll.current !== pending
    )
      return;
    reader.layout.current = restored
      ? { ...geometry, view: restored }
      : geometry;
    if (!restored) return;
    if (coast) {
      if (queued) {
        swiping.current = true;
        nativeScroll(viewport);
        // This may be the first pan out of automatic Fit. Commit its scale
        // against the old width before the new width reaches the controller.
        if (geometry.view.fit)
          reader.restore(geometry.view, restored, geometry.ids);
      }
      pendingScroll.current = logical;
      return;
    }
    nativePending.current = null;
    reader.restore(geometry.view, restored, geometry.ids);
  });
  // #30019: the room above each page for its label, in a tight grid.
  const rooms = labelRooms(boxes);
  // #30590, #30718: where each page's side toolbar goes: outside its right
  // edge (zoom-scaled on desktop, compact ⋯ on touch below 50%) when its gap
  // has clearance on both sides and the viewport edge holds it; else
  // `"outside-hover"` (never overlapping onto the design).
  const [toolbarHeights, setToolbarHeights] = useState<Record<string, number>>(
    {},
  );
  const onToolbarSize = useCallback((id: string, height: number) => {
    setToolbarHeights((was) =>
      was[id] === height ? was : { ...was, [id]: height },
    );
  }, []);
  const drawnKey = `${drawn.x}:${drawn.y}:${drawn.scale}`;
  const [touchScroll, setTouchScroll] = useState<{
    at: { left: number; top: number };
    view: string;
  } | null>(null);
  const liveScroll = reader
    ? logical
    : touchScroll && touchScroll.view === drawnKey
      ? touchScroll.at
      : null;
  const barScale = toolbarScale(drawn.scale, touch);
  const barWidth = toolbarWidth(touch, drawn.scale);
  const barHeightOf = (page: PlanCanvasPage) => {
    const measuredHeight = toolbarHeights[page.id ?? page.key];
    return measuredHeight !== undefined
      ? measuredHeight * barScale
      : toolbarHeight(3, touch, drawn.scale);
  };
  const barSpanOf = (page: PlanCanvasPage) =>
    touch && touchLowZoom(drawn.scale) ? barWidth : barHeightOf(page);
  const barRooms = toolbarRooms(
    boxes,
    pages.map((page) => barSpanOf(page) / drawn.scale),
    PLAN_TOOLBAR_LABEL_REACH / drawn.scale,
  );
  const contentOriginX = touch
    ? extents.left - (liveScroll ?? scrollForView(drawn, scrollMetrics)).left
    : drawn.x;
  const barPlaces: ToolbarPlacement[] = boxes.map((box, index) => {
    const pageRight = contentOriginX + (box.x + box.width) * drawn.scale;
    return toolbarPlacement({
      room: barRooms[index] ?? Infinity,
      // Known once the canvas is measured: the screen px from the box's right
      // edge to the canvas's right edge; when a page sits wholly off the left
      // edge (`pageRight <= 0`), degrade to `outside-hover` so its toolbar
      // never floats orphaned or clipped at the left viewport edge (#30718).
      edge:
        metrics.viewWidth > 0
          ? pageRight <= 0
            ? -1
            : metrics.viewWidth - pageRight
          : Infinity,
      scale: drawn.scale,
      width: barWidth,
      height: barHeightOf(pages[index]!),
      boxHeight: box.height,
      coarse: touch,
    });
  });
  const visibleAt = (scroll: { left: number; top: number } | null) =>
    visibleContent(
      touch && scroll
        ? { x: extents.left - scroll.left, y: extents.top - scroll.top }
        : drawn,
      drawn.scale,
      metrics,
    );
  const visible = visibleAt(liveScroll);
  committedVisible.current = visible;
  // #30016: the pages drawn as Static Twins when they are not live: those
  // given `html` (or, given null, kept from a frame that was live). Their
  // frames come from the live pool, never the mount window or "Tap to load".
  // The bridge and the state strip each replace the snapshot on change.
  // Cache even an empty result, without extending the lifetime of its HTML.
  const [visibility] = useState(() => new WeakMap<TwinSnapshot, boolean>());
  const snapshotDraws = useCallback(
    (snapshot: TwinSnapshot) => {
      let draws = visibility.get(snapshot);
      if (draws === undefined) {
        draws = twinDrawsSomething(snapshot.html);
        visibility.set(snapshot, draws);
      }
      return draws;
    },
    [visibility],
  );
  const [bakeFailed, setBakeFailed] = useState<Record<string, string>>({});
  // #33476: the HTML of the pages whose bake began on a touch screen, at any
  // zoom, and has not finished. Written as the hidden frame starts, before it
  // says anything, and kept apart from the snapshots, which a live frame let
  // go early or a chosen state replace: only a settled DOM or a person's use
  // of the page ends it. Read below 50% (`needsBake`). #33435: with a mouse,
  // those of `blankBakes`, which may lose their place before they settle.
  const [bakeBegun, setBakeBegun] = useState<Record<string, string>>({});
  // #33435: the HTML of the page a frame speaks of, unless it was published
  // again or let go since. What a frame names it by (`sourceOf`) is no text
  // where the host only lends it.
  const htmlOf = useCallback(
    (key: string, source: string | null | undefined) => {
      const page = prunePagesRef.current.find((other) => other.key === key);
      return page && hasPageHtml(page.html) && sourceOf(page) === source
        ? page.html
        : null;
    },
    [],
  );
  const textOf = useCallback(
    (key: string, source: string | null | undefined) => {
      const html = htmlOf(key, source);
      return (html && readPageHtml(html)) || null;
    },
    [htmlOf],
  );
  // #34110: what ends the wait of each live page that waits for a timer of its
  // own, whatever the page does.
  const waitTimers = useRef(
    new Map<string, { said: boolean; cancel: () => void }>(),
  );
  const endWaitLater = useCallback(
    (key: string) =>
      timeout(
        () =>
          setSnapshots((current) =>
            current[key]?.waiting
              ? { ...current, [key]: { ...current[key], waiting: false } }
              : current,
          ),
        PLAN_TIMERS_WAIT_MS,
      ),
    [],
  );
  const onSnapshot = useCallback(
    (
      key: string,
      source: string | null | undefined,
      snapshot: PlanDomSnapshot,
      useHtml: boolean,
      bakeDone: boolean,
      used: boolean,
      differs: boolean,
      saidChanged: boolean,
      behind: boolean,
      load: number,
      acted: boolean,
    ) => {
      // #33435: with a mouse, a click or the focus alone is no change of the
      // person's in a page still loading: only what it says they changed is.
      // One that waits for a timer of its own (#34110) is not finished either.
      const finished = snapshot.settled && !snapshot.waiting;
      // Counted anew from when its frame says so, as it can load for long; only
      // once, or a page that loads itself again and again would never end.
      const wait = waitTimers.current.get(key);
      if (snapshot.settled && snapshot.waiting && wait && !wait.said) {
        wait.cancel();
        waitTimers.current.set(key, { said: true, cancel: endWaitLater(key) });
      }
      const changed = touch ? used && differs : finished ? used : saidChanged;
      const html = htmlOf(key, source);
      const drawnByScript =
        !touch && snapshot.settled && html !== null && runsScriptsOf(html);
      if (bakeDone)
        setBakeBegun((current) => {
          if (current[key] === undefined) return current;
          const { [key]: _done, ...rest } = current;
          return rest;
        });
      setSnapshots((current) => {
        const prev = current[key];
        // #33435: with a mouse, a frame still loading never takes the place of
        // a finished copy, unless the person changed something in it. Where
        // they scrolled it to is kept. A page can go quiet, and say it settled,
        // before what it waits for has come: it is `behind` its copy then.
        if (
          !touch &&
          prev?.settled &&
          // (One that waits goes on in its own load. Another takes its place
          // where nothing of the person's is lost, or they act in that one.)
          !(
            prev.waiting &&
            snapshot.settled &&
            (!prev.theirs || prev.load === load || acted)
          ) &&
          prev.source === source &&
          !prev.unsaid &&
          (finished ? behind && !saidChanged : !changed)
        ) {
          // (Its scroll can be on the way there still.)
          const { place } = snapshot;
          if (!place) return current;
          const kept = { ...prev, scroll: place, place, useHtml: true };
          return { ...current, [key]: kept };
        }
        // #33435: what a script drew is only in what its page says, also when
        // it was live before its turn to be baked.
        const keepHtml =
          useHtml ||
          drawnByScript ||
          (prev !== undefined && prev.source === source && prev.useHtml);
        if (
          prev !== undefined &&
          prev.source === source &&
          prev.useHtml === keepHtml &&
          prev.html === snapshot.html &&
          prev.settled === snapshot.settled &&
          prev.unlike ===
            (snapshot.settled ? !!snapshot.unlike : prev.unlike) &&
          prev.waiting === snapshot.waiting &&
          !keepHtml
        )
          return current;
        return {
          ...current,
          [key]: {
            ...snapshot,
            source,
            useHtml: keepHtml,
            // Only a settled page can tell: a new frame of it keeps the last
            // word until it has.
            unlike: snapshot.settled
              ? !!snapshot.unlike
              : prev?.source === source
                ? prev?.unlike
                : undefined,
            changed:
              changed || (prev?.source === source && prev?.changed === true),
            theirs:
              saidChanged ||
              acted ||
              (prev?.source === source && prev?.theirs === true),
            load,
            // Never where the page merely stands: it may have moved itself.
            place:
              snapshot.place ??
              (prev?.source === source ? prev?.place : undefined),
          },
        };
      });
    },
    [touch, htmlOf, endWaitLater],
  );
  // #33435: only its scroll moved: its DOM is as it said last, and the person
  // changed nothing in it.
  const onScrolled = useCallback(
    (
      key: string,
      source: string | null | undefined,
      scroll: PlanScrollState,
    ) => {
      const html = textOf(key, source);
      setSnapshots((current) => {
        const known =
          current[key]?.source === source ? current[key] : undefined;
        // A page too large to say its DOM has none: its own HTML stands.
        const prev =
          known ??
          (html !== null
            ? { ...NOTHING_SAID, html, source, unsaid: true }
            : null);
        if (
          prev === null ||
          JSON.stringify([prev.scroll, prev.place]) ===
            JSON.stringify([scroll, scroll])
        )
          return current;
        return {
          ...current,
          [key]: { ...prev, scroll, place: scroll, useHtml: true },
        };
      });
    },
    [textOf],
  );
  const onLeftInUse = useCallback((key: string) => {
    setSnapshots((current) => {
      const said = current[key];
      return said === undefined || (said.changed && said.theirs)
        ? current
        : { ...current, [key]: { ...said, changed: true, theirs: true } };
    });
  }, []);
  // A page gone from the plan takes its snapshot with it, and so does a page
  // whose HTML went (#31247: a host that lets a far page's HTML go, its key
  // kept) or changed: that snapshot is never drawn again, and it holds the
  // page's DOM and the HTML it was taken of. A page given null keeps the
  // snapshot its frame said (null for null), as before.
  // A Scratchpad draft the person changed keeps its own while it is folded,
  // and until its HTML is read again (#33904). Read when the host gives new
  // pages (or the Scratchpad folds), not on every render.
  const lentKeys = useRef(new Set<string>());
  const prunePagesRef = useRef(pages);
  prunePagesRef.current = pages;
  useEffect(() => {
    const byKey = new Map(
      prunePagesRef.current.map((page) => [page.key, page]),
    );
    function prune<T>(
      current: Record<string, T>,
      source: (value: T) => string | null | undefined,
      keeps?: (key: string, value: T) => boolean,
    ) {
      let next = current;
      for (const [key, value] of Object.entries(current)) {
        const html = pageHtmlSource(byKey.get(key)?.html);
        if (html !== undefined && html === source(value)) continue;
        if (keeps?.(key, value)) continue;
        if (next === current) next = { ...current };
        delete next[key];
      }
      return next;
    }
    // #33479: nor is what was compiled of a lent text the host has let go.
    const lent = new Set<string>();
    for (const { html } of prunePagesRef.current)
      if (isPlanPageHtml(html)) lent.add(html.key);
    for (const key of lentKeys.current)
      if (!lent.has(key)) dropCompiledTwins(key);
    lentKeys.current = lent;
    const unread = new Set(
      (scratchpadPages ?? [])
        .filter((page) => !scratchpadOpen || !hasPageHtml(page.html))
        .map((page) => page.key),
    );
    setSnapshots((current) =>
      prune(
        current,
        (snapshot) => snapshot.source,
        (key, { changed }) => changed === true && unread.has(key),
      ),
    );
    setBakeFailed((current) => prune(current, (html) => html));
    setBakeBegun((current) => prune(current, (html) => html));
  }, [finalPages, scratchpadPages, scratchpadOpen]);
  // #30658: a state chosen in a page's strip is drawn on its twin at once
  // (its frame, when it has one, is switched as well, and says its DOM
  // again); a new frame of the page is given it back.
  const onKitState = useCallback(
    (page: PlanCanvasPage, change: PlanKitStateChange) => {
      unusedFrame.current = null;
      setDeferredPage(null);
      const memory = pageMemory.get(pageSizeKey(page.key, page.viewport));
      memory?.restCheck.cancel();
      if (memory && change.group === null && change.state === null) {
        memory.fields = null;
        memory.typedCheck.forget();
        memory.typedAhead.length = 0;
        // A page with no HTML here keeps its snapshot, with the fields in it.
        memory.fieldsLost = true;
      }
      setSnapshots((current) => {
        const known = current[page.key];
        // Reset of the whole page: its twin is its HTML as written again,
        // opened dialogs, fields and all, as the frame's Reset is (#30658).
        if (
          change.group === null &&
          change.state === null &&
          hasPageHtml(page.html)
        ) {
          if (!known) return current;
          const { [page.key]: _dropped, ...rest } = current;
          return rest;
        }
        const source = sourceOf(page);
        const prev = known && known.source === source ? known : null;
        const base =
          prev?.html ??
          (hasPageHtml(page.html) ? readPageHtml(page.html) : null);
        if (base === null) return current;
        let states: Record<string, string> = {};
        if (change.state !== null && change.group !== null)
          states[change.group] = change.state;
        else
          for (const group of kitGroupsOf(page.html ?? null))
            if (change.group === null || change.group === group.group)
              states[group.group] = group.active;
        const html = applyKitStatesToHtml(base, states);
        if (html === base) return current;
        return {
          ...current,
          [page.key]: {
            html,
            kitStates: {
              ...(prev?.kitStates ?? EMPTY_KIT_STATES),
              state: kitStateHiddenOfHtml(html),
            },
            scroll: prev?.scroll ?? { x: 0, y: 0, inner: [] },
            width: prev?.width ?? null,
            height: prev?.height ?? null,
            settled: prev?.settled,
            unlike: prev?.unlike,
            waiting: prev?.waiting,
            place: prev?.place,
            source,
            useHtml: true,
            changed: true,
            theirs: prev?.settled === true,
            load: prev?.load,
          },
        };
      });
    },
    [pageMemory],
  );
  // #33435: with a mouse, a page only in view is never live, so one whose bake
  // gave up and whose HTML draws nothing without its script would stay blank.
  // It has no twin to show: its frame is its own, as a page's with no copy
  // (`html: null`), until that frame says a settled DOM that draws. So is one
  // with a `<canvas>`, which is empty until its script draws on it. Those
  // frames have places (`ownFrames`): one without waits as "Drawing…".
  const [{ keys: ownFrames, view: ownFramesView }, setOwnFrames] = useState({
    keys: [] as string[],
    view: "",
  });
  const gaveUp = (page: PlanCanvasPage) => {
    if (
      touch ||
      !hasPageHtml(page.html) ||
      bakeFailed[page.key] !== sourceOf(page)
    )
      return false;
    const { blank, canvas } = scriptInfoOf(page.html, keyOfHtml);
    if (!blank && !canvas) return false;
    const snapshot = snapshotOf(page);
    return !(snapshot?.settled && snapshotDraws(snapshot));
  };
  const hasOwnFrame = pages.map(
    (page) => ownFrames.includes(page.key) && gaveUp(page),
  );
  // Never a lent page's text (`PlanPageHtml`): this outlives the render.
  const twinHtml = pages.map((page, index) => {
    if (page.html === undefined || hasOwnFrame[index]) return null;
    const snapshot = snapshotOf(page);
    if (page.html === null) return snapshot?.html ?? null;
    return snapshot?.useHtml ? snapshot.html : page.html;
  });
  const twinBacked = twinHtml.map((html) => html !== null);
  // #33435: a page whose twin draws nothing yet: its script draws it, and it
  // still waits its turn to be baked. It keeps its "Drawing…" placeholder.
  const lastUndrawn = useRef(new Map<string, boolean>());
  const undrawn = pages.map((page) => {
    if (touch || !hasPageHtml(page.html)) return false;
    const snapshot = snapshotOf(page);
    if (!snapshot?.useHtml) return scriptInfoOf(page.html, keyOfHtml).blank;
    // No new snapshot is read while the canvas moves: the page stays as it
    // was drawn until then.
    if (moving && !visibility.has(snapshot))
      return (
        lastUndrawn.current.get(page.key) ??
        scriptInfoOf(page.html, keyOfHtml).blank
      );
    return !snapshotDraws(snapshot);
  });
  useEffect(() => {
    lastUndrawn.current = new Map(
      pages.map((page, index) => [page.key, undrawn[index]!]),
    );
  });
  // #33478: the pages drawn from a picture. One whose picture failed while it
  // was on screen keeps it until its HTML has painted.
  const [pictureStore] = useState(createPictureStore);
  const [pictureViewport] = useState(createPictureViewport);
  useEffect(() => () => pictureStore.dispose(), [pictureStore]);
  const [picturesReady, setPicturesReady] = useState<Record<string, true>>({});
  const onPictureReady = useCallback(
    (id: string, ready: boolean) =>
      setPicturesReady((current) => {
        if (ready === (current[id] === true)) return current;
        const { [id]: _was, ...rest } = current;
        return ready ? { ...rest, [id]: true } : rest;
      }),
    [],
  );
  /** The size each picture is drawn from now (`PlanPictureSize.scale`). */
  const [picturesDrawn, setPicturesDrawn] = useState<Record<string, number>>(
    {},
  );
  const onPictureDrawn = useCallback(
    (id: string, scale: number | null) =>
      setPicturesDrawn((current) => {
        if (scale === (current[id] ?? null)) return current;
        const { [id]: _was, ...rest } = current;
        return scale === null ? rest : { ...rest, [id]: scale };
      }),
    [],
  );
  const onPictureFail = useCallback(
    (id: string, picture: PlanPagePicture) =>
      setPicturesFailed((current) => ({
        ...current,
        [id]: pictureKey(picture),
      })),
    [],
  );
  const listed = pages.map((page, index) =>
    listedSizes(page, boxes[index]!.width),
  );
  const pictures = pages.map((page, index): CanvasPicture | null => {
    const { picture } = page;
    if (!picture || !laidOut || pictureBarred(page, picture)) return null;
    const snapshot = snapshotOf(page);
    const failed = pictureFailed(page);
    if (failed && !picturesReady[idOf(page)]) return null;
    const choice = pictureSizeFor(listed[index]!, drawn.scale, pixelRatio);
    if (!choice) return null;
    return {
      picture,
      size: choice.size,
      under: pictureSizeUnder(listed[index]!, choice.size),
      opens: false,
      // #34790: at any zoom, so that zooming in reads one page's HTML and
      // not every near one's.
      stands: choice.sharp && !failed,
      failed,
      waitsBake:
        hasPageHtml(page.html) &&
        (!snapshot || (touch && bakeBegun[page.key] === sourceOf(page))) &&
        bakeFailed[page.key] !== sourceOf(page) &&
        runsScriptsOf(page.html, keyOfHtml),
    };
  });
  const pictureStands = (index: number) => pictures[index]?.stands === true;
  // #33479: a page whose HTML could not be read keeps its picture.
  const waitsForHtml = (page: PlanCanvasPage, index: number) =>
    page.loading === true || (!!page.onReadAgain && pictureStands(index));
  // #30711: pages whose HTML is still being fetched (`loading: true`) stay in
  // the twin engine as `PendingPage` placeholders and never fall through to
  // the legacy mountWindow or "Tap to load".
  const engineExcluded = pages.map(
    (page, index) => twinBacked[index] === true || waitsForHtml(page, index),
  );
  // Twin-backed pages on a touch screen are laid out at their full height
  // (to `touchMaxHeight`), never at the low-zoom clip: only a live frame
  // that alone would cost more than the budget is clipped.
  const twinFrameCost = (index: number) => {
    const box = boxes[index]!;
    const clip = frameHeightFor(box.width);
    const whole = rasterCost(box, touchMaxHeight, pixelRatio);
    return whole > budget ? rasterCost(box, clip, pixelRatio) : whole;
  };
  // The most fingers down on the canvas at once since the last time none
  // was: a tap is a one-finger gesture, so a placeholder's tap made while
  // another finger is (or was) down anywhere on the canvas loads nothing.
  const fingersRef = useRef({ down: new Set<number>(), most: 0 });
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !touch) return;
    const fingers = fingersRef.current;
    const onDown = (event: PointerEvent) => {
      // The first finger of a gesture: whatever an end never cleared goes.
      if (event.isPrimary) {
        fingers.down.clear();
        fingers.most = 0;
      }
      fingers.down.add(event.pointerId);
      fingers.most = Math.max(fingers.most, fingers.down.size);
    };
    // On the window, after the page's own handlers: a pointer's end is
    // heard there even when the element it lifted from was replaced.
    const onUp = (event: PointerEvent) => {
      fingers.down.delete(event.pointerId);
      if (fingers.down.size === 0) fingers.most = 0;
    };
    viewport.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      viewport.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      fingers.down.clear();
      fingers.most = 0;
    };
  }, [viewportRef, touch]);
  // #23116: the page the person tapped "Tap to load" on (its id, else its
  // key): first in the budget, until it drifts out of the keep area or
  // another page is tapped.
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const loadPage = useCallback((id: string) => {
    if (fingersRef.current.most > 1) return;
    setPinnedId(id);
  }, []);
  const pinnedAt =
    pinnedId === null
      ? -1
      : pages.findIndex((page) => (page.id ?? page.key) === pinnedId);
  // #33879: drifted out of the keep area, it is unpinned in this render and
  // the state cleared after the commit, never while rendering (which threw
  // that render away, as on a Pages-menu jump after a tap).
  const pinDrifted =
    pinnedId !== null &&
    laidOut &&
    (pinnedAt < 0 || !keepWindow([boxes[pinnedAt]!], visible)[0]);
  const pinned = pinDrifted ? -1 : pinnedAt;
  useEffect(() => {
    if (pinDrifted) setPinnedId(null);
  }, [pinDrifted]);
  // #22966: on a touch screen the window's frames share a memory budget,
  // and a page live before stays so a little longer (`liveFrames`), so the
  // live set depends on the last one, held here.
  const [touchLive, setTouchLive] = useState<boolean[]>([]);
  const framesAt = (rect: ReturnType<typeof visibleContent>) =>
    touch
      ? touchFrames(boxes, rect, {
          budget,
          maxHeight: touchMaxHeight,
          pixelRatio,
          previous: touchLive,
          pinned,
          lowZoom,
          exclude: engineExcluded,
        })
      : {
          live: mountWindow(boxes, rect).map(
            (on, index) => on && !engineExcluded[index],
          ),
          tapToLoad: boxes.map(() => false),
        };
  const frames = laidOut
    ? framesAt(visible)
    : {
        live: boxes.map((_, index) => measured && !engineExcluded[index]),
        tapToLoad: boxes.map(() => false),
      };
  // #23116: below 50% the wanted frames start one at a time, once the canvas
  // has been still (`gateFrames`). A page counts as loading from the moment
  // it mounts until its frame has drawn (or said it is slow, or drew no
  // frame), as each page reports (`onFrameDone`).
  const [doneFrames, setDoneFrames] = useState<Record<string, true>>({});
  const onFrameDone = useCallback(
    (id: string, done: boolean) =>
      setDoneFrames((current) => {
        if (done === (current[id] === true)) return current;
        const next = { ...current };
        if (done) next[id] = true;
        else delete next[id];
        return next;
      }),
    [],
  );
  const settleMs = touchLoadSettleMs ?? planTouchLoadSettleMs();
  const [still, setStill] = useState(true);
  const stillRef = useRef(true);
  const stillTimer = useRef<number | null>(null);
  const markMoving = useCallback(() => {
    if (stillTimer.current !== null) window.clearTimeout(stillTimer.current);
    if (stillRef.current) {
      stillRef.current = false;
      setStill(false);
    }
    stillTimer.current = window.setTimeout(() => {
      stillTimer.current = null;
      stillRef.current = true;
      setStill(true);
    }, settleMs);
  }, [settleMs]);
  useEffect(
    () => () => {
      if (stillTimer.current !== null) window.clearTimeout(stillTimer.current);
    },
    [],
  );
  // A new zoom moves the canvas as a scroll does.
  const lastScale = useRef(drawn.scale);
  const fitRef = useRef(controller.view.fit);
  fitRef.current = controller.view.fit;
  const focusedRef = useRef(controller.focused ?? null);
  focusedRef.current = controller.focused ?? null;
  const focusedSectionRef = useRef(controller.focusedSectionId ?? null);
  focusedSectionRef.current = controller.focusedSectionId ?? null;
  useEffect(() => {
    if (lastScale.current === drawn.scale) return;
    lastScale.current = drawn.scale;
    if (touch) markMoving();
    // #30096: a zoom asked for (the zoom buttons, a key) ends a proxy field,
    // as a pinch does. A fitted view rescaled by its own resize does not:
    // an on-screen keyboard can resize the canvas as it opens.
    if (!fitRef.current) sayGesture();
  }, [drawn.scale, touch, markMoving, sayGesture]);
  const near =
    touch && laidOut && lowZoom
      ? gateFrames(
          frames.live,
          framePriority(boxes, visible, {
            previous: touchLive,
            pinned,
            lowZoom,
            exclude: engineExcluded,
          }),
          touchLive,
          {
            loading: pages.some(
              (page, index) =>
                touchLive[index] === true && !doneFrames[page.id ?? page.key],
            ),
            settled: still,
            pinned,
          },
        )
      : frames.live;
  // Wanted, but waiting its turn to start: "Loading…".
  const waiting = frames.live.map((on, index) => on && !near[index]);

  const indexOfId = (id: string | null) =>
    id === null ? -1 : pages.findIndex((page) => idOf(page) === id);

  // #30016, #30711: the twins near the view mount, at most 4 per commit,
  // nearest first. On desktop (`!touch`), already-mounted twins inside
  // `keepWindow` PLUS the most-recently-visible already-mounted twins up to
  // `PLAN_DESKTOP_TWIN_CAP` (16) stay mounted across zooms and pans; touch
  // unmounts at `twinWindow` (#30019).
  const twinLowZoom = touchLowZoom(drawn.scale);
  const [twinsMounted, setTwinsMounted] = useState<Record<string, true>>({});
  // #33435: with a mouse, the twins the last commit drew. They count as
  // mounted, so one stays however slowly the canvas draws: also one drawn
  // beside a frame (live, or being prepared) once that frame goes. A ref: a
  // state would draw the canvas twice for each new twin.
  const twinsDrawnRef = useRef<ReadonlySet<string>>(new Set());
  // The twins `twinsMounted` is to hold from the next animation frame.
  // `since`: while the canvas moves, when the last one came; the next may mount
  // a `gap` after it.
  const twinsNextRef = useRef<{
    key: string;
    since: number | null;
    gap: number;
    cancel: () => void;
  } | null>(null);
  // This move of the canvas has zoomed: it counts as a zoom to its end. `scale`
  // tells a zoom drawn step by step (one with a page carried).
  const zoomedRef = useRef({ zoomed: false, scale: drawn.scale });
  // In a pan, the next twin waits for the last one's frame and a rest.
  const twinFrameRef = useRef<TwinFrame | null>(null);
  const drawBegan = performance.now();
  const afterUpdatesRef = useRef<((act: () => void) => void) | null>(null);
  // #33879: a jump to a page (the Pages menu, a `?node=` link) draws that
  // page first: its twin and its live frame mount in the jump's own commit,
  // while the pages around it (their twins, the rest of the live pool) wait
  // for the next animation frame, so the menu's close and the jump paint at
  // once. `controller.focused` itself is never delayed.
  const focusTarget = controller.focused ?? null;
  const [settledFocus, setSettledFocus] = useState<string | null>(focusTarget);
  const pacingFocus = focusTarget !== null && focusTarget !== settledFocus;
  useEffect(() => {
    // A pan or zoom ends the focus: the next jump, to this page too, is
    // paced again.
    if (focusTarget === null) {
      setSettledFocus(null);
      return;
    }
    if (!pacingFocus) return;
    return nextAnimationFrame(() => setSettledFocus(focusTarget));
  }, [pacingFocus, focusTarget]);
  const pacedIndex = pacingFocus ? indexOfId(focusTarget) : -1;
  // #33478: a page its picture stands for draws no twin, but the one it was
  // drawn as stays until the picture is on screen.
  const nearView = laidOut
    ? twinWindow(boxes, visible, { lowZoom: twinLowZoom })
    : [];
  const twinNear = laidOut
    ? nearView.map(
        (on, index) =>
          on &&
          twinBacked[index] === true &&
          (!pictureStands(index) ||
            (twinsMounted[idOf(pages[index]!)] === true &&
              !picturesReady[idOf(pages[index]!)])),
      )
    : // In a hidden view (#36159): a page with no viewport waits for the width
      // it is to be drawn at, and is not measured at a guess.
      boxes.map(
        (_, index) =>
          measured && twinBacked[index] === true && !!pages[index]!.viewport,
      );
  // #33476: below 50% on a touch screen the twins share a cap by area, the
  // pages in view first. The room one hidden render (a bake) may take, a
  // frame's most, is set aside of it.
  // #33879: the live pool last taken (`keptPoolIds`), recorded after its
  // commit; each render derives the pool it draws (`poolIds`) from it,
  // never setting it mid-render, which threw that render away.
  const [keptPoolIds, setKeptPoolIds] = useState<string[]>([]);
  const twinCost = (index: number) =>
    rasterCost(boxes[index]!, touchMaxHeight, pixelRatio);
  const cappedTwins = (near: readonly boolean[], rect: CanvasRect) =>
    capTwins(near, boxes, rect, {
      cap: PLAN_TOUCH_TWIN_CAP - touchLowZoomBudget,
      viewCap: PLAN_TOUCH_VIEW_TWIN_CAP - touchLowZoomBudget,
      cost: twinCost,
      live: pages.map((page) => keptPoolIds.includes(idOf(page))),
    });
  const twinWanted =
    laidOut && lowZoom ? cappedTwins(twinNear, visible) : twinNear;
  const twinLruRef = useRef<string[]>([]);
  const twinHeld =
    laidOut && !touch
      ? keepWindow(boxes, visible).map(
          (on, index) => on && twinBacked[index] === true,
        )
      : undefined;
  const twinLruIndexes = !touch
    ? twinLruRef.current
        .map(indexOfId)
        .filter((index) => index >= 0 && twinBacked[index] === true)
    : undefined;
  const twinDrawn = pages.map(
    (page, index) =>
      !touch &&
      twinBacked[index] === true &&
      twinsDrawnRef.current.has(idOf(page)),
  );
  // No new one until the next animation frame has these in `twinsMounted`.
  const twinsNew = pages.some(
    (page, index) =>
      twinDrawn[index] === true &&
      (twinWanted[index] === true || twinHeld?.[index] === true) &&
      twinsMounted[idOf(page)] !== true,
  );
  // #33479: over pictures the twins mount one at a time, each once the one
  // before it has painted: a zoom in past 50% wants several at once, and
  // building them in one update stops the pinch. Until its own has painted
  // each page keeps its picture.
  const pacesTwins = touch && pictures.some(Boolean);
  const [twinPainting, setTwinPainting] = useState(false);
  // While the canvas moves: what is on screen, which a held pan or zoom draws
  // ahead of `drawn`, and the way a pan has gone since `drawn`. Any other move
  // draws each step, and `layerView` is a step behind in its render.
  const movingView = () => {
    const now = panning || zooming ? layerView.current : drawn;
    const onScreen = visibleContent(now, now.scale, metrics);
    const toward = { x: onScreen.x - visible.x, y: onScreen.y - visible.y };
    return now.scale === drawn.scale && (toward.x !== 0 || toward.y !== 0)
      ? { onScreen, toward }
      : { onScreen };
  };
  const twinSlice = sliceTwinMounts(
    twinWanted,
    pages.map(
      (page, index) =>
        twinDrawn[index] === true ||
        (twinBacked[index] === true && twinsMounted[idOf(page)] === true),
    ),
    boxes,
    visible,
    {
      ...(!touch
        ? {
            ...(moving || carried ? movingView() : {}),
            held: twinHeld,
            lru: twinLruIndexes,
            maxMounted: PLAN_DESKTOP_TWIN_CAP,
          }
        : pacesTwins
          ? {}
          : webkit && lowZoom
            ? {
                maxMounted: PLAN_TOUCH_TWINS_KEPT,
                size: (index) => pageHtmlLength(twinHtml[index]!),
                maxSize: PLAN_TOUCH_TWINS_KEPT_CHARS,
              }
            : {}),
      // #33879: a jump mounts no new twin but its target's this commit.
      perFrame: twinsPerTurn({
        touch,
        waits: pacingFocus || twinsNew || (pacesTwins && twinPainting),
        paced: pacesTwins,
        moves: moving || carried,
      }),
    },
  );
  if (
    pacedIndex >= 0 &&
    twinBacked[pacedIndex] === true &&
    !pictureStands(pacedIndex)
  )
    twinSlice[pacedIndex] = true;
  const twinSliceKey = pages
    .filter((_, index) => twinSlice[index])
    .map(idOf)
    .join("\n");
  const visibleTwinKey = (() => {
    if (touch || !laidOut) return "";
    const centre = {
      x: visible.x + visible.width / 2,
      y: visible.y + visible.height / 2,
    };
    const onScreen: { id: string; dist: number; index: number }[] = [];
    const nearOnly: { id: string; dist: number; index: number }[] = [];
    boxes.forEach((box, index) => {
      if (!twinSlice[index]) return;
      const dx = Math.max(box.x - centre.x, 0, centre.x - (box.x + box.width));
      const dy = Math.max(box.y - centre.y, 0, centre.y - (box.y + box.height));
      const dist = Math.hypot(dx, dy);
      const overlaps =
        Math.min(box.x + box.width, visible.x + visible.width) >
          Math.max(box.x, visible.x) &&
        Math.min(box.y + box.height, visible.y + visible.height) >
          Math.max(box.y, visible.y);
      const id = idOf(pages[index]!);
      if (overlaps) onScreen.push({ id, dist, index });
      else if (twinWanted[index]) nearOnly.push({ id, dist, index });
    });
    const byDist = (
      a: { dist: number; index: number },
      b: { dist: number; index: number },
    ) => a.dist - b.dist || a.index - b.index;
    onScreen.sort(byDist);
    nearOnly.sort(byDist);
    return [...onScreen, ...nearOnly].map((entry) => entry.id).join("\n");
  })();
  const twinsWere = useRef<string[]>([]);
  // With a mouse the next ones mount as `twinsNextKey` says (#33435).
  useEffect(() => {
    if (!touch) return;
    const ids = twinSliceKey ? twinSliceKey.split("\n") : [];
    const were = twinsWere.current;
    twinsWere.current = ids;
    const mount = () =>
      setTwinsMounted((current) =>
        sameList(Object.keys(current), ids)
          ? current
          : Object.fromEntries(ids.map((id) => [id, true as const])),
      );
    // #33879: the next twins (at most `PLAN_TWINS_PER_FRAME`) mount on the
    // next animation frame, not in a commit run straight after this one, so a
    // canvas of cold twins paints between batches.
    if (!pacesTwins) return nextAnimationFrame(mount);
    // Over pictures in one update: the render it asks for mounts no other
    // twin, and keeps this one.
    if (
      typeof requestAnimationFrame === "function" &&
      ids.some((id) => !were.includes(id))
    )
      setTwinPainting(true);
    mount();
  }, [touch, twinSliceKey, pacesTwins]);
  useEffect(() => {
    if (!twinPainting) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setTwinPainting(false));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [twinPainting]);
  useEffect(() => {
    if (touch) {
      twinLruRef.current = [];
      return;
    }
    const mountedSet = new Set(twinSliceKey ? twinSliceKey.split("\n") : []);
    const front = visibleTwinKey ? visibleTwinKey.split("\n") : [];
    const seen = new Set<string>();
    const next: string[] = [];
    for (const id of front) {
      if (mountedSet.has(id) && !seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
    for (const id of twinLruRef.current) {
      if (mountedSet.has(id) && !seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
    for (const id of mountedSet) {
      if (!seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
    twinLruRef.current = next;
  }, [touch, twinSliceKey, visibleTwinKey]);

  // #30016: which pages with twins hold a live frame. The ranking is
  // `selectLivePool`'s; while a pan, a wheel or a pinch moves the canvas
  // (or, on a touch screen, until it is still) the pool holds, unless the
  // person reaches for a page (a tap, a click, the pointer on a page).
  const [hoveredPage, setHoveredPage] = useState<string | null>(null);
  // #33435: the page the pointer has just left, that changed under it.
  const [leavingPage, setLeavingPage] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!leavingPage) return;
    const timer = setTimeout(() => setLeavingPage(null), LEAVING_MS);
    return () => clearTimeout(timer);
  }, [leavingPage]);
  const onPointerLeft = useCallback((id: string) => setLeavingPage({ id }), []);
  // #33478: a mouse resting on a page of a touch layout reaches for it, but
  // not while someone may be typing in another: one page is live. That is the
  // focus in the field that stands in for a page's own, or in a frame, unless
  // its page says that no field there has it (#33634).
  const onTwinHover = useCallback(
    (id: string) => {
      const active = document.activeElement;
      if (active && viewportRef.current?.contains(active)) {
        if (active.closest("[data-text-proxy]")) return;
        if (active instanceof HTMLIFrameElement) {
          const holder = active.closest<HTMLElement>(
            "[data-page-key], [data-frame-key]",
          )?.dataset;
          const key = holder?.pageKey ?? holder?.frameKey;
          const page = pagesRef.current.find((each) => each.key === key);
          const said = frameTyping.current;
          if (
            !page ||
            said?.id !== (page.id ?? page.key) ||
            said.typing !== false
          )
            return;
        }
      }
      noteUse(id);
    },
    [noteUse],
  );
  const frozen = gesturing || dragging || pinching || (touch && !still);
  const now = Date.now();
  const kept = laidOut ? keepWindow(boxes, visible) : boxes.map(() => true);
  // #33478: of the pages drawn from pictures only the last one reached for is
  // live, until it is far from the view: panning back to it makes nothing
  // live, nor does a newer one leaving. One held just now (`heldPages`) is
  // live whatever is said here.
  const lastReach = recent[0];
  const leftReach = useRef<typeof lastReach>(undefined);
  useEffect(() => {
    const index = lastReach ? indexOfId(lastReach.id) : -1;
    if (touch && index >= 0 && !kept[index]) leftReach.current = lastReach;
  });
  const recentIndexes = recent
    .map((entry) => indexOfId(entry.id))
    .filter((index) => index >= 0 && (!touch || kept[index]));
  // The page whose frame has the focus now, read from the document each
  // render (the window's blur and focus only say when to look again): focus
  // that moves from one frame to another fires neither on the window.
  const focusedFramePage = (() => {
    if (typeof document === "undefined") return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLIFrameElement)) return null;
    if (!viewportRef.current?.contains(active)) return null;
    const holder = active.closest<HTMLElement>(
      "[data-page-key], [data-frame-key]",
    );
    const key = holder?.dataset.pageKey ?? holder?.dataset.frameKey;
    const page = pages.find((each) => each.key === key);
    return page ? (page.id ?? page.key) : null;
  })();
  const heldPages = pages.map(
    (page) =>
      frameFocus === idOf(page) ||
      // The document's word, for a frame whose page says nothing (no
      // bridge), while no bridged page says it has the focus.
      (frameFocus === null && focusedFramePage === idOf(page)) ||
      recent.some(
        (entry) =>
          entry.id === idOf(page) && now - entry.at < PLAN_RECENT_USE_MS,
      ),
  );
  const explicitKey = [
    pages.map((page) => (page.pinnedLive ? idOf(page) : "")).join(","),
    hoveredPage,
    recent[0] ? `${recent[0].id}@${recent[0].at}` : "",
    focusedFramePage,
    frameFocus ?? "",
    controller.focused ?? "",
    // #33879: the pool a jump held back is taken once its frame has come.
    settledFocus ?? "",
  ].join("|");
  const explicitRef = useRef(explicitKey);
  const reached = explicitRef.current !== explicitKey;
  // #33435: a changed page in a frame of its own holds its place too.
  const liveMost = Math.max(
    1,
    PLAN_DESKTOP_LIVE_MOST -
      pages.filter(
        (page, index) =>
          hasOwnFrame[index] &&
          !page.pinnedLive &&
          changedPages.includes(idOf(page)),
      ).length,
  );
  const nearestFirst = (indexes: number[]) => {
    const fromCentre = (index: number) =>
      Math.hypot(
        boxes[index]!.x +
          boxes[index]!.width / 2 -
          visible.x -
          visible.width / 2,
        boxes[index]!.y +
          boxes[index]!.height / 2 -
          visible.y -
          visible.height / 2,
      );
    return indexes.sort((a, b) => fromCentre(a) - fromCentre(b));
  };
  // #33435: the pages whose still copy misses something they show live (an
  // embedded page, a dialog a script opened, a fade-in's end). They take what
  // the others leave, nearest first, while near the view: past the limit they
  // rest as their copy. Its bake or its live frame says so; until then its HTML
  // does, so what it shows does not pop in long after the canvas opened (one
  // that runs no script is never baked). A page with nothing to
  // show at all (`gaveUp`) comes before them. None joins while a page is
  // carried, which can pan the canvas.
  const unlikeCopy = (page: PlanCanvasPage) =>
    hasPageHtml(page.html) &&
    (snapshotOf(page)?.unlike ?? scriptInfoOf(page.html, keyOfHtml).unlike);
  const unlikePages =
    !laidOut || desktopLivePool <= 0
      ? []
      : nearestFirst(
          pages.flatMap((page, index) =>
            twinBacked[index] &&
            unlikeCopy(page) &&
            (!carried || keptPoolIds.includes(idOf(page)))
              ? [index]
              : [],
          ),
        );
  // #34110: those whose own timers are still to come, so that they rest with
  // what these bring, and not on a loading screen. Last of all: one starts only
  // where the pages in view that have yet to be prepared leave room, as it can
  // hold its place for seconds, and one out of the window gives it up to them.
  // One let go meanwhile starts again, but for one
  // the person used (`theirs`): it may not have what they did.
  const waitingPages =
    !laidOut || desktopLivePool <= 0
      ? []
      : nearestFirst(
          pages.flatMap((page, index) =>
            twinBacked[index] &&
            !unlikePages.includes(index) &&
            snapshotOf(page)?.waiting &&
            (!snapshotOf(page)?.theirs || keptPoolIds.includes(idOf(page))) &&
            (!carried || keptPoolIds.includes(idOf(page)))
              ? [index]
              : [],
          ),
        );
  const toPrepare =
    waitingPages.length === 0
      ? 0
      : pages.filter((page, index) => {
          if (
            !twinWanted[index] ||
            !hasPageHtml(page.html) ||
            bakeFailed[page.key] === sourceOf(page) ||
            !rectsOverlap(boxes[index]!, visible)
          )
            return false;
          const snapshot = snapshotOf(page);
          const info = scriptInfoOf(page.html, keyOfHtml);
          return (
            info.runsScripts &&
            (undrawn[index] || info.runsAtStart) &&
            !snapshot?.settled &&
            !snapshot?.changed
          );
        }).length;
  const ownWanted =
    unlikePages.length + waitingPages.length > 0
      ? mountWindow(boxes, visible)
      : [];
  const unlikeMost = Math.max(
    0,
    PLAN_DESKTOP_LIVE_MOST -
      pages.filter(
        (page, index) =>
          !page.pinnedLive &&
          (hasOwnFrame[index] || (ownWanted[index] && gaveUp(page))),
      ).length,
  );
  // #33478: a page its picture stands for is live once the person reaches for
  // it, never for being in view, but for the page in view from 50% (#34790).
  const lookedAt =
    touch && laidOut && !lowZoom ? pageInView(boxes, visible) : -1;
  const reachedFor = pages.map(
    (page, index) =>
      page.pinnedLive === true ||
      (lastReach?.id === idOf(page) && leftReach.current !== lastReach) ||
      heldPages[index] === true ||
      controller.focused === idOf(page),
  );
  const wantedPool =
    laidOut && twinBacked.some(Boolean)
      ? selectLivePool(boxes, visible, {
          size: touch ? PLAN_TOUCH_LIVE_POOL : Math.max(0, desktopLivePool),
          most: liveMost,
          eligible: pages.map(
            (_, index) =>
              twinBacked[index] === true &&
              (!pictureStands(index) ||
                reachedFor[index]! ||
                index === lookedAt),
          ),
          pinned: pages.map((page) => page.pinnedLive === true),
          touch,
          hovered: indexOfId(hoveredPage),
          leaving: indexOfId(leavingPage?.id ?? null),
          focused: indexOfId(controller.focused ?? null),
          recent: recentIndexes,
          held: heldPages,
          cost: touch ? twinFrameCost : undefined,
          budget: touch ? budget : undefined,
          near: twinWanted,
          changed: changedPages.map((id) => indexOfId(id)),
          unlike: unlikePages,
          unlikeMost,
          waiting: waitingPages,
          waitingMost: PLAN_DESKTOP_LIVE_MOST - toPrepare,
          // One panned out of the window makes way for those in it.
          stay: waitingPages.filter(
            (index) =>
              keptPoolIds.includes(idOf(pages[index]!)) &&
              (toPrepare === 0 || rectsOverlap(boxes[index]!, visible)),
          ),
        }).map((index) => idOf(pages[index]!))
      : [];
  const mayTakePool = laidOut && (!frozen || reached);
  // #33879: on a jump, the pages already live stay, the target (and a
  // pinned page) joins, and the rest of the pool waits for the next frame.
  const takenPool = pacingFocus
    ? wantedPool.filter(
        (id) =>
          keptPoolIds.includes(id) ||
          id === focusTarget ||
          pages[indexOfId(id)]?.pinnedLive === true,
      )
    : wantedPool;
  // #34790: a live page whose place is to go to another, and which is still on
  // screen, stays live until its largest picture is there, so that it is never
  // seen from the one under it. The person waits no longer than a moment for a
  // page they reached for. Put away (#35311), nobody sees it go.
  const leaving =
    touch && mayTakePool && active && !viewHidden
      ? pagesOnScreen(boxes, visible).map((onScreen, index) => {
          const id = idOf(pages[index]!);
          const picture = pictures[index];
          return (
            onScreen &&
            keptPoolIds.includes(id) &&
            !takenPool.includes(id) &&
            picture?.stands === true &&
            picture.under !== null &&
            picturesDrawn[id] !== picture.size.scale
          );
        })
      : [];
  const [leftLate, setLeftLate] = useState(false);
  const leavesSlowly = leaving.includes(true);
  if (!leavesSlowly && leftLate) setLeftLate(false);
  // The reach itself may be over: its page's HTML was read since.
  const hurried =
    leavesSlowly &&
    (reached ||
      takenPool.some(
        (id) => !keptPoolIds.includes(id) && reachedFor[indexOfId(id)],
      ));
  useEffect(() => {
    if (!hurried) return;
    const timer = setTimeout(() => setLeftLate(true), PLAN_PICTURE_OPEN_MS);
    return () => clearTimeout(timer);
  }, [hurried]);
  const takePool = mayTakePool && (!leavesSlowly || leftLate);
  const poolIds =
    takePool && !sameList(takenPool, keptPoolIds) ? takenPool : keptPoolIds;
  const poolKey = poolIds.join("\n");
  useEffect(() => {
    if (!takePool) return;
    explicitRef.current = explicitKey;
    const taken = poolKey ? poolKey.split("\n") : [];
    setKeptPoolIds((current) => (sameList(current, taken) ? current : taken));
  }, [takePool, explicitKey, poolKey]);
  // #33479: the pages whose HTML the host is asked for (`onHtmlWanted`).
  // Held while the canvas moves, unless the person reaches for a page or one
  // is given its picture.
  const htmlWanted = useRef<string | null>(null);
  const picturedKey = pages
    .flatMap((page) => (page.picture ? [idOf(page)] : []))
    .join("\n");
  const htmlWantedOf = useRef("");
  if (
    touch &&
    laidOut &&
    onHtmlWanted &&
    (!frozen || reached || htmlWantedOf.current !== picturedKey)
  ) {
    htmlWantedOf.current = picturedKey;
    const centre = {
      x: visible.x + visible.width / 2,
      y: visible.y + visible.height / 2,
    };
    const away = (index: number) => {
      const box = boxes[index]!;
      return Math.hypot(
        Math.max(box.x - centre.x, 0, centre.x - (box.x + box.width)),
        Math.max(box.y - centre.y, 0, centre.y - (box.y + box.height)),
      );
    };
    const unusable = (page: PlanCanvasPage, index: number) =>
      pictureFailed(page) ||
      pictureRefused(page.picture!.contentSha) ||
      usablePictureSizes(page.picture, {
        contentSha: page.contentSha,
        width: boxes[index]!.width,
        scheme,
      }).length === 0;
    htmlWanted.current = pages
      .map((page, index) => ({ page, index, first: reachedFor[index]! }))
      .filter(
        ({ page, index, first }) =>
          page.picture &&
          (first ||
            index === lookedAt ||
            poolIds.includes(idOf(page)) ||
            changedByPerson(page) ||
            (nearView[index] === true && !pictureStands(index)) ||
            twinNear[index] === true ||
            unusable(page, index)),
      )
      .sort(
        (a, b) =>
          Number(b.first) - Number(a.first) || away(a.index) - away(b.index),
      )
      .map(({ page }) => idOf(page))
      .join("\n");
  }
  const htmlWantedKey = htmlWanted.current;
  const onHtmlWantedRef = useRef(onHtmlWanted);
  onHtmlWantedRef.current = onHtmlWanted;
  useEffect(() => {
    if (htmlWantedKey !== null)
      onHtmlWantedRef.current?.(htmlWantedKey ? htmlWantedKey.split("\n") : []);
  }, [htmlWantedKey]);
  // #32973: rebuilding the same frame on every tab return grows WebContent.
  // Remember only its key on hide. A settled snapshot must still match the
  // source, and the mounted twin must draw something. A tap or keyboard
  // focus clears the deferral in noteUse, even for the last-used page.
  const passiveIndex =
    lowZoom && webkit && poolIds.length === 1 ? indexOfId(poolIds[0]!) : -1;
  const passive = pages[passiveIndex];
  const captured = passive && snapshotOf(passive);
  const resumable =
    passive &&
    hasPageHtml(passive.html) &&
    !passive.pinnedLive &&
    twinSlice[passiveIndex] &&
    controller.focused !== idOf(passive) &&
    linked !== idOf(passive) &&
    madeTap?.id !== idOf(passive) &&
    captured?.settled
      ? pageSizeKey(passive.key, passive.viewport)
      : null;
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (wasActive.current && !active) {
      setDeferredPage(
        resumable &&
          unusedFrame.current === resumable &&
          captured &&
          snapshotDraws(captured) &&
          (deferredPage === resumable ||
            (hasPageHtml(passive?.html) &&
              !hasStartupScript(readPageHtml(passive.html))))
          ? resumable
          : null,
      );
    } else if (deferredPage !== null && deferredPage !== resumable) {
      setDeferredPage(null);
    }
    wasActive.current = active;
  }, [active, deferredPage, captured, resumable, snapshotDraws]);
  // #34790: the page the pool will take is not in it until its HTML is read
  // and the canvas is still.
  const anyReached = reachedFor.some(Boolean);
  pictures.forEach((picture, index) => {
    if (picture)
      picture.opens =
        !leaving[index] &&
        (poolIds.includes(idOf(pages[index]!)) ||
          (anyReached ? reachedFor[index]! : index === lookedAt));
  });
  // #34110: not for ever (`waitTimers`).
  const waitsLive = waitingPages
    .filter((index) => poolIds.includes(idOf(pages[index]!)))
    .map((index) => pages[index]!.key)
    .sort()
    .join("\n");
  useEffect(() => {
    const timers = waitTimers.current;
    const keys = waitsLive ? waitsLive.split("\n") : [];
    for (const [key, { cancel }] of timers)
      if (!keys.includes(key)) {
        cancel();
        timers.delete(key);
      }
    for (const key of keys)
      if (!timers.has(key))
        timers.set(key, { said: false, cancel: endWaitLater(key) });
  }, [waitsLive, endWaitLater]);
  useEffect(() => {
    const timers = waitTimers.current;
    return () => {
      for (const { cancel } of timers.values()) cancel();
      timers.clear();
    };
  }, []);
  const deferFrame = deferredPage !== null && deferredPage === resumable;
  const livePool = pages.map(
    (page, index) =>
      twinBacked[index] === true &&
      poolIds.includes(idOf(page)) &&
      !(deferFrame && index === passiveIndex),
  );

  // #30016: a page whose HTML has a script it would run (a JSX or Mermaid
  // page, a bare root, or a page whose scripts add to what its HTML draws)
  // is baked: one hidden frame at a time, nearest the view first, draws it
  // until it says its DOM settled (loaded) or gives up, and its twin is
  // drawn from that; until then the twin is its HTML's. A page live, or with
  // a DOM a frame of it said (with a mouse, settled or as the person left it),
  // is not baked; the page being baked waits for a settled one. Keyed by the HTML that failed, so a new publish is baked.
  // With a mouse, no hidden frame starts until the pages in the view have their
  // twins: loading a few large pages at once holds up all the others, and theirs
  // came first wherever they are. They start in the very draw that has the last
  // twin (`twinSlice`). Not for ever (`PLAN_BAKES_WAIT_MS`), and never the page
  // under the pointer or in use, which may be about to go live.
  const onScreen = (index: number) =>
    !laidOut || rectsOverlap(boxes[index]!, visible);
  const twinsToDraw =
    !touch &&
    pages.some(
      (_, index) =>
        twinWanted[index] &&
        !twinSlice[index] &&
        !livePool[index] &&
        onScreen(index),
    );
  const twinsMissing =
    twinsToDraw ||
    (!touch &&
      pages.some(
        (page, index) =>
          !twinWanted[index] &&
          page.loading === true &&
          !hasPageHtml(page.html) &&
          onScreen(index),
      ));
  const [bakesWaited, setBakesWaited] = useState(false);
  useEffect(() => {
    if (!twinsMissing) {
      setBakesWaited(false);
      return;
    }
    const timer = setTimeout(() => setBakesWaited(true), PLAN_BAKES_WAIT_MS);
    return () => clearTimeout(timer);
  }, [twinsMissing]);
  // With every twin drawn that can be, nothing draws the canvas by itself: a
  // pointer moved over another page then does, for that page not to wait.
  const bakesWaitForHtml = useRef(false);
  bakesWaitForHtml.current = twinsMissing && !twinsToDraw && !bakesWaited;
  const [, setPointedAnew] = useState(0);
  const mayStartBake = (index: number) =>
    !twinsMissing ||
    bakesWaited ||
    heldPages[index] === true ||
    pointedKey.current === pages[index]!.key;
  const [bakingKey, setBakingKey] = useState<string | null>(null);
  const bakingIndex = pages.findIndex((page) => page.key === bakingKey);
  // #33476: its bake has begun and nothing has finished the page since.
  const unfinished = (page: PlanCanvasPage) =>
    page.html != null && bakeBegun[page.key] === sourceOf(page);
  // #33435: the pages in view baked beside it (`blankBakes`, the blank ones
  // first), as last committed.
  const [keptBlankBakes, setKeptBlankBakes] = useState<string[]>([]);
  // Do not inspect any snapshots while the pool and baker are frozen.
  const needsBake = (page: PlanCanvasPage, index: number) => {
    if (
      !hasPageHtml(page.html) ||
      bakeFailed[page.key] === sourceOf(page) ||
      !twinWanted[index] ||
      pictureStands(index) ||
      livePool[index] ||
      !runsScriptsOf(page.html, keyOfHtml)
    )
      return false;
    const snapshot = snapshotOf(page);
    if (
      !snapshot ||
      snapshot.unsaid ||
      ((lowZoom || !touch) && unfinished(page)) ||
      ((index === bakingIndex || keptBlankBakes.includes(page.key)) &&
        !snapshot.settled) ||
      // (Its place alone draws nothing more: the bake is given it.)
      (!touch && !snapshot.settled && !snapshot.changed)
    )
      return true;
    return !snapshotDraws(snapshot);
  };
  // #33879: a jump draws its page first: no bake starts in its commit.
  if (
    !frozen &&
    !carried &&
    !pacingFocus &&
    (bakingIndex < 0 || !needsBake(pages[bakingIndex]!, bakingIndex))
  ) {
    const next = nearestFirst(
      pages.flatMap((page, index) =>
        !keptBlankBakes.includes(page.key) &&
        mayStartBake(index) &&
        needsBake(page, index)
          ? [index]
          : [],
      ),
    )[0];
    const nextKey = next === undefined ? null : pages[next]!.key;
    if (nextKey !== bakingKey) setBakingKey(nextKey);
  }
  // #33435: the pages with a frame of their own share the live pages' limit
  // (`PLAN_DESKTOP_LIVE_MOST`), which leaves the bake above its place. The live
  // pages come first, then those the person changed or is using, then the
  // nearest. A page keeps its place until the view has moved; none starts while
  // it moves, nor in a jump's commit (#33879).
  const beside = (index: number) =>
    livePool[index] === true && !pages[index]!.pinnedLive;
  const roomBesideLive = Math.max(
    0,
    PLAN_DESKTOP_LIVE_MOST - pages.filter((_, index) => beside(index)).length,
  );
  const viewAt = [visible.x, visible.y, visible.width, visible.height]
    .map(Math.round)
    .join();
  // No frame starts, and none changes hands, meanwhile.
  const held = moving || carried || pacingFocus;
  const nextOwnFrames = (() => {
    if (touch) return [];
    if (!laidOut) return ownFrames;
    const near = mountWindow(boxes, visible);
    const holds = (index: number) =>
      changedPages.includes(idOf(pages[index]!)) || pages[index]!.pinnedLive;
    // One the person changed that settles while the canvas moves keeps its
    // frame until the live pages, held meanwhile, take it with the change.
    const wants = pages.map(
      (page, index) =>
        !livePool[index] &&
        (gaveUp(page) ||
          (ownFrames.includes(page.key) && changedPages.includes(idOf(page)))),
    );
    const kept = ownFrames
      .map((key) => pages.findIndex((page) => page.key === key))
      .filter((index) => index >= 0 && wants[index]);
    const rank = (index: number) =>
      ownFrames.includes(pages[index]!.key) && holds(index)
        ? 0
        : heldPages[index]
          ? 1
          : 2;
    const best = (indexes: number[]) =>
      nearestFirst(indexes).sort((a, b) => rank(a) - rank(b));
    const others = pages.flatMap((_, index) =>
      wants[index] && near[index] && !kept.includes(index) ? [index] : [],
    );
    const order = held
      ? kept
      : ownFramesView === viewAt
        ? [...best(kept), ...best(others)]
        : best([
            ...kept.filter((index) => near[index] || rank(index) === 0),
            ...others,
          ]);
    const counted = order.filter((index) => !pages[index]!.pinnedLive);
    const over = new Set(counted.slice(roomBesideLive));
    return order
      .filter((index) => !over.has(index))
      .map((index) => pages[index]!.key);
  })();
  const nextOwnKey = JSON.stringify(nextOwnFrames);
  const nextOwnView = held ? ownFramesView : viewAt;
  useEffect(() => {
    const keys = JSON.parse(nextOwnKey) as string[];
    setOwnFrames((current) =>
      sameList(current.keys, keys) &&
      (current.view === nextOwnView || keys.length === 0)
        ? current
        : { keys, view: nextOwnView },
    );
  }, [nextOwnKey, nextOwnView]);
  // #33435: with a mouse, two kinds of page in view do not wait their turn:
  // they are baked beside the one above, as many as those leave room for. First
  // those with nothing to show but "Drawing…", then those whose script may add
  // to what they show as they open: they would look finished, and fill in one
  // by one. The rest wait, as loading many large pages at once stalls the
  // canvas. A page keeps its place until its
  // DOM settles or its bake gives up; one that leaves the view before it has
  // said any gives it back. None starts while the canvas moves, nor in a
  // jump's commit (#33879).
  const blankBakes = (() => {
    if (touch || !laidOut || !active || desktopLivePool <= 0) return [];
    const room =
      roomBesideLive -
      pages.filter(
        (page) => nextOwnFrames.includes(page.key) && !page.pinnedLive,
      ).length;
    const inView = (index: number) =>
      rectsOverlap(boxes[index]!, visible) && needsBake(pages[index]!, index);
    const stay = keptBlankBakes.filter((key) => {
      const index = pages.findIndex((page) => page.key === key);
      if (index < 0 || index === bakingIndex) return false;
      if (moving || carried) return !livePool[index];
      return snapshotOf(pages[index]!)
        ? needsBake(pages[index]!, index)
        : inView(index);
    });
    const start = held
      ? []
      : nearestFirst(
          pages.flatMap((page, index) =>
            index !== bakingIndex &&
            !stay.includes(page.key) &&
            mayStartBake(index) &&
            inView(index) &&
            (undrawn[index] || scriptInfoOf(page.html!, keyOfHtml).runsAtStart)
              ? [index]
              : [],
          ),
        )
          .sort((a, b) => Number(undrawn[b]) - Number(undrawn[a]))
          .map((index) => pages[index]!.key);
    return [...stay, ...start].slice(0, Math.max(0, room));
  })();
  const blankBakesKey = JSON.stringify(blankBakes);
  useEffect(() => {
    const next = JSON.parse(blankBakesKey) as string[];
    setKeptBlankBakes((current) => (sameList(current, next) ? current : next));
  }, [blankBakesKey]);
  const blankBakesNow = useRef<[string, string][]>([]);
  blankBakesNow.current = blankBakes
    .filter((key) => !keptBlankBakes.includes(key))
    .flatMap((key) => {
      const page = pages.find((other) => other.key === key);
      const source = page && sourceOf(page);
      return typeof source === "string" ? [[key, source]] : [];
    });
  useLayoutEffect(() => {
    const begun = blankBakesNow.current;
    if (begun.length > 0)
      setBakeBegun((current) => ({ ...current, ...Object.fromEntries(begun) }));
  }, [blankBakesKey]);
  // #33476: below 50% on a touch screen the hidden frame is let go while the
  // canvas moves (or its page is no longer drawn), and starts again once it
  // is still.
  const bakeRuns =
    lowZoom &&
    (frozen || !twinWanted[bakingIndex] || pictureStands(bakingIndex))
      ? -1
      : bakingIndex;
  const bakes = (index: number) =>
    bakeRuns === index || blankBakes.includes(pages[index]!.key);
  const drawsTwin = (index: number) =>
    twinBacked[index] === true &&
    (twinSlice[index] === true ||
      (livePool[index] === true && !pictureStands(index)) ||
      bakes(index));
  useLayoutEffect(() => {
    const had = twinsDrawnRef.current;
    const ids = pages.filter((_, index) => drawsTwin(index)).map(idOf);
    twinsDrawnRef.current = new Set(ids);
    if (touch || !(moving || carried) || ids.every((id) => had.has(id))) return;
    twinFrameRef.current?.cancel();
    twinFrameRef.current = measureTwinFrame(performance.now() - drawBegan);
  });
  // #33879: the next twins (at most `PLAN_TWINS_PER_FRAME`) mount on the
  // next animation frame, not in a commit run straight after this one, so a
  // canvas of cold twins paints between batches. No dependency list: a render
  // React throws away would take the change of one with it. While the canvas
  // moves they come `PLAN_TWIN_ZOOM_GAP_MS` apart, or `PLAN_TWIN_PAN_GAP_MS`
  // when it only pans, however often the pages drawn change meanwhile; once it
  // stops, on the next frame. In a pan a twin that took long is followed by a
  // rest as long (`TwinFrame`).
  const twinsNextKey = pages
    .filter((_, index) => !touch && drawsTwin(index))
    .map(idOf)
    .join("\n");
  useEffect(() => {
    const last = twinsNextRef.current;
    const spaced = moving || carried;
    if (touch) return;
    const was = zoomedRef.current;
    const zoomed =
      zooming ||
      pinching ||
      (spaced && (was.zoomed || was.scale !== drawn.scale));
    zoomedRef.current = { zoomed, scale: drawn.scale };
    const pans = (panning || dragging || carried) && !zoomed;
    const gap = pans ? PLAN_TWIN_PAN_GAP_MS : PLAN_TWIN_ZOOM_GAP_MS;
    if (
      last?.key === twinsNextKey &&
      (last.since === null || (spaced && last.gap === gap))
    )
      return;
    last?.cancel();
    const mount = () => {
      if (twinsNextRef.current !== next) return;
      next.since = null;
      const ids = twinsNextKey ? twinsNextKey.split("\n") : [];
      setTwinsMounted((current) =>
        sameList(Object.keys(current), ids)
          ? current
          : Object.fromEntries(ids.map((id) => [id, true as const])),
      );
    };
    const turn = () => {
      const frame = pans ? twinFrameRef.current : null;
      if (frame?.over === null) {
        frame.waiting = turn;
        next.cancel = () => {
          frame.waiting = null;
        };
        return;
      }
      const left = frame ? frame.over + frame.rest - performance.now() : 0;
      const come = () => afterUpdatesRef.current?.(mount);
      if (left > 0) next.cancel = timeout(come, left);
      else come();
    };
    // Counted from the last twin that came, not from one that went.
    const had = new Set(last?.key.split("\n"));
    const came = twinsNextKey.split("\n").some((id) => !had.has(id));
    const since = spaced
      ? ((came ? null : last?.since) ?? performance.now())
      : null;
    const next = {
      key: twinsNextKey,
      since,
      gap,
      cancel:
        since === null
          ? nextAnimationFrame(turn)
          : timeout(turn, since + gap - performance.now()),
    };
    twinsNextRef.current = next;
  });
  useEffect(
    () => () => {
      twinsNextRef.current?.cancel();
      twinsNextRef.current = null;
      // A canvas hidden and shown again keeps its refs: one that was cancelled
      // never ends, and the next twin would wait for it.
      twinFrameRef.current?.cancel();
      twinFrameRef.current = null;
    },
    [],
  );
  const bakeStarts = touch ? pages[bakeRuns] : undefined;
  const bakeStartsKey = bakeStarts?.key;
  const bakeStartsHtml = pageHtmlSource(bakeStarts?.html);
  useLayoutEffect(() => {
    if (bakeStartsKey === undefined || typeof bakeStartsHtml !== "string")
      return;
    setBakeBegun((current) =>
      current[bakeStartsKey] === bakeStartsHtml
        ? current
        : { ...current, [bakeStartsKey]: bakeStartsHtml },
    );
  }, [bakeStartsKey, bakeStartsHtml]);
  // Keyed by the HTML that failed: a new publish is baked again.
  const onBakeFailed = useCallback(
    (key: string, source: string) => {
      const html = textOf(key, source);
      setSnapshots((current) => {
        if (current[key]?.source !== source) return current;
        const { [key]: failed, ...rest } = current;
        // Where the person left it is not the bake's to drop (#33435).
        return failed?.place && html !== null
          ? {
              ...rest,
              [key]: {
                ...NOTHING_SAID,
                html,
                source,
                scroll: failed.place,
                place: failed.place,
                useHtml: true,
                unsaid: true,
              },
            }
          : rest;
      });
      setBakeFailed((current) =>
        current[key] === source ? current : { ...current, [key]: source },
      );
    },
    [textOf],
  );

  // #30016: a tap on a twin promotes its page and is made again in its
  // frame once that frame is ready.
  const tapStep = useRef(0);
  // #34646: what takes the focus when page `id` is let go while it is typed in
  // (`useTwinTextProxy`): the frame of the page the person went to, for a tap
  // that is still to be made there. A canvas put away leaves it as it is.
  const shownRef = useRef(active);
  shownRef.current = active;
  const tapToMake = useRef<PendingTap | null>(null);
  /** #33435: the mouse's last click, if it was on what takes text in a page's
   *  copy, until the next press or focus move anywhere. */
  const typingStep = useRef<number | null>(null);
  const leftFor = useCallback((id: string) => {
    if (!shownRef.current || usedId.current === id) return false;
    const tap = tapToMake.current;
    if (tap?.id !== usedId.current || tap.opens?.late) return null;
    const key = pagesRef.current.find((each) => idOf(each) === tap.id)?.key;
    // Its frame is in its box, or in the layer of the frames.
    const frames =
      viewportRef.current?.querySelectorAll<HTMLIFrameElement>("iframe") ?? [];
    for (const frame of frames) {
      const at = frame.closest<HTMLElement>(
        "[data-page-key], [data-frame-key]",
      )?.dataset;
      if (at && (at.pageKey ?? at.frameKey) === key) return frame;
    }
    return null;
  }, []);
  // Below 50% on a touch screen a tall page's frame is clipped: it is drawn
  // over the part of the page that was tapped (content px from its top).
  const [clipTops, setClipTops] = useState<Record<string, number>>({});
  const tapTwin = useCallback(
    (
      id: string,
      {
        double,
        mouse = false,
        typing = false,
        ...point
      }: {
        x: number;
        y: number;
        controls?: readonly PageControlTap[];
        double?: boolean;
        mouse?: boolean;
        typing?: boolean;
        keys?: PlanTapKeys;
        on?: ClickedOn | null;
        shot?: number;
      },
    ) => {
      if (fingersRef.current.most > 1) return;
      cancelHover();
      if (!touch) setHoveredPage(id);
      if (touch) setPinnedId(id);
      noteUse(id);
      const doubles = double ? { doubles: tapStep.current } : {};
      tapStep.current += 1;
      typingStep.current = mouse && typing ? tapStep.current : null;
      setClipTops((current) => ({ ...current, [id]: point.y }));
      const page = pagesRef.current.find((each) => idOf(each) === id);
      page?.onReadAgain?.();
      const at = Date.now();
      lastTap.current = { id, at };
      const tap: PendingTap = {
        id,
        ...point,
        at,
        step: tapStep.current,
        ...doubles,
        ...(page
          ? {
              opens: {
                key: page.key,
                contentSha: page.contentSha ?? null,
                source: (!point.controls && sourceOf(page)) || null,
                fit: fitRef.current,
                focused: focusedRef.current,
                focusedSection: focusedSectionRef.current,
                again: !!page.onReadAgain,
                late: false,
                mouse,
              },
            }
          : {}),
      };
      setPendingTap((current) => tapAfter(current, tap));
    },
    [cancelHover, touch, noteUse],
  );
  // #33479, #33904: a tap is kept until its page is live, however slow that
  // is, and made only if the person is still there: where they pan, zoom
  // or go meanwhile, or a page that has changed, is not what they tapped.
  const pendingTap = (() => {
    const opening = madeTap?.opens;
    if (!opening) return madeTap;
    const page = pages.find((each) => idOf(each) === madeTap.id);
    return (!active && opening.source === null) ||
      page?.key !== opening.key ||
      (page.contentSha ?? null) !== opening.contentSha ||
      (opening.source !== null &&
        !!page.html &&
        sourceOf(page) !== opening.source) ||
      (controller.view.fit && !opening.fit) ||
      (controller.focused && controller.focused !== opening.focused) ||
      (controller.focusedSectionId &&
        controller.focusedSectionId !== opening.focusedSection) ||
      (!!page.onReadAgain && !opening.again)
      ? null
      : madeTap;
  })();
  tapToMake.current = pendingTap;
  const readUnderWay =
    pendingTap?.opens?.again === true &&
    !pages.find((each) => idOf(each) === pendingTap.id)?.onReadAgain;
  // Forgotten in a commit of its own: one set while rendering would throw the
  // render away (#33879).
  useEffect(() => {
    if (madeTap && !pendingTap)
      setPendingTap((current) => (current === madeTap ? null : current));
    else if (pendingTap?.opens && readUnderWay)
      setPendingTap((current) =>
        current === pendingTap
          ? { ...pendingTap, opens: { ...pendingTap.opens!, again: false } }
          : current,
      );
  }, [madeTap, pendingTap, readUnderWay]);
  // A canvas put away for a moment still owes the tap; one the person comes
  // back to later does not.
  useEffect(() => {
    if (active) return;
    return () =>
      setPendingTap((current) =>
        current && Date.now() - current.at > PLAN_TAP_REPLAY_MS
          ? null
          : current,
      );
  }, [active]);
  const openingStep = pendingTap?.opens ? pendingTap.step : null;
  const leftAt = pendingTap?.opens?.left ? pendingTap.at : null;
  useEffect(() => {
    if (leftAt === null) return;
    const timer = window.setTimeout(
      () =>
        setPendingTap((current) =>
          current?.opens?.left && current.at === leftAt ? null : current,
        ),
      leftAt + PLAN_TAP_REPLAY_MS - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [leftAt]);
  useEffect(() => {
    if (openingStep === null) return;
    const timer = window.setTimeout(
      () =>
        setPendingTap((current) =>
          current?.step === openingStep && current.opens
            ? {
                ...current,
                before: undefined,
                opens: { ...current.opens, late: true },
              }
            : current,
        ),
      PLAN_TAP_OPEN_MS,
    );
    const leave = () => moveOn();
    const drop = () =>
      setPendingTap((current) => (current?.opens ? null : current));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) drop();
    };
    // Around the canvas, as in the composer over it: the page would take the
    // focus back from there.
    const onDown = (event: PointerEvent) => {
      if (!event.composedPath().includes(viewportRef.current!)) leave();
    };
    window.addEventListener("pointerdown", onDown, true);
    gestureBus.addEventListener("gesture", leave);
    window.addEventListener("popstate", drop);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", onDown, true);
      gestureBus.removeEventListener("gesture", leave);
      window.removeEventListener("popstate", drop);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [openingStep, gestureBus, moveOn]);
  // #33435: what is typed while such a click waits is meant for the page: it
  // is no key of the canvas, nor of what the canvas is in (Edit's E).
  useEffect(() => {
    const onLeave = () => {
      typingStep.current = null;
    };
    const onKey = (event: KeyboardEvent) => {
      const tap = tapToMake.current;
      const viewport = viewportRef.current;
      const tab = event.key === "Tab";
      if (
        !tap?.opens ||
        tap.opens.late ||
        // A click more than the canvas keeps (`tapAfter`) is a later step.
        tap.step > (typingStep.current ?? -1) ||
        !shownRef.current ||
        !viewport ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (!tab &&
          ((event.key.length !== 1 && !TYPING_KEYS.has(event.key)) ||
            ownsKeys(event)))
      )
        return;
      // Not what the person has gone to beside the canvas.
      const at = event.target;
      if (
        at instanceof Node &&
        !viewport.contains(at) &&
        !at.contains(viewport)
      )
        return;
      if (tab)
        setPendingTap((current) =>
          current?.step === tap.step ? { ...current, tabbed: true } : current,
        );
      // The field the canvas types in goes on from there itself.
      if (tab && ownsKeys(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("pointerdown", onLeave, true);
    window.addEventListener("focusin", onLeave, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onLeave, true);
      window.removeEventListener("focusin", onLeave, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
  // Made, or given up: the next one's turn. `all`: the ones after it go too.
  const onTapDone = useCallback((step: number, all = false) => {
    // At once: a key pressed before the next render is not kept for it.
    if (tapToMake.current?.step === step) tapToMake.current = null;
    setPendingTap((current) => {
      if (current?.step === step) return null;
      const at = current?.before?.findIndex((each) => each.step === step);
      if (!current?.before || at === undefined || at < 0) return current;
      return all ? null : { ...current, before: current.before.slice(at + 1) };
    });
  }, []);
  const tapAllowed = useCallback(() => fingersRef.current.most <= 1, []);
  // #33479: a tap on a page's note makes it smaller, or ends it. The second
  // tap of a double tap would be on what it covered, which the person has not
  // seen yet: where it was keeps the taps for a moment (px in the scroller).
  const [noteBox, setNoteBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const onNoteTap = useCallback(
    (note: HTMLElement) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const at = viewport.getBoundingClientRect();
      const box = note.getBoundingClientRect();
      // What its page's edge cuts off covered nothing.
      const cut = note.parentElement!.getBoundingClientRect();
      const left = Math.max(box.left, cut.left);
      const top = Math.max(box.top, cut.top);
      setNoteBox({
        left: left - at.left - viewport.clientLeft + viewport.scrollLeft,
        top: top - at.top - viewport.clientTop + viewport.scrollTop,
        width: Math.min(box.right, cut.right) - left,
        height: Math.min(box.bottom, cut.bottom) - top,
      });
    },
    [viewportRef],
  );
  useEffect(() => {
    if (!noteBox) return;
    const timer = window.setTimeout(() => setNoteBox(null), PLAN_NOTE_TAP_MS);
    return () => window.clearTimeout(timer);
  }, [noteBox]);
  // On a fine pointer, the page the pointer rests on. #33435: only a pointer
  // that moves reaches for a page: one that a pan or a zoom slid under a
  // still pointer stays a twin until the pointer moves.
  const pointerRef = useRef({ boxes, drawn, pages, frozen });
  pointerRef.current = { boxes, drawn, pages, frozen: frozen || moving };
  const pointAt = useCallback((clientX: number, clientY: number) => {
    const { boxes: laid, drawn: view, pages: list } = pointerRef.current;
    const rect = viewportRef.current?.getBoundingClientRect();
    const point = {
      x: (clientX - (rect?.left ?? 0) - view.x) / (view.scale || 1),
      y: (clientY - (rect?.top ?? 0) - view.y) / (view.scale || 1),
    };
    const over =
      list[pagesNearPointer(laid, point, view.scale, 0)[0]?.index ?? -1];
    setHoveredPage(over ? (over.id ?? over.key) : null);
  }, []);
  const restPointer = useCallback(
    (clientX: number, clientY: number) => {
      hoverTimer.current = window.setTimeout(() => {
        hoverTimer.current = null;
        if (pointerRef.current.frozen) return;
        pointAt(clientX, clientY);
      }, PLAN_HOVER_PROMOTE_MS);
    },
    [pointAt],
  );
  settleMotionRef.current = () => commitMotion(true);
  const lastMove = useRef<{ x: number; y: number } | null>(null);
  // It went into a frame since, which hears its moves.
  const inFrame = useRef(false);
  const onCanvasPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch") return;
      const clientX = event.clientX;
      const clientY = event.clientY;
      // A browser can send the pointer's place again when the canvas slid
      // under it: that is not a move. Nor is the first place it sends after a
      // wheel over a frame, where the canvas had not heard the pointer.
      const last = lastMove.current;
      const same = last?.x === clientX && last.y === clientY;
      lastMove.current = { x: clientX, y: clientY };
      if (!same) inFrame.current = false;
      if (pointerUnheard.current) {
        pointerUnheard.current = false;
        return;
      }
      if (slid.current && same) return;
      slid.current = false;
      const over =
        (event.target as Element).closest<HTMLElement>("[data-page-key]")
          ?.dataset.pageKey ?? null;
      if (over !== pointedKey.current) {
        pointedKey.current = over;
        if (over !== null && bakesWaitForHtml.current)
          setPointedAnew((count) => count + 1);
      }
      // The rest starts over, also while a pan or a zoom settles: the next
      // step of one cancels it (`markGesture`).
      cancelHover();
      if (event.buttons !== 0) return;
      restPointer(clientX, clientY);
    },
    [restPointer, cancelHover],
  );
  // A pointer that comes to rest in a live page's frame, which hears its
  // moves from then on, points at that page (#33435): a page live as the
  // canvas opens is not let go under it. Not one the canvas slid under it.
  const onCanvasPointerOver = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!(event.target instanceof HTMLIFrameElement)) return;
      const wasInFrame = inFrame.current;
      inFrame.current = true;
      pointedKey.current = null;
      cancelHover();
      const { clientX, clientY } = event;
      const last = lastMove.current;
      // Not heard since it went into another: where it was is not known.
      const same = wasInFrame || (last?.x === clientX && last.y === clientY);
      if (pointerUnheard.current || (slid.current && same)) return;
      if (event.pointerType === "touch" || event.buttons !== 0) return;
      restPointer(clientX, clientY);
    },
    [cancelHover, restPointer],
  );
  // #33478: the pages far from the view that this render leaves out of the
  // document (`leavesFarOut`), at any zoom, so that crossing 50% mounts none.
  // Never one in use, live or being drawn, the first or the last, nor the one
  // before or after a page that is in it: the keyboard finds its next stop.
  // Before the canvas is laid out, and while its host gives it no room, the
  // pages in the document are those that were.
  const leftOut = (() => {
    if (!leavesFarOut) return pages.map(() => false);
    if (!laidOut)
      return pages.map((page) => leavable(page) && !memoryOf(page).mounted);
    const inWindow = documentWindow(boxes, visible, drawn.scale, 2);
    const focused =
      typeof document === "undefined"
        ? undefined
        : document.activeElement?.closest<HTMLElement>(
            "[data-page-key], [data-frame-key]",
          )?.dataset;
    const focusedKey = focused?.pageKey ?? focused?.frameKey;
    const stays = pages.map((page, index) => {
      const id = idOf(page);
      return (
        inWindow[index] ||
        !leavable(page) ||
        page.pinnedLive === true ||
        livePool[index] ||
        bakes(index) ||
        nextOwnFrames.includes(page.key) ||
        near[index] ||
        pageDrag?.index === index ||
        memoryOf(page).toolbarHeld ||
        page.key === focusedKey ||
        id === activePageId ||
        id === controller.focused ||
        id === linked
      );
    });
    const last = pages.length - 1;
    return stays.map(
      (on, index) =>
        !on &&
        index !== 0 &&
        index !== last &&
        !stays[index - 1] &&
        !stays[index + 1],
    );
  })();
  // #33879: recorded after the commit, never set while rendering (which
  // threw that render away).
  const nearKey = touch && laidOut ? near.map(Number).join("") : null;
  useEffect(() => {
    if (nearKey === null) return;
    const next = [...nearKey].map((on) => on === "1");
    setTouchLive((current) =>
      current.length === next.length &&
      current.every((on, index) => on === next[index])
        ? current
        : next,
    );
  }, [nearKey]);
  const inViewIndex = laidOut ? pageInView(boxes, visible) : -1;
  // What a scroll position decides: the window (its live frames and its
  // "Tap to load" placeholders), the page in view and, on a touch screen,
  // which pages on it have still to be drawn: below 50% a twin the cap kept a
  // box, as soon as there is room for it (#33476), and a page a picture
  // stands for whose HTML is still to come (#33478). A page drawn already
  // changes nothing as it enters or leaves, so the canvas does not render.
  // And the pages left out of the document a screen before they are in view.
  const bits = (list: boolean[]) => list.map((on) => (on ? 1 : 0)).join("");
  const windowKey = (rect: ReturnType<typeof visibleContent>) => {
    const at = framesAt(rect);
    const onScreen = lowZoom || pacesTwins ? pagesOnScreen(boxes, rect) : [];
    const twins = lowZoom
      ? cappedTwins(
          onScreen.map(
            (on, index) =>
              on && twinBacked[index] === true && !pictureStands(index),
          ),
          rect,
        ).map((on, index) => on && !twinSlice[index])
      : [];
    const drawnFrom = onScreen.map(
      (on, index) =>
        on &&
        pictureStands(index) &&
        waitsForHtml(pages[index]!, index) &&
        !picturesReady[idOf(pages[index]!)],
    );
    const missing = leavesFarOut
      ? documentWindow(boxes, rect, drawn.scale, 1).map(
          (on, index) => on && leftOut[index]!,
        )
      : [];
    return `${bits(at.live)}|${bits(at.tapToLoad)}|${pageInView(boxes, rect)}|${bits(twins)}|${bits(drawnFrom)}|${bits(missing)}`;
  };
  const currentKey = laidOut ? windowKey(visible) : "";
  const windowAt = useRef<(scroll: { left: number; top: number }) => string>(
    () => "",
  );
  windowAt.current = (scroll) => windowKey(visibleAt(scroll));
  // #33478: where the pictures' tiles are drawn follows the scroll itself:
  // each page mounts its own as they come near, with no render of the canvas.
  const scrolledTo = useRef<{
    at: { left: number; top: number };
    view: string;
  } | null>(null);
  useLayoutEffect(() => {
    if (!laidOut || viewHidden) return;
    const last = scrolledTo.current;
    pictureViewport.set(
      !reader && last?.view === drawnKey ? visibleAt(last.at) : visible,
    );
  });
  // The page in view, or null once the canvas is laid out and none is (the
  // view rests between pages): no page's new content then moves the view.
  const inViewPage = pages[inViewIndex];
  const inView = inViewPage ? (inViewPage.id ?? inViewPage.key) : null;
  const onPageInViewRef = useRef(onPageInView);
  onPageInViewRef.current = onPageInView;
  useLayoutEffect(() => {
    if (laidOut) onPageInViewRef.current?.(inView);
  }, [laidOut, inView]);
  // #31248: every page with any of its box in view, as one key so the
  // report goes out only when the set changes.
  const pagesInViewKey = laidOut
    ? pages
        .flatMap((page, index) => {
          const box = boxes[index];
          return box &&
            box.x < visible.x + visible.width &&
            visible.x < box.x + box.width &&
            box.y < visible.y + visible.height &&
            visible.y < box.y + box.height
            ? [page.id ?? page.key]
            : [];
        })
        .join("\n")
    : null;
  const onPagesInViewRef = useRef(onPagesInView);
  onPagesInViewRef.current = onPagesInView;
  useEffect(() => {
    if (pagesInViewKey !== null)
      onPagesInViewRef.current?.(
        pagesInViewKey ? pagesInViewKey.split("\n") : [],
      );
  }, [pagesInViewKey]);

  // #33475: what is on screen, for a host that listens (`canvasState.ts`).
  useReportPlanCanvasState(
    viewportRef,
    active && laidOut && !viewHidden
      ? { zoom: drawn.scale, pages: pages.length, touch }
      : null,
  );

  // #11401: the view that shows a page, as the canvas is laid out now. A
  // held controller asks for it; one made by hand is focused here.
  const ownFocuser = useRef<PageFocuser | null>(null);
  const focuser = controller.focuser ?? ownFocuser;
  focuser.current = (id) => {
    if (isSectionFocus(id)) {
      const section = layout.sections?.find(
        ({ name, pages: held }) =>
          sectionFocusId(name, held[0]! >= finalCount) === id,
      );
      if (!laidOut || !section) return null;
      const measureKeys = pages.map((page) =>
        pageSizeKey(idOf(page), page.viewport),
      );
      return {
        view: sectionView(
          section.bounds,
          {
            ...metrics,
            contentWidth: layout.width,
            contentHeight: layout.height,
            insetRight,
          },
          touch,
        ),
        measured: measureKeys.every((key) => measuredPages[key] === true),
        measureKey: id,
        measureKeys,
      };
    }
    const index = pages.findIndex((page) => (page.id ?? page.key) === id);
    const box = boxes[index];
    const measureKey = pageSizeKey(id, pages[index]?.viewport);
    return laidOut && box
      ? {
          // The content as laid out now: a page that has just said its
          // size has grown it before the canvas measures it again.
          view: focusView(
            box,
            {
              ...metrics,
              contentWidth: layout.width,
              contentHeight: layout.height,
              insetRight,
            },
            touch,
          ),
          measured: measuredPages[measureKey] === true,
          measureKey,
        }
      : null;
  };
  const heldFocusPage = controller.focusPage;
  // After this render has laid out the page's measured box (#11401).
  const refocus = controller.refocus ?? null;
  const refocusPage = controller.refocusPage;
  useEffect(() => {
    if (refocus !== null) refocusPage?.(refocus);
  }, [refocus, refocusPage]);
  // A page's `#cp-page:` link: only ever one of this canvas's own pages.
  const onFocusPage = useCallback(
    (id: string) => {
      if (heldFocusPage) return heldFocusPage(id);
      const next = ownFocuser.current?.(id);
      if (next) update(() => next.view);
    },
    [heldFocusPage, update],
  );

  const hiddenViewport = useRef(null);
  const nativeScroll = useNativeScrollPan({
    viewportRef: reader && !reading ? hiddenViewport : viewportRef,
    ops: PLAN_OPS,
    update,
    view: correction ?? controller.view,
    scale: drawn.scale,
    metrics: scrollMetrics,
    touch,
    pendingScroll: nativePending,
  });

  // #22281: a page dragged by its label. `pageDrag` is what is drawn: the
  // page's place before (content px) and where it is now; `dragRef` is the
  // gesture. A touch press waits `planPagePressMs()` before it picks the page
  // up; moving sooner pans the canvas instead.
  // A move can move the content's origin (below).
  const originRef = useRef(layout.origin);
  const carrying = pageDrag !== null;
  useEffect(() => {
    if (carrying) {
      cancelHover();
      sayGesture();
    }
  }, [carrying, cancelHover, sayGesture]);
  const dragRef = useRef<{
    index: number;
    id: string;
    pointerId: number;
    mode: "press" | "drag" | "pan";
    grab: { x: number; y: number };
    from: { x: number; y: number };
    at: { x: number; y: number };
    client: { x: number; y: number };
    timer: number | null;
    frame: number | null;
    detach: () => void;
  } | null>(null);
  const moveRef = useRef(onMovePage);
  moveRef.current = onMovePage;
  const latest = useRef({
    layout: finalLayout,
    layoutInput: layoutInput.slice(0, finalCount),
    pages,
    scale: drawn.scale,
  });
  latest.current = {
    layout: finalLayout,
    layoutInput: layoutInput.slice(0, finalCount),
    pages,
    scale: drawn.scale,
  };
  // The content's own px under a point on screen, as it is drawn now.
  const contentPoint = useCallback((clientX: number, clientY: number) => {
    const rect = contentRef.current?.getBoundingClientRect();
    const scale = latest.current.scale || 1;
    return rect
      ? { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale }
      : { x: 0, y: 0 };
  }, []);
  const follow = useCallback(() => {
    const drag = dragRef.current;
    if (!drag || drag.mode !== "drag") return;
    const point = contentPoint(drag.client.x, drag.client.y);
    drag.at = { x: point.x - drag.grab.x, y: point.y - drag.grab.y };
    setPageDrag({ index: drag.index, from: drag.from, at: drag.at });
  }, [contentPoint]);
  // Near the canvas's edge, the canvas pans under the page each frame.
  const edgePan = useCallback(() => {
    const drag = dragRef.current;
    const viewport = viewportRef.current;
    if (!drag || drag.mode !== "drag" || !viewport) return;
    const rect = viewport.getBoundingClientRect();
    // A canvas with no size (hidden, not laid out) has no edge to pan at.
    if (rect.width === 0 || rect.height === 0) {
      drag.frame = requestAnimationFrame(edgePan);
      return;
    }
    const push = (low: number, high: number, at: number) => {
      if (at < low + PAGE_DRAG_EDGE)
        return -Math.ceil(
          (Math.min(PAGE_DRAG_EDGE, low + PAGE_DRAG_EDGE - at) /
            PAGE_DRAG_EDGE) *
            PAGE_DRAG_EDGE_SPEED,
        );
      if (at > high - PAGE_DRAG_EDGE)
        return Math.ceil(
          (Math.min(PAGE_DRAG_EDGE, at - (high - PAGE_DRAG_EDGE)) /
            PAGE_DRAG_EDGE) *
            PAGE_DRAG_EDGE_SPEED,
        );
      return 0;
    };
    const sx = push(rect.left, rect.right, drag.client.x);
    const sy = push(rect.top, rect.bottom, drag.client.y);
    if (sx !== 0 || sy !== 0) {
      if (touch) viewport.scrollBy(sx, sy);
      else update((current, m) => panBy(current, m, -sx, -sy));
      follow();
    }
    drag.frame = requestAnimationFrame(edgePan);
  }, [touch, update, follow]);
  const pickUp = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.mode = "drag";
    setPageDrag({ index: drag.index, from: drag.from, at: drag.at });
    drag.frame = requestAnimationFrame(edgePan);
  }, [edgePan]);
  const endPageDrag = useCallback((commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.detach();
    if (drag.timer !== null) window.clearTimeout(drag.timer);
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    setPageDrag(null);
    const record = moveRef.current;
    if (!commit || drag.mode !== "drag" || !record) return;
    const { layout: laid, layoutInput: input, pages: list } = latest.current;
    const page = list[drag.index];
    const was = laid.positions[drag.index];
    if (!page || !was) return;
    // Null: no free spot within the canvas's range; the page goes back.
    const move = movePage(input, laid, drag.index, drag.at);
    if (
      !move ||
      samePlacement(move.placement, {
        x: was.x + laid.origin.x,
        y: was.y + laid.origin.y,
      })
    )
      return;
    const idOf = (each: PlanCanvasPage) => each.id ?? each.key;
    const shown: Record<
      string,
      {
        placement: { x: number; y: number };
        base: { x: number; y: number } | null;
      }
    > = {
      [drag.id]: { placement: move.placement, base: page.placement ?? null },
    };
    for (const carried of move.carried) {
      const each = list[carried.index];
      if (each)
        shown[idOf(each)] = {
          placement: carried.placement,
          base: each.placement ?? null,
        };
    }
    followOrigin.current = true;
    setMoves((current) => ({ ...current, ...shown }));
    const putBack = () => {
      followOrigin.current = true;
      setMoves((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([id, entry]) =>
              !shown[id] ||
              !samePlacement(entry.placement, shown[id].placement),
          ),
        ),
      );
    };
    record(drag.id, {
      placement: move.placement,
      carried: move.carried.flatMap((carried) => {
        const each = list[carried.index];
        return each
          ? [
              {
                id: idOf(each),
                placement: carried.placement,
                from: carried.from,
              },
            ]
          : [];
      }),
    }).then((ok) => {
      if (!ok) putBack();
    }, putBack);
  }, []);
  const grabPage = useCallback(
    (index: number, event: ReactPointerEvent<HTMLElement>) => {
      const page = latest.current.pages[index];
      // A draft (#31179) is never moved: it has no published position.
      const at = latest.current.layout.positions[index];
      if (!moveRef.current || !page || !at || dragRef.current) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      // The label's own links are theirs.
      if ((event.target as Element).closest("a,button")) return;
      event.stopPropagation();
      event.preventDefault();
      const label = event.currentTarget;
      try {
        label.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the engine no longer tracks: the window still hears it.
      }
      const point = contentPoint(event.clientX, event.clientY);
      const onMove = (moved: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag || moved.pointerId !== drag.pointerId) return;
        const last = drag.client;
        drag.client = { x: moved.clientX, y: moved.clientY };
        if (drag.mode === "press") {
          if (Math.hypot(moved.clientX - start.x, moved.clientY - start.y) < 8)
            return;
          drag.mode = "pan";
          if (drag.timer !== null) window.clearTimeout(drag.timer);
          drag.timer = null;
        }
        if (drag.mode === "pan") {
          // The label takes no native touch scroll (`touch-none`): a swipe
          // that starts on it pans the canvas by hand.
          viewportRef.current?.scrollBy(
            last.x - moved.clientX,
            last.y - moved.clientY,
          );
          return;
        }
        follow();
      };
      const onUp = (up: PointerEvent) => {
        if (up.pointerId === dragRef.current?.pointerId) endPageDrag(true);
      };
      const onCancel = (cancel: PointerEvent) => {
        if (cancel.pointerId === dragRef.current?.pointerId) endPageDrag(false);
      };
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        endPageDrag(false);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      const start = { x: event.clientX, y: event.clientY };
      dragRef.current = {
        index,
        id: page.id ?? page.key,
        pointerId: event.pointerId,
        mode: "press",
        grab: { x: point.x - at.x, y: point.y - at.y },
        from: at,
        at,
        client: start,
        timer: null,
        frame: null,
        detach: () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
          window.removeEventListener("keydown", onKey, true);
        },
      };
      if (event.pointerType === "touch") {
        dragRef.current.timer = window.setTimeout(() => {
          const drag = dragRef.current;
          if (drag?.mode !== "press") return;
          drag.timer = null;
          pickUp();
        }, planPagePressMs());
      } else {
        pickUp();
      }
    },
    [contentPoint, follow, pickUp, endPageDrag],
  );
  // Recording stops (Edit off) or the canvas goes: any drag ends, unrecorded.
  const movable = onMovePage !== undefined;
  useEffect(() => {
    if (!movable) endPageDrag(false);
  }, [movable, endPageDrag]);
  useEffect(() => () => endPageDrag(false), [endPageDrag]);
  // The pages' bounding box starts at its top-left page, so a move can move
  // the content's origin: the view follows it, so no other page jumps.
  useLayoutEffect(() => {
    const before = originRef.current;
    originRef.current = layout.origin;
    const following = followOrigin.current;
    followOrigin.current = false;
    if (!following) return;
    const ox = layout.origin.x - before.x;
    const oy = layout.origin.y - before.y;
    if (ox === 0 && oy === 0) return;
    if (touch)
      viewportRef.current?.scrollBy(-ox * drawn.scale, -oy * drawn.scale);
    else
      // At the scale of the view it starts from: a wheel zoom still drawn
      // is committed first (#30796), at a scale this render has not seen.
      update((current, m) => {
        const scale = resolveView(current, m).scale;
        return {
          ...current,
          x: current.x + ox * scale,
          y: current.y + oy * scale,
        };
      });
    // Only what a move changes; `drawn.scale` and `update` are read as they are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.origin.x, layout.origin.y, moves]);

  // Chromium can drop a transform change to a cross-origin frame (made
  // while it loads, or mid-wheel) and keep mapping presses into it through
  // the old transform until the next change. Once the view has been still
  // for a moment, and once a page has loaded (its first size), the scale is
  // redrawn a hair off for two frames, which resends the whole transform.
  // Only in Chromium (#11454): in WebKit a new scale re-rasterises the
  // frames' tiles, so the scale is never redrawn there; the view still
  // settles on the same schedule.
  const [chromium] = useState(isChromium);
  // On a touch screen the pan is a native scroll, which Chromium maps into
  // the frames itself (a tap after a scroll lands where it should); only a
  // new scale is a transform change.
  const viewKey = touch
    ? `${drawn.scale}`
    : `${drawn.x}:${drawn.y}:${drawn.scale}`;
  const {
    nudge,
    settled,
    request: onLoaded,
  } = useTransformNudge(viewKey, pinching || zooming || panning);

  const dotsImage = "radial-gradient(currentColor 1px, transparent 1.5px)";
  const drawnScale = drawn.scale * (nudge && chromium ? 1.0001 : 1);
  // #32973: a composited descendant of a Static Twin can make WebKit
  // rasterize the entire transformed canvas at device resolution. Below
  // 50%, scale each page about its own origin instead. Its contents still
  // lay out at their original width. A pinch drives the layers together.
  // #33478: but for one that starts with pages drawn from pictures: those
  // stay as they are laid out, and the pinch draws the change (`flatPinch`).
  if (!pinching)
    flatPinch.current =
      separatePages && lowZoom && pictures.some((each) => each?.stands)
        ? drawnScale
        : 0;
  const pageScale =
    separatePages && lowZoom && (!pinching || flatPinch.current > 0)
      ? drawnScale
      : 1;
  groundRef.current = {
    size: `${dots}px ${dots}px`,
    position: `${extents.left + shiftX}px ${extents.top + shiftY}px`,
  };
  // On a touch screen the content and the frames' layer are drawn alike.
  const touchContentStyle: CSSProperties = {
    left: extents.left + shiftX,
    top: extents.top + shiftY,
    width: layout.width,
    height: layout.height,
    // A pinch draws the transform itself (`usePanZoomInput`).
    ...(pinching
      ? { willChange: "transform" }
      : { transform: `scale(${drawnScale})` }),
    transformOrigin: "0 0",
  };
  const touchPagesStyle: CSSProperties =
    pageScale === 1
      ? touchContentStyle
      : {
          left: touchContentStyle.left,
          top: touchContentStyle.top,
          width: 0,
          height: 0,
          zIndex: 0,
          // Replace any transform written directly during a pinch.
          ...(pinching
            ? { willChange: "transform", transformOrigin: "0 0" }
            : { transform: "none" }),
        };
  return (
    <div
      ref={viewportRef}
      data-testid="plan-canvas"
      data-plan-canvas
      // Its sideways drags pan it: a closed phone drawer does not open from
      // one (useRailSwipe); the drawer's edge still does.
      data-rail-swipe-ignore
      // Pans by itself; never one of the column's sideways scrollers.
      data-allow-x-scroll
      data-scale={drawn.scale}
      data-deferred-preview={(!active && deferFrame && !holdsEdit) || undefined}
      data-fit={controller.view.fit || undefined}
      data-settled={settled || undefined}
      data-touch={touch || undefined}
      data-pinching={pinching || undefined}
      data-page-dragging={pageDrag !== null || undefined}
      onPointerDown={touch ? undefined : onPointerDown}
      onPointerMove={
        touch
          ? undefined
          : (event) => {
              onPointerMove(event);
              onCanvasPointerMove(event);
            }
      }
      // #33435: a pointer that left the canvas, or went into a page's frame,
      // rests on no page it passed.
      onPointerLeave={
        touch
          ? undefined
          : () => {
              inFrame.current = false;
              pointedKey.current = null;
              cancelHover();
            }
      }
      onPointerOver={touch ? undefined : onCanvasPointerOver}
      onPointerUp={touch ? undefined : endDrag}
      onPointerCancel={touch ? undefined : endDrag}
      onDoubleClick={onDoubleClick}
      onClickCapture={() => {
        // Momentum can queue another pan between pointer-down and click.
        if (wheelOrigin.current) commitMotion(true);
      }}
      onPointerDownCapture={(event) => {
        pressStart.current = { x: event.clientX, y: event.clientY };
      }}
      onClick={(event) => {
        // A page's own click stops at its box; this is the empty canvas's.
        const start = pressStart.current;
        if (
          start &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4
        )
          return;
        pressPage(null);
      }}
      onScroll={(event) => {
        const viewport = event.currentTarget;
        if (
          reader &&
          (!reading || !viewport.clientWidth || !viewport.clientHeight)
        )
          return;
        const at = {
          left: viewport.scrollLeft - shiftX,
          top: viewport.scrollTop - shiftY,
        };
        if (reader?.layout.current) {
          const layout = reader.layout.current;
          const next = readerViewAtScroll(controller.view, layout.metrics, at);
          layout.view = next;
          // Freeze the displayed scale on the first real swipe, before a
          // publication can change Fit and before the scroll settles.
          if (controller.view.fit && !next.fit)
            update((current) => (current.fit ? next : current));
        }
        nativeScroll(viewport);
        if (!touch) return;
        scrolledTo.current = { at, view: drawnKey };
        if (laidOut) pictureViewport.set(visibleAt(at));
        // A finger moving the canvas (not a scroll from script, nor iOS
        // bringing a focused field into view) is a pan. Its pointer is
        // cancelled once the pan starts; its touch (`data-touching`, from
        // the pan-zoom's own touch count) is not.
        const touching =
          fingersRef.current.down.size > 0 ||
          viewport.hasAttribute("data-touching");
        if (touching) sayGesture();
        markMoving();
        if (reader) {
          swiping.current ||= touching;
          pendingScroll.current = at;
        }
        if (liveScroll === null || windowAt.current(at) !== currentKey)
          setTouchScroll({ at, view: drawnKey });
      }}
      className={cx(
        "cpc-canvas",
        // A finger down on the canvas itself keeps the pages' frames from
        // taking the next one, as the grab sheet does off a touch screen: a
        // second finger over a page is then the canvas's, and the two pinch.
        touch ? "cpc-canvas--touch" : "cpc-canvas--mouse",
        // #33435: twins as layers of their own, only in WebKit (`canvas.css`).
        !touch && webkit && "cpc-canvas--twin-layers",
        !touch &&
          (dragging ? "cpc-grabbing" : spaceHeld ? "cpc-grab" : undefined),
      )}
      style={
        touch
          ? {
              touchAction: pinching ? "none" : "pan-x pan-y",
              overflowAnchor: reader ? "none" : undefined,
            }
          : {
              backgroundImage: dotsImage,
              // #30796: a held pan or zoom draws these itself.
              ...(zooming || panning
                ? {}
                : {
                    backgroundSize: `${dots}px ${dots}px`,
                    backgroundPosition: `${drawn.x}px ${drawn.y}px`,
                  }),
            }
      }
    >
      <AfterUpdates runRef={afterUpdatesRef} />
      <div
        ref={contentRef}
        data-testid="plan-canvas-content"
        className="cpc-layer"
        style={
          touch
            ? touchPagesStyle
            : {
                width: layout.width,
                height: layout.height,
                // #30796: a held pan or zoom draws the transform itself
                // until it settles (`usePanZoomInput`).
                ...(zooming || panning
                  ? {}
                  : {
                      transform: `translate(${drawn.x}px, ${drawn.y}px) scale(${drawnScale})`,
                    }),
                transformOrigin: "0 0",
              }
        }
      >
        {band && scratchpad ? (
          <ScratchpadArea
            band={band}
            scale={drawn.scale}
            pageScale={pageScale}
            title={scratchpad.title}
            detail={scratchpad.detail}
            onToggle={toggleScratchpad}
          />
        ) : null}
        {layout.sections?.map((section) => {
          const id = sectionFocusId(
            section.name,
            section.pages[0]! >= finalCount,
          );
          const room = laidOut
            ? sectionHeadingRoom(
                section,
                layout,
                boxes,
                scrollMetrics,
                drawn.scale,
                touch,
              )
            : Infinity;
          return section.box ? (
            <SectionArea
              key={id}
              section={section}
              box={section.box}
              scale={drawn.scale}
              pageScale={pageScale}
              room={room}
              reach={
                touch && laidOut
                  ? sectionTouchReach(
                      section,
                      boxes,
                      drawn.scale,
                      room,
                      layout.scratchpad && section.pages[0]! >= finalCount
                        ? scratchpadHeaderTop(layout.scratchpad, drawn.scale) +
                            SCRATCHPAD_HEADER / drawn.scale
                        : undefined,
                    )
                  : 0
              }
              toolbar={section.boxToolbar ? toolbarRightReserve(touch) : 0}
              allowed={tapAllowed}
              onFit={() => onFocusPage(id)}
            />
          ) : null;
        })}
        {pages.map((page, index) =>
          leftOut[index] ? null : (
            <CanvasPage
              // A new declared viewport starts the page's frame afresh
              // (#11392): its next measurement decides its width, as for a
              // page that never had one.
              key={pageSizeKey(page.key, page.viewport)}
              page={page}
              memory={memoryOf(page)}
              position={layout.positions[index] ?? { x: 0, y: 0 }}
              pageScale={pageScale}
              // #22281: a carried page keeps its frame wherever it is carried.
              // Below 50% on a touch screen (#23116) the budget alone decides:
              // a carried page that is not live is carried as its placeholder.
              // #30849: a canvas its host hides mounts no live frame, except
              // a page being edited, whose edits live in it.
              mounted={
                (active || page.pinnedLive === true) &&
                (twinBacked[index] || hasOwnFrame[index]
                  ? livePool[index] === true ||
                    bakes(index) ||
                    nextOwnFrames.includes(page.key)
                  : waitsForHtml(page, index)
                    ? false
                    : (pageDrag?.index === index && !lowZoom) ||
                      (near[index] ?? true))
              }
              // #23116: on a touch screen, a titled "Tap to load" placeholder
              // instead of an empty box.
              tapToLoad={
                !engineExcluded[index] &&
                ((frames.tapToLoad[index] ?? false) ||
                  (waiting[index] ?? false) ||
                  (lowZoom && pageDrag?.index === index))
              }
              waiting={waiting[index] ?? false}
              // #25260: where its "Tap to load" title is drawn, the top of
              // the part of its box on screen.
              shown={
                laidOut && boxes[index]
                  ? shownPart(boxes[index]!, visible)
                  : null
              }
              // #33479: and of that, what no floating composer covers.
              clear={
                laidOut && boxes[index]
                  ? shownPart(boxes[index]!, {
                      ...visible,
                      height:
                        visible.height - metrics.insetBottom / drawn.scale,
                    })
                  : null
              }
              layered={touch}
              frameLayer={frameLayer}
              toolbarsLayer={toolbarsLayer}
              // #31247: on a touch screen, a page far from the view (past the
              // keep window) mounts no toolbar, and so no observer, unless it
              // is the one in use (edited, carried, pressed, focused, linked).
              toolbarKept={
                !touch ||
                !laidOut ||
                (kept[index] ?? true) ||
                page.pinnedLive === true ||
                pageDrag?.index === index ||
                activePageId === (page.id ?? page.key) ||
                controller.focused === (page.id ?? page.key) ||
                (linked !== null && linked === (page.id ?? page.key))
              }
              onTapToLoad={loadPage}
              onFrameDone={onFrameDone}
              maxHeight={
                touch
                  ? twinBacked[index] || listed[index]!.length > 0
                    ? touchMaxHeight
                    : frameHeightFor(
                        sizes[pageSizeKey(page.id ?? page.key, page.viewport)]
                          ?.width ?? startSize(page).width,
                      )
                  : undefined
              }
              engine={page.html !== undefined || waitsForHtml(page, index)}
              // #31247: on a touch screen a twin never fades in: an opacity
              // animation in the scaled content makes WebKit draw all of it
              // at full device resolution.
              fadeTwin={!reducedMotion && !touch}
              undrawn={undrawn[index]}
              twin={
                drawsTwin(index)
                  ? {
                      html: twinHtml[index]!,
                      scroll: snapshotOf(page)?.useHtml
                        ? (snapshotOf(page)?.scroll ?? null)
                        : null,
                      shot: snapshotOf(page)?.useHtml
                        ? snapshotOf(page)?.shot
                        : undefined,
                    }
                  : null
              }
              restore={(() => {
                const snapshot = snapshotOf(page);
                return snapshot?.useHtml ? snapshot : null;
              })()}
              copy={touch ? null : (snapshotOf(page) ?? null)}
              kitGroups={kitGroupsOf(twinHtml[index] ?? null, keyOfHtml)}
              onKitState={onKitState}
              flatTwin={touch && webkit && lowZoom}
              picture={pictures[index] ?? null}
              listedSize={laidOut ? listedSizeOf(page, listed[index]!) : null}
              pictureStore={pictureStore}
              pictureViewport={pictureViewport}
              onPictureReady={onPictureReady}
              onPictureDrawn={onPictureDrawn}
              onPictureFail={onPictureFail}
              // #33476: below 50% on a touch screen, a read page with no twin
              // is a box of its paper.
              boxed={lowZoom && twinBacked[index] === true}
              baking={twinBacked[index] === true && bakes(index)}
              unfinished={touch && unfinished(page)}
              kept={
                touch ||
                snapshotOf(page)?.settled === true ||
                snapshotOf(page)?.changed === true
              }
              // While frozen even a completed bake stays mounted. Let the
              // baker inspect its snapshot before restarting the deadline.
              onBakeFailed={frozen || carried ? undefined : onBakeFailed}
              moving={moving}
              onSnapshot={onSnapshot}
              onScrolled={onScrolled}
              onLeftInUse={onLeftInUse}
              unusedFrame={touch && webkit ? unusedFrame : undefined}
              pendingTap={
                pendingTap && pendingTap.id === (page.id ?? page.key)
                  ? pendingTap
                  : null
              }
              onTapDone={onTapDone}
              onTwinTap={tapTwin}
              leftFor={leftFor}
              onNoteTap={onNoteTap}
              onTwinReach={noteUse}
              onPointerLeft={onPointerLeft}
              onTwinHover={onTwinHover}
              onFrameFocus={onFrameFocus}
              onFrameChanged={onFrameChanged}
              tapAllowed={tapAllowed}
              gestures={gestureBus}
              frameClip={(() => {
                if (!touch || !twinBacked[index] || !boxes[index]) return null;
                const box = boxes[index]!;
                const whole = rasterCost(box, touchMaxHeight, pixelRatio);
                if (whole <= budget) return null;
                const clip = Math.min(box.height, frameHeightFor(box.width));
                const tapped = clipTops[page.id ?? page.key] ?? 0;
                const top = Math.max(
                  0,
                  Math.min(box.height - clip, Math.round(tapped - clip / 2)),
                );
                return clip < box.height ? { top, height: clip } : null;
              })()}
              onSize={onSize}
              baseWidth={baseWidth}
              fillHeight={startSize(page).height}
              scale={drawn.scale}
              fallbackMs={fallbackMs}
              stillLoadingMs={stillLoadingMs ?? planStillLoadingMs()}
              paused={viewHidden}
              putAway={!active || viewHidden}
              onLoaded={onLoaded}
              onMeasured={onMeasured}
              onFocusPage={onFocusPage}
              linked={linked !== null && linked === (page.id ?? page.key)}
              labelRoom={rooms[index] ?? Infinity}
              toolbar={barPlaces[index] ?? "outside"}
              toolbarRevealed={
                page.pinnedLive === true ||
                (touch && activePageId === (page.id ?? page.key))
              }
              coarse={touch}
              onToolbarSize={onToolbarSize}
              onPress={pressPage}
              wheelOrigin={touch ? undefined : wheelOrigin}
              onWheel={panWheel}
              onGesture={gesture}
              onPinch={pinch}
              viewportPoint={viewportPoint}
              movable={
                onMovePage !== undefined && !pinching && index < finalCount
              }
              onGrab={grabPage}
              index={index}
              lifted={
                pageDrag?.index === index
                  ? { x: pageDrag.at.x, y: pageDrag.at.y }
                  : null
              }
            />
          ),
        )}
        {pageDrag ? (
          // Where the dragged page was, until it is dropped.
          <div
            data-testid="plan-canvas-drag-origin"
            aria-hidden="true"
            className="cpc-drag-origin"
            style={{
              ...pagePosition(pageDrag.from, pageScale),
              width: boxes[pageDrag.index]?.width ?? 0,
              height: boxes[pageDrag.index]?.height ?? 0,
              borderWidth: 2 / drawn.scale,
            }}
          />
        ) : null}
      </div>
      {touch ? (
        // #23116: the pages' frames, beside the content and drawn at its
        // place and scale, each over its page's box. WebKit puts a frame on a
        // layer of its own, and so a transformed parent too, and draws that
        // parent's own painting at full device resolution whatever its
        // scale: with the frames in the content, the pages' boxes, labels and
        // placeholders cost 1/zoom² as much. Here the layer paints nothing.
        // It is here at every zoom, so no frame ever changes parent (which
        // reloads it).
        <div
          ref={frameLayerCallback}
          data-testid="plan-canvas-frames"
          className="cpc-layer cpc-frames"
          style={touchContentStyle}
        />
      ) : null}
      {touch ? (
        // #31247: the toolbars of the pages whose frames are in the frames'
        // layer, over it, at the same place and scale. The frames' layer
        // stays empty of anything that paints (a toolbar in it made WebKit
        // back the whole layer at full device resolution); this one holds
        // no frame, and no size of its own, so only its toolbars are drawn.
        <div
          ref={toolbarsLayerCallback}
          data-testid="plan-canvas-toolbars"
          className="cpc-layer cpc-toolbars"
          style={{ ...touchContentStyle, width: 0, height: 0 }}
        />
      ) : null}
      {noteBox ? (
        // Over the frames and their toolbars, for a page that opens under the
        // finger; a pan or a pinch from it is the canvas's.
        <div
          data-testid="plan-canvas-note-taps"
          aria-hidden="true"
          className="cpc-note-taps"
          style={noteBox}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        />
      ) : null}
      {!touch && (spaceHeld || dragging) ? (
        <div data-testid="plan-canvas-grab" className="cpc-sheet" />
      ) : null}
      {pageDrag ? (
        // The frames take no pointer while a page is carried over them.
        <div
          data-testid="plan-canvas-page-drag-sheet"
          className="cpc-sheet cpc-grabbing"
        />
      ) : null}
      {!touch && scratchpad && scratchpadBelowView(band, drawn, metrics) ? (
        <ScratchpadHint
          title={scratchpad.title}
          count={band!.count}
          bottom={metrics.insetBottom}
          onOpen={() => toggleScratchpad(true)}
        />
      ) : null}
      {/* How much of the canvas's end the floating composer covers. */}
      <div ref={insetRef} aria-hidden="true" className="cpc-end-inset" />
      {/* On a touch screen, the scroll extents: the scaled pages and their
          room, and no wider than the canvas while the pages fit it. After
          the pages, so switching modes never remounts their frames. */}
      {touch ? (
        <div
          ref={sizerRef}
          data-testid="plan-canvas-sizer"
          aria-hidden="true"
          className="cpc-sizer"
          style={{
            // #22281: a page carried past the pages' end, right or down,
            // scrolls the canvas on; the ground reaches it too.
            width: pageDrag
              ? carriedWidth(
                  extents,
                  extents.left +
                    (pageDrag.at.x + (boxes[pageDrag.index]?.width ?? 0)) *
                      drawn.scale +
                    CANVAS_PAD,
                )
              : extents.fitsWidth
                ? "100%"
                : extents.width,
            height: pageDrag
              ? Math.max(
                  extents.height,
                  extents.top +
                    (pageDrag.at.y + (boxes[pageDrag.index]?.height ?? 0)) *
                      drawn.scale +
                    CANVAS_PAD,
                )
              : extents.height,
            backgroundImage: dotsImage,
            backgroundSize: `${dots}px ${dots}px`,
            backgroundPosition: groundRef.current.position,
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * #34777: a section's faint box behind its pages, and above them its heading:
 * the name, how many pages it has and a Fit mark. Like the Scratchpad's, both
 * are drawn at the screen's size whatever the zoom, and only the heading takes
 * a pointer. Pressing it shows the whole section.
 *
 * A mouse press on it starts no pan. A finger's pan or pinch from it is the
 * canvas's (`allowed` is false after a pinch), and fits nothing. The press
 * takes the focus itself, as a button in WebKit does not: typing in a page
 * then ends with its text kept, before the view leaves that page (#34646).
 */
function SectionArea({
  section,
  box,
  scale,
  pageScale,
  room,
  reach,
  toolbar,
  allowed,
  onFit,
}: {
  section: CanvasSection;
  box: CanvasRect;
  scale: number;
  pageScale: number;
  /** The most the heading may take across, in screen px. */
  room: number;
  /** How far above itself it takes a finger's tap, in screen px. */
  reach: number;
  /** What a side toolbar at the box's right edge takes, in screen px. */
  toolbar: number;
  allowed: () => boolean;
  onFit: () => void;
}) {
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const top = sectionHeaderTop(box, at);
  const count = section.pages.length;
  const pages = `${count} ${count === 1 ? "page" : "pages"}`;
  return (
    <div
      data-testid="plan-canvas-section"
      data-section={section.name}
      className="cpc-section"
      style={{
        left: (box.x - SECTION_OUTSET / at) * pageScale,
        top: top * pageScale,
        width: box.width * at + 2 * SECTION_OUTSET + toolbar,
        height: (box.y + box.height - top) * at + SECTION_OUTSET,
        transform: `scale(${pageScale / at})`,
        transformOrigin: "0 0",
      }}
    >
      <button
        type="button"
        data-testid="plan-canvas-section-heading"
        aria-label={`Fit ${section.name}, ${pages}`}
        title={section.name}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          // A key's click counts no presses.
          if (event.detail !== 0 && !allowed()) return;
          event.currentTarget.focus({ preventScroll: true });
          onFit();
        }}
        className="cpc-section-heading"
        style={{
          left: SECTION_OUTSET,
          top: -reach,
          height: SECTION_HEADER + reach,
          paddingTop: reach,
          maxWidth: Number.isFinite(room) ? room : undefined,
        }}
      >
        <span className="cpc-section-title">{section.name}</span>
        <span className="cpc-section-count">{pages}</span>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="cpc-section-fit">
          <path
            d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
}

/**
 * #31179: the Scratchpad's band behind its drafts: a faint dashed outline and
 * tint, and at its top-left a header that folds it ("⌄ Scratchpad · drafts on
 * this machine"; folded, "› Scratchpad · 2 drafts on this machine", the band's
 * one line). It is drawn at the screen's size whatever the zoom, as a page's
 * label is: placed in content px, counter-scaled, so its outline stays one
 * pixel and its header page-title size. It takes no pointer but its header's,
 * so the drafts and the canvas under it are pressed as ever.
 */
function ScratchpadArea({
  band,
  scale,
  pageScale,
  title,
  detail,
  onToggle,
}: {
  band: ScratchpadBand;
  scale: number;
  pageScale: number;
  title: string;
  detail: string;
  onToggle: (open: boolean) => void;
}) {
  const at = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const top = scratchpadHeaderTop(band, at);
  const height = band.open
    ? (band.draftsTop + band.draftsHeight - top) * at + SCRATCHPAD_OUTSET
    : SCRATCHPAD_HEADER;
  const name = `${title} · ${detail}`;
  return (
    <div
      data-testid="plan-canvas-scratchpad"
      data-open={band.open || undefined}
      data-count={band.count}
      className={cx("cpc-scratchpad", !band.open && "cpc-scratchpad--folded")}
      style={{
        left: (-SCRATCHPAD_OUTSET / at) * pageScale,
        top: top * pageScale,
        width: band.width * at + 2 * SCRATCHPAD_OUTSET,
        height,
        transform: `scale(${pageScale / at})`,
        transformOrigin: "0 0",
      }}
    >
      <button
        type="button"
        data-testid="plan-canvas-scratchpad-header"
        aria-expanded={band.open}
        aria-label={name}
        title={band.open ? "Fold the Scratchpad" : "Unfold the Scratchpad"}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onToggle(!band.open);
        }}
        className="cpc-scratchpad-header"
        style={{ height: SCRATCHPAD_HEADER }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="cpc-scratchpad-chevron"
          style={{ transform: band.open ? "rotate(90deg)" : undefined }}
        >
          <path
            d="M6 4l4 4-4 4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="cpc-scratchpad-title">{title}</span>
        <span className="cpc-scratchpad-detail">· {detail}</span>
      </button>
    </div>
  );
}

/**
 * #31179: a folded Scratchpad below what the canvas shows is announced at
 * the canvas's foot, above the composer's cover: "› Scratchpad · 2 drafts
 * below". Pressing it unfolds the band, which pans to it, as its header does.
 * Off a touch screen only: there the scroll's extents already reach it.
 */
function ScratchpadHint({
  title,
  count,
  bottom,
  onOpen,
}: {
  title: string;
  count: number;
  bottom: number;
  onOpen: () => void;
}) {
  const below = `${count} ${count === 1 ? "draft" : "drafts"} below`;
  return (
    <button
      type="button"
      data-testid="plan-canvas-scratchpad-hint"
      aria-label={`${title} · ${below}`}
      title="Unfold the Scratchpad"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className="cpc-scratchpad-hint"
      style={{ bottom: bottom + CANVAS_PAD / 2, height: SCRATCHPAD_HEADER }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        className="cpc-scratchpad-chevron"
      >
        <path
          d="M6 4l4 4-4 4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="cpc-scratchpad-title">{title}</span>
      <span className="cpc-scratchpad-detail">· {below}</span>
    </button>
  );
}

function pagePosition(
  { x, y }: { x: number; y: number },
  scale: number,
): CSSProperties {
  return scale === 1
    ? { left: x, top: y }
    : {
        // Match the live layer's order. WebKit rounds layout offsets, so
        // setting left/top after scaling can expose a seam at fractional zoom.
        left: 0,
        top: 0,
        transform: `scale(${scale}) translate(${x}px, ${y}px)`,
        transformOrigin: "0 0",
      };
}

type FrameState =
  | { kind: "measuring" }
  | { kind: "fallback" }
  | { kind: "sized"; height: number; widened: number | null };

/**
 * #33478: what a page is drawn from that its component alone knows, held by
 * the canvas while the page is out of the document (`leftOut`), so that it
 * comes back as it was. The component writes it as it goes; the rest of a
 * page's state (its DOM, its size said, its picture) is the canvas's already.
 */
interface PageMemory {
  /** It is in the document now. */
  mounted: boolean;
  state: FrameState;
  /** The size the page last drew at, under an earlier key or canvas. */
  known: PageSize | null;
  /** The height its twin reads `vh` at. */
  reference: number;
  /** That was taken before the canvas had a size (#36159). */
  referenceProvisional: boolean;
  /** The canvas width a frame of the page's HTML said its size at. */
  frameSizedAt: number | null;
  /** Which HTML that was: its key, never the text. This record outlives the
   *  page's place in the document, and a sweep passes every page there is. */
  sizedHtml: string | null | undefined;
  /** The listing its size was last taken from, or held against. */
  pictured: string | null;
  /** What said the size it has now (null: nothing has). */
  sizedBy: "listing" | "preview" | "frame" | null;
  /** The colour its twin painted. */
  paper: string | null;
  /** The host's states given to it last. */
  kitState: string | null;
  /** Its toolbar has the focus or an open menu. */
  toolbarHeld: boolean;
  /** The fields the person changed in it (#33634), and the key of the HTML
   *  they were changed in: given back to no other. Kept here too, as the
   *  canvas drops a page's DOM when its host lets the HTML go. */
  fields: { of: string; list: PlanField[] } | null;
  /** None are given back until the page says them again: it was reset, or
   *  can't say them. */
  fieldsLost: boolean;
  /** Whether what was typed is there again in a new frame (#34168). */
  typedCheck: TypedCheck;
  /** Whether its still copy misses what its live page shows (#36475). */
  restCheck: RestCheck;
  /** What the person typed on its picture and no frame has had yet. */
  typedAhead: PlanTypedAhead[];
  drawings: EarlyDrawings;
}

const newPageMemory = (
  known: PageSize | null,
  reference: number,
): PageMemory => ({
  mounted: false,
  state: { kind: "measuring" },
  known,
  reference,
  referenceProvisional: false,
  frameSizedAt: null,
  sizedHtml: undefined,
  pictured: null,
  sizedBy: null,
  paper: null,
  kitState: null,
  toolbarHeld: false,
  fields: null,
  fieldsLost: false,
  typedCheck: new TypedCheck(),
  restCheck: new RestCheck(),
  typedAhead: [],
  drawings: noDrawings(),
});

/** Whether a page may be out of the document: one whose HTML the canvas has,
 *  or is given later. The state of any other is its frame's alone. */
const leavable = (page: PlanCanvasPage) =>
  hasPageHtml(page.html) || page.loading === true || !!page.onReadAgain;

/** `pages`, each that declares no viewport given the one its HTML says it was
 *  drawn for (`pageHtmlScreenViewport`), or said when it last had any. The
 *  same array when none does. */
function withScreens(
  pages: PlanCanvasPage[],
  screens: Map<string, PageViewport | null>,
): PlanCanvasPage[] {
  let found = false;
  const drawn = pages.map((page) => {
    if (page.viewport) return page;
    const said = pageHtmlScreenViewport(page.html);
    if (said !== undefined) screens.set(page.key, said);
    const viewport = said ?? screens.get(page.key) ?? null;
    if (!viewport) return page;
    found = true;
    return { ...page, viewport };
  });
  return found ? drawn : pages;
}

/** What names the HTML the page has: a snapshot, a failed bake and a size
 *  said are each of one. */
const sourceOf = (page: PlanCanvasPage) => pageHtmlSource(page.html);

/** The width of its own a page is known by; 0 when it has none. */
const ownWidthOf = (known: PageSize | null) =>
  known && !known.fits ? known.width : 0;

/** The size a page is drawn at, from what is known of it. */
function drawnPageSize({
  viewport,
  baseWidth,
  fillHeight,
  maxHeight,
  memory: { state, known },
}: {
  viewport: PageViewport | null;
  baseWidth: number;
  fillHeight: number;
  maxHeight?: number;
  memory: Pick<PageMemory, "state" | "known">;
}): PageSize {
  const start = state.kind === "measuring" ? known : null;
  return {
    width: viewport
      ? viewport.width
      : Math.max(
          baseWidth,
          state.kind === "sized" ? (state.widened ?? 0) : ownWidthOf(start),
        ),
    // Held to `maxHeight` before the page has said its size too (#23116):
    // below 50% the budget costs the frame at its clip, and a frame still
    // loading, or one that never says, is drawn at that cost, not past it.
    height: viewport?.height
      ? Math.min(viewport.height, maxHeight ?? viewport.height)
      : state.kind === "sized"
        ? planFrameHeight(state.height, maxHeight !== undefined, maxHeight)
        : Math.min(start?.height ?? fillHeight, maxHeight ?? Infinity),
  };
}

/** The state of a page that a twin or a picture says is of this size. */
function stateOfSize(
  current: FrameState,
  size: PageSize,
  declared: boolean,
  baseWidth: number,
): FrameState {
  const widened =
    current.kind === "sized" && current.widened !== null
      ? current.widened
      : !declared && size.width > baseWidth + 1
        ? size.width
        : null;
  return current.kind === "sized" &&
    current.height === size.height &&
    current.widened === widened
    ? current
    : { kind: "sized", height: size.height, widened };
}

/** Whether what a page's frame says is wider than the canvas's `baseWidth`.
 *  A page is never narrower than its frame, so one that fitted a frame wider
 *  than that (it measured before a phone was turned, #35954) says nothing of
 *  its own width. Unless that frame was drawn at the width the page is known
 *  by (`knownWidth`, 0 for none): it may be the page's own. */
const saysWider = (
  { width, frameWidth = 0 }: { width: number; frameWidth?: number },
  baseWidth: number,
  knownWidth: number,
) =>
  width > baseWidth + 1 &&
  (width > frameWidth + 1 || frameWidth <= knownWidth + 1);

/** Whether a frame has said the page's size at this canvas width: no twin's
 *  or picture's own measure replaces it. */
const sizedByFrame = (sizedAt: number | null, baseWidth: number) =>
  sizedAt !== null && Math.abs(sizedAt - baseWidth) <= 1;

const sizedHtmlKey = (html: PlanCanvasPage["html"]) =>
  typeof html === "string" ? planHtmlKey(html) : pageHtmlSource(html);

/** The canvas width a frame of this very HTML said its size at, if one has
 *  and nothing has said another since. */
const frameSizeHeld = (
  { frameSizedAt, sizedHtml, sizedBy }: PageMemory,
  html: PlanCanvasPage["html"],
): number | null =>
  frameSizedAt !== null &&
  sizedBy === "frame" &&
  sizedHtml === sizedHtmlKey(html)
    ? frameSizedAt
    : null;

/** Keeps that width, and of which HTML. A page whose HTML its host let go
 *  (#33479) has nothing newer to say than what is kept. */
function keepFrameSize(
  memory: PageMemory,
  sizedAt: number | null,
  html: PlanCanvasPage["html"],
): void {
  if (sizedAt === null && html === undefined) return;
  memory.frameSizedAt = sizedAt;
  memory.sizedHtml = sizedAt === null ? undefined : sizedHtmlKey(html);
}

/** The fields the person changed in this very HTML (#33634). */
const fieldsHeld = (
  { fields }: PageMemory,
  html: PlanCanvasPage["html"],
): PlanField[] | null =>
  fields && fields.of === sizedHtmlKey(html) ? fields.list : null;

/** A listing: the same height listed for new content is a new one. */
const listingOf = (page: PlanCanvasPage, { width, height }: PageSize) =>
  `${page.picture?.contentSha}:${width}x${height}`;

/** Whether a page takes its size from its listing now, in the document or out
 *  of it: from each listing once, and again where its preview has said another
 *  since and its picture can be what is drawn. */
const takesListing = (
  { pictured, sizedBy }: PageMemory,
  listing: string,
  drawable: boolean,
) => pictured !== listing || (drawable && sizedBy === "preview");

/** A page out of the document takes its size from its picture as it would in
 *  it (`takesListing`), never over a frame's word. */
function sizeFromPicture(
  memory: PageMemory,
  page: PlanCanvasPage,
  size: PageSize,
  baseWidth: number,
  drawable: boolean,
): void {
  const listing = listingOf(page, size);
  if (!takesListing(memory, listing, drawable)) return;
  memory.pictured = listing;
  if (sizedByFrame(frameSizeHeld(memory, page.html), baseWidth)) return;
  memory.frameSizedAt = null;
  memory.sizedBy = "listing";
  memory.state = stateOfSize(
    memory.state,
    size,
    Boolean(page.viewport),
    baseWidth,
  );
}

/** What stands for the snapshot of a page that has said none (#33435). */
const NOTHING_SAID: Omit<PlanDomSnapshot, "html"> = {
  kitStates: { state: [], tab: [], panel: [], details: [] },
  scroll: { x: 0, y: 0, inner: [] },
  width: null,
  height: null,
};

/** Whether a page is anywhere but at its top: drawn there, not as its picture
 *  or its HTML has it (#33435). */
const isScrolled = (scroll: PlanScrollState | undefined): boolean =>
  scroll !== undefined &&
  (scroll.x !== 0 ||
    scroll.y !== 0 ||
    scroll.inner.some(({ top, left }) => top !== 0 || left !== 0));

/**
 * One page: its label, and its frame at the page's own size. The frame
 * takes the canvas's width until the page says it is wider, then widens to
 * that once. A page with a declared viewport (#11392) is exactly its width,
 * never widened, and exactly its height when it gives one.
 */
function CanvasPageCard({
  page,
  position,
  pageScale,
  mounted,
  memory,
  maxHeight,
  onSize,
  baseWidth,
  fillHeight,
  scale,
  fallbackMs,
  stillLoadingMs,
  paused,
  putAway,
  onLoaded,
  onMeasured,
  onFocusPage,
  linked = false,
  labelRoom = Infinity,
  toolbar = "outside",
  toolbarRevealed = false,
  coarse = false,
  onToolbarSize,
  onPress,
  wheelOrigin,
  onWheel,
  onGesture,
  onPinch,
  viewportPoint,
  movable = false,
  onGrab,
  index = 0,
  lifted = null,
  tapToLoad = false,
  waiting = false,
  shown = null,
  clear = null,
  onTapToLoad,
  onFrameDone,
  layered = false,
  frameLayer = null,
  toolbarsLayer = null,
  toolbarKept = true,
  engine = false,
  fadeTwin = true,
  undrawn = false,
  twin = null,
  restore = null,
  kitGroups = null,
  onKitState,
  flatTwin = false,
  picture = null,
  listedSize = null,
  pictureStore,
  pictureViewport,
  onPictureReady,
  onPictureDrawn,
  onPictureFail,
  boxed = false,
  baking = false,
  unfinished = false,
  kept = true,
  onBakeFailed,
  moving,
  onSnapshot,
  onScrolled,
  onLeftInUse,
  unusedFrame,
  pendingTap = null,
  copy = null,
  onTapDone,
  onTwinTap,
  leftFor = () => false,
  onNoteTap,
  onTwinReach,
  onPointerLeft,
  onTwinHover,
  onFrameFocus,
  onFrameChanged,
  tapAllowed,
  frameClip = null,
  gestures = null,
}: {
  /** #30096: the canvas's gestures (a pan, a pinch, a wheel, a carried
   *  page), each of which ends the page's proxy field. */
  gestures?: PlanGestureBus | null;
  page: PlanCanvasPage;
  pageScale: number;
  /** #30016: the page takes part in the twin engine (it was given `html`,
   *  a string or null): its frame says its DOM, and is drawn over its twin. */
  engine?: boolean;
  /** #30586: a twin that mounts where its "Drawing…" placeholder was fades
   *  in over it; false (reduced motion), it is drawn at once. */
  fadeTwin?: boolean;
  /** #33435: its twin draws nothing yet (its script draws it): it shows its
   *  placeholder until the twin, or its own frame, draws. */
  undrawn?: boolean;
  /** #30016: its Static Twin, drawn under its frame (and in its place when
   *  it has none): the HTML or snapshot, and the snapshot's scroll and
   *  number. */
  twin?: {
    html: string | PlanPageHtml;
    scroll: PlanScrollState | null;
    shot?: number;
  } | null;
  /** #30016: what a new frame of this page is given back: the kit's parts,
   *  the scroll and the changed fields (#33634) its last frame had. */
  restore?: Pick<
    PlanDomSnapshot,
    "html" | "settled" | "look" | "kitStates" | "scroll" | "fields" | "place"
  > | null;
  /** #34653: with a mouse, what its still copy looks like. */
  copy?: Pick<PlanDomSnapshot, "settled" | "paint"> | null;
  /** #30658: its state groups as its twin's HTML shows them: its strip's,
   *  until its frame says its own. */
  kitGroups?: PlanKitGroup[] | null;
  /** #30658: a state was chosen in its strip (or Reset). */
  onKitState?: (page: PlanCanvasPage, change: PlanKitStateChange) => void;
  /** #30016: its frame is the Baker's: drawn hidden until the page says its
   *  DOM, never shown. */
  baking?: boolean;
  /** #33476: on a touch screen, no frame of it has settled, nor been used,
   *  since its bake began. */
  unfinished?: boolean;
  /** #33435: with a mouse, what is held of it is finished, or holds a change
   *  of the person's: a document that takes its place is not started again. */
  kept?: boolean;
  /** #33476: its twin asks touch WebKit for no layers (`setTwinFlat`). */
  flatTwin?: boolean;
  /** #33478: the picture it is drawn from now, or null. */
  picture?: CanvasPicture | null;
  /** Its size as its picture lists it, though the picture cannot be drawn. */
  listedSize?: PageSize | null;
  pictureStore: PictureStore;
  pictureViewport: PictureViewport;
  /** Whether all of its picture near the view is on screen. */
  onPictureReady?: (id: string, ready: boolean) => void;
  onPictureDrawn?: (id: string, scale: number | null) => void;
  onPictureFail?: (id: string, picture: PlanPagePicture) => void;
  /** #33476: with neither twin nor frame, it draws a box in its paper's
   *  colour, not "Drawing…": its HTML is read, it is only out of
   *  view, or past the cap. */
  boxed?: boolean;
  onBakeFailed?: (key: string, html: string) => void;
  /** A pan, a zoom or a drag is moving the canvas. */
  moving: boolean;
  unusedFrame?: MutableRefObject<string | null>;
  /** #33479: its frame went so soon after it was used that what changed in it
   *  may not have been said (`PLAN_USE_UNSAID_MS`). */
  onLeftInUse?: (key: string) => void;
  onSnapshot?: (
    key: string,
    source: string | null | undefined,
    snapshot: PlanDomSnapshot,
    useHtml: boolean,
    bakeDone: boolean,
    /** The person pressed, focused or changed something in its frame. */
    used: boolean,
    /** Its DOM, scroll or fields are not as its frame said first. */
    differs: boolean,
    /** Its frame says they changed something in it. */
    saidChanged: boolean,
    /** It draws what the page went on from before its finished copy. */
    behind: boolean,
    /** The document it is of (`nextLoad`). */
    load: number,
    /** The person pressed or typed in its frame: nothing its page did. */
    acted: boolean,
  ) => void;
  /** #33435: where the person scrolled its page to. */
  onScrolled?: (
    key: string,
    source: string | null | undefined,
    scroll: PlanScrollState,
  ) => void;
  /** #30016: a tap on its twin for its frame to make again. */
  pendingTap?: PendingTap | null;
  onTapDone?: (step: number, all?: boolean) => void;
  /** #30016: its twin was tapped (one finger, not a swipe), at a point in
   *  the page (CSS px from its top-left). `double`: the second press of a
   *  double click. `mouse`: a mouse's click. `typing`: on what takes text.
   *  `keys`: those held in it. */
  onTwinTap?: (
    id: string,
    point: {
      x: number;
      y: number;
      controls?: readonly PageControlTap[];
      double?: boolean;
      mouse?: boolean;
      typing?: boolean;
      keys?: PlanTapKeys;
      on?: ClickedOn | null;
      shot?: number;
    },
  ) => void;
  /** What takes the focus of its text proxy when it is let go. */
  leftFor?: (id: string) => HTMLIFrameElement | null | false;
  /** #33479: the note it shows was tapped. */
  onNoteTap?: (note: HTMLElement) => void;
  /** #30016: its twin was reached for without a point: focused (Tab, a
   *  screen reader) or pressed with Enter or Space. */
  onTwinReach?: (id: string) => void;
  /** #33435: the pointer left its frame, whose page had changed under it. */
  onPointerLeft?: (id: string) => void;
  onTwinHover?: (id: string) => void;
  /** #30016: its frame's page said its window gained the focus (`true`), or
   *  its frame went (`false`). Null: that window lost it, maybe to another
   *  app, so the page keeps its place. `typing`: a field that takes text has
   *  the focus in the page (#33634). */
  onFrameFocus?: (
    id: string,
    focused: boolean | null,
    typing?: boolean,
  ) => void;
  /** #33435: its frame holds what the person typed or changed
   *  (`true`), or that frame went or has a new document (`false`). */
  onFrameChanged?: (id: string, changed: boolean) => void;
  /** Whether a tap now is one (no second finger down on the canvas). */
  tapAllowed?: () => boolean;
  /** #30016: on a touch screen below 50%, the part of a tall page its frame
   *  covers (content px from its top): the frame alone would cost more than
   *  the budget. */
  frameClip?: { top: number; height: number } | null;
  /** #25260: the part of its box on screen, in content px from its
   *  top-left (`shownPart`), or null: its "Tap to load" title is drawn at
   *  the top of it, else at the box's top. */
  shown?: CanvasRect | null;
  /** #33479: as `shown`, less what the canvas's floating composer covers
   *  (its end inset): where the page says that it is opening. */
  clear?: CanvasRect | null;
  /** #23116: on a touch screen its frame is drawn in the canvas's frames'
   *  layer (`frameLayer`), over its box, not in it; until that layer is
   *  there, it draws none. */
  layered?: boolean;
  frameLayer?: HTMLElement | null;
  /** #31247: on a touch screen, the frame-free layer over the frames' layer
   *  where its toolbar is drawn while its frame is in that layer (or its
   *  menu is open); null, its toolbar is always in its box. */
  toolbarsLayer?: HTMLElement | null;
  /** #31247: whether its toolbar is mounted: false for a page far from the
   *  view on a touch screen, unless its toolbar is in use (menu open, or
   *  the focus in it). */
  toolbarKept?: boolean;
  /** #23116: wanted live, waiting its turn to start: its placeholder says
   *  "Loading…" in place of "Tap to load". */
  waiting?: boolean;
  /** #23116: whether its frame is done loading (drawn, slow, or no frame at
   *  all), by its id, else its key; not mounted, it is not. */
  onFrameDone?: (id: string, done: boolean) => void;
  /** #23116: not mounted on a touch screen, it draws a placeholder titled
   *  "Tap to load" instead of an empty box; a tap on it (or Enter or Space)
   *  asks to load it (`onTapToLoad`, with its id, else its key). */
  tapToLoad?: boolean;
  onTapToLoad?: (id: string) => void;
  /** Where the layout put it, in content px. */
  position: { x: number; y: number };
  /** #22281: its label is a drag handle that moves it. */
  movable?: boolean;
  onGrab?: (index: number, event: ReactPointerEvent<HTMLElement>) => void;
  /** Its place in the canvas's list, for `onGrab`. */
  index?: number;
  /** Being dragged: drawn here (content px), raised above the others. */
  lifted?: { x: number; y: number } | null;
  /** Near the view: its frame is drawn; else a placeholder at its size. */
  mounted: boolean;
  /** What it was when it was last in the document, and where that is kept. */
  memory: PageMemory;
  /** The tallest its frame grows: a touch screen's cap (below 50%, clipped
   *  to the budget, #23116), else the bridge's. A declared height is held to
   *  it too. */
  maxHeight?: number;
  /** Says the size it draws at, for the layout. */
  onSize: (key: string, size: PageSize) => void;
  baseWidth: number;
  fillHeight: number;
  scale: number;
  fallbackMs: number;
  stillLoadingMs: number;
  /** Its view is hidden (#11454): the fallback waits until it shows, so a
   *  frame started there (a new publish) keeps its known size meanwhile. */
  paused: boolean;
  /** The canvas is not on screen: its host has put it away, or its view is
   *  hidden. No picture is then replaced by a larger one (#35311). */
  putAway: boolean;
  /** The page has said its size, so it has loaded. */
  onLoaded: () => void;
  /** The page has measured itself: said its size, or given up on it. */
  onMeasured: (key: string) => void;
  /** The page's `#cp-page:` link asks for another page (#11401). */
  onFocusPage: (id: string) => void;
  /** #25494: the page a `?node=` link points at: a ring and a Linked chip. */
  linked?: boolean;
  /** #30019: the room above its box for its label, in content px
   *  (`labelRooms`). */
  labelRoom?: number;
  /** #30590: where its side toolbar goes (`toolbarPlacement`). */
  toolbar?: ToolbarPlacement;
  /** #30718: reveals an `"outside-hover"` toolbar while editing or active on touch. */
  toolbarRevealed?: boolean;
  /** #30590: its toolbar's buttons take a finger (44 px), not a pointer. */
  coarse?: boolean;
  /** #30590: its toolbar's height, in screen px, as drawn. */
  onToolbarSize?: (id: string, height: number) => void;
  /** #25494: the page was clicked: its box, its label, or inside its frame
   *  (then `at` is when, as its frame says it later). */
  onPress?: (id: string, at?: number) => void;
  wheelOrigin?: MutableRefObject<WheelOrigin | null>;
  onWheel: (input: {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    zoom: boolean;
    point: { x: number; y: number };
  }) => void;
  onGesture: (
    phase: "start" | "change" | "end",
    scale: number,
    point: { x: number; y: number },
  ) => void;
  /** Two fingers on the page (#11912), which its bridge forwards. */
  onPinch: PanZoomPinch;
  viewportPoint: (clientX: number, clientY: number) => { x: number; y: number };
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const latchedPress = useRef<{ x: number; y: number } | null>(null);
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const pressId = page.id ?? page.key;
  // #30658: the state groups its frame said (null: none yet, or no frame):
  // its strip shows these over its twin's.
  const [frameKitGroups, setFrameKitGroups] = useState<PlanKitGroup[] | null>(
    null,
  );
  const groups = frameKitGroups ?? kitGroups;
  const kitStrip = useMemo(() => switchableKitGroups(groups), [groups]);
  const pageRef = useRef(page);
  pageRef.current = page;
  const onKitStateRef = useRef(onKitState);
  onKitStateRef.current = onKitState;
  const chooseKitState = useCallback((change: PlanKitStateChange) => {
    const target = frameRef.current?.contentWindow;
    if (change.group === null && change.state === null) {
      interactedRef.current = false;
      firstSnapshotRef.current = null;
    } else {
      interactedRef.current = true;
    }
    if (target)
      target.postMessage(
        change.state !== null && change.group !== null
          ? planSetKitState(change.group, change.state)
          : planResetKitState(change.group ?? undefined),
        "*",
      );
    // Shown chosen at once; the frame's own word follows.
    if (change.state !== null && change.group !== null)
      setFrameKitGroups((current) =>
        current
          ? current.map((group) =>
              group.group === change.group &&
              group.states.includes(change.state!)
                ? { ...group, active: change.state! }
                : group,
            )
          : current,
      );
    onKitStateRef.current?.(pageRef.current, change);
  }, []);
  // #30659: the host's states for this page (a Global State), each time
  // they change: switched like a pill pressed in its strip.
  const wantedKitState = page.kitState
    ? JSON.stringify(Object.entries(page.kitState))
    : null;
  const kitGroupsRef = useRef(kitGroups);
  kitGroupsRef.current = frameKitGroups ?? kitGroups;
  useEffect(() => {
    // Not again as the page comes back: the person may have switched since.
    if (memory.kitState === wantedKitState) return;
    memory.kitState = wantedKitState;
    if (!wantedKitState) return;
    const wanted = JSON.parse(wantedKitState) as [string, string][];
    for (const [group, state] of wanted) {
      const known = kitGroupsRef.current?.find((each) => each.group === group);
      if (!known || !known.states.includes(state) || known.active === state)
        continue;
      chooseKitState({ group, state });
    }
  }, [wantedKitState, chooseKitState, memory]);
  // The page's pinch in progress: how far apart its fingers were on the
  // canvas when it started, and where they were at its last step.
  const pinchRef = useRef<{
    spread: number;
    last: {
      at: { x: number; y: number };
      spread: number;
      screen?: PlanPinchScreen;
    };
  } | null>(null);
  const onPinchRef = useRef(onPinch);
  onPinchRef.current = onPinch;
  useEffect(
    () => () => {
      if (pinchRef.current) onPinchRef.current("cancel", pinchRef);
    },
    [],
  );
  const [state, setState] = useState<FrameState>(memory.state);
  const stateRef = useRef(state);
  stateRef.current = state;
  // #30016: a frame started behind its twin draws no shorter than the twin's
  // box until the person uses it: the twin may show a DOM the page's script
  // grew, which a new frame (restored kit states and scroll only) has not.
  // `floor` is that height; `ownHeight` the page's own last size.
  const floor = useRef<number | null>(null);
  const ownHeight = useRef<number | null>(null);
  const ownWidth = useRef<number | null>(null);
  /** The frame is the page now, at its own size. */
  const releaseFloor = useCallback(() => {
    if (floor.current === null) return;
    floor.current = null;
    const own = ownHeight.current;
    if (own !== null)
      setState((current) =>
        current.kind === "sized" && current.height !== own
          ? { ...current, height: own }
          : current,
      );
  }, []);
  // #11454: the frame shows once its page has said its size or loaded;
  // until then the box shows the loading placeholder. Never on a timer
  // (#19694): a frame shown before its page loaded is a white box. A frame
  // that leaves the window starts afresh, hidden again.
  const [revealed, setRevealed] = useState(false);
  // #30016, #30711: its frame's document has fired `load` (images and all).
  // Over a Static Twin (`twinShown`), reveal waits for `frameLoaded` (or a
  // `fallbackMs` safety timer after `cp-plan-size`) so early DOMContentLoaded
  // frames never flash unstyled/half-painted over the twin.
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [loadFallback, setLoadFallback] = useState(false);
  const source = sourceOf(page);
  useEffect(() => {
    setFrameLoaded(false);
    setLoadFallback(false);
    setAlike(false);
  }, [source]);
  if (!mounted && (frameLoaded || loadFallback)) {
    setFrameLoaded(false);
    setLoadFallback(false);
  }
  const [framed, setFramed] = useState(false);
  // #19694: a frame still loading after `stillLoadingMs` says so, with Try
  // again, which starts this frame alone afresh (`attempt` is its key).
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // #30016: a frame drawn over its twin is shown once its page has also
  // taken back its state (`planRestore`) and made the tap that promoted it
  // (`planReplayTap`), so the swap draws the same pixels; each waits at most
  // `PLAN_TAP_REPLAY_MS` for the page to say so.
  // #34653: or as soon as it draws just what its copy does (`paint`), though it
  // still loads. In doubt it waits.
  const [alike, setAlike] = useState(false);
  if (alike && !mounted) setAlike(false);
  const copyRef = useRef(copy);
  copyRef.current = copy?.settled ? copy : null;
  const [awaitRestore, setAwaitRestore] = useState(false);
  const [awaitTap, setAwaitTap] = useState<number | null>(null);
  const awaitTapRef = useRef(awaitTap);
  awaitTapRef.current = awaitTap;
  if (!mounted && (awaitRestore || awaitTap !== null)) {
    setAwaitRestore(false);
    setAwaitTap(null);
  }
  const twinShown = twin !== null;
  // #33478: its picture is drawn while it stands for the page, or until the
  // page's HTML (its twin or its frame) has painted. Either is `backed`: the
  // page is on screen without its frame, which is drawn over it once ready.
  const [htmlPainted, setHtmlPainted] = useState(false);
  const pictureShown = picture !== null && (picture.stands || !htmlPainted);
  const backed = twinShown || pictureShown;
  useEffect(() => {
    if (
      !mounted ||
      paused ||
      !backed ||
      !revealed ||
      frameLoaded ||
      loadFallback
    )
      return;
    const timer = setTimeout(() => setLoadFallback(true), fallbackMs);
    return () => clearTimeout(timer);
  }, [
    mounted,
    paused,
    backed,
    revealed,
    frameLoaded,
    loadFallback,
    fallbackMs,
  ]);
  const loadReady = !backed || frameLoaded || loadFallback || alike;
  // #33435: with a mouse, a page the pointer only rests on stays behind its
  // finished copy while it draws what it went on from before (its loading
  // screen), for `BEHIND_MAX_MS` at most. One the person reaches for, or edits,
  // does not.
  const [behind, setBehind] = useState(false);
  if (behind && !(mounted && twinShown)) setBehind(false);
  // #35654: a mouse button is down on its copy. The frame loads on behind the
  // copy, but is not shown until the press has ended: one that went down on the
  // copy and came up on the frame is a click in neither.
  // Drawn again after a press only if that kept it back: a large design takes
  // long to, and what the person types next would wait for it.
  const pressing = useRef(false);
  const heldBack = useRef(false);
  const [, setReleases] = useState(0);
  const release = useCallback(() => {
    pressing.current = false;
    if (heldBack.current) setReleases((count) => count + 1);
  }, []);
  const pressHeard = useRef<AbortController | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  // In a task of its own: the click it made is then sent and waited for
  // (`awaitTap`) before the frame can be shown.
  const endPress = useCallback(() => {
    if (!pressHeard.current) return;
    pressHeard.current.abort();
    pressHeard.current = null;
    pressTimer.current = window.setTimeout(release, 0);
  }, [release]);
  // A canvas hidden in the middle of a press keeps its state: when it is shown
  // again, no press goes on.
  useEffect(() => {
    release();
    return () => {
      pressHeard.current?.abort();
      pressHeard.current = null;
      window.clearTimeout(pressTimer.current);
    };
  }, [release]);
  // The press ends with the button, wherever that comes up, or once the pointer
  // leaves the page or the person the window.
  const holdPress = useCallback(
    (pointerId: number, box: Element | null) => {
      pressHeard.current?.abort();
      window.clearTimeout(pressTimer.current);
      const heard = (pressHeard.current = new AbortController());
      const onPointer = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        if (event.type === "pointercancel" || !(event.buttons & 1)) endPress();
      };
      const onOut = (event: PointerEvent) => {
        const to = event.relatedTarget;
        if (
          event.pointerId === pointerId &&
          !(to instanceof Node && box?.contains(to))
        )
          endPress();
      };
      const early = { capture: true, signal: heard.signal };
      window.addEventListener("pointerup", onPointer, early);
      window.addEventListener("pointercancel", onPointer, early);
      window.addEventListener("pointermove", onPointer, early);
      window.addEventListener("pointerout", onOut, early);
      // The window also loses the focus to a frame in it, as to the page's own
      // when that focuses a field as it loads.
      window.addEventListener(
        "blur",
        () => {
          if (!document.hasFocus()) endPress();
        },
        { signal: heard.signal },
      );
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.hidden) endPress();
        },
        { signal: heard.signal },
      );
      pressing.current = true;
    },
    [endPress],
  );
  const ready =
    revealed &&
    loadReady &&
    !awaitRestore &&
    awaitTap === null &&
    // Shown between two of the clicks that wait, the next one the person makes
    // would come before the rest.
    !(pendingTap?.before && !pendingTap.opens?.late) &&
    !baking &&
    (!behind || page.pinnedLive === true);
  heldBack.current = ready && backed && pressing.current;
  const showing = ready && !heldBack.current;
  const shownRef = useRef(showing);
  shownRef.current = showing;
  // A twin that is the page as its picture shows it.
  const twinSeen = twinShown && picture?.waitsBake !== true;
  const htmlDrawn = picture !== null && ((showing && mounted) || twinSeen);
  if (!htmlDrawn && htmlPainted) setHtmlPainted(false);
  useEffect(() => {
    if (!htmlDrawn) return;
    if (typeof requestAnimationFrame !== "function") {
      setHtmlPainted(true);
      return;
    }
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setHtmlPainted(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [htmlDrawn]);
  // #30586: a page in the engine with neither twin nor frame draws its
  // title, "Drawing…" and skeleton rows on a paper a step off the canvas's
  // background, never a bare box. Its twin, once it mounts, fades in over
  // that placeholder (`fading`), which goes once the fade is done. #33435: so
  // does a page whose twin draws nothing yet, under its unseen twin, which
  // still takes a click.
  const blankTwin = twinShown && undrawn && !showing;
  const pending =
    engine && !tapToLoad && (blankTwin || (!mounted && !backed && !boxed));
  const [wasPending, setWasPending] = useState(pending);
  const [fading, setFading] = useState(false);
  if (pending !== wasPending) {
    setWasPending(pending);
    if (wasPending && twinShown && fadeTwin) setFading(true);
  }
  if (fading && (!twinShown || !fadeTwin)) setFading(false);
  useEffect(() => {
    if (!fading) return;
    const timer = setTimeout(() => setFading(false), PLAN_TWIN_FADE_MS + 50);
    return () => clearTimeout(timer);
  }, [fading]);
  const bridgeSent = useRef(false);
  const sentTap = useRef<number | null>(null);
  const sentTapAt = useRef(0);
  /** #33435: its page was sent a click since it was last shown: what a click on
   *  its copy was on may be elsewhere in it by now. */
  const sentUnseen = useRef(false);
  /** The last one sent, if it is made only where that is still there. */
  const sentOn = useRef<number | null>(null);
  /** The last click the page did not make: a second press goes with it. */
  const missedTap = useRef<number | null>(null);
  // #30711: whether the live frame was interacted with (or mutated after its
  // first snapshot): un-interacted non-script-only pages keep `page.html` on
  // `ShadowTwin` so live→twin eviction avoids a cache miss and DOM teardown.
  const interactedRef = useRef(false);
  /** #33476: a person pressed, typed in or tapped this frame. Unlike
   *  `interactedRef`, never set by what a snapshot says, nor by a click or a
   *  focus a script makes in a frame not shown. */
  const usedRef = useRef(false);
  /** #33435: the person reached for the page in this frame, or was shown it:
   *  it waits behind its copy no more. */
  const wantedRef = useRef(false);
  const wanted = useCallback(() => {
    wantedRef.current = true;
    setBehind(false);
  }, []);
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(
      () => {
        memory.drawings.waited = true;
        wanted();
      },
      Math.min(BEHIND_MAX_MS, memory.drawings.took + BEHIND_MORE_MS),
    );
    return () => clearTimeout(timer);
  }, [behind, wanted, memory]);
  // #33435: a page that changed after it settled is asked for its DOM, once
  // the canvas holds still: a copy made in a pan or a zoom would hold it up.
  const [later, setLater] = useState<number | null>(null);
  const laterWait = useRef(LATER_MS);
  // Not while the pointer is in its frame: what it draws then can be a hover's.
  const pointed = useRef(false);
  const laterHeld = useRef(false);
  const stirred = useRef(false);
  const leftAt = useRef(-Infinity);
  /** Its frame stays for `LEAVING_MS` after the pointer left it. */
  const staysOn = useRef(false);
  const onPointerLeftRef = useRef(onPointerLeft);
  onPointerLeftRef.current = onPointerLeft;
  // Its page changed under the pointer, or right after it left.
  const stir = useCallback(() => {
    if (pointed.current) stirred.current = true;
    else if (Date.now() - leftAt.current < LEAVING_MS) {
      staysOn.current = true;
      onPointerLeftRef.current?.(pressIdRef.current);
    }
  }, []);
  // #36475: a page that shows more than its copy did is asked whether it still
  // does, once that can be no tooltip and the canvas holds still. The number of
  // that question.
  const [question, setQuestion] = useState<number | null>(null);
  /** The last frame that said something: a canvas hidden and shown again has it
   *  again, with what the person did in it. */
  const heardFrame = useRef<HTMLIFrameElement | null>(null);
  const askIfMore = useCallback(() => {
    if (pointed.current) memory.restCheck.pointerIn();
    else memory.restCheck.ask();
    setQuestion(memory.restCheck.question);
  }, [memory]);
  const onFramePointer = useCallback(
    (event: PointerEvent) => {
      pointed.current = event.type === "pointerenter";
      askIfMore();
      if (pointed.current) return;
      leftAt.current = Date.now();
      staysOn.current = false;
      laterWait.current = LATER_MS;
      if (laterHeld.current) setLater(LATER_MS);
      if (stirred.current) stir();
      laterHeld.current = stirred.current = false;
    },
    [stir, askIfMore],
  );
  // #34653: how it is drawn is read while it loads only once it was clicked,
  // and at rest only where its copy does not say it yet: it takes the page some
  // milliseconds.
  const askDom = useRef(() => planCapture());
  askDom.current = () =>
    planCapture(
      !!unusedFrame && !bakingRef.current,
      !coarse,
      coarse
        ? undefined
        : pendingTapRef.current && !bakingRef.current
          ? "now"
          : copyRef.current?.paint === undefined
            ? "rest"
            : undefined,
    );
  useEffect(() => {
    if (later === null || moving) return;
    const timer = setTimeout(() => {
      setLater(null);
      frameRef.current?.contentWindow?.postMessage(askDom.current(), "*");
    }, later);
    return () => clearTimeout(timer);
  }, [later, moving]);
  useEffect(() => {
    if (question === null || moving) return;
    const timer = setTimeout(
      () => {
        if (memory.restCheck.question !== question) return;
        frameRef.current?.contentWindow?.postMessage(planLook(question), "*");
      },
      staysOn.current ? REST_ASK_MS : REST_ASK_SOON_MS,
    );
    return () => clearTimeout(timer);
  }, [question, moving, memory]);
  /** #33435: the person pressed in this frame: what it draws from then on may
   *  be its answer, however late. */
  const pressed = useRef(false);
  /** #34110: they typed in it through the canvas's own field. */
  const typedIn = useRef(false);
  const loadRef = useRef(0);
  /** #33435: the page in this frame says the person changed something in it. */
  const changedRef = useRef(false);
  /** #33479: when it was last used live, unless it has said since what the
   *  use changed. */
  const lastUseRef = useRef(0);
  const firstSnapshotRef = useRef<{ kitStates: string; html: string } | null>(
    null,
  );
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  // #33435: the page's early drawings, if its copy is finished: none of them.
  const earlyOfCopy = useCallback(() => {
    const { of, early } = memory.drawings;
    const copy = restoreRef.current;
    return !coarse &&
      early.length > 0 &&
      of === sizedHtmlKey(htmlRef.current) &&
      copy?.settled &&
      !early.includes(drawingKey(copy))
      ? early
      : [];
  }, [memory, coarse]);
  const clipRef = useRef(frameClip);
  clipRef.current = frameClip;
  // #30016: whose scroll the frame's window holds. While its page is
  // scrolled for a clip (to the part tapped), the scroll it says is the
  // clip's, not the page's, until it answers the restore that gives the page
  // its own scroll back. It answers restores in order, after posting any
  // snapshot taken before, so a snapshot heard before that answer was taken
  // under the clip: it keeps the scroll the page had before it went live.
  const clipOwnsScroll = useRef(false);
  const restoresOut = useRef(0);
  const ownScroll = (): PlanScrollState => ({
    x: restoreRef.current?.scroll.x ?? 0,
    y: restoreRef.current?.scroll.y ?? 0,
    inner: [],
  });
  // Where the clipped frame's page said it scrolled, for the top asked.
  const [clipScrolled, setClipScrolled] = useState<{
    asked: number;
    at: number;
  } | null>(null);
  // Where the page said it scrolled to (it can stop short of the top asked,
  // or snap past it), kept within the clip's range in the box below.
  const clipScrolledAt =
    frameClip && clipScrolled && clipScrolled.asked === frameClip.top
      ? clipScrolled.at
      : null;
  const pendingTapRef = useRef(pendingTap);
  pendingTapRef.current = pendingTap;
  const onTapDoneRef = useRef(onTapDone);
  onTapDoneRef.current = onTapDone;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  // #33435: where its page said the person scrolled it to, given to the canvas
  // once it stops, or as its frame goes: not at every step of a scroll.
  const onScrolledRef = useRef(onScrolled);
  onScrolledRef.current = onScrolled;
  const scrolledPage = useRef<{
    key: string;
    source: string | null | undefined;
    scroll: PlanScrollState;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const giveScroll = useCallback((give = true) => {
    const said = scrolledPage.current;
    if (!said) return;
    scrolledPage.current = null;
    clearTimeout(said.timer);
    // Not that of the HTML it had before it was published again.
    if (give && said.source === pageHtmlSource(htmlRef.current))
      onScrolledRef.current?.(said.key, said.source, said.scroll);
  }, []);
  const onLeftInUseRef = useRef(onLeftInUse);
  onLeftInUseRef.current = onLeftInUse;
  const onFrameFocusRef = useRef(onFrameFocus);
  onFrameFocusRef.current = onFrameFocus;
  const onFrameChangedRef = useRef(onFrameChanged);
  onFrameChangedRef.current = onFrameChanged;
  const bakingRef = useRef(baking);
  bakingRef.current = baking;
  /** The documents heard starting in this frame. The first may be heard after
   *  the frame's own load, once it was started. */
  const documentsRef = useRef(0);
  /** This frame's page loaded itself again and was started again. */
  const againRef = useRef(false);
  const keptRef = useRef(kept);
  keptRef.current = kept;
  const unfinishedRef = useRef(unfinished);
  unfinishedRef.current = unfinished;
  // Invalidate a due deadline in the message handler itself, before React
  // gets a chance to render the snapshot and retire the baker.
  const bakeRevision = useRef(0);
  const bakeDeadline = useRef<number | null>(null);
  const [bakeHeard, setBakeHeard] = useState(0);
  const pressIdRef = useRef(pressId);
  pressIdRef.current = pressId;
  const undrawnRef = useRef(undrawn);
  undrawnRef.current = undrawn;
  const htmlRef = useRef(page.html);
  const sourceRef = useRef(source);
  // The canvas width at which a frame of this page's HTML last said its
  // size (null: none has); a new HTML starts over.
  const [heldFrameSize] = useState(() => frameSizeHeld(memory, page.html));
  const frameSizedAt = useRef<number | null>(heldFrameSize);
  if (sourceRef.current !== source) {
    // #33479: what a frame said is kept while the host has let the HTML go,
    // for the same HTML given again.
    keepFrameSize(memory, frameSizedAt.current, htmlRef.current);
    frameSizedAt.current = frameSizeHeld(memory, page.html);
    interactedRef.current = false;
    usedRef.current = false;
    changedRef.current = false;
    firstSnapshotRef.current = null;
  }
  const twinStandsInRef = useRef(false);
  htmlRef.current = page.html;
  sourceRef.current = source;
  useEffect(() => {
    if (hasPageHtml(htmlRef.current))
      for (const check of [memory.typedCheck, memory.restCheck])
        check.htmlIs(() => sizedHtmlKey(htmlRef.current));
  }, [source, memory]);
  // The HTML its frame's bridge was started with. A `srcdoc` frame takes new
  // HTML in place, so what it says of its fields is of that one only
  // (#33634). A frame with an address is a new one for a new page, whose
  // text the host may hear of later.
  const bridgedHtml = useRef(page.html);
  // #30096: in WebKit, a first tap on a text field in its twin focuses the
  // twin's own field (the proxy) inside the tap, and the person types there
  // over the frame's field until it ends.
  const [textProxyWanted] = useState(planTextProxyWanted);
  const proxy = useTwinTextProxy({
    enabled: engine && backed && textProxyWanted,
    frameRef,
    showing: showing && mounted,
    mounted,
    gestures,
    // It is there as long as the tap that began it.
    loadMs: Math.max(PLAN_TAP_OPEN_MS, stillLoadingMs),
    held: () => fieldsHeld(memory, htmlRef.current),
    typedAhead: memory.typedAhead,
    onFocus: () => onFrameFocusRef.current?.(pressIdRef.current, true),
    // A Tab moved it to another field: said to the frame as after a tap.
    onRestart: () => readyProxy(),
    // The person types on: the frame's fields are no longer what it held.
    onGive: (before) => {
      memory.typedCheck.cancel();
      memory.restCheck.cancel();
      // Typed after a click that was given up: the page answers it unseen.
      if (before && !showing) sentUnseen.current = true;
    },
    leftFor: () => leftFor(pressIdRef.current),
  });
  const proxyRef = useRef(proxy);
  proxyRef.current = proxy;
  // #33479: whether the last tap on it came to nothing, the person
  // gone elsewhere or the page not open in time. What they typed still goes in
  // its field, but nothing is pressed and the frame takes no focus.
  const tapLost = useRef(false);
  const openedTap = useRef<PendingTap | null>(null);
  useLayoutEffect(() => {
    const was = openedTap.current;
    const tap = pendingTap?.opens && !pendingTap.opens.late ? pendingTap : null;
    openedTap.current = tap;
    if (tap) tapLost.current = false;
    else if (was && sentTap.current !== was.step) {
      tapLost.current = true;
      proxyRef.current.leave(true);
    }
  }, [pendingTap]);
  // The proxy's field is said to the frame once its bridge is heard and the
  // tap that promoted it was made there.
  const readyProxy = useCallback(() => {
    if (!bridgeSent.current || !frameRef.current?.contentWindow) return;
    const tap = pendingTapRef.current;
    // What was typed between two clicks goes in between them (`sendTap`).
    if (tap?.before?.length) return;
    proxyRef.current.bridgeReady({
      pendingTap: tap,
      replayed: tap === null || sentTap.current === tap.step,
    });
  }, []);
  // The person has gone on from its field, by a Tab or a click after it that is
  // not made: the page leaves it, before the click after it is let go.
  const endTap = useCallback((step: number, all: boolean) => {
    const last = pendingTapRef.current;
    if (
      (last?.step === step && last.tabbed) ||
      last?.before?.some((tap) => tap.step === step && (all || tap.tabbed))
    )
      frameRef.current?.contentWindow?.postMessage(
        { type: "cp-plan-leave-field" },
        "*",
      );
    onTapDoneRef.current?.(step, all);
  }, []);
  const paintAsked = useRef(false);
  const sendTap = useCallback(() => {
    const target = frameRef.current?.contentWindow;
    const newest = pendingTapRef.current;
    // Clicked while it loads. One that only the press keeps back (#35654) does
    // not: asked again, a large page would answer the click later.
    if (
      newest &&
      bridgeSent.current &&
      !paintAsked.current &&
      !shownRef.current &&
      !heldBack.current
    ) {
      paintAsked.current = true;
      if (!coarse) target?.postMessage(askDom.current(), "*");
    }
    if (!target || !bridgeSent.current || !newest) return;
    const [first = newest, second = newest] = newest.before ?? [];
    // The first press of a double click goes with the second, if it can.
    const tap =
      second.doubles === first.step && sentTap.current !== first.step
        ? second
        : first;
    if (sentTap.current === tap.step) return;
    if (tap.doubles !== undefined && tap.doubles === missedTap.current) {
      onTapDoneRef.current?.(tap.step);
      return;
    }
    const waited = Date.now() - tap.at;
    // Of several taps on a picture one is made: none after one just sent.
    const lost = tap.opens
      ? tap.opens.late ||
        waited > (tap.opens.left ? PLAN_TAP_REPLAY_MS : PLAN_TAP_OPEN_MS) ||
        (!!tap.controls && awaitTapRef.current !== null)
      : waited > PLAN_TAP_REPLAY_MS;
    if (lost) {
      if (!tap.opens) sentTap.current = tap.step;
      onTapDoneRef.current?.(tap.step);
      return;
    }
    // The first click of a double click is made with it, unless this frame
    // was sent it already.
    const clicks =
      tap.doubles === undefined
        ? undefined
        : sentTap.current === tap.doubles
          ? 1
          : 2;
    sentTap.current = tap.step;
    sentTapAt.current = tap.at;
    // What was typed goes in before the press, which may send it.
    proxyRef.current.flush(
      tap.controls,
      tap.at,
      tap === newest ? undefined : tap.at,
    );
    // Nor does a mouse's click take the focus back from around the canvas,
    // as from the composer the person types in by now (#33435). (What the
    // canvas is in, as a dialog, is not around it.)
    const focused = document.activeElement;
    const typesElsewhere =
      !!tap.opens?.mouse &&
      !!focused &&
      !focused.contains(frameRef.current) &&
      !focused.closest("[data-plan-canvas]");
    // The second press of a double click goes where the first went, as in a
    // page that is shown.
    const { on, ...at } = tap;
    const checked = sentUnseen.current && !!tap.opens?.mouse && clicks !== 1;
    sentUnseen.current = true;
    sentOn.current = checked ? tap.step : null;
    target.postMessage(
      planReplayTap(
        checked
          ? {
              ...at,
              on: on ?? {
                own: "",
                off: false,
                ticked: false,
                around: "",
                which: "",
                among: "",
              },
            }
          : at,
        tap.step,
        !proxyRef.current.isActive() && !typesElsewhere,
        clicks,
      ),
      "*",
    );
    interactedRef.current = true;
    usedRef.current = true;
    memory.typedCheck.cancel();
    memory.restCheck.cancel();
    pressed.current = true;
    wanted();
    setAwaitTap(tap.step);
  }, [memory, wanted, coarse]);
  // The document its clicks were sent to is gone: none is made in the next one,
  // neither again nor for the first time (#33435).
  const dropSentTaps = () => {
    sentUnseen.current = false;
    missedTap.current = sentTap.current;
    const tap = pendingTapRef.current;
    if (
      tap?.opens?.mouse &&
      sentTap.current !== null &&
      (tap.before || sentTap.current === tap.step)
    )
      onTapDoneRef.current?.(tap.step);
  };
  // The HTML what the frame says is of: a `srcdoc` frame's is the one its bridge
  // was started with, until the one published since has loaded in it.
  const saidOf = () =>
    frameRef.current?.hasAttribute("srcdoc")
      ? bridgedHtml.current
      : htmlRef.current;
  // Published again in the same frame: a new page, asked anew (#33435).
  const startAnew = useCallback(() => {
    if (
      !frameRef.current?.hasAttribute("srcdoc") ||
      pageHtmlSource(bridgedHtml.current) === pageHtmlSource(htmlRef.current)
    )
      return;
    bridgeSent.current = false;
    restoresOut.current = 0;
  }, []);
  // Once its bridge is heard (its first size, or its load), the frame is
  // asked for its DOM, given back its state, then its tap.
  const startBridge = useCallback(() => {
    const target = frameRef.current?.contentWindow;
    if (!engineRef.current || bridgeSent.current || !target) return;
    bridgeSent.current = true;
    bridgedHtml.current = htmlRef.current;
    const saved = restoreRef.current;
    const clip = clipRef.current;
    const fields = memory.fieldsLost
      ? null
      : (saved?.fields ?? fieldsHeld(memory, htmlRef.current));
    // Before it is asked for its DOM: the first one it says would otherwise be
    // that of a page nobody used, and replace all this (#33634).
    if (saved || clip || fields) {
      const scroll = (!clip && saved?.place) ||
        saved?.scroll || { x: 0, y: 0, inner: [] };
      if (clip) clipOwnsScroll.current = true;
      restoresOut.current += 1;
      target.postMessage(
        planRestore({
          kitStates: saved?.kitStates ?? EMPTY_KIT_STATES,
          scroll: clip ? { ...scroll, y: clip.top } : scroll,
          fields,
          keep: !clip && !!saved?.place,
        }),
        "*",
      );
      if (fields) memory.typedCheck.gaveBack();
      setAwaitRestore(true);
    }
    // Until it says what it draws.
    if (!bakingRef.current && !wantedRef.current && earlyOfCopy().length > 0)
      setBehind(true);
    const asked = askDom.current();
    paintAsked.current = asked.paint === "now";
    target.postMessage(asked, "*");
    sendTap();
    readyProxy();
  }, [sendTap, readyProxy, memory, earlyOfCopy, coarse]);
  // A clipped frame moved to the part of the page tapped scrolls there; a
  // frame no longer clipped (zoomed past the clip, or a larger budget) has
  // its page scrolled back, at once, to where it was before it went live.
  const clipTop = frameClip?.top ?? null;
  useEffect(() => {
    const target = frameRef.current?.contentWindow;
    if (!bridgeSent.current || !target) return;
    if (clipTop === null && !clipOwnsScroll.current) return;
    if (clipTop !== null) clipOwnsScroll.current = true;
    restoresOut.current += 1;
    target.postMessage(
      planRestore({
        kitStates: EMPTY_KIT_STATES,
        scroll:
          clipTop === null ? ownScroll() : { x: 0, y: clipTop, inner: [] },
      }),
      "*",
    );
    // ownScroll reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipTop]);
  useEffect(() => {
    sendTap();
    readyProxy();
  }, [pendingTap, sendTap, readyProxy]);
  useEffect(() => {
    if (showing && !pendingTap) sentUnseen.current = false;
  }, [showing, pendingTap]);
  useEffect(() => {
    if (!awaitRestore && awaitTap === null) return;
    const timer = setTimeout(() => {
      setAwaitRestore(false);
      setAwaitTap(null);
      if (awaitTap !== null) endTap(awaitTap, true);
    }, PLAN_TAP_REPLAY_MS);
    return () => clearTimeout(timer);
  }, [awaitRestore, awaitTap, endTap]);
  // #33479: what a page says of itself: that a tap on it is opening it, or
  // that it could not be opened. One drawn from its HTML is mostly live before
  // that could be read (#33904), and once slow has its own note.
  const openingTap = pendingTap?.opens;
  const openingStep = openingTap ? pendingTap.step : null;
  const [waitedStep, setWaitedStep] = useState<number | null>(null);
  useEffect(() => {
    if (openingStep === null) return;
    const timer = setTimeout(
      () => setWaitedStep(openingStep),
      PLAN_TAP_REPLAY_MS,
    );
    return () => clearTimeout(timer);
  }, [openingStep]);
  const said =
    showing ||
    (!pictureShown &&
      (!backed || slow || openingStep === null || waitedStep !== openingStep))
      ? null
      : openingTap && !openingTap.late
        ? "opening"
        : openingTap || page.onReadAgain
          ? "failed"
          : null;
  if (!mounted && revealed) setRevealed(false);
  if ((revealed || !mounted) && slow) setSlow(false);
  const baseWidthRef = useRef(baseWidth);
  baseWidthRef.current = baseWidth;
  // The width its frame is drawn at (below).
  const drawnWidthRef = useRef(baseWidth);
  // A page drawn at a declared viewport is never widened, so clearing the
  // viewport leaves it at the canvas's width, as before (#11392).
  const viewport = page.viewport ?? null;
  const declaredRef = useRef(viewport !== null);
  declaredRef.current = viewport !== null;
  // The narrowest its frame is: its declared viewport, else the canvas's
  // page width (#11454, below).
  const leastWidthRef = useRef(viewport?.width ?? baseWidth);
  leastWidthRef.current = viewport?.width ?? baseWidth;
  const sizeKey = pageSizeKey(page.id ?? page.key, viewport);

  // A page has `fallbackMs` of its view being shown, from its frame's
  // start, to say its size; one that has not takes the fallback height. It
  // is shown once it has loaded (#19694), not at this timer.
  useEffect(() => {
    if (!mounted || paused) return;
    const timer = setTimeout(() => {
      setState((current) =>
        current.kind === "measuring" ? { kind: "fallback" } : current,
      );
    }, fallbackMs);
    return () => clearTimeout(timer);
  }, [fallbackMs, mounted, paused]);
  // Its view being shown for `stillLoadingMs` from this attempt's start,
  // and not yet loaded: the box says so.
  useEffect(() => {
    if (!mounted || paused || revealed) return;
    const timer = setTimeout(() => setSlow(true), stillLoadingMs);
    return () => clearTimeout(timer);
  }, [stillLoadingMs, mounted, paused, revealed, attempt]);
  const retry = useCallback(() => {
    setSlow(false);
    setRevealed(false);
    setFrameLoaded(false);
    setLoadFallback(false);
    setAlike(false);
    setAttempt((current) => current + 1);
  }, []);
  // The size the page drew at before its frame restarted (a new key, or a
  // canvas mounted again after a tab switch) holds its place until it says
  // its new one.
  // Only under the viewport it was drawn at.
  const [started] = useState({ size: memory.known, key: sizeKey });
  const start = started.key === sizeKey ? started.size : null;
  const startWidthRef = useRef(0);
  startWidthRef.current = ownWidthOf(start);

  // #23116: the canvas starts one frame at a time below 50%; this one is
  // done once it has drawn, been slow, or drew no frame.
  const doneId = page.id ?? page.key;
  // Layered, with no layer yet: its frame is still to come.
  const awaitingLayer = layered && frameLayer === null;
  useEffect(() => {
    onFrameDone?.(
      doneId,
      mounted &&
        !awaitingLayer &&
        (frameRef.current === null || revealed || slow),
    );
  }, [onFrameDone, doneId, mounted, awaitingLayer, revealed, slow, framed]);
  useEffect(() => () => onFrameDone?.(doneId, false), [onFrameDone, doneId]);

  const sized = state.kind === "sized";
  useEffect(() => {
    if (sized) onLoaded();
  }, [sized, onLoaded]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const message = parsePlanBridgeMessage(event.data);
      // A key or a double-click is the Plans view's to hear (#22274,
      // #22712), not the canvas's.
      if (!message || message.type === "key" || message.type === "dblclick")
        return;
      heardFrame.current = frame;
      if (
        message.type === "proxy-ready" ||
        message.type === "proxy-sync" ||
        message.type === "proxy-missing"
      ) {
        proxyRef.current.onMessage(message);
        return;
      }
      if (message.type === "proxy-used") {
        typedIn.current = true;
        interactedRef.current = true;
        lastUseRef.current = Date.now();
        memory.typedCheck.cancel();
        memory.restCheck.cancel();
        proxyRef.current.frameUsed();
        return;
      }
      if (message.type === "changed") {
        // Each document says it is not, as it starts.
        if (!message.changed) {
          loadRef.current = nextLoad();
          // The first one's word can come after its frame loaded, and the taps
          // sent then are its own.
          if (documentsRef.current > 0) {
            dropSentTaps();
            setAlike(false);
          }
          startAnew();
          // One that loads itself again before it ever finished is started
          // again, or it would never say it has (#33435). Once: one that goes
          // on doing so would hold up the others' preparing.
          documentsRef.current += 1;
          if (
            documentsRef.current > 1 &&
            bridgeSent.current &&
            !keptRef.current &&
            !againRef.current
          ) {
            againRef.current = true;
            bridgeSent.current = false;
            restoresOut.current = 0;
          }
        }
        changedRef.current = message.changed;
        if (message.changed) memory.restCheck.cancel();
        onFrameChangedRef.current?.(pressId, message.changed);
        return;
      }
      if (message.type === "focus-page") {
        onFocusPage(message.page);
        return;
      }
      if (message.type === "kit-states") {
        setFrameKitGroups(message.groups);
        return;
      }
      // A live replay already pressed its page box. Handle its frame use
      // just like a native click, without notifying the host a second time.
      if (
        message.type === "press" ||
        (message.type === "replayed" && message.step === 0 && message.hit)
      ) {
        interactedRef.current = true;
        lastUseRef.current = Date.now();
        pressed.current = true;
        memory.restCheck.cancel();
        proxyRef.current.frameUsed();
        if (message.type === "press") {
          setKeyRing(null);
          // The click of a tap made again there is as old as that tap.
          onPressRef.current?.(
            pressId,
            awaitTapRef.current === null ? message.at : sentTapAt.current,
          );
        }
        // Used, in a frame the person sees: the frame is the page now, at
        // its own size. (A replayed tap's press comes before its frame is
        // shown: the floor stays until the frame's own size reaches it.)
        if (shownRef.current) {
          usedRef.current = true;
          memory.typedCheck.cancel();
          releaseFloor();
        }
        return;
      }
      if (message.type === "looked") {
        memory.restCheck.answered(message, leastWidthRef.current);
        askIfMore();
        return;
      }
      if (message.type === "later") {
        if (coarse) return;
        stir();
        if (pointed.current) {
          laterHeld.current = true;
          return;
        }
        setLater(laterWait.current);
        laterWait.current = Math.min(laterWait.current * 2, LATER_MAX_MS);
        return;
      }
      if (message.type === "fields-lost") {
        setBehind(false);
        memory.fields = null;
        memory.fieldsLost = true;
        memory.typedCheck.cannotSay();
        return;
      }
      if (message.type === "scrolled") {
        if (!engineRef.current || bakingRef.current) return;
        // What a page brings as it is scrolled is the person's doing.
        memory.restCheck.cancel();
        giveScroll(false);
        if (unusedFrame) unusedFrame.current = null;
        const y = clipOwnsScroll.current ? ownScroll().y : message.scroll.y;
        scrolledPage.current = {
          key: page.key,
          source: pageHtmlSource(saidOf()),
          // No further than the page it said the size of is wide or tall.
          scroll: {
            ...message.scroll,
            x: Math.max(
              -(ownWidth.current ?? Infinity),
              Math.min(message.scroll.x, ownWidth.current ?? Infinity),
            ),
            y: Math.min(y, ownHeight.current ?? Infinity),
          },
          timer: setTimeout(() => giveScroll(), PLAN_SCROLL_GIVEN_MS),
        };
        return;
      }
      if (message.type === "dom-snapshot") {
        // The page before this one, in the frame it was published again in.
        if (pageHtmlSource(saidOf()) !== pageHtmlSource(htmlRef.current))
          return;
        // It says the scroll too: the person's, when one was still to be given.
        const scrolledByThem =
          scrolledPage.current?.source === pageHtmlSource(htmlRef.current);
        giveScroll(false);
        // Said while the clip owns the frame's scroll (above): the twin
        // around it, and the frame once let go, keep the page's own scroll.
        if (engineRef.current) {
          const effectiveScroll = clipOwnsScroll.current
            ? { ...message.scroll, y: ownScroll().y }
            : message.scroll;
          const fieldsOf = saidOf();
          const { fields, ...said } = message;
          const snapshot = {
            ...said,
            scroll: effectiveScroll,
            ...(fields &&
              pageHtmlSource(fieldsOf) === pageHtmlSource(htmlRef.current) && {
                fields,
              }),
            // A clipped frame's place is the clip's: the page keeps its own.
            place:
              (clipOwnsScroll.current ? undefined : said.place) ??
              (scrolledByThem ? effectiveScroll : undefined),
          };
          const kitKey = JSON.stringify(message.kitStates);
          const first = firstSnapshotRef.current;
          const kitChanged = first !== null && first.kitStates !== kitKey;
          const htmlChanged = first !== null && first.html !== message.html;
          if (first === null)
            firstSnapshotRef.current = {
              kitStates: kitKey,
              html: message.html,
            };
          const hasScroll = isScrolled(effectiveScroll);
          if (kitChanged || snapshot.fields) interactedRef.current = true;
          const sourceHtml = htmlRef.current;
          let isBehind = false;
          if (!coarse) {
            const drawing = drawingKey(message);
            const of = sizedHtmlKey(sourceHtml);
            if (memory.drawings.of !== of) memory.drawings = noDrawings(of);
            else if (first === null) endDrawings(memory.drawings);
            // One that looks like its copy is not behind it: a tooltip that
            // was closed can leave something hidden there.
            isBehind =
              earlyOfCopy().includes(drawing) &&
              (message.look === undefined ||
                message.look !== restoreRef.current?.look);
            if ((memory.drawings.drawn.at(-1) ?? drawing) !== drawing) stir();
            noteDrawing(
              memory.drawings,
              drawing,
              !changedRef.current && !kitChanged && !pressed.current,
            );
          }
          if (!coarse && !bakingRef.current) {
            const paint = copyRef.current?.paint;
            if (paint !== undefined && message.paint === paint) setAlike(true);
          }
          if (shownRef.current) wantedRef.current = true;
          if (!wantedRef.current && !bakingRef.current) setBehind(isBehind);
          memory.fieldsLost = false;
          memory.fields =
            fields && hasPageHtml(fieldsOf)
              ? { of: sizedHtmlKey(fieldsOf)!, list: fields }
              : null;
          memory.typedCheck.said(fields, memory.fields?.of ?? null, {
            settled: message.settled === true,
            length: message.html.length,
          });
          memory.restCheck.said(
            message,
            leastWidthRef.current,
            pointed.current,
          );
          askIfMore();
          const scriptOnly =
            hasPageHtml(sourceHtml) && scriptOnlyOf(sourceHtml);
          // #33435: nor does its HTML stand for a page still not drawn (an
          // empty chart): what its frame says does.
          const useHtml =
            sourceHtml === null ||
            scriptOnly ||
            undrawnRef.current ||
            bakingRef.current ||
            interactedRef.current ||
            hasScroll ||
            htmlChanged;
          if (unusedFrame && !bakingRef.current) {
            unusedFrame.current =
              snapshot.settled &&
              snapshot.animationFree &&
              !interactedRef.current &&
              !hasScroll &&
              !htmlChanged
                ? pageSizeKey(page.key, pageRef.current.viewport)
                : null;
          }
          onSnapshotRef.current?.(
            page.key,
            pageHtmlSource(sourceHtml),
            snapshot,
            useHtml,
            snapshot.settled || usedRef.current,
            !bakingRef.current && interactedRef.current,
            // Not as it was before: a page only looked at goes back to its
            // picture (#33479). One given back what was typed in it says that
            // from the start.
            kitChanged ||
              htmlChanged ||
              hasScroll ||
              snapshot.fields !== undefined,
            !bakingRef.current && changedRef.current,
            isBehind,
            loadRef.current,
            !bakingRef.current && (pressed.current || typedIn.current),
          );
          // #33476: the size an unfinished page's box is held at may be one
          // said while it was loading, by a frame let go since. Once a frame
          // of it settles, hidden or live, the page takes that one's.
          if (snapshot.settled && unfinishedRef.current) releaseFloor();
        }
        // A page being baked that is still settling has its full time again
        // from what it last said (it settles at most SETTLE_MAX after load).
        if (bakingRef.current) {
          if (!message.settled) bakeDeadline.current = null;
          setBakeHeard(++bakeRevision.current);
        }
        return;
      }
      if (message.type === "restored") {
        setAwaitRestore(false);
        restoresOut.current = Math.max(0, restoresOut.current - 1);
        if (restoresOut.current === 0 && !clipRef.current)
          clipOwnsScroll.current = false;
        // A clipped frame is drawn where its page could scroll to, which a
        // page shorter than the clip's top stops short of (#30016).
        if (clipRef.current && message.scrollY !== undefined)
          setClipScrolled({
            asked: clipRef.current.top,
            at: message.scrollY,
          });
        return;
      }
      if (message.type === "focus-within") {
        setKeyRing(null);
        return;
      }
      if (message.type === "focus") {
        const here = message.focused;
        setKeyRing((ring) => ring && (here ? "on" : "away"));
        if (message.focused) {
          interactedRef.current = true;
          if (shownRef.current) {
            usedRef.current = true;
            memory.typedCheck.cancel();
            memory.restCheck.cancel();
          }
          proxyRef.current.frameUsed();
          onFrameFocusRef.current?.(pressId, true, message.typing);
        } else onFrameFocusRef.current?.(pressId, null, message.typing);
        return;
      }
      if (message.type === "replayed") {
        interactedRef.current = true;
        usedRef.current = true;
        // It says what its page is right before this (`snapshotNow`), so
        // pages tapped one after another are not left in doubt.
        lastUseRef.current = 0;
        setAwaitTap((current) => (current === message.step ? null : current));
        if (!message.hit) missedTap.current = message.step;
        // Nothing the person saw is there: the clicks after it go too.
        endTap(message.step, !message.hit && sentOn.current === message.step);
        return;
      }
      if (message.type === "size") {
        // A frame in a hidden view (#11454): the bridge skips one with no
        // layout, and WebKit keeps one laid out, whose sizes are the page's
        // and are taken. But a frame that starts there (a new publish while
        // the thread is in front) is laid out at a sliver of its width. A
        // page is never narrower than its frame, so a narrower size is not
        // the page's; it says its real one once shown.
        if (message.width + 1 < leastWidthRef.current && inHiddenView(frame))
          return;
        setRevealed(true);
        // Measured at another width than it is drawn at now, it is not what
        // the page is at this one (#35954).
        const { frameWidth = drawnWidthRef.current } = message;
        frameSizedAt.current =
          Math.abs(frameWidth - drawnWidthRef.current) > 1
            ? frameWidth
            : baseWidthRef.current;
        memory.sizedBy = "frame";
        startBridge();
        ownHeight.current = message.height;
        ownWidth.current = message.width;
        if (floor.current !== null && message.height >= floor.current)
          floor.current = null;
        const least = floor.current;
        setState((current) => {
          const widened =
            current.kind === "sized" && current.widened !== null
              ? current.widened
              : !declaredRef.current &&
                  saysWider(
                    message,
                    baseWidthRef.current,
                    // Until its first size, also one that comes after
                    // `fallbackMs`: it can be measured at that width.
                    current.kind === "sized" ? 0 : startWidthRef.current,
                  )
                ? message.width
                : null;
          const height =
            least !== null ? Math.max(least, message.height) : message.height;
          return { kind: "sized", height, widened };
        });
        return;
      }
      if (message.type === "pinch" && message.phase === "end") {
        pinchRef.current = null;
        onPinch("end", pinchRef);
        return;
      }
      const rect = frame.getBoundingClientRect();
      const ratio = frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1;
      const clientX = rect.left + message.clientX * ratio;
      const clientY = rect.top + message.clientY * ratio;
      const at = viewportPoint(clientX, clientY);
      let point = at;
      // The latch disables frame hit testing. Already queued wheels (even
      // from another frame) measured their points before the pan was drawn.
      const origin = message.type === "wheel" && wheelOrigin?.current;
      if (origin) {
        const { start, now } = origin;
        point = {
          x: start.x + ((at.x - now.x) * start.scale) / now.scale,
          y: start.y + ((at.y - now.y) * start.scale) / now.scale,
        };
      }
      if (message.type === "pinch") {
        // The page measured this step in the frame as it is drawn now: it
        // says no step until it hears the last was drawn (below). A late one
        // it measured before that, so it is placed from the last by how far
        // the fingers went on the screen (#33904).
        const held = pinchRef.current;
        const { screen } = message;
        const last = message.late && held?.last;
        const from = last && last.screen;
        const grew =
          from && screen && from.distance > 0
            ? screen.distance / from.distance
            : null;
        const spread =
          last && grew !== null ? last.spread * grew : message.distance * ratio;
        if (last && from && screen && grew !== null) {
          const unit = last.spread / from.distance;
          point = {
            x: last.at.x + (screen.x - from.x) * unit,
            y: last.at.y + (screen.y - from.y) * unit,
          };
        }
        const now = { at: point, spread, screen };
        if (message.phase === "move" && held) {
          held.last = now;
          onPinch(
            "step",
            pinchRef,
            point,
            held.spread > 0 ? spread / held.spread : 1,
          );
        } else {
          // Its start, or its first step this canvas hears. A start over a
          // pinch of its own that never ended starts again from what is
          // drawn.
          pinchRef.current = { spread, last: now };
          onPinch("start", pinchRef, point);
        }
        if (message.phase === "move") {
          // Drawn, and laid out, before the page measures its next step.
          frame.getBoundingClientRect();
          frame.contentWindow?.postMessage(planPinchDrawn(message.step), "*");
        }
        return;
      }
      if (message.type === "wheel") {
        const zoom = message.ctrlKey || message.metaKey;
        if (
          !acceptForwardedWheel(frame, {
            deltaX: message.deltaX,
            deltaY: message.deltaY,
            zoom,
          })
        )
          return;
        // A scroll area in the page has this gesture (#15779): the page
        // scrolls itself, the canvas stays. (A pinch is never a page's.)
        if (message.owner === "page" && !zoom) {
          // (A page hears no scroll in a component of its own.)
          memory.restCheck.cancel();
          return;
        }
        onWheel({
          deltaX: message.deltaX,
          deltaY: message.deltaY,
          deltaMode: message.deltaMode,
          zoom,
          point,
        });
      } else {
        onGesture(message.phase, message.scale, point);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    endTap,
    wheelOrigin,
    onWheel,
    earlyOfCopy,
    stir,
    coarse,
    onGesture,
    onPinch,
    viewportPoint,
    onFocusPage,
    pressId,
    page.key,
    unusedFrame,
    startBridge,
    memory,
    giveScroll,
  ]);

  // #30016: the Baker's frame gives up once its page has had `fallbackMs`
  // after its frame loaded (four times that before), and after each DOM it
  // says that is not yet settled, to say a settled DOM. Counted from the
  // frame's own load, not its first size: the bridge settles after load.
  useLayoutEffect(() => {
    bakeDeadline.current = null;
  }, [
    baking,
    mounted,
    frameLoaded,
    fallbackMs,
    onBakeFailed,
    page.key,
    source,
  ]);
  useLayoutEffect(() => {
    if (!baking || !mounted || !onBakeFailed) return;
    const html = source;
    // A settled but empty snapshot cannot extend the deadline indefinitely.
    const now = Date.now();
    bakeDeadline.current ??= now + (frameLoaded ? fallbackMs : fallbackMs * 4);
    const timer = setTimeout(
      () => {
        if (bakeRevision.current === bakeHeard && typeof html === "string")
          onBakeFailed(page.key, html);
      },
      Math.max(0, bakeDeadline.current - now),
    );
    return () => clearTimeout(timer);
  }, [
    baking,
    mounted,
    frameLoaded,
    bakeHeard,
    fallbackMs,
    onBakeFailed,
    page.key,
    source,
  ]);

  const { width, height } = drawnPageSize({
    viewport,
    baseWidth,
    fillHeight,
    maxHeight,
    memory: { state, known: start },
  });
  drawnWidthRef.current = width;
  // Where the page says that it is opening (`said`): the part of it on screen
  // that no composer covers. A strip too thin for the words has them reach
  // up out of it, never down behind the composer; none left, none are drawn.
  const saidIn = clear ?? shown ?? { x: 0, y: 0, width, height };
  const composerCuts =
    !!clear && !!shown && clear.y + clear.height < shown.y + shown.height;
  const fits = viewport === null && width <= baseWidth;
  useLayoutEffect(() => {
    onSize(sizeKey, { width, height, ...(fits ? { fits } : {}) });
  }, [onSize, sizeKey, width, height, fits]);
  // After its size is laid out (above), so a page shown before it measured
  // is shown again from the box it measured at (#11401).
  // Kept under its viewport too (#11392), as its size is.
  const measuring = state.kind === "measuring";
  useEffect(() => {
    if (!measuring) onMeasured(sizeKey);
  }, [measuring, sizeKey, onMeasured]);
  const ref = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (frame !== frameRef.current) {
        if (frame && unusedFrame && !bakingRef.current)
          unusedFrame.current = null;
        giveScroll();
        latchedPress.current = null;
        bridgeSent.current = false;
        if (frame && engineRef.current)
          memory.typedCheck.frameStarts(() => sizedHtmlKey(htmlRef.current));
        else memory.typedCheck.cancel();
        if (
          frame &&
          frame !== heardFrame.current &&
          engineRef.current &&
          !bakingRef.current
        )
          memory.restCheck.frameStarts(
            fieldsHeld(memory, htmlRef.current) ? null : copyRef.current,
            leastWidthRef.current,
            () => sizedHtmlKey(htmlRef.current),
          );
        else memory.restCheck.frameGoes();
        setQuestion(null);
        dropSentTaps();
        sentTap.current = null;
        clipOwnsScroll.current = false;
        restoresOut.current = 0;
        ownHeight.current = null;
        ownWidth.current = null;
        if (
          !bakingRef.current &&
          interactedRef.current &&
          Date.now() - lastUseRef.current < PLAN_USE_UNSAID_MS
        )
          onLeftInUseRef.current?.(pageRef.current.key);
        interactedRef.current = false;
        usedRef.current = false;
        changedRef.current = false;
        if (!frame) wantedRef.current = false;
        endDrawings(memory.drawings);
        for (const type of ["pointerenter", "pointerleave"] as const)
          frame?.addEventListener(type, onFramePointer);
        pointed.current = laterHeld.current = stirred.current = false;
        leftAt.current = -Infinity;
        staysOn.current = false;
        pressed.current = typedIn.current = false;
        loadRef.current = nextLoad();
        laterWait.current = LATER_MS;
        setLater(null);
        documentsRef.current = 0;
        againRef.current = false;
        firstSnapshotRef.current = null;
        const current = stateRef.current;
        floor.current =
          frame && twinStandsInRef.current && current.kind === "sized"
            ? current.height
            : null;
        // A frame that goes holds no focus, and ends its proxy.
        if (frameRef.current) {
          setKeyRing(null);
          onFrameFocusRef.current?.(pressIdRef.current, false);
          onFrameChangedRef.current?.(pressIdRef.current, false);
          proxyRef.current.frameGone();
        }
      }
      frameRef.current = frame;
      setFramed(frame !== null);
      if (frame === null) {
        setFrameLoaded(false);
        setLoadFallback(false);
        setAlike(false);
        setFrameKitGroups(null);
      }
    },
    [unusedFrame, giveScroll, memory, onFramePointer],
  );
  const onFrameLoad = useCallback(() => {
    latchedPress.current = null;
    setRevealed(true);
    setFrameLoaded(true);
    startAnew();
    startBridge();
    // A page loaded anew has a bridge of its own to hear from (#14205).
    // (What was taken stays: its wheel's message may still be on its way.)
    if (frameRef.current) wheelsOf(frameRef.current).forwarded = false;
    // A page loaded anew is not the one whose fingers were pinching: that
    // one's end will never come.
    if (pinchRef.current) {
      pinchRef.current = null;
      onPinchRef.current("end", pinchRef);
    }
  }, [startBridge]);

  // #30016: the twin's own measure stands for the page's until its frame is
  // shown, as a frame's first size does.
  const takeSize = useCallback((size: { width: number; height: number }) => {
    // A frame of this HTML has said the page's size: that stays its size
    // when the twin stands in again (the twin's own measure may differ, and
    // the box must not move at the swap).
    // Measured again at a new canvas width, the twin's height is the one
    // to take (the frame's was for the old width).
    const sizedAt = frameSizedAt.current;
    if (shownRef.current || sizedByFrame(sizedAt, baseWidthRef.current))
      return false;
    // Taken at a new width: the twin's measure is the page's from now on,
    // back at the old width too, until a frame says its own.
    frameSizedAt.current = null;
    setState((current) =>
      stateOfSize(current, size, declaredRef.current, baseWidthRef.current),
    );
    return true;
  }, []);
  const onTwinSize = useCallback(
    (size: { width: number; height: number }) => {
      if (takeSize(size)) memory.sizedBy = "preview";
    },
    [takeSize, memory],
  );
  // #33478: and so does its picture's, from its listing, with no twin
  // (`takesListing`). Coming back into the document is no reason to take it
  // again: a frame may have said another since, of HTML the host let go.
  const pictureWidth = listedSize?.width ?? 0;
  const pictureHeight = listedSize?.height ?? 0;
  const listing = listingOf(page, {
    width: pictureWidth,
    height: pictureHeight,
  });
  const drawable = picture !== null && !picture.failed;
  useLayoutEffect(() => {
    if (pictureHeight === 0 || twinShown) return;
    if (!takesListing(memory, listing, drawable)) return;
    memory.pictured = listing;
    if (takeSize({ width: pictureWidth, height: pictureHeight }))
      memory.sizedBy = "listing";
  }, [
    listing,
    pictureWidth,
    pictureHeight,
    drawable,
    twinShown,
    takeSize,
    memory,
  ]);
  const pictureHostRef = useRef<HTMLDivElement | null>(null);
  const pictureFieldsRef = useRef<HTMLDivElement | null>(null);
  // The size its picture is drawn at.
  const pictureScale = useRef<number | null>(null);
  // And the picture that is of: a new version's may not be drawn yet (#35311).
  const pictureDrawnOf = useRef<Pick<CanvasPicture, "picture" | "size"> | null>(
    null,
  );
  // The height its `vh` lengths are read at: its declared viewport's, its
  // screen's when that has a width alone, else the canvas's as it was, so the twin never compiles again as the
  // page measures itself.
  const twinReference = memory.reference;
  // A tap on the twin (one finger, down and up in place, the box not moved
  // meanwhile): a `#cp-page:` link in it shows that page at once; anything
  // else promotes the page and is made again in its frame.
  const twinTap = useRef<{
    pointerId: number;
    x: number;
    y: number;
    top: number;
    left: number;
    spoiled: boolean;
    mouse: boolean;
    /** What a mouse went down on, where it was read then. */
    on?: ClickedOn | null;
  } | null>(null);
  // #33435: where the box was when a mouse last clicked on the twin: a second
  // press there may be a double click.
  const twinClicked = useRef<{ top: number; left: number } | null>(null);
  const onTwinTapRef = useRef(onTwinTap);
  onTwinTapRef.current = onTwinTap;
  // When a pointer last went down or up on the twin: the focus a press
  // gives it is not a reach (a swipe may start there); only the keyboard's
  // and a screen reader's is.
  const twinPointerAt = useRef(-Infinity);
  // Where a press ended on the box it began on, a tap; null for one that
  // moved, or that a pan or a second finger took.
  const tapEnds = (event: ReactPointerEvent<HTMLDivElement>) => {
    twinPointerAt.current = Date.now();
    const down = twinTap.current;
    if (!down || down.pointerId !== event.pointerId) return null;
    twinTap.current = null;
    const box = event.currentTarget.getBoundingClientRect();
    return down.spoiled ||
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10 ||
      Math.abs(box.top - down.top) > 4 ||
      Math.abs(box.left - down.left) > 4 ||
      tapAllowed?.() === false
      ? null
      : box;
  };
  // #33479: a tap on a page that could not be opened in time starts it anew:
  // the frame that hangs, or the read of its HTML that never ended.
  const openAnew = () => {
    if (!pendingTapRef.current?.opens?.late) return;
    if (mounted) retry();
    page.onReadStuck?.();
  };
  const twinHandlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      twinPointerAt.current = Date.now();
      if (
        event.pointerType === "mouse" &&
        event.button === 0 &&
        !shownRef.current
      )
        holdPress(
          event.pointerId,
          event.currentTarget.closest("[data-page-key]"),
        );
      // On the proxy field itself: its own caret moves.
      if (proxyRef.current.owns(event.nativeEvent)) {
        twinTap.current = null;
        return;
      }
      if (twinTap.current && !event.isPrimary) {
        twinTap.current.spoiled = true;
        return;
      }
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const box = event.currentTarget.getBoundingClientRect();
      twinTap.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        top: box.top,
        left: box.left,
        spoiled: false,
        mouse: event.pointerType === "mouse",
        // Read now (#33435): the press takes the focus from a field in the
        // copy, which may then be drawn again before the button is up. Only
        // after a click or typing the page answers unseen: it takes a while on
        // a large page, and each pan begins with a press.
        on:
          event.pointerType === "mouse" &&
          (sentUnseen.current ||
            !!pendingTapRef.current ||
            proxyRef.current.isActive() ||
            proxyRef.current.isWaiting()) &&
          event.currentTarget !== pictureHostRef.current
            ? clickedOn(
                twinElementAt(
                  event.currentTarget,
                  event.clientX,
                  event.clientY,
                ),
              )
            : undefined,
      };
    },
    // Scrolled between its two presses, it is no double click.
    onWheelCapture: () => {
      twinClicked.current = null;
    },
    // The second press of a double click, as the browser counts them (the
    // person's own setting), is sent as one, at the press: the frame can be
    // shown before the button is up, and the page then gets neither its click
    // nor its double click (#33435). A field, a link to another page and a
    // picture take it as two taps.
    onMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => {
      const first = twinClicked.current;
      twinClicked.current = null;
      const down = twinTap.current;
      if (
        !first ||
        !down?.mouse ||
        down.spoiled ||
        event.button !== 0 ||
        event.detail !== 2 ||
        Math.abs(down.top - first.top) > 4 ||
        Math.abs(down.left - first.left) > 4 ||
        proxyRef.current.isActive() ||
        tapAllowed?.() === false
      )
        return;
      const host = event.currentTarget;
      const hit = twinElementAt(host, event.clientX, event.clientY);
      const href = hit && closestOwn(hit, "a[href]")?.getAttribute("href");
      if (twinTextControl(hit) || href?.startsWith("#cp-page:")) return;
      twinTap.current = null;
      const box = host.getBoundingClientRect();
      const ratio =
        box.width > 0 && host.offsetWidth > 0
          ? box.width / host.offsetWidth
          : scale || 1;
      setReachedFor(true);
      onTwinTapRef.current?.(pressId, {
        x: (event.clientX - box.left) / ratio + (twin?.scroll?.x ?? 0),
        y: (event.clientY - box.top) / ratio + (twin?.scroll?.y ?? 0),
        double: true,
        mouse: true,
        typing: takesTyping(hit),
        keys: tapKeys(event),
        on: clickedOn(hit),
        shot: twinShot(host),
      });
      // Its click is made: there is none to lose at the release (#35654).
      endPress();
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      const pressed = twinTap.current?.on;
      const box = tapEnds(event);
      if (!box) return;
      const host = event.currentTarget;
      const hit = twinElementAt(host, event.clientX, event.clientY);
      const link = hit && closestOwn(hit, "a[href]");
      const href = link?.getAttribute("href") ?? "";
      if (href.startsWith("#cp-page:")) {
        let target = href.slice("#cp-page:".length);
        try {
          target = decodeURIComponent(target);
        } catch {
          // As written.
        }
        if (target) onFocusPage(target);
        return;
      }
      // A picture's box may be laid out at its size on screen (#33478).
      const onPicture = host === pictureHostRef.current;
      const laidWidth = onPicture ? width : host.offsetWidth;
      const ratio =
        box.width > 0 && laidWidth > 0 ? box.width / laidWidth : scale || 1;
      // #30096: a text field takes the focus here, inside the tap, so the
      // keyboard opens; the page is promoted as for any tap.
      const control = proxyRef.current.isTaking() ? null : twinTextControl(hit);
      if (control)
        proxyRef.current.start(control, event.clientX, pendingTapRef.current);
      const point = {
        x: (event.clientX - box.left) / ratio,
        y: (event.clientY - box.top) / ratio,
      };
      const drawn = onPicture ? pictureDrawnAt(host, point.y) : null;
      const controls = drawn ? pictureControlsAt(drawn.controls, point) : [];
      const at = drawn && pictureFieldAt(drawn.fields, point);
      // One under a panel there is not the field that was tapped.
      const field =
        at &&
        (!at.control ||
          controls.some(({ path }) => `${path}` === `${at.control!.path}`))
          ? at
          : null;
      const layer = pictureFieldsRef.current;
      // A tap elsewhere on the page ends the field the person was typing in.
      if (onPicture) proxyRef.current.leave();
      if (onPicture) openAnew();
      if (field && layer) {
        // Scaled only while a field is in it (`pictureFieldsScale`).
        layer.style.transform = pictureFieldsScale ?? "";
        if (
          !proxyRef.current.startOnPicture({
            layer,
            field,
            drawn: 1,
            paper: page.paper?.backgroundColor,
            clientX: event.clientX,
            pendingTap: pendingTapRef.current,
          })
        )
          layer.style.transform = "";
      }
      setReachedFor(true);
      if (event.pointerType === "mouse" && !onPicture)
        twinClicked.current = { top: box.top, left: box.left };
      onTwinTapRef.current?.(pressId, {
        x: point.x + (onPicture ? 0 : (twin?.scroll?.x ?? 0)),
        y: point.y + (onPicture ? 0 : (twin?.scroll?.y ?? 0)),
        // The live page may be laid out differently: found there by name.
        ...(onPicture ? { controls } : { shot: twinShot(host) }),
        mouse: event.pointerType === "mouse",
        typing: onPicture ? field !== null : takesTyping(hit),
        ...(event.pointerType === "mouse"
          ? {
              keys: tapKeys(event),
              ...(onPicture
                ? {}
                : { on: pressed === undefined ? clickedOn(hit) : pressed }),
            }
          : {}),
      });
    },
    onPointerCancel: () => {
      twinPointerAt.current = Date.now();
      twinTap.current = null;
    },
  };
  // #33479: the note a page drawn from its picture shows takes its own taps:
  // none reaches what it covers, on this page or the one above it. On one
  // that says the page could not be opened, the page is tried again, with
  // nothing pressed. A pan or a pinch from it is the canvas's. It answers the
  // click, a tap's last event: the words change with it, and a click after
  // that would be on what they covered. A screen reader's may be the only one.
  const noteRefusedAt = useRef(-Infinity);
  const noteHandlers = {
    ...twinHandlers,
    onMouseDown: undefined,
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      noteRefusedAt.current = -Infinity;
      twinHandlers.onPointerDown(event);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!tapEnds(event)) noteRefusedAt.current = Date.now();
    },
    onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
      if (Date.now() - noteRefusedAt.current < 500) return;
      onNoteTap?.(event.currentTarget);
      // A keyboard's or a screen reader's: its button goes with the words.
      if (event.detail === 0) event.currentTarget.focus();
      const tap = pendingTapRef.current;
      if (tap?.opens && !tap.opens.late) return;
      proxyRef.current.leave();
      openAnew();
      setReachedFor(true);
      const { x, y } = tap ?? saidIn;
      onTwinTapRef.current?.(pressId, { x, y, controls: [] });
    },
  };
  // #33478: on a touch screen a mouse or trackpad over a page makes it live
  // too, drawn from a picture or a preview. The page is under it for a
  // moment, still: one scrolled past is not.
  const onTwinHoverRef = useRef(onTwinHover);
  onTwinHoverRef.current = onTwinHover;
  const hoverTimer = useRef<number | null>(null);
  const endHover = useCallback(() => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  useEffect(() => endHover, [endHover]);
  const hoverHandlers = coarse
    ? {
        onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
          if (event.pointerType !== "mouse" || event.buttons !== 0) {
            endHover();
            return;
          }
          if (hoverTimer.current !== null) return;
          const host = event.currentTarget;
          const wait = (top: number, left: number) => {
            hoverTimer.current = window.setTimeout(() => {
              hoverTimer.current = null;
              if (!twinStandsInRef.current || !host.isConnected) return;
              const box = host.getBoundingClientRect();
              if (Math.abs(box.top - top) + Math.abs(box.left - left) > 1)
                wait(box.top, box.left);
              else onTwinHoverRef.current?.(pressIdRef.current);
            }, PLAN_TOUCH_HOVER_PROMOTE_MS);
          };
          const box = host.getBoundingClientRect();
          wait(box.top, box.left);
        },
        onPointerLeave: endHover,
      }
    : {};
  const frameHeight = frameClip ? frameClip.height : height;
  const clipShownTop = !frameClip
    ? 0
    : clipScrolledAt === null
      ? frameClip.top
      : Math.max(0, Math.min(height - frameClip.height, clipScrolledAt));
  // The person reached for this page itself (a tap on its twin, or the
  // keyboard), not the canvas for nearness: if its frame stalls, it says so
  // after `stillLoadingMs`, as a frame with no twin does.
  const [reachedFor, setReachedFor] = useState(false);
  if (reachedFor && (showing || !mounted || !backed)) setReachedFor(false);
  // While its twin stands in for it (no frame shown over it), the twin is
  // the page for the keyboard and a screen reader: one stop in tab order,
  // named by its title. Focus, Enter or Space reach for it; once its frame
  // is shown, the focus moves into the frame.
  const twinStandsIn = backed && !(showing && mounted);
  twinStandsInRef.current = twinStandsIn;
  // #33476: WebKit (not on iOS) gives a touch to a hidden frame over the twin
  // though it takes no pointer events, so the tap would miss the twin and
  // never make its page live. It gives none to what is clipped away.
  // Only in WebKit: elsewhere a clipped page may count as out of view, and
  // one that draws once it is seen would never draw. Not while it is carried:
  // its label is drawn in there too.
  const hiddenClip =
    textProxyWanted && twinStandsIn && !lifted ? "inset(50%)" : undefined;
  /** The keyboard brought the focus to its twin, not a click (#34653): one
   *  that types on after a click is `:focus-visible` too. */
  const keyed = useRef(false);
  const twinHostRef = useRef<HTMLDivElement | null>(null);
  // #33435: the keyboard's focus went from its twin to its frame, where
  // nothing has it yet: the box keeps the ring until something does, and
  // drops it while the focus is away from the frame.
  const [keyRing, setKeyRing] = useState<"on" | "away" | null>(null);
  // Seen here too: a page need not say that the focus left it.
  useEffect(() => {
    if (keyRing === null) return;
    const onFocusIn = (event: FocusEvent) => {
      const here = event.target === frameRef.current;
      setKeyRing((ring) => ring && (here ? "on" : "away"));
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [keyRing]);
  // #33476: the colour its twin last painted behind the page, for the box
  // that stands in for it (`boxed`).
  const paperSeen = useRef(memory.paper);
  const onTwinDrawn = useCallback(() => {
    const seen = twinHostRef.current?.style.backgroundColor;
    // (None of its own under a picture or a gradient.)
    paperSeen.current = seen && !TRANSPARENT.test(seen) ? seen : null;
  }, []);
  // Of a page that may be dark the host knows no colour of its own, only the
  // canvas's: until its twin has said one, a near-black hole on a dark theme
  // (#30586). Its box, or its tiles still to come, then take the placeholder's.
  const saidPaper = paperSeen.current ?? page.paper?.backgroundColor;
  const paper = saidPaper?.startsWith("var(") ? undefined : saidPaper;
  const onTwinReachRef = useRef(onTwinReach);
  onTwinReachRef.current = onTwinReach;
  const reachTwin = () => {
    tapLost.current = false;
    setReachedFor(true);
    wanted();
    onTwinReachRef.current?.(pressId);
  };
  const twinAccess = twinStandsIn
    ? {
        tabIndex: 0,
        role: "button",
        "aria-label": page.title,
        "aria-hidden": undefined,
        onFocus: (event: ReactFocusEvent<HTMLDivElement>) => {
          if (proxyRef.current.owns(event.nativeEvent)) return;
          if (Date.now() - twinPointerAt.current <= 1_000) {
            keyed.current = false;
            return;
          }
          keyed.current = event.currentTarget.matches(":focus-visible");
          reachTwin();
        },
        onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
          // Typed in the proxy field: its own.
          if (proxyRef.current.owns(event.nativeEvent)) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          reachTwin();
        },
        // A screen reader's activation is a click with no pointer.
        onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
          if (proxyRef.current.owns(event.nativeEvent)) return;
          if (event.detail === 0) reachTwin();
        },
      }
    : { tabIndex: -1 };
  const boxAccess =
    mounted && !twinStandsIn
      ? { role: "group", "aria-label": page.title, tabIndex: 0 }
      : {};
  // Before the browser can drop the focus from the twin it has just hidden.
  useLayoutEffect(() => {
    const host = twinHostRef.current ?? pictureHostRef.current;
    if (!showing || !mounted || !host) return;
    // The proxy field keeps its focus (#30096).
    if (
      document.activeElement === host &&
      !tapLost.current &&
      !proxyRef.current.isActive()
    ) {
      setKeyRing(keyed.current && host.matches(":focus-visible") ? "on" : null);
      frameRef.current?.focus();
    }
  }, [showing, mounted]);

  const frame = (
    // A new attempt (Try again) is a new frame.
    <Fragment key={attempt}>
      {page.render({
        ref,
        style: {
          display: "block",
          width,
          height: frameHeight,
          border: 0,
          // Over its twin, the frame takes the pointer only once it is shown.
          ...(engine ? { pointerEvents: showing ? "auto" : "none" } : {}),
        },
        reveal: {
          opacity: showing ? 1 : 0,
          // Over its twin the swap is the same pixels: no fade.
          transition: backed ? "none" : "opacity 150ms ease-out",
        },
        // Never so far down that the page's end cuts them.
        inView: {
          marginLeft: saidIn.x,
          marginTop: Math.min(
            saidIn.y,
            Math.max(0, height - PLAN_WORDS_HEIGHT),
          ),
          width: saidIn.width,
        },
        onLoad: onFrameLoad,
      })}
    </Fragment>
  );

  // Hidden only where its shown frame covers all of it: not while its proxy
  // field shows through the frame's hole (#30096). #30711: delay hiding the
  // twin by 2 animation frames after the opaque iframe reveals so the
  // compositor presents the frame first; uncover immediately when `showing`
  // or `mounted` flips false. #30586: once the opaque frame is shown, drop
  // any fading placeholder immediately so nothing bleeds through it.
  const wantTwinCovered = showing && mounted && !frameClip && !proxy.active;
  const [twinCoveredReady, setTwinCoveredReady] = useState(false);
  if (!wantTwinCovered && twinCoveredReady) setTwinCoveredReady(false);
  useEffect(() => {
    if (!wantTwinCovered) {
      setTwinCoveredReady(false);
      return;
    }
    if (typeof requestAnimationFrame !== "function") {
      setTwinCoveredReady(true);
      return;
    }
    let frame2: number | null = null;
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        setTwinCoveredReady(true);
      });
    });
    return () => {
      cancelAnimationFrame(frame1);
      if (frame2 !== null) cancelAnimationFrame(frame2);
    };
  }, [wantTwinCovered]);
  const twinCovered =
    wantTwinCovered &&
    (typeof requestAnimationFrame !== "function" || twinCoveredReady);
  // #33435: on Linux, hidden, it also gives up its layer (`unlayered`), but
  // never while the canvas moves: a page that went live just before a zoom
  // keeps it to the zoom's end. Not on macOS, where the hidden layer costs a
  // zoom nothing and dropping it makes the page pause as it goes live.
  const [twinUnlayered, setTwinUnlayered] = useState(false);
  const unlayered =
    twinCovered && (twinUnlayered || (!moving && isLinuxWebKit()));
  if (unlayered !== twinUnlayered) setTwinUnlayered(unlayered);

  // #34790: a page about to go live is drawn from the size under its largest
  // until its frame covers it, and under the frame too. One already drawn from
  // the largest stays so until then, and one whose frame is slow gets it.
  const opens = picture?.opens === true && picture.under !== null;
  const [slowToOpen, setSlowToOpen] = useState(false);
  // #35311: a canvas put away has no frame to be slow, so its time there does
  // not count, and the wait starts afresh once it is shown.
  const waitsToOpen = opens && !twinCovered && !putAway;
  if (!waitsToOpen && slowToOpen) setSlowToOpen(false);
  useEffect(() => {
    if (!waitsToOpen) return;
    const timer = setTimeout(() => setSlowToOpen(true), PLAN_PICTURE_OPEN_MS);
    return () => clearTimeout(timer);
  }, [waitsToOpen]);
  // While its place is being given up it is neither: its largest size is
  // drawn under the frame, which then goes.
  // #35311: nor does any page of a canvas put away get its largest size. One
  // drawn from it already keeps it, but not for another version of the page.
  const drawnOf = pictureDrawnOf.current;
  const drawnLargest =
    picture !== null &&
    pictureScale.current === picture.size.scale &&
    (!putAway || (drawnOf !== null && samePicturedPage(drawnOf, picture)));
  const pictureSpared =
    picture !== null &&
    picture.under !== null &&
    ((opens && twinCovered) ||
      ((putAway || (opens && !slowToOpen)) && !drawnLargest));

  // #31247: its box, where a layered toolbar is put while it is not raised;
  // and whether its toolbar is in use (its menu open, or the focus in it),
  // which keeps it mounted however far the page is from the view.
  const [pageBox, setPageBox] = useState<HTMLDivElement | null>(null);
  const [toolbarHeld, setToolbarHeld] = useState(false);
  useLayoutEffect(() => {
    memory.toolbarHeld = toolbarHeld;
  }, [memory, toolbarHeld]);
  // #33478: what it comes back with, should the canvas leave it out.
  useLayoutEffect(() => {
    memory.mounted = true;
    return () => {
      memory.mounted = false;
      memory.toolbarHeld = false;
      memory.state = stateRef.current;
      keepFrameSize(memory, frameSizedAt.current, htmlRef.current);
      memory.paper = paperSeen.current;
    };
  }, [memory]);
  // #33478: drawn from its picture alone, its box is laid out at its size on
  // screen, with no transform: a page scaled by one is backed at full device
  // resolution. `laid`: its layout px for each of its own; `inBox`: the
  // screen px for each px laid out in it.
  const flat = picture?.stands === true && !twinShown && pageScale !== 1;
  const laid = flat ? pageScale : 1;
  const inBox = flat ? 1 : scale;
  const at = lifted ?? position;
  const pictureFieldsScale = flat ? `scale(${laid})` : undefined;
  return (
    <div
      ref={setPageBox}
      data-testid="plan-canvas-page"
      data-page-key={page.key}
      data-state={state.kind}
      data-mounted={mounted}
      data-revealed={showing}
      data-slow={
        slow && framed && !showing && (!backed || reachedFor) && !baking
          ? true
          : undefined
      }
      data-lifted={lifted ? true : undefined}
      // #30155: while its frame is live, the page is one stop for the
      // keyboard and a screen reader, named by its title; the next Tab
      // enters its frame. While its twin stands in, the twin is that stop
      // (`twinAccess`).
      {...boxAccess}
      // Clicks on a page are the page's; this keeps them off the canvas's drag.
      onPointerDown={(event) => {
        event.stopPropagation();
        // The wheel latch keeps a live frame out of hit testing for 200 ms.
        // Remember only presses that fell through it onto the bare page box.
        latchedPress.current =
          showing &&
          frameRef.current &&
          event.target === event.currentTarget &&
          event.button === 0 &&
          event.currentTarget.closest("[data-wheeling]")
            ? { x: event.clientX, y: event.clientY }
            : null;
      }}
      onPointerCancel={() => {
        latchedPress.current = null;
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      // #25494: a click on the page's box or label (its frame's layer too,
      // through the portal) is this page's, never the empty canvas's.
      onClick={(event) => {
        event.stopPropagation();
        // A direct frame may have no bridge. The box owns this press.
        onPress?.(pressId);
        const frame = frameRef.current;
        const down = latchedPress.current;
        latchedPress.current = null;
        if (
          !down ||
          !frame?.contentWindow ||
          !showing ||
          event.target !== event.currentTarget ||
          Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
        )
          return;
        const rect = frame.getBoundingClientRect();
        if (
          down.x < rect.left ||
          down.x >= rect.right ||
          down.y < rect.top ||
          down.y >= rect.bottom
        )
          return;
        const ratio = frame.offsetWidth / rect.width;
        // Step zero delivers the live click without a second host press.
        frame.contentWindow.postMessage(
          planReplayTap(
            {
              x: (down.x - rect.left) * ratio,
              y: (down.y - rect.top) * ratio,
            },
            0,
          ),
          "*",
        );
      }}
      data-linked={linked || undefined}
      data-key-ring={(keyRing === "on" && showing) || undefined}
      // `cpc-bg-background`: the box is drawn in the canvas's background
      // colour (`--cpc-background`), under its frame until that draws.
      className={cx(
        "cpc-page cpc-bg-background",
        flat && "cpc-page--flat",
        lifted && "cpc-lifted",
      )}
      style={
        {
          ...(flat
            ? { left: at.x * laid, top: at.y * laid }
            : pagePosition(at, pageScale)),
          width: width * laid,
          height: height * laid,
          // #30155: its keyboard focus ring, at 2 screen px whatever the zoom.
          ...(flat ? { "--cpc-laid": laid } : {}),
          "--cpc-focus-width": `${2 / inBox}px`,
          "--cpc-focus-offset": `${3 / inBox}px`,
        } as CSSProperties
      }
    >
      {linked ? (
        // #25494: around the frame, at 2 screen px whatever the zoom, outside
        // its box so a frame drawn in its own layer never covers it.
        <div
          data-testid="plan-canvas-linked"
          data-part="ring"
          aria-hidden="true"
          className="cpc-linked-ring"
          style={{
            inset: -3 / inBox,
            borderWidth: 2 / inBox,
            boxShadow: `0 0 0 ${5 / inBox}px var(--cpc-linked-glow)`,
          }}
        />
      ) : null}
      <PageLabel
        page={page}
        width={width * laid}
        scale={inBox}
        movable={movable}
        linked={linked}
        room={labelRoom * laid}
        lifted={lifted !== null}
        onPointerDown={
          movable && onGrab ? (event) => onGrab(index, event) : undefined
        }
        onFit={() => onFocusPage(pressId)}
        kitGroups={kitStrip}
        onKitState={chooseKitState}
        coarse={coarse}
      />
      {page.actions && (toolbarKept || toolbarHeld) ? (
        <PageToolbar
          page={page}
          placement={toolbar}
          revealed={toolbarRevealed}
          linked={linked}
          coarse={coarse}
          scale={scale}
          homeScale={inBox}
          onSize={onToolbarSize}
          // #23116, #31247: on a touch screen the frames are drawn in a
          // layer over the content. The toolbar is drawn in its box, unless
          // its page's frame is in that layer (or its menu is open, or the
          // page is carried): then in the frame-free toolbars' layer over
          // it, so no frame covers it and the frames' layer paints nothing.
          layered={layered}
          home={pageBox}
          layer={toolbarsLayer}
          raise={(mounted && !baking) || lifted !== null}
          onHeld={setToolbarHeld}
          box={{
            x: lifted?.x ?? position.x,
            y: lifted?.y ?? position.y,
            width,
            height,
          }}
          lifted={lifted !== null}
        />
      ) : null}
      {pending || (fading && !wantTwinCovered) ? (
        <PendingPage
          page={page}
          width={width}
          height={height}
          scale={scale}
          shown={shown}
        />
      ) : null}
      {twin ? (
        <ShadowTwin
          html={twin.html}
          // #30586: mounted where its placeholder was, it fades in over it;
          // a frame swapped over it later is not faded (as before).
          data-fade-in={fading || undefined}
          style={
            blankTwin
              ? { opacity: 0 }
              : fading
                ? { animation: `cpc-fade-in ${PLAN_TWIN_FADE_MS}ms ease-out` }
                : undefined
          }
          paper={page.paper?.backgroundColor}
          width={width}
          height={height}
          referenceHeight={viewport?.height ?? twinReference}
          screenHeight={viewport?.height}
          // Hidden only where its shown frame covers all of it: not while
          // its proxy field shows through the frame's hole (#30096).
          covered={twinCovered}
          unlayered={unlayered}
          flat={flatTwin}
          hold={proxy.active}
          shot={twin.shot}
          scroll={twin.scroll}
          onSize={onTwinSize}
          onDrawn={onTwinDrawn}
          ref={twinHostRef}
          {...twinHandlers}
          {...hoverHandlers}
          {...twinAccess}
          // Its proxy field has the focus, and is read out.
          {...(proxy.active ? { "aria-hidden": undefined } : {})}
        />
      ) : null}
      {picture && pictureShown ? (
        // #33478: over its twin, it is only what the twin will look like: the
        // twin under it takes the pointer and the focus. Not one its scripts
        // have yet to fill in: that is another page than the one seen.
        <PagePictureView
          store={pictureStore}
          viewport={pictureViewport}
          picture={picture.picture}
          size={picture.size}
          under={picture.under}
          spared={pictureSpared}
          box={{ x: at.x, y: at.y, width, height }}
          drawn={laid}
          covered={twinCovered}
          undrawn={!paper && !twinSeen}
          paper={twinSeen ? undefined : paper}
          overPage={twinShown}
          onReady={(ready) => onPictureReady?.(pressId, ready)}
          onFail={() => onPictureFail?.(pressId, picture.picture)}
          onHeader={(header) => {
            pictureScale.current = header?.scale ?? null;
            pictureDrawnOf.current = header && picture;
            onPictureDrawn?.(pressId, pictureScale.current);
          }}
          waiting={
            twinShown ? undefined : (
              <PendingPage
                page={page}
                width={width * laid}
                height={height * laid}
                scale={scale / laid}
                shown={
                  shown && {
                    x: shown.x * laid,
                    y: shown.y * laid,
                    width: shown.width * laid,
                    height: shown.height * laid,
                  }
                }
              />
            )
          }
          ref={pictureHostRef}
          {...(twinSeen
            ? { style: { pointerEvents: "none" } }
            : {
                ...twinHandlers,
                ...hoverHandlers,
                ...(twinShown ? {} : twinAccess),
              })}
          {...(proxy.active ? { "aria-hidden": undefined } : {})}
        />
      ) : null}
      {picture || (page.picture && proxy.active) ? (
        <div
          // Its field's own style is the page's: clipped to the page's box, as
          // its frame clips the field it stands in for.
          className="cpc-picture-fields"
          data-testid="plan-canvas-picture-fields"
        >
          <div
            ref={pictureFieldsRef}
            style={proxy.active ? { transform: pictureFieldsScale } : undefined}
          />
        </div>
      ) : null}
      {mounted && layered ? (
        frameLayer ? (
          createPortal(
            // Over its box in the frames' layer, as the box is drawn: raised
            // with it while carried, which draws its ring and label again
            // here, above the other pages' frames, as the box does in the
            // content. Until its page has drawn, the box's loading state and
            // "Try again" take the touches.
            <div
              data-testid="plan-canvas-frame"
              data-frame-key={page.key}
              // #30019: the Baker's hidden frame, not one of the live pool's.
              data-baking={baking ? "true" : undefined}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              className={cx("cpc-frame", lifted && "cpc-lifted")}
              style={{
                left: lifted?.x ?? position.x,
                top: (lifted?.y ?? position.y) + clipShownTop,
                width,
                height: frameHeight,
                pointerEvents: showing ? "auto" : "none",
                // #30096: the hole its proxy field shows through.
                // #33476: and none of it while its twin stands in for it.
                clipPath: proxy.hole ?? hiddenClip,
                WebkitClipPath: proxy.hole ?? hiddenClip,
              }}
            >
              {lifted ? (
                <PageLabel
                  page={page}
                  width={width}
                  scale={scale}
                  movable={movable}
                  linked={linked}
                  room={labelRoom}
                  lifted
                  copy
                  kitGroups={kitStrip}
                  coarse={coarse}
                />
              ) : null}
              {frame}
            </div>,
            frameLayer,
          )
        ) : null
      ) : mounted ? (
        engine ? (
          // Above its twin (which is positioned), so the frame is drawn
          // over it; always there for a page in the engine, so its frame
          // never changes parent (which reloads it).
          <div
            className="cpc-twin-frame"
            // #30096: the hole its proxy field shows through.
            style={
              proxy.hole
                ? { clipPath: proxy.hole, WebkitClipPath: proxy.hole }
                : undefined
            }
          >
            {frame}
          </div>
        ) : (
          frame
        )
      ) : backed || pending ? null : tapToLoad ? (
        <TapToLoad
          page={page}
          waiting={waiting}
          width={width}
          height={height}
          scale={scale}
          shown={shown}
          onTapToLoad={onTapToLoad}
        />
      ) : (
        <div
          data-testid="plan-canvas-placeholder"
          data-kind={boxed ? "paper" : "empty"}
          aria-hidden="true"
          // Paper in the canvas's own colour (a page that may be dark and
          // paints none) takes the pending page's step off it (#30586).
          className={boxed && !paper ? "cpc-pending" : undefined}
          style={{
            width,
            height,
            backgroundColor: boxed ? paper : undefined,
          }}
        />
      )}
      {mounted && framed && !showing && !backed && !baking ? (
        <div
          data-testid="plan-canvas-loading"
          aria-hidden="true"
          className="cpc-loading"
        >
          <PlanSkeleton rows={8} />
        </div>
      ) : null}
      {said && (clear || !shown) ? (
        <div
          data-testid="plan-canvas-opening"
          className="cpc-still-loading cpc-opening"
          style={{
            // Over the part of the page on screen, away from what was tapped.
            left: saidIn.x * laid,
            ...(composerCuts
              ? {
                  top: "auto",
                  bottom: (height - saidIn.y - saidIn.height) * laid,
                  minHeight: saidIn.height * scale,
                  transformOrigin: "0 100%",
                }
              : {
                  top: saidIn.y * laid,
                  height: saidIn.height * scale,
                  transformOrigin: "0 0",
                }),
            width: saidIn.width * scale,
            justifyContent:
              pendingTap && pendingTap.y < saidIn.y + saidIn.height / 2
                ? "flex-end"
                : "flex-start",
            transform: `scale(${1 / inBox})`,
          }}
        >
          <div
            role="status"
            tabIndex={-1}
            className="cpc-still-loading-note"
            {...noteHandlers}
          >
            {said === "opening" ? (
              "Opening…"
            ) : (
              <>
                <span className="cpc-opening-page">
                  Couldn’t open{" "}
                  {page.title.trim() ? `“${page.title.trim()}”` : "this page"}.
                </span>{" "}
                <button type="button" className="cpc-opening-again">
                  Tap to try again.
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
      {mounted &&
      framed &&
      !showing &&
      slow &&
      (!backed || reachedFor) &&
      !said &&
      !baking ? (
        // At the frame's top, drawn at the screen's size whatever the zoom
        // (as the label is) and no wider or taller than the frame's box, so
        // it stays inside it and clear of the composer at the canvas's end.
        <div
          data-testid="plan-canvas-still-loading"
          className="cpc-still-loading"
          style={{
            width: width * scale,
            maxHeight: height * scale,
            transform: `scale(${1 / inBox})`,
            transformOrigin: "0 0",
          }}
        >
          <div role="status" className="cpc-still-loading-note">
            <span>Still loading this page…</span>
            <button
              type="button"
              data-testid="plan-canvas-retry"
              onClick={retry}
              className="cpc-retry"
            >
              Try again
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** What the canvas makes anew for a card each time it renders: compared by
 *  what they hold. */
const MADE_EACH_RENDER: ReadonlySet<string> = new Set([
  "position",
  "shown",
  "clear",
  "twin",
  "picture",
  "listedSize",
  "frameClip",
  "lifted",
]);

function sameProps(was: object, now: object, inside = false): boolean {
  const before = was as Record<string, unknown>;
  const after = now as Record<string, unknown>;
  const names = Object.keys(after);
  return (
    names.length === Object.keys(before).length &&
    names.every((name) => {
      const [a, b] = [before[name], after[name]];
      if (Object.is(a, b)) return true;
      return (
        !inside &&
        MADE_EACH_RENDER.has(name) &&
        !!a &&
        !!b &&
        sameProps(a, b, true)
      );
    })
  );
}

/** #33435: a page's card, drawn again only when something it is given has
 *  changed. The canvas renders a few times for each still copy it mounts, and
 *  a card may read all of its page's text to draw its frame. */
const CanvasPage = memo(CanvasPageCard, (was, now) => sameProps(was, now));

/** #33479: how long after a use a page's change may still be unsaid, in ms: the
 *  bridge waits for the page to be still, up to a second while it is not
 *  (`SNAPSHOT_MAX_WAIT`). */
const PLAN_USE_UNSAID_MS = 1_200;

/** #30586: how long a twin takes to fade in over its placeholder, in ms. */
const PLAN_TWIN_FADE_MS = 150;

/** #30586: the least on-screen width (screen px) of a placeholder's box
 *  that draws its title and rows; a narrower slice is its paper alone. */
const PLAN_PENDING_MIN_TEXT_PX = 64;

/**
 * A page in the twin engine whose twin or frame has not drawn yet (#30586):
 * its box on a paper a step off the canvas's background (never a dark
 * design's black), with its title (cut with an ellipsis), "Drawing…" and
 * skeleton rows drawn at the screen's size whatever the zoom, as the label
 * is, at the top of the part of the box on screen and clipped to the box.
 */
function PendingPage({
  page,
  width,
  height,
  scale,
  shown = null,
}: {
  page: PlanCanvasPage;
  width: number;
  height: number;
  scale: number;
  /** The part of the box on screen, from its top-left; null: all of it. */
  shown?: CanvasRect | null;
}) {
  // A sliver of a box at the screen's edge is drawn as paper alone: its text
  // squeezed in there would be stray marks, not a title.
  const room = (shown?.width ?? width) * scale;
  return (
    <div
      data-testid="plan-canvas-placeholder"
      data-kind="pending"
      aria-hidden="true"
      className="cpc-pending"
      style={{ width, height }}
    >
      {room < PLAN_PENDING_MIN_TEXT_PX ? null : (
        <div
          data-testid="plan-canvas-placeholder-text"
          className="cpc-pending-text"
          style={{
            left: shown?.x ?? 0,
            top: shown?.y ?? 0,
            width: (shown?.width ?? width) * scale,
            maxHeight: (shown?.height ?? height) * scale,
            transform: `scale(${1 / scale})`,
            transformOrigin: "0 0",
          }}
        >
          <span
            data-testid="plan-canvas-placeholder-title"
            className="cpc-pending-title"
          >
            {page.title}
          </span>
          <span
            data-testid="plan-canvas-placeholder-hint"
            className="cpc-pending-hint"
          >
            Drawing…
          </span>
          <PlanSkeleton rows={5} />
        </div>
      )}
    </div>
  );
}

/**
 * A page's label above its box, drawn at the screen's size whatever the
 * zoom: its title, size and meta, and while it can be moved a drag handle.
 * Its actions are in its side toolbar (`PageToolbar`, #30590), so the title
 * has the label's whole width. The title is a button that fits the page to
 * the screen (`onFit`), as the Pages menu does; a press on it never picks
 * the page up (`grabPage` leaves buttons alone). A `copy` (#23116, the label a carried page's frame draws again
 * above the other frames) only looks the same: it takes no pointer and no
 * focus and is hidden from assistive technology.
 *
 * #30019: it sits `PLAN_LABEL_RING_OUT` screen px off its box (its line where
 * it was), so a linked page's ring never meets its own label. With too little
 * `room` above the box for all of it (rows close together at low zoom) it is
 * compact, and no taller than the room a linked page's ring above leaves it. A narrow label's Linked chip is
 * its icon, the word kept for screen readers; the chip is never cut.
 */
function PageLabel({
  page,
  width,
  scale,
  movable,
  lifted,
  onPointerDown,
  onFit,
  copy = false,
  linked = false,
  room = Infinity,
  kitGroups = [],
  onKitState,
  coarse = false,
}: {
  page: PlanCanvasPage;
  width: number;
  scale: number;
  movable: boolean;
  lifted: boolean;
  /** #25494: a Linked chip after the title. */
  linked?: boolean;
  /** #30019: the room above its box, in content px. */
  room?: number;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** #30590: its title was clicked (or pressed with Enter or Space): show
   *  the page whole. */
  onFit?: () => void;
  copy?: boolean;
  /** #30658: its state groups (two states or more), for its state strip. */
  kitGroups?: PlanKitGroup[];
  onKitState?: (change: PlanKitStateChange) => void;
  /** #30658: a touch screen's: its strip's pills are touch-sized. */
  coarse?: boolean;
}) {
  const viewport = page.viewport ?? null;
  const sized =
    viewport && !page.hideSize
      ? `${page.title} · ${viewportLabel(viewport)}`
      : page.title;
  // A copy carries no test ids: what is found is the page's own label.
  const testId = (id: string) => (copy ? undefined : id);
  const fit = labelFit(room, scale);
  const metaPart = (
    <span className="cpc-label-part">
      ·{" "}
      {page.metaLive ? (
        <span
          data-testid={testId("plan-canvas-live-dot")}
          aria-hidden="true"
          className="cpc-live-dot"
        />
      ) : null}
      {page.meta}
    </span>
  );
  return (
    <div
      data-testid={testId("plan-canvas-label")}
      data-movable={movable || undefined}
      title={movable && !copy ? "Drag to move this page" : undefined}
      aria-hidden={copy || undefined}
      inert={copy || undefined}
      onPointerDown={onPointerDown}
      className={cx(
        // A container (#22712): its actions say more where it is wide.
        "cpc-label",
        lifted && "cpc-label--lifted",
        copy && "cpc-label--copy",
        movable && (lifted ? "cpc-label--grabbing" : "cpc-label--grab"),
        fit.compact && "cpc-label--compact",
        // A compact label with room for a touch target keeps its touch
        // pills that tall (`PLAN_LABEL_TAP`).
        fit.compact && fit.tap && "cpc-label--tap",
      )}
      data-compact={fit.compact || undefined}
      style={{
        width: width * scale,
        bottom: `calc(100% + ${PLAN_LABEL_RING_OUT / scale}px)`,
        transform: `scale(${1 / scale})`,
        transformOrigin: "0 100%",
        // #33476: no layer hint here. In WebKit a label with a layer of its
        // own puts the pages painted after it on layers too, each backed at
        // full device resolution (about 220 MB more at the peak).
        ...(fit.maxHeight !== null ? { maxHeight: fit.maxHeight } : {}),
      }}
    >
      {movable ? (
        <span
          data-testid={testId("plan-canvas-handle")}
          aria-hidden="true"
          className="cpc-label-handle"
        >
          ⠿
        </span>
      ) : null}
      {/* One line of whole pieces: what does not fit wraps below and is
          clipped, so the size is shown whole or not at all, and the age
          (after it) goes first. The title alone is cut, with an ellipsis,
          and holds its full text and the size as a tooltip. */}
      <span
        className={cx("cpc-label-line", linked && "cpc-label-line--linked")}
      >
        {/* The title and its Linked chip on one line: the title is cut,
            the chip always shows whole. */}
        <span className="cpc-label-heading">
          {/* #30590: a click (the page's own press too, #25494, which
              bubbles on to its box) shows the page whole. */}
          <button
            type="button"
            data-testid={testId("plan-canvas-title")}
            aria-label={`${page.title}, fit to screen`}
            title={`${sized}\nClick to fit to screen`}
            tabIndex={copy ? -1 : undefined}
            onClick={copy ? undefined : onFit}
            className="cpc-label-title"
          >
            {page.title}
          </button>
          {linked ? (
            <span
              data-testid={testId("plan-canvas-linked")}
              data-part="chip"
              title="The page this link points to"
              className="cpc-linked-chip"
            >
              <LinkIcon />
              <span className="cpc-linked-word">Linked</span>
            </span>
          ) : null}
        </span>
        {/* #31179: a live status ("Drafting · saved 12s ago") comes before
            the size, so a narrow label cuts the size, not the status. */}
        {page.meta && page.metaLive ? metaPart : null}
        {viewport && !page.hideSize ? (
          <span
            data-testid={testId("plan-canvas-size")}
            className="cpc-label-part"
          >
            · {viewportLabel(viewport)}
          </span>
        ) : null}
        {page.meta && !page.metaLive ? metaPart : null}
      </span>
      {kitGroups.length > 0 ? (
        <KitStateStrip
          title={page.title}
          groups={kitGroups}
          copy={copy}
          coarse={coarse}
          onChange={onKitState}
        />
      ) : null}
    </div>
  );
}

/**
 * #30658: a page's state strip, at the end of its label: a pill for each
 * state of each of its `data-kit-state` groups (the one shown pressed), and
 * Reset. It is the label's height, so a compact label (`labelFit`) holds it
 * (on a touch screen, at a touch target's height when the label has room);
 * what does not fit scrolls inside the strip, the title keeps a share of the
 * line, and below `PLAN_STATES_MIN_LABEL` screen px it is not drawn. A press
 * on it never picks the page up.
 */
function KitStateStrip({
  title,
  groups,
  copy,
  coarse,
  onChange,
}: {
  title: string;
  groups: PlanKitGroup[];
  copy: boolean;
  coarse: boolean;
  onChange?: (change: PlanKitStateChange) => void;
}) {
  const testId = (id: string) => (copy ? undefined : id);
  const named = groups.length > 1;
  const scrollRef = useRef<HTMLDivElement>(null);
  // Each group's state as last drawn: a change is brought into view.
  const activeRef = useRef<Map<string, string | null> | null>(null);
  // Which ends of the pills are cut off, for a fade there.
  const [cut, setCut] = useState({ start: false, end: false });
  const look = useCallback(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    const start = strip.scrollLeft > 1;
    const end = max > 1 && strip.scrollLeft < max - 1;
    setCut((was) =>
      was.start === start && was.end === end ? was : { start, end },
    );
  }, []);
  useLayoutEffect(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    // A wheel over pills that do not all fit moves them, any way it turns
    // (the canvas leaves it alone: `kitStripTakesWheel`).
    const onWheel = (event: WheelEvent) => {
      const delta = kitStripTakesWheel(event, false);
      if (delta === null) return;
      event.preventDefault();
      kitStripWheels.add(event);
      strip.scrollLeft += delta;
    };
    strip.addEventListener("scroll", look, { passive: true });
    strip.addEventListener("wheel", onWheel, { passive: false });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(look);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", look);
      strip.removeEventListener("wheel", onWheel);
      observer?.disconnect();
    };
  }, [look]);
  useLayoutEffect(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    // #30659: a state just chosen is brought into view, whoever chose it
    // (its pill, or the host's `kitState`, such as a kit canvas's Global
    // State); on a strip's first draw, a group not in its first state is.
    // The strip scrolls itself, never the canvas or the page.
    const was = activeRef.current;
    const changed = groups.filter((group) =>
      was
        ? was.get(group.group) !== group.active
        : group.active !== null && group.active !== group.states[0],
    );
    activeRef.current = new Map(
      groups.map((group) => [group.group, group.active]),
    );
    const target = changed[changed.length - 1];
    const shown = target
      ? [...strip.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].find(
          (pill) => pill.dataset.group === target.group,
        )
      : undefined;
    if (shown && strip.scrollWidth > strip.clientWidth) {
      const box = strip.getBoundingClientRect();
      const pill = shown.getBoundingClientRect();
      // In the strip's own px, whatever scale draws it.
      const scale = strip.offsetWidth ? box.width / strip.offsetWidth : 1;
      const left = (pill.left - box.left) / (scale || 1) + strip.scrollLeft;
      const right = left + pill.width / (scale || 1);
      // Clear of the fade on a cut edge (1rem).
      const room = 16;
      if (left - room < strip.scrollLeft)
        strip.scrollLeft = Math.max(0, left - room);
      else if (right + room > strip.scrollLeft + strip.clientWidth)
        strip.scrollLeft = right + room - strip.clientWidth;
    }
    look();
  }, [groups, look]);
  return (
    <div
      role="group"
      aria-label={`${title} states`}
      data-testid={testId("plan-canvas-states")}
      className={cx("cpc-states", coarse && "cpc-states--coarse")}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span aria-hidden="true" className="cpc-states-word">
        States:
      </span>
      <div
        ref={scrollRef}
        data-testid={testId("plan-canvas-states-scroll")}
        data-cut-start={cut.start || undefined}
        data-cut-end={cut.end || undefined}
        className="cpc-states-scroll"
      >
        {groups.map((group) => (
          <Fragment key={group.group}>
            {named ? (
              <span className="cpc-states-group">{group.group}:</span>
            ) : null}
            {group.states.map((state) => {
              const on = group.active === state;
              return (
                <button
                  key={state}
                  type="button"
                  data-testid={testId("plan-canvas-state")}
                  data-group={group.group}
                  data-state={state}
                  aria-pressed={on}
                  aria-label={named ? `${group.group}: ${state}` : state}
                  title={`${group.group}: ${state}`}
                  tabIndex={copy ? -1 : undefined}
                  className="cpc-state"
                  // Reached by Tab, or chosen, it is scrolled into view.
                  onFocus={(event) =>
                    event.currentTarget.scrollIntoView?.({
                      block: "nearest",
                      inline: "nearest",
                    })
                  }
                  onClick={() => onChange?.({ group: group.group, state })}
                >
                  {state}
                </button>
              );
            })}
          </Fragment>
        ))}
      </div>
      {/* Outside the pills' scroll: always there. */}
      <button
        type="button"
        data-testid={testId("plan-canvas-state-reset")}
        title="Every state back as the page loaded"
        tabIndex={copy ? -1 : undefined}
        className="cpc-state cpc-state--reset"
        onClick={() => onChange?.({ group: null, state: null })}
      >
        Reset
      </button>
    </div>
  );
}

/**
 * #30658: how far a wheel moves a state strip's pills (CSS px, signed), or
 * null when the strip does not take it: a zoom, not over a strip, all its
 * pills shown, or already at the end the wheel turns toward (the canvas
 * pans then, as it would anywhere else).
 */
/** The wheels a state strip moved its pills by: the canvas leaves them
 *  alone, even the one that brought the pills to their end. */
const kitStripWheels = new WeakSet<WheelEvent>();

function kitStripTakesWheel(event: WheelEvent, zoom: boolean): number | null {
  if (zoom || event.ctrlKey || event.metaKey) return null;
  const target = event.target;
  if (!target || typeof (target as Element).closest !== "function") return null;
  const strip = (target as Element).closest<HTMLElement>(".cpc-states-scroll");
  if (!strip) return null;
  const max = strip.scrollWidth - strip.clientWidth;
  if (max <= 1) return null;
  const raw =
    Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;
  const unit =
    event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
  const delta = raw * unit;
  if (delta === 0) return null;
  if (delta < 0 && strip.scrollLeft <= 0) return null;
  if (delta > 0 && strip.scrollLeft >= max - 1) return null;
  return delta;
}

/**
 * A page's side toolbar (#30590, #30718): its actions (`page.actions`, icon
 * buttons) stacked in a box of their own, positioned outside the page's right
 * edge (`PLAN_TOOLBAR_GAP` screen px off it, top-aligned), scaled
 * proportionally with zoom (`toolbarScale`). `outside` is always visible;
 * `collapsed-outside` (touch below 50%) folds to one compact outside `⋯`
 * button whose menu holds the same actions; `outside-hover` stays outside the
 * right edge, hidden at rest when room is insufficient, and reveals on page
 * hover, keyboard `:focus-within`, editing, or active touch tap — never
 * overlapping onto the design. Outside the page's frame, it is the same over
 * a live frame and its Static Twin.
 *
 * Its actions act for themselves (#25494): a click on one is not a click on
 * the page, so it neither ends a linked mark nor moves the address.
 */
function PageToolbar({
  page,
  placement,
  revealed = false,
  linked = false,
  coarse,
  scale,
  homeScale = scale,
  onSize,
  layered = false,
  home = null,
  layer = null,
  raise = false,
  onHeld,
  box,
  lifted,
}: {
  page: PlanCanvasPage;
  placement: ToolbarPlacement;
  /** True while editing this page or when it is the active/tapped page on touch. */
  revealed?: boolean;
  /** True when the page wears the `?node=` linked ring and outer glow. */
  linked?: boolean;
  coarse: boolean;
  scale: number;
  /** #33478: the screen px for each px laid out in the page's box: 1 where
   *  that box is laid out at its size on screen. */
  homeScale?: number;
  /** Its unscaled layout height, in CSS px, whenever that changes. */
  onSize?: (id: string, height: number) => void;
  /** #31247: on a touch screen, it is drawn in a box of its own that is
   *  put in the page's box (`home`) or, raised, in the toolbars' layer
   *  (`layer`): moved, never drawn again, so its buttons, its menu and the
   *  focus stay. Off one, it is drawn in the page's box. */
  layered?: boolean;
  home?: HTMLElement | null;
  layer?: HTMLElement | null;
  /** #31247: drawn in `layer`, over the frames: its page's frame is there. */
  raise?: boolean;
  /** #31247: whether it is in use (its menu open, or the focus in it). */
  onHeld?: (held: boolean) => void;
  /** The page's box, in content px: where it is drawn in `layer`. */
  box: CanvasRect;
  lifted: boolean;
}) {
  const id = page.id ?? page.key;
  const hoverReveal = placement === "outside-hover";
  const collapsed =
    placement === "collapsed-outside" || (coarse && touchLowZoom(scale));
  const [open, setOpen] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const stackId = useId();
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  useEffect(() => {
    if (!collapsed) setOpen(false);
  }, [collapsed]);
  // The stack is the same box whether beside the page or in its menu, so
  // its unscaled offsetHeight is the toolbar's height either way.
  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const say = () => {
      const height = stack.offsetHeight;
      if (height > 0) onSizeRef.current?.(id, height);
    };
    say();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(say);
    observer.observe(stack);
    return () => observer.disconnect();
  }, [id]);
  // Its menu closes on a press elsewhere, or Escape (back to ⋯).
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  // #31247: in use, it stays mounted however far its page is from the view.
  const onHeldRef = useRef(onHeld);
  onHeldRef.current = onHeld;
  // The focus can leave without a blur (its button removed, as ⋯ is when
  // the toolbar unfolds): then it is not in use.
  useLayoutEffect(() => {
    if (
      focusWithin &&
      !rootRef.current?.contains(rootRef.current.ownerDocument.activeElement)
    )
      setFocusWithin(false);
  }, [focusWithin, collapsed, open]);
  const held = open || focusWithin;
  useEffect(() => {
    onHeldRef.current?.(held);
  }, [held]);
  useEffect(() => () => onHeldRef.current?.(false), []);
  // #31247: on a touch screen, its own anchor box, created once: React draws
  // the toolbar into it, and it is moved between the page's box and the
  // toolbars' layer as a node, so nothing in it mounts again.
  const [ownAnchor] = useState(() =>
    typeof document !== "undefined" ? document.createElement("div") : null,
  );
  const anchor = layered ? ownAnchor : null;
  const raised = layer !== null && (raise || open);
  const anchorClass = cx(
    "cpc-toolbar-anchor",
    (lifted || open || (hoverReveal && Boolean(revealed || lifted || open))) &&
      "cpc-toolbar-anchor--raised",
  );
  useLayoutEffect(() => {
    if (!anchor) {
      ownAnchor?.remove();
      return;
    }
    anchor.className = anchorClass;
    // Raised, it is a point at its page's top-right corner, not the page's
    // box: the layer's bounds are what WebKit backs, so they hold the
    // toolbar alone (`100%` is then 0, and the toolbar sits as beside the
    // box).
    anchor.style.left = raised ? `${box.x + box.width}px` : "";
    anchor.style.top = raised ? `${box.y}px` : "";
    anchor.style.width = raised ? "0px" : "";
    anchor.style.height = raised ? "0px" : "";
    const parent = raised ? layer : home;
    if (!parent) {
      anchor.remove();
      return;
    }
    if (anchor.parentNode === parent) return;
    // Moving a node drops the focus in it: it is given back.
    const focused =
      document.activeElement instanceof HTMLElement &&
      anchor.contains(document.activeElement)
        ? document.activeElement
        : null;
    parent.appendChild(anchor);
    if (focused && document.activeElement !== focused)
      focused.focus({ preventScroll: true });
  });
  useLayoutEffect(() => () => ownAnchor?.remove(), [ownAnchor]);
  const barScale = toolbarScale(scale, coarse);
  // Linked pages draw a 3 px ring + 5 px outer glow (8 px total); add 2 px on
  // top of `PLAN_TOOLBAR_GAP` (6 px) so the glow clears the toolbar cleanly.
  const screenGap = PLAN_TOOLBAR_GAP + (linked ? 2 : 0);
  const unit = raised ? scale : homeScale;
  const gap = screenGap / unit;
  const isRevealed = Boolean(revealed || lifted || open);
  const name = `${page.title} actions`;
  const bar = (
    <div
      ref={rootRef}
      data-testid="plan-canvas-toolbar"
      data-placement={placement}
      data-revealed={hoverReveal && isRevealed ? "true" : undefined}
      role="toolbar"
      aria-orientation="vertical"
      aria-label={name}
      className={cx(
        "cpc-toolbar",
        coarse && "cpc-toolbar--coarse",
        hoverReveal && "cpc-toolbar--hover",
        hoverReveal && isRevealed && "cpc-toolbar--revealed",
        coarse && hoverReveal && !isRevealed && "cpc-toolbar--touch-hidden",
      )}
      style={
        {
          left: `calc(100% + ${gap}px)`,
          top: 0,
          transformOrigin: "0 0",
          transform: `scale(${barScale / unit})`,
          "--cpc-toolbar-scale": String(barScale),
          "--cpc-toolbar-bridge": `${screenGap / barScale + 2}px`,
        } as CSSProperties
      }
      // A press on it is its own: never the page's, the canvas's pan or a
      // page pick-up.
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onFocus={() => setFocusWithin(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusWithin(false);
      }}
    >
      {collapsed ? (
        <button
          ref={triggerRef}
          type="button"
          data-testid="plan-canvas-toolbar-more"
          aria-label={name}
          title={name}
          // A disclosure: what it shows are the toolbar's own buttons,
          // not a menu's items.
          aria-expanded={open}
          aria-controls={stackId}
          onClick={() => setOpen((was) => !was)}
          className="cpc-toolbar-box cpc-toolbar-more"
        >
          <MoreIcon />
        </button>
      ) : null}
      <div
        ref={stackRef}
        id={stackId}
        data-testid="plan-canvas-toolbar-actions"
        data-open={collapsed ? open : undefined}
        className={cx(
          "cpc-toolbar-box cpc-toolbar-stack",
          collapsed && "cpc-toolbar-stack--menu",
          collapsed && !open && "cpc-toolbar-stack--closed",
        )}
        // An action taken from the menu closes it.
        onClick={collapsed ? () => setOpen(false) : undefined}
      >
        {page.actions}
      </div>
    </div>
  );
  if (anchor) return createPortal(bar, anchor);
  return <div className={anchorClass}>{bar}</div>;
}

/** The ⋯ of a page's toolbar folded to one button (#30590). */
function MoreIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="cpc-toolbar-more-icon"
    >
      <circle cx="5" cy="12" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="19" cy="12" r="1.75" />
    </svg>
  );
}

/**
 * A page that is not live on a touch screen (#23116): a dashed box at the
 * page's size, its title and "Tap to load" drawn at the screen's size
 * whatever the zoom, at the top of the part of the box on screen (`shown`,
 * #25260), so a tall box scrolled past its top is never blank. A tap on it, not a scroll, a pinch or a two-finger tap
 * that starts there, loads it in place (`onTapToLoad`); Enter or Space on it
 * does too.
 */
function TapToLoad({
  page,
  waiting,
  width,
  height,
  scale,
  shown = null,
  onTapToLoad,
}: {
  page: PlanCanvasPage;
  /** Wanted live and waiting its turn: "Loading…". */
  waiting: boolean;
  width: number;
  height: number;
  scale: number;
  /** The part of the box on screen, from its top-left; null: all of it. */
  shown?: CanvasRect | null;
  onTapToLoad?: (id: string) => void;
}) {
  const id = page.id ?? page.key;
  // A tap: one finger down and up again where it went down, the box not
  // scrolled meanwhile. A second finger (a pinch), a cancel (the browser
  // took the touch for a scroll) or a move of more than a few px is none.
  const tap = useRef<{
    pointerId: number;
    x: number;
    y: number;
    top: number;
    left: number;
    spoiled: boolean;
  } | null>(null);
  return (
    <div
      data-testid="plan-canvas-placeholder"
      data-kind="titled"
      data-tap-to-load
      data-waiting={waiting || undefined}
      role="button"
      tabIndex={0}
      aria-label={`Load ${page.title}`}
      style={{ width, height }}
      className="cpc-tap-to-load"
      onPointerDown={(event) => {
        // A first finger starts a new tap, whatever an end never cleared.
        if (tap.current && !event.isPrimary) {
          tap.current.spoiled = true;
          return;
        }
        const box = event.currentTarget.getBoundingClientRect();
        tap.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          top: box.top,
          left: box.left,
          spoiled: false,
        };
      }}
      onPointerUp={(event) => {
        const down = tap.current;
        if (!down || down.pointerId !== event.pointerId) return;
        tap.current = null;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          down.spoiled ||
          Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10 ||
          Math.abs(box.top - down.top) > 4 ||
          Math.abs(box.left - down.left) > 4
        )
          return;
        onTapToLoad?.(id);
      }}
      onPointerCancel={() => {
        tap.current = null;
      }}
      // A keyboard on a tablet loads it as a button does.
      onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onTapToLoad?.(id);
      }}
    >
      {/* Drawn at the screen's size whatever the zoom, as the label is, at
          the top of the part of the box on screen and no wider than it. */}
      <div
        data-testid="plan-canvas-placeholder-text"
        className="cpc-tap-to-load-text"
        style={{
          left: shown?.x ?? 0,
          top: shown?.y ?? 0,
          width: (shown?.width ?? width) * scale,
          maxHeight: (shown?.height ?? height) * scale,
          transform: `scale(${1 / scale})`,
          transformOrigin: "0 0",
        }}
      >
        <span
          data-testid="plan-canvas-placeholder-title"
          className="cpc-tap-to-load-title"
        >
          {page.title}
        </span>
        <span
          data-testid="plan-canvas-placeholder-hint"
          className="cpc-tap-to-load-hint"
        >
          {waiting ? "Loading…" : "Tap to load"}
        </span>
      </div>
    </div>
  );
}

/** The touch sizer's width while a page is carried (#22281): wide enough to
 *  reach the carried page's right edge, and never narrower than it is with
 *  no carry (the canvas while the pages fit it, else their extents). */
function carriedWidth(
  extents: { fitsWidth: boolean; width: number },
  reach: number,
): number | string {
  return extents.fitsWidth
    ? `max(100%, ${Math.round(reach)}px)`
    : Math.max(extents.width, reach);
}
