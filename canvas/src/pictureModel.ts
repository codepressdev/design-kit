/**
 * #33478: what the canvas draws a page's picture from, and the arithmetic of
 * it: whether a picture is the page's, which size is sharp enough at a zoom,
 * and which of its tiles are near the view. Framework-free, so `node --test`
 * can assert it. The files are held by `pictureStore.ts` and drawn by
 * `PagePictureView.tsx`.
 */
import type { CanvasRect } from "./canvasModel.ts";
import {
  pagePictureForScheme,
  type PagePictureHeader,
  type PagePictureScale,
  type PagePictureScheme,
  type PagePictureTile,
} from "./pagePicture.ts";

/** One size of a page's picture, as a listing gives it (`snapshot.sizes`). */
export interface PlanPictureSize {
  /** Image px per CSS px. */
  scale: PagePictureScale;
  scheme: PagePictureScheme;
  url: string;
  /** The whole picture's size, in image px. */
  width: number;
  height: number;
}

/** A page's picture, for `PlanCanvasPage.picture`. */
export interface PlanPagePicture {
  /** Names the content the picture was taken of. It is drawn only while it is
   *  the page's own (`PlanCanvasPage.contentSha`). */
  contentSha: string;
  sizes: readonly PlanPictureSize[];
  /** Reads a size's file. The host owns the sign-in and any retry. A
   *  rejection, or a file that is not this picture, and the page is drawn
   *  without it. `signal` aborts when nothing wants the file any more. */
  load: (
    size: PlanPictureSize,
    signal: AbortSignal,
  ) => Promise<ArrayBuffer | Uint8Array>;
}

/** How far past the view tiles are mounted on every side, in viewports. */
export const PLAN_PICTURE_MARGIN = 0.5;

/** The same for tiles of the largest size (#34790): one of a 1280 px page is
 *  up to 47 MB decoded, and half a viewport at 60% reaches every neighbor.
 *  Past it the size below (`pictureSizeUnder`) is mounted instead. */
export const PLAN_PICTURE_LARGE_MARGIN = 0.1;

/** Whether a size is the largest, whose files and tiles are rationed. */
export const isLargePicture = (size: { scale: number }) => size.scale === 3;

/** How far two sizes in CSS px may differ by rounding to image px. */
const ROUNDING = 1.5;

/** The page's size in CSS px that a listed size is a picture of. */
export function pictureCssSize(size: PlanPictureSize): {
  width: number;
  height: number;
} {
  return {
    width: Math.round(size.width / size.scale),
    height: Math.round(size.height / size.scale),
  };
}

/** The size in CSS px of the page whose usable sizes these are, by the
 *  sharpest: each is rounded to its own image px, so by the size drawn a page
 *  would change height, and move those under it, as the zoom changes. */
export function listedCssSize(
  sizes: readonly PlanPictureSize[],
): { width: number; height: number } | null {
  const sharpest = sizes.reduce<PlanPictureSize | null>(
    (best, size) => (best && best.scale >= size.scale ? best : size),
    null,
  );
  return sharpest && pictureCssSize(sharpest);
}

/** Whether two listed sizes show the same thing, but for how sharp they are:
 *  one of them may stay on screen while the other loads. */
export function samePicturedPage(
  a: { picture: PlanPagePicture; size: PlanPictureSize },
  b: { picture: PlanPagePicture; size: PlanPictureSize },
): boolean {
  const one = pictureCssSize(a.size);
  const other = pictureCssSize(b.size);
  return (
    a.picture.contentSha === b.picture.contentSha &&
    a.size.scheme === b.size.scheme &&
    // Each is rounded from its own image px.
    Math.abs(one.width - other.width) <= 2 &&
    Math.abs(one.height - other.height) <= 2
  );
}

/**
 * The sizes that may stand for a page: those taken of its content, in its
 * color scheme, at the width it is drawn at, smallest first. None when the
 * picture is of something else.
 */
export function usablePictureSizes(
  picture: PlanPagePicture | null | undefined,
  page: {
    contentSha: string | null | undefined;
    width: number;
    scheme: PagePictureScheme;
  },
): PlanPictureSize[] {
  if (!picture || !page.contentSha || picture.contentSha !== page.contentSha)
    return [];
  const scales = [...new Set(picture.sizes.map((size) => size.scale))];
  return scales
    .sort((a, b) => a - b)
    .flatMap((scale) => {
      const size = pagePictureForScheme(
        picture.sizes.filter((each) => each.scale === scale),
        page.scheme,
      );
      return size &&
        size.height > 0 &&
        Math.abs(size.width - page.width * scale) <= ROUNDING
        ? [size]
        : [];
    });
}

/**
 * The size to draw a page with at canvas zoom `scale` on a screen of
 * `pixelRatio`: the smallest with at least one picture px for every screen
 * px. `sharp` is false when none has, and `size` is then the sharpest there
 * is, which only stands in until the page's HTML has painted.
 */
export function pictureSizeFor<Size extends { scale: number }>(
  sizes: readonly Size[],
  scale: number,
  pixelRatio: number,
): { size: Size; sharp: boolean } | null {
  if (sizes.length === 0) return null;
  const sorted = [...sizes].sort((a, b) => a.scale - b.scale);
  // A computed zoom can be a rounding error above the one it stands for.
  const needed = scale * pixelRatio - 1e-6;
  const sharp = sorted.find((size) => size.scale >= needed);
  return sharp
    ? { size: sharp, sharp: true }
    : { size: sorted[sorted.length - 1]!, sharp: false };
}

/**
 * What is drawn of a page where its largest size `size` is not (#34790): the
 * sharpest smaller one. It fills the margin and shows until the large tiles
 * have decoded, so a pan never meets bare paper. Null for the other sizes,
 * which fill the margin themselves, and when nothing smaller is usable.
 */
export function pictureSizeUnder<Size extends { scale: number }>(
  sizes: readonly Size[],
  size: Size,
): Size | null {
  if (!isLargePicture(size)) return null;
  return sizes.reduce<Size | null>(
    (best, each) =>
      each.scale < size.scale && (!best || each.scale > best.scale)
        ? each
        : best,
    null,
  );
}

/** Whether `spans` of the page, in px from its top, leave none of a tile
 *  uncovered. They are in order, and touching ones count as one. */
export function pictureCovers(
  spans: readonly { top: number; height: number }[],
  tile: { top: number; height: number },
): boolean {
  let at = tile.top;
  for (const { top, height } of spans)
    if (top <= at && top + height > at) at = top + height;
  return at >= tile.top + tile.height;
}

/** Whether a file that arrived is the size asked for. */
export function pictureHeaderFits(
  header: PagePictureHeader,
  size: PlanPictureSize,
): boolean {
  return (
    header.scale === size.scale &&
    header.scheme === size.scheme &&
    Math.abs(header.width * header.scale - size.width) <= ROUNDING &&
    Math.abs(header.height * header.scale - size.height) <= ROUNDING
  );
}

/** The content px within `margin` viewports of the view. */
export function pictureWindow(
  visible: CanvasRect,
  margin = PLAN_PICTURE_MARGIN,
): CanvasRect {
  return {
    x: visible.x - visible.width * margin,
    y: visible.y - visible.height * margin,
    width: visible.width * (1 + 2 * margin),
    height: visible.height * (1 + 2 * margin),
  };
}

/** The part of a page `box` inside `near`, as px from the page's top, or null
 *  when none of it is. */
export function pictureBand(
  box: CanvasRect,
  near: CanvasRect,
): { top: number; bottom: number } | null {
  if (box.x >= near.x + near.width || box.x + box.width <= near.x) return null;
  const top = Math.max(0, near.y - box.y);
  const bottom = Math.min(box.height, near.y + near.height - box.y);
  return bottom > top ? { top, bottom } : null;
}

/**
 * The tiles that meet a band of the page: from `first` up to, not with,
 * `end`. Tiles touch and run top to bottom, but their heights differ, so each
 * one's own `top` and `height` are read.
 */
export function pictureTiles(
  tiles: readonly PagePictureTile[],
  band: { top: number; bottom: number } | null,
): { first: number; end: number } {
  if (!band) return { first: 0, end: 0 };
  let first = 0;
  while (
    first < tiles.length &&
    tiles[first]!.top + tiles[first]!.height <= band.top
  )
    first += 1;
  let end = first;
  while (end < tiles.length && tiles[end]!.top < band.bottom) end += 1;
  return { first, end };
}

/** How far a page is from the middle of the view, 0 when it covers it: the
 *  nearest page's file is read first. */
export function pictureDistance(box: CanvasRect, visible: CanvasRect): number {
  const x = visible.x + visible.width / 2;
  const y = visible.y + visible.height / 2;
  return Math.hypot(
    Math.max(box.x - x, 0, x - (box.x + box.width)),
    Math.max(box.y - y, 0, y - (box.y + box.height)),
  );
}
