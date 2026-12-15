/**
 * Replicas of native React Native components, and how close each is to the
 * device: `design-kit replica check` and `design-kit replica list`.
 *
 * A replica is a web component (`<package>/<Export>.web.tsx`) that stands in
 * for a native-only export when the kit captures a React Native project
 * (see react-native-preview.mjs). `replica check` renders one in the kit's
 * headless Chromium through react-native-web, compares it with a reference
 * screenshot from a simulator or emulator inside the page (a canvas pixel
 * diff with anti-alias tolerance), and records the result beside the
 * replica as `<Export>.check.json`, with a side-by-side PNG. A replica with
 * no passing check against a simulator or emulator screenshot is
 * `unchecked`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ConfigError } from "./config.mjs";
import { loadPlaywright } from "./playwright.mjs";
import {
  KIT_REPLICAS_DIR,
  PLATFORM_EXTENSIONS,
  PROJECT_REPLICAS_DIR,
  ensureEsbuild,
  ensureReactNativeWeb,
  findPackageDir,
  kitReplicaFolder,
  withoutLocalPaths,
} from "./react-native-preview.mjs";

/**
 * The most a replica may differ from its reference, in percent of pixels,
 * for its check to pass. Set from the built-in replicas' own scores, with
 * headroom for the runner's fonts; see src/replicas/README.md.
 */
export const DEFAULT_REPLICA_THRESHOLD = 12;

/**
 * How far apart two pixels' colours may be and still count as the same
 * (pixelmatch's YIQ distance, 0 to 1).
 */
export const COLOR_TOLERANCE = 0.05;

export const REPLICA_PLATFORMS = ["ios", "android"];
export const REPLICA_THEMES = ["light", "dark"];

/** Where a reference came from. Only device screenshots make a replica checked. */
export const REFERENCE_SOURCES = {
  "ios-simulator": "iOS simulator",
  "android-emulator": "Android emulator",
  published: "published screenshot",
};

const REPLICA_EXTENSIONS = [".web.tsx", ".web.ts", ".web.jsx", ".web.js"];

/** The `window` key a replica reads its platform from (`ios` unless set). */
export const PLATFORM_GLOBAL = "__CP_REPLICA_PLATFORM__";

// ---------------------------------------------------------------------------
// Lookup

/** `<package>/<Export>` -> `{ pkg, exportName }`; scoped packages keep their scope. */
export function parseReplicaTarget(target) {
  const text = String(target ?? "").trim();
  const at = text.lastIndexOf("/");
  const pkg = at > 0 ? text.slice(0, at) : "";
  const exportName = at > 0 ? text.slice(at + 1) : "";
  const validPkg = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(pkg);
  if (!validPkg || !/^[A-Za-z_$][\w$]*$/.test(exportName))
    throw new ConfigError(
      `name the replica as <package>/<Export> (for example expo-blur/BlurView, or react-native-maps/default for a default export), got "${text}"`,
    );
  return { pkg, exportName };
}

/** The replica file for `pkg`'s `exportName` in `base`, or null. */
export function replicaFileIn(base, pkg, exportName) {
  for (const ext of REPLICA_EXTENSIONS) {
    const file = path.join(base, pkg, `${exportName}${ext}`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * The replica the kit would use: the project's
 * (`.design-kit/replicas/<package>/<Export>.web.tsx`), else the built-in one.
 */
export function findReplica({
  rootDir,
  pkg,
  exportName,
  kitReplicasDir = KIT_REPLICAS_DIR,
}) {
  const project = rootDir
    ? replicaFileIn(path.join(rootDir, PROJECT_REPLICAS_DIR), pkg, exportName)
    : null;
  if (project) return { file: project, source: "project" };
  const kit = replicaFileIn(kitReplicasDir, kitReplicaFolder(pkg), exportName);
  if (kit) return { file: kit, source: "kit" };
  return null;
}

/** `<dir>/<Export>.web.tsx` -> `<dir>/<Export>.check.json`. */
export function checkFileFor(replicaFile) {
  return replicaFile.replace(/\.web\.[cm]?[jt]sx?$/, ".check.json");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The checks recorded for a replica file (its `.check.json`), oldest first. */
export function readReplicaChecks(replicaFile) {
  const doc = readJson(checkFileFor(replicaFile));
  if (!doc || typeof doc !== "object") return [];
  const list = Array.isArray(doc.checks) ? doc.checks : [doc];
  return list.filter(
    (c) => c && typeof c === "object" && Number.isFinite(c.score),
  );
}

/**
 * How close a replica is on `platform`: `{ score, threshold, reference_source,
 * themes }` when its checks against a simulator or emulator screenshot for
 * that platform all pass (the score is the largest), else `"unchecked"`.
 * A check against a published screenshot never makes a replica checked.
 */
export function replicaCheckStatus(replicaFile, platform = "ios") {
  const sha = replicaSha(replicaFile);
  const checks = readReplicaChecks(replicaFile).filter(
    (c) =>
      c.replica_sha === sha &&
      (c.platform ?? "ios") === platform &&
      c.reference_source !== "published" &&
      REFERENCE_SOURCES[c.reference_source ?? "ios-simulator"],
  );
  if (!checks.length) return "unchecked";
  const passed = (c) =>
    c.score <=
    (Number.isFinite(c.threshold) ? c.threshold : DEFAULT_REPLICA_THRESHOLD);
  if (!checks.every(passed)) return "unchecked";
  const worst = checks.reduce((a, b) => (b.score > a.score ? b : a));
  return {
    score: worst.score,
    threshold: Number.isFinite(worst.threshold)
      ? worst.threshold
      : DEFAULT_REPLICA_THRESHOLD,
    reference_source: worst.reference_source ?? "ios-simulator",
    themes: [...new Set(checks.map((c) => c.theme ?? "light"))].sort(),
  };
}

/**
 * A short hash of a replica file's source (line endings normalized). A check
 * counts only for the source it rendered: editing the replica, or writing a
 * project replica where a check of the built-in one was recorded, leaves it
 * unchecked until it is checked again.
 */
export function replicaSha(replicaFile) {
  try {
    const source = fs.readFileSync(replicaFile, "utf8").replace(/\r\n/g, "\n");
    return createHash("sha256").update(source).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

/** "3.1% from iOS simulator" or "unchecked", for captions and `kit show`. */
export function describeCheck(check) {
  if (!check || check === "unchecked") return "unchecked";
  return `${check.score}% from ${REFERENCE_SOURCES[check.reference_source] ?? check.reference_source}`;
}

/**
 * The check file's contents with `entry` recorded: it replaces an earlier
 * check against the same reference, theme and platform, and its fields are
 * also the file's top-level fields (the latest check).
 */
export function recordCheck(existing, entry) {
  const previous =
    existing && typeof existing === "object"
      ? Array.isArray(existing.checks)
        ? existing.checks
        : Number.isFinite(existing.score)
          ? [existing]
          : []
      : [];
  const same = (c) =>
    c.reference === entry.reference &&
    (c.theme ?? "light") === entry.theme &&
    (c.platform ?? "ios") === entry.platform &&
    (c.case ?? null) === (entry.case ?? null);
  const checks = [
    ...previous
      .filter((c) => c && !same(c))
      .map(({ checks: _drop, ...rest }) => rest),
    entry,
  ];
  return { ...entry, checks };
}

// ---------------------------------------------------------------------------
// Images

/** `{ width, height }` of a PNG, from its header. */
export function pngSize(buffer) {
  const sig = "89504e470d0a1a0a";
  if (buffer.length < 24 || buffer.subarray(0, 8).toString("hex") !== sig)
    throw new Error("the reference is not a PNG file");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const dataUrl = (buffer) =>
  `data:image/png;base64,${buffer.toString("base64")}`;

/**
 * Runs in the page: compares two images at `width` x `height` (CSS pixels)
 * and draws a side-by-side image (reference, replica, differences in red).
 * A pixel differs when its colour is further than `tolerance` from the other
 * image's pixel and from each of that pixel's 8 neighbours, both ways, so
 * anti-aliased edges and sub-pixel shifts do not count.
 */
async function comparePixelsInPage({
  reference,
  replica,
  width,
  height,
  tolerance,
  labels,
}) {
  const load = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("could not load an image"));
      img.src = src;
    });
  const [a, b] = await Promise.all([load(reference), load(replica)]);
  const pixels = (img) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  };
  const pa = pixels(a);
  const pb = pixels(b);
  const maxDelta = 35215 * tolerance * tolerance;
  const yiq = (p, i) => {
    // Blend onto white so transparent pixels compare as what is seen.
    const alpha = p[i + 3] / 255;
    const r = 255 + (p[i] - 255) * alpha;
    const g = 255 + (p[i + 1] - 255) * alpha;
    const bl = 255 + (p[i + 2] - 255) * alpha;
    return [
      r * 0.29889531 + g * 0.58662247 + bl * 0.11448223,
      r * 0.59597799 - g * 0.2741761 - bl * 0.32180189,
      r * 0.21147017 - g * 0.52261711 + bl * 0.31114694,
    ];
  };
  const toYiq = (p) => {
    const out = new Float32Array(width * height * 3);
    for (let n = 0; n < width * height; n += 1) {
      const [y, i, q] = yiq(p, n * 4);
      out[n * 3] = y;
      out[n * 3 + 1] = i;
      out[n * 3 + 2] = q;
    }
    return out;
  };
  const ya = toYiq(pa);
  const yb = toYiq(pb);
  const delta = (s, i, t, j) => {
    const dy = s[i * 3] - t[j * 3];
    const di = s[i * 3 + 1] - t[j * 3 + 1];
    const dq = s[i * 3 + 2] - t[j * 3 + 2];
    return 0.5053 * dy * dy + 0.299 * di * di + 0.1957 * dq * dq;
  };
  const nearMatch = (s, t, x, y) => {
    const i = y * width + x;
    for (let dy = -1; dy <= 1; dy += 1) {
      const yy = y + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        const xx = x + dx;
        if (xx < 0 || xx >= width) continue;
        if (delta(s, i, t, yy * width + xx) <= maxDelta) return true;
      }
    }
    return false;
  };
  const differs = new Uint8Array(width * height);
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (delta(ya, i, yb, i) <= maxDelta) continue;
      if (nearMatch(ya, yb, x, y) && nearMatch(yb, ya, x, y)) continue;
      differs[i] = 1;
      count += 1;
    }
  }

  // Side by side at 2x: reference | replica | differences, under a label row.
  const scale = 2;
  const gap = 8;
  const head = 22;
  const out = document.createElement("canvas");
  out.width = (width * 3 + gap * 2) * scale;
  out.height = (height + head) * scale;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(a, 0, head * scale, width * scale, height * scale);
  ctx.drawImage(
    b,
    (width + gap) * scale,
    head * scale,
    width * scale,
    height * scale,
  );
  const diff = ctx.createImageData(width, height);
  for (let n = 0; n < width * height; n += 1) {
    const grey = 255 - (255 - ya[n * 3]) * 0.25;
    diff.data[n * 4] = differs[n] ? 230 : grey;
    diff.data[n * 4 + 1] = differs[n] ? 40 : grey;
    diff.data[n * 4 + 2] = differs[n] ? 40 : grey;
    diff.data[n * 4 + 3] = 255;
  }
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = width;
  diffCanvas.height = height;
  diffCanvas.getContext("2d").putImageData(diff, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    diffCanvas,
    (width + gap) * 2 * scale,
    head * scale,
    width * scale,
    height * scale,
  );
  ctx.fillStyle = "#111827";
  ctx.font = `${12 * scale}px -apple-system, system-ui, sans-serif`;
  labels.forEach((label, n) =>
    ctx.fillText(label, ((width + gap) * n + 2) * scale, 15 * scale),
  );
  return {
    score: Math.round((count / (width * height)) * 1000) / 10,
    sideBySide: out.toDataURL("image/png"),
  };
}

/** Compare two PNG buffers in a Chromium `page`; returns `{ score, sideBySide }`. */
export async function comparePngs(
  page,
  { reference, replica, width, height, labels, tolerance = COLOR_TOLERANCE },
) {
  const result = await page.evaluate(comparePixelsInPage, {
    reference: dataUrl(reference),
    replica: dataUrl(replica),
    width,
    height,
    tolerance,
    labels: labels ?? ["reference", "replica", "differences"],
  });
  return {
    score: result.score,
    sideBySide: Buffer.from(result.sideBySide.split(",")[1], "base64"),
  };
}

// ---------------------------------------------------------------------------
// Rendering

/**
 * Props from the command line's JSON, with two forms for what JSON has no
 * word for: `{"$date": "<ISO time>"}` is a Date, and `{"$el": "<Export>",
 * "props": {…}}` an element of the replica's package (`Picker.Item`,
 * `Marker`) or of react-native (`Text`, `View`).
 */
export function elementNames(value, names = new Set()) {
  if (Array.isArray(value)) for (const v of value) elementNames(v, names);
  else if (value && typeof value === "object") {
    if (typeof value.$el === "string") names.add(value.$el.split(".")[0]);
    for (const v of Object.values(value)) elementNames(v, names);
  }
  return names;
}

const REVIVE_SOURCE = `
function pick(mod, name) {
  if (!mod) return undefined;
  if (mod.default !== undefined) return mod.default;
  return mod[name];
}
function lookup(name) {
  const [head, ...rest] = name.split(".");
  let value = head in __modules ? pick(__modules[head], head) : __rn[head];
  for (const key of rest) value = value == null ? undefined : value[key];
  if (value == null) throw new Error("no element named " + name + " in the replica's package or react-native");
  return value;
}
function revive(value, key) {
  if (Array.isArray(value)) return value.map((v, n) => revive(v, n));
  if (value && typeof value === "object") {
    if (typeof value.$date === "string") return new Date(value.$date);
    if (typeof value.$el === "string") {
      const props = revive(value.props || {});
      const children = value.children === undefined ? props.children : revive(value.children);
      return React.createElement(lookup(value.$el), { key, ...props }, children);
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = revive(v);
    return out;
  }
  return value;
}
`;

function stageHtml({ width, height, theme, backdrop, script }) {
  const background = theme === "dark" ? "#000000" : "#ffffff";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<style>
html, body { margin: 0; padding: 0; background: ${background}; color-scheme: ${theme}; }
body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Helvetica Neue", Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; }
#canvas { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; }
#backdrop { position: absolute; inset: 0; width: 100%; height: 100%; }
#stage { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
#stage > div { width: 100%; display: flex; align-items: center; justify-content: center; }
</style></head>
<body><div id="canvas">${backdrop ? `<img id="backdrop" src="${backdrop}" alt="" />` : ""}<div id="stage"></div></div>
<script type="module">${script.replace(/<\/script/gi, "<\\/script")}</script>
</body></html>`;
}

function resolveFrom(name, dirs) {
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      return createRequire(path.join(dir, "package.json")).resolve(name);
    } catch {
      // try the next folder
    }
  }
  return null;
}

/**
 * Bundle `replicaFile` with an entry that renders it with `props` into
 * `#stage`. Returns the script text. react-native resolves to
 * react-native-web (the project's, else the kit's cache folder's), and the
 * build is the project's esbuild, else the kit's own, else its cache's.
 */
export async function bundleReplica({
  rootDir,
  replicaFile,
  exportName,
  props,
  siblings,
  platform,
  cacheDir = null,
  install,
  log = () => {},
}) {
  const kitDir = path.dirname(fileURLToPath(import.meta.url));
  const searchDirs = [rootDir, path.dirname(replicaFile), kitDir];
  const reactEntry = resolveFrom("react", searchDirs);
  if (!reactEntry)
    throw new Error("react was not found: add react to the project");
  const reactDir = findPackageDir("react", searchDirs);
  const reactVersion = reactDir
    ? (readJson(path.join(reactDir, "package.json"))?.version ?? null)
    : null;
  const { rnwEntry, reactDomDir } = ensureReactNativeWeb({
    searchDirs,
    reactVersion,
    cacheDir,
    install,
    log,
  });
  const domRequire = createRequire(path.join(reactDomDir, "package.json"));
  const resolved = {
    react: reactEntry,
    "react/jsx-runtime": resolveFrom("react/jsx-runtime", searchDirs),
    "react/jsx-dev-runtime": resolveFrom("react/jsx-dev-runtime", searchDirs),
    "react-dom": domRequire.resolve("react-dom"),
    "react-dom/client": domRequire.resolve("react-dom/client"),
    "react-native": rnwEntry,
  };
  const esbuildPath =
    resolveFrom("esbuild", searchDirs) ??
    ensureEsbuild({ cacheDir, install, log });
  const esbuildMod = await import(pathToFileURL(esbuildPath).href);
  const esbuild = esbuildMod.default ?? esbuildMod;

  const norm = (p) => JSON.stringify(p.replace(/\\/g, "/"));
  const imports = [`import * as __main from ${norm(replicaFile)};`];
  const modules = [`${JSON.stringify(exportName)}: __main`];
  [...siblings].forEach(([name, file], n) => {
    imports.push(`import * as __sibling${n} from ${norm(file)};`);
    modules.push(`${JSON.stringify(name)}: __sibling${n}`);
  });
  const entry = `import React from "react";
import { createRoot } from "react-dom/client";
import * as __rn from "react-native";
${imports.join("\n")}
globalThis.${PLATFORM_GLOBAL} = ${JSON.stringify(platform)};
const __modules = { ${modules.join(", ")} };
${REVIVE_SOURCE}
const Replica = pick(__main, ${JSON.stringify(exportName)});
if (!Replica) throw new Error("the replica file has no default export and no export named ${exportName}");
createRoot(document.getElementById("stage")).render(
  React.createElement("div", null, React.createElement(Replica, revive(${JSON.stringify(props)})))
);
const ready = () => requestAnimationFrame(() => requestAnimationFrame(() => { window.__CP_REPLICA_READY__ = true; }));
document.fonts && document.fonts.ready ? document.fonts.ready.then(ready) : ready();
`;
  const result = await esbuild.build({
    stdin: {
      contents: entry,
      resolveDir: path.dirname(replicaFile),
      loader: "tsx",
      sourcefile: "replica-check-entry.tsx",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    jsx: "automatic",
    minify: true,
    resolveExtensions: PLATFORM_EXTENSIONS,
    define: {
      "process.env.NODE_ENV": '"production"',
      __DEV__: "false",
      global: "globalThis",
    },
    loader: { ".png": "dataurl", ".jpg": "dataurl", ".svg": "dataurl" },
    plugins: [
      {
        name: "design-kit-replica-check",
        setup(build) {
          build.onResolve(
            { filter: /^(react|react-dom|react-native)(\/.*)?$/ },
            (args) =>
              resolved[args.path] ? { path: resolved[args.path] } : null,
          );
        },
      },
    ],
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}

/**
 * Render a replica and compare it with a reference screenshot. Returns the
 * check entry (`{ replica, reference, score, threshold, passed, theme,
 * platform, reference_source, width, height, checked_at }`), the side-by-side
 * PNG and the replica's own render, and writes neither.
 */
export async function runReplicaCheck({
  rootDir = process.cwd(),
  target,
  reference,
  props = {},
  width,
  height,
  scale,
  theme = "light",
  platform = "ios",
  threshold = DEFAULT_REPLICA_THRESHOLD,
  backdrop = null,
  referenceSource,
  kitReplicasDir = KIT_REPLICAS_DIR,
  replicaFile = null,
  cacheDir = null,
  install,
  playwright = null,
  browser = null,
  caseId = null,
  log = () => {},
}) {
  const { pkg, exportName } = parseReplicaTarget(target);
  if (!REPLICA_THEMES.includes(theme))
    throw new ConfigError(`--theme takes light or dark, got ${theme}`);
  if (!REPLICA_PLATFORMS.includes(platform))
    throw new ConfigError(`--platform takes ios or android, got ${platform}`);
  const source =
    referenceSource ??
    (platform === "android" ? "android-emulator" : "ios-simulator");
  if (!REFERENCE_SOURCES[source])
    throw new ConfigError(
      `--reference-source takes ${Object.keys(REFERENCE_SOURCES).join(", ")}, got ${source}`,
    );
  const found = replicaFile
    ? { file: replicaFile, source: "given" }
    : findReplica({ rootDir, pkg, exportName, kitReplicasDir });
  if (!found)
    throw new ConfigError(
      `no replica for ${pkg}/${exportName}: write ${PROJECT_REPLICAS_DIR}/${pkg}/${exportName}.web.tsx`,
    );
  const refBuffer = fs.readFileSync(reference);
  const refSize = pngSize(refBuffer);
  let cssWidth = width;
  let cssHeight = height;
  let pixelScale = scale;
  if (!cssWidth) {
    pixelScale = pixelScale ?? 3;
    cssWidth = Math.round(refSize.width / pixelScale);
  }
  pixelScale = pixelScale ?? refSize.width / cssWidth;
  if (!cssHeight) cssHeight = Math.round(refSize.height / pixelScale);

  // Elements the props name ($el) from the replica's package: their replicas,
  // from the same folder first.
  const siblings = new Map();
  for (const name of elementNames(props)) {
    if (name === exportName) continue;
    const near = REPLICA_EXTENSIONS.map((ext) =>
      path.join(path.dirname(found.file), `${name}${ext}`),
    ).find((file) => fs.existsSync(file));
    const file =
      near ??
      findReplica({ rootDir, pkg, exportName: name, kitReplicasDir })?.file;
    if (file) siblings.set(name, file);
  }

  const script = await bundleReplica({
    rootDir,
    replicaFile: found.file,
    exportName,
    props,
    siblings,
    platform,
    cacheDir,
    install,
    log,
  });

  const ownBrowser = !browser;
  if (ownBrowser) {
    const { chromium } = playwright ?? loadPlaywright(rootDir);
    browser = await chromium.launch({ headless: true });
  }
  let context = null;
  try {
    context = await browser.newContext({
      viewport: { width: cssWidth, height: cssHeight },
      deviceScaleFactor: pixelScale,
      colorScheme: theme,
      reducedMotion: "reduce",
      locale: "en-US",
      timezoneId: "UTC",
    });
    await context.route("**/*", (route) => route.abort("blockedbyclient"));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(String(err?.message ?? err)));
    await page.setContent(
      stageHtml({
        width: cssWidth,
        height: cssHeight,
        theme,
        backdrop: backdrop ? dataUrl(fs.readFileSync(backdrop)) : null,
        script,
      }),
    );
    try {
      await page.waitForFunction(
        () => window.__CP_REPLICA_READY__ === true,
        null,
        {
          timeout: 10_000,
        },
      );
    } catch {
      throw new Error(
        `the replica did not render${errors.length ? `: ${errors[0]}` : ""}`,
      );
    }
    if (errors.length) throw new Error(`the replica threw: ${errors[0]}`);
    const rendered = await page.locator("#canvas").screenshot({ type: "png" });
    const sourceLabel = REFERENCE_SOURCES[source];
    const compared = await comparePngs(page, {
      reference: refBuffer,
      replica: rendered,
      width: cssWidth,
      height: cssHeight,
      labels: [sourceLabel, `replica (${theme})`, "differences"],
    });
    const entry = {
      replica: `${pkg}/${exportName}`,
      replica_source: found.source,
      replica_sha: replicaSha(found.file),
      ...(caseId ? { case: caseId } : {}),
      reference: displayPath(reference, rootDir),
      score: compared.score,
      threshold,
      passed: compared.score <= threshold,
      theme,
      platform,
      reference_source: source,
      width: cssWidth,
      height: cssHeight,
      checked_at: new Date().toISOString(),
    };
    return {
      entry,
      sideBySide: compared.sideBySide,
      rendered,
      replicaFile: found.file,
      replicaSource: found.source,
    };
  } finally {
    await context?.close().catch(() => {});
    if (ownBrowser) await browser.close().catch(() => {});
  }
}

/** A path for check.json: relative to `rootDir` when inside it, else the file's name. */
function displayPath(file, rootDir) {
  const abs = path.resolve(file);
  const rel = path.relative(path.resolve(rootDir), abs);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel))
    return rel.split(path.sep).join("/");
  return withoutLocalPaths(path.basename(abs));
}

/** Write a check's result beside the replica: check.json and the side-by-side PNG. */
export function writeCheck({ checkFile, entry, sideBySide, sideBySideFile }) {
  fs.mkdirSync(path.dirname(checkFile), { recursive: true });
  const doc = recordCheck(readJson(checkFile), entry);
  fs.writeFileSync(checkFile, `${JSON.stringify(doc, null, 2)}\n`);
  if (sideBySide && sideBySideFile) {
    fs.mkdirSync(path.dirname(sideBySideFile), { recursive: true });
    fs.writeFileSync(sideBySideFile, sideBySide);
  }
  return doc;
}

// ---------------------------------------------------------------------------
// Command line

export const REPLICA_USAGE = `usage: design-kit replica <check|list> ...

  replica check <package>/<Export> --reference <png>
                    render the replica (the project's
                    .design-kit/replicas/<package>/<Export>.web.tsx, else the
                    kit's built-in one) in headless Chromium and compare it
                    with a simulator or emulator screenshot cropped to the
                    component. Writes <Export>.check.json beside the project's
                    replica folder and a side-by-side PNG; exits 1 when the
                    score (percent of pixels that differ) is over the threshold
      [--props <json>|@<file>]   the component's props; {"$date": iso} is a
                    Date, {"$el": "Picker.Item", "props": {…}} an element
      [--width <css px> --height <css px>]   the reference's size in points
                    (default: its pixel size / --scale, 3)
      [--scale <n>] [--theme light|dark] [--platform ios|android]
      [--threshold <percent>] (default ${DEFAULT_REPLICA_THRESHOLD})
      [--backdrop <png>]   drawn under the replica (for a BlurView)
      [--reference-source ios-simulator|android-emulator|published]
                    a published screenshot never makes a replica checked
      [--root <dir>] [--out <check.json>] [--side-by-side <png>]
  replica list [--kit <kit folder>]
                    every native stand-in in the kit's components.json: its
                    placeholders, and its replicas with their check`;

function parseArgs(argv, spec) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!(name in spec))
      throw new ConfigError(`unknown option ${arg}\n\n${REPLICA_USAGE}`);
    const value = argv[i + 1];
    if (value === undefined) throw new ConfigError(`${arg} needs a value`);
    options[name] = value;
    i += 1;
  }
  return { options, positional };
}

function positiveNumber(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw new ConfigError(`${name} takes a positive number, got ${value}`);
  return n;
}

function parseProps(value) {
  if (value === undefined) return {};
  const text = value.startsWith("@")
    ? fs.readFileSync(value.slice(1), "utf8")
    : value;
  try {
    const props = JSON.parse(text);
    if (!props || typeof props !== "object" || Array.isArray(props))
      throw new Error("not an object");
    return props;
  } catch (err) {
    throw new ConfigError(`--props takes a JSON object: ${err.message}`);
  }
}

async function checkCommand(argv, io) {
  const { options, positional } = parseArgs(argv, {
    reference: 1,
    props: 1,
    width: 1,
    height: 1,
    scale: 1,
    theme: 1,
    platform: 1,
    threshold: 1,
    backdrop: 1,
    "reference-source": 1,
    root: 1,
    out: 1,
    "side-by-side": 1,
  });
  if (positional.length !== 1)
    throw new ConfigError(
      `replica check needs one <package>/<Export>\n\n${REPLICA_USAGE}`,
    );
  if (!options.reference)
    throw new ConfigError("replica check needs --reference <png>");
  const rootDir = path.resolve(options.root ?? ".");
  const target = positional[0];
  const { pkg, exportName } = parseReplicaTarget(target);
  const theme = options.theme ?? "light";
  const platform = options.platform ?? "ios";
  const result = await runReplicaCheck({
    rootDir,
    target,
    reference: path.resolve(options.reference),
    props: parseProps(options.props),
    width: positiveNumber(options.width, "--width"),
    height: positiveNumber(options.height, "--height"),
    scale: positiveNumber(options.scale, "--scale"),
    theme,
    platform,
    threshold:
      positiveNumber(options.threshold, "--threshold") ??
      DEFAULT_REPLICA_THRESHOLD,
    backdrop: options.backdrop ? path.resolve(options.backdrop) : null,
    referenceSource: options["reference-source"],
    log: io.log,
  });
  const checkFile = options.out
    ? path.resolve(options.out)
    : path.join(rootDir, PROJECT_REPLICAS_DIR, pkg, `${exportName}.check.json`);
  const sideBySideFile = options["side-by-side"]
    ? path.resolve(options["side-by-side"])
    : checkFile.replace(
        /\.check\.json$/,
        `.check-${platform === "ios" ? "" : `${platform}-`}${theme}.png`,
      );
  writeCheck({
    checkFile,
    entry: result.entry,
    sideBySide: result.sideBySide,
    sideBySideFile,
  });
  const { entry } = result;
  const where = (file) => {
    const rel = path.relative(process.cwd(), file);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : file;
  };
  io.out(
    `${entry.replica} (${result.replicaSource === "kit" ? "built-in" : "project"} replica, ${platform}, ${theme}): ${entry.score}% of pixels differ from the ${REFERENCE_SOURCES[entry.reference_source]} reference; threshold ${entry.threshold}% -> ${entry.passed ? "passed" : "failed"}`,
  );
  if (entry.reference_source === "published")
    io.out(
      "checked against a published screenshot: the replica stays unchecked until it passes against a simulator or emulator screenshot",
    );
  io.out(`check: ${where(checkFile)}`);
  io.out(`side by side: ${where(sideBySideFile)}`);
  return entry.passed ? 0 : 1;
}

function listCommand(argv, io) {
  const { options } = parseArgs(argv, { kit: 1 });
  const kitDir = path.resolve(
    options.kit ?? process.env.DESIGN_KIT_DIR ?? "design-kit",
  );
  const doc = readJson(path.join(kitDir, "components.json"));
  if (!doc) throw new ConfigError(`no components.json in ${kitDir}`);
  const rows = new Map();
  for (const comp of doc.components ?? []) {
    for (const s of comp.native_stand_ins ?? []) {
      const key = `${s.package}/${s.export}`;
      if (!rows.has(key)) rows.set(key, { ...s, components: [] });
      const row = rows.get(key);
      if (s.kind === "replica")
        Object.assign(row, s, { components: row.components });
      row.components.push(comp.name ?? comp.id);
    }
  }
  if (!rows.size) {
    io.out("no native stand-ins: every component renders without one");
    return 0;
  }
  for (const [key, row] of [...rows].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const status =
      row.kind === "replica"
        ? `replica (${row.source === "kit" ? "built-in" : "project"}), ${describeCheck(row.check)}`
        : "placeholder";
    io.out(`${key}: ${status}; used by ${row.components.join(", ")}`);
  }
  return 0;
}

/** `design-kit replica …`. */
export async function replicaCommand(argv, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const log =
    io.log ?? ((line) => process.stderr.write(`[design-kit] ${line}\n`));
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h") {
    out(REPLICA_USAGE);
    return sub ? 0 : 2;
  }
  if (sub === "check") return checkCommand(rest, { out, log });
  if (sub === "list") return listCommand(rest, { out, log });
  throw new ConfigError(`unknown command "replica ${sub}"\n\n${REPLICA_USAGE}`);
}
