/**
 * `design-kit capture stories`: every story of a Storybook 7, 8 or 9 static build
 * rendered to static HTML, the CSS the preview loaded, the fonts, an index
 * and kit.mjs.
 *
 * DESIGN_KIT_CONCURRENCY caps the browser pages working at once (default 4);
 * DESIGN_KIT_RETRY_CONCURRENCY caps them in the pass that captures timed-out
 * rows once more, in a new browser (default half the cores, at least 1);
 * DESIGN_KIT_STORY_TIMEOUT_MS bounds each capture (default 15000);
 * DESIGN_KIT_RETRY_TIMEOUT_MS bounds each capture of that pass (default twice
 * the story timeout); DESIGN_KIT_RETRY_UNTIL, Unix seconds, is when that pass
 * must be done: it starts no story it could not finish by then;
 * DESIGN_KIT_QUIET_MS is how long the DOM must stay unchanged (default 600);
 * DESIGN_KIT_PARAMS_READ_MS bounds reading a failed story's widths (default 1000);
 * DESIGN_KIT_PLAN=0 skips reading every story's viewport and widths before the
 * captures; DESIGN_KIT_SHEET_CACHE=0 sends every sheet's rules at every capture;
 * DESIGN_KIT_TIMINGS_FILE, when set, receives the per-phase time breakdown.
 * Needs Playwright's Chromium (`npx playwright install chromium`).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { availableParallelism, tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { globToRegExp, matchFile } from "./glob.mjs";
import { writeKitText } from "./kit.mjs";
import { loadPlaywright, playwrightVersion } from "./playwright.mjs";

export { playwrightVersion };

const here = fileURLToPath(new URL(".", import.meta.url));

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const QUIET_FRAMES = 6;
/**
 * DESIGN_KIT_QUIET_MS: how long the DOM must stay unchanged, after fonts,
 * frames, images and requests are done (default 600). Stories on real timers
 * (slow routes, loading states) render a different state under a shorter
 * floor, so it stays at 600.
 */
const quietMs =
  Number.parseInt(process.env.DESIGN_KIT_QUIET_MS ?? "600", 10) || 0;
/**
 * DESIGN_KIT_PARAMS_READ_MS: how long a failed capture waits to read the
 * story's `designKit.widths` from the preview (default 1000).
 */
const paramsReadMs =
  Number.parseInt(process.env.DESIGN_KIT_PARAMS_READ_MS ?? "1000", 10) || 1000;

/**
 * The console prefix a story's page announces its own widths with at
 * storyPrepared. A console message reaches node even when the story holds
 * the main thread right after, which a read of the page never would.
 */
const WIDTHS_ANNOUNCEMENT = "design-kit:widths ";

/** A page that stopped answering: its main thread is held by the story. */
class Unresponsive extends Error {}

/**
 * Settles with `promise`, or rejects with Unresponsive after `ms`.
 * Playwright's evaluate has no timeout, and one set in the page cannot fire
 * while a story holds the page's main thread, so every wait on a story's
 * page goes through this node-side timer. The timer is cleared either way.
 */
function bounded(promise, ms, detail) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Unresponsive(detail)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Storybook's built-in viewport names (minimal set plus the iPhones in use). */
const NAMED_VIEWPORTS = {
  mobile1: { width: 320, height: 568 },
  mobile2: { width: 414, height: 896 },
  tablet: { width: 834, height: 1112 },
  iphone12: { width: 390, height: 844 },
  iphone12promax: { width: 428, height: 926 },
  iphonex: { width: 375, height: 812 },
  iphone6: { width: 375, height: 667 },
};

/** The kit ids are Storybook's with a width suffix. */
export const kitId = (storyId, width) => `story:${storyId}@${width}`;
/** File names carry no ':' (Actions artifacts reject it): `story--<id>@<w>`. */
export const kitFile = (id) => `html/${id.replace(/^story:/, "story--")}.html`;
export const storyIdOf = (id) => id.replace(/^story:/, "").replace(/@\d+$/, "");

/**
 * Holds each distinct sheet once. A capture's sheets come back as shared
 * `{key, rules}` entries: an equal key and equal rules give the same entry,
 * so a run keeps one copy of the CSS nearly every story loads instead of one
 * per capture. A linked sheet is keyed by its path, so two captures can share
 * a key with different rules; each keeps its own, and the kit chooses between
 * them exactly as it did before.
 */
export function sheetStore() {
  const byKey = new Map(); // key -> Map(rules digest -> entry)
  // A sheet from the run's sheet cache comes back as the same rules array:
  // it is hashed once.
  const digests = new WeakMap();
  return (sheets) =>
    sheets.map(({ key, rules }) => {
      let digest = digests.get(rules);
      if (!digest) {
        digest = createHash("sha256")
          .update(JSON.stringify(rules))
          .digest("base64");
        digests.set(rules, digest);
      }
      let variants = byKey.get(key);
      if (!variants) byKey.set(key, (variants = new Map()));
      if (!variants.has(digest)) variants.set(digest, { key, rules });
      return variants.get(digest);
    });
}

/**
 * Sheets in a cascade-respecting order: each capture's sheets keep their
 * document order, and a sheet first seen later is placed after the sheet
 * that preceded it in that capture.
 */
export function mergeSheetOrder(order, keys) {
  let last = -1;
  for (const key of keys) {
    let at = order.indexOf(key);
    if (at < 0) {
      order.splice(last + 1, 0, key);
      at = last + 1;
    }
    last = at;
  }
  return order;
}

/** All rules once, first occurrence wins, in sheet order. */
export function buildCss(fontCss, order, sheets) {
  const seen = new Set();
  const out = [fontCss.trim()];
  for (const key of order) {
    for (const rule of sheets[key] ?? []) {
      if (seen.has(rule)) continue;
      seen.add(rule);
      out.push(rule);
    }
  }
  return `${out.join("\n")}\n`;
}

/** Keeps another writer's rows (routes); ours are replaced wholesale. */
export function mergeGaps(existing, ours) {
  const theirs = existing.filter(
    (row) =>
      row.route !== undefined || String(row.id ?? "").startsWith("route:"),
  );
  return [...ours, ...theirs].sort((a, b) => {
    const ka = JSON.stringify([a.id ?? "", a.component ?? "", a.route ?? ""]);
    const kb = JSON.stringify([b.id ?? "", b.component ?? "", b.route ?? ""]);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

export function mergeManifest(existing, { sha, builtAt, stories, theme }) {
  const sources = { ...(existing?.sources ?? {}), stories };
  const failed = Object.values(sources).reduce(
    (sum, source) => sum + (Number(source?.failed) || 0),
    0,
  );
  return {
    kit_version: 1,
    sha,
    built_at: builtAt,
    counts: {
      ...(existing?.counts ?? {}),
      stories: stories.captured,
      routes: existing?.counts?.routes ?? 0,
      failed,
    },
    sources,
    ...(theme ? { theme } : {}),
  };
}

/**
 * A story's own widths, from `parameters.designKit.widths`: numbers or
 * `{width, height}` entries. Anything else, or an empty list, is no list,
 * so a malformed parameter never drops a story.
 */
export function ownWidths(raw) {
  if (!Array.isArray(raw)) return null;
  const list = [];
  for (const entry of raw) {
    const width = typeof entry === "number" ? entry : entry?.width;
    const height = typeof entry === "number" ? undefined : entry?.height;
    if (!Number.isInteger(width) || width <= 0) continue;
    if (list.some((planned) => planned.width === width)) continue;
    list.push(
      Number.isInteger(height) && height > 0 ? { width, height } : { width },
    );
  }
  return list.length ? list : null;
}

/**
 * Which captures a story gets: its declared viewport or the default, plus
 * each configured width whose `titles` pattern matches the story's title.
 * A story that lists its own widths (`parameters.designKit.widths`, see
 * ownWidths) gets exactly those, each with its listed height, else the
 * height the declared viewport, default or a configured width has for it,
 * else the default height.
 */
export function plannedViewports(
  title,
  declared,
  { viewport = DEFAULT_VIEWPORT, widths = [] } = {},
  own = null,
) {
  if (own?.length) {
    const known = [declared, viewport, ...widths].filter(Boolean);
    return own.map(({ width, height }) => ({
      width,
      height:
        height ??
        known.find((size) => size.width === width && size.height)?.height ??
        viewport.height,
    }));
  }
  const first = declared ?? viewport;
  const list = [first];
  for (const extra of widths) {
    if (
      extra.titles.test(title) &&
      !list.some((planned) => planned.width === extra.width)
    ) {
      list.push({ width: extra.width, height: extra.height });
    }
  }
  return list;
}

/** `--only` / `--only-file` text: comma- or newline-separated story ids. */
export function parseOnly(text) {
  return text
    .split(/[,\n]/)
    .map((id) => storyIdOf(id.trim()))
    .filter(Boolean);
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function serve(buildDir, fontsDir) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const fonts = fontsDir !== null && path.startsWith("/__fonts/");
    const root = fonts ? fontsDir : buildDir;
    const file = resolve(
      root,
      `.${fonts ? path.slice("/__fonts".length) : path}`,
    );
    if (
      !file.startsWith(root + sep) ||
      !existsSync(file) ||
      !statSync(file).isFile()
    ) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader(
      "content-type",
      TYPES[extname(file)] ?? "application/octet-stream",
    );
    // The build does not change while a run captures it: every page's
    // browser cache keeps its scripts, sheets and fonts (and Chromium their
    // compiled and parsed forms), so a story's page does not download and
    // parse the preview again. The HTML is fetched each time.
    if (extname(file) !== ".html")
      response.setHeader(
        "cache-control",
        "public, max-age=31536000, immutable",
      );
    createReadStream(file).pipe(response);
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => done(server)),
  );
}

/**
 * A proxy that refuses every connection: the browser sends it every request
 * but the capture server's, so a story's request to any other host or port
 * fails as a network error, as it would offline. Unlike a Playwright route
 * this leaves the browser cache on and costs no round trip through node.
 */
function refusingProxy() {
  const proxy = createNetServer((socket) => socket.destroy());
  return new Promise((done) => proxy.listen(0, "127.0.0.1", () => done(proxy)));
}

/**
 * Chromium's switches for the run: every request goes to `proxyPort`, which
 * refuses it, except the capture server's (`<-loopback>` drops Chromium's
 * own exemption for loopback, so another local port is refused too).
 */
export function launchArgs(origin, proxyPort) {
  const { host } = new URL(origin);
  return [
    `--proxy-server=http://127.0.0.1:${proxyPort}`,
    `--proxy-bypass-list=<-loopback>;${host}`,
  ];
}

/** No animation or transition runs, and no caret blinks, in a capture. */
const STILL_CSS =
  "*,*::before,*::after{caret-color:transparent !important;animation:none !important;transition:none !important}";

const FONT_FORMATS = {
  ".woff2": "woff2",
  ".woff": "woff",
  ".ttf": "truetype",
  ".otf": "opentype",
};

/**
 * Each configured face's file in `fonts.dir`: the first name, in sorted
 * order, that its `file` glob matches. The kit keeps the file's name.
 */
export function fontFiles(fonts) {
  if (!fonts) return [];
  const names = readdirSync(fonts.dir).sort();
  return fonts.faces.map((face, index) => {
    const pattern = globToRegExp(face.file);
    const name = names.find((candidate) => pattern.test(candidate));
    if (!name) {
      throw new Error(
        `stories.fonts.faces[${index}].file "${face.file}" matches nothing in ${fonts.dir}`,
      );
    }
    return name;
  });
}

/**
 * The CSS every capture is given first: the configured faces from `base`,
 * the CSS variables that name them, and the rule that stops motion.
 */
export function fontCss(base, fonts, files = fontFiles(fonts)) {
  const faces = fonts?.faces ?? [];
  const lines = faces.map((face, index) => {
    const file = files[index];
    const format = FONT_FORMATS[extname(file).toLowerCase()] ?? "woff2";
    return `@font-face{font-family:"${face.family}";${face.weight ? `font-weight:${face.weight};` : ""}${face.style ? `font-style:${face.style};` : ""}font-display:block;src:url("${base}${file}") format("${format}")}`;
  });
  const variables = faces
    .filter((face) => face.variable)
    .map(
      (face) =>
        `${face.variable}:"${face.family}"${face.fallback ? `,${face.fallback}` : ""} !important`,
    );
  if (variables.length) lines.push(`:root{${variables.join(";")}}`);
  lines.push(STILL_CSS);
  return lines.join("\n");
}

/** Runs before any page script: a seeded Math.random, the font CSS, and a channel tap. */
function pageInit({ css, families, width, announcement }) {
  let seed = 0x2f6b9a1d;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  if (globalThis.crypto) {
    let n = 0;
    crypto.randomUUID = () =>
      `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;
    crypto.getRandomValues = (array) => {
      for (let i = 0; i < array.length; i += 1) {
        array[i] = Math.floor(Math.random() * 256);
      }
      return array;
    };
  }
  const kit = { outcome: null, detail: "", pending: 0 };
  window.__kit = kit;
  // Public: a story with live data or a running animation can render a
  // still state of it when this is set (README "Capture rules").
  window.__DESIGN_KIT_CAPTURE__ = true;
  // In-flight requests, so settling can wait for them rather than a timer.
  const track = (promise) => {
    kit.pending += 1;
    return promise.finally(() => {
      kit.pending -= 1;
    });
  };
  if (window.fetch) {
    const fetch = window.fetch;
    window.fetch = function (...args) {
      return track(fetch.apply(this, args));
    };
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    track(
      new Promise((done) =>
        this.addEventListener("loadend", done, { once: true }),
      ),
    );
    return send.apply(this, args);
  };
  const finish = (outcome, detail) => {
    if (!kit.outcome) {
      kit.outcome = outcome;
      kit.detail = String(detail ?? "").slice(0, 500);
    }
  };
  const describe = (value) =>
    value && typeof value === "object"
      ? (value.description ??
        value.message ??
        value.title ??
        JSON.stringify(value))
      : value;
  let channel;
  Object.defineProperty(window, "__STORYBOOK_ADDONS_CHANNEL__", {
    configurable: true,
    get: () => channel,
    set(value) {
      channel = value;
      value.on("storyRendered", () => finish("rendered"));
      value.on("storyErrored", (e) => finish("threw", describe(e)));
      value.on("storyThrewException", (e) => finish("threw", describe(e)));
      value.on("playFunctionThrewException", (e) =>
        finish("threw", `play: ${describe(e)}`),
      );
      value.on("storyMissing", () => finish("missing"));
      // A story that lists its own widths and leaves this one out is not
      // captured here: no render, no play, no gap (ownWidths).
      value.on("storyPrepared", (event) => {
        const own = event?.parameters?.designKit?.widths;
        if (!Array.isArray(own)) return;
        kit.widths = own;
        try {
          console.debug(`${announcement}${JSON.stringify(own)}`);
        } catch {
          // A list that cannot be serialized is read from __kit instead.
        }
        // The same rule as ownWidths: positive integer widths only, and no
        // usable width means no list, so a malformed one never skips.
        const listed = own
          .map((entry) => (typeof entry === "number" ? entry : entry?.width))
          .filter((value) => Number.isInteger(value) && value > 0);
        if (listed.length && !listed.includes(width))
          finish("skipped", `not listed in designKit.widths`);
      });
    },
  });
  window.__kitLoaded = new WeakSet();
  // `load` never propagates through window (DOM spec), so listen on document.
  document.addEventListener(
    "load",
    (event) => {
      if (event.target?.localName === "iframe")
        window.__kitLoaded.add(event.target);
    },
    true,
  );
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.setAttribute("data-kit-inject", "");
    style.textContent = css;
    document.head.append(style);
    for (const family of families) document.fonts.load(`400 16px "${family}"`);
  });
}

/**
 * Waits for fonts, frame and image loads, no pending requests and a quiet
 * DOM, bounded. Answers whether it
 * settled and whether anything changed while it waited.
 */
function settle({ frames, quietMs, timeout }) {
  let mutated = false;
  return Promise.race([
    (async () => {
      await document.fonts.ready;
      // Frames report their size after they load; wait for every one.
      await Promise.all(
        [...document.querySelectorAll("iframe")].map((frame) =>
          window.__kitLoaded?.has(frame)
            ? null
            : new Promise((done) =>
                frame.addEventListener("load", done, { once: true }),
              ),
        ),
      );
      await Promise.all(
        [...document.images].map((image) =>
          image.complete
            ? null
            : new Promise((done) => {
                image.addEventListener("load", done, { once: true });
                image.addEventListener("error", done, { once: true });
              }),
        ),
      );
      // Quiet means no request in flight and no DOM change for `frames`
      // frames AND `quietMs` ms: a loaded machine paints slowly, so frames
      // alone can pass before the async work (timers, postMessage) lands.
      await new Promise((done) => {
        let quiet = 0;
        let since = performance.now();
        const observer = new MutationObserver(() => {
          mutated = true;
          quiet = 0;
          since = performance.now();
        });
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        const tick = () => {
          if (window.__kit?.pending > 0) {
            quiet = 0;
            since = performance.now();
          } else quiet += 1;
          if (quiet >= frames && performance.now() - since >= quietMs) {
            observer.disconnect();
            done();
          } else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return { settled: true, mutated };
    })(),
    new Promise((done) =>
      setTimeout(() => done({ settled: false, mutated: true }), timeout),
    ),
  ]);
}

/**
 * In the page: the story's parameters, the head's style sheets, and the body
 * serialized with scaffolding and scripts removed and portals kept.
 */
async function extract(known = null) {
  const SCAFFOLD =
    ".sb-preparing-story,.sb-preparing-docs,.sb-nopreview,.sb-errordisplay,#storybook-docs,#storybook-highlights-root,#storybook-a11y-vision-filters,script,noscript,template,link,[data-kit-inject]";
  const story = window.__STORYBOOK_PREVIEW__?.currentRender?.story;
  const parameters = story?.parameters ?? {};
  const widths = parameters.designKit?.widths ?? null;
  // What declaredViewport reads: the story's globals, then the project's
  // initial ones (where the store keeps them varies by version), and the
  // viewport parameter.
  const store =
    window.__STORYBOOK_PREVIEW__?.storyStoreValue ??
    window.__STORYBOOK_PREVIEW__?.storyStore;
  const initialGlobals =
    store?.userGlobals?.initialGlobals ??
    store?.globals?.initialGlobals ??
    store?.projectAnnotations?.initialGlobals;
  const viewport = {
    globals: [
      story?.globals?.viewport,
      story?.storyGlobals?.viewport,
      initialGlobals?.viewport,
    ],
    parameter: parameters.viewport ?? null,
  };

  // A sheet this run already sent (`known`, by fingerprint) is not sent
  // again: carrying its rules to Node and storing them was most of a
  // capture's CSS cost. The fingerprint is the sheet's address and a SHA-256
  // of its rules as read now, so a sheet a story changed (through the CSSOM
  // or its text) is sent again. `known` is null when the run keeps no cache.
  const knownSheets = known ? new Set(known) : null;
  const encoder = new TextEncoder();
  // Every sheet's rules are read in the same task as the DOM clone below, so
  // the two are one instant of the page; the digests are taken after.
  const address = location.href;
  const read = [];
  for (const sheet of document.styleSheets) {
    const owner = sheet.ownerNode;
    if (
      owner &&
      (owner.hasAttribute?.("data-kit-inject") || document.body.contains(owner))
    ) {
      continue;
    }
    try {
      read.push({
        href: sheet.href,
        rules: [...sheet.cssRules].map((rule) => rule.cssText),
      });
    } catch {
      // A sheet the page may not read is left out.
    }
  }
  const fingerprint = async ({ href, rules }) => {
    if (!knownSheets) return null;
    // A url() that resolves against the story's own address (`#id`, `?q`,
    // empty) differs from story to story; any other relative one resolves
    // against the document's path, which the fingerprint then carries.
    if (
      !href &&
      rules.some((text) => /url\(\s*(["']?)\s*(?:[#?]|\1\s*\))/.test(text))
    )
      return null;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(rules.join("\u0000")),
    );
    const hex = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const at = new URL(href ?? address);
    return href
      ? `href:${at.pathname}${at.search}|${hex}`
      : `inline:${at.pathname}|${hex}`;
  };
  const sheetsOf = async () => {
    const sheets = [];
    for (const entry of read) {
      let fp = null;
      try {
        fp = await fingerprint(entry);
      } catch {
        // No digest (no secure context): the sheet is sent.
      }
      if (fp && knownSheets.has(fp)) {
        sheets.push({ ref: fp });
        continue;
      }
      const base = entry.href ?? address;
      const absolute = entry.rules.map((text) =>
        text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (whole, q, url) =>
          url.startsWith("data:") ? whole : `url("${new URL(url, base).href}")`,
        ),
      );
      const key = entry.href
        ? new URL(entry.href).pathname
        : `inline:${absolute.join("\n")}`;
      sheets.push({ key, rules: absolute, ...(fp ? { fp } : {}) });
    }
    return sheets;
  };

  // Storybook 7 and later render into #storybook-root, Storybook 6 into #root.
  const root =
    document.getElementById("storybook-root") ??
    document.getElementById("root");
  const live = [...document.body.querySelectorAll("*")];
  const clone = document.body.cloneNode(true);
  const copies = [...clone.querySelectorAll("*")];
  const sheets = await sheetsOf();
  const toData = async (url) => {
    try {
      const blob = await (await fetch(url)).blob();
      if (blob.size > 512 * 1024) return null;
      return await new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.onerror = () => done(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  };
  for (let i = 0; i < live.length; i += 1) {
    const element = live[i];
    const copy = copies[i];
    const tag = element.localName;
    if (tag === "input") {
      if (element.type === "checkbox" || element.type === "radio") {
        copy.toggleAttribute("checked", element.checked);
      } else if (element.type !== "file" && element.type !== "password") {
        copy.setAttribute("value", element.value);
      }
    } else if (tag === "textarea") {
      copy.textContent = element.value;
    } else if (tag === "option") {
      copy.toggleAttribute("selected", element.selected);
    } else if (tag === "canvas") {
      try {
        const image = document.createElement("img");
        for (const attr of element.attributes)
          image.setAttribute(attr.name, attr.value);
        image.setAttribute("src", element.toDataURL("image/png"));
        image.setAttribute("width", String(element.clientWidth));
        image.setAttribute("height", String(element.clientHeight));
        copy.replaceWith(image);
      } catch {
        // A tainted canvas stays an empty canvas.
      }
    } else if (tag === "iframe") {
      copy.removeAttribute("src");
      copy.removeAttribute("srcdoc");
    } else if (tag === "img" && element.getAttribute("src")) {
      const src = element.currentSrc || element.src;
      if (src && new URL(src).origin === location.origin) {
        const data = await toData(src);
        if (data) copy.setAttribute("src", data);
        else copy.removeAttribute("src");
        copy.removeAttribute("srcset");
      }
    }
    for (const attr of [...(copy.attributes ?? [])]) {
      if (attr.name.startsWith("on")) copy.removeAttribute(attr.name);
    }
  }
  for (const node of clone.querySelectorAll(SCAFFOLD)) node.remove();
  // Attribute order follows the order code set them in, which can race;
  // sort it so the markup depends only on the final state.
  for (const element of clone.querySelectorAll("*")) {
    const attrs = [...element.attributes].map((attr) => [
      attr.name,
      attr.value,
    ]);
    if (attrs.length < 2) continue;
    for (const [name] of attrs) element.removeAttribute(name);
    attrs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [name, value] of attrs) element.setAttribute(name, value);
  }
  const html = clone.innerHTML.trim();

  const rootHasContent =
    !!root &&
    (root.children.length > 0 || (root.textContent ?? "").trim().length > 0);
  const portalHasContent = [...clone.children].some(
    (node) =>
      node.id !== "storybook-root" &&
      node.id !== "root" &&
      (node.textContent ?? "").trim().length > 0,
  );
  const bodyClass = [...document.body.classList]
    .filter((name) => name === "sb-show-main" || name.startsWith("sb-main-"))
    .join(" ");
  return {
    html,
    sheets,
    viewport,
    widths,
    bodyClass,
    empty: !rootHasContent && !portalHasContent,
  };
}

/**
 * In the page: what each story declares for its captures, read from the
 * preview's store without rendering it. The same fields extract reads from
 * the rendered story (its globals, the project's initial globals, the
 * viewport parameter and `designKit.widths`), so the plan is what the
 * story's own capture would tell. A story that cannot be loaded in `ms` is
 * left out and is planned by its first capture, as before.
 */
async function readStoryPlans({ ids, ms }) {
  const preview = window.__STORYBOOK_PREVIEW__;
  // Storybook 8 throws on store reads until its index is ready.
  await preview?.storeInitializationPromise?.catch?.(() => {});
  let store;
  let initialGlobals;
  try {
    store = preview?.storyStoreValue ?? preview?.storyStore;
    initialGlobals =
      store?.userGlobals?.initialGlobals ??
      store?.globals?.initialGlobals ??
      store?.projectAnnotations?.initialGlobals;
  } catch {
    return {};
  }
  if (!store?.loadStory) return {};
  const out = {};
  await Promise.all(
    ids.map(async (id) => {
      let timer;
      try {
        const story = await Promise.race([
          store.loadStory({ storyId: id }),
          new Promise((_, fail) => {
            timer = setTimeout(() => fail(new Error("slow")), ms);
          }),
        ]);
        const parameters = story?.parameters ?? {};
        out[id] = JSON.parse(
          JSON.stringify({
            viewport: {
              globals: [
                story?.globals?.viewport,
                story?.storyGlobals?.viewport,
                initialGlobals?.viewport,
              ],
              parameter: parameters.viewport ?? null,
            },
            widths: parameters.designKit?.widths ?? null,
          }),
        );
      } catch {
        // Planned by its first capture.
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return out;
}

/** Stories per planning page, and per read in it. */
const PLAN_PAGE_STORIES = 500;
const PLAN_READ_STORIES = 50;

/**
 * Every target's plan (readStoryPlans), by story id, read in a few pages
 * that load the preview once each and import the stories' files without
 * rendering them. A page that stops answering leaves the rest of its share
 * unplanned; those stories are planned by their first capture.
 */
export async function readPlans({ browser, origin, ids, lanes, timeout }) {
  const plans = new Map();
  const shares = [];
  for (let i = 0; i < ids.length; i += PLAN_PAGE_STORIES)
    shares.push(ids.slice(i, i + PLAN_PAGE_STORIES));
  await pool(shares, lanes, async (share) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.on("pageerror", () => {});
      // No such story: the preview starts its store and renders nothing.
      await page.goto(
        `${origin}/iframe.html?id=design-kit-plan--none&viewMode=story&globals=a11y.manual:!true`,
        { waitUntil: "domcontentloaded", timeout },
      );
      await bounded(
        page.waitForFunction(
          () => {
            // Storybook 8's `storyStore` throws until the index is ready.
            try {
              const preview = window.__STORYBOOK_PREVIEW__;
              return Boolean(preview?.storyStoreValue ?? preview?.storyStore);
            } catch {
              return false;
            }
          },
          null,
          { timeout, polling: 50 },
        ),
        timeout + 1000,
      );
      for (let i = 0; i < share.length; i += PLAN_READ_STORIES) {
        const read = await bounded(
          page.evaluate(readStoryPlans, {
            ids: share.slice(i, i + PLAN_READ_STORIES),
            ms: timeout,
          }),
          timeout + 1000,
        );
        for (const [id, plan] of Object.entries(read)) plans.set(id, plan);
      }
    } catch {
      // The rest of this share is planned by its first captures.
    } finally {
      await bounded(context.close(), timeout).catch(() => {});
    }
  });
  return plans;
}

/** Capture phases, timed per capture for the run's breakdown. */
export const PHASES = ["boot", "render", "settle", "serialize", "close"];

/** One capture, with the milliseconds it spent in each phase. */
async function captureOne(args) {
  const timing = Object.fromEntries(PHASES.map((name) => [name, 0]));
  let phase = "boot";
  let last = Date.now();
  const step = (next) => {
    const now = Date.now();
    timing[phase] += now - last;
    last = now;
    phase = next;
  };
  const out = await captureTimed(args, step);
  step("close");
  return { ...out, timing };
}

/**
 * Pages waiting for their next story, per viewport. A page is reused only
 * after a capture that succeeded, and starts each story from about:blank
 * with the origin's storage (session storage included) cleared and
 * window.name reset, so a story sees what a fresh context would show it.
 * At most `parkLimit` pages wait at once (the lane count); the rest close.
 */
const idlePages = new Map();
let parkLimit = 4;
const parkedCount = () =>
  [...idlePages.values()].reduce((sum, list) => sum + list.length, 0);

async function freshPage({ browser, viewport, css, families, fixedTime }) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    colorScheme: "light",
    reducedMotion: "reduce",
    timezoneId: "UTC",
    locale: "en-US",
  });
  // No route: requests to anything but `origin` are refused by the browser's
  // proxy (launchArgs), and a route would turn the browser cache off.
  const page = await context.newPage();
  page.on("pageerror", () => {});
  await page.clock.setFixedTime(new Date(fixedTime));
  await page.addInitScript(pageInit, {
    css,
    families,
    width: viewport.width,
    announcement: WIDTHS_ANNOUNCEMENT,
  });
  return { context, page, cdp: await context.newCDPSession(page) };
}

async function captureTimed(
  {
    browser,
    origin,
    story,
    viewport,
    timeout,
    css,
    families,
    fixedTime,
    sheetCache = null,
  },
  step,
) {
  const key = `${viewport.width}x${viewport.height}`;
  const slot =
    idlePages.get(key)?.pop() ??
    (await freshPage({
      browser,
      origin,
      viewport,
      css,
      families,
      fixedTime,
    }));
  const { context, page, cdp } = slot;
  let reusable = false;
  // The widths this story announced, heard even if its page then stops
  // answering (WIDTHS_ANNOUNCEMENT).
  let announced;
  const hear = (message) => {
    if (message.type() !== "debug") return;
    const text = message.text();
    if (!text.startsWith(WIDTHS_ANNOUNCEMENT)) return;
    try {
      announced = JSON.parse(text.slice(WIDTHS_ANNOUNCEMENT.length));
    } catch {
      // Not ours after all; the bounded read below still runs.
    }
  };
  page.on("console", hear);
  try {
    await cdp.send("Storage.clearDataForOrigin", {
      origin,
      storageTypes: "all",
    });
    step("render");
    const deadline = Date.now() + timeout;
    // `a11y.manual` keeps @storybook/addon-a11y from running axe after every
    // render (when a preview sets `a11y.test`). Axe reads the DOM without
    // changing it, so the markup is the same; it was a quarter of the CPU.
    await page.goto(
      `${origin}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=a11y.manual:!true`,
      { waitUntil: "domcontentloaded", timeout },
    );
    // The node-side timer bounds the wait too: Playwright's own timeout never
    // fires while a story holds the page's main thread.
    const notRendered = {
      outcome: "timeout",
      detail: `no storyRendered within ${timeout}ms`,
    };
    const outcome = await bounded(
      page
        .waitForFunction(() => window.__kit?.outcome, null, {
          timeout: Math.max(1000, deadline - Date.now()),
          polling: 50,
        })
        .then(() =>
          // Only these: the rest of __kit is functions and a counter a
          // story may hold the page on.
          page.evaluate(() => ({
            outcome: window.__kit.outcome,
            detail: window.__kit.detail,
            widths: window.__kit.widths,
          })),
        ),
      Math.max(1000, deadline - Date.now()) + 1000,
    ).catch(() => notRendered);
    if (outcome.outcome !== "rendered") {
      // The story's own widths: from storyPrepared, or read from the preview
      // when this Storybook sends no parameters with it.
      // Bounded: a story that holds the main thread (the usual reason for a
      // timeout) would never answer, and the lane would never finish.
      const own = ownWidths(
        outcome.widths ??
          announced ??
          (await bounded(
            page.evaluate(
              () =>
                window.__STORYBOOK_PREVIEW__?.currentRender?.story?.parameters
                  ?.designKit?.widths ?? null,
            ),
            paramsReadMs,
          ).catch(() => null)),
      );
      // Left out of the story's own widths: not a capture and not a gap.
      // Any other failure stays one.
      if (
        outcome.outcome === "skipped" ||
        (own && !own.some((entry) => entry.width === viewport.width))
      ) {
        // A page that timed out may still be held: never park it.
        reusable = outcome.outcome !== "timeout";
        return { skipped: true, widths: own };
      }
      return {
        widths: own,
        failure: {
          reason: outcome.outcome === "missing" ? "missing" : outcome.outcome,
          detail: outcome.detail,
        },
      };
    }
    // Settling has its own budget, so a slow render under load does not eat
    // into it. A story whose DOM is still changing when it runs out has no
    // reproducible snapshot (a live ticker, say), so it is a gap, not a row.
    step("settle");
    const quiet = { frames: QUIET_FRAMES, quietMs, timeout };
    // Sandboxed frames render in their own process, so the host can look
    // quiet while a guest has yet to report its size, and a host may bring in
    // guests one after another. Settle the guests, then the host, until a
    // round brings no new frame and no host change.
    const settleBy = Date.now() + timeout;
    // `settle` gives up in the page after `timeout`; a second more covers the
    // round trip, so only a page that stopped answering reaches the bound.
    const unanswered = `page stopped answering after storyRendered (${timeout}ms)`;
    const settleOn = (target) =>
      bounded(target.evaluate(settle, quiet), timeout + 1000, unanswered);
    // A guest sandboxed without allow-scripts (a zero-JS `srcdoc` preview,
    // say), or inside one, runs no timer, animation frame or observer
    // callback, so `settle` there never answers, not even at its own bound.
    // Such a guest cannot change after its load, which the host's settle
    // already waits for, and it reports no size: there is nothing to wait on.
    const scriptless = new Map();
    const runsNoScripts = (frame) => {
      if (!scriptless.has(frame))
        scriptless.set(
          frame,
          (async () => {
            const parent = frame.parentFrame();
            if (
              parent &&
              parent !== page.mainFrame() &&
              (await runsNoScripts(parent))
            )
              return true;
            const element = await bounded(
              frame.frameElement(),
              timeout + 1000,
              unanswered,
            );
            return bounded(
              element.evaluate(
                (node) =>
                  node.hasAttribute("sandbox") &&
                  !node.sandbox.contains("allow-scripts"),
              ),
              timeout + 1000,
              unanswered,
            );
          })(),
        );
      return scriptless.get(frame);
    };
    const settleGuest = async (frame) =>
      (await runsNoScripts(frame))
        ? { settled: true, mutated: false }
        : settleOn(frame);
    let settled = (await settleOn(page)).settled;
    let known = new Set();
    while (settled) {
      const guests = page
        .frames()
        .filter((frame) => frame !== page.mainFrame());
      const fresh = guests.some((frame) => !known.has(frame));
      if (!fresh && known.size === 0) break;
      known = new Set(guests);
      const results = await Promise.all(
        // A frame that navigated away or detached has nothing left to wait
        // for; one that stopped answering is a timeout like its host.
        guests.map((frame) =>
          settleGuest(frame).catch((error) => {
            if (error instanceof Unresponsive) throw error;
            return { settled: true };
          }),
        ),
      );
      const host = await settleOn(page);
      settled =
        results.every((result) => result.settled) &&
        host.settled &&
        Date.now() < settleBy;
      if (!fresh && !host.mutated) break;
    }
    if (!settled) {
      return {
        failure: {
          reason: "timeout",
          detail: `DOM still changing ${timeout}ms after storyRendered`,
        },
      };
    }
    step("serialize");
    const result = await bounded(
      page.evaluate(extract, sheetCache ? [...sheetCache.keys()] : null),
      timeout,
      `page stopped answering while serializing (${timeout}ms)`,
    );
    result.sheets = result.sheets.map((sheet) => {
      if (sheet.ref) return sheetCache.get(sheet.ref);
      // An inline sheet is keyed by its text, which resolved its url()s
      // against this run's server; the port must not reach the kit.
      const entry = {
        key: sheet.key.split(origin).join(""),
        rules: sheet.rules,
      };
      if (sheet.fp && sheetCache) sheetCache.set(sheet.fp, entry);
      return entry;
    });
    if (result.empty) {
      return {
        failure: {
          reason: "empty root",
          detail: "nothing rendered in the root or a portal",
        },
      };
    }
    reusable = true;
    return { result, widths: ownWidths(result.widths ?? outcome.widths) };
  } catch (error) {
    return {
      failure: {
        reason:
          error instanceof Unresponsive || /Timeout/i.test(String(error))
            ? "timeout"
            : "threw",
        detail: String(error?.message ?? error)
          .split("\n")[0]
          .slice(0, 500),
      },
    };
  } finally {
    page.off("console", hear);
    step("close");
    const parked =
      reusable &&
      parkedCount() < parkLimit &&
      (await bounded(
        page
          // Session storage lives with the tab, not the origin's data, so it
          // is cleared on the story's own page before leaving it.
          .evaluate(() => sessionStorage.clear())
          .then(() => page.goto("about:blank", { timeout }))
          .then(() =>
            page.evaluate(() => {
              window.name = "";
            }),
          ),
        timeout,
      )
        .then(() => true)
        .catch(() => false));
    if (parked) {
      const list = idlePages.get(key) ?? [];
      list.push(slot);
      idlePages.set(key, list);
    } else {
      // A context whose page is held is left to browser.close() at the end.
      await bounded(context.close(), timeout).catch(() => {});
    }
  }
}

/**
 * Where the lanes' time went: per phase over all captures, and the time
 * failed captures spent before they failed, by reason.
 */
export function timingBreakdown(captures) {
  const phases = Object.fromEntries(PHASES.map((name) => [name, 0]));
  const failed = {};
  let ok = 0;
  for (const { timing, failure } of captures) {
    const total = PHASES.reduce((sum, name) => sum + (timing?.[name] ?? 0), 0);
    for (const name of PHASES) phases[name] += timing?.[name] ?? 0;
    if (failure) {
      const row = (failed[failure.reason] ??= { count: 0, ms: 0 });
      row.count += 1;
      row.ms += total;
    } else ok += 1;
  }
  return { captures: captures.length, ok, phases_ms: phases, failed };
}

/** Runs `work` over `items` with at most `limit` in flight. */
async function pool(items, limit, work) {
  let next = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        await work(items[index], index);
      }
    },
  );
  await Promise.all(runners);
}

/**
 * DESIGN_KIT_RETRY_CONCURRENCY: the lanes of the pass that captures timed-out
 * rows again (default half the cores, at least 1). A heavy story that missed
 * its budget beside many others renders in time on a machine that is not
 * loaded, so the retry runs with few lanes and the same budget and settle rules.
 */
export function retryConcurrency(
  env = process.env,
  cores = availableParallelism(),
) {
  const set = Number.parseInt(env.DESIGN_KIT_RETRY_CONCURRENCY ?? "", 10);
  return set > 0 ? set : Math.max(1, Math.floor(cores / 2));
}

/**
 * A failure the retry pass captures again: a timeout (no storyRendered, a DOM
 * still changing, a page that stopped answering). A story that threw, is
 * missing or rendered nothing would do the same again.
 */
export const retryable = (failure) => failure?.reason === "timeout";

/**
 * DESIGN_KIT_RETRY_TIMEOUT_MS: each retry capture's budget (default twice the
 * story timeout). The first pass keeps its own budget, so a real hang still
 * costs every story only that; the few rows that timed out get longer.
 * DESIGN_KIT_RETRY_UNTIL: Unix seconds by which the retry must be done (the
 * CI job's deadline less the steps after it); unset, the retry has no
 * deadline. Answers `{timeout, until}`, `until` in milliseconds.
 */
export function retryLimits(env = process.env, storyTimeout = 15000) {
  const timeout = Number.parseInt(env.DESIGN_KIT_RETRY_TIMEOUT_MS ?? "", 10);
  const until = Number.parseInt(env.DESIGN_KIT_RETRY_UNTIL ?? "", 10);
  return {
    timeout: timeout > 0 ? timeout : 2 * storyTimeout,
    until: until > 0 ? until * 1000 : Infinity,
  };
}

/** The longest delay a Node timer keeps: 2^31 - 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const viewportKey = (viewport) => `${viewport.width}x${viewport.height}`;

/**
 * Every target story's captures: `capture(story, viewport)` once per planned
 * viewport, at most `concurrency` stories at once. Then each story with a row
 * that timed out runs again at `retryLanes`, after `beforeRetry`: its other
 * captures (rows that rendered, threw or were skipped, and a first capture
 * that is no row) are reused, so only the timed-out rows are captured again,
 * with the plan its first pass would have made, by `capture(story, viewport,
 * "retry")`. A row that fails again is a gap with its latest reason and
 * `attempts: 2`.
 *
 * The retry starts a story only when its timed-out rows, each taking up to
 * `retryTimeout`, would be done by `retryUntil`, and at `retryUntil` it stops
 * waiting: a capture can take longer than its budget (render and settle are
 * timed apart, and a story can reveal more viewports), so a story still being
 * captured then keeps its first-pass rows, as does one it did not start or
 * whose retry could not run. The log says how many and why. So a run whose
 * first pass went badly cannot run past its job's limit.
 *
 * Answers the kept captures by kit id, the failures, every capture's timing
 * record, and the retry pass's rows, rows tried, recoveries, lanes and
 * seconds.
 */
export async function captureAll({
  targets,
  planning,
  plans = null,
  concurrency,
  retryLanes,
  capture,
  keep = (result) => result,
  log = () => {},
  beforeRetry = async () => {},
  retryTimeout = Infinity,
  retryUntil = Infinity,
  now = Date.now,
  // Resolves after `ms`, or rejects once `signal` aborts.
  wait = (ms, signal) => delay(ms, undefined, { signal, ref: false }),
}) {
  // The CI watchdog runs outside this process so it can diagnose even a
  // blocked event loop. Only finished captures count as forward progress.
  const progressFile = process.env.DESIGN_KIT_PROGRESS_FILE;
  const report = (event, story, pass, viewport) => {
    if (progressFile)
      appendFileSync(
        progressFile,
        JSON.stringify([
          event,
          story.id,
          pass,
          viewport.width,
          Number(process.hrtime.bigint()) / 1e9,
        ]) + "\n",
      );
  };
  const attempts = []; // every capture's timing, kept or not
  // What the timings report needs from a capture, without its result.
  const attempt = (result) => {
    const record = {
      timing: result.timing,
      failure: result.failure,
      skipped: result.skipped,
    };
    attempts.push(record);
    return record;
  };

  // One story's rows: the first capture at the default viewport tells its
  // declared viewport and own widths; it is kept only when the plan still
  // has the default viewport in it. `reuse` (from a first pass) holds the
  // first capture and the row captures by viewport apart, since a story that
  // declares another viewport can be captured twice at the same one.
  const captureStory = async (
    story,
    reuse = { first: null, rows: new Map() },
    pass = "first",
  ) => {
    const fresh = async (viewport) => {
      report("start", story, pass, viewport);
      let result;
      try {
        result = await capture(story, viewport, pass);
      } finally {
        report("end", story, pass, viewport);
      }
      const record = attempt(result);
      // Kept as it arrives, so a run holds each shared sheet once.
      if (result.result) result.result = keep(result.result);
      return { result, record };
    };
    // What the story declared, read before any capture (`plans`): its
    // first capture is then at its first planned viewport rather than the
    // default, so a story with a declared viewport or its own widths is
    // not captured once only to learn them. Without a plan, the first
    // capture is at the default viewport and tells them, as before.
    const plan = plans?.get(story.id) ?? null;
    const planned = plan
      ? {
          ...storyViewport(plan.viewport),
          widths: ownWidths(plan.widths),
        }
      : { size: null, warning: null, widths: null };
    const firstViewport = plan
      ? plannedViewports(story.title, planned.size, planning, planned.widths)[0]
      : planning.viewport;
    const sameSize = (a, b) => a.width === b.width && a.height === b.height;
    let firstAt = reuse.first
      ? (reuse.firstAt ?? firstViewport)
      : firstViewport;
    let { result: first, record: firstAttempt } = reuse.first
      ? { result: reuse.first, record: {} }
      : await fresh(firstAt);
    // A planned first capture that failed tells nothing to plan by: it is
    // discarded and the story starts again at the default viewport, as
    // without a plan, so its rows and gaps are the unplanned run's.
    if (
      plan &&
      !reuse.first &&
      !first.result &&
      !first.skipped &&
      !sameSize(firstAt, planning.viewport)
    ) {
      firstAttempt.discarded = true;
      firstAt = planning.viewport;
      ({ result: first, record: firstAttempt } = await fresh(firstAt));
    }
    // The capture's own reading wins over the plan. A first capture that
    // failed is read as without a plan (no declared viewport, the widths the
    // failure read), so the story's rows and gaps are the unplanned run's:
    // a planned first capture at another size is then only discarded.
    const { size: declared, warning } = first.result
      ? storyViewport(first.result.viewport)
      : { size: null, warning: null };
    const viewports = plannedViewports(
      story.title,
      declared,
      planning,
      first.widths,
    );
    const tried = { first, firstAt, firstIsRow: false, rows: new Map() };
    const results = new Map();
    // The first capture is a row when its viewport is one the story plans;
    // otherwise it only told the plan (a plan that turned out wrong).
    if (
      !first.skipped &&
      viewports.some((viewport) => sameSize(viewport, firstAt))
    ) {
      results.set(firstAt.width, first);
      tried.firstIsRow = true;
    } else if (!first.skipped) firstAttempt.discarded = true;
    const rows = [];
    for (const viewport of viewports) {
      if (!results.has(viewport.width)) {
        const key = viewportKey(viewport);
        const result = reuse.rows.get(key) ?? (await fresh(viewport)).result;
        tried.rows.set(key, result);
        results.set(viewport.width, result);
      }
      const result = results.get(viewport.width);
      if (result.skipped) continue;
      rows.push({ id: kitId(story.id, viewport.width), viewport, result });
    }
    // A retry that reuses the first capture warned in the first pass.
    return { rows, tried, warning: reuse.first ? null : warning };
  };

  const byStory = new Map();
  let done = 0;
  let failed = 0;
  await pool(targets, concurrency, async (story) => {
    const outcome = await captureStory(story);
    if (outcome.warning) log(`warning: ${story.id} ${outcome.warning}`);
    // Only a story the retry runs again needs its captures to reuse.
    if (!outcome.rows.some((row) => retryable(row.result.failure)))
      outcome.tried = null;
    byStory.set(story.id, outcome);
    failed += outcome.rows.filter((row) => row.result.failure).length;
    done += 1;
    if (done % 50 === 0 || done === targets.length) {
      log(`captured ${done}/${targets.length} stories (${failed} failed)`);
    }
  });

  // ── retry ───────────────────────────────────────────────────────────────
  const timedOut = new Set();
  const timedOutOf = new Map(); // story id -> its timed-out row ids
  const again = targets.filter((story) => {
    const ids = byStory
      .get(story.id)
      .rows.filter((row) => retryable(row.result.failure))
      .map((row) => row.id);
    for (const id of ids) timedOut.add(id);
    if (ids.length) timedOutOf.set(story.id, ids);
    return ids.length > 0;
  });
  const retried = new Set(); // row ids the retry captured again
  const retry = {
    rows: timedOut.size,
    tried: 0,
    recovered: 0,
    lanes: retryLanes,
    seconds: 0,
  };
  log(
    timedOut.size
      ? `retry: ${timedOut.size} timed-out captures of ${again.length} stories to retry at ${retryLanes} lanes`
      : "retry: 0 to retry",
  );
  // Whether a story's timed-out rows, each up to retryTimeout, end in time.
  const fits = (story) =>
    retryUntil === Infinity ||
    now() + timedOutOf.get(story.id).length * retryTimeout <= retryUntil;
  const seconds = (ms) => Math.round(ms / 1000);
  if (timedOut.size && !again.some(fits)) {
    log(
      `retry: skipped; ${timedOut.size} timed-out rows stay gaps: ${Math.max(0, seconds(retryUntil - now()))}s are left before the retry's deadline, and a row may take ${seconds(retryTimeout)}s`,
    );
  } else if (timedOut.size) {
    const started = now();
    // A story's retry counts only if it ends before the deadline.
    let late = false;
    const stop = new AbortController();
    const left =
      retryUntil === Infinity ? Infinity : Math.max(0, retryUntil - now());
    // A timer longer than about 24.8 days fires at once in Node, and a
    // deadline that far off is none.
    const deadline =
      left > MAX_TIMER_MS
        ? new Promise(() => {})
        : wait(left, stop.signal).then(
            () => {
              late = true;
            },
            () => {},
          );
    // The new browser is waited for even past the deadline (it takes
    // seconds), so the run closes it rather than leave it running.
    const relaunched = Promise.resolve().then(beforeRetry);
    const pass = (async () => {
      await relaunched;
      await pool(again, retryLanes, async (story) => {
        if (late || !fits(story)) return;
        // Every capture but a timed-out row is reused. A first capture that
        // is no row (the story's own widths or declared viewport left it
        // out) keeps telling the plan, even when it timed out.
        const { tried } = byStory.get(story.id);
        const reuse = {
          first:
            tried.firstIsRow && retryable(tried.first.failure)
              ? null
              : tried.first,
          firstAt: tried.firstAt,
          rows: new Map(),
        };
        for (const [key, result] of tried.rows)
          if (!retryable(result.failure)) reuse.rows.set(key, result);
        let outcome;
        try {
          outcome = await captureStory(story, reuse, "retry");
        } catch (error) {
          // One story's page failing keeps its first-pass rows, not the pass.
          if (!late)
            log(
              `retry: ${story.id} could not be captured again (${error?.message ?? error}); its first-pass rows stay`,
            );
          return;
        }
        if (late) return;
        if (outcome.warning) log(`warning: ${story.id} ${outcome.warning}`);
        for (const id of timedOutOf.get(story.id)) retried.add(id);
        byStory.set(story.id, outcome);
      });
    })();
    // Captures still running at the deadline end with the browser.
    pass.catch(() => {});
    try {
      await Promise.race([pass, deadline]);
    } catch (error) {
      late = true;
      log(
        `retry: stopped: ${error?.message ?? error}; the timed-out rows it had not captured again stay gaps`,
      );
    }
    stop.abort();
    await relaunched.catch(() => {});
    retry.seconds = seconds(now() - started);
    retry.tried = retried.size;
    for (const story of again)
      for (const row of byStory.get(story.id).rows)
        if (retried.has(row.id) && !row.result.failure) retry.recovered += 1;
    log(
      `retry: ${retry.recovered} of ${retry.rows} recovered in ${retry.seconds}s`,
    );
    if (retry.tried < retry.rows)
      log(
        `retry: ${retry.rows - retry.tried} timed-out rows not captured again; they stay gaps: their stories could not finish before the retry's deadline, or the retry stopped`,
      );
  }

  const captures = new Map(); // kit id -> {story, viewport, result}
  const failures = [];
  for (const story of targets) {
    for (const { id, viewport, result } of byStory.get(story.id).rows) {
      if (result.failure) {
        failures.push({
          id,
          ...result.failure,
          ...(retried.has(id) ? { attempts: 2 } : {}),
        });
      } else {
        captures.set(id, { story, viewport, result: result.result });
      }
    }
  }
  return { captures, failures, attempts, retry };
}

/**
 * The viewport a story asks to be captured at, from what extract read in the
 * page. `globals.viewport` wins when it names one (`{value}`, Storybook 8.3
 * and later, and the only form 11 has): the story's own globals first, then
 * the project's initialGlobals. Otherwise `parameters.viewport.defaultViewport`
 * (Storybook 7 to 9). A name found in the story's custom list
 * (`parameters.viewport.options` in 9+, `.viewports` in 7 and 8) comes back
 * with its size; any other name comes back bare for viewportFor to look up.
 * Null, and "responsive", mean the default viewport.
 */
function declaredViewport({ globals = [], parameter = null } = {}) {
  const nameOf = (value) => {
    const name = typeof value === "string" ? value : value?.value;
    return typeof name === "string" && name ? name : null;
  };
  const fromGlobals = globals.map(nameOf).find(Boolean);
  const name = fromGlobals ?? nameOf(parameter?.defaultViewport);
  if (!name || name === "responsive") return null;
  const custom = (parameter?.options?.[name] ?? parameter?.viewports?.[name])
    ?.styles;
  return custom
    ? {
        name,
        width: parseInt(custom.width, 10),
        height: parseInt(custom.height, 10),
      }
    : { name };
}

function viewportFor(declared) {
  if (!declared) return null;
  if (declared.width && declared.height) return declared;
  return NAMED_VIEWPORTS[declared.name] ?? null;
}

/**
 * The size a story's first capture uses, from what extract read in the page:
 * null for the default viewport, and a warning when the story names a
 * viewport that is neither built in nor one of its custom ones (it is then
 * captured at the default, as before).
 */
export function storyViewport(input) {
  const asked = declaredViewport(input);
  const size = viewportFor(asked);
  return {
    size,
    warning:
      asked && !size
        ? `asks for viewport "${asked.name}", which is neither a built-in nor one of its custom viewports; capturing it at the default`
        : null,
  };
}

/**
 * Why a Storybook build cannot be captured as a kit: it was built from a
 * subset of the stories (CodePress's packages/ui writes
 * `codepress-story-set.json` beside `index.json`, packages/ui/scripts/story-set.mjs).
 * A kit captured from it would drop every story the subset left out, so it is
 * refused, never captured. Null for a full build or a build with no record.
 */
export function subsetBuildProblem(buildDir) {
  let record;
  try {
    record = JSON.parse(
      readFileSync(join(buildDir, "codepress-story-set.json"), "utf8"),
    );
  } catch {
    return null;
  }
  if (!record || record.set !== "subset") return null;
  const what = Array.isArray(record.files)
    ? `${record.files.length} stories file(s)`
    : `the glob ${record.glob}`;
  return `${buildDir} is a Storybook build of a subset of the stories (${what}, from ${record.source}); the design kit captures only a full build. Rebuild it with the story-list variables unset.`;
}

function storybookStories(buildDir) {
  const index = JSON.parse(readFileSync(join(buildDir, "index.json"), "utf8"));
  return Object.values(index.entries ?? {})
    .filter((entry) => entry.type === "story")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * The reason a `design-kit: no-story <reason>` comment gives (a `//`, block or
 * JSX comment anywhere in the file), or null when there is none or its reason
 * is empty: a bare marker exempts nothing.
 */
export function noStoryReason(source) {
  const marker =
    /(?:\/\/|\/\*|^[ \t]*\*)[ \t]*design-kit:[ \t]*no-story\b([^\n]*)/gm;
  for (const match of String(source).matchAll(marker)) {
    const reason = match[1]
      .replace(/\*\/.*$/, "")
      .replace(/[}\s]+$/, "")
      .trim();
    if (reason) return reason;
  }
  return null;
}

/**
 * Component files nothing documents: files under `gaps.sourceRoot` whose path
 * from the Storybook project matches `gaps.componentGlob`, minus stories,
 * tests and specs, that no story names as its component or import. Paths in
 * the rows are relative to the config file's folder. A file carrying a
 * `design-kit: no-story <reason>` comment (a context, a controller, a hook
 * wrapper) is an `exempt` row with that reason as its detail, listed apart
 * so a person can check the reason; with an empty reason it stays `no story`.
 */
export function componentsWithoutStories(stories, { gaps, root, configDir }) {
  const documented = new Set(
    stories
      .flatMap((s) => [s.componentPath, s.importPath])
      .filter(Boolean)
      .map((path) =>
        path.replace(/^\.\//, "").replace(/\.stories\.([cm]?[jt]sx?)$/, ".$1"),
      ),
  );
  if (!gaps) return [];
  const pattern = globToRegExp(gaps.componentGlob);
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) {
        if (name.name !== "node_modules") walk(path);
      } else if (!/\.(stories|test|spec)\.[cm]?[jt]sx?$/.test(name.name)) {
        const rel = relative(root, path).split(sep).join("/");
        if (matchFile(pattern, rel) && !documented.has(rel)) {
          const component = relative(configDir, path).split(sep).join("/");
          const exempt = noStoryReason(readFileSync(path, "utf8"));
          out.push(
            exempt
              ? { component, reason: "exempt", detail: exempt }
              : { component, reason: "no story" },
          );
        }
      }
    }
  };
  if (existsSync(gaps.sourceRoot)) walk(gaps.sourceRoot);
  return out;
}

/** The commit the kit was built from, or "unknown" outside a git checkout. */
function gitSha(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

/** Font files a captured sheet loads from the capture server, by URL. */
const FONT_URL = /url\("([^"]+\.(?:woff2?|ttf|otf|eot))(?:[?#][^"]*)?"\)/gi;

/**
 * Without configured fonts, the preview's own `@font-face` files travel in
 * the kit: each one the build serves is copied to `fonts/` and the rule
 * points at `../fonts/<name>`.
 */
function collectFonts(rules, { origin, buildDir, out, copied }) {
  return rules.map((rule) =>
    rule.replace(FONT_URL, (whole, url) => {
      if (!url.startsWith(`${origin}/`)) return whole;
      const path = decodeURIComponent(new URL(url).pathname);
      const file = resolve(buildDir, `.${path}`);
      if (!file.startsWith(buildDir + sep) || !existsSync(file)) return whole;
      const name = file.split(sep).pop();
      if (!copied.has(name)) {
        copyFileSync(file, join(out, "fonts", name));
        copied.add(name);
      }
      return `url("../fonts/${name}")`;
    }),
  );
}

/**
 * Captures the stories half of a kit.
 *
 * `config` is a loaded design-kit.config.json (see config.mjs); `options`
 * carries the command line: `out`, `storybookDir`, `only` (story ids) and
 * `base` (a previous kit to copy the other rows from).
 */
export async function captureStories(config, options = {}) {
  const stories_ = config.stories;
  if (!stories_) {
    throw new Error(
      "design-kit.config.json has no stories section; add one to capture stories",
    );
  }
  const log = options.log ?? console.log;
  const started = Date.now();
  const cpuStart = process.cpuUsage();
  const tmp = process.env.TMPDIR ?? tmpdir();
  const out = resolve(options.out ?? config.out ?? join(tmp, "design-kit"));
  const concurrency = Math.max(
    1,
    Number.parseInt(process.env.DESIGN_KIT_CONCURRENCY ?? "4", 10) || 4,
  );
  parkLimit = concurrency;
  const retryLanes = retryConcurrency();
  const timeout =
    Number.parseInt(process.env.DESIGN_KIT_STORY_TIMEOUT_MS ?? "15000", 10) ||
    15000;
  const limits = retryLimits(process.env, timeout);

  const root = stories_.root;
  const fonts = stories_.fonts;
  const fixedTime = stories_.fixedTime;
  const families = (fonts?.faces ?? []).map((face) => face.family);
  const planning = { viewport: stories_.viewport, widths: stories_.widths };
  const fontNames = fontFiles(fonts);

  let buildDir = options.storybookDir
    ? resolve(options.storybookDir)
    : stories_.storybookDir;
  let ownedBuild = null;
  let server = null;
  let proxy = null;
  let browser = null;
  let buildSeconds = 0;
  try {
    if (!buildDir && stories_.buildCommand) {
      // The configured build writes `staticDir`; a build with no staticDir
      // goes to a temporary folder, removed afterwards ({out} names it).
      if (stories_.staticDir) buildDir = stories_.staticDir;
      else {
        ownedBuild = mkdtempSync(join(tmp, "design-kit-storybook-"));
        buildDir = ownedBuild;
      }
      const command = stories_.buildCommand.split("{out}").join(buildDir);
      log(`building Storybook: ${command}`);
      const built = spawnSync(command, {
        cwd: root,
        shell: true,
        stdio: "inherit",
        env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: "1" },
      });
      if (built.status !== 0) {
        throw new Error(`the Storybook build exited ${built.status}`);
      }
      buildSeconds = (Date.now() - started) / 1000;
    }
    if (!buildDir) buildDir = stories_.staticDir;
    if (!buildDir || !existsSync(join(buildDir, "index.json"))) {
      throw new Error(
        `no Storybook static build${buildDir ? ` at ${buildDir} (it has no index.json)` : ""}: pass --storybook-dir, or set stories.buildCommand and stories.staticDir`,
      );
    }

    const partial = subsetBuildProblem(buildDir);
    if (partial) throw new Error(partial);

    const stories = storybookStories(buildDir);
    const only = options.only ? new Set(options.only) : null;
    if (only) {
      const known = new Set(stories.map((s) => s.id));
      const missing = [...only].filter((id) => !known.has(id));
      if (missing.length)
        throw new Error(`--only: no such story ${missing.join(", ")}`);
    }
    const targets = only ? stories.filter((s) => only.has(s.id)) : stories;

    server = await serve(buildDir, fonts ? fonts.dir : null);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const css = fontCss(`${origin}/__fonts/`, fonts, fontNames);
    proxy = await refusingProxy();
    const playwright = loadPlaywright(config.configDir);
    const launch = () =>
      playwright.chromium.launch({
        args: launchArgs(origin, proxy.address().port),
      });
    browser = await launch();
    // DESIGN_KIT_PLAN=0 plans every story by its first capture instead.
    const planStarted = Date.now();
    const plans =
      process.env.DESIGN_KIT_PLAN === "0"
        ? null
        : await readPlans({
            browser,
            origin,
            ids: targets.map((story) => story.id),
            lanes: Math.min(concurrency, 4),
            timeout,
          });
    const planMs = Date.now() - planStarted;
    if (plans)
      log(
        `planned ${plans.size} of ${targets.length} stories before capturing (${(planMs / 1000).toFixed(1)}s)`,
      );
    const keepSheetsOnce = sheetStore();
    // Sheets read so far, by the fingerprint extract gives them, for every
    // page of the run (DESIGN_KIT_SHEET_CACHE=0 sends every sheet each time).
    const sheetCache =
      process.env.DESIGN_KIT_SHEET_CACHE === "0" ? null : new Map();
    const { captures, failures, attempts, retry } = await captureAll({
      targets,
      planning,
      plans,
      concurrency,
      retryLanes,
      retryTimeout: limits.timeout,
      retryUntil: limits.until,
      log,
      capture: (story, viewport, pass) =>
        captureOne({
          browser,
          origin,
          story,
          viewport,
          timeout: pass === "retry" ? limits.timeout : timeout,
          css,
          families,
          fixedTime,
          sheetCache,
        }),
      // Nearly every story loads the same sheets, a few hundred KB of rules
      // each; kept results share one copy of each (see sheetStore).
      keep: (result) => ({ ...result, sheets: keepSheetsOnce(result.sheets) }),
      // The retry runs in a new browser: a page a story still holds keeps its
      // renderer busy until its browser closes, which would load the pass
      // meant to run without load.
      beforeRetry: async () => {
        await browser.close().catch(() => {});
        idlePages.clear();
        browser = await launch();
      },
    });

    // ── assemble ───────────────────────────────────────────────────────────
    const baseIndex = options.base
      ? readJsonOr(join(options.base, "index.json"), [])
      : [];
    const baseGaps = options.base
      ? readJsonOr(join(options.base, "gaps.json"), [])
      : [];
    const baseSheets = options.base
      ? readJsonOr(join(options.base, "css/stories.sheets.json"), {
          order: [],
          sheets: {},
        })
      : { order: [], sheets: {} };
    const current = new Set(stories.map((s) => s.id));
    const recaptured = new Set(targets.map((s) => s.id));
    const keptFromBase = baseIndex.filter(
      (row) =>
        row.kind === "story" &&
        current.has(storyIdOf(row.id)) &&
        !recaptured.has(storyIdOf(row.id)),
    );

    mkdirSync(join(out, "html"), { recursive: true });
    mkdirSync(join(out, "css"), { recursive: true });
    mkdirSync(join(out, "fonts"), { recursive: true });

    const rows = [];
    const sheetOrder = [...baseSheets.order];
    const sheets = { ...baseSheets.sheets };
    for (const id of [...captures.keys()].sort()) {
      const { story, viewport, result } = captures.get(id);
      const file = kitFile(id);
      const html = `${result.html}\n`;
      writeFileSync(join(out, file), html);
      for (const sheet of result.sheets) sheets[sheet.key] ??= sheet.rules;
      mergeSheetOrder(
        sheetOrder,
        result.sheets.map((sheet) => sheet.key),
      );
      rows.push({
        id,
        kind: "story",
        title: `${story.title}/${story.name}`,
        ...(story.componentPath
          ? {
              component: story.componentPath
                .split("/")
                .pop()
                .replace(/\.[cm]?[jt]sx?$/, ""),
            }
          : {}),
        file,
        width: viewport.width,
        height: viewport.height,
        bytes: Buffer.byteLength(html),
        source_file: relative(config.configDir, join(root, story.importPath))
          .split(sep)
          .join("/"),
        ...(result.bodyClass ? { body_class: result.bodyClass } : {}),
      });
    }
    for (const row of keptFromBase) {
      if (resolve(options.base) !== resolve(out)) {
        copyFileSync(join(options.base, row.file), join(out, row.file));
      }
      rows.push(row);
    }
    rows.sort((a, b) => (a.id < b.id ? -1 : 1));

    const keepIds = new Set(rows.map((row) => row.file.slice("html/".length)));
    for (const name of readdirSync(join(out, "html"))) {
      if (name.startsWith("story--") && !keepIds.has(name)) {
        rmSync(join(out, "html", name));
      }
    }

    // Every sheet that resolved to the local server becomes a kit-relative
    // reference or is dropped; the kit never points at the capture server.
    const absolute = new RegExp(
      `url\\("${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"]*"\\)`,
      "g",
    );
    // Configured fonts replace the preview's own faces; otherwise those
    // faces' files are copied into the kit.
    const copied = new Set();
    for (const key of Object.keys(sheets)) {
      const rules = fonts
        ? sheets[key]
        : collectFonts(sheets[key], { origin, buildDir, out, copied });
      sheets[key] = rules
        .filter(
          (rule) => !(rule.startsWith("@font-face") && rule.includes(origin)),
        )
        .map((rule) => rule.replace(absolute, "none"));
    }
    writeFileSync(
      join(out, "css/stories.css"),
      buildCss(fontCss("../fonts/", fonts, fontNames), sheetOrder, sheets),
    );
    writeFileSync(
      join(out, "css/stories.sheets.json"),
      `${JSON.stringify({ order: sheetOrder, sheets }, null, 1)}\n`,
    );
    for (const name of fontNames) {
      copyFileSync(join(fonts.dir, name), join(out, "fonts", name));
    }
    copyFileSync(join(here, "kit.mjs"), join(out, "kit.mjs"));

    writeFileSync(
      join(out, "index.json"),
      `${JSON.stringify(rows, null, 1)}\n`,
    );
    // Every row's on-screen words for `kit find`, rows kept from the base
    // and the pages' rows included, so an incremental build is complete.
    writeKitText(out);

    const storyGaps = [
      ...failures,
      ...baseGaps.filter(
        (row) =>
          row.id?.startsWith("story:") &&
          current.has(storyIdOf(row.id)) &&
          !recaptured.has(storyIdOf(row.id)),
      ),
    ];
    const gaps = mergeGaps(readJsonOr(join(out, "gaps.json"), []), [
      ...storyGaps,
      ...componentsWithoutStories(stories, {
        gaps: stories_.gaps,
        root,
        configDir: config.configDir,
      }),
    ]);
    writeFileSync(join(out, "gaps.json"), `${JSON.stringify(gaps, null, 1)}\n`);

    const sha = gitSha(config.configDir);
    const cpu = process.cpuUsage(cpuStart);
    const wallSeconds = (Date.now() - started) / 1000;
    const manifest = mergeManifest(
      readJsonOr(join(out, "manifest.json"), null),
      {
        sha,
        builtAt: new Date().toISOString(),
        stories: {
          stories: stories.length,
          captured: rows.length,
          failed: storyGaps.length,
          recaptured: targets.length,
          ...(options.base ? { base: options.base } : {}),
          fixed_time: fixedTime,
          playwright: playwright.version,
          wall_seconds: Math.round(wallSeconds),
          build_seconds: Math.round(buildSeconds),
        },
        theme: config.theme,
      },
    );
    writeFileSync(
      join(out, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    log(
      [
        `design kit: ${out}`,
        `stories ${stories.length}, captured ${targets.length} this run, rows ${rows.length}, failed ${storyGaps.length}`,
        `wall ${wallSeconds.toFixed(1)}s (storybook build ${buildSeconds.toFixed(1)}s), capture-process CPU ${((cpu.user + cpu.system) / 1e6).toFixed(1)}s, concurrency ${concurrency}, retry ${retry.tried} of ${retry.rows} at ${retry.lanes} lanes (${retry.recovered} recovered, ${retry.seconds}s)`,
      ].join("\n"),
    );
    const timings = {
      ...timingBreakdown(attempts),
      discarded: attempts.filter((a) => a.discarded).length,
      skipped: attempts.filter((a) => a.skipped).length,
      planned: plans?.size ?? 0,
      plan_ms: planMs,
      // Distinct sheets (address and rules) the run's cache holds.
      sheet_cache: sheetCache?.size ?? 0,
      lanes: concurrency,
      retry,
      quiet_ms: quietMs,
      timeout_ms: timeout,
      retry_timeout_ms: limits.timeout,
      wall_ms: Date.now() - started,
    };
    log(`capture timings: ${JSON.stringify(timings)}`);
    if (process.env.DESIGN_KIT_TIMINGS_FILE)
      writeFileSync(
        process.env.DESIGN_KIT_TIMINGS_FILE,
        `${JSON.stringify(timings, null, 2)}\n`,
      );
    const byReason = {};
    for (const failure of storyGaps)
      byReason[failure.reason] = (byReason[failure.reason] ?? 0) + 1;
    if (storyGaps.length)
      log(`failures by reason: ${JSON.stringify(byReason)}`);
    return { out, rows: rows.length, failed: storyGaps.length };
  } finally {
    await browser?.close().catch(() => {});
    // Parked pages belong to this browser; a later capture in the same
    // process must not pick one up.
    idlePages.clear();
    server?.close();
    proxy?.close();
    if (ownedBuild) rmSync(ownedBuild, { recursive: true, force: true });
  }
}

function readJsonOr(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}
