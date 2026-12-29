#!/usr/bin/env node
/**
 * Builds the plan canvas (`canvas/src`, TypeScript and TSX) into
 * `dist/canvas/`, what `@codepress/design-kit/canvas`, `/canvas/react` and
 * `/canvas/canvas.css` resolve to once published:
 *
 * - `index.mjs` (the model and the page bridge, no React) and `react.mjs`
 *   (the component and its hooks), each one ES module bundled by esbuild with
 *   React left to the host (an optional peer);
 * - their `.d.ts` declarations, written by tsc from `canvas/tsconfig.json`;
 * - `canvas.css`, as it is in the source;
 * - `viewer.js` and `viewer.css`, the local canvas viewer
 *   (`design-kit canvas`, `canvas/viewer`): one browser bundle with React in
 *   it, minified, so `npx @codepress/design-kit canvas` needs no build step
 *   and the package keeps no runtime dependencies;
 * - `runtime/jsx.js.br` and `runtime/mermaid.js.br`, what a JSX or Mermaid
 *   page loads in its frame (`canvas/runtime`): each one classic script,
 *   minified and stored Brotli-compressed, which the canvas server and
 *   `canvas build` read with Node's own zlib. They hold React, react-dom,
 *   lucide-react, recharts, Tailwind's browser build and sucrase, and
 *   Mermaid: about 1.8 MB and 3 MB as scripts, which would not fit the
 *   package's size budget uncompressed;
 * - `runtime/jsx-compile.mjs`, the same JSX compiler for Node (sucrase
 *   bundled in, about 300 KB), with which `canvas build` and the MCP App
 *   compile each JSX page ahead of time, so the page runs without eval.
 *
 * `buildModules({ outdir })` is what the canvas's tests load the modules
 * from: the same two bundles, without the declarations, the viewer, the page
 * runtimes or the compiler.
 *
 * `buildViewer({ outdir })` writes the viewer's two files alone, and
 * `buildRuntimes({ outdir })` the page runtimes alone, which the canvas
 * server does in the monorepo when they are missing.
 *
 * Usage: node scripts/build-canvas.mjs [--out <dir>]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "canvas", "src");
const viewer = join(root, "canvas", "viewer");
const runtime = join(root, "canvas", "runtime");

/** The page runtimes: name → entry. */
export const RUNTIME_ENTRIES = {
  jsx: join(runtime, "jsx.tsx"),
  mermaid: join(runtime, "mermaid.ts"),
};
const require = createRequire(import.meta.url);

/** The packages the canvas leaves to its host. */
export const CANVAS_EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
];

/**
 * `index.mjs` and `react.mjs` alone, into `outdir` as it is: what the canvas's
 * tests import, without the viewer, the page runtimes and the compiler.
 */
export async function buildModules({ outdir }) {
  const { build } = await import("esbuild");
  await build({
    entryPoints: {
      index: join(src, "index.ts"),
      react: join(src, "react.ts"),
    },
    outdir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    jsx: "automatic",
    external: CANVAS_EXTERNALS,
    legalComments: "inline",
    logLevel: "warning",
  });
}

export async function buildCanvas({
  outdir = join(root, "dist", "canvas"),
  declarations = true,
} = {}) {
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
  await buildModules({ outdir });
  copyFileSync(join(src, "canvas.css"), join(outdir, "canvas.css"));
  await buildViewer({ outdir });
  await buildRuntimes({ outdir });
  await buildCompiler({ outdir });
  if (declarations) {
    execFileSync(
      process.execPath,
      [
        require.resolve("typescript/bin/tsc"),
        "--project",
        join(root, "canvas", "tsconfig.json"),
        "--declarationDir",
        outdir,
      ],
      { cwd: root, stdio: "inherit" },
    );
    // The viewer and the page runtimes are bundled, not declared: checked,
    // not emitted.
    for (const dir of [viewer, runtime])
      execFileSync(
        process.execPath,
        [
          require.resolve("typescript/bin/tsc"),
          "--project",
          join(dir, "tsconfig.json"),
        ],
        { cwd: root, stdio: "inherit" },
      );
  }
  return outdir;
}

/** The local canvas viewer: `viewer.js` and `viewer.css` in `outdir`. */
export async function buildViewer({
  outdir = join(root, "dist", "canvas"),
} = {}) {
  const { build } = await import("esbuild");
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: { viewer: join(viewer, "main.tsx") },
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022", "chrome111", "safari16.4", "firefox115"],
    jsx: "automatic",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    legalComments: "eof",
    logLevel: "warning",
  });
  return outdir;
}

/**
 * The page runtimes: `runtime/<name>.js.br` in `outdir`, each a minified
 * classic script (it runs in a sandboxed `srcdoc` frame, with no module
 * loading), Brotli-compressed. `names` picks some of them. `quality` is
 * Brotli's: a test that reads the scripts once passes 1, which takes
 * milliseconds rather than seconds and gives the same scripts.
 */
export async function buildRuntimes({
  outdir = join(root, "dist", "canvas"),
  names = Object.keys(RUNTIME_ENTRIES),
  quality = 11,
} = {}) {
  const { build } = await import("esbuild");
  const dir = join(outdir, "runtime");
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const result = await build({
      entryPoints: [RUNTIME_ENTRIES[name]],
      write: false,
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["es2022", "chrome111", "safari16.4", "firefox115"],
      jsx: "automatic",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
      legalComments: "eof",
      logLevel: "warning",
    });
    const code = result.outputFiles[0].contents;
    writeFileSync(
      join(dir, `${name}.js.br`),
      brotliCompressSync(code, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: code.length,
        },
      }),
    );
  }
  return dir;
}

/**
 * The JSX compiler for Node: `runtime/jsx-compile.mjs` in `outdir`, the JSX
 * runtime's `compile.mjs` with sucrase bundled in, one ES module. `canvas
 * build` and the MCP App compile each JSX page with it, so the page runs
 * without eval, and the package still needs no runtime dependency.
 */
export async function buildCompiler({
  outdir = join(root, "dist", "canvas"),
} = {}) {
  const { build } = await import("esbuild");
  const file = join(outdir, "runtime", "jsx-compile.mjs");
  mkdirSync(dirname(file), { recursive: true });
  await build({
    entryPoints: [join(runtime, "compile.mjs")],
    outfile: file,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    minify: true,
    legalComments: "eof",
    logLevel: "warning",
  });
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--out");
  const outdir = at === -1 ? undefined : resolve(process.argv[at + 1]);
  const written = await buildCanvas({ outdir });
  console.log(`Built the canvas into ${written}`);
}
