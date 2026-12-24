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
let layout: PagePictureLayout | null = null;

/** How this device lays out a line of text (#33479). */
export function pictureLayout(): PagePictureLayout {
  if (layout) return layout;
  if (typeof document === "undefined" || !document.body) return "fractional";
  const probe = document.createElement("div");
  probe.style.cssText =
    "all:initial;position:absolute;visibility:hidden;display:block;" +
    "font:13px/1.5 sans-serif";
  for (let line = 0; line < LINES; line += 1)
    probe.append(line ? document.createElement("br") : "", "x");
  document.body.append(probe);
  // As laid out, whatever the page is zoomed to.
  const height = parseFloat(getComputedStyle(probe).height);
  probe.remove();
  // Nothing is laid out (a hidden page, a test): asked again next time.
  if (!(height > 0)) return "fractional";
  return (layout =
    Math.abs(height - LINES * LINE) < LINES / 4 ? "fractional" : "rounded");
}

/** The pictures refused for their fonts, by content: no other listing, size
 *  or canvas of the session can change the answer. */
const refused = new Set<string>();

export const refusePicture = (contentSha: string) => {
  refused.add(contentSha);
};
export const pictureRefused = (contentSha: string) => refused.has(contentSha);
