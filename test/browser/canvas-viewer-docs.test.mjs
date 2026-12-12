/**
 * #30018: the canvas viewer's page reads (`usePageDocs` in
 * `canvas/viewer/data.ts`) across an unmount, in Chromium with React's
 * development build. The shipped viewer mounts once with no pages and gets
 * them from the server, so these drive the hook directly: a small harness,
 * bundled with esbuild, renders it with its pages from the first render and
 * a `fetch` the test answers.
 *
 * Under StrictMode (mount, unmount, mount again with the same pages) every
 * page is still read and ends ready: the unmount forgets what it asked for,
 * so the second mount asks again instead of leaving every page loading.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const viewer = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../canvas/viewer",
);

const HARNESS = `
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { usePageDocs } from "./data.ts";

const pages = Array.from({ length: 8 }, (_, n) => ({
  key: "p" + n + ".html", kind: "html", title: "P" + n, viewport: null,
  placement: null, updatedAt: null, version: 1,
}));
const config = { mode: "live", shareUrl: "", canAdd: false };

// Every read is answered at once; window.__asked lists them.
window.__asked = [];
window.fetch = async (url) => {
  const key = new URLSearchParams(String(url).split("?")[1]).get("key");
  window.__asked.push(key);
  return new Response("<p>" + key + "</p>");
};

function Probe() {
  const { docs } = usePageDocs(config, pages);
  useEffect(() => {
    window.__docs = docs;
  });
  return null;
}

createRoot(document.getElementById("root")).render(
  <StrictMode><Probe /></StrictMode>,
);
`;

async function harness(browser) {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: HARNESS,
      resolveDir: viewer,
      sourcefile: "harness.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    logLevel: "silent",
  });
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  return page;
}

test(
  "StrictMode mounts the reads twice: every page is still read and ends ready",
  // slow-test-ok: launches a real browser against React's development bundle
  { timeout: 30_000 },
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await harness(browser);
      await page.waitForFunction(
        () =>
          Object.values(window.__docs ?? {}).filter(
            (doc) => doc.status === "ready",
          ).length === 8,
        null,
        { timeout: 10_000 },
      );
      const asked = await page.evaluate(() => window.__asked);
      for (let n = 0; n < 8; n += 1) assert.ok(asked.includes(`p${n}.html`));
    } finally {
      await browser.close();
    }
  },
);
