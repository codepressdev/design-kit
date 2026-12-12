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
  renderTwin,
  twinHash,
  type CompiledTwin,
} from "./shadowTwin.ts";
import type { PlanScrollState } from "./planBridge.ts";

/** The last pages compiled, by HTML and box: a twin that mounts again (a
 *  page scrolled back into the window) is drawn without compiling again. */
const compiled = new Map<string, CompiledTwin>();
const MAX_COMPILED = 24;

function compileCached(html: string, width: number, height: number) {
  const key = `${twinHash(html)}@${width}x${height}`;
  const known = compiled.get(key);
  if (known) {
    compiled.delete(key);
    compiled.set(key, known);
    return known;
  }
  const next = compileTwin(html, { width, height });
  compiled.set(key, next);
  if (compiled.size > MAX_COMPILED)
    compiled.delete(compiled.keys().next().value as string);
  return next;
}

const TRANSPARENT =
  /^(?:transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/i;

/**
 * The page's root background on the twin's own box, as a frame paints its
 * document's (the root's background, else the body's, covers the whole
 * frame however short the page is).
 */
function paintRootBackground(host: HTMLElement, root: ShadowRoot) {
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
  if (!found) return;
  host.style.backgroundColor = found.color;
  if (found.image && found.image !== "none")
    host.style.backgroundImage = found.image;
}

export interface ShadowTwinProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  /** The page, or its live DOM's snapshot (`cp-plan-dom-snapshot`). */
  html: string;
  /** The page's box, in CSS px: `width` is its viewport's, `height` the
   *  box drawn (a declared viewport's height clips it). */
  width: number;
  height: number;
  /** The viewport height its `vh` lengths and height queries are read at. */
  referenceHeight: number;
  /** Its live frame is shown over it: nothing of it is painted, and a new
   *  `html` waits until it shows again. */
  covered?: boolean;
  /** #30096: a field in it is the canvas's proxy field, in use: what it
   *  drew stays (a new `html` or scroll waits), so the field keeps its
   *  focus and what is typed in it. */
  hold?: boolean;
  /** Where the page and its areas were scrolled, from its snapshot. */
  scroll?: PlanScrollState | null;
  /** The page's own size as the twin lays it out (CSS px), whenever it
   *  changes; a zero height (nothing laid out) is not said. */
  onSize?: (size: { width: number; height: number }) => void;
  /** The twin has drawn this `html`. */
  onDrawn?: (html: string) => void;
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
      covered = false,
      hold = false,
      scroll = null,
      onSize,
      onDrawn,
      style,
      className,
      ...rest
    },
    forwarded,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const drawnRef = useRef<{ html: string; key: string } | null>(null);
    const onSizeRef = useRef(onSize);
    onSizeRef.current = onSize;
    const onDrawnRef = useRef(onDrawn);
    onDrawnRef.current = onDrawn;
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
    const measure = useCallback(() => {
      const root = hostRef.current?.shadowRoot;
      const box = root?.querySelector<HTMLElement>("[data-cp-twin-box]");
      if (!box) return;
      const page = root?.querySelector<HTMLElement>("cp-page-html");
      const tall = Math.ceil(
        Math.max(box.offsetHeight, page?.scrollHeight ?? 0),
      );
      const wide = Math.ceil(Math.max(box.offsetWidth, page?.scrollWidth ?? 0));
      if (tall > 0) onSizeRef.current?.({ width: wide, height: tall });
    }, []);
    // Drawn before paint, so a twin that replaces its frame (or a frame
    // that leaves) shows the page in the same frame the frame goes.
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host || typeof host.attachShadow !== "function") return;
      const key = `${boxWidth}x${boxHeight}`;
      const drawn = drawnRef.current;
      if (drawn && drawn.html === html && drawn.key === key) return;
      // Covered by its live frame, a twin already drawn waits: the frame's
      // snapshots come often, and nobody sees the twin until it shows.
      if (drawn && (covered || hold)) return;
      const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      renderTwin(root, compileCached(html, boxWidth, boxHeight));
      drawnRef.current = { html, key };
      paintRootBackground(host, root);
      onDrawnRef.current?.(html);
      measure();
    }, [html, boxWidth, boxHeight, covered, hold, measure]);
    // Its snapshot's scroll: the page's own (its box moved up, as the frame
    // scrolls its document) and its areas'.
    const scrollY = scroll?.y ?? 0;
    const innerKey = JSON.stringify(scroll?.inner ?? []);
    useLayoutEffect(() => {
      const root = hostRef.current?.shadowRoot;
      const box = root?.querySelector<HTMLElement>("[data-cp-twin-box]");
      if (!root || !box || hold) return;
      box.style.top = scrollY > 0 ? `${-scrollY}px` : "";
      const body = root.querySelector("cp-page-body");
      if (!body) return;
      for (const area of JSON.parse(innerKey) as PlanScrollState["inner"]) {
        const element = elementAtPath(body, area.path);
        if (!element) continue;
        element.scrollTop = area.top;
        element.scrollLeft = area.left;
      }
    }, [html, scrollY, innerKey, covered, hold]);
    useEffect(() => {
      const box =
        hostRef.current?.shadowRoot?.querySelector("[data-cp-twin-box]");
      if (!box || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => measure());
      observer.observe(box);
      return () => observer.disconnect();
    }, [html, measure]);
    return (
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
    );
  },
);
