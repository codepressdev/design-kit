/**
 * Reads canvas pages stored in parts, in a browser or in Node: this file
 * imports nothing and fetches nothing itself.
 *
 * A canvas folder in this form holds, beside `canvas-index.json`:
 *
 *     <page path>.bin     one page: its recipe (a line of JSON), then the
 *                         bytes only it has
 *     parts/<sha256>.bin  bytes several pages share
 *
 * Every `.bin` file is one gzip stream. A host may serve it as it is, or
 * with `Content-Encoding: gzip`, in which case the browser has already
 * decompressed it; both are read here. Files are read whole: nothing needs
 * `Range` requests.
 *
 * `createPageReader({ fetchPart })` is what a viewer holds: it opens pages,
 * fetches each shared part once and keeps the parts, up to a byte limit.
 * The rest are the steps it is made of. `page-parts.mjs` writes the form.
 */

/** The recipe version this reads and writes. */
export const PAGE_PARTS_VERSION = 1;
/** The most shared parts one page may use. */
export const MAX_PAGE_PARTS = 5;
/** The longest a recipe's line may be, in bytes. */
export const MAX_RECIPE_BYTES = 256 * 1024;
/** How many bytes of (decompressed) parts a reader keeps by default. */
export const DEFAULT_PART_CACHE_BYTES = 128 * 1024 * 1024;

const PART_NAME = /^[0-9a-f]{64}$/;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Why a stored page could not be opened. `code`:
 * - `fetch_failed`: a file is missing or could not be downloaded
 * - `damaged`: a file is not what the format says
 * - `unsupported_version`: written by a newer version than this reads
 * - `unsupported_browser`: the browser has no `DecompressionStream`
 *
 * `part` is the shared part that failed (its SHA-256 name), or undefined
 * when it was the page's own file.
 */
export class PagePartsError extends Error {
  constructor(code, message, { part, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "PagePartsError";
    this.code = code;
    this.part = part;
  }
}

/** Where a page is stored: `screens/home@390.html.bin`. */
export const storedPagePath = (path) => `${path}.bin`;
/** Where a shared part is stored: `parts/<sha256>.bin`. */
export const partPath = (name) => `parts/${name}.bin`;
/** The same for a person to read; an error's `part` is the whole name. */
const shortPath = (name) => `parts/${name.slice(0, 12)}….bin`;

/** The part a URL or path is of (a signed link too), or null. */
export function partNameFromUrl(url) {
  return (
    /(?:^|\/)parts\/([0-9a-f]{64})\.bin(?:[?#]|$)/.exec(String(url))?.[1] ??
    null
  );
}

/**
 * The names of the shared parts a page needs, from `canvas-index.json`:
 * `item` is one of its `screens` or `components`. Null when the index is of
 * complete pages, so `<page path>` is the HTML itself. An empty list when
 * the page shares nothing or the index does not say; the page still opens.
 */
export function pagePartNames(index, item, width, theme) {
  if (!Array.isArray(index?.part_files)) return null;
  const at = item?.parts?.[String(width)]?.[theme];
  if (!Array.isArray(at)) return [];
  return at.map((n) => index.part_files[n]).filter((name) => name);
}

/** Whether this browser can open gzip files itself. */
export const canDecompress = () =>
  typeof globalThis.DecompressionStream === "function";

/** A stored file's bytes, decompressed unless the browser already did. */
export async function decompressStored(bytes) {
  const given = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (given[0] !== 0x1f || given[1] !== 0x8b) return given;
  if (!canDecompress())
    throw new PagePartsError(
      "unsupported_browser",
      "This browser is too old to open these pages. Use Chrome or Edge 111, Safari 16.4, Firefox 115 or newer.",
    );
  const stream = new Blob([given])
    .stream()
    .pipeThrough(new globalThis.DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Splits a page file (decompressed) into `{ size, parts, segments, own }`,
 * `own` the page's own bytes, checking the recipe against the format.
 */
export function parseStoredPage(bytes) {
  const damaged = (what) =>
    new PagePartsError("damaged", `The page's file is damaged (${what}).`);
  const end = bytes.subarray(0, MAX_RECIPE_BYTES + 1).indexOf(10);
  if (end === -1) throw damaged("it has no recipe");
  let recipe;
  try {
    recipe = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
  } catch {
    throw damaged("its recipe is not JSON");
  }
  if (!recipe || typeof recipe !== "object")
    throw damaged("its recipe is not an object");
  if (recipe.v !== PAGE_PARTS_VERSION)
    throw new PagePartsError(
      "unsupported_version",
      `The page is stored in version ${String(recipe.v)} of the format; this viewer reads version ${PAGE_PARTS_VERSION}.`,
    );
  const { size, parts, segments } = recipe;
  if (
    !isCount(size) ||
    !Array.isArray(parts) ||
    parts.length > MAX_PAGE_PARTS ||
    !parts.every((name) => typeof name === "string" && PART_NAME.test(name)) ||
    new Set(parts).size !== parts.length ||
    !Array.isArray(segments)
  )
    throw damaged("its recipe is not valid");
  const own = bytes.subarray(end + 1);
  const read = parts.map(() => 0);
  let total = 0;
  let ownTotal = 0;
  for (const segment of segments) {
    if (Array.isArray(segment)) {
      const [part, offset, length] = segment;
      // A part's slices only move forward.
      if (
        segment.length !== 3 ||
        !isCount(part) ||
        part >= parts.length ||
        !isCount(offset) ||
        !isCount(length) ||
        offset < read[part]
      )
        throw damaged("its recipe has an invalid slice");
      read[part] = offset + length;
      total += length;
    } else {
      if (!isCount(segment)) throw damaged("its recipe has an invalid length");
      total += segment;
      ownTotal += segment;
    }
  }
  if (total !== size || ownTotal !== own.length)
    throw damaged("its lengths do not add up");
  return { size, parts, segments, own };
}

/**
 * The page's bytes, in order, as views of its own bytes and its parts'.
 * `parts` are the decompressed parts, in the order of `page.parts`. Throws
 * before the first one when a part is missing or too short.
 */
export function pageSlices(page, parts) {
  const slices = [];
  let at = 0;
  for (const segment of page.segments) {
    if (!Array.isArray(segment)) {
      slices.push(page.own.subarray(at, at + segment));
      at += segment;
      continue;
    }
    const [index, offset, length] = segment;
    const part = parts[index];
    if (!part || offset + length > part.length)
      throw new PagePartsError(
        "damaged",
        `A file this page needs is damaged (${shortPath(page.parts[index])}).`,
        { part: page.parts[index] },
      );
    slices.push(part.subarray(offset, offset + length));
  }
  return slices;
}

/** The complete page's bytes. */
export function joinStoredPage(page, parts) {
  const slices = pageSlices(page, parts);
  const out = new Uint8Array(page.size);
  let at = 0;
  for (const slice of slices) {
    out.set(slice, at);
    at += slice.length;
  }
  return out;
}

/** The first 32 bits of the fractional part of `value`. */
const fraction = (value) => ((value % 1) * 0x100000000) | 0;
let sha256Tables;

/** SHA-256 in plain JavaScript, for pages the browser gives no `subtle`. */
export function sha256InScript(bytes) {
  if (!sha256Tables) {
    const primes = [];
    for (let n = 2; primes.length < 64; n += 1)
      if (primes.every((prime) => n % prime)) primes.push(n);
    sha256Tables = {
      start: primes.slice(0, 8).map((prime) => fraction(Math.sqrt(prime))),
      k: Int32Array.from(primes, (prime) => fraction(Math.cbrt(prime))),
    };
  }
  const { start, k } = sha256Tables;
  const state = Int32Array.from(start);
  const w = new Int32Array(64);
  const run = (view, blocks) => {
    for (let block = 0; block < blocks; block += 1) {
      for (let i = 0; i < 16; i += 1) w[i] = view.getInt32(block * 64 + i * 4);
      for (let i = 16; i < 64; i += 1) {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 =
          ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 =
          ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let i = 0; i < 64; i += 1) {
        const s1 =
          ((e >>> 6) | (e << 26)) ^
          ((e >>> 11) | (e << 21)) ^
          ((e >>> 25) | (e << 7));
        const t1 = (h + s1 + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0;
        const s0 =
          ((a >>> 2) | (a << 30)) ^
          ((a >>> 13) | (a << 19)) ^
          ((a >>> 22) | (a << 10));
        const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, h].forEach((n, i) => {
        state[i] += n;
      });
    }
  };
  const blocks = bytes.length >>> 6;
  run(new DataView(bytes.buffer, bytes.byteOffset, blocks * 64), blocks);
  // The bytes left over, a 1 bit, zeros, and the length in bits.
  const left = bytes.subarray(blocks * 64);
  const tail = new Uint8Array(left.length < 56 ? 64 : 128);
  tail.set(left);
  tail[left.length] = 0x80;
  const end = new DataView(tail.buffer);
  end.setUint32(tail.length - 8, Math.floor(bytes.length / 0x20000000));
  end.setUint32(tail.length - 4, (bytes.length * 8) % 0x100000000);
  run(end, tail.length / 64);
  return Array.from(state, (n) => (n >>> 0).toString(16).padStart(8, "0")).join(
    "",
  );
}

/** A file's SHA-256, in hex. A browser has `crypto.subtle` only on https and
 *  localhost; elsewhere the script does it. */
async function sha256(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256InScript(bytes);
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("");
}

/** What a caller's fetch gave, as bytes. */
async function bytesOf(answer, arrived) {
  if (answer instanceof Uint8Array || answer instanceof ArrayBuffer)
    return answer;
  if (answer && typeof answer.arrayBuffer === "function") {
    if (answer.ok === false) throw new Error(`HTTP ${answer.status}`);
    const body = answer.body?.getReader?.();
    if (!body) return answer.arrayBuffer();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      arrived();
      chunks.push(value);
      size += value.length;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return bytes;
  }
  throw new Error("nothing was downloaded");
}

/** How long a download may go without receiving anything before it is given up. */
export const DOWNLOAD_STALL_MS = 20_000;

/**
 * The bytes `start(signal)` downloads. Given up, and its signal aborted, once
 * nothing has arrived for `stallMs`: a limit on silence and not on the whole
 * download, so a large file on a slow connection that keeps arriving is never
 * cut off.
 */
export async function downloadBytes(
  start,
  { stallMs = DOWNLOAD_STALL_MS } = {},
) {
  const abort = new AbortController();
  let timer;
  let giveUp;
  const stalled = new Promise((_, reject) => {
    giveUp = () => {
      reject(new Error(`nothing arrived for ${Math.round(stallMs / 1000)} s`));
      abort.abort();
    };
  });
  stalled.catch(() => {});
  const arrived = () => {
    if (abort.signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(giveUp, stallMs);
  };
  arrived();
  try {
    const answer = await Promise.race([start(abort.signal), stalled]);
    arrived();
    return await Promise.race([bytesOf(answer, arrived), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Opens stored pages, fetching each shared part once.
 *
 * `fetchPart(name)` downloads `parts/<name>.bin` however the caller likes
 * (beside the page, or by a signed link) and resolves a `Response`, an
 * `ArrayBuffer` or a `Uint8Array`. While a part is being fetched, every page
 * that needs it waits for that one fetch; a fetch that failed, or gave bytes
 * that are not what the part's name says, is not kept, so opening the page
 * again tries again.
 *
 * A download that stops arriving fails as one that broke does, so the pages
 * waiting for a shared part are let go (`downloadBytes`). A caller that passes
 * `partSource(name)`, where the part comes from now (its link, or anything that
 * changes when it is worth another try), has it not asked for again from there:
 * the next pages that need it fail at once, not after a wait each.
 *
 * Parts are kept decompressed, up to `maxBytes` in total, the least recently
 * used dropped first (a part larger than the limit is not kept).
 */
export function createPageReader({
  fetchPart,
  partSource,
  maxBytes = DEFAULT_PART_CACHE_BYTES,
}) {
  /** name → bytes, the least recently used first. */
  const held = new Map();
  const flights = new Map();
  /** name → the source its download stopped arriving from. */
  const stalled = new Map();
  let heldBytes = 0;
  let clears = 0;

  const keep = (name, bytes) => {
    if (bytes.length > maxBytes) return;
    held.set(name, bytes);
    heldBytes += bytes.length;
    for (const [oldest, old] of held) {
      if (heldBytes <= maxBytes) break;
      held.delete(oldest);
      heldBytes -= old.length;
    }
  };

  const readPart = async (name) => {
    let answer;
    try {
      const source = partSource?.(name);
      if (partSource && stalled.has(name) && stalled.get(name) === source)
        throw new Error("its download stopped arriving");
      answer = await downloadBytes((signal) => {
        // Aborted only when it is given up.
        signal.addEventListener("abort", () => stalled.set(name, source));
        return fetchPart(name, signal);
      });
    } catch (cause) {
      throw new PagePartsError(
        "fetch_failed",
        `A file this page needs could not be loaded: ${cause?.message ?? cause} (${shortPath(name)}).`,
        { part: name, cause },
      );
    }
    const damaged = (cause) =>
      new PagePartsError(
        "damaged",
        `A file this page needs is damaged (${shortPath(name)}).`,
        { part: name, cause },
      );
    let bytes;
    try {
      bytes = await decompressStored(answer);
    } catch (cause) {
      if (!(cause instanceof PagePartsError)) throw damaged(cause);
      cause.part = name;
      throw cause;
    }
    // Its name says what it holds. A host can answer 200 with something else
    // (a sign-in page, say), which must not end up inside a page.
    if ((await sha256(bytes)) !== name) throw damaged();
    return bytes;
  };

  const part = (name) => {
    const known = held.get(name);
    if (known) {
      held.delete(name);
      held.set(name, known);
      return Promise.resolve(known);
    }
    const flying = flights.get(name);
    if (flying) return flying;
    const since = clears;
    const flight = readPart(name).then(
      (bytes) => {
        if (flights.get(name) === flight) flights.delete(name);
        if (since === clears) keep(name, bytes);
        return bytes;
      },
      (error) => {
        if (flights.get(name) === flight) flights.delete(name);
        throw error;
      },
    );
    flights.set(name, flight);
    return flight;
  };

  const openBytes = async ({ fetchPage, parts = [], beforeJoin }) => {
    // The parts the index named are fetched with the page, not after it. This
    // open holds on to them, so one too large to keep is not fetched twice. One
    // that fails before the page is here is asked for again below.
    const early = new Map();
    for (const name of new Set(parts)) {
      const fetched = part(name);
      early.set(name, fetched);
      fetched.catch(() => early.delete(name));
    }
    let answer;
    try {
      answer = await downloadBytes(fetchPage);
    } catch (cause) {
      throw new PagePartsError(
        "fetch_failed",
        `The page could not be loaded: ${cause?.message ?? cause}.`,
        { cause },
      );
    }
    let stored;
    try {
      stored = await decompressStored(answer);
    } catch (cause) {
      if (cause instanceof PagePartsError) throw cause;
      throw new PagePartsError("damaged", "The page's file is damaged.", {
        cause,
      });
    }
    const page = parseStoredPage(stored);
    // The recipe decides, so an index older than the page still opens it.
    const found = await Promise.all(
      page.parts.map((name) => early.get(name) ?? part(name)),
    );
    await beforeJoin?.();
    return joinStoredPage(page, found);
  };

  return {
    /**
     * The page's complete HTML. `fetchPage()` downloads its `.bin` file, as
     * `fetchPart` does a part's; `parts` are the names the index lists for
     * it (`pagePartNames`), fetched at the same time. `beforeJoin()` is
     * waited for once every file is here and checked, before the page is
     * joined: pages that share a file are all ready at once, and a viewer
     * can take them one at a time. Rejects with a `PagePartsError`, or with
     * what `beforeJoin` threw; never resolves a page with something missing.
     */
    async open(page) {
      return new TextDecoder().decode(await openBytes(page));
    },
    /** The same page as bytes. */
    openBytes,
    /** Forgets every part kept. */
    clear() {
      clears += 1;
      held.clear();
      flights.clear();
      heldBytes = 0;
    },
    /** How many bytes of parts are kept now. */
    get cachedBytes() {
      return heldBytes;
    },
  };
}
