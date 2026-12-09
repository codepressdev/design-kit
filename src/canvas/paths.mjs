/**
 * Path handling for `design-kit canvas`: page keys are relative paths with
 * `/` on every OS, and a request path reaches a file only when it stays
 * inside its root. Every function takes the `path` module to use
 * (`node:path`, or `path.win32` / `path.posix` in tests), so Windows paths
 * are checked on any machine.
 */
import { realpathSync } from "node:fs";
import nodePath from "node:path";

/** A path relative to a root as a page key: its segments joined by `/`. */
export function toKey(relative, path = nodePath) {
  return relative.split(path.sep).filter(Boolean).join("/");
}

/** Whether `target` is `root` itself or inside it. */
export function isInside(root, target, path = nodePath) {
  const rel = path.relative(root, target);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false; // another drive on Windows
  const first = rel.split(path.sep)[0];
  return first !== "..";
}

/** A segment no request may use: empty, `.`, `..`, or one carrying a
 *  separator, a drive colon, a NUL or another control character. */
function badSegment(segment) {
  return (
    segment === "" ||
    segment === "." ||
    segment === ".." ||
    /[\\/:\0-\x1f]/.test(segment)
  );
}

/**
 * The file a URL path (already split off its root, e.g. `docs/a%20b.html`)
 * names under `root`, or null when it would leave the root or is malformed.
 * The caller still checks the real path (`isInside` after `realpath`), which
 * catches a symlink out of the root.
 */
export function resolveUnder(root, urlPath, path = nodePath) {
  if (typeof urlPath !== "string" || urlPath === "") return null;
  const segments = [];
  for (const raw of urlPath.split("/")) {
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (badSegment(segment)) return null;
    segments.push(segment);
  }
  const target = path.join(root, ...segments);
  return isInside(root, target, path) ? target : null;
}

/**
 * A key as a URL path: each segment encoded, `/` kept. The inverse of
 * `resolveUnder`'s decoding.
 */
export function keyToUrlPath(key) {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** How a root is named to the person: `./artifacts`, relative to `cwd`
 *  when inside it, else the absolute path; `/` separators on every OS. */
export function displayPath(target, cwd = process.cwd(), path = nodePath) {
  if (isInside(cwd, target, path)) {
    const rel = toKey(path.relative(cwd, target), path);
    return rel === "" ? "." : `./${rel}`;
  }
  return target.split(path.sep).join("/");
}

/** File-name stems Windows keeps for devices, whatever the extension: a
 *  file named `nul.html` cannot be made there, and on other systems would
 *  be a page no Windows checkout of the folder can hold. */
const DEVICE_STEMS =
  /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;

/**
 * The reserved device name `name` (a file name, or a path's last segment)
 * uses, such as `nul` for `NUL.tar.gz` or `con .html`, or null.
 */
export function reservedDeviceName(name) {
  if (typeof name !== "string") return null;
  const base = name.split(/[\\/]/).pop() ?? "";
  const stem = base.split(".")[0].replace(/[\s]+$/, "");
  return DEVICE_STEMS.test(stem) ? stem.toLowerCase() : null;
}

/** The error a reserved name gets, the same from every place that names files. */
export function reservedNameMessage(name) {
  const stem = reservedDeviceName(name);
  return `"${name}" uses "${stem}", a name Windows keeps for a device, so no file can have it there; choose another name.`;
}

/** Folders whose changes never touch the pages: what discovery never enters
 *  (`node_modules`, `.git`, and any folder or file whose name starts with a
 *  dot). True when a watcher's `name`, relative to a root, is under one. */
export function ignoredWatchPath(name) {
  if (typeof name !== "string" || name === "") return false;
  return name
    .split(/[\\/]/)
    .some((segment) => segment === "node_modules" || segment.startsWith("."));
}

/** `target`'s real path: its nearest existing ancestor (itself, when it
 *  exists) with links resolved, then the rest of the path as written. */
export function realPathOf(target, path = nodePath) {
  const rest = [];
  let at = path.resolve(target);
  for (;;) {
    try {
      return path.join(realpathSync(at), ...rest.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(target);
      rest.push(path.basename(at));
      at = parent;
    }
  }
}
