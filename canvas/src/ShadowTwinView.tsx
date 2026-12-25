import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
  type MutableRefObject,
} from "react";
import {
  compileTwin,
  elementAtPath,
  releaseTwinSheets,
  renderTwin,
  setTwinFlat,
  takeTwin,
  twinHash,
  type BuiltTwin,
  type CompiledTwin,
  drewShot,
} from "./shadowTwin.ts";
import { PLAN_TOUCH_TWINS_KEPT } from "./canvasModel.ts";
import { isPlanPageHtml, readPageHtml, type PlanPageHtml } from "./pageHtml.ts";
import { callOwn, readOwn } from "./domRead.ts";
import type { PlanScrollState } from "./planBridge.ts";
import { twinTextControl } from "./twinTextProxy.ts";

/** The last pages compiled, by HTML and box: a twin that mounts again (a
 *  page scrolled back into the window) is drawn without compiling again. */
const compiled = new Map<string, { twin: CompiledTwin; bytes: number }>();
const MAX_COMPILED = 24;
/** #31247: how many bytes of compiled twins are kept at most (UTF-16, two
 *  bytes a character) on a touch screen, where one base64 iOS Static Twin
 *  can be megabytes and WebKit's tab is killed near 1 GB. */
export const TWIN_COMPILED_BYTES_TOUCH = 8 * 1024 * 1024;
/** #31247: the same, off a touch screen. */
export const TWIN_COMPILED_BYTES_DESKTOP = 24 * 1024 * 1024;
let compiledBytes = 0;

function compiledBytesOf(twin: CompiledTwin): number {
  let characters = twin.markup.length + twin.css.length;
  for (const font of twin.fonts) characters += font.length;
  return characters * 2;
}

/** The byte cap for this screen: a coarse pointer's, else a fine one's. */
function compiledByteCap(): number {
  return onTouch() ? TWIN_COMPILED_BYTES_TOUCH : TWIN_COMPILED_BYTES_DESKTOP;
}

const onTouch = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches === true;

/** What a compiled twin is of: a lent text's own key is not worked out
 *  again. */
const compiledOf = (html: string | PlanPageHtml) =>
  isPlanPageHtml(html) ? html.key : twinHash(html);

/** #33479: a page's HTML was let go (`PlanPageHtml.key`), and what was
 *  compiled of it goes too. */
export function dropCompiledTwins(htmlKey: string): void {
  for (const [key, { bytes }] of compiled) {
    if (!key.startsWith(`${htmlKey}@`)) continue;
    compiledBytes -= bytes;
    compiled.delete(key);
  }
  for (const key of [...built.keys()])
    if (key.startsWith(`${htmlKey}@`)) built.delete(key);
}

const twinKey = (html: string | PlanPageHtml, width: number, height: number) =>
  `${compiledOf(html)}@${width}x${height}`;

function compileCached(
  html: string | PlanPageHtml,
  width: number,
  height: number,
  key = twinKey(html, width, height),
) {
  const known = compiled.get(key);
  if (known) {
    compiled.delete(key);
    compiled.set(key, known);
    return known.twin;
  }
  const next = compileTwin(readPageHtml(html), { width, height });
  const bytes = compiledBytesOf(next);
  compiled.set(key, { twin: next, bytes });
  compiledBytes += bytes;
  // The least recently drawn go first, past the count or the bytes; the one
  // drawn now always stays, however large, so it is drawn.
  const cap = compiledByteCap();
  while (
    compiled.size > MAX_COMPILED ||
    (compiled.size > 1 && compiledBytes > cap)
  ) {
    const oldest = compiled.keys().next().value as string;
    compiledBytes -= compiled.get(oldest)!.bytes;
    compiled.delete(oldest);
  }
  return next;
}

/**
 * #33479: on a touch screen, the last pages taken out of the document, as
 * they were built (`takeTwin`), by the key they are compiled under. WebKit
 * frees a dropped page only when it collects garbage, which the memory its
 * elements hold does not make it do, so a page built again at every return
 * grew the tab with every pan past it. As many as the canvas opens at 25%
 * (12 pages), within a size of their own: the HTML of the twelve pages
 * measured is 13 MiB as UTF-16. What is over goes, the oldest first.
 */
const built = new Map<string, BuiltTwin>();
const TWIN_BUILT_PAGES_TOUCH = PLAN_TOUCH_TWINS_KEPT;
export const TWIN_BUILT_BYTES_TOUCH = 16 * 1024 * 1024;

function keepBuilt(key: string, twin: BuiltTwin) {
  if (canvasesMounted === 0) return;
  built.delete(key);
  built.set(key, twin);
  let bytes = 0;
  for (const { compiled } of built.values()) bytes += compiledBytesOf(compiled);
  for (const [oldest, { compiled }] of built) {
    if (built.size <= TWIN_BUILT_PAGES_TOUCH && bytes <= TWIN_BUILT_BYTES_TOUCH)
      break;
    bytes -= compiledBytesOf(compiled);
    built.delete(oldest);
  }
}

/** #31247: how many plan canvases are mounted (`retainTwinCaches`). */
let canvasesMounted = 0;

/**
 * #31247: a plan canvas holds the twins' caches while it is mounted; when
 * the last one unmounts, the compiled twins and every shared sheet no twin
 * still on the page draws with are let go. Returns the release.
 */
export function retainTwinCaches(): () => void {
  canvasesMounted += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    canvasesMounted -= 1;
    if (canvasesMounted > 0) return;
    built.clear();
    compiled.clear();
    compiledBytes = 0;
    releaseTwinSheets();
  };
}

/** #33479: how many built pages are kept now (for tests). */
export const builtTwinCountForTest = () => built.size;

/** #31247: the compiled twins kept now (for tests). */
export function compiledTwinCacheForTest(): {
  entries: number;
  bytes: number;
  canvases: number;
} {
  return {
    entries: compiled.size,
    bytes: compiledBytes,
    canvases: canvasesMounted,
  };
}

export const TRANSPARENT =
  /^(?:transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/i;

/**
 * The page's root background on the twin's own box, as a frame paints its
 * document's (the root's background, else the body's, covers the whole
 * frame however short the page is).
 */
function paintRootBackground(
  host: HTMLElement,
  root: ShadowRoot,
  paper?: string,
) {
  const view = host.ownerDocument.defaultView;
  const html = root.querySelector("cp-page-html");
  const body = root.querySelector("cp-page-body");
  host.style.background = "";
  if (!view || !html) return;
  const paints = (element: Element | null) => {
    if (!element) return null;
    const style = view.getComputedStyle(element);
    const color = style.backgroundColor ?? "";
    const image = style.backgroundImage ?? "";
    if ((image && image !== "none") || (color && !TRANSPARENT.test(color)))
      return { color, image };
    return null;
  };
  const found = paints(html) ?? paints(body);
  if (!found) {
    // #30019: a frame whose scheme is not the canvas's draws its own
    // canvas colour behind a page that paints none; the same scheme, none,
    // so its host's paper shows (#30289).
    const own = canvasColour(html, view);
    if (own && own !== canvasColour(host, view))
      host.style.backgroundColor = own;
    else if (paper) host.style.backgroundColor = paper;
    return;
  }
  host.style.backgroundColor = found.color;
  if (found.image && found.image !== "none")
    host.style.backgroundImage = found.image;
}

/**
 * Calls `repaint` whenever the document's theme may have changed: its
 * `<html>` or `<body>` attributes (a theme class, `style`, `data-*`) or the
 * system's light or dark. One observer serves every twin of the document;
 * the returned function stops this one.
 */
const themeWatchers = new WeakMap<
  Document,
  { repaints: Set<() => void>; stop: () => void }
>();
function onThemeChange(document: Document, repaint: () => void): () => void {
  let watch = themeWatchers.get(document);
  const view = document.defaultView;
  if (!watch && view && typeof view.MutationObserver === "function") {
    const repaints = new Set<() => void>();
    const run = () => repaints.forEach((each) => each());
    const observer = new view.MutationObserver(run);
    observer.observe(document.documentElement, { attributes: true });
    if (document.body) observer.observe(document.body, { attributes: true });
    const dark = view.matchMedia?.("(prefers-color-scheme: dark)");
    dark?.addEventListener?.("change", run);
    watch = {
      repaints,
      stop: () => {
        observer.disconnect();
        dark?.removeEventListener?.("change", run);
      },
    };
    themeWatchers.set(document, watch);
  }
  if (!watch) return () => {};
  const current = watch;
  current.repaints.add(repaint);
  return () => {
    current.repaints.delete(repaint);
    if (current.repaints.size > 0) return;
    current.stop();
    themeWatchers.delete(document);
  };
}

/** The `Canvas` system colour in an element's own scheme, as "rgb(…)". */
function canvasColour(element: Element, view: Window): string | null {
  const { style } = element as Partial<HTMLElement>;
  if (!style) return null;
  const attribute = element.getAttribute("style");
  style.backgroundColor = "Canvas";
  const colour = view.getComputedStyle(element).backgroundColor;
  // Its style attribute as it was, absent included (a page's
  // `html[style]` rule must not start to match).
  if (attribute === null) element.removeAttribute("style");
  else element.setAttribute("style", attribute);
  return colour || null;
}

export interface ShadowTwinProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  /** The page, or its live DOM's snapshot (`cp-plan-dom-snapshot`). */
  html: string | PlanPageHtml;
  /** The page's box, in CSS px: `width` is its viewport's, `height` the
   *  box drawn (a declared viewport's height clips it). */
  width: number;
  height: number;
  /** The viewport height its `vh` lengths and height queries are read at. */
  referenceHeight: number;
  /** The viewport height it declares, if it does: its screen's, so its box's
   *  (#33435). Without one its screen is as tall as the page. */
  screenHeight?: number | null;
  /** Its live frame is shown over it: nothing of it is painted, and a new
   *  `html` waits until it shows again. */
  covered?: boolean;
  /** #33435: hidden, it has no layer of its own (`cpc-canvas--twin-layers`):
   *  WebKit on Linux paints one again at each zoom step though it is hidden. */
  unlayered?: boolean;
  /** #33476: drawn with no layers of its own (`setTwinFlat`), on touch WebKit
   *  below 50%. */
  flat?: boolean;
  /** #30096: a field in it is the canvas's proxy field, in use: what it
   *  drew stays (a new `html` or scroll waits), so the field keeps its
   *  focus and what is typed in it. */
  hold?: boolean;
  /** The number of the snapshot `html` is, if it is one (`twinShot`). */
  shot?: number;
  /** Where the page and its areas were scrolled, from its snapshot. */
  scroll?: PlanScrollState | null;
  /** #30289: the paper its live frame is drawn on (a CSS colour), drawn
   *  behind a page that paints no background where the frame's shows: not
   *  the host's `style`, whose background the twin paints itself. */
  paper?: string;
  /** The page's own size as the twin lays it out (CSS px), whenever it
   *  changes; a zero height (nothing laid out) is not said. */
  onSize?: (size: { width: number; height: number }) => void;
  /** The twin has drawn this `html`. */
  onDrawn?: (html: string | PlanPageHtml) => void;
}

/** Whether a click is for the field being typed in (`twinTextProxy.ts`) alone,
 *  as on a search field's clear button: nothing it is in, or is slotted in,
 *  acts on a click too. */
function isFieldsOwnClick(event: Event, host: HTMLElement | null): boolean {
  const [field, ...around] = event.composedPath();
  if (
    !host ||
    !(field instanceof Element) ||
    twinTextControl(field) !== field ||
    host.shadowRoot?.activeElement !== field
  )
    return false;
  return around
    .slice(0, around.indexOf(host))
    .every(
      (each) =>
        !(each instanceof Element) ||
        !callOwn(each, "matches", "a, button, label, summary, [*|href]") ||
        (each instanceof HTMLLabelElement &&
          readOwn(each, "control") === field),
    );
}

/**
 * A page drawn as its Static Twin (#30016, `shadowTwin.ts`): an open shadow
 * root with the page's markup and CSS, no script, no frame. It takes the
 * pointer as one box (its content is inert): what was tapped in it is found
 * with `twinElementAt`.
 */
export const ShadowTwin = forwardRef<HTMLDivElement, ShadowTwinProps>(
  function ShadowTwin(
    {
      html,
      width,
      height,
      referenceHeight,
      screenHeight,
      covered = false,
      unlayered = false,
      flat = false,
      hold = false,
      shot,
      scroll = null,
      paper,
      onSize,
      onDrawn,
      style,
      className,
      ...rest
    },
    forwarded,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const drawnRef = useRef<{
      html: string | PlanPageHtml;
      key: string;
      flat: boolean;
    } | null>(null);
    const flatRef = useRef(flat);
    flatRef.current = flat;
    const appliedScrollRef = useRef<{
      html: string | PlanPageHtml;
      key: string;
      scrollX: number;
      scrollY: number;
      innerKey: string;
    } | null>(null);
    const onSizeRef = useRef(onSize);
    onSizeRef.current = onSize;
    const onDrawnRef = useRef(onDrawn);
    onDrawnRef.current = onDrawn;
    const paperRef = useRef(paper);
    paperRef.current = paper;
    const setRef = useCallback(
      (element: HTMLDivElement | null) => {
        hostRef.current = element;
        if (typeof forwarded === "function") forwarded(element);
        else if (forwarded)
          (forwarded as MutableRefObject<HTMLDivElement | null>).current =
            element;
      },
      [forwarded],
    );
    const boxWidth = Math.max(1, Math.round(width));
    const boxHeight = Math.max(1, Math.round(referenceHeight));
    const boxKey = `${boxWidth}x${boxHeight}${screenHeight ? "" : "x"}`;
    const measure = useCallback(() => {
      const root = hostRef.current?.shadowRoot;
      const box = root?.querySelector<HTMLElement>("[data-cp-twin-box]");
      if (!box) return;
      const page = root?.querySelector<HTMLElement>("cp-page-html");
      const body = page?.querySelector("cp-page-body");
      // As its frame measures it (`cp-plan-size`): the page, and what runs
      // past its box. Not the box alone, which may be its screen's height.
      const tall = Math.ceil(
        Math.max(
          page?.offsetHeight ?? 0,
          page?.scrollHeight ?? 0,
          // One that is itself fixed is not in the page's.
          body
            ? body.scrollHeight +
                (parseFloat(getComputedStyle(body).marginTop) || 0) +
                (parseFloat(getComputedStyle(body).marginBottom) || 0)
            : 0,
          box.scrollHeight > box.clientHeight ? box.scrollHeight : 0,
        ),
      );
      const wide = Math.ceil(
        Math.max(box.offsetWidth, box.scrollWidth, page?.scrollWidth ?? 0),
      );
      if (tall > 0) onSizeRef.current?.({ width: wide, height: tall });
    }, []);
    // #33479: its page left the document, and is kept as it was built. Before
    // the effects that draw, so that React's strict mode, which runs them all
    // a second time, puts it back.
    const keptAsRef = useRef("");
    useLayoutEffect(() => {
      const host = hostRef.current;
      return () => {
        drawnRef.current = null;
        appliedScrollRef.current = null;
        const twin =
          host?.shadowRoot && onTouch() ? takeTwin(host.shadowRoot) : null;
        if (twin) keepBuilt(keptAsRef.current, twin);
      };
    }, []);
    // Drawn before paint, so a twin that replaces its frame (or a frame
    // that leaves) shows the page in the same frame the frame goes.
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host || typeof host.attachShadow !== "function") return;
      const drawn = drawnRef.current;
      // The same page said again: its places are the same.
      if (drawn?.html === html) drewShot(host, shot);
      if (drawn && drawn.html === html && drawn.key === boxKey) return;
      // Covered by its live frame, a twin already drawn waits: the frame's
      // snapshots come often, and nobody sees the twin until it shows.
      if (drawn && (covered || hold)) return;
      if (isPlanPageHtml(html) && html.read() === null) return;
      const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      const pageKey = compiledOf(html);
      const as = `${pageKey}@${boxWidth}x${boxHeight}`;
      // Built with its screen's height in it or without (#33435).
      const builtAs = `${pageKey}@${boxKey}`;
      const kept = built.get(builtAs);
      built.delete(builtAs);
      renderTwin(
        root,
        kept?.compiled ?? compileCached(html, boxWidth, boxHeight, as),
        { flat: flatRef.current, built: kept },
      );
      keptAsRef.current = builtAs;
      const screen = root.querySelector<HTMLElement>("[data-cp-twin-box]");
      if (screen && screenHeight) screen.style.height = `${screenHeight}px`;
      drawnRef.current = { html, key: boxKey, flat: flatRef.current };
      drewShot(host, shot);
      appliedScrollRef.current = null;
      paintRootBackground(host, root, paperRef.current);
      onDrawnRef.current?.(html);
      measure();
    }, [
      html,
      shot,
      boxWidth,
      boxHeight,
      screenHeight,
      boxKey,
      covered,
      hold,
      measure,
    ]);
    // #33476: made flat, or as its page wrote it again, in place. What it
    // drew can be an older `html` (one waits while it is covered or held).
    useLayoutEffect(() => {
      const root = hostRef.current?.shadowRoot;
      const drawn = drawnRef.current;
      if (!root || !drawn || drawn.flat === flat) return;
      // Let go meanwhile: the page is about to be drawn from something newer.
      if (isPlanPageHtml(drawn.html) && drawn.html.read() === null) return;
      const [drawnWidth, drawnHeight] = drawn.key.split("x").map(Number);
      setTwinFlat(
        root,
        compileCached(drawn.html, drawnWidth!, drawnHeight!),
        flat,
      );
      drawn.flat = flat;
    }, [flat]);
    // Its snapshot's scroll: the page's own (its box moved up, as the frame
    // scrolls its document) and its areas'.
    const scrollX = scroll?.x ?? 0;
    const scrollY = scroll?.y ?? 0;
    const innerKey = JSON.stringify(scroll?.inner ?? []);
    useLayoutEffect(() => {
      const root = hostRef.current?.shadowRoot;
      const drawn = drawnRef.current;
      if (!root || !drawn || hold) return;
      if (drawn.html !== html || drawn.key !== boxKey) return;
      const applied = appliedScrollRef.current;
      if (
        applied &&
        applied.html === html &&
        applied.key === boxKey &&
        applied.scrollX === scrollX &&
        applied.scrollY === scrollY &&
        applied.innerKey === innerKey
      )
        return;
      const box = root.querySelector<HTMLElement>("[data-cp-twin-box]");
      if (!box) return;
      let top = scrollY;
      const body = root.querySelector("cp-page-body");
      if (body) {
        // An area scrolled back to its top since is no longer named.
        for (const { path } of JSON.parse(
          applied?.innerKey ?? "[]",
        ) as PlanScrollState["inner"])
          elementAtPath(body, path)?.scrollTo?.(0, 0);
        for (const area of JSON.parse(innerKey) as PlanScrollState["inner"]) {
          const element = elementAtPath(body, area.path);
          if (!element) continue;
          element.scrollTop = area.top;
          element.scrollLeft = area.left;
          // #33435: a body that scrolls in its frame may be drawn in full
          // here, with nothing to scroll: the box moves up in its place.
          if (element === body) top += Math.max(0, area.top - body.scrollTop);
        }
      }
      box.style.top = top > 0 ? `${-top}px` : "";
      box.style.left = scrollX !== 0 ? `${-scrollX}px` : "";
      appliedScrollRef.current = {
        html,
        key: boxKey,
        scrollX,
        scrollY,
        innerKey,
      };
    }, [html, boxKey, scrollX, scrollY, innerKey, covered, hold]);
    // #30019: the canvas page's theme can change under a drawn twin; its
    // backdrop (the frame's own, when their schemes differ) follows.
    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      return onThemeChange(host.ownerDocument, () => {
        if (host.shadowRoot)
          paintRootBackground(host, host.shadowRoot, paperRef.current);
      });
    }, []);
    // A new paper on a twin already drawn.
    useEffect(() => {
      const host = hostRef.current;
      if (host?.shadowRoot && drawnRef.current)
        paintRootBackground(host, host.shadowRoot, paper);
    }, [paper]);
    useEffect(() => {
      // The page: its box may be its screen's height, and never grow.
      const page = hostRef.current?.shadowRoot?.querySelector("cp-page-html");
      if (!page || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => measure());
      observer.observe(page);
      return () => observer.disconnect();
    }, [html, measure]);
    return (
      // The page's box on the canvas, outside its shadow root: a design at rest
      // stays inside its card.
      <div
        className="cpc-twin-clip"
        // A click on it is the canvas's, and does nothing by itself.
        onClickCapture={(event) => {
          if (!isFieldsOwnClick(event.nativeEvent, hostRef.current))
            event.preventDefault();
        }}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width,
          height,
          overflow: "hidden",
          contain: "paint",
          visibility: covered ? "hidden" : undefined,
          willChange: unlayered ? "auto" : undefined,
        }}
      >
        <div
          data-testid="plan-canvas-twin"
          // Its content is never read out (it is inert); a caller standing it
          // in for a design names it instead, passing aria-hidden undefined.
          aria-hidden="true"
          {...rest}
          ref={setRef}
          className={className ? `cpc-twin ${className}` : "cpc-twin"}
          style={{
            ...style,
            width,
            height,
            visibility: covered ? "hidden" : undefined,
          }}
        />
      </div>
    );
  },
);
