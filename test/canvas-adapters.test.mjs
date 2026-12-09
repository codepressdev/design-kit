/**
 * The canvas's artifact adapters (#29094): Claude-style React artifacts
 * (`.jsx`/`.tsx`, compiled with sucrase and run against the bundled
 * modules), Mermaid pages, URL pages framed only when their site allows it,
 * code pasted with + Add → Paste code, and `canvas build` holding each page
 * runtime once.
 *
 * The server is given a stand-in viewer bundle and stand-in runtimes, so
 * nothing here needs the browser build; the browser half is
 * `test/browser/canvas-adapters.test.mjs`.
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
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, test } from "node:test";
import { brotliCompressSync } from "node:zlib";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  asModule,
  BUNDLED_MODULES,
  compileArtifact,
  evaluateArtifact,
  pickComponent,
} from "../canvas/runtime/compile.mjs";
import { pastedFileName, pastedKind } from "../canvas/viewer/paste.ts";
import { withRuntimes } from "../canvas/viewer/runtimes.ts";
import { buildCanvasHtml } from "../src/canvas/build.mjs";
import {
  componentTitle,
  discoverPages,
  layoutPath,
  mermaidTitle,
  resolveRoots,
} from "../src/canvas/discover.mjs";
import { pageDocument } from "../src/canvas/documents.mjs";
import { checkFraming, framingFromHeaders } from "../src/canvas/framing.mjs";
import { startCanvasServer, uploadName } from "../src/canvas/server.mjs";

const React = await import("react");

const scratch = mkdtempSync(
  nodePath.join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-adapters-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
function folder(name = "f") {
  made += 1;
  const dir = nodePath.join(scratch, `${made}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const TYPED_TSX = `import { useState } from "react";
import type { ReactNode } from "react";

interface Item { id: number; label: string }
type Props = { title?: string; children?: ReactNode };
enum Size { Small = "s", Large = "l" }

export default function TypedList({ title = "Typed list" }: Props) {
  const [items] = useState<Item[]>([{ id: 1, label: "Alpha" }, { id: 2, label: "Beta" }]);
  const total: number = items.length as number;
  return (
    <section className="p-6" data-size={Size.Large}>
      <h2>{title}</h2>
      <ul>{items.map((item: Item) => <li key={item.id}>{item.label}</li>)}</ul>
      <p>{total} items</p>
    </section>
  );
}
`;

/** The modules a Node test runs an artifact with: React alone. */
const NODE_MODULES = {
  react: asModule(React),
  "react/jsx-runtime": asModule(await import("react/jsx-runtime")),
};

test("a .tsx artifact with types compiles and renders its default export", () => {
  const compiled = compileArtifact(TYPED_TSX, { typescript: true });
  assert.equal(compiled.ok, true);
  assert.deepEqual(compiled.unsupported, []);
  const Component = pickComponent(
    evaluateArtifact(compiled.code, NODE_MODULES),
  );
  assert.equal(typeof Component, "function");
  const html = renderToStaticMarkup(createElement(Component));
  assert.match(html, /<h2>Typed list<\/h2>/);
  assert.match(html, /<li>Alpha<\/li><li>Beta<\/li>/);
  assert.match(html, /<p>2 items<\/p>/);
  assert.match(html, /data-size="l"/);
});

test("an import the canvas does not bundle is named, and nothing runs", () => {
  const compiled = compileArtifact(
    `import React from "react";
import _ from "lodash";
import { Card } from "@/components/ui/card";
import { Camera } from "lucide-react";
export default function A() { return <Card><Camera />{_.sum([1, 2])}</Card>; }
`,
  );
  assert.equal(compiled.ok, true);
  assert.deepEqual(compiled.unsupported, ["lodash", "@/components/ui/card"]);
  assert.ok(compiled.imports.includes("lucide-react"));
  // Run anyway, the first module not given stops it, by name.
  assert.throws(
    () => evaluateArtifact(compiled.code, NODE_MODULES),
    (error) => error.unsupportedImport === "lodash",
  );
  for (const name of ["react", "react-dom", "lucide-react", "recharts"])
    assert.ok(BUNDLED_MODULES.includes(name), name);
});

test("a syntax error names its line and column", () => {
  const compiled = compileArtifact(
    'import React from "react";\n\nexport default function B() {\n  return <p>{oops</p>;\n}\n',
  );
  assert.equal(compiled.ok, false);
  assert.equal(compiled.error.line, 4);
  assert.equal(typeof compiled.error.column, "number");
  assert.doesNotMatch(compiled.error.message, /\(\d+:\d+\)$/);
});

test("the component shown: the default export, else App, else the only one", () => {
  const A = () => null;
  const B = () => null;
  assert.equal(pickComponent({ default: A, App: B }), A);
  assert.equal(pickComponent({ App: B, Other: A }), B);
  assert.equal(pickComponent({ Only: A, value: 3 }), A);
  assert.equal(pickComponent({ One: A, Two: B }), null);
  assert.equal(pickComponent({}), null);
});

test(".jsx, .tsx, .mmd and .mermaid files are pages, titled by what they say", () => {
  const dir = folder("kinds");
  writeFileSync(
    nodePath.join(dir, "dash.jsx"),
    "export default function SalesDashboard() { return <div/>; }\n",
  );
  writeFileSync(
    nodePath.join(dir, "app.tsx"),
    "export default function App() { return <div/>; }\n",
  );
  writeFileSync(
    nodePath.join(dir, "flow.mmd"),
    "---\ntitle: Release flow\n---\nflowchart LR\n  A --> B\n",
  );
  writeFileSync(
    nodePath.join(dir, "seq.mermaid"),
    "sequenceDiagram\n  A->>B: hi\n",
  );
  const { roots } = resolveRoots([dir]);
  const { pages } = discoverPages({ roots, layoutFile: layoutPath(roots) });
  assert.deepEqual(
    pages.map((page) => [page.key, page.kind, page.title]),
    [
      ["app.tsx", "jsx", "app"],
      ["dash.jsx", "jsx", "Sales Dashboard"],
      ["flow.mmd", "mermaid", "Release flow"],
      ["seq.mermaid", "mermaid", "seq"],
    ],
  );
  assert.equal(componentTitle("export default Widget;\n"), "Widget");
  assert.equal(mermaidTitle("graph TD\n A-->B"), null);
  for (const name of ["a.jsx", "b.tsx", "c.mmd"])
    assert.equal(uploadName(name), name);
});

test("a JSX page's document carries its source as JSON and its runtime", () => {
  const dir = folder("doc");
  const file = nodePath.join(dir, "x.jsx");
  // Text that would end a script, were it not JSON-escaped.
  const source =
    'export default function X() { return <p>{"</script><b>hi</b>"}</p>; }\n';
  writeFileSync(file, source);
  const page = { kind: "jsx", file, key: "x.jsx", title: "X" };
  const live = pageDocument(page, {
    runtimeSrc: (name) => `/_canvas/runtime/${name}.js?v=abc`,
  });
  assert.match(
    live,
    /<script src="\/_canvas\/runtime\/jsx\.js\?v=abc" data-cpc-runtime="jsx"><\/script>/,
  );
  assert.equal(live.match(/<\/script>/g).length, 2);
  const json =
    /<script type="application\/json" id="cpc-page-source">([\s\S]*?)<\/script>/.exec(
      live,
    )[1];
  assert.deepEqual(JSON.parse(json), { file: "x.jsx", source });

  const exported = pageDocument(page, { inline: true, rootReal: dir });
  assert.match(exported, /<script data-cpc-runtime="jsx"><\/script>/);
  // The viewer puts the export's runtime in, `$` patterns and all.
  const filled = withRuntimes(exported, {
    jsx: 'window.ran = "$&"; const s = "</script>";',
  });
  assert.match(
    filled,
    /<script data-cpc-runtime="jsx">window\.ran = "\$&"; const s = "<\\\/script>";<\/script>/,
  );
  assert.equal(withRuntimes(exported, {}), exported);
});

test("framing: X-Frame-Options and frame-ancestors refuse, anything else allows", () => {
  const h = (headers) => new Headers(headers);
  assert.equal(framingFromHeaders(h({})).frame, "allowed");
  assert.deepEqual(framingFromHeaders(h({ "X-Frame-Options": "DENY" })), {
    frame: "refused",
    reason: "X-Frame-Options: DENY",
  });
  assert.equal(
    framingFromHeaders(h({ "X-Frame-Options": "sameorigin" })).frame,
    "refused",
  );
  assert.equal(
    framingFromHeaders(
      h({
        "Content-Security-Policy":
          "default-src 'self'; frame-ancestors 'self' https://claude.ai",
      }),
    ).frame,
    "refused",
  );
  assert.equal(
    framingFromHeaders(
      h({ "Content-Security-Policy": "frame-ancestors 'none'" }),
    ).frame,
    "refused",
  );
  assert.equal(
    framingFromHeaders(h({ "Content-Security-Policy": "frame-ancestors *" }))
      .frame,
    "allowed",
  );
  assert.equal(
    framingFromHeaders(
      h({ "Content-Security-Policy": "frame-ancestors http://localhost:*" }),
    ).frame,
    "allowed",
  );
  assert.equal(
    framingFromHeaders(h({ "Content-Security-Policy": "script-src 'self'" }))
      .frame,
    "allowed",
  );
  assert.equal(framingFromHeaders(h({}), 404).frame, "refused");
});

/** A local site answering every request with `headers`, and whether it was
 *  asked with HEAD. Closed after the test. */
async function site(headers, { refuseHead = false } = {}) {
  const methods = [];
  const server = createServer((request, response) => {
    methods.push(request.method);
    if (refuseHead && request.method === "HEAD") {
      response.writeHead(405);
      return response.end();
    }
    response.writeHead(200, { "Content-Type": "text/html", ...headers });
    response.end("<p>site</p>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/`, methods };
}

test("checkFraming asks a site: DENY is refused, a plain site allowed, none unknown", async () => {
  const denied = await site({ "X-Frame-Options": "DENY" });
  assert.deepEqual(await checkFraming(denied.url), {
    frame: "refused",
    reason: "X-Frame-Options: DENY",
  });
  assert.deepEqual(denied.methods, ["HEAD"]);
  const open = await site({}, { refuseHead: true });
  assert.deepEqual(await checkFraming(open.url), { frame: "allowed" });
  assert.deepEqual(open.methods, ["HEAD", "GET"]);
  // A site that cannot be reached.
  const unreachable = await checkFraming("https://site.example/", {
    fetchImpl: () => Promise.reject(new TypeError("fetch failed")),
  });
  assert.equal(unreachable.frame, "unknown");
});

/** A stand-in viewer bundle with stand-in runtimes. */
function stubViewer() {
  const dir = folder("viewer");
  writeFileSync(nodePath.join(dir, "viewer.js"), "/* viewer */");
  writeFileSync(nodePath.join(dir, "viewer.css"), "/* css */");
  mkdirSync(nodePath.join(dir, "runtime"));
  for (const name of ["jsx", "mermaid"])
    writeFileSync(
      nodePath.join(dir, "runtime", `${name}.js.br`),
      brotliCompressSync(Buffer.from(`/* ${name} runtime */ window.ran = 1;`)),
    );
  return dir;
}

function get(port, path, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function startOn(dir, options = {}) {
  const { roots, urls } = resolveRoots([dir]);
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir: stubViewer(),
    debounceMs: 20,
    ...options,
  });
  after(() => server.close());
  return server;
}

test("the server frames a URL page that allows it and makes one with DENY a card", async () => {
  const denied = await site({ "X-Frame-Options": "DENY" });
  const open = await site({});
  const dir = folder("links");
  writeFileSync(nodePath.join(dir, "denied.url"), `${denied.url}\n`);
  writeFileSync(nodePath.join(dir, "open.url"), `${open.url}\n`);
  // The real check, watched: each one the server starts is kept.
  const checks = [];
  const server = await startOn(dir, {
    frameCheck: (url) => {
      const check = checkFraming(url);
      checks.push(check);
      return check;
    },
  });
  assert.equal(checks.length, 2);
  assert.ok(
    server.model.state().pages.every((page) => page.frame === "checking"),
  );
  await Promise.all(checks);
  // The server records each answer in the turn after its check settles.
  await new Promise((resolve) => setImmediate(resolve));
  const byKey = Object.fromEntries(
    server.model.state().pages.map((page) => [page.key, page]),
  );
  assert.equal(byKey["denied.url"].frame, "refused");
  assert.equal(byKey["denied.url"].frameReason, "X-Frame-Options: DENY");
  assert.deepEqual(byKey["denied.url"].viewport, { width: 640, height: 400 });
  assert.equal(byKey["open.url"].frame, "allowed");
  assert.deepEqual(byKey["open.url"].viewport, { width: 1280, height: 800 });
  // Asked once each, however often the folder is read again.
  server.rescan();
  server.rescan();
  assert.equal(checks.length, 2);
  assert.deepEqual(denied.methods, ["HEAD"]);
});

test("a JSX page's document loads its runtime from the server, cached by hash", async () => {
  const dir = folder("jsx-serve");
  writeFileSync(
    nodePath.join(dir, "a.jsx"),
    "export default function A() { return <p>a</p>; }\n",
  );
  writeFileSync(nodePath.join(dir, "b.mmd"), "graph TD\n  A --> B\n");
  const server = await startOn(dir, {
    frameCheck: async () => ({ frame: "allowed" }),
  });
  const doc = await get(server.port, "/_canvas/doc?key=a.jsx");
  assert.equal(doc.status, 200);
  assert.equal(doc.headers["content-security-policy"], "sandbox allow-scripts");
  const src = /<script src="([^"]+)" data-cpc-runtime="jsx">/.exec(doc.body)[1];
  assert.match(src, /^\/_canvas\/runtime\/jsx\.js\?v=[0-9a-f]{12}$/);
  const runtime = await get(server.port, src);
  assert.equal(runtime.status, 200);
  assert.equal(runtime.body, "/* jsx runtime */ window.ran = 1;");
  assert.match(runtime.headers["content-type"], /^text\/javascript/);
  assert.match(runtime.headers["cache-control"], /immutable/);
  // Without its hash, never cached; an unknown runtime is not served.
  const bare = await get(server.port, "/_canvas/runtime/jsx.js");
  assert.equal(bare.headers["cache-control"], "no-store");
  assert.equal(
    (await get(server.port, "/_canvas/runtime/other.js")).status,
    404,
  );
  const mermaid = await get(server.port, "/_canvas/doc?key=b.mmd");
  assert.match(mermaid.body, /data-cpc-runtime="mermaid"/);
});

test("pasted code saved through the upload route becomes a page", async () => {
  const dir = folder("paste");
  const server = await startOn(dir);
  const text =
    'import { useState } from "react";\nexport default function PricingTable() { const [n] = useState<number>(1); return <p>{n}</p>; }\n';
  const kind = pastedKind(text);
  assert.equal(kind, "tsx");
  const name = pastedFileName(text, kind);
  assert.equal(name, "pricing-table.tsx");
  const response = await new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        path: `/_canvas/upload?name=${encodeURIComponent(name)}`,
        method: "POST",
        headers: { "X-Canvas-Token": server.writeToken },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end(text);
  });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { name: "pricing-table.tsx" });
  assert.equal(readFileSync(nodePath.join(dir, name), "utf8"), text);
  const page = server.model.state().pages.find((each) => each.key === name);
  assert.equal(page.kind, "jsx");
  assert.equal(page.title, "Pricing Table");
});

test("Paste code tells HTML, JSX, TSX and Mermaid apart, and names the file", () => {
  const cases = [
    [
      "<!doctype html><html><head><title>Q4 Plan</title></head></html>",
      "html",
      "q4-plan.html",
    ],
    ["<div>hi</div>", "html", "pasted.html"],
    ["export default function App() { return <div/>; }", "jsx", "pasted.jsx"],
    [
      'import React from "react";\nconst Card = () => <div/>;\nexport default Card;\n',
      "jsx",
      "card.jsx",
    ],
    [
      "function Hello() {\n  return (\n    <p>hi</p>\n  );\n}",
      "jsx",
      "pasted.jsx",
    ],
    [
      "type P = { a: string };\nexport default function Box(p: P) { return <i/>; }",
      "tsx",
      "box.tsx",
    ],
    ["graph TD\n  A --> B", "mermaid", "diagram.mmd"],
    ["%% a note\n\nsequenceDiagram\n  A->>B: hi", "mermaid", "diagram.mmd"],
    [
      "---\ntitle: Sign-up flow\n---\nflowchart LR\n  A --> B",
      "mermaid",
      "sign-up-flow.mmd",
    ],
  ];
  for (const [text, kind, name] of cases) {
    assert.equal(pastedKind(text), kind, text);
    assert.equal(pastedFileName(text, kind), name, text);
  }
  assert.equal(pastedKind("just some words"), null);
  assert.equal(pastedKind("   "), null);
});

test("canvas build puts each page runtime in the file once, and asks each URL", async () => {
  const dir = folder("build");
  for (const name of ["a", "b"])
    writeFileSync(
      nodePath.join(dir, `${name}.jsx`),
      `export default function ${name.toUpperCase()}() { return <p>${name}</p>; }\n`,
    );
  writeFileSync(nodePath.join(dir, "notes.md"), "# Notes\n");
  writeFileSync(nodePath.join(dir, "site.url"), "https://site.example/\n");
  const { roots, urls } = resolveRoots([dir]);
  const asked = [];
  const result = await buildCanvasHtml({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    viewerDir: stubViewer(),
    frameCheck: async (url) => {
      asked.push(url);
      return { frame: "refused", reason: "X-Frame-Options: DENY" };
    },
  });
  assert.deepEqual(asked, ["https://site.example/"]);
  assert.deepEqual(result.failed, []);
  const config = JSON.parse(
    /<script type="application\/json" id="cpc-viewer-config">([\s\S]*?)<\/script>/.exec(
      result.html,
    )[1],
  );
  assert.deepEqual(Object.keys(config.runtimes), ["jsx"]);
  assert.equal(config.runtimes.jsx, "/* jsx runtime */ window.ran = 1;");
  assert.equal(result.html.split("/* jsx runtime */").length, 2);
  for (const key of ["a.jsx", "b.jsx"])
    assert.match(config.docs[key], /<script data-cpc-runtime="jsx"><\/script>/);
  const link = config.state.pages.find((page) => page.key === "site.url");
  assert.equal(link.frame, "refused");
  // Pages without a runtime add none.
  const plain = folder("build-plain");
  writeFileSync(nodePath.join(plain, "notes.md"), "# Notes\n");
  const { roots: plainRoots } = resolveRoots([plain]);
  const plainResult = await buildCanvasHtml({
    roots: plainRoots,
    layoutFile: layoutPath(plainRoots),
    viewerDir: stubViewer(),
  });
  assert.doesNotMatch(plainResult.html, /"runtimes"/);
  assert.equal(existsSync(nodePath.join(plain, "canvas.json")), false);
});
