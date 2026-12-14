/**
 * The canvas as the viewer sees it (`design-kit canvas`): the pages found
 * under its roots, in `canvas.json`'s order with its placements, titles and
 * viewports, each with a version that goes up whenever its file changes.
 * Shared by the live server and `design-kit canvas build`.
 */
import nodePath from "node:path";

import { discoverPages } from "./discover.mjs";
import {
  cleanPlacement,
  cleanViewport,
  layoutWritable,
  readLayout,
  saveLayout,
  withLayoutLock,
} from "./layout.mjs";
import { displayPath } from "./paths.mjs";

/** How the canvas is named when neither `--title` nor `canvas.json` names it. */
function defaultTitle(roots, urls) {
  const first = roots[0];
  if (first)
    return (
      nodePath.basename(
        first.type === "dir" ? first.path : nodePath.dirname(first.path),
      ) || "canvas"
    );
  return urls.length ? "Links" : "canvas";
}

export class CanvasModel {
  /**
   * @param {{ roots: object[], urls?: string[], layoutFile: string,
   *   title?: string, cwd?: string, lockOptions?: object,
   *   live?: { key: string, title: string, url: string,
   *     viewport: { width: number, height?: number },
   *     placement?: { x: number, y: number } }[] }} options
   *   `live`: the pages `design-kit canvas --live` frames from the app's
   *   dev server (live-source.mjs). They are framed without asking the
   *   site, which no other URL page is: a `.url` file or a URL page naming
   *   the same address is still asked, and refused as a private address.
   */
  constructor({
    roots,
    urls = [],
    layoutFile,
    title,
    cwd = process.cwd(),
    lockOptions = {},
    live = [],
  }) {
    /** `withLayoutLock`'s options (tests). */
    this.lockOptions = lockOptions;
    this.roots = roots;
    this.urls = urls;
    this.live = live;
    this.layoutFile = layoutFile;
    this.titleOverride = title;
    this.cwd = cwd;
    this.pages = [];
    this.skipped = [];
    this.truncated = false;
    /** key → { sig, version }: kept for files deleted, so a page made again
     *  gets a newer version than it had. */
    this.versions = new Map();
    this.layoutRead = {
      status: "missing",
      text: null,
      layout: { version: 1, pages: [] },
    };
    /** Moves not saved while canvas.json is of a newer version or cannot be
     *  read: key → placement. `heldFor` is the status they were held for.
     *  Moves held while the file could not be read (a lock, a permission
     *  for a moment) are written once it can be; moves held for a newer
     *  version are dropped when the file is replaced, so the file someone
     *  wrote is what the canvas shows. */
    this.unsaved = new Map();
    this.heldFor = null;
    this.signature = "";
    /** URL → `{ frame, reason? }`: whether each URL page's site lets the
     *  canvas frame it, as `framing.mjs` found (absent while not asked). */
    this.frames = new Map();
  }

  /** Records what `url`'s site said of framing; true when that changed
   *  what the viewer is sent. */
  setFrame(url, result) {
    this.frames.set(url, result);
    const signature = JSON.stringify(this.state());
    const changed = signature !== this.signature;
    this.signature = signature;
    return changed;
  }

  /** The URLs of the URL pages, each once: the ones the CLI asks whether
   *  they may be framed. Never a live page's (see `live`). */
  linkUrls() {
    return [
      ...new Set(
        this.pages
          .filter((page) => page.kind === "link" && !page.live)
          .map((p) => p.url),
      ),
    ];
  }

  /** Reads the roots and `canvas.json` again; true when anything changed. */
  scan() {
    const found = discoverPages({
      roots: this.roots,
      urls: this.urls,
      layoutFile: this.layoutFile,
    });
    this.pages = [
      ...found.pages,
      ...this.live.map((page) => ({
        key: page.key,
        kind: "link",
        live: true,
        url: page.url,
        title: page.title,
        viewport: page.viewport,
        placement: page.placement ?? null,
        mtimeMs: 0,
        size: 0,
      })),
    ];
    this.skipped = found.skipped;
    this.truncated = found.truncated;
    for (const page of this.pages) {
      const sig = `${page.mtimeMs}:${page.size}`;
      const held = this.versions.get(page.key);
      if (!held) this.versions.set(page.key, { sig, version: 1 });
      else if (held.sig !== sig)
        this.versions.set(page.key, { sig, version: held.version + 1 });
    }
    const read = readLayout(this.layoutFile);
    if (
      read.text !== this.layoutRead.text ||
      read.status !== this.layoutRead.status
    )
      this.layoutRead = read;
    if (layoutWritable(this.layoutRead.status) && this.unsaved.size) {
      if (this.heldFor === "unreadable") {
        try {
          withLayoutLock(
            this.layoutFile,
            () => this.#write(new Map()),
            this.lockOptions,
          );
        } catch {
          // Still not writable: kept, and tried again on the next scan.
        }
      } else this.#drop();
    }
    const signature = JSON.stringify(this.state());
    const changed = signature !== this.signature;
    this.signature = signature;
    return changed;
  }

  get layout() {
    return this.layoutRead.layout;
  }

  /** The layout's entries and every page found, in canvas order. */
  ordered() {
    const byKey = new Map(this.pages.map((page) => [page.key, page]));
    const entries = this.layout.pages;
    const listed = new Set(entries.map((entry) => entry.key));
    const out = entries.map((entry) => ({
      entry,
      page: byKey.get(entry.key) ?? null,
    }));
    for (const page of this.pages)
      if (!listed.has(page.key)) out.push({ entry: null, page });
    return out;
  }

  warnings() {
    const warnings = [];
    if (this.layoutRead.warning) warnings.push(this.layoutRead.warning);
    if (this.truncated)
      warnings.push(
        "This folder has more files than the canvas reads; only the first 5,000 are shown.",
      );
    return warnings;
  }

  /** What the viewer is sent: the canvas's title, its pages and what was
   *  skipped. */
  state() {
    const pages = [];
    for (const { entry, page } of this.ordered()) {
      if (!page) continue;
      const placement =
        this.unsaved.get(page.key) ??
        entry?.placement ??
        (page.live ? page.placement : null) ??
        null;
      // A live page is the app's dev server, named on the command line:
      // framed as it is, never asked (and never matched by URL to what a
      // `.url` file's site said).
      const frame = page.live
        ? { frame: "allowed" }
        : page.url
          ? this.frames.get(page.url)
          : undefined;
      pages.push({
        key: page.key,
        kind: page.kind,
        title: entry?.title ?? page.title,
        viewport:
          entry?.viewport ??
          page.viewport ??
          (page.kind === "link"
            ? frame?.frame === "allowed"
              ? { width: 1280, height: 800 }
              : { width: 640, height: 400 }
            : null),
        placement,
        updatedAt: page.mtimeMs ? new Date(page.mtimeMs).toISOString() : null,
        version: this.versions.get(page.key)?.version ?? 1,
        ...(page.url ? { url: page.url } : {}),
        ...(page.live ? { live: true } : {}),
        // A URL page: `checking` until its site has been asked.
        ...(page.kind === "link"
          ? {
              frame: frame?.frame ?? "checking",
              ...(frame?.reason ? { frameReason: frame.reason } : {}),
            }
          : {}),
      });
    }
    return {
      title:
        this.titleOverride ??
        this.layout.title ??
        defaultTitle(this.roots, this.urls),
      roots: [
        ...this.roots.map((root) => displayPath(root.path, this.cwd)),
        ...this.urls,
      ],
      layoutFile: displayPath(this.layoutFile, this.cwd),
      pages,
      skipped: this.skipped,
      warnings: this.warnings(),
    };
  }

  /** The page under `key`, as found. */
  page(key) {
    return this.pages.find((page) => page.key === key) ?? null;
  }

  /**
   * Records a page's move and the pages it carried (`PlanCanvasMove`), and
   * saves the layout. Returns `{ saved, heldFor? }`: `saved` is false when
   * `canvas.json` is of a version this tool does not write, or cannot be
   * read, where the move is kept in memory (see `unsaved`) and `heldFor`
   * says which.
   *
   * The file is read again first, with no await before the write, and both
   * happen holding `canvas.json.lock` (`withLayoutLock`), so a move saved
   * meanwhile by another process on the same folder (a viewer, an agent's
   * tool), or an edit to the file, is kept rather than overwritten.
   */
  move(key, placement, carried = []) {
    const moves = new Map([
      [key, placement],
      ...carried.map((each) => [each.id, each.placement]),
    ]);
    return withLayoutLock(
      this.layoutFile,
      () => this.#move(moves),
      this.lockOptions,
    );
  }

  #move(moves) {
    this.layoutRead = readLayout(this.layoutFile);
    const status = this.layoutRead.status;
    if (!layoutWritable(status)) {
      // Moves held for an older reason are now held for this one.
      for (const [id, at] of moves) this.unsaved.set(id, at);
      this.heldFor = status;
      this.signature = JSON.stringify(this.state());
      return { saved: false, heldFor: status };
    }
    if (this.unsaved.size && this.heldFor !== "unreadable") this.#drop();
    this.#write(moves);
    return { saved: true };
  }

  /** The team link this canvas was shared to (`canvas.json`'s `share`),
   *  read from the file now, or null. */
  share() {
    return readLayout(this.layoutFile).layout.share ?? null;
  }

  /**
   * Records the team link in `canvas.json` (`{ canvas_id, share_url, org }`)
   * so sharing again updates it. As `move`, the file is read again first;
   * false, writing nothing, when it is of a newer version or cannot be read.
   */
  saveShare(share) {
    return withLayoutLock(
      this.layoutFile,
      () => {
        this.layoutRead = readLayout(this.layoutFile);
        if (!layoutWritable(this.layoutRead.status)) return false;
        if (this.unsaved.size && this.heldFor !== "unreadable") this.#drop();
        this.#write(new Map(), new Map(), { share });
        return true;
      },
      this.lockOptions,
    );
  }

  /**
   * Sets or removes pages' entries in `canvas.json`: `changes` maps a key to
   * `{ title?, viewport?, placement? }` (a field given as null is cleared,
   * one left out is kept) or to null, which removes the entry. A key with no
   * entry and no page found yet (a file of a kind this canvas does not show)
   * gets one at the end. Returns what `move` does.
   *
   * Like `move`, the file is read again first, with no await before the
   * write, so what a viewer saved meanwhile is kept.
   */
  updateEntries(changes) {
    return withLayoutLock(
      this.layoutFile,
      () => this.#update(changes),
      this.lockOptions,
    );
  }

  #update(changes) {
    this.layoutRead = readLayout(this.layoutFile);
    const status = this.layoutRead.status;
    if (!layoutWritable(status)) return { saved: false, heldFor: status };
    if (this.unsaved.size && this.heldFor !== "unreadable") this.#drop();
    this.#write(new Map(), changes);
    return { saved: true };
  }

  /** Writes the layout with the held moves (if any), then `moves`, then
   *  `changes` (see `updateEntries`), in canvas order so the order holds,
   *  and forgets the held moves. `extra` sets top-level fields (`share`). */
  #write(moves, changes = new Map(), extra = {}) {
    const all = new Map([...this.unsaved, ...moves]);
    const pages = [];
    const listed = new Set();
    for (const { entry, page } of this.ordered()) {
      const key = entry?.key ?? page.key;
      listed.add(key);
      const change = changes.get(key);
      if (change === null) continue;
      const next = { ...(entry ?? { key }) };
      const at = all.get(key);
      if (at) next.placement = { x: Math.round(at.x), y: Math.round(at.y) };
      if (change) applyChange(next, change);
      pages.push(next);
    }
    for (const [key, change] of changes)
      if (change && !listed.has(key)) pages.push(applyChange({ key }, change));
    const layout = { ...this.layout, ...extra, version: 1, pages };
    saveLayout(this.layoutFile, layout, this.layoutRead.status);
    this.#drop();
    this.layoutRead = readLayout(this.layoutFile);
    this.signature = JSON.stringify(this.state());
  }

  #drop() {
    this.unsaved.clear();
    this.heldFor = null;
  }
}

/** `change`'s fields set on (or, given as null, cleared from) `entry`. */
function applyChange(entry, change) {
  const fields = {
    title: (value) =>
      typeof value === "string" && value.trim() ? value.trim() : undefined,
    viewport: cleanViewport,
    placement: cleanPlacement,
  };
  for (const [field, clean] of Object.entries(fields)) {
    if (!(field in change)) continue;
    const value = change[field] === null ? undefined : clean(change[field]);
    if (value === undefined) delete entry[field];
    else entry[field] = value;
  }
  return entry;
}
