/**
 * The plan canvas's modules for its tests: `canvas/src` built the way it is
 * published (scripts/build-canvas.mjs, without the declarations) into a
 * scratch folder and imported from there, so they run on every Node the
 * package supports, with or without TypeScript support of its own.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { buildCanvas } from "../../scripts/build-canvas.mjs";

/** `@codepress/design-kit/canvas`: the model and the bridge. */
export async function loadCanvas() {
  const outdir = mkdtempSync(join(tmpdir(), "design-kit-canvas-"));
  try {
    await buildCanvas({ outdir, declarations: false });
    return await import(pathToFileURL(join(outdir, "index.mjs")).href);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}
