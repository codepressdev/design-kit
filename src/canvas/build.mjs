/**
 * `design-kit canvas build`: the canvas as one self-contained HTML file. The
 * viewer, its stylesheet and every page (with the files it uses, inside its
 * root) are inlined, so the file opens from `file://` with no server and no
 * network. Pages keep their saved placements; nothing is moved or added.
 *
 * A JSX or Mermaid page's runtime is put in the file once, however many
 * pages use it; the viewer gives it to each of their frames. A JSX page is
 * compiled here, in Node, and its code put in its page as a script, so it
 * runs where a Content-Security-Policy forbids eval (an MCP Apps host).
 * Each URL page's site is asked whether it may be framed, as the live
 * canvas does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { pageDocument } from "./documents.mjs";
import { checkFraming } from "./framing.mjs";
import { CanvasModel } from "./model.mjs";
import { jsxCompiler, runtimeAsset, runtimeFor } from "./runtime.mjs";
import { SHARE_URL } from "./server.mjs";
import { EXPORT_MARK, viewerAssets, viewerHtml } from "./viewer-shell.mjs";

/**
 * The export's HTML, and what was left out. Resolves
 * `{ html, pages, failed }`.
 */
export async function buildCanvasHtml({
  roots,
  urls = [],
  layoutFile,
  title,
  viewerDir,
  cwd,
  frameCheck = checkFraming,
  headExtra,
  share = true,
}) {
  const model = new CanvasModel({ roots, urls, layoutFile, title, cwd });
  model.scan();
  await Promise.all(
    model.linkUrls().map(async (url) => {
      const result = await Promise.resolve()
        .then(() => frameCheck(url))
        .catch(() => ({ frame: "unknown" }));
      model.setFrame(url, {
        frame: result?.frame ?? "unknown",
        ...(result?.reason ? { reason: result.reason } : {}),
      });
    }),
  );
  const state = model.state();
  const assets = await viewerAssets(viewerDir);
  const docs = {};
  const runtimes = {};
  const failed = [];
  for (const entry of state.pages) {
    if (entry.kind === "link") continue;
    const page = model.page(entry.key);
    try {
      const runtime = runtimeFor(page.kind);
      if (runtime && runtimes[runtime] === undefined)
        runtimes[runtime] = (await runtimeAsset(runtime, assets.dir)).code;
      docs[entry.key] = pageDocument(page, {
        inline: true,
        rootReal: roots[page.root].real,
        compileArtifact:
          runtime === "jsx"
            ? (await jsxCompiler(assets.dir)).compileArtifact
            : undefined,
      });
    } catch (error) {
      failed.push({ key: entry.key, reason: String(error?.message ?? error) });
    }
  }
  const html = viewerHtml({
    title: state.title,
    config: {
      mode: "static",
      shareUrl: SHARE_URL,
      canAdd: false,
      ...(share ? {} : { canShare: false }),
      exportedAt: new Date().toISOString(),
      state: {
        ...state,
        pages: state.pages.filter(
          (page) => page.kind === "link" || docs[page.key] !== undefined,
        ),
      },
      docs,
      ...(Object.keys(runtimes).length ? { runtimes } : {}),
    },
    assets,
    headExtra,
  });
  return { html, state, failed };
}

/** Writes the export to `out`; resolves what `buildCanvasHtml` does. */
export async function buildCanvasFile({ out, ...options }) {
  const result = await buildCanvasHtml(options);
  mkdirSync(nodePath.dirname(out), { recursive: true });
  writeFileSync(out, result.html);
  return result;
}

/**
 * `design-kit canvas build --kit <dir> --out <dir>` (#30659): the kit canvas
 * as a static folder any static host serves (GitHub Pages, Cloudflare
 * Pages, Vercel, an S3 or R2 bucket), with no server of ours:
 *
 *     index.html            the viewer, loading assets/ and the index
 *     assets/viewer.js|css  the prebuilt viewer
 *     canvas-index.json     the shared index (kit-index.mjs)
 *     screens/<id>@<w>.html every screen, each state in one document
 *     components/…          every component card (unless `components` is false)
 *     .nojekyll             so GitHub Pages serves every file as it is
 *
 * Every path is relative, so the site works under any base path (a
 * project's GitHub Pages site is under /<repo>/). Only `screens/`,
 * `components/` and `assets/` are emptied before writing: nothing else in
 * `out` is removed. Resolves `{ index, written, failed }`.
 */
export async function buildKitSite({ source, out, viewerDir, log = () => {} }) {
  const { CANVAS_INDEX_FILE, indexDocuments } = await import("./kit-index.mjs");
  const { copyFileSync, rmSync } = await import("node:fs");
  const assets = await viewerAssets(viewerDir);
  const index = source.index;
  for (const folder of ["screens", "components", "assets"])
    rmSync(nodePath.join(out, folder), { recursive: true, force: true });
  mkdirSync(nodePath.join(out, "assets"), { recursive: true });
  copyFileSync(
    nodePath.join(assets.dir, "viewer.js"),
    nodePath.join(out, "assets", "viewer.js"),
  );
  copyFileSync(
    nodePath.join(assets.dir, "viewer.css"),
    nodePath.join(out, "assets", "viewer.css"),
  );
  const failed = [];
  let written = 0;
  const documents = indexDocuments(index);
  for (const doc of documents) {
    let html;
    try {
      html = source.compose(doc.item, doc.width, doc.theme);
    } catch (error) {
      failed.push({ path: doc.path, reason: String(error?.message ?? error) });
      continue;
    }
    const file = nodePath.join(out, ...doc.path.split("/"));
    mkdirSync(nodePath.dirname(file), { recursive: true });
    writeFileSync(file, html);
    written += 1;
    if (written % 200 === 0) log(`${written} of ${documents.length} documents`);
  }
  writeFileSync(
    nodePath.join(out, CANVAS_INDEX_FILE),
    `${JSON.stringify(index)}\n`,
  );
  writeFileSync(nodePath.join(out, ".nojekyll"), "");
  writeFileSync(
    nodePath.join(out, "index.html"),
    viewerHtml({
      title: index.title,
      config: {
        mode: "static",
        shareUrl: SHARE_URL,
        canAdd: false,
        exportedAt: index.built_at,
        kit: { index: CANVAS_INDEX_FILE },
      },
      hrefs: { css: "assets/viewer.css", js: "assets/viewer.js" },
      // A folder canvas that holds this site does not show it as a page.
      headExtra: `<meta name="${EXPORT_MARK}" content="1">`,
    }),
  );
  return { index, written, failed };
}
