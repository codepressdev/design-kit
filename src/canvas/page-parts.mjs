/**
 * Writes canvas pages in parts: the fonts, styles and images several pages
 * share are stored once, and each page as a short recipe and the text only
 * it has. `page-parts-reader.mjs` describes the files and joins them again.
 *
 *     const writer = createPagePartsWriter({ out });
 *     for (const page of pages) writer.add(page.path, page.html);
 *     const result = writer.finish();
 *     writer.close();
 *
 * Pages are taken one at a time and never held together: `add` cuts a page
 * into pieces, keeps each distinct piece once in a scratch folder with the
 * page's remaining text, and forgets the page. `finish` then knows which
 * pages have each piece, writes the shared files and the pages, and reads
 * each page back to check that it is, byte for byte, the one given.
 *
 * Only Node built-ins are used. The same pages, added in the same order,
 * give the same files.
 */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  MAX_PAGE_PARTS,
  MAX_RECIPE_BYTES,
  PAGE_PARTS_VERSION,
  pageSlices,
  parseStoredPage,
  partPath,
  storedPagePath,
} from "./page-parts-reader.mjs";

/** The shortest run of font rules or data: URL that is cut out of a page. */
export const MIN_PIECE_BYTES = 16 * 1024;

/** How many bytes of shared files `finish` keeps in memory for its check. */
const CHECK_CACHE_BYTES = 64 * 1024 * 1024;

const FONT_FACE = "@font-face";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isSpace = (code) => code === 32 || (code >= 9 && code <= 13);

/** Where the run of `@font-face` rules starting at `from` ends. */
function fontRunEnd(text, from) {
  let end = from;
  let at = from;
  while (text.startsWith(FONT_FACE, at)) {
    at += FONT_FACE.length;
    while (isSpace(text.charCodeAt(at))) at += 1;
    if (text[at] !== "{") break;
    const close = text.indexOf("}", at);
    if (close === -1) break;
    at = close + 1;
    while (isSpace(text.charCodeAt(at))) at += 1;
    end = at;
  }
  return end;
}

/**
 * The pieces of a page other pages may share, as `[start, end]` byte
 * offsets in order: runs of `@font-face` rules and `data:` URLs, each of
 * `MIN_PIECE_BYTES` or more. Where a page is cut never affects what it is
 * joined back to, only how much is shared.
 */
export function cutPage(bytes) {
  // One character a byte, so an index in the text is one in the bytes.
  const text = bytes.toString("latin1");
  const cuts = [];
  const dataUrls = (from, to) => {
    const stop = /["'()<>\s]/g;
    let at = text.indexOf("data:", from);
    while (at !== -1 && at < to) {
      stop.lastIndex = at;
      const end = Math.min(stop.exec(text)?.index ?? to, to);
      if (end - at >= MIN_PIECE_BYTES) cuts.push([at, end]);
      at = text.indexOf("data:", Math.max(end, at + 5));
    }
  };
  let done = 0;
  let at = text.indexOf(FONT_FACE);
  while (at !== -1) {
    const end = fontRunEnd(text, at);
    if (end - at >= MIN_PIECE_BYTES) {
      dataUrls(done, at);
      cuts.push([at, end]);
      done = end;
    }
    at = text.indexOf(FONT_FACE, Math.max(end, at + FONT_FACE.length));
  }
  dataUrls(done, text.length);
  return cuts;
}

/** `bytes` as one gzip stream with no system or time in it. The bytes still
 * depend on the zlib that Node.js was built with; what they hold does not. */
function gzip(bytes) {
  const out = gzipSync(bytes);
  out[9] = 255; // the header's "made on" byte: unknown
  return out;
}

/**
 * Which shared file each piece goes in. `pages` hold their pieces' keys in
 * order. Pieces that are on exactly the same pages share a file; a page on
 * more than `MAX_PAGE_PARTS` of them uses those that save it the most, and a
 * file that leaves with one page or none is no file. Returns the files,
 * each `{ pieces }` in the order the first of its pages has them, and each
 * page's files.
 */
function groupPieces(pages, sizeOf) {
  const users = new Map();
  pages.forEach((page, n) => {
    for (const key of page.keys) {
      if (!users.has(key)) users.set(key, []);
      users.get(key).push(n);
    }
  });
  const bySet = new Map();
  for (const [key, on] of users) {
    if (on.length < 2) continue;
    const set = on.join(",");
    if (!bySet.has(set)) bySet.set(set, { pieces: [], on, bytes: 0 });
    const group = bySet.get(set);
    group.pieces.push(key);
    group.bytes += sizeOf(key);
  }
  // A piece some pages repeat and others have once is in two groups that may
  // hold the same bytes, which one file cannot give a page twice: the first
  // stays.
  const contents = new Set();
  let groups = [...bySet.values()].filter((group) => {
    const content = group.pieces.map((key) => key.slice(0, 64)).join();
    return !contents.has(content) && contents.add(content);
  });
  for (;;) {
    const chosen = pages.map(() => []);
    for (const group of groups) for (const n of group.on) chosen[n].push(group);
    const count = new Map(groups.map((group) => [group, 0]));
    chosen.forEach((list, n) => {
      // The sort is stable: of two that save as much, the earlier stays.
      if (list.length > MAX_PAGE_PARTS)
        chosen[n] = list
          .toSorted((a, b) => b.bytes - a.bytes)
          .slice(0, MAX_PAGE_PARTS);
      for (const group of chosen[n]) count.set(group, count.get(group) + 1);
    });
    const kept = groups.filter((group) => count.get(group) > 1);
    if (kept.length === groups.length) return { groups, chosen };
    // A page that loses one may now have room for another.
    groups = kept;
  }
}

/**
 * Of a page's pieces in one shared file, those it can read going only
 * forward, saving the most bytes: `entries` are `{ offset, length }` in the
 * page's order. Returns the set of those chosen.
 */
function forwardOnly(entries) {
  let inOrder = true;
  for (let i = 1; i < entries.length && inOrder; i += 1)
    inOrder = entries[i].offset > entries[i - 1].offset;
  if (inOrder) return new Set(entries);
  const best = [];
  let last = -1;
  entries.forEach((entry, i) => {
    let saved = entry.length;
    let before = -1;
    for (let j = 0; j < i; j += 1)
      if (
        entries[j].offset < entry.offset &&
        best[j].saved + entry.length > saved
      ) {
        saved = best[j].saved + entry.length;
        before = j;
      }
    best.push({ saved, before });
    if (last === -1 || saved > best[last].saved) last = i;
  });
  const chosen = new Set();
  for (let i = last; i !== -1; i = best[i].before) chosen.add(entries[i]);
  return chosen;
}

/** Whether the page file `stored` joins to the page whose hash is `sha`. */
function rejoins(stored, sha, partBytes) {
  try {
    const page = parseStoredPage(gunzipSync(stored));
    const hash = createHash("sha256");
    for (const slice of pageSlices(page, page.parts.map(partBytes)))
      hash.update(slice);
    return hash.digest("hex") === sha;
  } catch {
    return false;
  }
}

/** Removes the shared files an earlier build left in `out`, and nothing
 *  else: a `parts` folder of someone's own stays. */
export function removeParts(out) {
  const folder = nodePath.join(out, "parts");
  let names;
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names)
    if (/^[0-9a-f]{64}\.bin$/.test(name))
      rmSync(nodePath.join(folder, name), { force: true });
  try {
    rmdirSync(folder);
  } catch {
    // It holds something else.
  }
}

/**
 * Writes pages into the folder `out` in parts. `scratch` is where pieces
 * wait until `finish` (default: the system's temporary folder); it takes
 * about the size of the pages with what they share counted once.
 * `verify(stored, sha256, partBytes)` is the check that a page joins again;
 * tests replace it.
 */
export function createPagePartsWriter({
  out,
  scratch = tmpdir(),
  verify = rejoins,
}) {
  mkdirSync(scratch, { recursive: true });
  const temp = mkdtempSync(nodePath.join(scratch, "design-kit-parts-"));
  const pages = [];
  const paths = new Set();
  /** Each distinct piece's length, by its hash. */
  const lengths = new Map();
  const ownFile = (n) => nodePath.join(temp, `page-${n}`);
  const pieceFile = (hash) => nodePath.join(temp, `piece-${hash}`);
  // A piece a page repeats is a piece of its own each time ("<hash> 2"), so
  // a shared file can hold both and still be read forward once.
  const hashOf = (key) => key.slice(0, 64);
  const sizeOf = (key) => lengths.get(hashOf(key));

  const write = (path, bytes) => {
    const file = nodePath.join(out, ...path.split("/"));
    mkdirSync(nodePath.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };

  return {
    /** Takes one page: its path in the canvas and its HTML. */
    add(path, html) {
      if (paths.has(path)) throw new Error(`${path} was added twice`);
      const bytes = Buffer.isBuffer(html) ? html : Buffer.from(html, "utf8");
      const keys = [];
      const texts = [];
      const seen = new Map();
      const own = [];
      let at = 0;
      for (const [start, end] of cutPage(bytes)) {
        const piece = bytes.subarray(start, end);
        const hash = sha256(piece);
        if (!lengths.has(hash)) {
          writeFileSync(pieceFile(hash), piece);
          lengths.set(hash, piece.length);
        }
        const nth = (seen.get(hash) ?? 0) + 1;
        seen.set(hash, nth);
        keys.push(nth === 1 ? hash : `${hash} ${nth}`);
        texts.push(start - at);
        own.push(bytes.subarray(at, start));
        at = end;
      }
      texts.push(bytes.length - at);
      own.push(bytes.subarray(at));
      writeFileSync(ownFile(pages.length), Buffer.concat(own));
      paths.add(path);
      pages.push({ path, keys, texts, size: bytes.length, sha: sha256(bytes) });
    },

    /**
     * Writes `parts/<sha256>.bin` and `<path>.bin` for every page added.
     * Returns `{ partFiles, pageParts, whole }`: the shared files' names;
     * path → that page's parts, as positions in `partFiles`; and the paths
     * of pages stored whole because they did not join again exactly.
     */
    finish() {
      const { groups, chosen } = groupPieces(pages, sizeOf);
      const place = new Map();
      const decoded = new Map();
      let decodedBytes = 0;
      const partBytes = (name) => {
        const known = decoded.get(name);
        decoded.delete(name);
        const bytes =
          known ?? gunzipSync(readFileSync(nodePath.join(out, partPath(name))));
        if (!known) decodedBytes += bytes.length;
        decoded.set(name, bytes);
        for (const [oldest, old] of decoded) {
          if (decodedBytes <= CHECK_CACHE_BYTES || oldest === name) break;
          decoded.delete(oldest);
          decodedBytes -= old.length;
        }
        return bytes;
      };
      for (const group of groups) {
        let offset = 0;
        const pieces = group.pieces.map((key) => {
          place.set(key, { group, offset, length: sizeOf(key) });
          offset += sizeOf(key);
          return readFileSync(pieceFile(hashOf(key)));
        });
        const bytes = Buffer.concat(pieces);
        group.name = sha256(bytes);
        write(partPath(group.name), gzip(bytes));
      }

      const used = new Set();
      const whole = [];
      const partsOf = new Map();
      pages.forEach((page, n) => {
        const texts = readFileSync(ownFile(n));
        const entries = page.keys.map((key) => {
          const at = place.get(key);
          return at && chosen[n].includes(at.group) ? { ...at } : null;
        });
        const taken = new Set();
        for (const group of chosen[n])
          for (const entry of forwardOnly(
            entries.filter((each) => each?.group === group),
          ))
            taken.add(entry);

        /** The page file, `shared` saying which pieces come from parts. */
        const encode = (shared) => {
          const parts = [];
          const segments = [];
          const own = [];
          const addOwn = (bytes) => {
            if (!bytes.length) return;
            own.push(bytes);
            if (typeof segments.at(-1) === "number")
              segments[segments.length - 1] += bytes.length;
            else segments.push(bytes.length);
          };
          let at = 0;
          page.texts.forEach((length, i) => {
            addOwn(texts.subarray(at, at + length));
            at += length;
            if (i === page.keys.length) return;
            const entry = entries[i];
            if (!shared.has(entry)) {
              addOwn(readFileSync(pieceFile(hashOf(page.keys[i]))));
              return;
            }
            let part = parts.indexOf(entry.group.name);
            if (part === -1) part = parts.push(entry.group.name) - 1;
            const last = segments.at(-1);
            if (
              Array.isArray(last) &&
              last[0] === part &&
              last[1] + last[2] === entry.offset
            )
              last[2] += entry.length;
            else segments.push([part, entry.offset, entry.length]);
          });
          const recipe = JSON.stringify({
            v: PAGE_PARTS_VERSION,
            size: page.size,
            parts,
            segments,
          });
          return {
            parts,
            fits: recipe.length <= MAX_RECIPE_BYTES,
            bytes: gzip(Buffer.concat([Buffer.from(`${recipe}\n`), ...own])),
          };
        };

        let stored = encode(taken);
        if (!stored.fits || !verify(stored.bytes, page.sha, partBytes)) {
          stored = encode(new Set());
          if (!rejoins(stored.bytes, page.sha, partBytes))
            throw new Error(`${page.path} could not be stored`);
          whole.push(page.path);
        }
        write(storedPagePath(page.path), stored.bytes);
        for (const name of stored.parts) used.add(name);
        partsOf.set(page.path, stored.parts);
      });

      const partFiles = [];
      for (const { name } of groups) {
        if (used.has(name)) partFiles.push(name);
        else rmSync(nodePath.join(out, partPath(name)), { force: true });
      }
      const position = new Map(partFiles.map((name, n) => [name, n]));
      return {
        partFiles,
        pageParts: new Map(
          [...partsOf].map(([path, names]) => [
            path,
            names.map((name) => position.get(name)),
          ]),
        ),
        whole,
      };
    },

    /** Removes the scratch folder. Call it whether or not `finish` ran. */
    close() {
      rmSync(temp, { recursive: true, force: true });
    },
  };
}

/**
 * `index` (a `canvas-index.json`) saying where its pages' parts are: `result`
 * is what `finish` returned. The index given is not changed.
 */
export function indexWithParts(index, { partFiles, pageParts }) {
  const withParts = (item) => {
    const parts = {};
    for (const [width, files] of Object.entries(item.files))
      for (const [theme, path] of Object.entries(files))
        if (pageParts.has(path))
          (parts[width] ??= {})[theme] = pageParts.get(path);
    return { ...item, parts };
  };
  return {
    ...index,
    part_files: partFiles,
    screens: index.screens.map(withParts),
    components: index.components.map(withParts),
  };
}
