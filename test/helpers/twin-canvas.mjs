/**
 * The canvas canvas-many-designs.test.mjs draws on, built from `canvas/src`
 * once per test file: each page's frame is a sandboxed `srcdoc` with the
 * bridge, as the hosts draw them. (The Static Twin tests draw the same page on
 * twin-stage.mjs.) Importing this registers its build and its clean-up with the
 * test file.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import { ENTRY, root } from "./twin-canvas-entry.mjs";

export { root };
export const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-twin-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

/** The canvas's page, once built. */
export let pageUrl;
before(async () => {
  const { build } = await import("esbuild");
  const entry = join(scratch, "entry.jsx");
  writeFileSync(entry, ENTRY);
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [join(root, "node_modules")],
    absWorkingDir: root,
  });
  const css = readFileSync(join(root, "canvas/src/canvas.css"), "utf8");
  const file = join(scratch, "index.html");
  writeFileSync(
    file,
    `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`,
  );
  pageUrl = pathToFileURL(file).href;
});

/**
 * A canvas mounted with `config`, at 100% with its corner at the canvas's;
 * `before`, if given, runs on the page first (its theme, say).
 */
export async function mount(page, config, before, scale = 1) {
  await page.goto(pageUrl);
  await before?.();
  await page.evaluate((c) => window.__mount(c), config);
  await page.waitForSelector('[data-testid="plan-canvas"]');
  await page.evaluate(
    (s) => window.__view.update(() => ({ fit: false, scale: s, x: 0, y: 0 })),
    scale,
  );
  await page.waitForSelector(
    `[data-testid="plan-canvas"][data-scale="${scale}"]`,
  );
  await page.waitForFunction(() => window.__drawn?.fit === false);
}

/** A page's twin once drawn and done fading in over its "Drawing…"
 *  placeholder (#30586): its pixels are its own, not mid-fade. */
export const settledTwin = (key) =>
  `[data-page-key="${key}"] [data-testid="plan-canvas-twin"]:not([data-fade-in])`;
