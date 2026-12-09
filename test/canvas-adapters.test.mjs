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
import { connect as netConnect, isIP } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { brotliCompressSync } from "node:zlib";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  asModule,
  BUNDLED_MODULES,
  compileArtifact,
  evaluateArtifact,
  pickComponent,
  runArtifact,
} from "../canvas/runtime/compile.mjs";
import { buildCanvasHtml } from "../src/canvas/build.mjs";
import {
  componentTitle,
  discoverPages,
  layoutPath,
  mermaidTitle,
  resolveRoots,
} from "../src/canvas/discover.mjs";
import {
  ARTIFACT_GLOBAL,
  exportedJsx,
  inlineScriptCode,
  pageDocument,
} from "../src/canvas/documents.mjs";
import {
  askPinned,
  checkFraming,
  framingFromHeaders,
  isPrivateAddress,
  pinnedLookup,
  PRIVATE_ADDRESS_REASON,
} from "../src/canvas/framing.mjs";
import { startCanvasServer, uploadName } from "../src/canvas/server.mjs";
import { buildCompiler } from "../scripts/build-canvas.mjs";
import { importTypeScript } from "./helpers/ts-module.mjs";

const React = await import("react");
// The viewer's own helpers, from their TypeScript source on any Node.
const { pastedFileName, pastedKind } = await importTypeScript(
  new URL("../canvas/viewer/paste.ts", import.meta.url),
);
const { withRuntimes } = await importTypeScript(
  new URL("../canvas/viewer/runtimes.ts", import.meta.url),
);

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

/** A local site answering every request with `headers` (or `answer`
 *  status and headers, for a redirect), and the methods it was asked with.
 *  `url` names it as `host` (default 127.0.0.1); closed after the test. */
async function site(
  headers,
  { refuseHead = false, host = "127.0.0.1", answer } = {},
) {
  const methods = [];
  const hosts = [];
  const server = createServer((request, response) => {
    methods.push(request.method);
    hosts.push(request.headers.host);
    if (refuseHead && request.method === "HEAD") {
      response.writeHead(405);
      return response.end();
    }
    if (answer) {
      response.writeHead(answer.status, answer.headers);
      return response.end();
    }
    response.writeHead(200, { "Content-Type": "text/html", ...headers });
    response.end("<p>site</p>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return { url: `http://${host}:${port}/`, port, methods, hosts };
}

/** A local listener that must never be asked: `hits` lists what reached it. */
async function forbiddenListener(host = "127.0.0.1") {
  const hits = [];
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<p>private</p>");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  after(() => new Promise((resolve) => server.close(resolve)));
  return { port: server.address().port, hits };
}

/**
 * A stand-in network for `checkFraming`, so its tests stay offline: a host
 * resolves to `answers[host]` (an address or a list; default a public
 * documentation address, 203.0.113.10), and every connection goes to the
 * local site listening on the URL's port. Lists each lookup and the address
 * each connection was pinned to.
 */
function standInNet(answers = {}) {
  const lookups = [];
  const connections = [];
  return {
    lookups,
    connections,
    lookup: async (hostname) => {
      lookups.push(hostname);
      const answer = answers[hostname] ?? "203.0.113.10";
      return (Array.isArray(answer) ? answer : [answer]).map((address) => ({
        address,
        family: isIP(address),
      }));
    },
    connect: ({ address, port }) => {
      connections.push(address);
      return netConnect(port, "127.0.0.1");
    },
  };
}

test("checkFraming asks a site: DENY is refused, a plain site allowed, none unknown", async () => {
  const net = standInNet();
  const denied = await site(
    { "X-Frame-Options": "DENY" },
    { host: "denied.site.lan" },
  );
  assert.deepEqual(await checkFraming(denied.url, net), {
    frame: "refused",
    reason: "X-Frame-Options: DENY",
  });
  assert.deepEqual(denied.methods, ["HEAD"]);
  const open = await site({}, { refuseHead: true, host: "open.site.lan" });
  assert.deepEqual(await checkFraming(open.url, net), { frame: "allowed" });
  assert.deepEqual(open.methods, ["HEAD", "GET"]);
  // Each request went to the address its lookup answered, looked up once.
  assert.deepEqual(net.lookups, [
    "denied.site.lan",
    "open.site.lan",
    "open.site.lan",
  ]);
  assert.ok(net.connections.every((address) => address === "203.0.113.10"));
  // A site that cannot be reached: a reserved name, or one not found.
  assert.equal(
    (await checkFraming("https://site.example/", net)).frame,
    "unknown",
  );
  const notFound = await checkFraming("https://nowhere.site.lan/", {
    ...net,
    lookup: () => Promise.reject(new Error("ENOTFOUND")),
  });
  assert.deepEqual(notFound, {
    frame: "unknown",
    reason: "the site could not be reached",
  });
});

test("private addresses: loopback, private, link-local, unspecified, CGNAT and mapped", () => {
  for (const address of [
    "127.0.0.1",
    "127.8.9.10",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "0.0.0.0",
    "::",
    "::1",
    "[::1]",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:a9fe:a9fe",
    "0::FFFF:7F00:1",
    "0:0:0:0:0:0:0:1",
    "::ffff:10.0.0.1",
    "not an address",
  ])
    assert.equal(isPrivateAddress(address), true, address);
  for (const address of [
    "8.8.8.8",
    "203.0.113.10",
    "172.32.0.1",
    "100.128.0.1",
    "169.255.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
  ])
    assert.equal(isPrivateAddress(address), false, address);
});

test("the pinned lookup answers with the checked address in both shapes", () => {
  const lookup = pinnedLookup("203.0.113.10", 4);
  let answered;
  lookup("site.lan", { all: true }, (error, list) => (answered = list));
  assert.deepEqual(answered, [{ address: "203.0.113.10", family: 4 }]);
  lookup("site.lan", {}, (error, address, family) => {
    answered = [address, family];
  });
  assert.deepEqual(answered, ["203.0.113.10", 4]);
  lookup("site.lan", (error, address) => (answered = address));
  assert.equal(answered, "203.0.113.10");
});

test("a pinned request connects to the checked address, not what DNS says of the host", async () => {
  // Node's own connection, no stand-in: `pinned.site.lan` is never looked
  // up, so the request can only reach the site through the pinned address.
  const local = await site({ "X-Frame-Options": "DENY" });
  const answer = await askPinned(
    new URL(`http://pinned.site.lan:${local.port}/page`),
    {
      method: "HEAD",
      address: "127.0.0.1",
      family: 4,
      signal: AbortSignal.timeout(5_000),
    },
  );
  assert.equal(answer.status, 200);
  assert.equal(answer.headers["x-frame-options"], "DENY");
  assert.deepEqual(local.hosts, [`pinned.site.lan:${local.port}`]);
});

test("a host is looked up once per request: a later, private answer is never used", async () => {
  // DNS that answers a public address first and a private one after.
  const answersFor = () => {
    let calls = 0;
    const net = standInNet();
    return {
      ...net,
      lookup: async (hostname) => {
        calls += 1;
        net.lookups.push(hostname);
        return [
          { address: calls === 1 ? "203.0.113.10" : "10.0.0.9", family: 4 },
        ];
      },
    };
  };
  const plain = await site({}, { host: "rebind.site.lan" });
  const once = answersFor();
  assert.deepEqual(await checkFraming(plain.url, once), { frame: "allowed" });
  assert.deepEqual(once.lookups, ["rebind.site.lan"]);
  assert.deepEqual(once.connections, ["203.0.113.10"]);
  // HEAD refused: the GET after it is checked again, and refused.
  const headless = await site(
    {},
    { refuseHead: true, host: "rebind.site.lan" },
  );
  const twice = answersFor();
  assert.deepEqual(await checkFraming(headless.url, twice), {
    frame: "unknown",
    reason: PRIVATE_ADDRESS_REASON,
  });
  assert.deepEqual(twice.connections, ["203.0.113.10"]);
  assert.deepEqual(headless.methods, ["HEAD"]);
});

test("checkFraming never asks a private address it is named", async () => {
  const v4 = await forbiddenListener("127.0.0.1");
  let v6 = null;
  try {
    v6 = await forbiddenListener("::1");
  } catch {
    // No IPv6 loopback on this machine: the [::1] URL is still refused.
  }
  const urls = [
    `http://127.0.0.1:${v4.port}/`,
    `http://localhost:${v4.port}/`,
    `http://[::1]:${v6?.port ?? v4.port}/`,
    `http://[::ffff:127.0.0.1]:${v4.port}/`,
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://100.64.0.1/",
    "http://0.0.0.0/",
  ];
  for (const url of urls)
    assert.deepEqual(
      // The real network: no stand-in lookup or connection.
      await checkFraming(url, { timeoutMs: 2_000 }),
      { frame: "unknown", reason: PRIVATE_ADDRESS_REASON },
      url,
    );
  assert.deepEqual(v4.hits, []);
  assert.deepEqual(v6?.hits ?? [], []);
});

test("checkFraming refuses a host any of whose addresses is private", async () => {
  const net = standInNet({
    "internal.site.lan": "10.1.2.3",
    "both.site.lan": ["203.0.113.10", "192.168.0.7"],
    "mapped.site.lan": "::ffff:169.254.169.254",
  });
  for (const host of ["internal", "both", "mapped"])
    assert.deepEqual(await checkFraming(`http://${host}.site.lan/`, net), {
      frame: "unknown",
      reason: PRIVATE_ADDRESS_REASON,
    });
  assert.deepEqual(net.connections, []);
});

test("checkFraming follows redirects by hand, and never to a private host", async () => {
  const victim = await forbiddenListener("127.0.0.1");
  const net = standInNet({ "internal.site.lan": "10.0.0.5" });
  const toLoopback = await site(
    {},
    {
      host: "public.site.lan",
      answer: {
        status: 302,
        headers: { Location: `http://127.0.0.1:${victim.port}/` },
      },
    },
  );
  assert.deepEqual(await checkFraming(toLoopback.url, net), {
    frame: "unknown",
    reason: PRIVATE_ADDRESS_REASON,
  });
  // Asked once: a refused hop ends the check, with no GET after it.
  assert.deepEqual(toLoopback.methods, ["HEAD"]);
  assert.deepEqual(victim.hits, []);
  const toInternal = await site(
    {},
    {
      host: "public.site.lan",
      answer: {
        status: 301,
        headers: { Location: "http://internal.site.lan/x" },
      },
    },
  );
  assert.deepEqual(await checkFraming(toInternal.url, net), {
    frame: "unknown",
    reason: PRIVATE_ADDRESS_REASON,
  });
  // A redirect to a public site is followed, and its answer is the one read.
  const denied = await site(
    { "X-Frame-Options": "DENY" },
    { host: "denied.site.lan" },
  );
  const toDenied = await site(
    {},
    {
      host: "moved.site.lan",
      answer: { status: 308, headers: { Location: denied.url } },
    },
  );
  assert.deepEqual(await checkFraming(toDenied.url, net), {
    frame: "refused",
    reason: "X-Frame-Options: DENY",
  });
  assert.deepEqual(denied.methods, ["HEAD"]);
  // At most five redirects.
  const looping = await site(
    {},
    {
      host: "loop.site.lan",
      answer: { status: 307, headers: { Location: "/again" } },
    },
  );
  assert.deepEqual(await checkFraming(looping.url, net), {
    frame: "unknown",
    reason: "the site redirected too many times",
  });
  // HEAD: the first ask and five redirects; then not asked again with GET.
  assert.equal(looping.methods.length, 6);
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
  const denied = await site(
    { "X-Frame-Options": "DENY" },
    { host: "denied.site.lan" },
  );
  const open = await site({}, { host: "open.site.lan" });
  const dir = folder("links");
  writeFileSync(nodePath.join(dir, "denied.url"), `${denied.url}\n`);
  writeFileSync(nodePath.join(dir, "open.url"), `${open.url}\n`);
  // The real check on a stand-in network, watched: each one the server
  // starts is kept.
  const net = standInNet();
  const checks = [];
  const server = await startOn(dir, {
    frameCheck: (url) => {
      const check = checkFraming(url, net);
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

/** `.url` files naming private addresses, and a listener they must not
 *  reach; `forbidden.hits` lists what reached it. */
async function privateLinks(name) {
  const forbidden = await forbiddenListener("127.0.0.1");
  const dir = folder(name);
  const urls = {
    "loopback.url": `http://127.0.0.1:${forbidden.port}/`,
    "metadata.url": "http://169.254.169.254/",
    "lan.url": "http://10.0.0.1/",
    "ipv6-loopback.url": `http://[::1]:${forbidden.port}/`,
  };
  for (const [file, url] of Object.entries(urls))
    writeFileSync(nodePath.join(dir, file), `${url}\n`);
  return { dir, forbidden, keys: Object.keys(urls) };
}

test("the server never asks a private address a .url file names: each is a link card", async () => {
  const { dir, forbidden, keys } = await privateLinks("private-links");
  // The real check, on the real network.
  const checks = [];
  const server = await startOn(dir, {
    frameCheck: (url) => {
      const check = checkFraming(url, { timeoutMs: 2_000 });
      checks.push(check);
      return check;
    },
  });
  assert.equal(checks.length, keys.length);
  await Promise.all(checks);
  await new Promise((resolve) => setImmediate(resolve));
  const pages = server.model.state().pages;
  assert.deepEqual(pages.map((page) => page.key).sort(), [...keys].sort());
  for (const page of pages) {
    assert.equal(page.kind, "link", page.key);
    assert.equal(page.frame, "unknown", page.key);
    assert.equal(page.frameReason, PRIVATE_ADDRESS_REASON, page.key);
  }
  assert.deepEqual(forbidden.hits, []);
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
  for (const key of ["a.jsx", "b.jsx"]) {
    assert.match(config.docs[key], /<script data-cpc-runtime="jsx"><\/script>/);
    // Compiled in Node, its code a script before the runtime's.
    assert.match(
      config.docs[key],
      /<script data-cpc-artifact>window\.__designKitArtifact = function \(require, module, exports\) \{[\s\S]*\};<\/script>\n<script data-cpc-runtime="jsx">/,
    );
  }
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

test("canvas build never asks a private address a .url file names", async () => {
  const { dir, forbidden, keys } = await privateLinks("build-private");
  const { roots, urls } = resolveRoots([dir]);
  // No stand-in check: the build's own, on the real network.
  const result = await buildCanvasHtml({
    roots,
    urls,
    layoutFile: layoutPath(roots),
    viewerDir: stubViewer(),
  });
  const config = JSON.parse(
    /<script type="application\/json" id="cpc-viewer-config">([\s\S]*?)<\/script>/.exec(
      result.html,
    )[1],
  );
  const pages = config.state.pages;
  assert.deepEqual(pages.map((page) => page.key).sort(), [...keys].sort());
  for (const page of pages) {
    assert.equal(page.kind, "link", page.key);
    assert.equal(page.frame, "unknown", page.key);
    assert.equal(page.frameReason, PRIVATE_ADDRESS_REASON, page.key);
  }
  assert.deepEqual(forbidden.hits, []);
});

/** Runs an exported page's script as its frame would, and renders the
 *  component it defines. */
function renderExported(script) {
  const window = {};
  // eslint-disable-next-line no-new-func
  new Function("window", script)(window);
  const Component = pickComponent(
    runArtifact(window[ARTIFACT_GLOBAL], ARTIFACT_MODULES),
  );
  return renderToStaticMarkup(createElement(Component));
}

const ARTIFACT_MODULES = {
  react: asModule(React),
  "react/jsx-runtime": asModule(await import("react/jsx-runtime")),
};

test("an exported JSX page is compiled in Node into one script whose text cannot end it", () => {
  const source = `const NOTE = "<!-- note --> <script>window.injected = 1</script>";
// a comment saying </SCRIPT> and <!--
const END = \`</script>\${""} and <!--\`;
export default function Text() {
  return <p>{NOTE}|{END}|{String(/<\\/script>/i.test("</script>"))}</p>;
}
`;
  const { compiled, script } = exportedJsx("text.jsx", source, compileArtifact);
  assert.deepEqual(compiled, { ok: true, unsupported: [] });
  assert.doesNotMatch(script, /<!--|<\/?script/i);
  assert.equal(
    renderExported(script),
    "<p>&lt;!-- note --&gt; &lt;script&gt;window.injected = 1&lt;/script&gt;|&lt;/script&gt; and &lt;!--|true</p>",
  );
  // A typed page compiles as TypeScript.
  const typed = exportedJsx("typed.tsx", TYPED_TSX, compileArtifact);
  assert.deepEqual(typed.compiled, { ok: true, unsupported: [] });
  assert.match(renderExported(typed.script), /Typed list/);
  // Only `<` that would open `<!--`, `<script` or `</script` changes.
  assert.equal(
    inlineScriptCode('a < b; "</Script><!--<scripted"; x<y'),
    'a < b; "\\x3C/Script>\\x3C!--\\x3Cscripted"; x<y',
  );
});

test("an exported JSX page that cannot run carries what the runtime's card says, and no script", () => {
  const broken = exportedJsx(
    "broken.jsx",
    "export default function B() {\n  const total = 1 +;\n  return <p>{total}</p>;\n}\n",
    compileArtifact,
  );
  assert.equal(broken.script, null);
  assert.equal(broken.compiled.ok, false);
  assert.equal(broken.compiled.error.line, 2);
  const lodash = exportedJsx(
    "sorted.jsx",
    'import _ from "lodash";\nexport default function S() { return <p>{_.sum([1])}</p>; }\n',
    compileArtifact,
  );
  assert.deepEqual(lodash, {
    compiled: { ok: true, unsupported: ["lodash"] },
    script: null,
  });
  // Compiles, but does not load: as live, where running it throws.
  const twice = exportedJsx(
    "twice.jsx",
    "const a = 1;\nconst a = 2;\nexport default function A() { return <p>{a}</p>; }\n",
    compileArtifact,
  );
  assert.equal(twice.script, null);
  assert.match(twice.compiled.loadError, /already been declared/);
  // `</script` outside a string cannot be put in a page as it is.
  const outside = exportedJsx(
    "outside.jsx",
    "const n = 1 </script/.source.length;\nexport default function N() { return <p>{n}</p>; }\n",
    compileArtifact,
  );
  assert.equal(outside.script, null);
  assert.match(outside.compiled.loadError, /outside a string/);
});

test("a JSX page's document is compiled in an export and left to the runtime live", () => {
  const dir = folder("doc");
  const file = nodePath.join(dir, "hello.jsx");
  writeFileSync(file, "export default function H() { return <p>hi</p>; }\n");
  const page = { kind: "jsx", key: "hello.jsx", title: "Hello", file };
  const exported = pageDocument(page, {
    inline: true,
    rootReal: dir,
    compileArtifact,
  });
  const source = JSON.parse(
    /<script type="application\/json" id="cpc-page-source">([\s\S]*?)<\/script>/.exec(
      exported,
    )[1],
  );
  assert.deepEqual(source.compiled, { ok: true, unsupported: [] });
  assert.equal(exported.match(/<script data-cpc-artifact>/g).length, 1);
  const live = pageDocument(page, {
    runtimeSrc: (name) => `/_canvas/runtime/${name}.js`,
    compileArtifact,
  });
  assert.doesNotMatch(live, /data-cpc-artifact|"compiled"/);
  assert.match(
    live,
    /<script src="\/_canvas\/runtime\/jsx\.js" data-cpc-runtime="jsx">/,
  );
});

test("the JSX compiler's build for Node runs with no package beside it", async () => {
  // Outside the package: a bare import it still made would not resolve.
  const file = await buildCompiler({ outdir: folder("compiler") });
  const built = await import(pathToFileURL(file).href);
  const result = built.compileArtifact(
    'import { Plus } from "lucide-react";\nexport default () => <Plus />;\n',
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.imports, ["react/jsx-runtime", "lucide-react"]);
  assert.deepEqual(result.unsupported, []);
});
