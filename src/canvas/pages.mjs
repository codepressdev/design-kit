/**
 * Adding, changing, listing and removing a canvas folder's pages from
 * outside the viewer: what an agent's `design-kit canvas mcp` tools and
 * `design-kit kit compose --canvas` do. Each writes the page's file into
 * the folder and its title, size and place into `canvas.json` through
 * `CanvasModel.updateEntries` (which reads the file again just before
 * writing), so a viewer open on the folder shows it through its watcher and
 * keeps what it saved meanwhile.
 *
 * Every file name is made here: from a title (lower case, words joined by
 * `-`, nothing but letters, digits and `-`), or a given file's own name
 * cleaned as a dropped file's is. Nothing is ever written outside the
 * folder, and a name Windows keeps for a device (`nul.html`) is refused.
 */
import {
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { isPrivatePath } from "./account.mjs";
import { httpUrl, pageKind, urlFileText } from "./discover.mjs";
import { cleanPlacement, cleanViewport, writeFileAtomic } from "./layout.mjs";
import {
  isInside,
  reservedDeviceName,
  reservedNameMessage,
  toKey,
} from "./paths.mjs";
import { MAX_UPLOAD_BYTES, freeName } from "./server.mjs";

/** A request this module refuses, with the reason to tell the agent. */
export class PageError extends Error {
  constructor(message) {
    super(message);
    this.name = "PageError";
  }
}

/** Where each kind of content goes. */
const CONTENT_EXTENSION = { html: ".html", jsx: ".jsx", url: ".url" };
const SOURCES = ["html", "jsx", "path", "url"];
const MAX_TITLE = 200;
const MAX_STEM = 60;

const isPageFile = (name) => Boolean(pageKind(name));

/**
 * A file name for a page titled `title` with extension `ext`: `Login · v2`
 * gives `login-v2.html`. A title already ending in `ext` keeps its name
 * (`nul.html` stays `nul.html`, and is refused). Throws a `PageError` for a
 * name Windows keeps for a device.
 */
export function titleFileName(title, ext) {
  let text = String(title ?? "").trim();
  if (text.toLowerCase().endsWith(ext)) text = text.slice(0, -ext.length);
  const stem =
    text
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_STEM)
      .replace(/-+$/, "") || "page";
  const name = `${stem}${ext}`;
  if (reservedDeviceName(name)) throw new PageError(reservedNameMessage(name));
  return name;
}

/** A given file's name as a page's: its base name without characters no
 *  system allows in one. Throws a `PageError` for a reserved name. */
export function cleanFileName(raw) {
  const base = String(raw ?? "")
    .split(/[\\/]/)
    .pop();
  const clean = base
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"|?*\u0000-\u001f]/g, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, MAX_TITLE);
  if (!clean) throw new PageError(`"${raw}" has no usable file name.`);
  if (reservedDeviceName(clean))
    throw new PageError(reservedNameMessage(clean));
  return clean;
}

function title(value, { required }) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value.trim())
    throw new PageError("title must be a non-empty string.");
  return value.trim().slice(0, MAX_TITLE);
}

function viewport(value) {
  if (value === undefined || value === null) return value;
  const clean = cleanViewport(value);
  if (!clean)
    throw new PageError(
      "viewport must be { width, height? } in pixels, width above 0.",
    );
  return clean;
}

function placement(value) {
  if (value === undefined || value === null) return value;
  const clean = cleanPlacement(value);
  if (!clean)
    throw new PageError("placement must be { x, y } in canvas pixels.");
  return clean;
}

/** The one content source given (`html`, `jsx`, `path` or `url`), or null. */
function source(args, { required }) {
  const given = SOURCES.filter(
    (name) => args[name] !== undefined && args[name] !== null,
  );
  if (given.length > 1)
    throw new PageError(
      `give one of html, jsx, path or url, not ${given.join(" and ")}.`,
    );
  if (!given.length) {
    if (required)
      throw new PageError("give the page as html, jsx, path or url.");
    return null;
  }
  const kind = given[0];
  const value = args[kind];
  if (typeof value !== "string")
    throw new PageError(`${kind} must be a string.`);
  if (kind === "url") {
    const url = httpUrl(value);
    if (!url) throw new PageError("url must be an http or https URL.");
    return { kind, ext: ".url", content: urlFileText(url) };
  }
  if (kind !== "path")
    return { kind, ext: CONTENT_EXTENSION[kind], content: value };
  return { kind, ...readGivenFile(value, args.cwd) };
}

function readGivenFile(given, cwd) {
  const file = nodePath.resolve(cwd ?? process.cwd(), given);
  const name = cleanFileName(nodePath.basename(file));
  if (!isPageFile(name))
    throw new PageError(
      `${nodePath.basename(file)} is not a page: give .html, .svg, an image, .md, .url, .jsx or .mmd.`,
    );
  let stat;
  try {
    stat = statSync(file);
  } catch {
    throw new PageError(`${given}: no such file.`);
  }
  if (!stat.isFile()) throw new PageError(`${given} is not a file.`);
  // The CodePress sign-in file (its tokens), under any name or link, is
  // never copied onto a canvas, where it would be served and shared.
  if (isPrivatePath(file))
    throw new PageError(
      `${given} is the CodePress sign-in file; it is never put on a canvas.`,
    );
  if (stat.size > MAX_UPLOAD_BYTES)
    throw new PageError(`${given} is over the 50 MB a page may be.`);
  return {
    file,
    name,
    ext: nodePath.extname(name).toLowerCase(),
    content: readFileSync(file),
  };
}

/**
 * A canvas folder's pages, through `model` (a `CanvasModel` with this one
 * folder as its only root). `afterChange` runs once a write is done (a
 * viewer in this process tells its pages).
 */
export class CanvasPages {
  constructor({ root, model, cwd = process.cwd(), afterChange = () => {} }) {
    this.root = root;
    this.model = model;
    this.cwd = cwd;
    this.afterChange = afterChange;
  }

  /** The page under `key`: `{ key, file, ext, kind }`, or a `PageError`. */
  locate(key) {
    if (typeof key !== "string" || !key)
      throw new PageError("key must be a page's key, from canvas_list_pages.");
    this.model.scan();
    const page = this.model.page(key);
    if (page?.file)
      return {
        key,
        file: page.file,
        ext: nodePath.extname(page.file).toLowerCase(),
        kind: page.kind,
      };
    // Only what discovery lists: it alone decides that a file is in the
    // folder (a link that leads out of it, a hidden folder or node_modules
    // is not), so a key never reaches a file it left out.
    throw new PageError(
      `there is no page "${key}" on this canvas; canvas_list_pages lists them.`,
    );
  }

  #save(changes) {
    this.model.scan();
    const result = this.model.updateEntries(changes);
    this.afterChange();
    return result;
  }

  /**
   * Writes a new page and its entry. `args`: `{ title, html | jsx | path |
   * url, viewport?, placement? }`. A `path` already inside the folder is
   * put on the canvas where it is; any other is copied in. Resolves
   * `{ key, name, kind, shown, saved, heldFor? }`: `shown` is false for a
   * kind this canvas does not show yet.
   */
  add(args = {}) {
    const name = title(args.title, { required: true });
    const view = viewport(args.viewport);
    const place = placement(args.placement);
    const from = source({ ...args, cwd: this.cwd }, { required: true });
    let target;
    let base = this.root.path;
    if (from.kind === "path" && isInside(this.root.real, realOf(from.file))) {
      target = realOf(from.file);
      base = this.root.real;
      if (reservedDeviceName(nodePath.basename(target)))
        throw new PageError(reservedNameMessage(nodePath.basename(target)));
    } else {
      const fileName =
        from.kind === "path" ? from.name : titleFileName(name, from.ext);
      // `wx` decides: a name taken meanwhile (another session adding a
      // page of the same title) moves on to the next free one.
      for (let tries = 0; ; tries += 1) {
        target = freeName(this.root.path, fileName);
        if (!target || tries >= 20)
          throw new PageError(`too many pages are named ${fileName} already.`);
        if (!isInside(this.root.path, target))
          throw new PageError(
            `${fileName} would be outside the canvas folder.`,
          );
        try {
          writeFileSync(target, from.content, { flag: "wx" });
          break;
        } catch (error) {
          if (error?.code !== "EEXIST") throw error;
        }
      }
    }
    const key = toKey(nodePath.relative(base, target));
    const entry = { title: name };
    if (view) entry.viewport = view;
    if (place) entry.placement = place;
    const saved = this.#save(new Map([[key, entry]]));
    return {
      key,
      title: name,
      name: nodePath.basename(target),
      kind: pageKind(target),
      // On the canvas only if discovery lists it (not under a hidden folder
      // or node_modules).
      shown: Boolean(this.model.page(key)),
      ...saved,
    };
  }

  /**
   * Changes a page: its content (`html`, `jsx`, `path` or `url`, of the
   * page's own kind), and its `title`, `viewport` or `placement` (null
   * clears one). Resolves `{ key, saved, heldFor? }`.
   */
  update(args = {}) {
    const page = this.locate(args.key);
    const name = title(args.title, { required: false });
    const view = viewport(args.viewport);
    const place = placement(args.placement);
    const from = source({ ...args, cwd: this.cwd }, { required: false });
    if (
      from === null &&
      name === undefined &&
      view === undefined &&
      place === undefined
    )
      throw new PageError(
        "nothing to change: give title, html, jsx, path, url, viewport or placement.",
      );
    if (from) {
      const fits =
        from.kind === "path"
          ? from.ext === page.ext
          : from.kind === "jsx"
            ? page.ext === ".jsx" || page.ext === ".tsx"
            : from.ext === page.ext ||
              (from.kind === "html" && page.kind === "html");
      if (!fits)
        throw new PageError(
          `${page.key} is a ${page.ext} file; give its new content as the same kind, or remove it and add a new page.`,
        );
      if (from.file === undefined || realOf(from.file) !== realOf(page.file))
        writeFileAtomic(page.file, from.content);
    }
    const entry = {};
    if (name !== undefined) entry.title = name;
    if (view !== undefined) entry.viewport = view;
    if (place !== undefined) entry.placement = place;
    const saved = Object.keys(entry).length
      ? this.#save(new Map([[page.key, entry]]))
      : (this.afterChange(), { saved: true });
    return { key: page.key, ...saved };
  }

  /** Deletes a page's file and its entry. Resolves `{ key, saved }`. */
  remove(args = {}) {
    const page = this.locate(args.key);
    rmSync(page.file, { force: true });
    return { key: page.key, ...this.#save(new Map([[page.key, null]])) };
  }

  /** The pages as the viewer shows them, and the files skipped. */
  list() {
    this.model.scan();
    const state = this.model.state();
    return {
      title: state.title,
      pages: state.pages.map((page) => ({
        key: page.key,
        title: page.title,
        kind: page.kind,
        viewport: page.viewport,
        placement: page.placement,
        updatedAt: page.updatedAt,
        ...(page.url ? { url: page.url } : {}),
      })),
      skipped: state.skipped,
      warnings: state.warnings,
    };
  }
}

function realOf(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
