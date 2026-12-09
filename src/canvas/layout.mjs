/**
 * `canvas.json`, the canvas's saved layout:
 *
 *     { "version": 1, "title"?: string,
 *       "share"?: { "canvas_id", "share_url", "org" },
 *       "pages": [{ "key", "title"?, "viewport"?: { width, height? },
 *                   "placement"?: { x, y } }] }
 *
 * `share` is the team link "Share with your team" made (its canvas id, link
 * and the organization's slug), so sharing again updates the same link. It
 * never holds a token.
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
  statSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

export const LAYOUT_VERSION = 1;

/** Read statuses whose file is never written: moves stay in memory. */
const UNWRITTEN = new Set(["unsupported", "unreadable"]);

/** Whether a move may write a layout file read as `status`. */
export const layoutWritable = (status) => !UNWRITTEN.has(status);

const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** `{ x, y }` rounded, or undefined when `value` is not a point. */
export function cleanPlacement(value) {
  if (!value || typeof value !== "object") return undefined;
  return finite(value.x) && finite(value.y)
    ? { x: Math.round(value.x), y: Math.round(value.y) }
    : undefined;
}

const SHARE_FIELDS = ["canvas_id", "share_url", "org"];

/** A `share` entry with its three strings, or undefined. */
export function cleanShare(value) {
  if (!value || typeof value !== "object") return undefined;
  if (
    !SHARE_FIELDS.every(
      (field) => typeof value[field] === "string" && value[field],
    )
  )
    return undefined;
  if (
    !/^https:\/\//.test(value.share_url) &&
    !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(value.share_url)
  )
    return undefined;
  return Object.fromEntries(SHARE_FIELDS.map((field) => [field, value[field]]));
}

/** `{ width, height? }` rounded, or undefined when `value` has no width. */
export function cleanViewport(value) {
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
  const share = cleanShare(data.share);
  if (share) layout.share = share;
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
  const share = cleanShare(layout.share);
  if (share) out.share = share;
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

/** How long a writer waits for another's `canvas.json` lock, and how old a
 *  lock is when it is taken as left by a writer that died holding it (a
 *  write holds it for milliseconds). */
export const LAYOUT_LOCK_WAIT_MS = 3_000;
export const LAYOUT_LOCK_STALE_MS = 2_000;

/**
 * Runs `fn` holding `<file>.lock`, so the read, change and write of
 * `canvas.json` by one process (a viewer saving a drag, an agent's tool,
 * `kit compose --canvas`) never interleaves with another's: each reads what
 * the one before it wrote. The lock holds its owner's pid and a token: it
 * is taken from its owner only when older than `staleMs` and that process
 * is gone, and an owner removes it only while it still holds its token.
 * After `waitMs` the write goes ahead without it rather than fail.
 */
export function withLayoutLock(
  file,
  fn,
  {
    waitMs = LAYOUT_LOCK_WAIT_MS,
    staleMs = LAYOUT_LOCK_STALE_MS,
    wait = sleepSync,
    alive = processRunning,
  } = {},
) {
  const lock = `${file}.lock`;
  const token = `${process.pid}:${Math.random().toString(36).slice(2)}`;
  const started = Date.now();
  let held = false;
  for (let attempt = 1; ; attempt += 1) {
    try {
      writeFileSync(lock, token, { flag: "wx" });
      held = true;
      break;
    } catch (error) {
      // No folder to lock in, or none writable: nothing to wait for.
      if (error?.code !== "EEXIST") break;
    }
    let age = 0;
    let holder = "";
    try {
      age = Date.now() - statSync(lock).mtimeMs;
      holder = readFileSync(lock, "utf8");
    } catch {
      continue; // released meanwhile
    }
    const pid = Number.parseInt(holder, 10);
    if (age > staleMs && !(Number.isInteger(pid) && alive(pid))) {
      // Its writer is gone; removed only if it is still that writer's.
      try {
        if (readFileSync(lock, "utf8") === holder) rmSync(lock);
      } catch {
        // Released meanwhile.
      }
      continue;
    }
    if (Date.now() - started >= waitMs) break;
    wait(Math.min(5 * attempt, 50));
  }
  try {
    return fn();
  } finally {
    if (held) {
      try {
        if (readFileSync(lock, "utf8") === token) rmSync(lock);
      } catch {
        // Already gone.
      }
    }
  }
}

/** Whether process `pid` runs (one of another user's counts). */
function processRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}
