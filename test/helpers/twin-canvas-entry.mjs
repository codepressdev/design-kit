/**
 * The page the Static Twin browser tests draw on, as source for esbuild: the
 * canvas from `canvas/src`, each design's frame a sandboxed `srcdoc` with the
 * bridge, as the hosts draw them. `window.__mount(config)` draws it.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const ENTRY = `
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
