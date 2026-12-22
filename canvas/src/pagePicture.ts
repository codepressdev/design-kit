/**
 * #33477: a page picture, the file a canvas draws a page from without its
 * HTML. One file holds one page at one size and one color scheme, cut into
 * WebP tiles, so a reader decodes only the tiles near the view:
 *
 *   bytes 0-3   "CPPP"
 *   bytes 4-7   the header's length in bytes, unsigned, little-endian
 *   then        the header, JSON in UTF-8 (`PagePictureHeader`)
 *   then        the tiles' WebP files, one after another, top to bottom
 *
 * A tile's `offset` counts from the first byte after the header. Every length
 * in the header but `offset` and `length`, and those of `fonts`, is in CSS px
 * of the page.
 *
 * Framework-free, and free of Node: the CodePress App's server writes the
 * file, browsers read it. The backend checks an upload against the same rules
 * (`apps/backend/apps/org_pages/page_picture.py`); change both together.
 */

export const PAGE_PICTURE_VERSION = 1;

/** Image px per CSS px of each size, smallest first. */
export const PAGE_PICTURE_SCALES = [0.75, 1.5, 3] as const;
export type PagePictureScale = (typeof PAGE_PICTURE_SCALES)[number];

export const PAGE_PICTURE_SCHEMES = ["light", "dark"] as const;
export type PagePictureScheme = (typeof PAGE_PICTURE_SCHEMES)[number];

/** The tallest tile, in CSS px. */
export const PAGE_PICTURE_TILE_MAX_HEIGHT = 1_024;

/** The largest file CodePress stores, in bytes. A 1280 px wide page as tall as
 *  a canvas draws, filled with small text, is 11 MB at 3× (#33477). */
export const PAGE_PICTURE_MAX_BYTES = 16 * 1024 * 1024;

/** The longest header a reader accepts, in bytes. */
export const PAGE_PICTURE_HEADER_MAX_BYTES = 256 * 1024;

/** The text whose measurements an entry of `fonts` holds. */
export const PAGE_PICTURE_FONT_SAMPLE =
  "Hamburgefonstiv WAVE ilj 0123456789 &?";

/** The font size, in px, every entry of `fonts` is measured at. */
export const PAGE_PICTURE_FONT_SIZE = 100;

/** The most entries `fonts` has, and the longest `font` of one. A page past
 *  either has no picture, since one that left a font out would vouch for it. */
export const PAGE_PICTURE_MAX_FONTS = 32;
export const PAGE_PICTURE_FONT_MAX_LENGTH = 512;

export interface PagePictureTile {
  /** Its top edge on the page; it is as wide as the page. */
  top: number;
  height: number;
  /** Where its WebP starts, counted from the end of the header. */
  offset: number;
  /** Its WebP's length in bytes. */
  length: number;
}

/** A field a tap types into, where the page drew it. */
export interface PagePictureField {
  /** An `<input>`'s type (`text`, `email`, `search`, …), `textarea`, or
   *  `editable` for a contenteditable region. */
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A font of the machine the picture was made on, which another device may not
 * have: `system-ui` or `sans-serif` is a different font on each system. The
 * measurements are `measureText(PAGE_PICTURE_FONT_SAMPLE)`'s on a 2D canvas
 * context that has only its `font` set. A device that measures anything else
 * would lay the live page out differently from the picture.
 */
export interface PagePictureFont {
  /** A value for a canvas context's `font`, at `PAGE_PICTURE_FONT_SIZE`:
   *  `italic 600 100px system-ui, sans-serif`. */
  font: string;
  width: number;
  /** `fontBoundingBoxAscent` and `fontBoundingBoxDescent`. */
  ascent: number;
  descent: number;
}

export interface PagePictureHeader {
  version: typeof PAGE_PICTURE_VERSION;
  /** The page's size as captured; its height stops at the canvas's limit. */
  width: number;
  height: number;
  scale: PagePictureScale;
  scheme: PagePictureScheme;
  /**
   * Every scheme the page was captured in. `["light"]` says it looks the same
   * in both; with `["light", "dark"]` the size has a file for each.
   */
  schemes: PagePictureScheme[];
  /** Top to bottom, touching, covering the whole height. */
  tiles: PagePictureTile[];
  /** In document order. */
  fields: PagePictureField[];
  /**
   * One entry for each family, weight and slant whose ordinary text was drawn
   * by a font the page does not embed; empty when it embeds its fonts. A
   * symbol or an emoji drawn by a fallback font adds none.
   */
  fonts: PagePictureFont[];
}

export interface PagePicture {
  header: PagePictureHeader;
  /** Tile `index`'s WebP file: a view of the bytes given, not a copy. */
  tile(index: number): Uint8Array;
}

const MAGIC = [0x43, 0x50, 0x50, 0x50]; // "CPPP"
const PREFIX_BYTES = 8;

/** The file for tiles already encoded as WebP, given top to bottom. */
export function encodePagePicture(
  header: Omit<PagePictureHeader, "version" | "tiles">,
  tiles: ReadonlyArray<{ top: number; height: number; webp: Uint8Array }>,
): Uint8Array {
  let offset = 0;
  const placed = tiles.map(({ top, height, webp }) => {
    const tile = { top, height, offset, length: webp.byteLength };
    offset += webp.byteLength;
    return tile;
  });
  const { width, height, scale, scheme, schemes, fields, fonts } = header;
  const full: PagePictureHeader = {
    version: PAGE_PICTURE_VERSION,
    width,
    height,
    scale,
    scheme,
    schemes,
    tiles: placed,
    fields,
    fonts,
  };
  const json = new TextEncoder().encode(JSON.stringify(full));
  const file = new Uint8Array(PREFIX_BYTES + json.byteLength + offset);
  file.set(MAGIC, 0);
  new DataView(file.buffer).setUint32(4, json.byteLength, true);
  file.set(json, PREFIX_BYTES);
  tiles.forEach(({ webp }, index) =>
    file.set(webp, PREFIX_BYTES + json.byteLength + placed[index]!.offset),
  );
  return file;
}

/**
 * Reads a file, or answers null for anything that is not a whole page picture
 * of a version this code knows: a reader then falls back as it does for a page
 * with no picture.
 */
export function parsePagePicture(bytes: Uint8Array): PagePicture | null {
  if (bytes.byteLength < PREFIX_BYTES) return null;
  if (MAGIC.some((byte, index) => bytes[index] !== byte)) return null;
  const headerLength = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getUint32(4, true);
  const start = PREFIX_BYTES + headerLength;
  if (headerLength > PAGE_PICTURE_HEADER_MAX_BYTES || start > bytes.byteLength)
    return null;
  let header: unknown;
  try {
    header = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(PREFIX_BYTES, start),
      ),
    );
  } catch {
    return null;
  }
  if (!isHeader(header, bytes.byteLength - start)) return null;
  return {
    header,
    tile(index) {
      const tile = header.tiles[index];
      if (!tile) throw new RangeError(`no tile ${index}`);
      return bytes.subarray(
        start + tile.offset,
        start + tile.offset + tile.length,
      );
    },
  };
}

/**
 * The listed size to draw for a color scheme: the one in that scheme, or a
 * page's only one, since a page listed in one scheme looks the same in both.
 * `sizes` are one page's entries of one scale.
 */
export function pagePictureForScheme<Size extends { scheme: string }>(
  sizes: readonly Size[],
  scheme: PagePictureScheme,
): Size | null {
  return (
    sizes.find((size) => size.scheme === scheme) ??
    (sizes.length === 1 ? sizes[0]! : null)
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const isScheme = (value: unknown): value is PagePictureScheme =>
  (PAGE_PICTURE_SCHEMES as readonly unknown[]).includes(value);

function isField(value: unknown): value is PagePictureField {
  return (
    isRecord(value) &&
    typeof value.kind === "string" &&
    [value.x, value.y, value.width, value.height].every(Number.isFinite)
  );
}

function isFont(value: unknown): value is PagePictureFont {
  return (
    isRecord(value) &&
    typeof value.font === "string" &&
    value.font.length > 0 &&
    value.font.length <= PAGE_PICTURE_FONT_MAX_LENGTH &&
    [value.width, value.ascent, value.descent].every(Number.isFinite) &&
    (value.width as number) > 0
  );
}

function isHeader(
  value: unknown,
  dataBytes: number,
): value is PagePictureHeader {
  if (!isRecord(value) || value.version !== PAGE_PICTURE_VERSION) return false;
  const { width, height, scale, scheme, schemes, tiles, fields, fonts } = value;
  if (!isCount(width) || !isCount(height) || !isScheme(scheme)) return false;
  if (!(PAGE_PICTURE_SCALES as readonly unknown[]).includes(scale))
    return false;
  if (
    !Array.isArray(schemes) ||
    !schemes.every(isScheme) ||
    !schemes.includes(scheme)
  )
    return false;
  if (!Array.isArray(fields) || !fields.every(isField)) return false;
  if (
    !Array.isArray(fonts) ||
    fonts.length > PAGE_PICTURE_MAX_FONTS ||
    !fonts.every(isFont)
  )
    return false;
  if (!Array.isArray(tiles)) return false;
  let top = 0;
  let offset = 0;
  for (const tile of tiles) {
    if (!isRecord(tile) || !isCount(tile.height) || !isCount(tile.length))
      return false;
    if (tile.height > PAGE_PICTURE_TILE_MAX_HEIGHT) return false;
    if (tile.top !== top || tile.offset !== offset) return false;
    top += tile.height;
    offset += tile.length;
  }
  return top === height && offset === dataBytes;
}
