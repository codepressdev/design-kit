/**
 * The plan canvas's modules for its tests: `canvas/src` built the way it is
 * published (scripts/build-canvas.mjs's buildModules: the two bundles, not
 * the declarations, viewer or page runtimes) into a
 * scratch folder and imported from there, so they run on every Node the
 * package supports, with or without TypeScript support of its own.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { buildModules } from "../../scripts/build-canvas.mjs";

let loaded = null;

/**
 * `@codepress/design-kit/canvas`: the model and the bridge, built once per
 * test process.
 */
export function loadCanvas() {
  loaded ??= (async () => {
    const outdir = mkdtempSync(join(tmpdir(), "design-kit-canvas-"));
    try {
      await buildModules({ outdir });
      return await import(pathToFileURL(join(outdir, "index.mjs")).href);
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  })();
  return loaded;
}
