/**
 * `canvas.json`, the canvas's saved layout:
 *
 *     { "version": 1, "title"?: string,
 *       "pages": [{ "key", "title"?, "viewport"?: { width, height? },
 *                   "placement"?: { x, y } }] }
 *
 * Its pages are listed in canvas order. An entry outlives its file, so a page
 * deleted and made again comes back where it was. A file that is not JSON,
 * or not this shape, is read as no layout with a warning, and is kept as
 * `canvas.json.bak` before the first move overwrites it; a newer `version` is
 * never overwritten (moves are kept in memory, with a warning), and neither
 * is one that cannot be read (a folder of that name, no permission).
 */
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

export const LAYOUT_VERSION = 1;

/** Read statuses whose file is never written: moves stay in memory. */
const UNWRITTEN = new Set(["unsupported", "unreadable"]);

/** Whether a move may write a layout file read as `status`. */
export const layoutWritable = (status) => !UNWRITTEN.has(status);

const finite = (value) => typeof value === "number" && Number.isFinite(value);

function cleanPlacement(value) {
  if (!value || typeof value !== "object") return undefined;
  return finite(value.x) && finite(value.y)
    ? { x: Math.round(value.x), y: Math.round(value.y) }
    : undefined;
}

function cleanViewport(value) {
  if (!value || typeof value !== "object") return undefined;
  if (!finite(value.width) || value.width <= 0) return undefined;
  const viewport = { width: Math.round(value.width) };
  if (finite(value.height) && value.height > 0)
    viewport.height = Math.round(value.height);
  return viewport;
}

/**
 * The layout in `text`: `{ status, layout, warning? }`. `status` is `ok`,
 * `corrupt` (not JSON, or not a layout) or `unsupported` (a version this
 * tool does not know); anything but `ok` gives an empty layout.
 */
export function parseLayout(text, name = "canvas.json") {
  const empty = { version: LAYOUT_VERSION, pages: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      status: "corrupt",
      layout: empty,
      warning: `${name} is not valid JSON; the pages are laid out automatically, and the first move replaces it, keeping the old file as ${name}.bak.`,
    };
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return {
      status: "corrupt",
      layout: empty,
      warning: `${name} is not a canvas layout; the pages are laid out automatically, and the first move replaces it, keeping the old file as ${name}.bak.`,
    };
  if (data.version !== LAYOUT_VERSION)
    return {
      status: "unsupported",
      layout: empty,
      warning: `${name} has version ${JSON.stringify(data.version)}, which this design-kit does not read; the pages are laid out automatically and moves are not saved.`,
    };
  if (!Array.isArray(data.pages))
    return {
      status: "corrupt",
      layout: empty,
      warning: `${name} has no "pages" list; the pages are laid out automatically, and the first move replaces it, keeping the old file as ${name}.bak.`,
    };
  const pages = [];
  const seen = new Set();
  for (const entry of data.pages) {
    if (!entry || typeof entry.key !== "string" || entry.key === "") continue;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    const page = { key: entry.key };
    if (typeof entry.title === "string" && entry.title.trim())
      page.title = entry.title.trim();
    const viewport = cleanViewport(entry.viewport);
    if (viewport) page.viewport = viewport;
    const placement = cleanPlacement(entry.placement);
    if (placement) page.placement = placement;
    pages.push(page);
  }
  const layout = { version: LAYOUT_VERSION, pages };
  if (typeof data.title === "string" && data.title.trim())
    layout.title = data.title.trim();
  return { status: "ok", layout };
}

/**
 * The layout at `file`: as `parseLayout`, `missing` with an empty one, or
 * `unreadable` (a folder of that name, no permission) with an empty one and
 * a warning, never an error.
 */
export function readLayout(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const layout = { version: LAYOUT_VERSION, pages: [] };
    if (error?.code === "ENOENT")
      return { status: "missing", text: null, layout };
    const code = error?.code ?? "error";
    return {
      status: "unreadable",
      text: `unreadable:${code}`,
      layout,
      warning: `${nodePath.basename(file)} cannot be read (${code}); the pages are laid out automatically, and moves are saved once it can be read.`,
    };
  }
  return { ...parseLayout(text), text };
}

export function serializeLayout(layout) {
  const out = { version: LAYOUT_VERSION };
  if (layout.title) out.title = layout.title;
  out.pages = layout.pages.map((page) => {
    const entry = { key: page.key };
    if (page.title) entry.title = page.title;
    if (page.viewport) entry.viewport = page.viewport;
    if (page.placement) entry.placement = page.placement;
    return entry;
  });
  return `${JSON.stringify(out, null, 2)}\n`;
}

const RETRIED = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Writes `text` to `file` atomically: a temporary file beside it, then a
 * rename over it, so a reader never sees half a file. On Windows a rename
 * over a file another process has open fails for a moment (EPERM, EBUSY):
 * it is tried again a few times.
 */
export function writeFileAtomic(
  file,
  text,
  { attempts = 5, wait = sleepSync, rename = renameSync } = {},
) {
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temp, text);
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(temp, file);
      return;
    } catch (error) {
      if (attempt >= attempts || !RETRIED.has(error?.code)) {
        rmSync(temp, { force: true });
        throw error;
      }
      wait(20 * attempt);
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Saves `layout` to `file`, which was read as `status`. A corrupt file is
 * kept as `<file>.bak` first. Returns false, writing nothing, for a file of
 * an unsupported version or one that cannot be read.
 */
export function saveLayout(file, layout, status) {
  if (!layoutWritable(status)) return false;
  if (status === "corrupt" && existsSync(file)) {
    try {
      renameSync(file, `${file}.bak`);
    } catch {
      // Kept as it is; the write below replaces it.
    }
  }
  writeFileAtomic(file, serializeLayout(layout));
  return true;
}
