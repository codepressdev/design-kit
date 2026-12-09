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
