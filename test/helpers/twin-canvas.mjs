/**
 * The canvas the Static Twin browser tests draw on (canvas-twin.test.mjs and
 * canvas-twin-scroll.test.mjs), built from `canvas/src` once per test file:
 * each page's frame is a sandboxed `srcdoc` with the bridge, as the hosts draw
 * them. Importing this registers its build and its clean-up with the test file.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-twin-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const ENTRY = `
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { PlanCanvas, usePlanCanvasView } from ${JSON.stringify(join(root, "canvas/src/react.ts"))};
import { injectPlanBridge, planPagePaper } from ${JSON.stringify(join(root, "canvas/src/index.ts"))};

/** The paper a host draws a page's frame on: none (this harness's own),
 *  the hosts' fixed white of before #30289 (their twins on none), or the
 *  page's own, its twin's too (planPagePaper). */
const paperOf = (paper, html) =>
  paper === "page"
    ? planPagePaper(html)
    : paper === "white"
      ? { backgroundColor: "#fff" }
      : (paper ?? {});

function Host({ config }) {
  const view = usePlanCanvasView();
  window.__view = view;
  // Runs once the view is on screen, where a test may read a page's place.
  useLayoutEffect(() => {
    window.__drawn = view.view;
  }, [view.view]);
  const pages = config.pages.map((page) => ({
    ...page,
    ...(config.paper === "page" ? { paper: planPagePaper(page.html) } : {}),
    render: (frame) => (
      <iframe
        ref={frame.ref}
        title={page.key}
        srcDoc={injectPlanBridge(page.html)}
        sandbox="allow-scripts"
        style={{
          ...frame.style,
          ...frame.reveal,
          ...paperOf(config.paper, page.html),
        }}
        onLoad={frame.onLoad}
      />
    ),
  }));
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <PlanCanvas
        pages={pages}
        view={view}
        desktopLivePool={config.pool}
        {...(config.movable ? { onMovePage: async () => false } : {})}
        coarsePointer={config.touch}
        touchLiveBudget={config.budget}
        touchLowZoomBudget={config.budget}
        fallbackMs={config.fallbackMs ?? 2000}
      />
    </div>
  );
}

let app = null;
window.__mount = (config) => {
  app?.unmount();
  const host = document.getElementById("app");
  app = createRoot(host);
  app.render(<Host config={config} />);
};
// The same canvas with new props: its state (snapshots, bakes) stays.
window.__update = (config) => app.render(<Host config={config} />);
`;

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
