/**
 * The local canvas viewer (`design-kit canvas`) for a browser test file: built
 * once, served for a folder, and reached for with the pointer. The browsers
 * and their pages are `twin-stage.mjs`'s.
 */
import { join } from "node:path";
import { before } from "node:test";

import { buildRuntimes, buildViewer } from "../../scripts/build-canvas.mjs";
import { layoutPath, resolveRoots } from "../../src/canvas/discover.mjs";
import { startCanvasServer } from "../../src/canvas/server.mjs";
import { scratch, seen, until } from "./twin-stage.mjs";

export const viewerDir = join(scratch, "viewer");

/** Has the viewer and both page runtimes built before the file's tests: the
 *  published scripts, packed at Brotli's quickest, as each is read once.
 *  `ready` is called once they are there. */
export function buildViewerOnce(ready = () => {}) {
  before(async () => {
    // In the order the package is built in.
    await buildViewer({ outdir: viewerDir });
    await buildRuntimes({ outdir: viewerDir, quality: 1 });
    ready();
  });
}

/** Serves `dir` while `test(server)` runs. */
export async function served(dir, test, options = {}) {
  const { roots, urls } = resolveRoots([dir]);
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir,
    debounceMs: 30,
    frameCheck: async () => ({ frame: "unknown" }),
    ...options,
  });
  try {
    return await test(server);
  } finally {
    await server.close();
  }
}

/** The page's box under `key`; the viewer adds a suffix: `plan.html|...`. */
const boxOf = (key) => `[data-page-key^="${key}|"]`;

/** The longest wait for one page: within a test's own 30 s, so that a test says
 *  what it waited for, not that its time was up. */
export const PAGE_WAIT_MS = 15_000;

/**
 * Rests the pointer on the page under `key`, as a person would (in view alone
 * it is never live, #33435), and waits until its own frame is shown.
 */
export async function reach(page, key) {
  const found = await until(
    page,
    `${key} to be on the canvas`,
    (query) => {
      const box = document.querySelector(query)?.getBoundingClientRect();
      return box?.width && box.height ? { x: box.x, y: box.y } : null;
    },
    boxOf(key),
    PAGE_WAIT_MS,
  );
  const at = await found.jsonValue();
  // From beside it to near its top left, clear of its toolbar.
  await page.mouse.move(at.x - 2, at.y - 2);
  await page.mouse.move(at.x + 12, at.y + 12);
  await seen(page, `${boxOf(key)}[data-revealed="true"]`, PAGE_WAIT_MS);
}
