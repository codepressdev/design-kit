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
    outfile: "app-harness.js",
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

const APP_HARNESS = `
import { createRoot } from "react-dom/client";
import "../src/canvas.css";
import "./viewer.css";
import { App } from "./App.tsx";

const pages = Array.from({ length: 12 }, (_, n) => ({
  key: "p" + n + ".html",
  kind: "html",
  title: n === 6 ? "Queued Page Six With An Extraordinarily Long Design Title That Must Clip Cleanly Inside Its Box" : "Page " + n,
  viewport: { width: 390, height: 844 },
  placement: { x: (n % 4) * 440, y: Math.floor(n / 4) * 900 },
  updatedAt: null,
  version: 1,
}));

// Controlled EventSource delivering the 12-page state immediately and
// supporting version bumps via window.__emitVersion(key, version).
class FakeEventSource {
  constructor() {
    this.listeners = new Map();
    window.__eventSource = this;
    queueMicrotask(() => this.emit());
  }
  emit() {
    const state = {
      title: "Viewer Test",
      roots: ["demo"],
      pages: pages.map((page) => ({ ...page })),
      warnings: [],
    };
    for (const fn of this.listeners.get("state") ?? []) {
      fn({ data: JSON.stringify(state) });
    }
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  close() {}
}
window.EventSource = FakeEventSource;
window.__emitVersion = (key, version) => {
  for (const page of pages) {
    if (page.key === key) page.version = version;
  }
  window.__eventSource?.emit();
};

// Controlled fetch queue: holds responses until window.__release(keys) or window.__fail(key).
window.__pending = new Map();
window.__fetchCount = 0;
window.fetch = (url) => {
  const params = new URLSearchParams(String(url).split("?")[1]);
  const key = params.get("key");
  const version =
    pages.find((page) => page.key === key)?.version ?? 1;
  window.__fetchCount += 1;
  return new Promise((resolve) => {
    const list = window.__pending.get(key) ?? [];
    list.push({
      ok: () =>
        resolve(
          new Response(
            "<!doctype html><html><head><meta name='color-scheme' content='dark'></head><body><h1>" +
              key +
              " v" +
              version +
              "</h1></body></html>",
            { status: 200 },
          ),
        ),
      fail: () => resolve(new Response("boom", { status: 500 })),
    });
    window.__pending.set(key, list);
  });
};
window.__releaseAll = () => {
  for (const [key, list] of [...window.__pending.entries()]) {
    window.__pending.delete(key);
    for (const item of list) item.ok();
  }
};
window.__failKey = (key) => {
  const list = window.__pending.get(key);
  if (!list?.length) return false;
  const item = list.shift();
  if (!list.length) window.__pending.delete(key);
  item.fail();
  return true;
};

createRoot(document.getElementById("root")).render(
  <App config={{ mode: "live", shareUrl: "", canAdd: false }} />,
);
`;

async function appHarness(browser, contextOptions = {}) {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: APP_HARNESS,
      resolveDir: viewer,
      sourcefile: "app-harness.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    outfile: "app-harness.js",
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    logLevel: "silent",
  });
  const js =
    out.outputFiles.find(
      (f) => f.path.endsWith(".js") || !f.path.endsWith(".css"),
    ) ?? out.outputFiles[0];
  const css = out.outputFiles.find((f) => f.path.endsWith(".css"));
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  await page.setContent(
    `<style>html,body,#root{margin:0;width:100%;height:100%;}</style><div id="root"></div>`,
  );
  if (css) await page.addStyleTag({ content: css.text });
  await page.addScriptTag({ content: js.text });
  return { context, page };
}

for (const [label, contextOptions] of [
  ["desktop 1280x800", { viewport: { width: 1280, height: 800 } }],
  [
    "phone touch 390x844",
    {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
    },
  ],
]) {
  test(
    `viewer App (${label}): loading docs render PendingPage (zero Tap to load / empty), reuse <CanvasPage> DOM nodes on loading -> ready, and support error Retry (#30712)`,
    // slow-test-ok: launches a real browser against bundled viewer App
    { timeout: 30_000 },
    async () => {
      const browser = await chromium.launch();
      try {
        const { context, page } = await appHarness(browser, contextOptions);
        try {
          await page.waitForFunction(
            () =>
              document.querySelectorAll('[data-testid="plan-canvas-page"]')
                .length === 12 && window.__fetchCount === 6,
            null,
            { timeout: 10_000 },
          );
          // Every page while queued/loading renders PendingPage: zero Tap to load, zero empty boxes, zero legacy loading div.
          const loadingSnapshot = await page.evaluate(() => {
            const pages = [
              ...document.querySelectorAll('[data-testid="plan-canvas-page"]'),
            ];
            window.__beforeNodes = new Map(
              pages.map((el) => [el.dataset.pageKey, el]),
            );
            return {
              pending: document.querySelectorAll('[data-kind="pending"]')
                .length,
              empty: document.querySelectorAll('[data-kind="empty"]').length,
              tapToLoad: document.querySelectorAll("[data-tap-to-load]").length,
              legacyLoading: document.querySelectorAll(
                '[data-testid="canvas-page-loading"]',
              ).length,
            };
          });
          assert.equal(loadingSnapshot.pending, 12);
          assert.equal(loadingSnapshot.empty, 0);
          assert.equal(loadingSnapshot.tapToLoad, 0);
          assert.equal(loadingSnapshot.legacyLoading, 0);

          let expectedFetches = 12;
          if (!contextOptions.hasTouch) {
            // Fail p0.html to verify error card + Retry returns to PendingPage and resolves without remount.
            const failed = await page.evaluate(() =>
              window.__failKey("p0.html"),
            );
            assert.equal(failed, true);
            await page.waitForSelector('[data-testid="canvas-page-error"]', {
              timeout: 10_000,
            });
            await page.click('[data-testid="canvas-page-error"] button');
            await page.waitForFunction(
              () =>
                document.querySelector(
                  '[data-page-key^="p0.html|"] [data-kind="pending"]',
                ) !== null,
              null,
              { timeout: 10_000 },
            );
            expectedFetches = 13;
          }

          // Release all pending fetches across both queue waves.
          for (let wave = 0; wave < 6; wave += 1) {
            await page.evaluate(() => window.__releaseAll());
            const done = await page.evaluate(
              (target) =>
                window.__fetchCount >= target && window.__pending.size === 0,
              expectedFetches,
            );
            if (done) break;
            await page.waitForFunction(
              (target) =>
                window.__pending.size > 0 ||
                (window.__fetchCount >= target && window.__pending.size === 0),
              expectedFetches,
              { timeout: 10_000 },
            );
          }

          await page.waitForFunction(
            (target) =>
              window.__fetchCount === target &&
              window.__pending.size === 0 &&
              document.querySelector(
                '[data-page-key^="p0.html|"] [data-testid="plan-canvas-twin"]',
              ) !== null &&
              document.querySelectorAll('[data-testid="plan-canvas-twin"]')
                .length >= 4,
            expectedFetches,
            { timeout: 10_000 },
          );

          // Every single `<CanvasPage>` DOM node was reused (zero remounts across loading -> ready).
          const remounted = await page.evaluate(() => {
            const pages = [
              ...document.querySelectorAll('[data-testid="plan-canvas-page"]'),
            ];
            return pages
              .filter(
                (el) => window.__beforeNodes.get(el.dataset.pageKey) !== el,
              )
              .map((el) => el.dataset.pageKey);
          });
          assert.deepEqual(remounted, []);
          assert.equal(await page.locator("[data-tap-to-load]").count(), 0);

          if (!contextOptions.hasTouch) {
            // Bump p0.html to version 2 via SSE: <CanvasPage> stays mounted while
            // the live <iframe key={ready.version}> remounts with the v2 document.
            await page.waitForSelector('[data-page-key^="p0.html|"] iframe', {
              timeout: 10_000,
            });
            await page.evaluate(() => {
              window.__p0IframeBefore = document.querySelector(
                '[data-page-key^="p0.html|"] iframe',
              );
              window.__emitVersion("p0.html", 2);
            });
            await page.waitForFunction(
              () => window.__pending.has("p0.html"),
              null,
              { timeout: 10_000 },
            );
            await page.evaluate(() => window.__releaseAll());
            await page.waitForFunction(
              () => {
                const frame = document.querySelector(
                  '[data-page-key^="p0.html|"] iframe',
                );
                return (
                  frame !== null &&
                  frame !== window.__p0IframeBefore &&
                  frame.getAttribute("srcdoc")?.includes("p0.html v2")
                );
              },
              null,
              { timeout: 10_000 },
            );
            const p0StillSamePage = await page.evaluate(() => {
              const el = document.querySelector('[data-page-key^="p0.html|"]');
              return (
                el !== null &&
                window.__beforeNodes.get(el.dataset.pageKey) === el
              );
            });
            assert.equal(p0StillSamePage, true);
          }
        } finally {
          await context.close();
        }
      } finally {
        await browser.close();
      }
    },
  );
}
