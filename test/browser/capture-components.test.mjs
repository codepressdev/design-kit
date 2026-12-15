/**
 * Real Chromium browser tests for route-time React component extraction and
 * zero-Storybook stateful JS preview bundling (`design-kit capture pages` +
 * `design-kit capture components --interactive`).
 *
 * Covers:
 * 1. Standalone React fixture with zero Storybook installed:
 *    - Route-time fiber DOM + sanitized prop extraction (`__cpFn`, sensitive key stripping)
 *    - Off-page component + native CSF 3 story execution
 *    - Interactive `useState` toggle click, `postMessage` theme toggle & reset in Chromium
 *    - Negative case: context-coupled component throws into ErrorBoundary during
 *      smoke-check, becomes `interactive: false`, preserves static HTML, never fails run
 * 2. App-repo-shaped fixture (`apps/billing/...`, `packages/ui/...`, CodePress SDK stub,
 *    Next.js shims, context-coupled downgrade).
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { after, mock, test } from "node:test";

import { build as esbuild } from "esbuild";

import { main } from "../../src/cli.mjs";
import { loadPlaywright } from "../../src/playwright.mjs";
import {
  seedReactNativeWebCache,
  writeMapViewReplica,
  writeNativeStackFixture,
  writeReactNativeFixture,
} from "../helpers/react-native-fixture.mjs";

const require = createRequire(import.meta.url);
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-components-browser-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

async function cli(args) {
  const lines = [];
  const quiet = (text) => lines.push(String(text));
  const spies = [
    mock.method(console, "log", quiet),
    mock.method(console, "error", quiet),
    mock.method(process.stderr, "write", (text) => (quiet(text), true)),
  ];
  try {
    return { code: await main(args), output: lines.join("\n") };
  } finally {
    for (const spy of spies) spy.mock.restore();
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function serveDir(dir) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(
      new URL(req.url || "/", "http://127.0.0.1").pathname,
    );
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) && abs !== root) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (!existsSync(abs)) {
      res.writeHead(404).end("Not found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
    });
    res.end(readFileSync(abs));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/** Build a small React fixture app into `distDir` using esbuild (no Vite/Storybook needed). */
async function buildFixtureApp(entryFile, distDir, cssFile, aliasRoot = null) {
  mkdirSync(distDir, { recursive: true });
  const reactPath = require.resolve("react");
  const reactDomClient = require.resolve("react-dom/client");
  const jsxRuntime = require.resolve("react/jsx-runtime");
  const jsxDevRuntime = require.resolve("react/jsx-dev-runtime");

  await esbuild({
    entryPoints: [entryFile],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    outfile: join(distDir, "app.js"),
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: "resolve-fixture-react",
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({ path: reactPath }));
          b.onResolve({ filter: /^react-dom\/client$/ }, () => ({
            path: reactDomClient,
          }));
          b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
            path: jsxRuntime,
          }));
          b.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({
            path: jsxDevRuntime,
          }));
          if (aliasRoot) {
            b.onResolve({ filter: /^@\// }, (args) => {
              const sub = args.path.slice(2);
              for (const ext of ["", ".tsx", ".ts", ".jsx", ".js"]) {
                const candidate = join(aliasRoot, `${sub}${ext}`);
                if (existsSync(candidate)) return { path: candidate };
              }
              return null;
            });
          }
        },
      },
    ],
  });
  if (cssFile && existsSync(cssFile)) {
    writeFileSync(join(distDir, "app.css"), readFileSync(cssFile, "utf8"));
  }
  writeFileSync(
    join(distDir, "index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Fixture App</title>
    ${cssFile ? '<link rel="stylesheet" href="/app.css" />' : ""}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`,
  );
}

test("standalone React fixture (zero Storybook): extracts fiber props & HTML, builds stateful preview/, toggles useState live, and downgrades context-coupled component", async () => {
  const repo = join(scratch, "standalone-react");
  const srcComp = join(repo, "src/components");
  mkdirSync(srcComp, { recursive: true });

  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "standalone-fixture", private: true }),
  );
  writeFileSync(
    join(repo, "src/index.css"),
    `body { font-family: system-ui, sans-serif; background: #ffffff; color: #111827; }
html.dark body { background: #0f172a; color: #f8fafc; }
.pricing-card { border: 1px solid #e5e7eb; padding: 12px; border-radius: 8px; }
.ctx-card { border: 1px solid #cbd5e1; padding: 12px; }
.metric-badge { display: inline-flex; padding: 4px 10px; border-radius: 999px; font-weight: 600; }
`,
  );

  // 1. Stateful component rendered on the route (receives callback + sensitive prop)
  writeFileSync(
    join(srcComp, "PricingToggle.tsx"),
    `import React, { useState } from "react";

export function PricingToggle({
  defaultAnnual = false,
  planName = "Pro",
  onChange,
  apiKey,
}: {
  defaultAnnual?: boolean;
  planName?: string;
  onChange?: (annual: boolean) => void;
  apiKey?: string;
}) {
  const [annual, setAnnual] = useState(defaultAnnual);
  return (
    <div className="pricing-card" data-testid="pricing-toggle">
      <strong data-testid="plan-name">{planName}</strong>
      <span data-testid="billing-mode">{annual ? "Annual" : "Monthly"}</span>
      <button
        type="button"
        data-testid="toggle-btn"
        onClick={() => {
          const next = !annual;
          setAnnual(next);
          onChange?.(next);
        }}
      >
        Switch billing
      </button>
      {apiKey ? <span data-has-key="yes" /> : null}
    </div>
  );
}
`,
  );

  // 2. Context-coupled component (works on route inside Provider, throws in isolation)
  writeFileSync(
    join(srcComp, "WorkspaceContext.tsx"),
    `import React, { createContext, useContext } from "react";
export const WorkspaceContext = createContext<{ workspaceName: string } | null>(null);
export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("WorkspaceProvider is required");
  return ctx;
}
`,
  );
  writeFileSync(
    join(srcComp, "ContextOnlyCard.tsx"),
    `import React from "react";
import { useWorkspace } from "./WorkspaceContext";

export function ContextOnlyCard() {
  const { workspaceName } = useWorkspace();
  return (
    <section className="ctx-card" data-testid="ctx-card">
      <h2>Workspace: {workspaceName}</h2>
    </section>
  );
}
`,
  );

  // 3. Off-page component with native CSF 3 stories (zero Storybook installed!)
  writeFileSync(
    join(srcComp, "MetricBadge.tsx"),
    `import React from "react";

export function MetricBadge({ label = "Healthy", tone = "ok" }: { label?: string; tone?: string }) {
  return (
    <span className="metric-badge" data-tone={tone} data-testid="metric-badge">
      {label}
    </span>
  );
}
`,
  );
  writeFileSync(
    join(srcComp, "MetricBadge.stories.tsx"),
    `import { MetricBadge } from "./MetricBadge";

const meta = {
  title: "Status/MetricBadge",
  component: MetricBadge,
  args: { label: "All systems operational", tone: "ok" },
};
export default meta;

export const Default = {};
export const Alert = {
  args: { label: "Degraded latency", tone: "alert" },
};
`,
  );

  // App root rendering PricingToggle + ContextOnlyCard inside WorkspaceContext.Provider
  writeFileSync(
    join(repo, "src/main.tsx"),
    `import React from "react";
import { createRoot } from "react-dom/client";
import { PricingToggle } from "./components/PricingToggle";
import { WorkspaceContext } from "./components/WorkspaceContext";
import { ContextOnlyCard } from "./components/ContextOnlyCard";

function handlePlanChange(_annual: boolean) {}

function App() {
  return (
    <WorkspaceContext.Provider value={{ workspaceName: "Acme Corp" }}>
      <main>
        <h1>Billing</h1>
        <PricingToggle
          planName="Pro"
          defaultAnnual={false}
          onChange={handlePlanChange}
          apiKey="sk-live-secret-should-be-stripped"
        />
        <ContextOnlyCard />
      </main>
    </WorkspaceContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
`,
  );

  const distDir = join(repo, "dist");
  await buildFixtureApp(
    join(repo, "src/main.tsx"),
    distDir,
    join(repo, "src/index.css"),
  );
  const appServer = await serveDir(distDir);
  const out = join(scratch, "standalone-kit");
  const configPath = join(repo, "design-kit.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      version: 1,
      out,
      theme: { attribute: "class", dark: "dark" },
      pages: {
        baseUrl: appServer.baseUrl,
        widths: [{ width: 1280, height: 800 }],
        pages: [
          {
            name: "home",
            title: "Home",
            path: "/",
            ready: "main h1",
            slots: { main: ["main"] },
          },
        ],
      },
      components: {
        include: ["src/components/**/*.{tsx,jsx}"],
        exclude: ["src/components/WorkspaceContext.tsx"],
        extractFromPages: true,
        interactive: true,
      },
    }),
  );

  try {
    // Step 1: capture pages (extracts rendered React components + sanitized fiber props)
    const pagesRes = await cli(["capture", "pages", "--config", configPath]);
    assert.equal(pagesRes.code, 0, pagesRes.output);

    const afterPages = readJson(join(out, "components.json"));
    assert.equal(afterPages.schema_version, 1);
    const extractedToggle = afterPages.components.find(
      (c) => c.name === "PricingToggle",
    );
    assert.ok(extractedToggle, JSON.stringify(afterPages));
    assert.equal(
      extractedToggle.static_html,
      "html/component--pricing-toggle@1280.html",
    );
    assert.ok(existsSync(join(out, extractedToggle.static_html)));
    assert.match(
      readFileSync(join(out, extractedToggle.static_html), "utf8"),
      /Monthly/,
    );
    assert.equal(extractedToggle.props.planName, "Pro");
    assert.equal(extractedToggle.props.defaultAnnual, false);
    assert.deepEqual(extractedToggle.props.onChange, {
      __cpFn: "handlePlanChange",
    });
    assert.equal("apiKey" in extractedToggle.props, false);
    assert.equal(
      JSON.stringify(afterPages).includes("sk-live-secret-should-be-stripped"),
      false,
    );

    const extractedCtx = afterPages.components.find(
      (c) => c.name === "ContextOnlyCard",
    );
    assert.ok(extractedCtx, JSON.stringify(afterPages));
    assert.ok(existsSync(join(out, extractedCtx.static_html)));
    assert.match(
      readFileSync(join(out, extractedCtx.static_html), "utf8"),
      /Workspace: Acme Corp/,
    );

    // Step 2: capture components --interactive (compiles preview/ + smoke-checks in Chromium)
    const compRes = await cli([
      "capture",
      "components",
      "--interactive",
      "--config",
      configPath,
    ]);
    assert.equal(compRes.code, 0, compRes.output);
    assert.ok(existsSync(join(out, "preview/index.html")));

    const finalDoc = readJson(join(out, "components.json"));
    assert.equal(finalDoc.schema_version, 1);

    const pricing = finalDoc.components.find((c) => c.name === "PricingToggle");
    assert.equal(pricing.interactive, true, JSON.stringify(pricing));
    // Relative to preview/, which the backend serves as the preview root.
    assert.equal(
      pricing.preview_entry,
      "index.html?id=component:pricing-toggle",
    );
    assert.ok(
      existsSync(join(out, "preview", pricing.preview_entry.split("?")[0])),
    );
    assert.equal(
      pricing.static_html,
      "html/component--pricing-toggle@1280.html",
    );

    // Negative case: context-coupled component throws into ErrorBoundary -> interactive: false,
    // static HTML preserved, capture succeeded!
    const ctxCard = finalDoc.components.find(
      (c) => c.name === "ContextOnlyCard",
    );
    assert.equal(ctxCard.interactive, false, JSON.stringify(ctxCard));
    assert.match(
      ctxCard.interactive_reason ?? "",
      /WorkspaceProvider is required/,
    );
    assert.equal(ctxCard.preview_entry, undefined);
    assert.equal(
      ctxCard.static_html,
      "html/component--context-only-card@1280.html",
    );
    assert.ok(existsSync(join(out, ctxCard.static_html)));

    // Off-page CSF 3 component discovered, bundled, smoke-checked, and static-snapshotted
    const badge = finalDoc.components.find((c) => c.name === "MetricBadge");
    assert.equal(badge.interactive, true, JSON.stringify(badge));
    assert.equal(badge.group, "Status");
    assert.ok(badge.static_html && existsSync(join(out, badge.static_html)));
    assert.ok(badge.variants.some((v) => v.name === "alert"));

    // Step 3: Verify live stateful useState interaction + theme/reset postMessage in Chromium!
    const previewServer = await serveDir(join(out, "preview"));
    const { chromium } = loadPlaywright(repo);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(
        `${previewServer.baseUrl}/index.html?id=${encodeURIComponent(pricing.id)}&theme=light`,
        { waitUntil: "domcontentloaded" },
      );
      await page
        .locator('[data-testid="billing-mode"]')
        .waitFor({ state: "visible" });
      assert.equal(
        await page.locator('[data-testid="billing-mode"]').textContent(),
        "Monthly",
      );

      // Click the stateful useState toggle -> live DOM updates to "Annual"!
      await page.locator('[data-testid="toggle-btn"]').click();
      assert.equal(
        await page.locator('[data-testid="billing-mode"]').textContent(),
        "Annual",
      );

      // Theme postMessage toggles dark class on html
      await page.evaluate(() => {
        window.postMessage({ type: "cp:theme", theme: "dark" }, "*");
      });
      await page.waitForFunction(() =>
        document.documentElement.classList.contains("dark"),
      );

      // Reset postMessage resets React state back to "Monthly"
      await page.evaluate(() => {
        window.postMessage({ type: "cp:reset" }, "*");
      });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="billing-mode"]')
            ?.textContent === "Monthly",
      );

      // Native CSF 3 story variant renders without Storybook installed
      await page.goto(
        `${previewServer.baseUrl}/index.html?id=${encodeURIComponent(badge.id)}&variant=alert`,
        { waitUntil: "domcontentloaded" },
      );
      await page
        .locator('[data-testid="metric-badge"]')
        .waitFor({ state: "visible" });
      assert.equal(
        await page.locator('[data-testid="metric-badge"]').textContent(),
        "Degraded latency",
      );
    } finally {
      await browser.close();
      await previewServer.close();
    }
  } finally {
    await appServer.close();
  }
});

test("App-repo-shaped fixture: shims CodePress SDK and Next.js imports, preserves app_slug/group, and downgrades context-coupled component", async () => {
  const repo = join(scratch, "app-repo-fixture");
  mkdirSync(join(repo, "apps/billing/src/components"), { recursive: true });
  mkdirSync(join(repo, "apps/billing/src/lib"), { recursive: true });
  mkdirSync(join(repo, "packages/ui/src/primitives"), { recursive: true });

  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "codepress-app-acme", private: true }),
  );
  writeFileSync(
    join(repo, "apps/billing/package.json"),
    JSON.stringify({ name: "@app/billing", private: true }),
  );
  writeFileSync(
    join(repo, "apps/billing/design-kit.fixtures.json"),
    JSON.stringify({
      api: {
        "GET /invoices": {
          status: 200,
          body: { count: 4 },
        },
      },
    }),
  );
  writeFileSync(
    join(repo, "apps/billing/src/lib/codepress.ts"),
    `export const CodePress = {
  async api() { throw new Error("live network must never be called"); },
};
`,
  );
  writeFileSync(
    join(repo, "apps/billing/src/index.css"),
    `.invoice-widget { padding: 8px; border: 1px solid #ddd; }\n`,
  );

  // Component importing @/lib/codepress (shimmed to fixtures) + useState
  writeFileSync(
    join(repo, "apps/billing/src/components/InvoiceWidget.tsx"),
    `import React, { useEffect, useState } from "react";
import { CodePress } from "@/lib/codepress";

export function InvoiceWidget() {
  const [count, setCount] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    CodePress.api("api", "/invoices").then((res) => {
      if (res.ok && res.body) setCount(res.body.count);
    });
  }, []);
  return (
    <div className="invoice-widget" data-testid="invoice-widget">
      <span>Invoices: {count ?? "..."}</span>
      <button type="button" onClick={() => setExpanded((e) => !e)}>
        {expanded ? "Hide" : "Show"}
      </button>
    </div>
  );
}
`,
  );

  // Component using next/link + next/image shims
  writeFileSync(
    join(repo, "apps/billing/src/components/NavPromo.tsx"),
    `import React from "react";
import Link from "next/link";
import Image from "next/image";

export function NavPromo() {
  return (
    <div data-testid="nav-promo">
      <Image src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Logo" width={16} height={16} />
      <Link href="/upgrade">Upgrade plan</Link>
    </div>
  );
}
`,
  );

  // Context-coupled component inside apps/billing
  writeFileSync(
    join(repo, "apps/billing/src/components/NeedsHostContext.tsx"),
    `import React, { createContext, useContext } from "react";
export const HostCtx = createContext<string | null>(null);
export function NeedsHostContext() {
  const val = useContext(HostCtx);
  if (!val) throw new Error("Missing HostCtx");
  return <div data-testid="host-ctx">{val}</div>;
}
`,
  );

  // Shared UI library primitive + CSF 3 story
  writeFileSync(
    join(repo, "packages/ui/src/primitives/Pill.tsx"),
    `import React from "react";
export function Pill({ children = "Active" }: { children?: React.ReactNode }) {
  return <span data-testid="ui-pill">{children}</span>;
}
`,
  );
  writeFileSync(
    join(repo, "packages/ui/src/primitives/Pill.stories.tsx"),
    `import { Pill } from "./Pill";
export default { title: "Primitives/Pill", component: Pill };
export const Default = { args: { children: "Active" } };
`,
  );

  // Minimal route page rendering NeedsHostContext inside HostCtx.Provider
  writeFileSync(
    join(repo, "apps/billing/src/main.tsx"),
    `import React from "react";
import { createRoot } from "react-dom/client";
import { HostCtx, NeedsHostContext } from "./components/NeedsHostContext";

function App() {
  return (
    <HostCtx.Provider value="Acme Host">
      <main>
        <h1>Billing App</h1>
        <NeedsHostContext />
      </main>
    </HostCtx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
`,
  );

  const distDir = join(repo, "dist");
  await buildFixtureApp(
    join(repo, "apps/billing/src/main.tsx"),
    distDir,
    join(repo, "apps/billing/src/index.css"),
    join(repo, "apps/billing/src"),
  );
  const appServer = await serveDir(distDir);
  const out = join(scratch, "app-repo-kit");
  const configPath = join(repo, "design-kit.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      version: 1,
      out,
      pages: {
        baseUrl: appServer.baseUrl,
        widths: [{ width: 1280, height: 800 }],
        pages: [
          {
            name: "billing",
            title: "Billing",
            path: "/",
            ready: "main h1",
            slots: { main: ["main"] },
          },
        ],
      },
      components: {
        include: [
          "apps/*/src/components/**/*.{tsx,jsx}",
          "packages/ui/src/**/*.{tsx,jsx}",
        ],
        extractFromPages: true,
        interactive: true,
      },
    }),
  );

  try {
    assert.equal(
      (await cli(["capture", "pages", "--config", configPath])).code,
      0,
    );
    const res = await cli([
      "capture",
      "components",
      "--interactive",
      "--config",
      configPath,
    ]);
    assert.equal(res.code, 0, res.output);

    const doc = readJson(join(out, "components.json"));
    const invoice = doc.components.find((c) => c.name === "InvoiceWidget");
    assert.equal(invoice.app_slug, "billing");
    assert.equal(invoice.group, "billing");
    assert.equal(invoice.interactive, true, JSON.stringify(invoice));

    const promo = doc.components.find((c) => c.name === "NavPromo");
    assert.equal(promo.app_slug, "billing");
    assert.equal(promo.interactive, true, JSON.stringify(promo));

    const pill = doc.components.find((c) => c.name === "Pill");
    assert.equal(pill.group, "Primitives");
    assert.equal(pill.interactive, true, JSON.stringify(pill));

    const hostCtx = doc.components.find((c) => c.name === "NeedsHostContext");
    assert.equal(hostCtx.app_slug, "billing");
    assert.equal(hostCtx.interactive, false, JSON.stringify(hostCtx));
    assert.match(hostCtx.interactive_reason ?? "", /Missing HostCtx/);
    assert.ok(
      hostCtx.static_html && existsSync(join(out, hostCtx.static_html)),
    );
    assert.match(
      readFileSync(join(out, hostCtx.static_html), "utf8"),
      /Acme Host/,
    );
  } finally {
    await appServer.close();
  }
});

/** A plain React Native fixture with a 390-wide components config. */
function reactNativeProject(name, components = {}) {
  const repo = writeReactNativeFixture(join(scratch, name));
  const out = join(scratch, `${name}-kit`);
  const configPath = join(repo, "design-kit.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      version: 1,
      out,
      components: {
        include: ["src/components/**/*.{tsx,jsx}"],
        interactive: true,
        widths: [{ width: 390, height: 844 }],
        ...components,
      },
    }),
  );
  return { repo, out, configPath };
}

/** Run with the kit's cache folder (where react-native-web is found) seeded. */
async function withReactNativeWebCache(name, fn) {
  const previous = process.env.DESIGN_KIT_CACHE_DIR;
  process.env.DESIGN_KIT_CACHE_DIR = seedReactNativeWebCache(
    join(scratch, `${name}-cache`),
  );
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DESIGN_KIT_CACHE_DIR;
    else process.env.DESIGN_KIT_CACHE_DIR = previous;
  }
}

test("plain React Native project (no Expo, no react-native-web of its own): captures the card's text, flex layout and styles at 390 wide, and stands in a native package with a sized, labelled placeholder", async () => {
  const { repo, out, configPath } = reactNativeProject("react-native-plain");
  await withReactNativeWebCache("react-native-plain", async () => {
    const first = await cli([
      "capture",
      "components",
      "--interactive",
      "--config",
      configPath,
    ]);
    assert.equal(first.code, 0, first.output);
  });
  const doc = readJson(join(out, "components.json"));
  const byName = Object.fromEntries(doc.components.map((c) => [c.name, c]));
  for (const name of ["ProfileCard", "LocationCard", "BadgeRow"]) {
    assert.equal(byName[name]?.interactive, true, JSON.stringify(byName[name]));
  }
  const card = byName.ProfileCard;
  assert.equal(card.static_html, "html/component--profile-card@390.html");
  assert.ok(card.variants.some((v) => v.story_export === "Default"));
  assert.equal("native_stand_ins" in card, false);
  assert.deepEqual(byName.LocationCard.native_stand_ins, [
    {
      package: "react-native-fake-maps",
      export: "MapView",
      kind: "placeholder",
    },
    {
      package: "react-native-fake-maps",
      export: "getToken",
      kind: "placeholder",
    },
  ]);

  // The captured static HTML with the captured CSS renders the card as React
  // Native laid it out: a row, its background, its text styles.
  const css = readFileSync(join(out, "css/components.css"), "utf8");
  const { chromium } = loadPlaywright(repo);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const render = async (file) =>
      page.setContent(
        `<!doctype html><html><head><style>${css}</style></head><body>${readFileSync(join(out, file), "utf8")}</body></html>`,
      );
    await render(card.static_html);
    const cardStyle = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="profile-card"]');
      const name = [...el.querySelectorAll("div")].find(
        (d) => d.textContent === "Ada Lovelace",
      );
      const s = getComputedStyle(el);
      return {
        text: el.textContent,
        display: s.display,
        flexDirection: s.flexDirection,
        alignItems: s.alignItems,
        background: s.backgroundColor,
        nameSize: getComputedStyle(name).fontSize,
        nameWeight: getComputedStyle(name).fontWeight,
      };
    });
    assert.deepEqual(cardStyle, {
      text: "Ada LovelaceEngineerFollow",
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      background: "rgb(255, 247, 237)",
      nameSize: "18px",
      nameWeight: "700",
    });

    // MapView: a placeholder at the size its style asks for, labelled with
    // its name and props; getToken() is inert.
    await render(byName.LocationCard.static_html);
    const map = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-cp-native-stand-in="react-native-fake-maps:MapView"]',
      );
      const box = el.getBoundingClientRect();
      return {
        kind: el.getAttribute("data-cp-stand-in-kind"),
        width: Math.round(box.width),
        height: Math.round(box.height),
        text: el.textContent,
        token: document.querySelector('[data-testid="token"]').textContent,
      };
    });
    assert.deepEqual(map, {
      kind: "placeholder",
      width: 320,
      height: 180,
      text: "MapViewreact-native-fake-mapszoom={12} · showsUserLocation={true} · onPress()",
      token: "token:",
    });

    // The Flow-typed and untranspiled-JSX dependencies render.
    await render(byName.BadgeRow.static_html);
    assert.equal(
      await page.evaluate(() => document.body.textContent),
      "Flow badge3JSX chip",
    );
  } finally {
    await browser.close();
  }
});

test("plain React Native project with a replica in .design-kit/replicas and the Android look: a rebuild into the same kit draws the project's MapView replica where the first build drew a placeholder, and it and the built-in replicas are unchecked, with no score, in components.json and kit show", async () => {
  const { repo, out, configPath } = reactNativeProject("react-native-replica", {
    replicaPlatform: "android",
  });
  writeNativeStackFixture(repo);
  const capture = (only) =>
    withReactNativeWebCache("react-native-replica", async () => {
      const res = await cli([
        "capture",
        "components",
        "--interactive",
        "--only",
        only,
        "--config",
        configPath,
      ]);
      assert.equal(res.code, 0, res.output);
    });
  // First build: no replica yet, so MapView is a placeholder.
  await capture("LocationCard");
  const first = readJson(join(out, "components.json")).components.find(
    (c) => c.name === "LocationCard",
  );
  assert.equal(first.native_stand_ins[0].kind, "placeholder");
  assert.match(
    readFileSync(join(out, first.static_html), "utf8"),
    /data-cp-stand-in-kind="placeholder"/,
  );
  // The setup loop writes a replica and builds again into the same kit.
  writeMapViewReplica(repo);
  await capture("LocationCard,SettingsScreen");
  const rows = readJson(join(out, "components.json")).components;
  const location = rows.find((c) => c.name === "LocationCard");
  assert.equal(location.interactive, true, JSON.stringify(location));
  // A project replica with no check file: unchecked.
  assert.deepEqual(location.native_stand_ins, [
    {
      package: "react-native-fake-maps",
      export: "MapView",
      kind: "replica",
      source: "project",
      platform: "android",
      check: "unchecked",
    },
    {
      package: "react-native-fake-maps",
      export: "getToken",
      kind: "placeholder",
    },
  ]);
  const html = readFileSync(join(out, location.static_html), "utf8");
  assert.match(html, /data-testid="map-replica"/);
  assert.match(html, /Map replica/);
  assert.doesNotMatch(html, /data-cp-native-stand-in/);
  // The kit's words follow the new frame, not the first build's placeholder.
  const words = JSON.stringify(readJson(join(out, "text.json"))[location.id]);
  assert.match(words, /Map replica/);
  assert.doesNotMatch(words, /showsUserLocation/);
  // The built-in replicas drawn with the Android look: unchecked, never a
  // score, though their iOS look is checked.
  const settings = rows.find((c) => c.name === "SettingsScreen");
  assert.equal(settings.interactive, true, JSON.stringify(settings));
  assert.deepEqual(
    settings.native_stand_ins.map((s) => [
      s.export,
      s.kind,
      s.platform,
      s.check,
    ]),
    [
      ["Header", "replica", "android", "unchecked"],
      ["BlurView", "replica", "android", "unchecked"],
    ],
  );
  for (const [id, want] of [
    [
      location.id,
      /stood in: MapView \(react-native-fake-maps, replica, unchecked, Android look\), getToken \(react-native-fake-maps, placeholder\)/,
    ],
    [
      settings.id,
      /stood in: Header \(@react-navigation\/elements, replica, unchecked, Android look\), BlurView \(expo-blur, replica, unchecked, Android look\)/,
    ],
  ]) {
    const shown = await cli(["kit", "--kit", out, "show", id]);
    assert.equal(shown.code, 0, shown.output);
    assert.match(shown.output, want);
    assert.doesNotMatch(shown.output, /% from/);
  }
});

test("plain React Native project with a native-stack header and an expo-blur BlurView: both draw the kit's iOS replicas, not their own web builds or placeholders, and their rows carry the iOS simulator scores", async () => {
  const { repo, out, configPath } = reactNativeProject("react-native-stack");
  writeNativeStackFixture(repo);
  await withReactNativeWebCache("react-native-stack", async () => {
    const res = await cli([
      "capture",
      "components",
      "--interactive",
      "--only",
      "SettingsScreen",
      "--config",
      configPath,
    ]);
    assert.equal(res.code, 0, res.output);
  });
  const settings = readJson(join(out, "components.json")).components.find(
    (c) => c.name === "SettingsScreen",
  );
  assert.equal(settings.interactive, true, JSON.stringify(settings));
  const rows = settings.native_stand_ins;
  assert.deepEqual(
    rows.map((s) => [s.package, s.export, s.kind, s.source, s.platform]),
    [
      ["@react-navigation/elements", "Header", "replica", "kit", "ios"],
      ["expo-blur", "BlurView", "replica", "kit", "ios"],
    ],
  );
  for (const row of rows) {
    assert.equal(row.check.reference_source, "ios-simulator");
    assert.deepEqual(row.check.themes, ["dark", "light"]);
    assert.ok(row.check.score <= row.check.threshold, JSON.stringify(row));
  }
  const html = readFileSync(join(out, settings.static_html), "utf8");
  assert.doesNotMatch(html, /elements-web-header|expo-blur-web/);
  assert.doesNotMatch(html, /data-cp-native-stand-in/);
  assert.match(html, /Settings/);
  assert.match(html, /backdrop-filter/);
  const shown = await cli(["kit", "--kit", out, "show", settings.id]);
  assert.match(
    shown.output,
    /stood in: Header \(@react-navigation\/elements, replica, [\d.]+% from iOS simulator\), BlurView \(expo-blur, replica, [\d.]+% from iOS simulator\)/,
  );
});
