/**
 * Component capture and zero-Storybook stateful JS preview bundling for
 * `@codepress/design-kit`.
 *
 * Two complementary paths feed one unified `components.json` (schema_version 1):
 * 1. Route-time extraction during `capture pages`: walks the live React fiber
 *    tree (`__reactFiber$*` / `__reactContainer$*`) and optional `data-cp`
 *    element map (`_codepress/elements.json`), capturing each PascalCase
 *    component's rendered outer DOM HTML (`html/component--<slug>@<width>.html`)
 *    and sanitized runtime props (`sanitizeProps`).
 * 2. Standalone / interactive capture (`design-kit capture components
 *    [--interactive]`): discovers component exports and CSF 3 `*.stories.*`
 *    files with zero Storybook dependencies, unifies route captures and any
 *    existing `index.json` story rows, optionally bundles a lightweight React
 *    preview host into `preview/` via the repo's Vite or esbuild fallback, and
 *    smoke-checks every entry in headless Chromium so context-coupled
 *    components degrade cleanly to `interactive: false` with static HTML kept.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { ConfigError } from "./config.mjs";
import { globToRegExp, matchFile } from "./glob.mjs";
import { kitText, kitTextJson, visibleText } from "./kit.mjs";
import {
  CssCollector,
  byKey,
  findForbidden,
  forbiddenNeedles,
  kitJson,
  normalizeReactIds,
} from "./pages.mjs";
import { loadPlaywright } from "./playwright.mjs";
import { replicaCheckStatus } from "./replica-check.mjs";
import {
  KIT_REPLICAS_DIR,
  PROJECT_REPLICAS_DIR,
  STAND_INS_GLOBAL,
  createReactNativeSupport,
  ensureEsbuild,
  failingPackageOf,
  withoutLocalPaths,
  fileUsesReactNative,
  importsPackage,
  kitReplicaFolder,
} from "./react-native-preview.mjs";

export const COMPONENTS_SCHEMA_VERSION = 1;
export const DEFAULT_PROPS_MAX_DEPTH = 6;
export const DEFAULT_PROPS_MAX_BYTES = 32 * 1024;
// The overall ceiling matches the backend indexer's limit on components.json.
export const DEFAULT_MAX_COMPONENTS = 5000;
// Per App (`app_slug` group): above the largest App seen in a shared App
// repository (125 components). `packages/ui` and components with no App count
// as one group.
export const DEFAULT_MAX_COMPONENTS_PER_APP = 150;
// Route-time extraction keeps its own per-page cap.
export const DEFAULT_MAX_COMPONENTS_PER_PAGE = 200;
export const DEFAULT_SMOKE_TIMEOUT_MS = 5_000;
// Unpacked bytes all of preview/ may take: leaves room for pages, stories and
// static HTML under the backend's 200 MiB upload limit.
export const DEFAULT_MAX_PREVIEW_BYTES = 200 * 1024 * 1024;
// Pages one group's smoke-check drives at once.
export const DEFAULT_SMOKE_CONCURRENCY = 4;

export const DEFAULT_COMPONENT_INCLUDES = [
  "apps/*/src/components/**/*.{tsx,jsx}",
  "packages/ui/src/**/*.{tsx,jsx}",
  "src/components/**/*.{tsx,jsx}",
  "components/**/*.{tsx,jsx}",
];

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo",
  ".cache",
  "coverage",
  "storybook-static",
  "design-kit",
  "vendor",
]);

const SKIPPED_COMPONENT_NAMES = new Set([
  "Fragment",
  "StrictMode",
  "Suspense",
  "SuspenseList",
  "Profiler",
  "Provider",
  "Consumer",
  "ContextProvider",
  "ContextConsumer",
  "Router",
  "RouterProvider",
  "BrowserRouter",
  "MemoryRouter",
  "HashRouter",
  "StaticRouter",
  "Routes",
  "Route",
  "RenderedRoute",
  "Outlet",
  "DataRoutes",
  "ErrorBoundary",
  "ThemeProvider",
  "QueryClientProvider",
  "HydrationBoundary",
  "MotionConfig",
  "TooltipProvider",
  "ToastProvider",
  "FocusScope",
  "Presence",
  "Portal",
  "Slot",
  "SlotClone",
  "Primitive",
  "NextScript",
  "Head",
  "Html",
  "Main",
]);

/** Matches prop keys whose values must never be serialized into a kit. */
export const SENSITIVE_KEY_RE =
  /(?:token|secret|password|passwd|authorization|cookie|api[-_]?key)/i;

const INTERNAL_PROP_KEYS = new Set(["key", "ref", "__self", "__source"]);
const OMIT = Symbol("OMIT");

// ---------------------------------------------------------------------------
// Naming, paths and prop sanitization (pure, unit-testable)

/** True when `key` looks like a credential or session field. */
export function isSensitivePropKey(key) {
  return SENSITIVE_KEY_RE.test(String(key ?? ""));
}

/** Artifact-safe kebab-case slug (`PricingToggle` -> `pricing-toggle`). */
export function kebabSlug(value) {
  return (
    String(value ?? "")
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "component"
  );
}

/** Artifact-safe component slug, scoped by `appSlug` when present. */
export function componentSlug({ name, appSlug }) {
  const base = kebabSlug(name);
  return appSlug ? `${kebabSlug(appSlug)}--${base}` : base;
}

/** Canonical component id in `components.json` and `kit.mjs`. */
export function componentId(slug) {
  return `component:${slug}`;
}

/** Artifact-safe static HTML path for a component capture at `width`. */
export function componentHtmlFile(slug, width = 1280) {
  return `html/component--${slug}@${width}.html`;
}

/** True when a file name inside `html/` is a component capture. */
export function isComponentHtmlFile(name) {
  return typeof name === "string" && name.startsWith("component--");
}

function humanizeExportName(name) {
  return String(name ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
}

/**
 * Normalize a source path from React `_debugSource`, `_debugStack`, `data-cp`,
 * or the filesystem to a clean repo-relative POSIX path. Returns `""` for
 * `node_modules` or unresolvable virtual URLs.
 */
export function normalizeComponentFilePath(rawPath, repoRoot = null) {
  if (!rawPath || typeof rawPath !== "string") return "";
  let clean = rawPath.trim();
  if (!clean) return "";
  // Strip URL query/hash and Vite `/@fs/` prefix.
  clean = clean.split("?")[0].split("#")[0];
  if (/^https?:\/\//i.test(clean)) {
    try {
      clean = new URL(clean).pathname;
    } catch {
      return "";
    }
  }
  if (clean.startsWith("file://")) {
    try {
      clean = decodeURIComponent(new URL(clean).pathname);
    } catch {
      return "";
    }
  }
  if (clean.startsWith("/@fs/")) clean = clean.slice(4);
  clean = clean.replace(/\\/g, "/");
  if (/(?:^|\/)node_modules\//.test(clean)) return "";
  if (repoRoot) {
    const normRoot = path
      .resolve(repoRoot)
      .replace(/\\/g, "/")
      .replace(/\/+$/, "");
    if (clean.startsWith(`${normRoot}/`)) {
      clean = clean.slice(normRoot.length + 1);
    }
  }
  clean = clean.replace(/^\.\//, "").replace(/^\/+/, "");
  if (clean.startsWith("..") || clean.includes("/../")) return "";
  return clean;
}

/** Infer an App repo slug from a file path (`apps/<slug>/...`) or route name. */
export function inferAppSlug(relFile, routeName = null) {
  const fromFile = /^apps\/([^/]+)\//.exec(String(relFile ?? ""));
  if (
    fromFile &&
    fromFile[1] !== "backend" &&
    !fromFile[1].startsWith("_") &&
    !fromFile[1].startsWith(".")
  ) {
    return fromFile[1];
  }
  const fromRoute = /^([a-z0-9-]+)--/.exec(String(routeName ?? ""));
  if (fromRoute) return fromRoute[1];
  return undefined;
}

/** Infer a component browser group name from story title, app slug, or path. */
export function inferGroup({ file, appSlug, storyTitle } = {}) {
  if (storyTitle && typeof storyTitle === "string") {
    const first = storyTitle.split("/")[0]?.trim();
    if (first) return first;
  }
  if (appSlug) return appSlug;
  const rel = String(file ?? "").replace(/\\/g, "/");
  if (rel.startsWith("packages/ui/")) return "ui";
  const sub = /(?:^|\/)components\/([^/]+)\//.exec(rel);
  if (sub) return sub[1];
  return "Components";
}

function isDomNodeLike(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof globalThis.Node === "function" && value instanceof globalThis.Node)
    return true;
  if (
    typeof value.nodeType === "number" &&
    typeof value.nodeName === "string" &&
    value.nodeType >= 1 &&
    value.nodeType <= 12
  ) {
    return true;
  }
  if (
    value === globalThis ||
    (typeof value.window === "object" && value.window === value)
  ) {
    return true;
  }
  return false;
}

function isReactElementLike(value) {
  if (!value || typeof value !== "object") return false;
  if ("$$typeof" in value) return true;
  if ("_owner" in value && "props" in value && "type" in value) return true;
  if ("stateNode" in value && "memoizedProps" in value && "tag" in value)
    return true;
  return false;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safeFnName(name) {
  const clean = String(name ?? "")
    .replace(/^bound\s+/, "")
    .replace(/[^A-Za-z0-9_$]/g, "")
    .slice(0, 64);
  return clean || "anonymous";
}

/**
 * Sanitize React runtime props from `fiber.memoizedProps`:
 * - keeps JSON-safe primitives, arrays, and plain objects
 * - replaces function props with `{ __cpFn: "<name>" }`
 * - drops DOM nodes, React elements, circular refs, non-plain instances,
 *   React internal keys, and sensitive-named keys (`token`, `secret`,
 *   `password`, `authorization`, `cookie`, `apiKey`)
 * - enforces nesting depth cap (`maxDepth`, default 6) and serialized UTF-8
 *   byte size cap (`maxBytes`, default 32 KiB)
 */
export function sanitizeProps(
  props,
  {
    maxDepth = DEFAULT_PROPS_MAX_DEPTH,
    maxBytes = DEFAULT_PROPS_MAX_BYTES,
  } = {},
) {
  if (!props || typeof props !== "object") return {};

  const maxStringChars = Math.max(256, Math.floor(maxBytes / 2));
  const walk = (value, depth, ancestors) => {
    if (value === null) return null;
    const type = typeof value;
    if (type === "boolean") return value;
    if (type === "number") return Number.isFinite(value) ? value : OMIT;
    if (type === "string") {
      return value.length > maxStringChars
        ? value.slice(0, maxStringChars)
        : value;
    }
    if (type === "function") {
      return { __cpFn: safeFnName(value.name) };
    }
    if (type !== "object") return OMIT;
    if (isDomNodeLike(value) || isReactElementLike(value)) return OMIT;
    if (ancestors.has(value)) return OMIT;

    if (value instanceof Date) {
      const time = value.getTime();
      return Number.isFinite(time) ? value.toISOString() : OMIT;
    }

    if (depth >= maxDepth) return OMIT;

    if (Array.isArray(value)) {
      ancestors.add(value);
      const out = [];
      const limit = Math.min(value.length, 200);
      for (let i = 0; i < limit; i += 1) {
        const item = walk(value[i], depth + 1, ancestors);
        if (item !== OMIT) out.push(item);
      }
      ancestors.delete(value);
      // If the source array was non-empty and every item was dropped (for
      // example an array of React elements as `children`), drop the array too.
      if (value.length > 0 && out.length === 0) return OMIT;
      return out;
    }

    if (!isPlainObject(value)) return OMIT;

    ancestors.add(value);
    const out = {};
    let kept = 0;
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (INTERNAL_PROP_KEYS.has(key)) continue;
      if (isSensitivePropKey(key)) continue;
      let child;
      try {
        child = value[key];
      } catch {
        continue;
      }
      const clean = walk(child, depth + 1, ancestors);
      if (clean !== OMIT) {
        out[key] = clean;
        kept += 1;
      }
    }
    ancestors.delete(value);
    if (depth > 0 && kept === 0 && Object.keys(value).length > 0) return OMIT;
    return out;
  };

  const ancestors = new Set([props]);
  const result = {};
  for (const key of Object.keys(props).sort()) {
    if (INTERNAL_PROP_KEYS.has(key)) continue;
    if (isSensitivePropKey(key)) continue;
    let raw;
    try {
      raw = props[key];
    } catch {
      continue;
    }
    const clean = walk(raw, 1, ancestors);
    if (clean !== OMIT) result[key] = clean;
  }

  return enforcePropsByteCap(result, maxBytes);
}

function byteSize(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * Guarantees `JSON.stringify(obj)` fits within `maxBytes` UTF-8 bytes by
 * dropping the largest top-level keys first.
 */
function enforcePropsByteCap(obj, maxBytes) {
  if (byteSize(obj) <= maxBytes) return obj;
  const entries = Object.entries(obj).map(([key, value]) => ({
    key,
    value,
    size: byteSize({ [key]: value }),
  }));
  // Keep smaller, more informative props (labels, flags, ids) before huge blobs.
  entries.sort((a, b) => a.size - b.size || (a.key < b.key ? -1 : 1));
  const out = {};
  for (const { key, value } of entries) {
    const candidate = { ...out, [key]: value };
    if (byteSize(candidate) <= maxBytes) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Decode CodePress `_codepress/elements.json` (v3, v4, or v5) into a flat map
 * `{ [cpId]: { file, component, root } }` for browser component attribution.
 */
export function decodeCpElementsMap(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  if (raw.version === 5 && Array.isArray(raw.strings) && raw.files) {
    const strings = raw.strings;
    for (const [file, info] of Object.entries(raw.files)) {
      for (const entry of info?.elements ?? []) {
        if (!Array.isArray(entry) || entry.length < 6) continue;
        const [line, col, , , , compIdx] = entry;
        const component = compIdx >= 0 ? strings[compIdx] : null;
        if (!component) continue;
        const id = createHash("sha1")
          .update(`${file}:${line}:${col}`)
          .digest("hex")
          .slice(0, 8);
        out[id] = { file, component };
      }
    }
    return Object.keys(out).length ? out : null;
  }
  if (raw.version === 4 && raw.files) {
    for (const [file, info] of Object.entries(raw.files)) {
      const comps = info?.components ?? [];
      for (const [id, entry] of Object.entries(info?.elements ?? {})) {
        const component =
          typeof entry?.in === "number" ? comps[entry.in] : null;
        if (component) out[id] = { file, component };
      }
    }
    return Object.keys(out).length ? out : null;
  }
  // v1-v3 flat map
  const source =
    raw.elements && typeof raw.elements === "object" ? raw.elements : raw;
  for (const [id, entry] of Object.entries(source)) {
    if (entry && typeof entry === "object" && entry.file && entry.component) {
      out[id] = { file: entry.file, component: entry.component };
    }
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------------------
// Browser-side fiber & data-cp extractor (evaluated inside Playwright)

/**
 * Self-contained browser evaluator for `page.evaluate(extractComponentsFromPage, args)`.
 * Walks the rendered React fiber tree and optional `data-cp` map to extract
 * every visible PascalCase component's name, source file hint, outer DOM HTML,
 * image URLs, and sanitized runtime props.
 */
export function extractComponentsFromPage({
  appOrigin,
  cpElementMap = null,
  maxDepth = 6,
  maxBytes = 32768,
  maxComponents = 100,
}) {
  const SKIP = new Set([
    "Fragment",
    "StrictMode",
    "Suspense",
    "SuspenseList",
    "Profiler",
    "Provider",
    "Consumer",
    "ContextProvider",
    "ContextConsumer",
    "Router",
    "RouterProvider",
    "BrowserRouter",
    "MemoryRouter",
    "HashRouter",
    "StaticRouter",
    "Routes",
    "Route",
    "RenderedRoute",
    "Outlet",
    "DataRoutes",
    "ErrorBoundary",
    "ThemeProvider",
    "QueryClientProvider",
    "HydrationBoundary",
    "MotionConfig",
    "TooltipProvider",
    "ToastProvider",
    "FocusScope",
    "Presence",
    "Portal",
    "Slot",
    "SlotClone",
    "Primitive",
    "NextScript",
    "Head",
    "Html",
    "Main",
  ]);
  const SENSITIVE =
    /(?:token|secret|password|passwd|authorization|cookie|api[-_]?key)/i;
  const INTERNAL = new Set(["key", "ref", "__self", "__source"]);
  const PASCAL = /^[A-Z][A-Za-z0-9_$]+$/;
  const OMIT_VAL = {};
  const encoder = new TextEncoder();

  const utf8Bytes = (v) => encoder.encode(JSON.stringify(v)).length;

  const safeName = (raw) => {
    const clean = String(raw || "")
      .replace(/^bound\s+/, "")
      .replace(/[^A-Za-z0-9_$]/g, "")
      .slice(0, 64);
    return clean || "anonymous";
  };

  const isNode = (v) =>
    v &&
    typeof v === "object" &&
    ((typeof Node === "function" && v instanceof Node) ||
      (typeof v.nodeType === "number" &&
        typeof v.nodeName === "string" &&
        v.nodeType >= 1 &&
        v.nodeType <= 12) ||
      v === window ||
      v === document);

  const isReactObj = (v) =>
    v &&
    typeof v === "object" &&
    ("$$typeof" in v ||
      ("_owner" in v && "props" in v && "type" in v) ||
      ("stateNode" in v && "memoizedProps" in v && "tag" in v));

  const isPlain = (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  };

  const cleanProps = (props) => {
    if (!props || typeof props !== "object") return {};
    const maxStr = Math.max(256, Math.floor(maxBytes / 2));
    const walk = (val, depth, ancestors) => {
      if (val === null) return null;
      const t = typeof val;
      if (t === "boolean") return val;
      if (t === "number") return Number.isFinite(val) ? val : OMIT_VAL;
      if (t === "string")
        return val.length > maxStr ? val.slice(0, maxStr) : val;
      if (t === "function") return { __cpFn: safeName(val.name) };
      if (t !== "object") return OMIT_VAL;
      if (isNode(val) || isReactObj(val)) return OMIT_VAL;
      if (ancestors.has(val)) return OMIT_VAL;
      if (val instanceof Date) {
        const ms = val.getTime();
        return Number.isFinite(ms) ? val.toISOString() : OMIT_VAL;
      }
      if (depth >= maxDepth) return OMIT_VAL;
      if (Array.isArray(val)) {
        ancestors.add(val);
        const arr = [];
        const lim = Math.min(val.length, 200);
        for (let i = 0; i < lim; i += 1) {
          const item = walk(val[i], depth + 1, ancestors);
          if (item !== OMIT_VAL) arr.push(item);
        }
        ancestors.delete(val);
        if (val.length > 0 && arr.length === 0) return OMIT_VAL;
        return arr;
      }
      if (!isPlain(val)) return OMIT_VAL;
      ancestors.add(val);
      const out = {};
      let kept = 0;
      const keys = Object.keys(val).sort();
      for (const k of keys) {
        if (INTERNAL.has(k) || SENSITIVE.test(k)) continue;
        let child;
        try {
          child = val[k];
        } catch {
          continue;
        }
        const c = walk(child, depth + 1, ancestors);
        if (c !== OMIT_VAL) {
          out[k] = c;
          kept += 1;
        }
      }
      ancestors.delete(val);
      if (depth > 0 && kept === 0 && Object.keys(val).length > 0)
        return OMIT_VAL;
      return out;
    };

    const ancestors = new Set([props]);
    const out = {};
    for (const k of Object.keys(props).sort()) {
      if (INTERNAL.has(k) || SENSITIVE.test(k)) continue;
      let raw;
      try {
        raw = props[k];
      } catch {
        continue;
      }
      const c = walk(raw, 1, ancestors);
      if (c !== OMIT_VAL) out[k] = c;
    }
    if (utf8Bytes(out) <= maxBytes) return out;
    const entries = Object.entries(out)
      .map(([k, v]) => ({ k, v, s: utf8Bytes({ [k]: v }) }))
      .sort((a, b) => a.s - b.s || (a.k < b.k ? -1 : 1));
    const capped = {};
    for (const { k, v } of entries) {
      const next = { ...capped, [k]: v };
      if (utf8Bytes(next) <= maxBytes) capped[k] = v;
    }
    return capped;
  };

  const fiberName = (fiber) => {
    const type = fiber?.type ?? fiber?.elementType;
    if (!type || typeof type === "string") return null;
    if (typeof type === "function")
      return type.displayName || type.name || null;
    if (typeof type === "object") {
      if (type.displayName) return type.displayName;
      if (type.render)
        return type.render.displayName || type.render.name || null;
      if (type.type) return type.type.displayName || type.type.name || null;
    }
    return null;
  };

  const fiberSourceFile = (fiber) => {
    if (fiber?._debugSource?.fileName)
      return String(fiber._debugSource.fileName);
    const stack =
      typeof fiber?._debugStack === "string"
        ? fiber._debugStack
        : typeof fiber?._debugStack?.stack === "string"
          ? fiber._debugStack.stack
          : "";
    if (stack) {
      for (const line of stack.split("\n")) {
        const m = line
          .trim()
          .match(
            /^at\s+(?:.+?\s+\()?((?:https?:\/\/|\/)[^\s)]+):(\d+):(\d+)\)?$/,
          );
        const url = m?.[1];
        if (!url) continue;
        if (/node_modules\/(react|react-dom|scheduler)\//.test(url)) continue;
        return url;
      }
    }
    return "";
  };

  const findHostElements = (fiber, out = [], limit = 6) => {
    if (!fiber || out.length >= limit) return out;
    let cur = fiber.child;
    while (cur && out.length < limit) {
      if (cur.stateNode instanceof Element) {
        out.push(cur.stateNode);
      } else {
        findHostElements(cur, out, limit);
      }
      cur = cur.sibling;
    }
    return out;
  };

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };

  const serializeElements = (elements) => {
    const images = [];
    const htmlParts = [];
    for (const el of elements) {
      const clone = el.cloneNode(true);
      clone
        .querySelectorAll(
          "script, noscript, style, link, template, [data-kit-capture]",
        )
        .forEach((n) => n.remove());
      clone
        .querySelectorAll("img[src], image[href], source[src]")
        .forEach((n) => {
          const attr = n.tagName.toLowerCase() === "image" ? "href" : "src";
          const raw = n.getAttribute(attr);
          if (!raw || raw.startsWith("data:")) return;
          try {
            const url = new URL(raw, document.baseURI).href;
            n.setAttribute(attr, url);
            images.push(url);
          } catch {
            // keep as-is
          }
        });
      clone
        .querySelectorAll("[srcset]")
        .forEach((n) => n.removeAttribute("srcset"));
      clone
        .querySelectorAll("iframe[src]")
        .forEach((n) => n.removeAttribute("src"));
      for (const node of [clone, ...clone.querySelectorAll("*")]) {
        const sorted = [...node.attributes]
          .map(({ name, value }) => [name, value])
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        for (const [name] of sorted) node.removeAttribute(name);
        for (const [name, value] of sorted) node.setAttribute(name, value);
      }
      clone.querySelectorAll("[href]").forEach((n) => {
        const href = n.getAttribute("href");
        if (href && href.startsWith(appOrigin))
          n.setAttribute("href", href.slice(appOrigin.length) || "/");
      });
      htmlParts.push(clone.outerHTML);
    }
    return { html: htmlParts.join("\n"), images };
  };

  // Discover fiber roots from React containers or any host element's fiber.
  const roots = new Set();
  const inspectElForRoot = (el) => {
    if (!el || typeof el !== "object") return;
    for (const key of Object.keys(el)) {
      if (key.startsWith("__reactContainer$")) {
        const container = el[key];
        const root =
          container?.stateNode?.current ?? container?.current ?? container;
        if (root && typeof root === "object") roots.add(root);
      } else if (
        key.startsWith("__reactFiber$") ||
        key.startsWith("__reactInternalInstance$")
      ) {
        let cur = el[key];
        let steps = 0;
        while (cur?.return && steps < 200) {
          cur = cur.return;
          steps += 1;
        }
        if (cur) roots.add(cur);
      }
    }
  };
  inspectElForRoot(document.getElementById("root"));
  inspectElForRoot(document.getElementById("__next"));
  inspectElForRoot(document.body);
  if (!roots.size) {
    const candidates = document.body ? document.body.querySelectorAll("*") : [];
    for (let i = 0; i < candidates.length && !roots.size && i < 200; i += 1) {
      inspectElForRoot(candidates[i]);
    }
  }

  const found = new Map();
  const record = ({ name, file, html, images, props, width, height }) => {
    if (!name || !PASCAL.test(name) || SKIP.has(name)) return;
    if (!html || !html.trim()) return;
    const key = `${file || ""}::${name}`;
    const existing = found.get(key);
    const propCount = Object.keys(props ?? {}).length;
    if (
      !existing ||
      (propCount > Object.keys(existing.props ?? {}).length &&
        html.length >= existing.html.length * 0.5)
    ) {
      found.set(key, { name, file, html, images, props, width, height });
    }
  };

  const visited = new Set();
  const walkFiber = (fiber) => {
    if (!fiber || visited.has(fiber) || found.size >= maxComponents) return;
    visited.add(fiber);

    const rawName = fiberName(fiber);
    const hostEls = rawName ? findHostElements(fiber, [], 6) : [];
    const visibleEls = hostEls.filter(isVisible);

    let name = rawName;
    let file = fiberSourceFile(fiber);

    // Enrich with data-cp map or codepress-data-fp from the first host element.
    const firstEl = visibleEls[0];
    if (firstEl) {
      const cpId = firstEl.getAttribute("data-cp");
      if (cpId && cpElementMap && cpElementMap[cpId]) {
        const mapped = cpElementMap[cpId];
        if (!file && mapped.file) file = mapped.file;
        if ((!name || !PASCAL.test(name)) && mapped.component) {
          name = mapped.component;
        }
      }
      if (!file) {
        const fp = firstEl.getAttribute("codepress-data-fp");
        if (fp) file = fp.replace(/:\d+(?::\d+)?$/, "");
      }
    }

    if (
      name &&
      PASCAL.test(name) &&
      !SKIP.has(name) &&
      visibleEls.length > 0 &&
      !/node_modules\//.test(file)
    ) {
      // Skip the root App wrapper if it covers the entire document body and
      // other child components exist — keep named sub-components cleanly,
      // unless it's explicitly named something other than App.
      const rect = firstEl.getBoundingClientRect();
      const isTrivialAppShell =
        name === "App" &&
        firstEl.parentElement === document.getElementById("root");
      if (!isTrivialAppShell) {
        const serialized = serializeElements(visibleEls);
        const props = cleanProps(fiber.memoizedProps);
        record({
          name,
          file,
          html: serialized.html,
          images: serialized.images,
          props,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    }

    if (fiber.child) walkFiber(fiber.child);
    if (fiber.sibling) walkFiber(fiber.sibling);
  };

  for (const root of roots) walkFiber(root);

  // Fallback / supplement: if a `data-cp` map is available and the bundle
  // minified component names so fiberName missed them, scan `[data-cp]` roots.
  if (cpElementMap) {
    const seenCpComponents = new Set();
    for (const el of document.querySelectorAll("[data-cp]")) {
      if (found.size >= maxComponents) break;
      const cpId = el.getAttribute("data-cp");
      const entry = cpId ? cpElementMap[cpId] : null;
      if (!entry?.component || !PASCAL.test(entry.component)) continue;
      if (SKIP.has(entry.component) || entry.component === "App") continue;
      const compKey = `${entry.file || ""}::${entry.component}`;
      if (seenCpComponents.has(compKey) || found.has(compKey)) continue;
      if (!isVisible(el)) continue;
      seenCpComponents.add(compKey);

      // Grab runtime props from nearest composite fiber ancestor if present.
      let props = {};
      for (const k of Object.keys(el)) {
        if (k.startsWith("__reactFiber$")) {
          let cur = el[k]?.return;
          let steps = 0;
          while (cur && steps < 10) {
            if (
              typeof cur.type === "function" ||
              typeof cur.type === "object"
            ) {
              props = cleanProps(cur.memoizedProps);
              break;
            }
            cur = cur.return;
            steps += 1;
          }
          break;
        }
      }
      const rect = el.getBoundingClientRect();
      const serialized = serializeElements([el]);
      record({
        name: entry.component,
        file: entry.file || "",
        html: serialized.html,
        images: serialized.images,
        props,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }
  }

  return [...found.values()];
}

// ---------------------------------------------------------------------------
// Source component & CSF 3 story discovery (zero Storybook packages)

const STORY_FILE_RE = /\.stories\.(?:tsx|jsx|ts|js)$/;
const TEST_FILE_RE = /\.(?:test|spec|d)\.(?:tsx|jsx|ts|js)$/;
const COMPONENT_FILE_RE = /\.(?:tsx|jsx)$/;

function walkFiles(rootDir, currentDir = rootDir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (
        IGNORED_DIRS.has(entry.name) ||
        entry.name.startsWith(".") ||
        entry.name.startsWith("_")
      ) {
        continue;
      }
      // Skip apps/backend in App repos.
      if (path.basename(currentDir) === "apps" && entry.name === "backend") {
        continue;
      }
      walkFiles(rootDir, path.join(currentDir, entry.name), out);
    } else if (entry.isFile()) {
      const full = path.join(currentDir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      out.push(rel);
    }
  }
  return out;
}

/**
 * Parse exported PascalCase React components from a `.tsx` or `.jsx` source
 * file without requiring Babel/TypeScript AST dependencies.
 */
export function parseComponentExports(source, filePath = "") {
  const exports = [];
  const seen = new Set();
  const add = (name, exportName) => {
    if (!name || !/^[A-Z][A-Za-z0-9_$]+$/.test(name)) return;
    // Skip ALL_CAPS constants unless explicitly matched to the file name.
    const fileStem = path
      .basename(filePath)
      .replace(/\.(?:tsx|jsx|ts|js)$/, "");
    if (/^[A-Z0-9_]+$/.test(name) && name !== fileStem) return;
    if (SKIPPED_COMPONENT_NAMES.has(name)) return;
    const key = `${exportName}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    exports.push({ name, export: exportName });
  };

  // Strip block comments and line comments (lightweight; avoids false matches in JSDoc).
  const cleaned = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

  // Default exports
  const defaultFn = cleaned.match(
    /\bexport\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Z][A-Za-z0-9_$]*)/,
  );
  if (defaultFn) {
    add(defaultFn[1], "default");
  } else {
    const defaultWrap = cleaned.match(
      /\bexport\s+default\s+(?:React\.)?(?:memo|forwardRef)\s*(?:<[^>]*>)?\s*\(\s*(?:function\s+)?([A-Z][A-Za-z0-9_$]*)/,
    );
    if (defaultWrap) {
      add(defaultWrap[1], "default");
    } else {
      const defaultIdent = cleaned.match(
        /\bexport\s+default\s+([A-Z][A-Za-z0-9_$]*)\s*(?:;|$)/m,
      );
      if (defaultIdent) {
        add(defaultIdent[1], "default");
      } else if (/\bexport\s+default\b/.test(cleaned) && filePath) {
        const stem = path
          .basename(filePath)
          .replace(/\.(?:tsx|jsx|ts|js)$/, "");
        const pascal = stem
          .split(/[^A-Za-z0-9]+/)
          .filter(Boolean)
          .map((s) => s[0].toUpperCase() + s.slice(1))
          .join("");
        if (/^[A-Z][A-Za-z0-9_$]+$/.test(pascal) && pascal !== "Index") {
          add(pascal, "default");
        }
      }
    }
  }

  // Named function / class exports
  for (const m of cleaned.matchAll(
    /\bexport\s+(?:async\s+)?(?:function|class)\s+([A-Z][A-Za-z0-9_$]*)\b/g,
  )) {
    add(m[1], m[1]);
  }

  // Named const component exports (arrow functions, forwardRef, memo, React.FC)
  for (const m of cleaned.matchAll(
    /\bexport\s+const\s+([A-Z][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:(?:React\.)?(?:forwardRef|memo)\b|\(|async\s*\(|[A-Z][A-Za-z0-9_$]*\s*(?:;|$))/gm,
  )) {
    add(m[1], m[1]);
  }

  // Re-export / grouped export statements: `export { Foo, Bar as Baz }` (not `export type`)
  for (const m of cleaned.matchAll(
    /\bexport\s+(?!type\b)\{([^}]+)\}(?!\s*from\b)/g,
  )) {
    for (const part of m[1].split(",")) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.startsWith("type ")) continue;
      const asMatch = trimmed.match(
        /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/,
      );
      if (!asMatch) continue;
      const exported = asMatch[2] || asMatch[1];
      if (exported === "default") {
        add(asMatch[1], "default");
      } else if (/^[A-Z][A-Za-z0-9_$]+$/.test(exported)) {
        // Ensure it wasn't just a type/interface/enum declaration
        const local = asMatch[1];
        const isTypeOnly = new RegExp(
          `\\b(?:type|interface|enum)\\s+${local}\\b`,
        ).test(cleaned);
        if (!isTypeOnly) add(exported, exported);
      }
    }
  }

  return exports;
}

/**
 * Parse a CSF 3 (or CSF 2) `*.stories.{tsx,jsx,ts,js}` file with zero
 * Storybook dependencies. Returns meta title, target component info, and the
 * list of exported story variants.
 */
export function parseCsfStoryFile(source, relStoryFile, rootDir) {
  const cleaned = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

  const titleMatch = cleaned.match(/\btitle\s*:\s*["'`]([^"'`]+)["'`]/);
  const title = titleMatch?.[1] ?? null;
  const compMatch = cleaned.match(/\bcomponent\s*:\s*([A-Z][A-Za-z0-9_$]*)\b/);
  const componentIdent = compMatch?.[1] ?? null;

  // Resolve where `componentIdent` was imported from, if imported locally.
  let componentFile = null;
  let componentExport = componentIdent ?? "default";
  if (componentIdent) {
    const importRe = new RegExp(
      `import\\s+(?:(${componentIdent})|\\{[^}]*\\b(?:([A-Za-z0-9_$]+)\\s+as\\s+)?(${componentIdent})\\b[^}]*\\})\\s+from\\s+["']([^"']+)["']`,
    );
    const imp = cleaned.match(importRe);
    if (imp) {
      const specifier = imp[4];
      const isDefault = Boolean(imp[1]);
      componentExport = isDefault ? "default" : imp[2] || imp[3];
      if (specifier.startsWith(".")) {
        const base = path.resolve(
          rootDir,
          path.dirname(relStoryFile),
          specifier,
        );
        for (const ext of [
          "",
          ".tsx",
          ".jsx",
          ".ts",
          ".js",
          "/index.tsx",
          "/index.jsx",
        ]) {
          const candidate = `${base}${ext}`;
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            componentFile = path
              .relative(rootDir, candidate)
              .replace(/\\/g, "/");
            break;
          }
        }
      }
    }
  }

  const stories = [];
  const seen = new Set();
  for (const m of cleaned.matchAll(
    /\bexport\s+(?:const|function)\s+([A-Z][A-Za-z0-9_$]*)\b/g,
  )) {
    const exportName = m[1];
    if (exportName === "default" || exportName.startsWith("__")) continue;
    if (seen.has(exportName)) continue;
    seen.add(exportName);
    stories.push({
      name: kebabSlug(exportName),
      label: humanizeExportName(exportName),
      story_export: exportName,
      story_file: relStoryFile,
    });
  }

  const inferredName =
    componentIdent ||
    title?.split("/").pop()?.trim() ||
    path
      .basename(relStoryFile)
      .replace(STORY_FILE_RE, "")
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((s) => s[0].toUpperCase() + s.slice(1))
      .join("");

  return {
    name: inferredName,
    title,
    componentFile,
    componentExport,
    storyFile: relStoryFile,
    variants: stories,
  };
}

/**
 * Discover components and CSF 3 stories from disk under `rootDir`.
 */
export function discoverSourceComponents(
  rootDir,
  { include = null, exclude = [] } = {},
) {
  const allFiles = walkFiles(rootDir).sort();
  const includeGlobs = (
    include?.length ? include : DEFAULT_COMPONENT_INCLUDES
  ).map(globToRegExp);
  const excludeGlobs = (exclude ?? []).map(globToRegExp);
  const isExcluded = (rel) =>
    TEST_FILE_RE.test(rel) || excludeGlobs.some((re) => matchFile(re, rel));

  const components = [];
  const stories = [];

  for (const rel of allFiles) {
    if (isExcluded(rel)) continue;
    if (STORY_FILE_RE.test(rel)) {
      const source = fs.readFileSync(path.join(rootDir, rel), "utf8");
      const parsed = parseCsfStoryFile(source, rel, rootDir);
      if (parsed.variants.length) stories.push(parsed);
      continue;
    }
    if (!COMPONENT_FILE_RE.test(rel)) continue;
    if (!includeGlobs.some((re) => matchFile(re, rel))) continue;
    const source = fs.readFileSync(path.join(rootDir, rel), "utf8");
    const foundExports = parseComponentExports(source, rel);
    for (const exp of foundExports) {
      const appSlug = inferAppSlug(rel);
      components.push({
        name: exp.name,
        file: rel,
        export: exp.export,
        ...(appSlug ? { app_slug: appSlug } : {}),
        group: inferGroup({ file: rel, appSlug }),
      });
    }
  }

  return { components, stories };
}

// ---------------------------------------------------------------------------
// Unifying route captures, source components, CSF 3 stories, and index.json

/**
 * Assign deterministic, collision-free slugs and ids to unified component entries.
 */
function assignIds(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const base = componentSlug({ name: entry.name, appSlug: entry.app_slug });
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const used = new Set();
  for (const entry of entries) {
    let slug = componentSlug({ name: entry.name, appSlug: entry.app_slug });
    if ((counts.get(slug) ?? 0) > 1 && entry.file) {
      const dirHint = kebabSlug(
        path.dirname(entry.file).split("/").slice(-1)[0] || "",
      );
      if (dirHint && dirHint !== "components" && dirHint !== "src") {
        slug = `${dirHint}--${slug}`;
      }
    }
    let candidate = slug;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${slug}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    entry._slug = candidate;
    entry.id = componentId(candidate);
  }
  return entries;
}

/**
 * Unify route-extracted components, discovered source components, CSF 3 story
 * files, and existing Storybook `index.json` rows into one `components.json`
 * array.
 */
export function unifyComponents({
  routeComponents = [],
  sourceComponents = [],
  csfStories = [],
  storyRows = [],
} = {}) {
  const byFileAndName = new Map();
  const byName = new Map();
  const entries = [];

  const indexEntry = (entry) => {
    entries.push(entry);
    if (entry.file) {
      byFileAndName.set(`${entry.file}::${entry.name}`, entry);
    }
    const list = byName.get(entry.name) ?? [];
    list.push(entry);
    byName.set(entry.name, list);
  };

  // 1. Seed from source-discovered components (best file + export accuracy).
  for (const src of sourceComponents) {
    indexEntry({
      id: src.id || "",
      name: src.name,
      file: src.file || "",
      export: src.export || src.name,
      ...(src.app_slug ? { app_slug: src.app_slug } : {}),
      group: src.group || inferGroup({ file: src.file, appSlug: src.app_slug }),
      variants: [],
      interactive: false,
      static_html: null,
    });
  }

  // 2. Merge route-extracted components (adds real runtime props + static HTML).
  for (const rc of routeComponents) {
    let target = rc.file
      ? byFileAndName.get(`${rc.file}::${rc.name}`)
      : undefined;
    if (!target) {
      const candidates = byName.get(rc.name) ?? [];
      if (candidates.length === 1) {
        target = candidates[0];
      } else if (candidates.length > 1 && rc.app_slug) {
        target = candidates.find((c) => c.app_slug === rc.app_slug);
      }
    }
    if (target) {
      if (rc.props && Object.keys(rc.props).length) {
        target.props = rc.props;
      }
      if (rc.static_html) {
        target.static_html = rc.static_html;
      }
      if (rc.native_stand_ins?.length) {
        target.native_stand_ins = rc.native_stand_ins;
      }
      if (rc.css) target.css = rc.css;
      if (rc.routes?.length) {
        target.routes = [
          ...new Set([...(target.routes ?? []), ...rc.routes]),
        ].sort();
      }
      if (rc.widths?.length) {
        target.widths = [
          ...new Set([...(target.widths ?? []), ...rc.widths]),
        ].sort((a, b) => b - a);
      }
      if (rc.variants?.length) {
        for (const v of rc.variants) {
          if (
            !target.variants.some(
              (x) => x.name === v.name && x.width === v.width,
            )
          ) {
            target.variants.push(v);
          }
        }
      }
      if (rc.interactive && !target.interactive) {
        target.interactive = true;
        if (rc.preview_entry) target.preview_entry = rc.preview_entry;
      }
    } else {
      const appSlug = rc.app_slug ?? inferAppSlug(rc.file, rc.routes?.[0]);
      indexEntry({
        id: rc.id || "",
        name: rc.name,
        file: rc.file || "",
        export: rc.export || rc.name,
        ...(appSlug ? { app_slug: appSlug } : {}),
        group: rc.group || inferGroup({ file: rc.file, appSlug }),
        ...(rc.props && Object.keys(rc.props).length
          ? { props: rc.props }
          : {}),
        variants: Array.isArray(rc.variants) ? [...rc.variants] : [],
        interactive: Boolean(rc.interactive),
        static_html: rc.static_html ?? null,
        ...(rc.preview_entry ? { preview_entry: rc.preview_entry } : {}),
        ...(rc.native_stand_ins?.length
          ? { native_stand_ins: rc.native_stand_ins }
          : {}),
        ...(rc.css ? { css: rc.css } : {}),
        ...(rc.routes?.length ? { routes: [...rc.routes] } : {}),
        ...(rc.widths?.length ? { widths: [...rc.widths] } : {}),
      });
    }
  }

  // 3. Merge CSF 3 story files (native variants, zero Storybook packages).
  for (const story of csfStories) {
    let target = story.componentFile
      ? byFileAndName.get(`${story.componentFile}::${story.name}`)
      : undefined;
    if (!target) {
      const candidates = byName.get(story.name) ?? [];
      if (candidates.length === 1) target = candidates[0];
    }
    if (target) {
      if (story.title) {
        target.group = inferGroup({
          file: target.file,
          appSlug: target.app_slug,
          storyTitle: story.title,
        });
      }
      for (const v of story.variants) {
        if (
          !target.variants.some(
            (x) => x.name === v.name && x.story_export === v.story_export,
          )
        ) {
          target.variants.push(v);
        }
      }
    } else {
      const relFile = story.componentFile || story.storyFile;
      const appSlug = inferAppSlug(relFile);
      indexEntry({
        id: "",
        name: story.name,
        file: relFile,
        export: story.componentExport || story.name,
        ...(appSlug ? { app_slug: appSlug } : {}),
        group: inferGroup({
          file: relFile,
          appSlug,
          storyTitle: story.title,
        }),
        variants: [...story.variants],
        interactive: false,
        static_html: null,
      });
    }
  }

  // 4. Unify existing Storybook `index.json` story rows.
  const storiesByComp = new Map();
  for (const row of storyRows ?? []) {
    if (!row || typeof row !== "object" || !row.id) continue;
    const compName =
      row.component ||
      String(row.title ?? "")
        .split("/")
        .pop()
        ?.trim() ||
      null;
    if (!compName) continue;
    const list = storiesByComp.get(compName) ?? [];
    list.push(row);
    storiesByComp.set(compName, list);
  }
  for (const [compName, rows] of storiesByComp) {
    const first = rows[0];
    const storySource = normalizeComponentFilePath(first.source_file || "");
    const candidates = byName.get(compName) ?? [];
    let target = candidates.length === 1 ? candidates[0] : undefined;
    if (!target && storySource) {
      const dir = path.dirname(storySource);
      target = candidates.find((c) => path.dirname(c.file) === dir);
    }
    const storyVariants = rows.map((row) => ({
      name: kebabSlug(
        row.name || row.id.split("--").pop()?.replace(/@\d+$/, "") || "default",
      ),
      label: row.name || "Default",
      width: row.width,
      story_id: row.id,
      static_html: row.file,
    }));
    if (target) {
      if (!target.static_html && first.file) {
        target.static_html = first.file;
        target.css = target.css || "css/stories.css";
      }
      for (const v of storyVariants) {
        if (
          !target.variants.some(
            (x) =>
              x.story_id === v.story_id ||
              (x.name === v.name && x.width === v.width),
          )
        ) {
          target.variants.push(v);
        }
      }
    } else {
      const appSlug = inferAppSlug(storySource);
      indexEntry({
        id: "",
        name: compName,
        file: storySource,
        export: compName,
        ...(appSlug ? { app_slug: appSlug } : {}),
        group: inferGroup({
          file: storySource,
          appSlug,
          storyTitle: first.title,
        }),
        variants: storyVariants,
        interactive: false,
        static_html: first.file ?? null,
        css: "css/stories.css",
      });
    }
  }

  assignIds(entries);

  // Ensure every entry has clean, deterministic fields and at least a default
  // variant when a static capture exists.
  const final = entries
    .map((entry) => {
      const slug = entry._slug;
      const variants = entry.variants.length
        ? entry.variants
        : entry.static_html
          ? [
              {
                name: "default",
                label: "Default",
                ...(entry.widths?.[0] ? { width: entry.widths[0] } : {}),
                static_html: entry.static_html,
              },
            ]
          : [{ name: "default", label: "Default" }];
      const clean = {
        id: entry.id,
        name: entry.name,
        file: entry.file,
        export: entry.export,
        ...(entry.app_slug ? { app_slug: entry.app_slug } : {}),
        group: entry.group,
        ...(entry.props && Object.keys(entry.props).length
          ? { props: entry.props }
          : {}),
        variants,
        interactive: Boolean(entry.interactive),
        static_html: entry.static_html ?? null,
        ...(entry.preview_entry ? { preview_entry: entry.preview_entry } : {}),
        ...(entry.interactive_reason
          ? { interactive_reason: entry.interactive_reason }
          : {}),
        ...(entry.native_stand_ins?.length
          ? { native_stand_ins: entry.native_stand_ins }
          : {}),
        ...(entry.css ? { css: entry.css } : {}),
        ...(entry.routes?.length ? { routes: entry.routes } : {}),
        ...(entry.widths?.length ? { widths: entry.widths } : {}),
      };
      Object.defineProperty(clean, "_slug", {
        value: slug,
        enumerable: false,
        configurable: true,
      });
      return clean;
    })
    .sort(byKey((c) => c.id));

  return final;
}

// ---------------------------------------------------------------------------
// Per-App groups and caps

/**
 * The App group a component belongs to: its `app_slug` (or the App its file
 * sits in), or `""` for `packages/ui` and anything outside an App.
 */
export function componentAppGroup(comp) {
  return comp?.app_slug || inferAppSlug(comp?.file) || "";
}

/** Bucket components by App group, groups and members sorted by id. */
function groupByApp(components) {
  const groups = new Map();
  for (const comp of [...components].sort(byKey((c) => c.id))) {
    const key = componentAppGroup(comp);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(comp);
  }
  return new Map([...groups.entries()].sort(byKey(([key]) => key)));
}

/**
 * Keep at most `maxPerApp` components of each App group, then at most
 * `maxTotal` overall, shared round-robin across groups (groups and members in
 * id order) so a ceiling never hands everything to the first Apps
 * alphabetically. Returns the kept components in id order and each group that
 * lost components.
 */
export function capComponentsPerApp(
  components,
  {
    maxPerApp = DEFAULT_MAX_COMPONENTS_PER_APP,
    maxTotal = DEFAULT_MAX_COMPONENTS,
  } = {},
) {
  const groups = groupByApp(components);
  const perApp = [...groups.entries()].map(([key, members]) => ({
    key,
    total: members.length,
    members: members.slice(0, Math.max(0, maxPerApp)),
  }));
  const kept = [];
  const remaining = perApp.reduce((n, g) => n + g.members.length, 0);
  if (remaining <= maxTotal) {
    for (const g of perApp) kept.push(...g.members);
  } else {
    const cursors = perApp.map(() => 0);
    let progressed = true;
    while (kept.length < maxTotal && progressed) {
      progressed = false;
      for (let i = 0; i < perApp.length && kept.length < maxTotal; i += 1) {
        if (cursors[i] < perApp[i].members.length) {
          kept.push(perApp[i].members[cursors[i]]);
          cursors[i] += 1;
          progressed = true;
        }
      }
    }
  }
  const keptByGroup = new Map();
  for (const comp of kept) {
    const key = componentAppGroup(comp);
    keptByGroup.set(key, (keptByGroup.get(key) ?? 0) + 1);
  }
  const capped = perApp
    .filter((g) => (keptByGroup.get(g.key) ?? 0) < g.total)
    .map((g) => ({
      group: g.key,
      kept: keptByGroup.get(g.key) ?? 0,
      total: g.total,
    }));
  return { components: kept.sort(byKey((c) => c.id)), capped };
}

// ---------------------------------------------------------------------------
// Preview bundler (repo's Vite or esbuild fallback) + shims

const APP_CSS_NAMES = ["src/index.css", "src/styles.css", "src/globals.css"];

/**
 * Global CSS for one preview group: the configured files, else the App's own
 * stylesheet for an App group (falling back to the repository's), else the
 * repository-wide candidates.
 */
function discoverGroupCss(rootDir, configuredCss, appSlug) {
  if (Array.isArray(configuredCss) && configuredCss.length) {
    return discoverGlobalCss(rootDir, configuredCss);
  }
  if (appSlug) {
    for (const cssName of APP_CSS_NAMES) {
      const abs = path.join(rootDir, "apps", appSlug, cssName);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return [abs];
    }
  }
  return discoverGlobalCss(rootDir, null, { includeApps: !appSlug });
}

function discoverGlobalCss(
  rootDir,
  configuredCss = null,
  { includeApps = true } = {},
) {
  if (Array.isArray(configuredCss) && configuredCss.length) {
    return configuredCss
      .map((p) => path.resolve(rootDir, p))
      .filter((p) => fs.existsSync(p));
  }
  const candidates = [
    "src/index.css",
    "src/globals.css",
    "src/App.css",
    "src/styles/globals.css",
    "src/styles/index.css",
    "app/globals.css",
    "styles/globals.css",
    "packages/ui/src/styles.css",
    "packages/ui/src/index.css",
    "packages/ui/.storybook/preview.css",
  ];
  const found = [];
  for (const rel of candidates) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) found.push(abs);
  }
  // Also pick up `apps/<slug>/src/index.css` if present (first few unique).
  const appsDir = path.join(rootDir, "apps");
  if (includeApps && fs.existsSync(appsDir)) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith("_") ||
        entry.name === "backend"
      ) {
        continue;
      }
      for (const cssName of APP_CSS_NAMES) {
        const abs = path.join(appsDir, entry.name, cssName);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          found.push(abs);
          break;
        }
      }
    }
  }
  return [...new Set(found)];
}

function loadAppFixtures(rootDir) {
  const fixtures = {};
  const appsDir = path.join(rootDir, "apps");
  if (!fs.existsSync(appsDir)) return fixtures;
  for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const fpath = path.join(appsDir, entry.name, "design-kit.fixtures.json");
    if (!fs.existsSync(fpath)) continue;
    try {
      fixtures[entry.name] = JSON.parse(fs.readFileSync(fpath, "utf8"));
    } catch {
      // ignore malformed fixture in preview stub
    }
  }
  return fixtures;
}

/**
 * Write lightweight shims for Next.js, Storybook, and the App CodePress SDK.
 * The SDK shim answers from `appSlug`'s fixtures when that App has them.
 */
function writeShims(shimDir, rootDir, appSlug = null) {
  fs.mkdirSync(shimDir, { recursive: true });
  const allFixtures = loadAppFixtures(rootDir);
  const appFixtures =
    appSlug && allFixtures[appSlug]
      ? { [appSlug]: allFixtures[appSlug] }
      : allFixtures;

  fs.writeFileSync(
    path.join(shimDir, "next-link.mjs"),
    `import React from "react";
export default function Link({ href, children, onClick, ...rest }) {
  const url = typeof href === "string" ? href : (href?.pathname ?? "#");
  return React.createElement(
    "a",
    {
      ...rest,
      href: url,
      onClick: (e) => {
        e.preventDefault();
        onClick?.(e);
      },
    },
    children,
  );
}
`,
  );

  fs.writeFileSync(
    path.join(shimDir, "next-image.mjs"),
    `import React from "react";
export default function Image({ src, alt = "", width, height, fill, priority, unoptimized, placeholder, blurDataURL, loader, quality, ...rest }) {
  const url = typeof src === "string" ? src : (src?.src ?? src?.default ?? "");
  return React.createElement("img", { ...rest, src: url, alt, width, height });
}
`,
  );

  fs.writeFileSync(
    path.join(shimDir, "next-navigation.mjs"),
    `export function useRouter() {
  return { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
}
export function usePathname() { return "/"; }
export function useSearchParams() { return new URLSearchParams(); }
export function useParams() { return {}; }
export function useSelectedLayoutSegment() { return null; }
export function useSelectedLayoutSegments() { return []; }
export function redirect() {}
export function notFound() {}
`,
  );

  fs.writeFileSync(
    path.join(shimDir, "next-router.mjs"),
    `const router = {
  pathname: "/",
  asPath: "/",
  route: "/",
  query: {},
  isReady: true,
  push: async () => true,
  replace: async () => true,
  back() {},
  prefetch: async () => {},
  events: { on() {}, off() {}, emit() {} },
};
export function useRouter() { return router; }
export default router;
`,
  );

  fs.writeFileSync(
    path.join(shimDir, "next-head.mjs"),
    `export default function Head() { return null; }\n`,
  );

  fs.writeFileSync(
    path.join(shimDir, "storybook-react.mjs"),
    `export const action = () => () => {};\nexport default {};\n`,
  );

  fs.writeFileSync(
    path.join(shimDir, "storybook-test.mjs"),
    `export const fn = () => {
  const spy = (..._args) => {};
  spy.mock = { calls: [] };
  return spy;
};
export const expect = () => new Proxy({}, { get: () => () => {} });
export const userEvent = new Proxy({}, { get: () => async () => {} });
export const within = () => new Proxy({}, { get: () => () => null });
`,
  );

  fs.writeFileSync(
    path.join(shimDir, "codepress-sdk.mjs"),
    `const ALL_FIXTURES = ${JSON.stringify(appFixtures)};
const firstFixture = Object.values(ALL_FIXTURES)[0] || {};
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
export const CodePress = {
  async api(_server, reqPath, opts = {}) {
    const method = String(opts.method || "GET").toUpperCase();
    const apiMap = firstFixture.api || {};
    const key = \`\${method} \${reqPath}\`;
    const bare = \`\${method} \${String(reqPath).split("?")[0]}\`;
    const hit = apiMap[key] ?? apiMap[bare];
    if (hit) {
      return {
        ok: (hit.status ?? 200) < 400,
        status: hit.status ?? 200,
        body: clone(hit.body ?? null),
      };
    }
    return { ok: false, status: 404, body: null, error: \`No preview fixture for \${key}\` };
  },
  async getConfig() { return clone(firstFixture.config || {}); },
  async getLaunchParams() { return clone(firstFixture.launchParams || {}); },
  async startChat() { return { ok: false, error: "unsupported" }; },
  async getUser() { return clone(firstFixture.user || null); },
};
export default CodePress;
`,
  );
}

/** Generate the virtual preview registry & React mount host files. */
function writePreviewHostFiles(
  tempDir,
  rootDir,
  entries,
  cssFiles,
  themeConfig,
) {
  const norm = (p) => p.replace(/\\/g, "/");
  const cssImports = cssFiles
    .map((abs) => `import ${JSON.stringify(norm(abs))};`)
    .join("\n");

  const componentLoaders = [];
  const storyFileSet = new Set();
  const metadata = {};

  for (const comp of entries) {
    if (!comp.file) continue;
    const absFile = path.resolve(rootDir, comp.file);
    if (!fs.existsSync(absFile)) continue;
    componentLoaders.push(
      `  ${JSON.stringify(comp.id)}: () => import(${JSON.stringify(norm(absFile))}),`,
    );
    for (const v of comp.variants ?? []) {
      if (v.story_file) {
        const absStory = path.resolve(rootDir, v.story_file);
        if (fs.existsSync(absStory)) storyFileSet.add(v.story_file);
      }
    }
    metadata[comp.id] = {
      id: comp.id,
      name: comp.name,
      export: comp.export || comp.name,
      props: comp.props || {},
      variants: (comp.variants || []).map((v) => ({
        name: v.name,
        label: v.label,
        ...(v.props ? { props: v.props } : {}),
        ...(v.story_file ? { story_file: v.story_file } : {}),
        ...(v.story_export ? { story_export: v.story_export } : {}),
      })),
    };
  }

  const storyLoaders = [...storyFileSet].sort().map((rel) => {
    const abs = path.resolve(rootDir, rel);
    return `  ${JSON.stringify(rel)}: () => import(${JSON.stringify(norm(abs))}),`;
  });

  const registrySource = `${cssImports}

export const THEME_CONFIG = ${JSON.stringify(
    themeConfig || {
      attribute: "class",
      dark: "dark",
      targets: ["html", "body"],
    },
  )};

export const METADATA = ${JSON.stringify(metadata, null, 2)};

export const COMPONENT_LOADERS = {
${componentLoaders.join("\n")}
};

export const STORY_LOADERS = {
${storyLoaders.join("\n")}
};
`;

  const hostSource = `import React from "react";
import { createRoot } from "react-dom/client";
import {
  COMPONENT_LOADERS,
  METADATA,
  STORY_LOADERS,
  THEME_CONFIG,
} from "./registry.ts";

function applyTheme(mode) {
  const isDark = mode === "dark";
  const attr = THEME_CONFIG?.attribute || "class";
  const darkVal = THEME_CONFIG?.dark || "dark";
  const lightVal = THEME_CONFIG?.light || null;
  const targets = (THEME_CONFIG?.targets || ["html", "body"]).map((t) =>
    t === "body" ? document.body : document.documentElement,
  );
  for (const el of targets) {
    if (!el) continue;
    if (attr === "class") {
      el.classList.toggle(darkVal, isDark);
      if (lightVal) el.classList.toggle(lightVal, !isDark);
    } else {
      if (isDark) el.setAttribute(attr, darkVal);
      else if (lightVal) el.setAttribute(attr, lightVal);
      else el.removeAttribute(attr);
    }
  }
  document.documentElement.style.colorScheme = isDark ? "dark" : "light";
}

function reviveProps(value, onEvent) {
  if (Array.isArray(value)) return value.map((v) => reviveProps(v, onEvent));
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "__cpFn" && typeof value.__cpFn === "string") {
      const fnName = value.__cpFn;
      return (...args) => {
        try {
          onEvent?.(fnName, args);
        } catch {
          // safe no-op
        }
      };
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = reviveProps(v, onEvent);
    }
    return out;
  }
  return value;
}

class PreviewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  componentDidCatch(error) {
    const message = error instanceof Error ? error.message : String(error);
    window.__CP_PREVIEW_STATUS__ = { state: "error", error: message };
    try {
      window.parent?.postMessage(
        { type: "cp:preview:error", id: this.props.componentId, error: message },
        "*",
      );
    } catch {
      // ignore cross-origin postMessage restrictions
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement(
        "div",
        {
          "data-cp-preview-error": "true",
          style: {
            fontFamily: "system-ui, sans-serif",
            padding: "16px",
            color: "#b91c1c",
            background: "#fef2f2",
            border: "1px solid #fecaca",
            borderRadius: "8px",
            fontSize: "13px",
          },
        },
        this.state.error.message,
      );
    }
    return this.props.children;
  }
}

function resolveComponentExport(mod, meta) {
  if (!mod) return null;
  if (meta.export === "default" && mod.default) return mod.default;
  if (meta.export && mod[meta.export]) return mod[meta.export];
  if (mod[meta.name]) return mod[meta.name];
  if (mod.default) return mod.default;
  for (const val of Object.values(mod)) {
    if (typeof val === "function" || (val && typeof val === "object" && "$$typeof" in val)) {
      return val;
    }
  }
  return null;
}

function renderCsfStory(storyMod, storyExport, fallbackComponent, revivedProps) {
  const meta = storyMod?.default || {};
  const story = storyMod?.[storyExport];
  const Component = meta.component || fallbackComponent;
  if (typeof story === "function") {
    return React.createElement(story, { ...(meta.args || {}), ...revivedProps });
  }
  const storyObj = story && typeof story === "object" ? story : {};
  const args = { ...(meta.args || {}), ...(storyObj.args || {}) };
  const renderFn = storyObj.render || meta.render;
  let element = renderFn
    ? renderFn(args, { args, name: storyExport, title: meta.title })
    : Component
      ? React.createElement(Component, args)
      : null;
  const decorators = [...(meta.decorators || []), ...(storyObj.decorators || [])];
  for (let i = decorators.length - 1; i >= 0; i -= 1) {
    const dec = decorators[i];
    if (typeof dec === "function") {
      const inner = element;
      element = dec(() => inner, { args, name: storyExport, title: meta.title });
    }
  }
  return element;
}

function resolveId(rawId) {
  if (!rawId) return Object.keys(METADATA)[0] || null;
  if (METADATA[rawId]) return rawId;
  if (METADATA["component:" + rawId]) return "component:" + rawId;
  const stripped = rawId.replace(/^component:/, "");
  return Object.keys(METADATA).find((k) => k === stripped || k.replace(/^component:/, "") === stripped) || null;
}

function PreviewHost() {
  const params = new URLSearchParams(window.location.search);
  const initialId = resolveId(params.get("id"));
  const initialVariant = params.get("variant") || "";
  const initialTheme = params.get("theme") === "dark" ? "dark" : "light";

  const [theme, setTheme] = React.useState(initialTheme);
  const [variantName, setVariantName] = React.useState(initialVariant);
  const [resetKey, setResetKey] = React.useState(0);
  const [loaded, setLoaded] = React.useState({ state: "loading", mod: null, storyMod: null, error: null });

  const meta = initialId ? METADATA[initialId] : null;
  const activeVariant = React.useMemo(() => {
    if (!meta?.variants?.length) return null;
    if (variantName) {
      return (
        meta.variants.find((v) => v.name === variantName || v.story_export === variantName) ||
        meta.variants[0]
      );
    }
    return meta.variants[0];
  }, [meta, variantName]);

  React.useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    const onMessage = (event) => {
      const data = event?.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "cp:theme" || data.type === "design-kit:theme") {
        setTheme(data.theme === "dark" ? "dark" : "light");
      } else if (data.type === "cp:reset" || data.type === "design-kit:reset") {
        setResetKey((k) => k + 1);
      } else if (data.type === "cp:variant" || data.type === "design-kit:variant") {
        if (typeof data.variant === "string") setVariantName(data.variant);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    if (!initialId || !meta) {
      const err = "Unknown component id: " + (params.get("id") || "(none)");
      window.__CP_PREVIEW_STATUS__ = { state: "error", error: err };
      setLoaded({ state: "error", mod: null, storyMod: null, error: err });
      return undefined;
    }
    (async () => {
      try {
        const compLoader = COMPONENT_LOADERS[initialId];
        const mod = compLoader ? await compLoader() : null;
        let storyMod = null;
        if (activeVariant?.story_file && STORY_LOADERS[activeVariant.story_file]) {
          storyMod = await STORY_LOADERS[activeVariant.story_file]();
        }
        if (!cancelled) {
          setLoaded({ state: "loaded", mod, storyMod, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          window.__CP_PREVIEW_STATUS__ = { state: "error", error: msg };
          setLoaded({ state: "error", mod: null, storyMod: null, error: msg });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialId, activeVariant?.story_file]);

  React.useEffect(() => {
    if (loaded.state !== "loaded") return undefined;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (window.__CP_PREVIEW_STATUS__?.state !== "error") {
          window.__CP_PREVIEW_STATUS__ = {
            state: "ready",
            id: initialId,
            variant: activeVariant?.name || "default",
          };
          const mountEl = document.querySelector("[data-cp-preview-root]");
          mountEl?.setAttribute("data-cp-preview-ready", "true");
          try {
            window.parent?.postMessage(
              {
                type: "cp:preview:ready",
                id: initialId,
                variant: activeVariant?.name || "default",
              },
              "*",
            );
          } catch {
            // ignore
          }
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded.state, resetKey, initialId, activeVariant?.name]);

  if (loaded.state === "error") {
    return React.createElement("div", { "data-cp-preview-error": "true" }, loaded.error);
  }
  if (loaded.state !== "loaded") {
    return React.createElement("div", { "data-cp-preview-loading": "true" });
  }

  const onEvent = (name) => {
    try {
      window.parent?.postMessage({ type: "cp:preview:event", id: initialId, name }, "*");
    } catch {
      // ignore
    }
  };
  const mergedProps = {
    ...(meta?.props || {}),
    ...(activeVariant?.props || {}),
  };
  const revived = reviveProps(mergedProps, onEvent);
  const Component = resolveComponentExport(loaded.mod, meta);

  let content = null;
  if (activeVariant?.story_export && loaded.storyMod) {
    content = renderCsfStory(loaded.storyMod, activeVariant.story_export, Component, revived);
  } else if (Component) {
    content = React.createElement(Component, revived);
  } else {
    throw new Error("Could not resolve React component export for " + meta.name);
  }

  return React.createElement(
    "div",
    { "data-cp-preview-root": "true", style: { padding: "16px", minHeight: "100vh", boxSizing: "border-box" } },
    React.createElement(
      PreviewErrorBoundary,
      { key: resetKey, componentId: initialId },
      React.createElement("div", { "data-cp-preview-mount": "true" }, content),
    ),
  );
}

window.addEventListener("error", (event) => {
  const msg = event?.error?.message || event?.message || "Uncaught error";
  window.__CP_PREVIEW_STATUS__ = { state: "error", error: msg };
});
window.addEventListener("unhandledrejection", (event) => {
  const msg = event?.reason?.message || String(event?.reason || "Unhandled rejection");
  window.__CP_PREVIEW_STATUS__ = { state: "error", error: msg };
});

const rootEl = document.getElementById("cp-preview-root");
if (rootEl) {
  createRoot(rootEl).render(React.createElement(PreviewHost));
}
`;

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Component Preview</title>
    <style>html,body{margin:0;padding:0;}</style>
  </head>
  <body>
    <div id="cp-preview-root"></div>
    <script type="module" src="./host.tsx"></script>
  </body>
</html>
`;

  fs.writeFileSync(path.join(tempDir, "registry.ts"), registrySource);
  fs.writeFileSync(path.join(tempDir, "host.tsx"), hostSource);
  fs.writeFileSync(path.join(tempDir, "index.html"), indexHtml);
}

function resolveModuleFrom(name, searchDirs) {
  for (const dir of searchDirs) {
    if (!dir) continue;
    try {
      const req = createRequire(path.join(dir, "package.json"));
      return req.resolve(name);
    } catch {
      // try next
    }
  }
  try {
    return createRequire(import.meta.url).resolve(name);
  } catch {
    return null;
  }
}

function resolveAtAlias(specifier, importer, rootDir) {
  if (!specifier.startsWith("@/")) return null;
  const sub = specifier.slice(2);
  // Check importer's nearest app or package root first, then repo root.
  const bases = [];
  if (importer) {
    let cur = path.dirname(importer);
    for (let i = 0; i < 8; i += 1) {
      if (fs.existsSync(path.join(cur, "package.json"))) {
        bases.push(path.join(cur, "src"));
        bases.push(cur);
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  bases.push(path.join(rootDir, "src"), rootDir);
  for (const base of bases) {
    for (const ext of [
      "",
      ".tsx",
      ".ts",
      ".jsx",
      ".js",
      ".mjs",
      "/index.tsx",
      "/index.ts",
      "/index.jsx",
      "/index.js",
    ]) {
      const candidate = path.join(base, `${sub}${ext}`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }
  return null;
}

function resolveWorkspacePackage(specifier, rootDir) {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return null;
  // Check `packages/*/package.json` for matching package name (e.g. `@codepress/ui`).
  const packagesDir = path.join(rootDir, "packages");
  if (!fs.existsSync(packagesDir)) return null;
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(packagesDir, entry.name);
    const pkgPath = path.join(pkgDir, "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch {
      continue;
    }
    if (pkg.name === specifier) {
      for (const rel of [
        "src/index.ts",
        "src/index.tsx",
        "src/index.js",
        pkg.main,
      ]) {
        if (!rel) continue;
        const abs = path.join(pkgDir, rel);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
      }
    } else if (specifier.startsWith(`${pkg.name}/`)) {
      const rest = specifier.slice(pkg.name.length + 1);
      for (const ext of [
        "",
        ".tsx",
        ".ts",
        ".jsx",
        ".js",
        "/index.tsx",
        "/index.ts",
      ]) {
        for (const base of [path.join(pkgDir, "src"), pkgDir]) {
          const abs = path.join(base, `${rest}${ext}`);
          if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
        }
      }
    }
  }
  return null;
}

function shimTargetFor(specifier, shimDir) {
  if (specifier === "next/link") return path.join(shimDir, "next-link.mjs");
  if (specifier === "next/image") return path.join(shimDir, "next-image.mjs");
  if (specifier === "next/navigation")
    return path.join(shimDir, "next-navigation.mjs");
  if (specifier === "next/router") return path.join(shimDir, "next-router.mjs");
  if (specifier === "next/head") return path.join(shimDir, "next-head.mjs");
  if (
    specifier === "@storybook/react" ||
    specifier.startsWith("@storybook/react/")
  )
    return path.join(shimDir, "storybook-react.mjs");
  if (specifier === "@storybook/test")
    return path.join(shimDir, "storybook-test.mjs");
  if (
    specifier === "@codepress/sdk" ||
    specifier === "@/lib/codepress" ||
    /(?:^|\/)lib\/codepress(?:\.[mc]?[jt]sx?)?$/.test(specifier)
  ) {
    return path.join(shimDir, "codepress-sdk.mjs");
  }
  return null;
}

function packageDirIn(dirs, name) {
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "node_modules", ...name.split("/"));
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
  }
  return null;
}

function ancestorDirs(start) {
  const dirs = [];
  let cur = path.resolve(start);
  for (;;) {
    dirs.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) return dirs;
    cur = parent;
  }
}

/** A package's `exports` target for `subpath`, preferring the `style` condition. */
function cssExportTarget(pkg, subpath) {
  const pick = (value) => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      for (const v of value) {
        const hit = pick(v);
        if (hit) return hit;
      }
      return null;
    }
    if (value && typeof value === "object") {
      for (const cond of ["style", "import", "default", "require"]) {
        if (cond in value) {
          const hit = pick(value[cond]);
          if (hit) return hit;
        }
      }
    }
    return null;
  };
  const exp = pkg.exports;
  if (exp == null) {
    if (subpath === ".") return pkg.style ?? "index.css";
    return subpath;
  }
  const map =
    typeof exp === "string" ||
    Array.isArray(exp) ||
    !Object.keys(exp).some((k) => k.startsWith("."))
      ? { ".": exp }
      : exp;
  if (subpath in map) return pick(map[subpath]);
  for (const [key, value] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (
      subpath.startsWith(head) &&
      subpath.endsWith(tail) &&
      subpath.length >= head.length + tail.length
    ) {
      const target = pick(value);
      const rest = subpath.slice(head.length, subpath.length - tail.length);
      return target ? target.replaceAll("*", rest) : null;
    }
  }
  return null;
}

/** The workspace package named `name` under `<rootDir>/packages/`, if any. */
function workspacePackageDir(rootDir, name) {
  const packagesDir = path.join(rootDir, "packages");
  if (!fs.existsSync(packagesDir)) return null;
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(packagesDir, entry.name);
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(dir, "package.json"), "utf8"),
      );
      if (pkg.name === name) return dir;
    } catch {
      // not a package
    }
  }
  return null;
}

/**
 * Vite aliases for stylesheets a global stylesheet `@import`s by package name
 * (for example `@import "tailwindcss"` in `packages/ui/.storybook/preview.css`)
 * that are not installed beside it: each maps the exact specifier to its file,
 * found in a workspace package or a bundler search folder (the Design kit
 * workflow installs the preview toolchain outside the checkout).
 */
export function cssImportFallbackAliases(cssFiles, searchDirs, rootDir = null) {
  const aliases = [];
  const seen = new Set();
  for (const file of cssFiles ?? []) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(
      /@import\s+(?:url\()?["']([^"'./][^"']*)["']/g,
    )) {
      const spec = match[1];
      if (seen.has(spec) || /^[a-z]+:/i.test(spec)) continue;
      seen.add(spec);
      const parts = spec.split("/");
      const nameLen = spec.startsWith("@") ? 2 : 1;
      const name = parts.slice(0, nameLen).join("/");
      const subpath =
        parts.length > nameLen ? `./${parts.slice(nameLen).join("/")}` : ".";
      if (packageDirIn(ancestorDirs(path.dirname(file)), name)) continue;
      const dir =
        (rootDir && workspacePackageDir(rootDir, name)) ||
        packageDirIn(searchDirs, name);
      if (!dir) continue;
      let pkg = {};
      try {
        pkg = JSON.parse(
          fs.readFileSync(path.join(dir, "package.json"), "utf8"),
        );
      } catch {
        // no readable package.json: fall back to the plain path
      }
      const target = cssExportTarget(pkg, subpath);
      if (!target) continue;
      const abs = path.resolve(dir, target);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const escaped = spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      aliases.push({ find: new RegExp(`^${escaped}$`), replacement: abs });
    }
  }
  return aliases;
}

const NATIVE_NAMESPACE = "design-kit-native";
const VITE_NATIVE_PREFIX = "\0design-kit-native:";

/**
 * The React Native half of the Vite preview build: react and react-dom from
 * the project (or the kit's cache), react-native as react-native-web,
 * generated stand-ins for native packages, and JSX/Flow in node_modules
 * transpiled with Vite's own esbuild transform.
 */
function reactNativeVitePlugin(vite, rn, searchDirs) {
  const react = {
    react: resolveModuleFrom("react", searchDirs),
    "react/jsx-runtime": resolveModuleFrom("react/jsx-runtime", searchDirs),
    "react/jsx-dev-runtime": resolveModuleFrom(
      "react/jsx-dev-runtime",
      searchDirs,
    ),
  };
  const transformWithEsbuild =
    vite.transformWithEsbuild ?? vite.default?.transformWithEsbuild;
  return {
    name: "design-kit-react-native",
    enforce: "pre",
    async resolveId(source, importer) {
      if (react[source]) return react[source];
      const real = rn.realImport(source);
      if (real) {
        // A generated module's way to the package's own web build.
        const found = await this.resolve(real.specifier, real.importer, {
          skipSelf: true,
        });
        return found?.id ?? null;
      }
      const native = rn.resolve(source, importer);
      if (native?.virtual) return `${VITE_NATIVE_PREFIX}${native.virtual}`;
      if (native?.path) return native.path;
      return null;
    },
    load(id) {
      if (!id.startsWith(VITE_NATIVE_PREFIX)) return null;
      const generated = rn.load(id.slice(VITE_NATIVE_PREFIX.length));
      return generated?.contents ?? "export {};";
    },
    async transform(code, id) {
      const file = id.split("?")[0];
      if (
        !rn.shouldTranspile(file) ||
        typeof transformWithEsbuild !== "function"
      )
        return null;
      const prepared = rn.prepare(code);
      const result = await transformWithEsbuild(prepared.contents, file, {
        loader: prepared.loader,
        jsx: "automatic",
      });
      return { code: result.code, map: result.map };
    },
  };
}

async function bundleWithVite({
  vitePath,
  tempDir,
  previewDir,
  rootDir,
  shimDir,
  viteConfigFile = null,
  appDir = null,
  cssAliases = [],
  searchDirs = [],
  rn = null,
}) {
  const vite = await import(pathToFileURL(vitePath).href);
  const buildFn = vite.build ?? vite.default?.build;
  if (typeof buildFn !== "function") {
    throw new Error("Resolved vite module has no build() export");
  }

  // Optional Tailwind v4 Vite plugin if installed in the project. An App's own
  // Vite config brings its own plugins instead.
  const extraPlugins = [];
  const twPluginPath = viteConfigFile
    ? null
    : resolveModuleFrom("@tailwindcss/vite", [appDir, rootDir]);
  if (twPluginPath) {
    try {
      const twMod = await import(pathToFileURL(twPluginPath).href);
      const twFn = twMod.default ?? twMod;
      if (typeof twFn === "function") extraPlugins.push(twFn());
    } catch {
      // fall through without tailwind vite plugin
    }
  }

  const shimsPlugin = {
    name: "design-kit-preview-shims",
    enforce: "pre",
    resolveId(source, importer) {
      const shim = shimTargetFor(source, shimDir);
      if (shim) return shim;
      const aliased = resolveAtAlias(source, importer, rootDir);
      if (aliased) return aliased;
      const ws = resolveWorkspacePackage(source, rootDir);
      if (ws) return ws;
      return null;
    },
  };
  const plugins = [shimsPlugin];
  if (rn) plugins.push(reactNativeVitePlugin(vite, rn, searchDirs));

  // An App group resolves `@/` (including inside `import.meta.glob`) to its
  // own `src/`, as the App's template config does; its own config, when
  // loaded, overrides this.
  const alias = [
    ...(appDir && !viteConfigFile
      ? [{ find: /^@\//, replacement: `${path.join(appDir, "src")}/` }]
      : []),
    ...cssAliases,
  ];

  await buildFn({
    // The App's own config (its aliases, plugins, `?raw` and glob handling),
    // with the preview's root, output and env rules laid over it.
    configFile: viteConfigFile || false,
    root: tempDir,
    mode: "production",
    base: "./",
    logLevel: "silent",
    // Never inline CI/host VITE_* environment variables into the uploaded preview bundle.
    envPrefix: "__DESIGN_KIT_DISABLED_ENV__",
    // Nor copy an App's public/ folder into it.
    publicDir: false,
    define: {
      "import.meta.env": "{}",
      ...(rn ? rn.define : {}),
    },
    plugins: [...plugins, ...extraPlugins],
    resolve: {
      dedupe: ["react", "react-dom"],
      ...(alias.length ? { alias } : {}),
      ...(rn ? { extensions: rn.extensions } : {}),
    },
    esbuild: {
      jsx: "automatic",
    },
    build: {
      outDir: previewDir,
      emptyOutDir: true,
      assetsDir: "assets",
      minify: true,
      sourcemap: false,
      rollupOptions: {
        input: path.join(tempDir, "index.html"),
      },
    },
  });
  return { bundler: "vite" };
}

async function bundleWithEsbuild({
  esbuildPath,
  tempDir,
  previewDir,
  rootDir,
  shimDir,
  searchDirs,
  rn = null,
}) {
  const esbuildMod = await import(pathToFileURL(esbuildPath).href);
  const esbuild = esbuildMod.default ?? esbuildMod;
  const assetsDir = path.join(previewDir, "assets");
  fs.rmSync(previewDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // Resolve react/react-dom once from project or fallback so virtual tempDir
  // outside the project tree always finds React cleanly.
  const reactEntry = resolveModuleFrom("react", searchDirs);
  const reactDomClient =
    rn?.reactDomClient ?? resolveModuleFrom("react-dom/client", searchDirs);
  const reactDom = rn?.reactDom ?? resolveModuleFrom("react-dom", searchDirs);
  const reactJsxRuntime = resolveModuleFrom("react/jsx-runtime", searchDirs);
  const reactJsxDevRuntime = resolveModuleFrom(
    "react/jsx-dev-runtime",
    searchDirs,
  );
  if (!reactEntry || !reactDomClient) {
    throw new Error(
      "Could not resolve react and react-dom/client to build the component preview bundle",
    );
  }

  const shimPlugin = {
    name: "design-kit-preview-shims",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point") return null;
        // A resolve this plugin asked esbuild for itself (below).
        if (args.pluginData?.[NATIVE_NAMESPACE]) return null;
        const spec = args.path;
        const shim = shimTargetFor(spec, shimDir);
        if (shim) return { path: shim };
        if (spec === "react") return { path: reactEntry };
        if (spec === "react-dom/client") return { path: reactDomClient };
        if (spec === "react-dom") return { path: reactDom };
        if (spec === "react/jsx-runtime" && reactJsxRuntime)
          return { path: reactJsxRuntime };
        if (spec === "react/jsx-dev-runtime" && reactJsxDevRuntime)
          return { path: reactJsxDevRuntime };

        const aliased = resolveAtAlias(spec, args.importer, rootDir);
        if (aliased) return { path: aliased };
        const ws = resolveWorkspacePackage(spec, rootDir);
        if (ws) return { path: ws };
        if (rn) {
          const real = rn.realImport(spec);
          if (real) {
            // A generated module's way to the package's own web build.
            const fromProject =
              !real.importer ||
              path.resolve(real.importer).startsWith(path.resolve(tempDir));
            const found = await build.resolve(real.specifier, {
              kind: args.kind,
              importer: real.importer,
              resolveDir: fromProject ? rootDir : path.dirname(real.importer),
              pluginData: { [NATIVE_NAMESPACE]: true },
            });
            if (found.errors.length || !found.path)
              return { errors: found.errors };
            return {
              path: found.path,
              external: found.external,
              sideEffects: found.sideEffects,
            };
          }
          const native = rn.resolve(spec, args.importer);
          if (native?.virtual)
            return { path: native.virtual, namespace: NATIVE_NAMESPACE };
          if (native?.path) return { path: native.path };
          // A package with a web entry: esbuild's own browser resolution
          // (its `browser` and `module` builds, not the CommonJS `main`),
          // from the importer, or from the project for the preview host.
          if (
            !spec.startsWith(".") &&
            !spec.startsWith("/") &&
            !path.isAbsolute(spec)
          ) {
            const fromProject =
              !args.importer ||
              path.resolve(args.importer).startsWith(path.resolve(tempDir));
            const found = await build.resolve(spec, {
              kind: args.kind,
              importer: args.importer,
              resolveDir: fromProject ? rootDir : path.dirname(args.importer),
              pluginData: { [NATIVE_NAMESPACE]: true },
            });
            if (!found.errors.length && found.path)
              return {
                path: found.path,
                external: found.external,
                sideEffects: found.sideEffects,
              };
          }
        }

        // Bare specifier: try project node_modules if tempDir is outside repo.
        if (
          !spec.startsWith(".") &&
          !spec.startsWith("/") &&
          !path.isAbsolute(spec)
        ) {
          const fromImporter = args.importer
            ? path.dirname(args.importer)
            : null;
          const resolved = resolveModuleFrom(spec, [
            fromImporter,
            ...searchDirs,
          ]);
          // A Node built-in resolves to its bare name, which is no file.
          if (resolved && path.isAbsolute(resolved)) return { path: resolved };
        }
        return null;
      });
      if (rn) {
        build.onLoad({ filter: /.*/, namespace: NATIVE_NAMESPACE }, (args) => {
          const generated = rn.load(args.path);
          return generated
            ? { ...generated, resolveDir: shimDir }
            : { contents: "export {};", loader: "js", resolveDir: shimDir };
        });
        build.onLoad({ filter: /\.(?:m?js|jsx)$/ }, (args) => {
          if (!rn.shouldTranspile(args.path)) return undefined;
          return rn.prepare(fs.readFileSync(args.path, "utf8"));
        });
      }
    },
  };

  // No metafile: esbuild 0.27 throws an uncatchable JSON error when a build
  // with `metafile: true` fails, which would end the process instead of
  // letting a broken component be left out. The entry is `preview-[hash]`.
  await esbuild.build({
    entryPoints: [path.join(tempDir, "host.tsx")],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    jsx: "automatic",
    minify: true,
    outdir: assetsDir,
    entryNames: "preview-[hash]",
    chunkNames: "chunk-[hash]",
    assetNames: "asset-[hash]",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": "{}",
      ...(rn ? rn.define : {}),
    },
    ...(rn ? { resolveExtensions: rn.extensions } : {}),
    loader: {
      ".svg": "dataurl",
      ".png": "dataurl",
      ".jpg": "dataurl",
      ".jpeg": "dataurl",
      ".webp": "dataurl",
      ".woff2": "file",
      ".woff": "file",
      ".ttf": "file",
    },
    plugins: [shimPlugin],
    logLevel: "silent",
  });

  const emitted = fs.readdirSync(assetsDir).sort();
  const jsFile =
    emitted.find((f) => f.startsWith("preview-") && f.endsWith(".js")) ?? null;
  const cssFile =
    emitted.find((f) => f.startsWith("preview-") && f.endsWith(".css")) ?? null;
  if (!jsFile) {
    throw new Error("esbuild produced no preview entry bundle");
  }

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Component Preview</title>
    <style>html,body{margin:0;padding:0;}</style>
    ${cssFile ? `<link rel="stylesheet" href="./assets/${cssFile}" />` : ""}
  </head>
  <body>
    <div id="cp-preview-root"></div>
    <script type="module" src="./assets/${jsFile}"></script>
  </body>
</html>
`;
  fs.writeFileSync(path.join(previewDir, "index.html"), indexHtml);
  return { bundler: "esbuild" };
}

const PREVIEW_SCAN_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
]);

/**
 * Scan every emitted text asset under `previewDir` for `forbidStrings` needles.
 * Returns the first `{ file, needle }` hit, or null when clean.
 */
export function scanPreviewBundleForForbidden(previewDir, needles) {
  if (!needles?.length || !fs.existsSync(previewDir)) return null;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(abs);
        if (hit) return hit;
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!PREVIEW_SCAN_EXTS.has(ext)) continue;
        const text = fs.readFileSync(abs, "utf8");
        const needle = findForbidden(text, needles);
        if (needle) {
          return {
            file: path.relative(previewDir, abs).replace(/\\/g, "/"),
            needle,
          };
        }
      }
    }
    return null;
  };
  return walk(previewDir);
}

function matchCulpritComponent(active, message) {
  const norm = String(message ?? "").replace(/\\/g, "/");
  return (
    active.find((c) => c.file && norm.includes(c.file.replace(/\\/g, "/"))) ||
    active.find(
      (c) =>
        c.file &&
        norm.includes(path.basename(c.file)) &&
        active.filter(
          (x) => x.file && path.basename(x.file) === path.basename(c.file),
        ).length === 1,
    ) ||
    active.find((c) => norm.includes(c.id))
  );
}

/** Bundle builds one group may try before it gives up (fallbacks and culprit retries). */
const MAX_GROUP_BUILD_ATTEMPTS = 8;

const VITE_CONFIG_NAMES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cts",
  "vite.config.cjs",
];

function findAppViteConfig(appDir) {
  if (!appDir) return null;
  for (const name of VITE_CONFIG_NAMES) {
    const abs = path.join(appDir, name);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
  }
  return null;
}

/**
 * The preview groups for `components`: one per App (`apps/<slug>/`), plus one
 * for `packages/ui` and components outside an App. With a single group the
 * bundle sits at `preview/` itself, as before; with several, each sits in its
 * own folder (`preview/apps/<slug>/`, `preview/shared/`) behind a root
 * `preview/index.html` that routes `?id=` to it.
 */
export function planPreviewGroups(components, rootDir) {
  const byApp = groupByApp(
    components.filter(
      (c) => c.file && fs.existsSync(path.resolve(rootDir, c.file)),
    ),
  );
  const single = byApp.size <= 1;
  const usedDirs = new Set();
  const groups = [];
  for (const [key, members] of byApp) {
    let dir = "";
    if (!single) {
      const base = key ? `apps/${kebabSlug(key)}` : "shared";
      dir = base;
      for (let n = 2; usedDirs.has(dir); n += 1) dir = `${base}-${n}`;
      usedDirs.add(dir);
    }
    const appDir = key ? path.join(rootDir, "apps", key) : null;
    groups.push({
      key,
      label: key ? `App ${key}` : "shared components",
      dir,
      appDir: appDir && fs.existsSync(appDir) ? appDir : null,
      components: members,
    });
  }
  return groups;
}

function dirBytes(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirBytes(abs);
    else if (entry.isFile()) total += fs.statSync(abs).size;
  }
  return total;
}

/** The page a component's preview loads, relative to `preview/`. */
function groupEntryFile(dir) {
  return dir ? `${dir}/index.html` : "index.html";
}

/**
 * Root `preview/index.html` for a multi-group bundle: sends `?id=` to its
 * group's page, keeping the query. It finds the bundle root from its own
 * path, also when a server answers an unknown page with this file.
 */
function previewRouterHtml(routes) {
  const json = JSON.stringify(routes).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Component Preview</title>
    <style>html,body{margin:0;padding:0;}</style>
  </head>
  <body>
    <div id="cp-preview-root"></div>
    <script>
(function () {
  var ROUTES = ${json};
  var params = new URLSearchParams(window.location.search);
  var raw = params.get("id") || "";
  var stripped = raw.replace(/^component:/, "");
  var own = function (key) {
    return Object.prototype.hasOwnProperty.call(ROUTES, key) && typeof ROUTES[key] === "string"
      ? ROUTES[key]
      : null;
  };
  var dir = own(raw);
  if (dir == null) dir = own("component:" + stripped);
  var gateway = /^(\\/v\\d+\\/[^/]+\\/)/.exec(window.location.pathname);
  var root = gateway ? gateway[1] : window.location.pathname.replace(/[^/]*$/, "");
  var target = dir != null ? root + dir + "/index.html" : null;
  if (target && target !== window.location.pathname) {
    window.location.replace(target + window.location.search + window.location.hash);
    return;
  }
  var message = "Unknown component id: " + (raw || "(none)");
  window.__CP_PREVIEW_STATUS__ = { state: "error", error: message };
  var el = document.getElementById("cp-preview-root");
  if (el) {
    el.setAttribute("data-cp-preview-error", "true");
    el.textContent = message;
  }
})();
    </script>
  </body>
</html>
`;
}

/**
 * Compile one group's preview into `groupOutDir`, trying the App's own Vite
 * config, then the shared Vite build, then esbuild. A build error that names
 * one component drops that component (`interactive: false`) and retries the
 * same bundler; an error that names none moves to the next bundler. Throws
 * when every bundler failed for the group.
 */
async function buildGroupBundle({
  group,
  groupOutDir,
  rootDir,
  cssFiles,
  theme,
  log,
  vitePath,
  appVitePath,
  esbuildPath,
  searchDirs,
  runVite,
  runEsbuild,
  buildFailed,
  rn = null,
}) {
  const tempDir = fs.mkdtempSync(
    path.join(process.env.TMPDIR || os.tmpdir(), "design-kit-preview-"),
  );
  const shimDir = path.join(tempDir, "shims");
  const viteConfigFile = findAppViteConfig(group.appDir);
  const strategies = [];
  if (viteConfigFile && (appVitePath || vitePath)) {
    strategies.push({ kind: "app-vite", vitePath: appVitePath || vitePath });
  }
  if (vitePath) strategies.push({ kind: "vite", vitePath });
  if (esbuildPath) strategies.push({ kind: "esbuild" });

  let active = group.components;
  let lastError = null;
  let transpileRetries = 0;
  try {
    writeShims(shimDir, rootDir, group.key || null);
    const resolvedCss = discoverGroupCss(rootDir, cssFiles, group.key || null);
    const cssAliases = cssImportFallbackAliases(
      resolvedCss,
      searchDirs,
      rootDir,
    );
    let si = 0;
    for (
      let attempt = 0;
      attempt < MAX_GROUP_BUILD_ATTEMPTS &&
      si < strategies.length &&
      active.length;
      attempt += 1
    ) {
      const strategy = strategies[si];
      writePreviewHostFiles(tempDir, rootDir, active, resolvedCss, theme);
      try {
        const ctx = {
          tempDir,
          previewDir: groupOutDir,
          rootDir,
          shimDir,
          active,
          group: group.key,
          appDir: group.appDir,
          cssAliases,
          searchDirs,
          rn,
        };
        const result =
          strategy.kind === "esbuild"
            ? await runEsbuild({ ...ctx, esbuildPath })
            : await runVite({
                ...ctx,
                vitePath: strategy.vitePath,
                viteConfigFile:
                  strategy.kind === "app-vite" ? viteConfigFile : null,
              });
        return {
          bundler:
            strategy.kind === "app-vite"
              ? `vite (${path.relative(rootDir, viteConfigFile).replace(/\\/g, "/")})`
              : (result?.bundler ?? strategy.kind),
          bundledIds: active.map((c) => c.id),
        };
      } catch (err) {
        lastError = err;
        const msg = String(err?.message ?? err);
        // A node_modules package that ships JSX or Flow: transpile it and
        // build again (these retries do not count as attempts).
        const transpiled = rn?.retryWithTranspile(msg);
        if (transpiled && transpileRetries < 12) {
          transpileRetries += 1;
          attempt -= 1;
          log(
            `transpiling ${transpiled} (it ships JSX or Flow) and rebuilding`,
          );
          continue;
        }
        const culprit = matchCulpritComponent(active, msg);
        if (culprit && active.length > 1) {
          buildFailed.set(
            culprit.id,
            `bundle error: ${msg.split("\n")[0].slice(0, 200)}`,
          );
          active = active.filter((c) => c.id !== culprit.id);
          continue;
        }
        if (rn) {
          // A dependency that does not build: leave out the components that
          // import it (static-only, with the reason) and build the rest.
          // When none can be traced to it, the group fails as a whole below.
          const pkg = failingPackageOf(msg);
          const users = pkg
            ? active.filter((c) =>
                importsPackage(path.resolve(rootDir, c.file), pkg),
              )
            : [];
          if (users.length) {
            const reason = `bundle error in ${pkg}: ${buildErrorLine(msg)}`;
            for (const c of users) buildFailed.set(c.id, reason);
            log(
              `${group.label}: left out ${users.length} component(s) whose build failed (${reason})`,
            );
            active = active.filter((c) => !users.includes(c));
            continue;
          }
        }
        const next = strategies[si + 1];
        if (next) {
          log(
            `${group.label}: ${strategy.kind} preview build failed (${msg.split("\n")[0].slice(0, 200)}); trying ${next.kind}`,
          );
        }
        si += 1;
      }
    }
    if (!active.length) return { bundler: null, bundledIds: [] };
    const err = new Error(
      `preview bundle for ${group.label} failed: ${String(
        lastError?.message ?? lastError ?? "too many build attempts",
      )
        .split("\n")[0]
        .slice(0, 200)}`,
    );
    err.remaining = active;
    throw err;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Compile the stateful React preview bundle into `<out>/preview/`: one bundle
 * per App group (see `planPreviewGroups`), each with its App's own Vite config
 * when it has one, else the shared Vite build, else esbuild. A component that
 * breaks its group's build is excluded with `interactive: false`; a group that
 * cannot build at all marks only its own components `interactive: false`.
 */
export async function buildPreviewBundle({
  rootDir,
  configDir,
  out,
  components,
  cssFiles = null,
  theme = null,
  log = () => {},
  bundlers = null,
  maxPreviewBytes = DEFAULT_MAX_PREVIEW_BYTES,
  reactNative = null,
}) {
  const previewDir = path.join(out, "preview");

  // Search project root, configDir, any `apps/*` folder, and cwd for Vite/esbuild.
  const searchDirs = [rootDir, configDir, process.cwd()];
  const appsDir = path.join(rootDir, "apps");
  if (fs.existsSync(appsDir)) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith("_")) {
        searchDirs.push(path.join(appsDir, entry.name));
      }
    }
  }
  const uniqueSearchDirs = [...new Set(searchDirs.filter(Boolean))];
  const vitePath =
    bundlers?.vite !== undefined
      ? bundlers.vite
      : resolveModuleFrom("vite", uniqueSearchDirs);
  let esbuildPath =
    bundlers?.esbuild !== undefined
      ? bundlers.esbuild
      : resolveModuleFrom("esbuild", uniqueSearchDirs);
  // An App's own config loads with the Vite it installs, as its own build does.
  const appVitePathFor = (appDir) => {
    if (bundlers?.vite !== undefined) return bundlers.vite;
    if (!appDir) return null;
    try {
      return createRequire(path.join(appDir, "package.json")).resolve("vite");
    } catch {
      return null;
    }
  };

  const runVite =
    typeof bundlers?.runVite === "function"
      ? bundlers.runVite
      : (ctx) => bundleWithVite(ctx);
  const runEsbuild =
    typeof bundlers?.runEsbuild === "function"
      ? bundlers.runEsbuild
      : (ctx) => bundleWithEsbuild(ctx);

  const buildFailed = new Map();
  const groups = planPreviewGroups(components, rootDir);
  const empty = {
    built: false,
    bundler: null,
    bundledIds: [],
    buildFailed,
    groups: [],
  };
  if (!groups.length) return empty;

  // React Native is decided per group: a group whose components belong to a
  // package that depends on react-native (an App's own package.json, else
  // the repository root's) renders through react-native-web, with native
  // packages stood in. Other groups, a web App beside it included, build as
  // they always have. Without react-native-web (not in the project, and not
  // installable into the kit's cache) the React Native groups' rows are
  // static-only with the reason, and the capture goes on.
  const rnGroups = new Set(
    groups.filter(
      (g) =>
        reactNative?.enabled ??
        g.components.some((c) => fileUsesReactNative(c.file, rootDir)),
    ),
  );
  let rn = null;
  let rnDir = null;
  let rnEsbuildPath = null;
  let rnUnavailable = null;
  if (rnGroups.size) {
    const rnSearchDirs = [
      ...new Set([
        ...[...rnGroups].map((g) => g.appDir).filter(Boolean),
        ...uniqueSearchDirs,
      ]),
    ];
    rnDir = fs.mkdtempSync(
      path.join(process.env.TMPDIR || os.tmpdir(), "design-kit-native-"),
    );
    try {
      rn = createReactNativeSupport({
        rootDir,
        searchDirs: rnSearchDirs,
        shimDir: rnDir,
        reactEntry: resolveModuleFrom("react", rnSearchDirs),
        cacheDir: reactNative?.cacheDir ?? null,
        install: reactNative?.install,
        kitReplicasDir: reactNative?.kitReplicasDir,
        reactNativeReplicas: reactNative?.replicas ?? [],
        replicaPlatform: reactNative?.platform ?? "ios",
        log,
      });
      log(
        `React Native (${[...rnGroups].map((g) => g.label).join(", ")}): rendering through react-native-web (${path.relative(rootDir, rn.rnwEntry) || rn.rnwEntry})`,
      );
      // A React Native App bundles with Metro: without Vite or esbuild of
      // its own, the kit's esbuild (from its cache folder), for its groups.
      if (!vitePath && !esbuildPath)
        rnEsbuildPath = ensureEsbuild({
          cacheDir: reactNative?.cacheDir ?? null,
          install: reactNative?.install,
          log,
        });
    } catch (err) {
      fs.rmSync(rnDir, { recursive: true, force: true });
      rnDir = null;
      rn = null;
      rnUnavailable =
        `React Native preview unavailable: ${withoutLocalPaths(String(err?.message ?? err).split("\n")[0])}`.slice(
          0,
          300,
        );
      log(rnUnavailable);
      for (const group of rnGroups)
        for (const c of group.components) buildFailed.set(c.id, rnUnavailable);
    }
  }
  const webGroups = groups.filter((g) => !rnGroups.has(g));
  if (!webGroups.length && rnUnavailable) return empty;

  // With no React Native App this is main's check, unchanged. Otherwise each
  // web group without a bundler is marked below, keeping the React Native
  // groups' rows.
  if (!rnGroups.size && !vitePath && !esbuildPath) {
    throw new Error(
      "Neither vite nor esbuild is available to build the interactive preview bundle",
    );
  }

  fs.rmSync(previewDir, { recursive: true, force: true });
  const builtGroups = [];
  try {
    for (const group of groups) {
      const native = rnGroups.has(group);
      if (native && rnUnavailable) continue;
      if (!native && !vitePath && !esbuildPath) {
        // Only the React Native groups have the kit's esbuild.
        const reason =
          "Neither vite nor esbuild is available to build the interactive preview bundle";
        for (const c of group.components) buildFailed.set(c.id, reason);
        log(`${group.label}: no interactive preview (${reason})`);
        continue;
      }
      const groupOutDir = group.dir
        ? path.join(previewDir, ...group.dir.split("/"))
        : previewDir;
      try {
        const result = await buildGroupBundle({
          group,
          groupOutDir,
          rootDir,
          cssFiles,
          theme,
          log,
          vitePath,
          appVitePath: appVitePathFor(group.appDir),
          esbuildPath: esbuildPath ?? (native ? rnEsbuildPath : null),
          // A React Native App's own packages (react, react-dom) first.
          searchDirs:
            native && group.appDir
              ? [...new Set([group.appDir, ...uniqueSearchDirs])]
              : uniqueSearchDirs,
          runVite,
          runEsbuild,
          buildFailed,
          rn: native ? rn : null,
        });
        if (result.bundledIds.length) {
          builtGroups.push({
            key: group.key,
            label: group.label,
            dir: group.dir,
            entry: groupEntryFile(group.dir),
            bundler: result.bundler,
            bundledIds: result.bundledIds,
          });
          log(
            `${group.label}: built preview with ${result.bundler} (${result.bundledIds.length} of ${group.components.length} components)`,
          );
        }
      } catch (err) {
        const reason = String(err?.message ?? err)
          .split("\n")[0]
          .slice(0, 300);
        for (const comp of err?.remaining ?? group.components) {
          if (!buildFailed.has(comp.id)) buildFailed.set(comp.id, reason);
        }
        fs.rmSync(groupOutDir, { recursive: true, force: true });
        log(`${group.label}: no interactive preview (${reason})`);
      }
    }
  } finally {
    if (rnDir) fs.rmSync(rnDir, { recursive: true, force: true });
  }

  // Over the size budget, the largest group bundles go first; their
  // components stay as static captures.
  const sizes = new Map(
    builtGroups.map((g) => [
      g,
      dirBytes(g.dir ? path.join(previewDir, ...g.dir.split("/")) : previewDir),
    ]),
  );
  let total = [...sizes.values()].reduce((a, b) => a + b, 0);
  for (const g of [...builtGroups].sort(
    (a, b) => sizes.get(b) - sizes.get(a),
  )) {
    if (total <= maxPreviewBytes) break;
    const reason = `preview bundle for ${g.label} left out: preview/ would pass its ${Math.round(maxPreviewBytes / 1024 / 1024)} MiB budget`;
    for (const id of g.bundledIds) buildFailed.set(id, reason);
    fs.rmSync(g.dir ? path.join(previewDir, ...g.dir.split("/")) : previewDir, {
      recursive: true,
      force: true,
    });
    total -= sizes.get(g);
    builtGroups.splice(builtGroups.indexOf(g), 1);
    log(`${reason} (${Math.round(sizes.get(g) / 1024 / 1024)} MiB)`);
  }

  if (!builtGroups.length) {
    fs.rmSync(previewDir, { recursive: true, force: true });
    return { ...empty, groups: builtGroups };
  }
  if (builtGroups.some((g) => g.dir)) {
    const routes = {};
    for (const g of builtGroups) {
      for (const id of g.bundledIds) routes[id] = g.dir;
    }
    fs.mkdirSync(previewDir, { recursive: true });
    fs.writeFileSync(
      path.join(previewDir, "index.html"),
      previewRouterHtml(routes),
    );
  }
  const bundlerNames = [...new Set(builtGroups.map((g) => g.bundler))];
  return {
    built: true,
    bundler: bundlerNames.join(", "),
    bundledIds: builtGroups.flatMap((g) => g.bundledIds),
    buildFailed,
    groups: builtGroups,
  };
}

// ---------------------------------------------------------------------------
// Bounded Playwright smoke-check over the built preview/ bundle

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function startStaticPreviewServer(previewDir) {
  const root = path.resolve(previewDir);
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(
      new URL(req.url || "/", "http://127.0.0.1").pathname,
    );
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) && abs !== root) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
    });
    fs.createReadStream(abs).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/**
 * The line of a bundler error worth showing: esbuild's `file:line:col: ERROR:
 * text` with the file shortened to its node_modules path, else the first line.
 */
function buildErrorLine(message) {
  const lines = String(message ?? "")
    .replace(/\\/g, "/")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const error =
    lines.find((line) => /\bERROR:/.test(line)) ??
    lines.find((line) => /error/i.test(line) && !/^Build failed/i.test(line)) ??
    lines[0] ??
    "";
  return error.replace(/^.*\/node_modules\//, "node_modules/").slice(0, 200);
}

/**
 * The `native_stand_ins` rows from what the preview page recorded: one per
 * package export, sorted, a replica winning over a placeholder. A replica's
 * row also says where it came from (`source`: kit or project) and how close
 * its checks found it (`check`: {score, threshold, reference_source,
 * themes}, or "unchecked") for the replica `platform`.
 */
export function nativeStandInRows(
  recorded,
  { rootDir = null, kitReplicasDir = KIT_REPLICAS_DIR, platform = "ios" } = {},
) {
  const rows = new Map();
  for (const r of Array.isArray(recorded) ? recorded : []) {
    if (!r || typeof r.package !== "string" || typeof r.export !== "string")
      continue;
    const kind = r.kind === "replica" ? "replica" : "placeholder";
    const key = `${r.package}\0${r.export}`;
    if (rows.get(key)?.kind === "replica") continue;
    const row = { package: r.package, export: r.export, kind };
    if (kind === "replica")
      Object.assign(
        row,
        replicaCheckOf(r.replica, { rootDir, kitReplicasDir, platform }),
      );
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    a.package === b.package
      ? a.export < b.export
        ? -1
        : 1
      : a.package < b.package
        ? -1
        : 1,
  );
}

/** The replica look a project asked for (`components.replicaPlatform`). */
function replicaPlatformOf(settings) {
  return settings?.replicaPlatform === "android" ? "android" : "ios";
}

/**
 * Where a recorded replica came from and its check, from the record's
 * "kit:<package>/<Export>.web.tsx" (or "project:…") label. A replica with no
 * passing check for `platform`, or one the record does not name, is
 * "unchecked".
 */
function replicaCheckOf(label, { rootDir, kitReplicasDir, platform }) {
  const m = /^(kit|project):(.+\.web\.[cm]?[jt]sx?)$/.exec(
    typeof label === "string" ? label : "",
  );
  if (!m || m[2].split("/").includes("..")) return { check: "unchecked" };
  const base =
    m[1] === "kit"
      ? (kitReplicasDir ?? KIT_REPLICAS_DIR)
      : rootDir
        ? path.join(rootDir, PROJECT_REPLICAS_DIR)
        : null;
  const rel = m[1] === "kit" ? kitReplicaFolder(m[2]) : m[2];
  const check = base
    ? replicaCheckStatus(path.join(base, ...rel.split("/")), platform)
    : "unchecked";
  return { source: m[1], platform, check };
}

/**
 * Smoke-checks every bundled component inside headless Chromium:
 * - Mounts cleanly with zero uncaught errors -> `interactive: true` + `preview_entry`
 *   (relative to `preview/`, the root the backend serves the bundle from)
 * - Throws into ErrorBoundary / uncaught error / timeout -> `interactive: false`
 *   with `interactive_reason` recorded; preserves existing `static_html` and
 *   never fails the run.
 * - For off-page components that mount cleanly without an existing `static_html`,
 *   snapshots their rendered HTML and CSS into `html/component--<slug>@<width>.html`
 *   and `css/components.css`.
 *
 * `entries` maps a component id to its group's page under `previewDir`
 * (default `index.html`). Each group runs in its own browser context, so a
 * group whose check breaks downgrades only its own components.
 */
/**
 * True when `comp`'s static HTML is a snapshot an earlier smoke check took
 * with native stand-ins in it (no page capture, its own component file), so a
 * change of stand-ins must retake it.
 */
function retakesSnapshot(comp, width) {
  if (!comp.static_html || comp.routes?.length) return false;
  if (!comp.native_stand_ins?.length) return false;
  const slug = comp._slug || comp.id.replace(/^component:/, "");
  return comp.static_html === componentHtmlFile(slug, width);
}

export async function smokeCheckPreview({
  previewDir,
  components,
  bundledIds,
  entries = null,
  width = 1280,
  height = 800,
  timeoutMs = DEFAULT_SMOKE_TIMEOUT_MS,
  concurrency = DEFAULT_SMOKE_CONCURRENCY,
  configDir,
  playwright = null,
  replicas = {},
  log = () => {},
}) {
  const bundledSet = new Set(bundledIds);
  const toCheck = components.filter((c) => bundledSet.has(c.id));
  const staticHtmlFiles = new Map();
  const css = new CssCollector();
  if (!toCheck.length) return { staticHtmlFiles, css: "" };

  const entryOf = (comp) => entries?.get?.(comp.id) ?? "index.html";
  const byEntry = new Map();
  for (const comp of toCheck) {
    const entry = entryOf(comp);
    if (!byEntry.has(entry)) byEntry.set(entry, []);
    byEntry.get(entry).push(comp);
  }

  const settled = new Set();
  const downgrade = (comp, reason) => {
    settled.add(comp.id);
    comp.interactive = false;
    comp.interactive_reason = String(reason).slice(0, 300);
    delete comp.preview_entry;
    delete comp.native_stand_ins;
    log(`smoke-check downgraded: ${comp.id} (${comp.interactive_reason})`);
  };

  const server = await startStaticPreviewServer(previewDir);
  let browser = null;
  try {
    const { chromium } = playwright ?? loadPlaywright(configDir);
    browser = await chromium.launch({ headless: true });

    const checkOne = async (page, comp, entry) => {
      const pageErrors = [];
      const onError = (err) => pageErrors.push(String(err?.message ?? err));
      page.on("pageerror", onError);
      try {
        const url = `${server.baseUrl}/${entry}?id=${encodeURIComponent(comp.id)}&theme=light`;
        await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: timeoutMs,
        });
        await page.waitForFunction(
          () => Boolean(window.__CP_PREVIEW_STATUS__),
          null,
          { timeout: timeoutMs },
        );
        const result = await page.evaluate(
          ([captureStatic, standInsKey]) => {
            const status = window.__CP_PREVIEW_STATUS__ || null;
            if (!status || status.state !== "ready") return { status };
            const standIns = Array.isArray(window[standInsKey])
              ? window[standInsKey]
              : [];
            if (!captureStatic) return { status, standIns };
            const mount =
              document.querySelector("[data-cp-preview-mount]") ||
              document.querySelector("[data-cp-preview-root]");
            const html = mount ? mount.innerHTML : "";
            const sheets = [];
            for (const sheet of [...document.styleSheets]) {
              if (sheet.disabled) continue;
              try {
                sheets.push({
                  href: sheet.href,
                  media: sheet.media.mediaText,
                  rules: [...sheet.cssRules].map((r) => r.cssText),
                });
              } catch {
                // skip unreadable sheet
              }
            }
            return { status, html, sheets, standIns };
          },
          [!comp.static_html || retakesSnapshot(comp, width), STAND_INS_GLOBAL],
        );

        if (result?.status?.state === "ready" && pageErrors.length === 0) {
          return { ok: true, result };
        }
        return {
          ok: false,
          reason:
            result?.status?.error ||
            pageErrors[0] ||
            "component failed to render cleanly",
        };
      } catch (err) {
        return {
          ok: false,
          reason:
            pageErrors[0] ||
            String(err?.message ?? err).split("\n")[0] ||
            "smoke-check timed out",
        };
      } finally {
        page.off("pageerror", onError);
      }
    };

    for (const [entry, comps] of byEntry) {
      const outcomes = new Map();
      let context = null;
      try {
        context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: 1,
          timezoneId: "UTC",
          locale: "en-US",
          colorScheme: "light",
          reducedMotion: "reduce",
        });
        // Block all external network requests during smoke-check.
        await context.route("**/*", (route) => {
          const url = route.request().url();
          if (
            url.startsWith(server.baseUrl) ||
            url.startsWith("data:") ||
            url.startsWith("blob:")
          ) {
            return route.continue();
          }
          return route.abort("blockedbyclient");
        });
        let next = 0;
        const worker = async () => {
          const page = await context.newPage();
          page.setDefaultTimeout(timeoutMs);
          try {
            while (next < comps.length) {
              const comp = comps[next];
              next += 1;
              outcomes.set(comp.id, await checkOne(page, comp, entry));
            }
          } finally {
            await page.close().catch(() => {});
          }
        };
        const workers = Math.max(1, Math.min(concurrency, comps.length));
        await Promise.all(Array.from({ length: workers }, worker));
      } catch (err) {
        const reason = `smoke-check of ${entry} failed: ${String(err?.message ?? err).split("\n")[0]}`;
        for (const comp of comps) {
          if (!outcomes.has(comp.id))
            outcomes.set(comp.id, { ok: false, reason });
        }
      } finally {
        await context?.close().catch(() => {});
      }

      // Apply in component order so the kit's bytes do not depend on timing.
      for (const comp of comps) {
        const outcome = outcomes.get(comp.id) ?? {
          ok: false,
          reason: "smoke-check did not run",
        };
        if (!outcome.ok) {
          downgrade(comp, outcome.reason);
          continue;
        }
        const { result } = outcome;
        settled.add(comp.id);
        comp.interactive = true;
        comp.preview_entry = `${entry}?id=${comp.id}`;
        delete comp.interactive_reason;
        const standIns = nativeStandInRows(result.standIns, replicas);
        // A snapshot this check took in an earlier run shows the stand-ins of
        // that run: once a placeholder became a replica (or the other way
        // round), take it again rather than keep the old drawing.
        const retake =
          retakesSnapshot(comp, width) &&
          JSON.stringify(comp.native_stand_ins) !== JSON.stringify(standIns);
        if (standIns.length) comp.native_stand_ins = standIns;
        else delete comp.native_stand_ins;
        if ((!comp.static_html || retake) && result.html?.trim()) {
          const slug = comp._slug || comp.id.replace(/^component:/, "");
          const htmlFile = componentHtmlFile(slug, width);
          const cleanHtml = normalizeReactIds(result.html).replaceAll(
            server.baseUrl,
            "",
          );
          staticHtmlFiles.set(htmlFile, cleanHtml);
          comp.static_html = htmlFile;
          comp.css = "css/components.css";
          comp.widths = [...new Set([...(comp.widths ?? []), width])].sort(
            (a, b) => b - a,
          );
          if (comp.variants?.[0] && !comp.variants[0].static_html) {
            comp.variants[0].static_html = htmlFile;
            comp.variants[0].width = width;
          }
          if (result.sheets?.length) {
            css.add(result.sheets, (rule) => rule);
          }
        }
        log(`smoke-check ok: ${comp.id} (interactive: true)`);
      }
    }
  } catch (err) {
    // Chromium itself would not start: nothing can be checked, but every
    // component keeps the static capture it already has.
    const reason = `smoke-check could not run: ${String(err?.message ?? err).split("\n")[0]}`;
    for (const comp of toCheck) {
      if (!settled.has(comp.id)) downgrade(comp, reason);
    }
  } finally {
    await browser?.close().catch(() => {});
    await server.close();
  }

  return { staticHtmlFiles, css: css.toString() };
}

// ---------------------------------------------------------------------------
// Kit I/O and manifest merging

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function gitSha(cwd) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function mergeComponentsManifest(
  existing,
  { sha, builtAt, components, interactive, theme },
) {
  const manifest = asObject(existing);
  const sources = {
    ...asObject(manifest.sources),
    components: {
      captured: components.length,
      interactive: components.filter((c) => c.interactive).length,
      static_only: components.filter((c) => !c.interactive).length,
      has_preview_bundle: Boolean(interactive),
    },
  };
  return {
    ...manifest,
    kit_version: 1,
    sha: manifest.sha && manifest.sha !== "unknown" ? manifest.sha : sha,
    built_at: builtAt,
    sources,
    counts: {
      ...asObject(manifest.counts),
      components: components.length,
    },
    ...(theme && !manifest.theme ? { theme } : {}),
  };
}

/**
 * Write `components.json`, static `html/component--*.html` files, optional
 * `css/components.css`, updated `text.json`, `kit.mjs`, and `manifest.json`.
 */
export function writeComponentsKit(
  out,
  {
    components,
    htmlFiles = new Map(),
    css = "",
    needles = [],
    configDir = process.cwd(),
    theme = null,
    hasPreviewBundle = false,
  },
) {
  const payload = {
    schema_version: COMPONENTS_SCHEMA_VERSION,
    components,
  };
  const payloadJson = kitJson(payload);
  if (needles.length && findForbidden(payloadJson, needles)) {
    throw new Error(
      "components.json carries a forbidStrings value; refusing to write the kit",
    );
  }
  for (const [file, html] of htmlFiles) {
    if (needles.length && findForbidden(html, needles)) {
      throw new Error(
        `${file} carries a forbidStrings value; refusing to write the kit`,
      );
    }
  }

  fs.mkdirSync(path.join(out, "html"), { recursive: true });
  fs.mkdirSync(path.join(out, "css"), { recursive: true });

  for (const [file, html] of [...htmlFiles.entries()].sort(byKey(([f]) => f))) {
    const abs = path.join(out, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, html);
  }
  if (css) {
    fs.writeFileSync(path.join(out, "css/components.css"), css);
  }
  fs.writeFileSync(path.join(out, "components.json"), payloadJson);

  // Update text.json across stories, routes, and components.
  const indexRows = readJson(path.join(out, "index.json"));
  const routeRows = readJson(path.join(out, "routes.json"));
  const componentRows = components
    .filter((c) => c.static_html)
    .map((c) => ({ id: c.id, file: c.static_html }));
  const allRows = [
    ...(Array.isArray(indexRows) ? indexRows : []),
    ...(Array.isArray(routeRows) ? routeRows : []),
    ...componentRows,
  ];
  const textMap = kitText(allRows, (file) => {
    if (htmlFiles.has(file)) return htmlFiles.get(file);
    const abs = path.join(out, file);
    return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
  });
  const textJson = kitTextJson(textMap);
  if (needles.length && findForbidden(textJson, needles)) {
    throw new Error(
      "text.json carries a forbidStrings value; refusing to write the kit",
    );
  }
  fs.writeFileSync(path.join(out, "text.json"), textJson);

  const tool = path.join(out, "kit.mjs");
  if (!fs.existsSync(tool)) {
    fs.copyFileSync(new URL("./kit.mjs", import.meta.url), tool);
  }

  const manifestPath = path.join(out, "manifest.json");
  const manifest = mergeComponentsManifest(readJson(manifestPath), {
    sha: gitSha(configDir),
    builtAt: new Date().toISOString(),
    components,
    interactive: hasPreviewBundle,
    theme,
  });
  fs.writeFileSync(manifestPath, kitJson(manifest));
}

// ---------------------------------------------------------------------------
// Route-time capture helper called by capture-pages.mjs

/**
 * Convert raw browser-extracted route component records into unified entries
 * and `html/component--<slug>@<width>.html` files, merging with any existing
 * `components.json` in `out`.
 */
export function buildRouteComponentArtifacts(
  extractedByRoute,
  { repoRoot, out, needles = [] } = {},
) {
  const existingDoc = readJson(path.join(out, "components.json"));
  const existing = Array.isArray(existingDoc?.components)
    ? existingDoc.components
    : [];

  // Aggregate extracted observations by (normalizedFile, name, appSlug).
  const grouped = new Map();
  for (const obs of extractedByRoute) {
    const relFile = normalizeComponentFilePath(obs.file, repoRoot);
    const appSlug = inferAppSlug(relFile, obs.route);
    const key = `${relFile || appSlug || ""}::${obs.name}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        name: obs.name,
        file: relFile,
        export: obs.name,
        ...(appSlug ? { app_slug: appSlug } : {}),
        group: inferGroup({ file: relFile, appSlug }),
        props: obs.props || {},
        routes: [],
        widths: [],
        captures: new Map(), // width -> { html, route }
        css: obs.css || "css/routes.css",
      };
      grouped.set(key, entry);
    }
    if (obs.route && !entry.routes.includes(obs.route)) {
      entry.routes.push(obs.route);
    }
    if (obs.width && !entry.widths.includes(obs.width)) {
      entry.widths.push(obs.width);
    }
    if (
      obs.props &&
      Object.keys(obs.props).length > Object.keys(entry.props).length
    ) {
      entry.props = obs.props;
    }
    if (obs.html && !entry.captures.has(obs.width)) {
      entry.captures.set(obs.width, { html: obs.html, route: obs.route });
    }
  }

  const routeList = [...grouped.values()];
  assignIds(routeList);

  const htmlFiles = new Map();
  const routeEntries = routeList.map((entry) => {
    const widths = [...entry.widths].sort((a, b) => b - a);
    const variants = [];
    let primaryHtml = null;
    for (const width of widths) {
      const cap = entry.captures.get(width);
      if (!cap?.html) continue;
      const file = componentHtmlFile(entry._slug, width);
      if (needles.length) {
        const leak = findForbidden(
          [cap.html, visibleText(cap.html), JSON.stringify(entry.props)].join(
            "\n",
          ),
          needles,
        );
        if (leak) {
          throw new Error(
            `component ${entry.id} carried a forbidStrings value; nothing was written`,
          );
        }
      }
      htmlFiles.set(file, cap.html);
      if (!primaryHtml) primaryHtml = file;
      variants.push({
        name: "default",
        label: "Default",
        width,
        route: cap.route,
        static_html: file,
      });
    }
    return {
      id: entry.id,
      name: entry.name,
      file: entry.file,
      export: entry.export,
      ...(entry.app_slug ? { app_slug: entry.app_slug } : {}),
      group: entry.group,
      ...(Object.keys(entry.props).length ? { props: entry.props } : {}),
      variants,
      interactive: false,
      static_html: primaryHtml,
      css: entry.css,
      routes: entry.routes.sort(),
      widths,
    };
  });

  // Preserve non-route components already in components.json (for example from
  // a previous capture components run) while refreshing route captures.
  const storyRows = readJson(path.join(out, "index.json")) ?? [];
  const merged = unifyComponents({
    routeComponents: [...existing, ...routeEntries],
    storyRows: Array.isArray(storyRows) ? storyRows : [],
  });
  return { components: merged, htmlFiles };
}

// ---------------------------------------------------------------------------
// Main command: `design-kit capture components [--interactive]`

/**
 * Discovers components & CSF 3 stories, unifies them with any route-captured
 * components and `index.json` stories, optionally compiles the zero-Storybook
 * stateful JS `preview/` bundle and smoke-checks it in Chromium, and writes
 * `components.json` into the kit directory.
 */
export async function captureComponents(config, options = {}) {
  const settings = config?.components ?? {};
  if (settings.enabled === false && !options.force) {
    throw new ConfigError(
      "components capture is disabled in design-kit.config.json",
    );
  }
  const log =
    options.log ??
    ((message) => process.stderr.write(`[design-kit] ${message}\n`));
  const configDir = config?.configDir ?? process.cwd();
  const rootDir = path.resolve(options.root ?? settings.root ?? configDir);
  const out = path.resolve(
    options.out ??
      config?.out ??
      path.join(process.env.TMPDIR || os.tmpdir(), "design-kit"),
  );
  const interactive =
    options.interactive !== undefined
      ? Boolean(options.interactive)
      : Boolean(settings.interactive);
  const maxComponents =
    options.maxComponents ?? settings.maxComponents ?? DEFAULT_MAX_COMPONENTS;
  const maxComponentsPerApp =
    options.maxComponentsPerApp ??
    settings.maxComponentsPerApp ??
    DEFAULT_MAX_COMPONENTS_PER_APP;
  const smokeTimeoutMs =
    options.timeoutMs ?? settings.smokeTimeoutMs ?? DEFAULT_SMOKE_TIMEOUT_MS;
  const primaryViewport = settings.widths?.[0] ?? { width: 1280, height: 800 };

  const existingDoc = readJson(path.join(out, "components.json"));
  const routeComponents = Array.isArray(existingDoc?.components)
    ? existingDoc.components
    : [];
  const storyRows = readJson(path.join(out, "index.json")) ?? [];

  const { components: sourceComponents, stories: csfStories } =
    discoverSourceComponents(rootDir, {
      include: settings.include,
      exclude: settings.exclude,
    });

  let unified = unifyComponents({
    routeComponents,
    sourceComponents,
    csfStories,
    storyRows: Array.isArray(storyRows) ? storyRows : [],
  });

  if (options.only?.length) {
    const wanted = new Set(
      options.only.map((v) => v.trim().toLowerCase()).filter(Boolean),
    );
    unified = unified.filter(
      (c) =>
        wanted.has(c.id.toLowerCase()) ||
        wanted.has(c.name.toLowerCase()) ||
        wanted.has(c.id.replace(/^component:/, "").toLowerCase()),
    );
  }

  const discovered = unified.length;
  const capResult = capComponentsPerApp(unified, {
    maxPerApp: maxComponentsPerApp,
    maxTotal: maxComponents,
  });
  unified = capResult.components;
  for (const { group, kept, total } of capResult.capped) {
    log(
      `capped ${group ? `App ${group}` : "shared components"}: kept ${kept} of ${total} components`,
    );
  }
  if (unified.length < discovered) {
    log(
      `capping component capture to ${unified.length} of ${discovered} discovered components (at most ${maxComponentsPerApp} per App, ${maxComponents} in all)`,
    );
  }

  const needles = forbiddenNeedles([
    ...(config?.pages?.forbidStrings ?? []),
    ...(options.forbidStrings ?? []),
  ]);

  let htmlFiles = new Map();
  let extraCss = "";
  let hasPreviewBundle = false;

  if (interactive && unified.length) {
    log(
      `building stateful JS preview bundle for ${unified.length} component${unified.length === 1 ? "" : "s"}...`,
    );
    const buildResult = await buildPreviewBundle({
      rootDir,
      configDir,
      out,
      components: unified,
      cssFiles: settings.css,
      theme: config?.theme ?? null,
      log,
      bundlers: options.bundlers ?? null,
      maxPreviewBytes:
        options.maxPreviewBytes ??
        settings.maxPreviewBytes ??
        DEFAULT_MAX_PREVIEW_BYTES,
      reactNative: {
        ...options.reactNative,
        replicas: Array.isArray(settings.reactNativeReplicas)
          ? settings.reactNativeReplicas
          : [],
        platform: replicaPlatformOf(settings),
      },
    });
    const byId = new Map(unified.map((c) => [c.id, c]));
    for (const [id, reason] of buildResult.buildFailed) {
      const comp = byId.get(id);
      if (comp) {
        comp.interactive = false;
        comp.interactive_reason = reason;
        delete comp.preview_entry;
      }
    }
    if (buildResult.built && buildResult.bundledIds.length) {
      const previewDir = path.join(out, "preview");
      const previewLeak = scanPreviewBundleForForbidden(previewDir, needles);
      if (previewLeak) {
        fs.rmSync(previewDir, { recursive: true, force: true });
        throw new Error(
          `preview/${previewLeak.file} carries a forbidStrings value; removed preview/ and refused to write the kit`,
        );
      }
      hasPreviewBundle = true;
      log(
        `built preview/ for ${buildResult.groups.length} group${buildResult.groups.length === 1 ? "" : "s"} with ${buildResult.bundler} (${buildResult.bundledIds.length} entries); running Playwright smoke-check...`,
      );
      const entries = new Map();
      for (const group of buildResult.groups) {
        for (const id of group.bundledIds) entries.set(id, group.entry);
      }
      const smoke = await smokeCheckPreview({
        previewDir,
        components: unified,
        bundledIds: buildResult.bundledIds,
        entries,
        concurrency: options.smokeConcurrency ?? DEFAULT_SMOKE_CONCURRENCY,
        width: primaryViewport.width,
        height: primaryViewport.height,
        timeoutMs: smokeTimeoutMs,
        configDir,
        playwright: options.playwright,
        replicas: {
          rootDir,
          kitReplicasDir:
            options.reactNative?.kitReplicasDir ?? KIT_REPLICAS_DIR,
          platform: replicaPlatformOf(settings),
        },
        log,
      });
      htmlFiles = smoke.staticHtmlFiles;
      extraCss = smoke.css;
    }
  }

  writeComponentsKit(out, {
    components: unified,
    htmlFiles,
    css: extraCss,
    needles,
    configDir,
    theme: config?.theme ?? null,
    hasPreviewBundle,
  });

  const interactiveCount = unified.filter((c) => c.interactive).length;
  log(
    `done: ${unified.length} components (${interactiveCount} interactive, ${unified.length - interactiveCount} static-only) into ${out}`,
  );
  return {
    out,
    total: unified.length,
    interactive: interactiveCount,
    staticOnly: unified.length - interactiveCount,
    hasPreviewBundle,
  };
}
