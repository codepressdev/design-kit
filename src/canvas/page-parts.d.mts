/**
 * Types for `@codepress/design-kit/canvas/parts/write` (Node): writes canvas
 * pages in parts. `@codepress/design-kit/canvas/parts` reads them.
 */
import type { CanvasIndex } from "../index.d.ts";

/** The shortest run of font rules or `data:` URL cut out of a page. */
export const MIN_PIECE_BYTES: number;

/** The `[start, end]` byte ranges of a page that others may share. */
export function cutPage(bytes: Buffer): [start: number, end: number][];

export interface PagePartsResult {
  /** Every shared file, by its SHA-256 name. */
  partFiles: string[];
  /** Page path → the shared files it needs, as positions in `partFiles`. */
  pageParts: Map<string, number[]>;
  /** The pages stored whole, because they did not join again exactly. */
  whole: string[];
}

export interface PagePartsWriter {
  /** Takes one page: its path in the canvas and its HTML. */
  add(path: string, html: string | Buffer): void;
  /** Writes `parts/<sha256>.bin` and `<path>.bin` for every page added. */
  finish(): PagePartsResult;
  /** Removes the scratch folder; call it whether or not `finish` ran. */
  close(): void;
}

export function createPagePartsWriter(options: {
  /** The canvas folder written to. */
  out: string;
  /** Where pieces wait until `finish` (default: the temporary folder). */
  scratch?: string;
  verify?: (
    stored: Buffer,
    sha256: string,
    partBytes: (name: string) => Uint8Array,
  ) => boolean;
}): PagePartsWriter;

/** The index with `part_files`, and `parts` on each screen and component. */
export function indexWithParts(
  index: CanvasIndex,
  result: PagePartsResult,
): CanvasIndex;

/** Removes the shared files an earlier build left in a canvas folder. */
export function removeParts(out: string): void;
