/**
 * `design-kit canvas build`: the canvas as one self-contained HTML file. The
 * viewer, its stylesheet and every page (with the files it uses, inside its
 * root) are inlined, so the file opens from `file://` with no server and no
 * network. Pages keep their saved placements; nothing is moved or added.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { pageDocument } from "./documents.mjs";
import { CanvasModel } from "./model.mjs";
import { SHARE_URL } from "./server.mjs";
import { viewerAssets, viewerHtml } from "./viewer-shell.mjs";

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
}) {
  const model = new CanvasModel({ roots, urls, layoutFile, title, cwd });
  model.scan();
  const state = model.state();
  const docs = {};
  const failed = [];
  for (const entry of state.pages) {
    if (entry.kind === "link") continue;
    const page = model.page(entry.key);
    try {
      docs[entry.key] = pageDocument(page, {
        inline: true,
        rootReal: roots[page.root].real,
      });
    } catch (error) {
      failed.push({ key: entry.key, reason: String(error?.message ?? error) });
    }
  }
  const assets = await viewerAssets(viewerDir);
  const html = viewerHtml({
    title: state.title,
    config: {
      mode: "static",
      shareUrl: SHARE_URL,
      canAdd: false,
      exportedAt: new Date().toISOString(),
      state: {
        ...state,
        pages: state.pages.filter(
          (page) => page.kind === "link" || docs[page.key] !== undefined,
        ),
      },
      docs,
    },
    assets,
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
