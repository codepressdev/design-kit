/**
 * The viewer's page: the prebuilt bundle (`dist/canvas/viewer.js` and
 * `viewer.css`, written by `scripts/build-canvas.mjs` before publishing, so
 * `npx` needs no build step) and the HTML that loads it, live from the
 * server or inlined into one exported file.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { escapeHtml } from "./markdown.mjs";

const PACKAGE_ROOT = new URL("../../", import.meta.url);

/** Where the viewer bundle is read from by default. */
export const DEFAULT_VIEWER_DIR = fileURLToPath(
  new URL("dist/canvas/", PACKAGE_ROOT),
);

/**
 * The viewer's `{ dir, js, css }`. In the monorepo, where `dist/` is not
 * checked in, a missing bundle is built first (the build script and esbuild
 * are only there); a published package always has it.
 */
export async function viewerAssets(dir = DEFAULT_VIEWER_DIR) {
  const js = new URL(
    "viewer.js",
    pathToFileURL(dir.endsWith("/") || dir.endsWith("\\") ? dir : `${dir}/`),
  );
  const css = new URL("viewer.css", js);
  if (!existsSync(js) || !existsSync(css)) {
    const script = new URL("scripts/build-canvas.mjs", PACKAGE_ROOT);
    if (dir !== DEFAULT_VIEWER_DIR || !existsSync(script))
      throw new Error(
        `the canvas viewer is not built (${fileURLToPath(js)} is missing); run "pnpm run build:canvas" in packages/design-kit`,
      );
    const { buildViewer } = await import(script.href);
    await buildViewer({ outdir: dir });
  }
  return { dir, js: readFileSync(js, "utf8"), css: readFileSync(css, "utf8") };
}

/** JSON safe inside a `<script>`: no `</script`, `<!--` or line separators. */
export function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Marks an exported canvas, so a folder holding one does not show it as a
 *  page of the next canvas. */
export const EXPORT_MARK = "design-kit-canvas-export";

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="#888"/><rect x="4" y="4" width="4" height="4" rx="1" fill="#888"/><rect x="9" y="8" width="3" height="4" rx="1" fill="#888" opacity=".5"/></svg>',
  );

/**
 * The viewer's HTML. `config` is what the bundle reads at start
 * (`cpc-viewer-config`); live, the bundle and stylesheet load from the
 * server, and with `assets` (an export) both are inlined. `hrefs` says
 * where they load from instead (a static kit site's relative paths).
 * `headExtra` is markup put at the end of `<head>`, before the viewer runs.
 */
export function viewerHtml({
  title,
  config,
  assets,
  headExtra = "",
  hrefs = { css: "/_canvas/viewer.css", js: "/_canvas/viewer.js" },
}) {
  const head = assets
    ? `<style>${assets.css.replace(/<\/style/gi, "<\\/style")}</style>`
    : `<link rel="stylesheet" href="${escapeHtml(hrefs.css)}">`;
  const script = assets
    ? `<script type="module">${assets.js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--")}</script>`
    : `<script type="module" src="${escapeHtml(hrefs.js)}"></script>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
${assets ? `<meta name="${EXPORT_MARK}" content="1">\n` : ""}<title>${escapeHtml(title)} · canvas</title>
<link rel="icon" href="${FAVICON}">
${head}
${headExtra ? `${headExtra}\n` : ""}</head>
<body>
<div id="cpv-root"></div>
<script type="application/json" id="cpc-viewer-config">${scriptJson(config)}</script>
${script}
</body>
</html>
`;
}
