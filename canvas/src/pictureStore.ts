/**
 * #33478: the page picture files a canvas holds. A file is read when a page
 * near the view leases it, a few at a time, nearest the view first, and the
 * read is aborted when nothing leases it any more. Files nobody leases stay
 * in a least-recently-used cache with a byte limit, so panning back draws at
 * once. A tile's object URL lives only while something draws it: each one
 * pins its decoded picture in the web process.
 *
 * Framework-free, so `node --test` can assert it.
 */
import {
  PAGE_PICTURE_MAX_BYTES,
  parsePagePicture,
  pictureFitsLayout,
  type PagePicture,
} from "./pagePicture.ts";
import {
  pictureFontsMatch,
  pictureLayout,
  pictureRefused,
  refusePicture,
} from "./pictureFonts.ts";
import {
  isLargePicture,
  pictureHeaderFits,
  type PlanPagePicture,
  type PlanPictureSize,
} from "./pictureModel.ts";

/** How many bytes of files a canvas keeps. A leased file always stays, even
 *  one larger than this, and goes when it is let go. */
export const PLAN_PICTURE_CACHE_BYTES = 24 * 1024 * 1024;

/** How many files are read at once, and how many of those may be of the
 *  largest size, which can be `PAGE_PICTURE_MAX_BYTES` each. */
export const PLAN_PICTURE_LOADS = 4;
export const PLAN_PICTURE_LARGE_LOADS = 1;

/** How long one read may take before its page is drawn without a picture. */
export const PLAN_PICTURE_LOAD_MS = 15_000;

/** A page's claim on a file. */
export interface PictureLease {
  /** Tile `index`'s object URL, which the caller gives back with
   *  `releaseTile`. Only once `onFile` was called. */
  tile(index: number): string;
  releaseTile(index: number): void;
  /** Lets the file and its tiles go. Nothing is called after it. */
  release(): void;
}

export interface PictureRequest {
  picture: PlanPagePicture;
  size: PlanPictureSize;
  /** Read when a slot frees: the lowest goes first. */
  rank: () => number;
  /** The file is here, at once when the store holds it. */
  onFile: (file: PagePicture) => void;
  /** It could not be read, is not this picture, or shows text this device
   *  draws in another font. */
  onFail: () => void;
}

export interface PictureStore {
  lease(request: PictureRequest): PictureLease;
  /** Aborts every read and lets every file and object URL go. */
  dispose(): void;
  /** What it holds now. */
  readonly stats: {
    files: number;
    bytes: number;
    tiles: number;
    loading: number;
    queued: number;
  };
}

interface Claim {
  request: PictureRequest;
  tiles: Set<number>;
}

interface Entry {
  key: string;
  /** What reads it; null once read. A file in the cache outlives the page it
   *  was read for, and the request leads back to that page and its HTML. */
  request: PictureRequest | null;
  claims: Set<Claim>;
  state: "queued" | "loading" | "ready" | "gone";
  file: PagePicture | null;
  bytes: number;
  urls: Map<number, { url: string; users: number }>;
  /** Stops the read and frees its slot. */
  stop: (() => void) | null;
}

/** The same picture whatever its URL: a signed one changes. */
const keyOf = ({ picture, size }: PictureRequest) =>
  [picture.contentSha, size.scale, size.scheme, size.width, size.height].join(
    ":",
  );

export function createPictureStore({
  maxBytes = PLAN_PICTURE_CACHE_BYTES,
  loads = PLAN_PICTURE_LOADS,
  largeLoads = PLAN_PICTURE_LARGE_LOADS,
  loadMs = PLAN_PICTURE_LOAD_MS,
  fontsMatch = pictureFontsMatch,
  createUrl = (webp: Uint8Array) =>
    URL.createObjectURL(
      new Blob([webp as Uint8Array<ArrayBuffer>], { type: "image/webp" }),
    ),
  revokeUrl = (url: string) => URL.revokeObjectURL(url),
}: {
  maxBytes?: number;
  loads?: number;
  largeLoads?: number;
  loadMs?: number;
  fontsMatch?: (fonts: PagePicture["header"]["fonts"]) => boolean;
  createUrl?: (webp: Uint8Array) => string;
  revokeUrl?: (url: string) => void;
} = {}): PictureStore {
  // Least recently leased first.
  const entries = new Map<string, Entry>();
  let bytes = 0;
  let scheduled = false;

  const isLarge = (entry: Entry) =>
    entry.request !== null && isLargePicture(entry.request.size);

  const drop = (entry: Entry) => {
    if (entry.state === "gone") return;
    entry.state = "gone";
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    bytes -= entry.bytes;
    entry.bytes = 0;
    entry.file = null;
    for (const { url } of entry.urls.values()) revokeUrl(url);
    entry.urls.clear();
    entry.stop?.();
  };

  const trim = () => {
    for (const entry of [...entries.values()]) {
      if (bytes <= maxBytes) return;
      if (entry.state === "ready" && entry.claims.size === 0) drop(entry);
    }
  };

  const fail = (entry: Entry) => {
    const claims = [...entry.claims];
    drop(entry);
    // A claim let go by an earlier one's `onFail` hears nothing.
    for (const claim of claims)
      if (entry.claims.has(claim)) claim.request.onFail();
  };

  const start = (entry: Entry) => {
    if (!entry.request) return;
    const { picture, size } = entry.request;
    if (pictureRefused(picture.contentSha)) {
      fail(entry);
      return;
    }
    entry.state = "loading";
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (entry.state === "loading") fail(entry);
    }, loadMs);
    entry.stop = () => {
      entry.stop = null;
      clearTimeout(timer);
      controller.abort();
      schedule();
    };
    // Started inside the promise, so a loader that throws is one that failed.
    new Promise<ArrayBuffer | Uint8Array>((resolve) =>
      resolve(picture.load(size, controller.signal)),
    ).then(
      (data) => {
        // Let go meanwhile, or the page was published again: dropped.
        if (entry.state !== "loading") return;
        const file =
          data.byteLength <= PAGE_PICTURE_MAX_BYTES
            ? parsePagePicture(
                data instanceof Uint8Array ? data : new Uint8Array(data),
              )
            : null;
        if (
          !file ||
          !pictureFitsLayout(file.header, pictureLayout()) ||
          !pictureHeaderFits(file.header, size)
        ) {
          fail(entry);
          return;
        }
        if (!fontsMatch(file.header.fonts)) {
          refusePicture(picture.contentSha);
          fail(entry);
          return;
        }
        clearTimeout(timer);
        entry.stop = null;
        entry.state = "ready";
        entry.request = null;
        entry.file = file;
        entry.bytes = data.byteLength;
        bytes += entry.bytes;
        trim();
        for (const claim of [...entry.claims])
          if (entry.claims.has(claim)) claim.request.onFile(file);
        schedule();
      },
      () => {
        if (entry.state === "loading") fail(entry);
      },
    );
  };

  const pump = () => {
    const loading = [...entries.values()].filter(
      (entry) => entry.state === "loading",
    );
    let free = loads - loading.length;
    let freeLarge = largeLoads - loading.filter(isLarge).length;
    const waiting = [...entries.values()]
      .filter((entry) => entry.state === "queued")
      .map((entry) => ({
        entry,
        rank: Math.min(
          ...[...entry.claims].map((claim) => claim.request.rank()),
        ),
      }))
      .sort((a, b) => a.rank - b.rank);
    for (const { entry } of waiting) {
      if (free <= 0) return;
      if (isLarge(entry)) {
        if (freeLarge <= 0) continue;
        freeLarge -= 1;
      }
      free -= 1;
      start(entry);
    }
  };

  // After everything asked for or let go in this turn, so a page that goes
  // and comes back in one render starts no second read.
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      pump();
    });
  }

  return {
    lease(request) {
      const key = keyOf(request);
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          request,
          claims: new Set(),
          state: "queued",
          file: null,
          bytes: 0,
          urls: new Map(),
          stop: null,
        };
      } else {
        // The newest listing's URL and loader, for a read not yet started.
        if (entry.state === "queued") entry.request = request;
        entries.delete(key);
      }
      entries.set(key, entry);
      const held = entry;
      const claim: Claim = { request, tiles: new Set() };
      held.claims.add(claim);
      if (held.file) request.onFile(held.file);
      else schedule();
      const releaseTile = (index: number) => {
        if (!claim.tiles.delete(index)) return;
        const tile = held.urls.get(index);
        if (!tile) return;
        tile.users -= 1;
        if (tile.users > 0) return;
        held.urls.delete(index);
        revokeUrl(tile.url);
      };
      return {
        tile(index) {
          let tile = held.urls.get(index);
          if (!tile) {
            if (!held.file) throw new Error("the picture is not loaded");
            tile = { url: createUrl(held.file.tile(index)), users: 0 };
            held.urls.set(index, tile);
          }
          if (!claim.tiles.has(index)) {
            claim.tiles.add(index);
            tile.users += 1;
          }
          return tile.url;
        },
        releaseTile,
        release() {
          if (!held.claims.has(claim)) return;
          for (const index of [...claim.tiles]) releaseTile(index);
          held.claims.delete(claim);
          if (held.claims.size > 0) return;
          // Larger than the whole cache, it would only push the others out.
          if (held.state !== "ready" || held.bytes > maxBytes) drop(held);
          else trim();
        },
      };
    },
    dispose() {
      for (const entry of [...entries.values()]) {
        entry.claims.clear();
        drop(entry);
      }
    },
    get stats() {
      const all = [...entries.values()];
      return {
        files: all.filter((entry) => entry.file).length,
        bytes,
        tiles: all.reduce((sum, entry) => sum + entry.urls.size, 0),
        loading: all.filter((entry) => entry.state === "loading").length,
        queued: all.filter((entry) => entry.state === "queued").length,
      };
    },
  };
}
