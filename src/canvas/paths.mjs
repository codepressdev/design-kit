/**
 * Path handling for `design-kit canvas`: page keys are relative paths with
 * `/` on every OS, and a request path reaches a file only when it stays
 * inside its root. Every function takes the `path` module to use
 * (`node:path`, or `path.win32` / `path.posix` in tests), so Windows paths
 * are checked on any machine.
 */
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
