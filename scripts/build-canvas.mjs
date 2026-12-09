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
 *   and the package keeps no runtime dependencies.
 *
 * `buildCanvas({ outdir, declarations: false })` is what the canvas's tests
 * load the modules from: the same bundle, without the declarations.
 *
 * `buildViewer({ outdir })` writes the viewer's two files alone, which the
 * canvas server does in the monorepo when they are missing.
 *
 * Usage: node scripts/build-canvas.mjs [--out <dir>]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "canvas", "src");
const viewer = join(root, "canvas", "viewer");
const require = createRequire(import.meta.url);

/** The packages the canvas leaves to its host. */
export const CANVAS_EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
];

export async function buildCanvas({
  outdir = join(root, "dist", "canvas"),
  declarations = true,
} = {}) {
  const { build } = await import("esbuild");
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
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
  copyFileSync(join(src, "canvas.css"), join(outdir, "canvas.css"));
  await buildViewer({ outdir });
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
    // The viewer is bundled, not declared: checked, not emitted.
    execFileSync(
      process.execPath,
      [
        require.resolve("typescript/bin/tsc"),
        "--project",
        join(viewer, "tsconfig.json"),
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--out");
  const outdir = at === -1 ? undefined : resolve(process.argv[at + 1]);
  const written = await buildCanvas({ outdir });
  console.log(`Built the canvas into ${written}`);
}
