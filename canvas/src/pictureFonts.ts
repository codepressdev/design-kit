/**
 * #33478: whether this device draws a page's text as its picture shows it. A
 * page that names a font without embedding it (`system-ui`) is drawn with the
 * device's own, so its picture, made on another machine, can differ from the
 * page once it is live. Such a picture is never drawn, and its page's
 * pictures are not read again in this session.
 *
 * Framework-free; without a canvas to measure on, nothing matches.
 */
import {
  PAGE_PICTURE_FONT_SAMPLE,
  type PagePictureFont,
  type PagePictureLayout,
} from "./pagePicture.ts";

/** How far, in px at `PAGE_PICTURE_FONT_SIZE`, two measurements of one font
 *  may be apart: rounding, and nothing a person sees at a page's sizes.
 *  Browsers round a font's height more coarsely than its width. */
export const PLAN_PICTURE_FONT_TOLERANCE = {
  width: 0.5,
  ascent: 1,
  descent: 1,
} as const;

type Measured = Pick<PagePictureFont, "width" | "ascent" | "descent">;

/** By `font`: a device's fonts do not change while it is open. */
const measured = new Map<string, Measured | null>();

/** What this device draws the sample in `font` at, or null when it can't say:
 *  a value it does not take leaves the context's own font in place. */
function measure(font: string): Measured | null {
  if (typeof document === "undefined") return null;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  const unset = context.font;
  context.font = font;
  if (context.font === unset) return null;
  const text = context.measureText(PAGE_PICTURE_FONT_SAMPLE);
  return {
    width: text.width,
    ascent: text.fontBoundingBoxAscent,
    descent: text.fontBoundingBoxDescent,
  };
}

function measuredHere(font: string): Measured | null {
  let known = measured.get(font);
  if (known === undefined) {
    known = measure(font);
    measured.set(font, known);
  }
  return known;
}

/** Whether every font a picture was drawn with, and its page does not embed,
 *  measures the same here. None listed: nothing to check. */
export function pictureFontsMatch(
  fonts: readonly PagePictureFont[],
  read: (font: string) => Measured | null = measuredHere,
): boolean {
  return fonts.every((font) => {
    const here = read(font.font);
    return (
      here !== null &&
      (["width", "ascent", "descent"] as const).every(
        (side) =>
          Math.abs(here[side] - font[side]) <=
          PLAN_PICTURE_FONT_TOLERANCE[side],
      )
    );
  });
}

/** The test line: 13 px text at 1.5 is 19.5 px high. */
const LINES = 40;
const LINE = 19.5;
/** The width of the test scrollbar, in px. */
const BAR = 8;
let layout: { known: PagePictureLayout | null } | null = null;

/** An element of the device's own style alone, added to the page unseen for as
 *  long as `read` takes. */
function probe<T>(css: string, read: (el: HTMLElement) => T): T {
  const el = document.createElement("div");
  el.style.cssText =
    "all:initial;position:absolute;visibility:hidden;display:block;" + css;
  document.body.append(el);
  try {
    return read(el);
  } finally {
    el.remove();
  }
}

/** Whether a scrollbar a page styles takes its width from what it scrolls. In
 *  a shadow root, so the rule is for it alone; a sheet made by script is not
 *  refused by a content policy. False where that is not possible. */
function styledBarTakesWidth(): boolean {
  return probe("width:100px;height:50px;overflow:hidden", (host) => {
    try {
      const root = host.attachShadow({ mode: "open" });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        `div{width:100px;height:50px;overflow-y:scroll}div::-webkit-scrollbar{width:${BAR}px}`,
      );
      root.adoptedStyleSheets = [sheet];
      const scroller = document.createElement("div");
      root.append(scroller);
      return scroller.clientWidth === 100 - BAR;
    } catch {
      return false;
    }
  });
}

/**
 * How this device lays out a page (#33479), which says the pictures it draws.
 * Its lines decide: with their fractions kept (iOS 27, Android), it is
 * `fractional`, whatever its scrollbars do. The `rounded-bars` pictures are made as
 * iOS 26 lays a page out, where a styled scrollbar takes its width too
 * (#33962); a device that rounds its lines and gives a scrollbar no width is
 * neither, and draws no picture: null.
 */
export function pictureLayout(): PagePictureLayout | null {
  if (layout) return layout.known;
  if (typeof document === "undefined" || !document.body) return "fractional";
  const height = probe("font:13px/1.5 sans-serif", (el) => {
    for (let line = 0; line < LINES; line += 1)
      el.append(line ? document.createElement("br") : "", "x");
    // As laid out, whatever the page is zoomed to.
    return parseFloat(getComputedStyle(el).height);
  });
  // Nothing is laid out (a hidden page, a test): asked again next time.
  if (!(height > 0)) return "fractional";
  const known =
    Math.abs(height - LINES * LINE) < LINES / 4
      ? "fractional"
      : styledBarTakesWidth()
        ? "rounded-bars"
        : null;
  layout = { known };
  return known;
}

/** The pictures refused for their fonts, by content: no other listing, size
 *  or canvas of the session can change the answer. */
const refused = new Set<string>();

export const refusePicture = (contentSha: string) => {
  refused.add(contentSha);
};
export const pictureRefused = (contentSha: string) => refused.has(contentSha);
