/**
 * Which files of the canvas's roots are pages (`design-kit canvas`), and what
 * each one is: its key (a stable relative path), kind, title and the size it
 * was drawn for, where the file says it.
 *
 * A root is a folder (every page under it, walked), one file, or a URL given
 * on the command line (a link page). Anything else under a folder is listed
 * as skipped, with why.
 */
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import nodePath from "node:path";

import { isPrivatePath } from "./account.mjs";
import { isInside, toKey } from "./paths.mjs";
import { htmlScreenViewport } from "./screen-viewport.mjs";
import { EXPORT_MARK } from "./viewer-shell.mjs";

/** The file extensions that are pages, and what kind each is. */
export const PAGE_KINDS = {
  ".html": "html",
  ".htm": "html",
  ".svg": "svg",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".md": "markdown",
  ".markdown": "markdown",
  ".url": "link",
  ".jsx": "jsx",
  ".tsx": "jsx",
  ".mmd": "mermaid",
  ".mermaid": "mermaid",
};

/** The file the layout is kept in, beside the pages. */
export const LAYOUT_FILE = "canvas.json";

/** Folders a walk never enters. */
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);

/** The most files a walk looks at, so a root at `~` cannot hang the CLI. */
export const MAX_WALK_FILES = 5_000;

/** How much of a file is read for its title and size. */
const HEAD_BYTES = 64 * 1024;

export function pageKind(file) {
  return PAGE_KINDS[nodePath.extname(file).toLowerCase()] ?? null;
}

/** An http(s) URL as given, or null. */
export function httpUrl(text) {
  if (typeof text !== "string") return null;
  try {
    const url = new URL(text.trim());
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * A `.url` file's link: an Internet Shortcut (`[InternetShortcut]` with
 * `URL=`), or a file whose first non-empty line is the URL.
 */
export function parseUrlFile(text) {
  const shortcut = /^\s*URL\s*=\s*(\S+)\s*$/im.exec(text);
  if (shortcut) return httpUrl(shortcut[1]);
  const first = text.split(/\r?\n/).find((line) => line.trim() !== "");
  return first === undefined ? null : httpUrl(first);
}

/** A `.url` file's text for `url`, as Windows writes an Internet Shortcut. */
export function urlFileText(url) {
  return `[InternetShortcut]\r\nURL=${url}\r\n`;
}

const decodeEntities = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const clean = (text) => decodeEntities(text).replace(/\s+/g, " ").trim();

/** An HTML or SVG document's `<title>`, or null. */
export function htmlTitle(text) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  const title = match ? clean(match[1]) : "";
  return title === "" ? null : title.slice(0, 200);
}

/** A Markdown file's first `# ` heading, or null. */
export function markdownTitle(text) {
  const match = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
  return match ? match[1].trim().slice(0, 200) : null;
}

/** A React artifact's default-exported component's name, as words
 *  (`export default function SalesDashboard` → "Sales Dashboard"), or null. */
export function componentTitle(text) {
  const match =
    /export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Z][\w$]*)/.exec(
      text,
    ) ?? /export\s+default\s+([A-Z][\w$]*)\s*;?\s*$/m.exec(text);
  if (!match || match[1] === "App") return null;
  return match[1].replace(/([a-z\d])([A-Z])/g, "$1 $2").slice(0, 200);
}

/** A Mermaid diagram's front-matter `title:`, or null. */
export function mermaidTitle(text) {
  const front = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const title = front && /^title:\s*(.+?)\s*$/m.exec(front[1]);
  return title ? title[1].replace(/^["']|["']$/g, "").slice(0, 200) : null;
}

const positive = (value) =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : null;

/** An SVG's own size: its `width`/`height` in px, else its `viewBox`. */
export function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name) =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const px = (value) =>
    value !== undefined && /^\s*[\d.]+\s*(px)?\s*$/i.test(value)
      ? positive(parseFloat(value))
      : null;
  const width = px(attr("width"));
  const height = px(attr("height"));
  if (width && height) return { width, height };
  const box = attr("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box?.length === 4 && positive(box[2]) && positive(box[3])) {
    const [, , w, h] = box;
    if (width) return { width, height: Math.round((width * h) / w) };
    return { width: Math.round(w), height: Math.round(h) };
  }
  return null;
}

/** A PNG, GIF, JPEG or WebP's pixel size from its first bytes, or null. */
export function imageSize(bytes) {
  const b = bytes;
  if (b.length >= 24 && b.toString("latin1", 1, 4) === "PNG")
    return size(b.readUInt32BE(16), b.readUInt32BE(20));
  if (b.length >= 10 && b.toString("latin1", 0, 3) === "GIF")
    return size(b.readUInt16LE(6), b.readUInt16LE(8));
  if (
    b.length >= 30 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  ) {
    const chunk = b.toString("latin1", 12, 16);
    if (chunk === "VP8 ")
      return size(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    if (chunk === "VP8L") {
      const bits = b.readUInt32LE(21);
      return size((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8X")
      return size(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      // Start-of-frame markers, not DHT (c4), JPG (c8) or DAC (cc).
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      )
        return size(b.readUInt16BE(at + 7), b.readUInt16BE(at + 5));
      at += 2 + b.readUInt16BE(at + 2);
    }
  }
  return null;
}

function size(width, height) {
  return positive(width) && positive(height) ? { width, height } : null;
}

function readHead(file) {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** A file name without its extension, as a title. */
const baseTitle = (file) => nodePath.basename(file, nodePath.extname(file));

/** What a page file says of itself: title, viewport and (a link) its URL. */
export function describeFile(file, kind) {
  const head = readHead(file);
  const text = kind === "image" ? "" : head.toString("utf8");
  switch (kind) {
    case "html":
      return {
        title: htmlTitle(text) ?? baseTitle(file),
        viewport: htmlScreenViewport(text),
        exported: text.includes(`name="${EXPORT_MARK}"`),
      };
    case "svg":
      return {
        title: htmlTitle(text) ?? baseTitle(file),
        viewport: svgSize(text),
      };
    case "image":
      return { title: baseTitle(file), viewport: imageSize(head) };
    case "markdown":
      return { title: markdownTitle(text) ?? baseTitle(file), viewport: null };
    case "jsx":
      return { title: componentTitle(text) ?? baseTitle(file), viewport: null };
    case "mermaid":
      return { title: mermaidTitle(text) ?? baseTitle(file), viewport: null };
    case "link":
      return {
        title: baseTitle(file),
        viewport: null,
        url: parseUrlFile(text),
      };
    default:
      return { title: baseTitle(file), viewport: null };
  }
}

/** A URL's title: its host and path. */
export function urlTitle(url) {
  const parsed = new URL(url);
  const path =
    parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
  return `${parsed.host}${path}`;
}

/**
 * The roots as given on the command line: each a folder, a file or a URL,
 * resolved against `cwd`. Throws on a path that does not exist.
 */
export function resolveRoots(args, cwd = process.cwd()) {
  const given = args.length ? args : ["."];
  const roots = [];
  const urls = [];
  for (const arg of given) {
    const url = /^https?:\/\//i.test(arg) ? httpUrl(arg) : null;
    if (url) {
      if (!urls.includes(url)) urls.push(url);
      continue;
    }
    const absolute = nodePath.resolve(cwd, arg);
    let stat;
    try {
      stat = statSync(absolute);
    } catch {
      throw new Error(`${arg}: no such file or folder`);
    }
    const real = realpathSync(absolute);
    if (roots.some((root) => root.real === real)) continue;
    roots.push({
      path: absolute,
      real,
      type: stat.isDirectory() ? "dir" : "file",
    });
  }
  // Each root's name in keys when there are several: its folder or file name,
  // made unique.
  const used = new Set();
  for (const root of roots) {
    const base = nodePath.basename(root.path) || "root";
    let label = base;
    for (let n = 2; used.has(label); n += 1) label = `${base}-${n}`;
    used.add(label);
    root.label = label;
  }
  return { roots, urls };
}

/** Where `canvas.json` lives: in the first folder root, else beside the
 *  first file, else in `cwd`. */
export function layoutPath(roots, cwd = process.cwd()) {
  const dir = roots.find((root) => root.type === "dir");
  if (dir) return nodePath.join(dir.path, LAYOUT_FILE);
  const file = roots[0];
  return nodePath.join(file ? nodePath.dirname(file.path) : cwd, LAYOUT_FILE);
}

/**
 * Every page under the roots, and every file skipped. A page is
 * `{ key, kind, root, rel, file, title, viewport, url?, mtimeMs, size }`:
 * `root` is the root's index, `rel` its path under the root (with `/`).
 * With one root a key is `rel`; with several, `<root label>/<rel>`. A URL
 * root's key is the URL.
 */
export function discoverPages({ roots, urls = [], layoutFile }) {
  const pages = [];
  const skipped = [];
  // URLs never change the keys of files, so adding one keeps the layout.
  const several = roots.length > 1;
  let seen = 0;
  roots.forEach((root, index) => {
    const keyOf = (rel) => (several ? `${root.label}/${rel}` : rel);
    const add = (file, rel) => {
      const kind = pageKind(file);
      if (!kind) {
        skipped.push({ key: keyOf(rel), reason: "not a page type" });
        return;
      }
      let stat;
      let described;
      try {
        stat = statSync(file);
        described = describeFile(file, kind);
      } catch {
        return; // gone between the listing and the read
      }
      if (described.exported) {
        skipped.push({ key: keyOf(rel), reason: "an exported canvas" });
        return;
      }
      if (kind === "link" && !described.url) {
        skipped.push({ key: keyOf(rel), reason: "no http(s) URL in it" });
        return;
      }
      pages.push({
        key: keyOf(rel),
        kind,
        root: index,
        rel,
        file,
        title: described.title,
        viewport: described.viewport,
        ...(described.url ? { url: described.url } : {}),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    };
    if (root.type === "file") {
      add(root.path, nodePath.basename(root.path));
      return;
    }
    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (seen >= MAX_WALK_FILES) return;
        if (entry.name.startsWith(".")) continue;
        const full = nodePath.join(dir, entry.name);
        const rel = toKey(nodePath.relative(root.path, full));
        if (entry.isDirectory()) {
          if (!SKIPPED_DIRS.has(entry.name)) walk(full);
          continue;
        }
        if (layoutFile && full === layoutFile) continue;
        if (/^canvas\.json\.(bak|tmp|lock)|\.tmp$/.test(entry.name)) continue;
        seen += 1;
        if (entry.isSymbolicLink()) {
          // A link is followed only to a file inside the root.
          let real;
          try {
            real = realpathSync(full);
          } catch {
            skipped.push({ key: keyOf(rel), reason: "broken link" });
            continue;
          }
          if (!isInside(root.real, real)) {
            skipped.push({
              key: keyOf(rel),
              reason: "links outside the folder",
            });
            continue;
          }
          try {
            if (!lstatSync(real).isFile()) continue;
          } catch {
            continue;
          }
        } else if (!entry.isFile()) continue;
        // The sign-in file, under any name (a link to it named page.html),
        // is never a page: never shown, served or uploaded.
        if (isPrivatePath(full)) continue;
        add(full, rel);
      }
    };
    walk(root.path);
  });
  for (const url of urls)
    pages.push({
      key: url,
      kind: "link",
      root: null,
      rel: null,
      file: null,
      title: urlTitle(url),
      viewport: null,
      url,
      mtimeMs: 0,
      size: 0,
    });
  return { pages, skipped, truncated: seen >= MAX_WALK_FILES };
}
