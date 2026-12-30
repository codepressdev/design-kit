/**
 * Types for `@codepress/design-kit/canvas/parts`: reads canvas pages stored
 * in parts. Runs in a browser and in Node, and imports nothing.
 */

export const PAGE_PARTS_VERSION: 1;
/** The most shared parts one page may use. */
export const MAX_PAGE_PARTS: 5;
export const MAX_RECIPE_BYTES: number;
/** How many bytes of decompressed parts a reader keeps by default. */
export const DEFAULT_PART_CACHE_BYTES: number;

export type PagePartsErrorCode =
  /** A file is missing or could not be downloaded. */
  | "fetch_failed"
  /** A file is not what the format says. */
  | "damaged"
  /** Written by a newer version than this reads. */
  | "unsupported_version"
  /** The browser has no `DecompressionStream`. */
  | "unsupported_browser";

export class PagePartsError extends Error {
  constructor(
    code: PagePartsErrorCode,
    message: string,
    options?: { part?: string; cause?: unknown },
  );
  code: PagePartsErrorCode;
  /** The shared part that failed (its SHA-256 name); undefined when it was
   *  the page's own file. */
  part: string | undefined;
}

/** `screens/home@390.html` → `screens/home@390.html.bin`. */
export function storedPagePath(path: string): string;
/** A part's SHA-256 name → `parts/<sha256>.bin`. */
export function partPath(name: string): string;
/** The part a URL or path is of (a signed link too), or null. */
export function partNameFromUrl(url: string): string | null;

/**
 * The names of the shared parts a page needs, from `canvas-index.json`
 * (`item` is one of its `screens` or `components`). Null when the index is
 * of complete pages.
 */
export function pagePartNames(
  index: { part_files?: readonly string[] },
  item: { parts?: Record<string, { light?: number[]; dark?: number[] }> },
  width: number | string,
  theme: "light" | "dark",
): string[] | null;

/** Whether this browser can open gzip files itself. */
export function canDecompress(): boolean;
/** A stored file's bytes, decompressed unless the browser already did. */
export function decompressStored(
  bytes: Uint8Array | ArrayBuffer,
): Promise<Uint8Array>;

/** `n`: the next `n` of the page's own bytes. `[part, offset, length]`: a
 *  slice of `parts[part]`. */
export type PageSegment =
  | number
  | [part: number, offset: number, length: number];
export interface StoredPage {
  /** The complete page's length in bytes. */
  size: number;
  /** The shared parts it needs, as SHA-256 names. */
  parts: string[];
  segments: PageSegment[];
  /** The bytes only this page has. */
  own: Uint8Array;
}
/** Reads a decompressed page file, checking it against the format. */
export function parseStoredPage(bytes: Uint8Array): StoredPage;
/** The page's bytes in order, as views of its own bytes and its parts'. */
export function pageSlices(
  page: StoredPage,
  parts: readonly (Uint8Array | undefined)[],
): Uint8Array[];
/** SHA-256 in hex, for pages the browser gives no `crypto.subtle`. */
export function sha256InScript(bytes: Uint8Array): string;
/** The complete page's bytes. */
export function joinStoredPage(
  page: StoredPage,
  parts: readonly (Uint8Array | undefined)[],
): Uint8Array;

/** What a caller's fetch resolves. A `Response` that is not ok is an error. */
export type StoredFile = Response | ArrayBuffer | Uint8Array;

/** How long a download may go without receiving anything before it is given up. */
export const DOWNLOAD_STALL_MS: number;
/**
 * The bytes `start(signal)` downloads. Rejects, and aborts the signal, once
 * nothing has arrived for `stallMs`; a slow download that keeps arriving is
 * never cut off.
 */
export function downloadBytes(
  start: (signal: AbortSignal) => StoredFile | Promise<StoredFile>,
  options?: { stallMs?: number },
): Promise<ArrayBuffer | Uint8Array>;

export interface OpenPageOptions {
  /** Downloads the page's `.bin` file. `signal` aborts when it stalls. */
  fetchPage: (signal: AbortSignal) => StoredFile | Promise<StoredFile>;
  /** The parts the index lists for it (`pagePartNames`), fetched at the same
   *  time as the page. Without them they are fetched once it has arrived. */
  parts?: readonly string[];
  /** Waited for once every file is here and checked, before the page is
   *  joined, so a viewer can join pages one at a time. What it throws
   *  rejects the open. */
  beforeJoin?: () => unknown;
}

export interface PageReader {
  /** The page's complete HTML. Rejects with a `PagePartsError`; never
   *  resolves a page with something missing. */
  open(page: OpenPageOptions): Promise<string>;
  /** The same page as bytes. */
  openBytes(page: OpenPageOptions): Promise<Uint8Array>;
  /** Forgets every part kept. */
  clear(): void;
  /** How many bytes of parts are kept now. */
  readonly cachedBytes: number;
}

/**
 * Opens stored pages, fetching each shared part once and keeping the parts,
 * up to `maxBytes` decompressed, the least recently used dropped first.
 * `fetchPart(name)` downloads `parts/<name>.bin`, by whatever link the
 * caller has. A fetch that failed is not kept: opening the page again tries
 * again. Pass `partSource(name)`, where the part comes from now (its link,
 * say), to have one whose download stopped arriving fail at once, not after
 * another wait, until that answers something else.
 */
export function createPageReader(options: {
  fetchPart: (
    name: string,
    signal: AbortSignal,
  ) => StoredFile | Promise<StoredFile>;
  partSource?: (name: string) => unknown;
  maxBytes?: number;
}): PageReader;
