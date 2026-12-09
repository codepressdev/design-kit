/**
 * The page runtimes (`design-kit canvas`): the scripts a JSX or Mermaid page
 * runs in its sandboxed frame, prebuilt into `dist/canvas/runtime/` by
 * `scripts/build-canvas.mjs` and stored Brotli-compressed. The server serves
 * each one (`/_canvas/runtime/<name>.js`) to the pages that use it, and
 * `canvas build` puts each one used into the exported file once.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

import { DEFAULT_VIEWER_DIR } from "./viewer-shell.mjs";

/** Which runtime each kind of page runs with. */
export const RUNTIME_FOR_KIND = { jsx: "jsx", mermaid: "mermaid" };

/** The runtime a page's kind needs, or null. */
export function runtimeFor(kind) {
  return Object.prototype.hasOwnProperty.call(RUNTIME_FOR_KIND, kind)
    ? RUNTIME_FOR_KIND[kind]
    : null;
}

const PACKAGE_ROOT = new URL("../../", import.meta.url);
const cache = new Map();

/**
 * The runtime `name` as `{ code, hash }` (the script's text, and a short
 * hash of it for its URL), read from `dir/runtime/<name>.js.br` once. In
 * the monorepo, where `dist/` is not checked in, a missing runtime is built
 * first; a published package always has them.
 */
export function runtimeAsset(name, dir = DEFAULT_VIEWER_DIR) {
  if (!Object.values(RUNTIME_FOR_KIND).includes(name))
    return Promise.reject(new Error(`no such page runtime: ${name}`));
  const file = nodePath.join(dir, "runtime", `${name}.js.br`);
  let held = cache.get(file);
  if (!held) {
    // One read (and build) per runtime, however many pages ask at once; a
    // failed one is tried again on the next ask.
    held = readRuntime(name, dir, file);
    cache.set(file, held);
    held.catch(() => cache.delete(file));
  }
  return held;
}

async function readRuntime(name, dir, file) {
  if (!existsSync(file)) {
    const script = new URL("scripts/build-canvas.mjs", PACKAGE_ROOT);
    if (dir !== DEFAULT_VIEWER_DIR || !existsSync(script))
      throw new Error(
        `the canvas's ${name} runtime is not built (${file} is missing); run "pnpm run build:canvas" in packages/design-kit`,
      );
    const { buildRuntimes } = await import(script.href);
    await buildRuntimes({ outdir: dir, names: [name] });
  }
  const code = brotliDecompressSync(readFileSync(file)).toString("utf8");
  return {
    code,
    hash: createHash("sha256").update(code).digest("hex").slice(0, 12),
  };
}

/** The JSX compiler's source, in the monorepo (where sucrase is a dev
 *  dependency); a published package has its build instead
 *  (`COMPILER_FILE`, sucrase bundled in), so it keeps no runtime
 *  dependencies. */
const COMPILER_SOURCE = new URL("canvas/runtime/compile.mjs", PACKAGE_ROOT);

/** The JSX compiler's build, in the viewer's folder. */
export const COMPILER_FILE = "runtime/jsx-compile.mjs";

const compilers = new Map();

/**
 * The JSX runtime's compiler in Node (`canvas/runtime/compile.mjs`:
 * `compileArtifact` and the rest), so `canvas build` and the MCP App put
 * each JSX page in compiled and the page runs without eval. From the
 * source where it is (the monorepo), else from `dir/runtime/jsx-compile.mjs`.
 */
export function jsxCompiler(dir = DEFAULT_VIEWER_DIR) {
  const source = fileURLToPath(COMPILER_SOURCE);
  const file = existsSync(source) ? source : nodePath.join(dir, COMPILER_FILE);
  let held = compilers.get(file);
  if (!held) {
    held = existsSync(file)
      ? import(pathToFileURL(file).href)
      : Promise.reject(
          new Error(
            `the canvas's JSX compiler is not built (${file} is missing); run "pnpm run build:canvas" in packages/design-kit`,
          ),
        );
    compilers.set(file, held);
    held.catch(() => compilers.delete(file));
  }
  return held;
}
