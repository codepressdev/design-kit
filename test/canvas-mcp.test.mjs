/**
 * `design-kit canvas mcp` (#29095): the MCP server's protocol and tools,
 * MCP Apps (the canvas as a `ui://` resource only where the client shows
 * one), one viewer per folder shared by every session, file names that
 * never leave the folder or use a Windows device name, the watcher
 * ignoring `node_modules`, `.git` and dot-folders, and
 * `design-kit kit compose --canvas`.
 *
 * Servers get a stand-in viewer bundle and port 0; every registry is a
 * scratch folder.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  get as httpGet,
  request as httpRequest,
} from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { after, mock, test } from "node:test";

import { canvasCommand } from "../src/canvas/cli.mjs";
import { layoutPath, resolveRoots } from "../src/canvas/discover.mjs";
import {
  CANVAS_TOOLS,
  CANVAS_UI_URI,
  CanvasSession,
  UI_EXTENSION,
  UI_MIME,
  clientShowsApps,
  createMcpHandler,
} from "../src/canvas/mcp.mjs";
import { titleFileName } from "../src/canvas/pages.mjs";
import { ignoredWatchPath, reservedDeviceName } from "../src/canvas/paths.mjs";
import {
  createExclusive,
  findOrClaimViewer,
  registryFile,
  STARTING_STALE_MS,
} from "../src/canvas/registry.mjs";
import {
  ReservedNameError,
  startCanvasServer,
  uploadName,
} from "../src/canvas/server.mjs";
import { main } from "../src/cli.mjs";

const scratch = mkdtempSync(
  nodePath.join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-mcp-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
function folder(name = "f") {
  made += 1;
  const dir = nodePath.join(scratch, `${made}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function stubViewer() {
  const dir = folder("viewer");
  writeFileSync(nodePath.join(dir, "viewer.js"), "/* viewer */");
  writeFileSync(nodePath.join(dir, "viewer.css"), "/* css */");
  return dir;
}

/** A session on a fresh folder with its own registry; closed after. */
function sessionOn(dir = folder("artifacts"), registry = folder("registry")) {
  const { roots } = resolveRoots([dir]);
  const session = new CanvasSession({
    root: roots[0],
    cwd: dir,
    port: 0,
    viewerDir: stubViewer(),
    registry,
    startWaitMs: 0,
  });
  after(() => session.close());
  return { session, dir, registry };
}

const WITH_APPS = {
  extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME] } },
};

/** An initialized MCP client on `session`: `call(method, params)`. */
async function client(session, capabilities = {}) {
  const handler = createMcpHandler({ session });
  let id = 0;
  const call = async (method, params) => {
    id += 1;
    const answer = await handler.handle({ jsonrpc: "2.0", id, method, params });
    assert.equal(answer.id, id);
    if (answer.error)
      throw Object.assign(new Error(answer.error.message), answer.error);
    return answer.result;
  };
  const init = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities,
    clientInfo: { name: "test", version: "1" },
  });
  await handler.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  const tool = (name, args = {}) =>
    call("tools/call", { name, arguments: args });
  return { call, tool, init, handler };
}

const text = (result) => result.content.map((each) => each.text).join("\n");

function getJson(port, path) {
  return new Promise((resolve, reject) => {
    httpGet(
      { host: "127.0.0.1", port, path, headers: { Host: `127.0.0.1:${port}` } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          }),
        );
      },
    ).on("error", reject);
  });
}

/** Every file under `dir`, relative, with `/`. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      nodePath
        .relative(
          dir,
          nodePath.join(entry.parentPath ?? entry.path, entry.name),
        )
        .split(nodePath.sep)
        .join("/"),
    )
    .sort();
}

const portOf = (url) => Number(new URL(url).port);

// ── Names ──────────────────────────────────────────────────────────────

test("Windows device names are reserved whatever their case or extension", () => {
  for (const name of [
    "nul.html",
    "NUL",
    "con.tar.gz",
    "Aux.md",
    "prn .html",
    "com1.html",
    "LPT9.svg",
    "dir/nul.html",
    "conin$.html",
  ])
    assert.ok(reservedDeviceName(name), name);
  for (const name of [
    "null.html",
    "console.html",
    "com10.html",
    "lpt0.md",
    "x.html",
    "nul-page.html",
  ])
    assert.equal(reservedDeviceName(name), null, name);
});

test("a title becomes a file name of letters, digits and dashes", () => {
  assert.equal(titleFileName("Login · v2", ".html"), "login-v2.html");
  assert.equal(titleFileName("../../x", ".html"), "x.html");
  assert.equal(titleFileName("..\\..\\evil", ".jsx"), "evil.jsx");
  assert.equal(titleFileName("///", ".html"), "page.html");
  assert.equal(titleFileName("Café menu", ".html"), "cafe-menu.html");
  assert.throws(
    () => titleFileName("nul.html", ".html"),
    /Windows keeps for a device/,
  );
  assert.throws(
    () => titleFileName("COM3", ".html"),
    /Windows keeps for a device/,
  );
});

test("a dropped file with a device name is refused with why, not dropped silently", async () => {
  assert.throws(() => uploadName("nul.html"), ReservedNameError);
  assert.equal(uploadName("mock.html"), "mock.html");
  const dir = folder("drop");
  const { roots } = resolveRoots([dir]);
  const server = await startCanvasServer({
    roots,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir: stubViewer(),
  });
  after(() => server.close());
  const answer = await new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        path: "/_canvas/upload?name=NUL.html",
        method: "POST",
        headers: {
          Host: `127.0.0.1:${server.port}`,
          "x-canvas-token": server.writeToken,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks)),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end("<p>x</p>");
  });
  assert.equal(answer.status, 400);
  assert.match(
    answer.body.error,
    /"NUL.html" uses "nul", a name Windows keeps/,
  );
  assert.deepEqual(filesUnder(dir), []);
});

// ── Watcher ────────────────────────────────────────────────────────────

test("changes under node_modules, .git and dot-folders are ignored; a page's are not", () => {
  for (const name of [
    "node_modules/react/index.js",
    "node_modules",
    ".git/index",
    ".git",
    "sub/.cache/x.html",
    `pkg${nodePath.sep}node_modules${nodePath.sep}a.js`,
    ".DS_Store",
  ])
    assert.equal(ignoredWatchPath(name), true, name);
  for (const name of [
    "a.html",
    "screens/b.svg",
    "canvas.json",
    "node_modules_old/x.html",
    "",
  ])
    assert.equal(ignoredWatchPath(name), false, name);
});

test("an install or a git checkout in the folder reads nothing again", async () => {
  const dir = folder("watched");
  writeFileSync(nodePath.join(dir, "a.html"), "<title>A</title>");
  const { roots } = resolveRoots([dir]);
  const listeners = [];
  const fakeWatch = (_dir, _options, listener) => {
    listeners.push(listener);
    return { on() {}, close() {} };
  };
  const server = await startCanvasServer({
    roots,
    layoutFile: layoutPath(roots),
    port: 0,
    viewerDir: stubViewer(),
    debounceMs: 150,
    watch: fakeWatch,
  });
  after(() => server.close());
  let scans = 0;
  const scan = server.model.scan.bind(server.model);
  server.model.scan = () => {
    scans += 1;
    return scan();
  };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const fire = (name) =>
      listeners.forEach((listener) => listener("change", name));
    // What `pnpm install` and `git checkout` touch.
    fire(
      `node_modules${nodePath.sep}.pnpm${nodePath.sep}react${nodePath.sep}index.js`,
    );
    fire("node_modules/.modules.yaml");
    fire(".git/index");
    fire(".git/refs/heads/main");
    fire(".pnpm-store/v3/files/00/abc");
    mock.timers.tick(1_000);
    assert.equal(scans, 0);
    fire("a.html");
    mock.timers.tick(1_000);
    assert.equal(scans, 1);
  } finally {
    mock.timers.reset();
  }
});

// ── Protocol and MCP Apps ──────────────────────────────────────────────

test("a client without MCP Apps gets tools with no ui link, and answers with the address only", async () => {
  const { session } = sessionOn();
  const { call, tool, init } = await client(session);
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.ok(init.capabilities.tools);
  assert.deepEqual(init.capabilities.extensions[UI_EXTENSION].mimeTypes, [
    UI_MIME,
  ]);
  const { tools } = await call("tools/list");
  assert.deepEqual(
    tools.map((each) => each.name),
    [
      "canvas_add_page",
      "canvas_update_page",
      "canvas_list_pages",
      "canvas_remove_page",
      "canvas_show",
      "canvas_share",
    ],
  );
  for (const each of tools) assert.equal(each._meta, undefined, each.name);
  assert.deepEqual((await call("resources/list")).resources, []);

  const added = await tool("canvas_add_page", {
    title: "Login",
    html: "<!doctype html><title>Login</title><h1>Sign in</h1>",
  });
  assert.equal(added.isError, undefined);
  assert.deepEqual(
    added.content.map((each) => each.type),
    ["text"],
  );
  assert.match(
    text(added),
    /Open http:\/\/127\.0\.0\.1:\d+\/\?node=login\.html$/,
  );
  assert.match(text(added), /Started the canvas of \./);
  // Clients that show the model only the structured content see the words.
  assert.equal(added.structuredContent.message, text(added));
  const shown = await tool("canvas_show");
  assert.deepEqual(
    shown.content.map((each) => each.type),
    ["text"],
  );
  assert.match(text(shown), /has 1 page\.\nOpen http:\/\/127\.0\.0\.1:\d+$/);
});

test("a client with MCP Apps gets the canvas as a ui:// resource on add and show", async () => {
  assert.equal(clientShowsApps(WITH_APPS), true);
  assert.equal(
    clientShowsApps({
      extensions: { [UI_EXTENSION]: { mimeTypes: ["text/html"] } },
    }),
    false,
  );
  assert.equal(clientShowsApps({}), false);
  const { session } = sessionOn();
  const { call, tool } = await client(session, WITH_APPS);
  const { tools } = await call("tools/list");
  const linked = tools.filter(
    (each) => each._meta?.ui?.resourceUri === CANVAS_UI_URI,
  );
  assert.deepEqual(
    linked.map((each) => each.name),
    ["canvas_add_page", "canvas_show"],
  );
  assert.equal(linked[0]._meta["ui/resourceUri"], CANVAS_UI_URI);
  const { resources } = await call("resources/list");
  assert.deepEqual(
    resources.map((each) => [each.uri, each.mimeType]),
    [[CANVAS_UI_URI, UI_MIME]],
  );

  await tool("canvas_add_page", {
    title: "Pricing",
    html: "<!doctype html><title>Pricing</title><h1>Plans and prices</h1>",
    viewport: { width: 1280, height: 800 },
  });
  const read = await call("resources/read", { uri: CANVAS_UI_URI });
  const [content] = read.contents;
  assert.equal(content.mimeType, UI_MIME);
  assert.equal(content.uri, CANVAS_UI_URI);
  // The viewer inlined, read-only, with the page's document in it.
  assert.match(content.text, /^<!doctype html>/);
  assert.match(content.text, /"mode":"static"/);
  assert.match(content.text, /"canAdd":false/);
  assert.match(content.text, /Plans and prices/);
  assert.match(content.text, /\/\* viewer \*\//);
  // The MCP Apps handshake, before the viewer runs.
  assert.match(
    content.text,
    /ui\/initialize[\s\S]*ui\/notifications\/initialized[\s\S]*<\/head>/,
  );
  await assert.rejects(call("resources/read", { uri: "ui://other" }), {
    code: -32002,
  });
});

test("unknown methods and tools, and notifications, are answered as JSON-RPC says", async () => {
  const { session } = sessionOn();
  const { call, handler } = await client(session);
  await assert.rejects(call("prompts/get", {}), { code: -32601 });
  await assert.rejects(call("tools/call", { name: "nope" }), { code: -32602 });
  assert.equal(
    await handler.handle({ jsonrpc: "2.0", method: "notifications/cancelled" }),
    null,
  );
  assert.deepEqual(await call("ping"), {});
});

test("the tools are one list of { name, description, inputSchema, handler } a tool is added to", () => {
  for (const each of CANVAS_TOOLS) {
    assert.equal(typeof each.name, "string");
    assert.equal(typeof each.description, "string");
    assert.equal(each.inputSchema.type, "object");
    assert.equal(typeof each.handler, "function");
  }
});

// ── Pages ──────────────────────────────────────────────────────────────

test("a title like ../../x is written inside the folder", async () => {
  const parent = folder("parent");
  const dir = nodePath.join(parent, "a", "artifacts");
  mkdirSync(dir, { recursive: true });
  const { session } = sessionOn(dir);
  const { tool } = await client(session);
  for (const title of ["../../x", "..\\..\\x", "/etc/x", "a/../../../x"]) {
    const result = await tool("canvas_add_page", { title, html: "<p>x</p>" });
    assert.equal(result.isError, undefined, title);
  }
  assert.deepEqual(filesUnder(parent), [
    "a/artifacts/a-x.html",
    "a/artifacts/canvas.json",
    "a/artifacts/etc-x.html",
    "a/artifacts/x (2).html",
    "a/artifacts/x.html",
  ]);
});

test("nul.html as a title or a path is refused with why, and no page is added", async () => {
  const { session, dir } = sessionOn();
  const { tool } = await client(session);
  const outside = folder("outside");
  writeFileSync(nodePath.join(outside, "nul.html"), "<p>x</p>");
  writeFileSync(nodePath.join(dir, "con.md"), "# in the folder");
  for (const args of [
    { title: "nul.html", html: "<p>x</p>" },
    { title: "NUL", html: "<p>x</p>" },
    { title: "Aux", jsx: "export default () => null" },
    { title: "page", path: nodePath.join(outside, "nul.html") },
    { title: "page", path: nodePath.join(dir, "con.md") },
  ]) {
    const result = await tool("canvas_add_page", args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(
      text(result),
      /^Not done: .*a name Windows keeps for a device/,
    );
  }
  assert.deepEqual(filesUnder(dir), ["con.md"]);
  const listed = await tool("canvas_list_pages");
  assert.deepEqual(
    listed.structuredContent.pages.map((page) => page.key),
    ["con.md"],
  );
});

test("canvas_list_pages matches the viewer's pages, and canvas_remove_page removes one", async () => {
  const { session, dir } = sessionOn();
  writeFileSync(nodePath.join(dir, "notes.md"), "# Notes\n");
  const { tool } = await client(session);
  const login = await tool("canvas_add_page", {
    title: "Login",
    html: "<!doctype html><title>Login</title>",
    viewport: { width: 390, height: 844 },
    placement: { x: 40, y: 60 },
  });
  await tool("canvas_add_page", {
    title: "Docs",
    url: "https://example.com/docs",
  });
  const port = portOf(login.structuredContent.url);

  const listed = await tool("canvas_list_pages");
  const viewer = (await getJson(port, "/_canvas/state")).body;
  assert.deepEqual(
    listed.structuredContent.pages.map((page) => [
      page.key,
      page.title,
      page.kind,
    ]),
    viewer.pages.map((page) => [page.key, page.title, page.kind]),
  );
  const page = viewer.pages.find((each) => each.key === "login.html");
  assert.deepEqual(page.viewport, { width: 390, height: 844 });
  assert.deepEqual(page.placement, { x: 40, y: 60 });
  assert.match(text(listed), /- login\.html: "Login" \(html 390×844\)/);

  const removed = await tool("canvas_remove_page", { key: "login.html" });
  assert.equal(removed.isError, undefined);
  assert.equal(existsSync(nodePath.join(dir, "login.html")), false);
  const after = (await getJson(port, "/_canvas/state")).body;
  assert.deepEqual(after.pages.map((each) => each.key).sort(), [
    "docs.url",
    "notes.md",
  ]);
  const layout = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  );
  assert.equal(
    layout.pages.some((each) => each.key === "login.html"),
    false,
  );
  const again = await tool("canvas_remove_page", { key: "login.html" });
  assert.equal(again.isError, true);
  assert.match(text(again), /no page "login.html"/);
});

test("canvas_update_page changes a page's content, title and size, and keeps a move the viewer saved", async () => {
  const { session, dir } = sessionOn();
  const { tool } = await client(session);
  const added = await tool("canvas_add_page", {
    title: "Home",
    html: "<title>Home</title>v1",
  });
  const port = portOf(added.structuredContent.url);
  // The person drags it in the viewer meanwhile.
  session.server.model.move("home.html", { x: 500, y: 20 });
  const updated = await tool("canvas_update_page", {
    key: "home.html",
    html: "<title>Home</title>v2",
    title: "Home · v2",
    viewport: { width: 1280 },
  });
  assert.equal(updated.isError, undefined);
  assert.equal(
    readFileSync(nodePath.join(dir, "home.html"), "utf8"),
    "<title>Home</title>v2",
  );
  const page = (await getJson(port, "/_canvas/state")).body.pages[0];
  assert.equal(page.title, "Home · v2");
  assert.deepEqual(page.viewport, { width: 1280 });
  assert.deepEqual(page.placement, { x: 500, y: 20 });
  const wrongKind = await tool("canvas_update_page", {
    key: "home.html",
    url: "https://example.com",
  });
  assert.equal(wrongKind.isError, true);
  assert.match(text(wrongKind), /is a \.html file/);
  const nothing = await tool("canvas_update_page", { key: "home.html" });
  assert.match(text(nothing), /nothing to change/);
});

test("a jsx page is written as a .jsx file, which the canvas shows as a JSX page", async () => {
  const { session, dir } = sessionOn();
  const { tool } = await client(session);
  const result = await tool("canvas_add_page", {
    title: "Card",
    jsx: "export default function Card() { return <div>Card</div>; }",
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.shown, true);
  assert.doesNotMatch(text(result), /does not show/);
  assert.match(text(result), /\?node=card\.jsx/);
  assert.ok(existsSync(nodePath.join(dir, "card.jsx")));
  const listed = await tool("canvas_list_pages");
  assert.deepEqual(
    listed.structuredContent.pages.map((page) => [page.key, page.kind]),
    [["card.jsx", "jsx"]],
  );
  const layout = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  );
  assert.deepEqual(layout.pages, [{ key: "card.jsx", title: "Card" }]);
  // The page can be changed and removed by its key either way.
  assert.equal(
    (
      await tool("canvas_update_page", {
        key: "card.jsx",
        jsx: "export default () => null",
      })
    ).isError,
    undefined,
  );
  assert.equal(
    (await tool("canvas_remove_page", { key: "card.jsx" })).isError,
    undefined,
  );
  assert.equal(existsSync(nodePath.join(dir, "card.jsx")), false);
});

test("a page key behind a link that leads out of the folder cannot be updated or removed", async () => {
  const { session, dir } = sessionOn();
  const outside = folder("outside-pages");
  const target = nodePath.join(outside, "x.jsx");
  writeFileSync(target, "export default () => null;\n");
  try {
    symlinkSync(outside, nodePath.join(dir, "linked"), "dir");
  } catch {
    return; // Windows without the symlink privilege
  }
  const { tool } = await client(session);
  const updated = await tool("canvas_update_page", {
    key: "linked/x.jsx",
    jsx: "export default () => <p>replaced</p>;",
  });
  assert.equal(updated.isError, true);
  assert.match(text(updated), /no page "linked\/x\.jsx"/);
  const removed = await tool("canvas_remove_page", { key: "linked/x.jsx" });
  assert.equal(removed.isError, true);
  assert.equal(readFileSync(target, "utf8"), "export default () => null;\n");
  assert.equal(existsSync(nodePath.join(dir, "canvas.json")), false);
});

test("a page added under a hidden folder says the canvas does not show it", async () => {
  const { session, dir } = sessionOn();
  mkdirSync(nodePath.join(dir, ".drafts"));
  const file = nodePath.join(dir, ".drafts", "a.html");
  writeFileSync(file, "<p>a</p>");
  const { tool } = await client(session);
  const added = await tool("canvas_add_page", { title: "A", path: file });
  assert.equal(added.isError, undefined);
  assert.equal(added.structuredContent.shown, false);
  assert.match(text(added), /does not show \.drafts\/a\.html/);
  assert.doesNotMatch(text(added), /\?node=/);
});

test("a file given by path is copied in, or used where it is when already in the folder", async () => {
  const { session, dir } = sessionOn();
  const { tool } = await client(session);
  const outside = folder("source");
  writeFileSync(
    nodePath.join(outside, "flow.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
  );
  mkdirSync(nodePath.join(dir, "screens"));
  writeFileSync(nodePath.join(dir, "screens", "a.html"), "<title>A</title>");
  const copied = await tool("canvas_add_page", {
    title: "Flow",
    path: nodePath.join(outside, "flow.svg"),
  });
  assert.equal(copied.structuredContent.key, "flow.svg");
  const inPlace = await tool("canvas_add_page", {
    title: "Screen A",
    path: "screens/a.html",
  });
  assert.equal(inPlace.structuredContent.key, "screens/a.html");
  assert.deepEqual(filesUnder(dir), [
    "canvas.json",
    "flow.svg",
    "screens/a.html",
  ]);
  const bad = await tool("canvas_add_page", {
    title: "x",
    path: nodePath.join(outside, "missing.html"),
  });
  assert.match(text(bad), /no such file/);
  const two = await tool("canvas_add_page", {
    title: "x",
    html: "a",
    url: "https://example.com",
  });
  assert.match(
    text(two),
    /give one of html, jsx, path or url, not html and url/,
  );
});

// ── One viewer per folder ──────────────────────────────────────────────

test("two sessions on one folder share the viewer the first started", async () => {
  const dir = folder("shared");
  const registry = folder("registry");
  const first = sessionOn(dir, registry).session;
  const second = sessionOn(dir, registry).session;
  const a = await client(first);
  const b = await client(second);
  const fromA = await a.tool("canvas_add_page", {
    title: "One",
    html: "<title>One</title>",
  });
  const fromB = await b.tool("canvas_add_page", {
    title: "Two",
    html: "<title>Two</title>",
  });
  assert.equal(fromB.structuredContent.url, fromA.structuredContent.url);
  assert.ok(first.server);
  assert.equal(second.server, null);
  assert.doesNotMatch(text(fromB), /Started/);
  assert.ok(existsSync(registryFile(first.root.real, registry)));
  // When the first session ends, the next call of the second opens it again.
  await first.close();
  assert.equal(existsSync(registryFile(first.root.real, registry)), false);
  const later = await b.tool("canvas_list_pages");
  assert.ok(second.server);
  assert.match(text(later), /Open http/);
  assert.deepEqual(
    later.structuredContent.pages.map((page) => page.key).sort(),
    ["one.html", "two.html"],
  );
});

test(
  "a session uses the canvas the person started on the folder, which shows its page",
  { timeout: 5_000 },
  async () => {
    const dir = folder("person");
    const registry = folder("registry");
    let server;
    await canvasCommand([dir, "--port", "0"], {
      out: () => {},
      err: () => {},
      viewerDir: stubViewer(),
      waitForExit: false,
      registry,
      onServer: (started) => {
        server = started;
      },
    });
    after(() => server.close());
    const { session } = sessionOn(dir, registry);
    const { tool } = await client(session);
    const stream = events(server.port);
    after(() => stream.close());
    await stream.next();
    // The watcher is live once a file written now reaches the stream (a
    // watch just started can miss the first events on macOS).
    writeFileSync(nodePath.join(dir, "probe.md"), "# Probe\n");
    await stream.until((each) =>
      each.pages.some((page) => page.key === "probe.md"),
    );
    const added = await tool("canvas_add_page", {
      title: "Agent page",
      html: "<title>Agent page</title>",
    });
    assert.equal(added.structuredContent.url, server.url);
    assert.equal(session.server, null);
    // The person's canvas reads it through its watcher.
    const state = await stream.until((each) =>
      each.pages.some((page) => page.key === "agent-page.html"),
    );
    assert.equal(
      state.pages.find((page) => page.key === "agent-page.html").title,
      "Agent page",
    );
  },
);

test("a registry entry whose process is gone, or whose address is not a canvas, is taken over", async () => {
  const registry = folder("registry");
  const dir = folder("stale");
  const real = resolveRoots([dir]).roots[0].real;
  const file = registryFile(real, registry);
  writeFileSync(
    file,
    JSON.stringify({
      pid: 2 ** 22 + 7,
      state: "ready",
      port: 9,
      url: "http://127.0.0.1:9",
    }),
  );
  const found = await findOrClaimViewer(real, {
    dir: registry,
    startWaitMs: 0,
  });
  assert.ok(found.claim);
  found.claim.ready("http://127.0.0.1:1", 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, process.pid);
  found.claim.release();
  assert.equal(existsSync(file), false);
});

// ── The command ────────────────────────────────────────────────────────

test("design-kit canvas mcp speaks MCP over stdio and makes its folder", async () => {
  const cwd = folder("cwd");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = [];
  let buffer = "";
  const waiting = [];
  stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) !== -1) {
      lines.push(JSON.parse(buffer.slice(0, at)));
      buffer = buffer.slice(at + 1);
      waiting.splice(0).forEach((resolve) => resolve());
    }
  });
  const answer = async (id) => {
    for (;;) {
      const found = lines.find((line) => line.id === id);
      if (found) return found;
      await new Promise((resolve) => waiting.push(resolve));
    }
  };
  const done = canvasCommand(["mcp", "artifacts", "--port", "0"], {
    cwd,
    out: () => {},
    err: () => {},
    stdin,
    stdout,
    viewerDir: stubViewer(),
    registry: folder("registry"),
  });
  const send = (message) =>
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2099-01-01", capabilities: {} },
  });
  assert.equal((await answer(1)).result.protocolVersion, "2025-11-25");
  stdin.write("not json\n");
  send({
    id: 2,
    method: "tools/call",
    params: {
      name: "canvas_add_page",
      arguments: { title: "Hello", html: "<title>Hello</title>" },
    },
  });
  const added = await answer(2);
  assert.match(added.result.content[0].text, /Open http:\/\/127\.0\.0\.1:\d+/);
  assert.ok(lines.some((line) => line.error?.code === -32700));
  assert.ok(existsSync(nodePath.join(cwd, "artifacts", "hello.html")));
  stdin.end();
  assert.equal(await done, 0);
});

test("design-kit kit compose --canvas writes the page into the folder with the frame's viewport", async () => {
  const kit = fileURLToPath(new URL("./fixtures/kit/", import.meta.url));
  const canvas = nodePath.join(folder("compose"), "artifacts");
  const logs = mock.method(console, "log", () => {});
  const errors = mock.method(console, "error", () => {});
  try {
    const frame = "story:orchestrator-feed--long@1280";
    assert.equal(
      await main(
        ["kit", "--kit", kit, "compose", "--frame", frame, "--canvas", canvas],
        {},
      ),
      0,
    );
    assert.equal(
      await main(
        [
          "kit",
          "--kit",
          kit,
          "compose",
          "--frame",
          frame,
          "--canvas",
          canvas,
          "--out",
          nodePath.join(canvas, "flows", "feed.html"),
        ],
        {},
      ),
      0,
    );
    assert.equal(
      await main(
        [
          "kit",
          "--kit",
          kit,
          "compose",
          "--frame",
          frame,
          "--canvas",
          canvas,
          "--out",
          nodePath.join(canvas, "..", "out.html"),
        ],
        {},
      ),
      2,
    );
    assert.match(
      errors.mock.calls.at(-1).arguments[0],
      /not inside the canvas folder/,
    );
  } finally {
    logs.mock.restore();
    errors.mock.restore();
  }
  assert.deepEqual(filesUnder(canvas), [
    "canvas.json",
    "flows/feed.html",
    "story-orchestrator-feed-long-1280.html",
  ]);
  const layout = JSON.parse(
    readFileSync(nodePath.join(canvas, "canvas.json"), "utf8"),
  );
  assert.deepEqual(layout.pages, [
    {
      key: "story-orchestrator-feed-long-1280.html",
      viewport: { width: 1280, height: 800 },
    },
    { key: "flows/feed.html", viewport: { width: 1280, height: 800 } },
  ]);
  // The canvas shows it at that size.
  const { roots } = resolveRoots([canvas]);
  const { CanvasModel } = await import("../src/canvas/model.mjs");
  const model = new CanvasModel({ roots, layoutFile: layoutPath(roots) });
  model.scan();
  assert.deepEqual(model.state().pages[0].viewport, {
    width: 1280,
    height: 800,
  });
});

// ── Ownership across processes (falsification F1–F6) ───────────────────

/** A live process that is not this one: its pid owns registry entries. */
async function liveProcess() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  after(() => child.kill());
  await new Promise((resolve) => child.once("spawn", resolve));
  return child.pid;
}

function entryAt(registry, dir, entry) {
  const real = resolveRoots([dir]).roots[0].real;
  const file = registryFile(real, registry);
  mkdirSync(registry, { recursive: true });
  writeFileSync(file, JSON.stringify({ root: real, ...entry }));
  return { real, file };
}

test("a live process's entry that is still starting is never taken over", async () => {
  const registry = folder("registry");
  const pid = await liveProcess();
  const { real, file } = entryAt(registry, folder("starting"), {
    pid,
    state: "starting",
  });
  const before = readFileSync(file, "utf8");
  const found = await findOrClaimViewer(real, {
    dir: registry,
    startWaitMs: 0,
  });
  assert.deepEqual(found, { busy: true });
  assert.equal(readFileSync(file, "utf8"), before);
});

test("an entry left starting long ago is stale even when its pid now belongs to another live process", async () => {
  const registry = folder("registry");
  const pid = await liveProcess();
  const { real, file } = entryAt(registry, folder("reused"), {
    pid,
    state: "starting",
    at: Date.now() - STARTING_STALE_MS - 1000,
  });
  const found = await findOrClaimViewer(real, {
    dir: registry,
    startWaitMs: 0,
  });
  assert.ok(found.claim, "taken over");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, process.pid);
  found.claim.release();
});

test("a live process's viewer that is slow to answer is not taken over; one whose port refuses is", async () => {
  const registry = folder("registry");
  const pid = await liveProcess();
  // Accepts and never answers, as a viewer whose event loop is busy.
  const silent = createServer(() => {});
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  after(() => silent.closeAllConnections?.() ?? silent.close());
  after(() => silent.close());
  const slow = entryAt(registry, folder("slow"), {
    pid,
    state: "ready",
    port: silent.address().port,
    url: "http://127.0.0.1:1",
  });
  const before = readFileSync(slow.file, "utf8");
  assert.deepEqual(
    await findOrClaimViewer(slow.real, {
      dir: registry,
      startWaitMs: 0,
      helloTimeoutMs: 100,
    }),
    { busy: true },
  );
  assert.equal(readFileSync(slow.file, "utf8"), before);

  // A port nothing listens on: the entry outlived its viewer.
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const gone = entryAt(registry, folder("gone"), {
    pid,
    state: "ready",
    port,
    url: `http://127.0.0.1:${port}`,
  });
  const found = await findOrClaimViewer(gone.real, {
    dir: registry,
    startWaitMs: 0,
  });
  assert.ok(found.claim);
  found.claim.release();
});

test("a stale entry is not removed while another process holds the takeover lock", async () => {
  const registry = folder("registry");
  const { real, file } = entryAt(registry, folder("locked"), {
    pid: 2 ** 22 + 7,
    state: "ready",
    port: 9,
  });
  // Another process is taking it over right now.
  assert.equal(createExclusive(`${file}.lock`, "12345"), true);
  assert.equal(createExclusive(`${file}.lock`, "67890"), false);
  const before = readFileSync(file, "utf8");
  assert.deepEqual(
    await findOrClaimViewer(real, { dir: registry, startWaitMs: 0 }),
    {
      busy: true,
    },
  );
  assert.equal(readFileSync(file, "utf8"), before);
  rmSync(`${file}.lock`);
  const found = await findOrClaimViewer(real, {
    dir: registry,
    startWaitMs: 0,
  });
  assert.ok(found.claim);
  found.claim.release();
});

test("a claim records its viewer only while the entry is still its own", async () => {
  const registry = folder("registry");
  const dir = folder("owned");
  const real = resolveRoots([dir]).roots[0].real;
  const found = await findOrClaimViewer(real, {
    dir: registry,
    startWaitMs: 0,
  });
  const file = registryFile(real, registry);
  const other = JSON.stringify({
    pid: 4242,
    state: "ready",
    port: 1,
    root: real,
  });
  writeFileSync(file, other);
  assert.equal(found.claim.ready("http://127.0.0.1:2", 2), false);
  found.claim.release();
  assert.equal(readFileSync(file, "utf8"), other);
});

test("a session whose viewer cannot be recorded gives its claim up and still answers", async () => {
  let released = 0;
  const dir = folder("unrecorded");
  const { roots } = resolveRoots([dir]);
  const session = new CanvasSession({
    root: roots[0],
    cwd: dir,
    port: 0,
    viewerDir: stubViewer(),
    findViewer: async () => ({
      claim: {
        ready() {
          throw Object.assign(new Error("EPERM: operation not permitted"), {
            code: "EPERM",
          });
        },
        release() {
          released += 1;
        },
      },
    }),
  });
  after(() => session.close());
  const { tool } = await client(session);
  const added = await tool("canvas_add_page", { title: "A", html: "<p>a</p>" });
  assert.equal(added.isError, undefined);
  assert.equal(released, 1);
  assert.equal(session.claim, null);
  assert.ok(session.server);
});

test("a canvas the person starts while an agent's is open says so, and agents keep the first", async () => {
  const dir = folder("second");
  const registry = folder("registry");
  const { session } = sessionOn(dir, registry);
  const { tool } = await client(session);
  const first = (
    await tool("canvas_add_page", { title: "One", html: "<p>1</p>" })
  ).structuredContent.url;
  const lines = [];
  let server;
  await canvasCommand([dir, "--port", "0"], {
    out: (line) => lines.push(line),
    err: () => {},
    viewerDir: stubViewer(),
    waitForExit: false,
    registry,
    onServer: (started) => {
      server = started;
    },
  });
  after(() => server.close());
  assert.ok(
    lines.some((line) =>
      line.includes(`another canvas is open on this folder at ${first}`),
    ),
    lines.join("\n"),
  );
  const real = resolveRoots([dir]).roots[0].real;
  assert.equal(
    JSON.parse(readFileSync(registryFile(real, registry), "utf8")).url,
    first,
  );
  const again = await tool("canvas_list_pages");
  assert.equal(again.structuredContent.url, first);
  // Both show the folder.
  assert.deepEqual(
    (await getJson(server.port, "/_canvas/state")).body.pages.map(
      (page) => page.key,
    ),
    ["one.html"],
  );
});

test("a canvas.json write waits for another writer's lock, and keeps what that writer saved", async () => {
  const { readLayout, saveLayout } = await import("../src/canvas/layout.mjs");
  const { CanvasModel } = await import("../src/canvas/model.mjs");
  const dir = folder("two-writers");
  writeFileSync(nodePath.join(dir, "a.html"), "<p>a</p>");
  writeFileSync(nodePath.join(dir, "b.html"), "<p>b</p>");
  const layoutFile = nodePath.join(dir, "canvas.json");
  const lock = `${layoutFile}.lock`;
  // Another process (a viewer saving a drag) holds the lock mid-write.
  writeFileSync(lock, "4242");
  let waits = 0;
  let otherSaves = true;
  const { roots } = resolveRoots([dir]);
  const model = new CanvasModel({
    roots,
    layoutFile,
    lockOptions: {
      // While this writer waits, the other one finishes and lets go.
      wait: () => {
        waits += 1;
        if (waits > 1) return;
        if (!otherSaves) return rmSync(lock);
        const read = readLayout(layoutFile);
        saveLayout(
          layoutFile,
          { ...read.layout, pages: [{ key: "a.html", title: "Dragged" }] },
          read.status,
        );
        rmSync(lock);
      },
    },
  });
  model.scan();
  assert.deepEqual(
    model.updateEntries(new Map([["b.html", { title: "From the agent" }]])),
    { saved: true },
  );
  assert.ok(waits >= 1, "waited for the lock");
  const layout = JSON.parse(readFileSync(layoutFile, "utf8"));
  assert.deepEqual(
    layout.pages.map((page) => [page.key, page.title]),
    [
      ["a.html", "Dragged"],
      ["b.html", "From the agent"],
    ],
  );
  assert.equal(existsSync(lock), false);
  // A drag goes through the same lock.
  writeFileSync(lock, "4242");
  waits = 0;
  otherSaves = false;
  model.move("b.html", { x: 10, y: 20 });
  assert.ok(waits >= 1);
  assert.deepEqual(
    JSON.parse(readFileSync(layoutFile, "utf8")).pages.map(
      (page) => page.title,
    ),
    ["Dragged", "From the agent"],
  );
});

test("an old canvas.json lock is taken only from a writer that is gone, and a writer removes only its own lock", async () => {
  const { withLayoutLock } = await import("../src/canvas/layout.mjs");
  const dir = folder("lock-owner");
  const file = nodePath.join(dir, "canvas.json");
  const lock = `${file}.lock`;
  const old = new Date(Date.now() - 60_000);
  // A live writer stalled for a minute keeps its lock: the write waits it
  // out and then goes ahead without taking it.
  writeFileSync(lock, `${process.pid}:live`);
  utimesSync(lock, old, old);
  let ran = 0;
  let clock = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + clock;
  try {
    withLayoutLock(file, () => (ran += 1), {
      waitMs: 100,
      wait: (ms) => (clock += ms),
    });
  } finally {
    Date.now = realNow;
  }
  assert.equal(ran, 1);
  assert.equal(readFileSync(lock, "utf8"), `${process.pid}:live`);

  // A writer that is gone loses its old lock.
  writeFileSync(lock, "999999999:gone");
  utimesSync(lock, old, old);
  let inside = "";
  withLayoutLock(
    file,
    () => {
      inside = readFileSync(lock, "utf8");
    },
    { alive: () => false },
  );
  assert.match(inside, new RegExp(`^${process.pid}:`));
  assert.equal(existsSync(lock), false);

  // A lock replaced while its first holder wrote is left to its new holder.
  withLayoutLock(file, () => writeFileSync(lock, "4242:next"));
  assert.equal(readFileSync(lock, "utf8"), "4242:next");
});

test("kit compose --canvas takes an --out in the folder when the folder is reached through a link", async () => {
  const kit = fileURLToPath(new URL("./fixtures/kit/", import.meta.url));
  const real = folder("linked-real");
  const link = nodePath.join(folder("linked-from"), "via");
  try {
    symlinkSync(real, link, "dir");
  } catch {
    return; // Windows without the symlink privilege
  }
  mkdirSync(nodePath.join(real, "artifacts"));
  const errors = mock.method(console, "error", () => {});
  const logs = mock.method(console, "log", () => {});
  const cwd = mock.method(process, "cwd", () => real);
  try {
    // --canvas spelled through the link, --out relative to the real cwd.
    const code = await main(
      [
        "kit",
        "--kit",
        kit,
        "compose",
        "--frame",
        "story:orchestrator-feed--long@1280",
        "--canvas",
        nodePath.join(link, "artifacts"),
        "--out",
        nodePath.join("artifacts", "p.html"),
      ],
      {},
    );
    assert.equal(
      code,
      0,
      errors.mock.calls.map((c) => c.arguments[0]).join("\n"),
    );
  } finally {
    cwd.mock.restore();
    errors.mock.restore();
    logs.mock.restore();
  }
  assert.ok(existsSync(nodePath.join(real, "artifacts", "p.html")));
  assert.ok(
    logs.mock.calls.some((c) =>
      String(c.arguments[0]).startsWith("on the canvas as p.html at 1280×800"),
    ),
    logs.mock.calls.map((c) => c.arguments[0]).join("\n"),
  );
  const layout = JSON.parse(
    readFileSync(nodePath.join(real, "artifacts", "canvas.json"), "utf8"),
  );
  assert.deepEqual(
    layout.pages.map((page) => [page.key, page.viewport]),
    [["p.html", { width: 1280, height: 800 }]],
  );
});

test("kit compose --canvas refuses an --out through a link out of the folder or with a device name in its path", async () => {
  const kit = fileURLToPath(new URL("./fixtures/kit/", import.meta.url));
  const canvas = nodePath.join(folder("compose-out"), "artifacts");
  mkdirSync(canvas, { recursive: true });
  const elsewhere = folder("elsewhere");
  let linked = true;
  try {
    symlinkSync(elsewhere, nodePath.join(canvas, "linked"), "dir");
  } catch {
    linked = false; // Windows without the symlink privilege
  }
  const errors = mock.method(console, "error", () => {});
  const logs = mock.method(console, "log", () => {});
  try {
    const frame = "story:orchestrator-feed--long@1280";
    const compose = (out) =>
      main(
        [
          "kit",
          "--kit",
          kit,
          "compose",
          "--frame",
          frame,
          "--canvas",
          canvas,
          "--out",
          out,
        ],
        {},
      );
    if (linked) {
      const outside = nodePath.join(elsewhere, "new.html");
      symlinkSync(outside, nodePath.join(canvas, "dangling.html"));
      assert.equal(await compose(nodePath.join(canvas, "dangling.html")), 2);
      assert.match(errors.mock.calls.at(-1).arguments[0], /is a link/);
      assert.equal(existsSync(outside), false);
      assert.equal(await compose(nodePath.join(canvas, "linked", "p.html")), 2);
      assert.match(
        errors.mock.calls.at(-1).arguments[0],
        /not inside the canvas folder/,
      );
    }
    assert.equal(await compose(nodePath.join(canvas, "aux", "p.html")), 2);
    assert.match(
      errors.mock.calls.at(-1).arguments[0],
      /"aux".*Windows keeps for a device/,
    );
    assert.equal(await compose(nodePath.join(canvas, "COM1.html")), 2);
  } finally {
    errors.mock.restore();
    logs.mock.restore();
  }
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.equal(existsSync(nodePath.join(canvas, "aux")), false);
});

/** The state events of `/_canvas/events`, one at a time. */
function events(port) {
  const queue = [];
  const waiting = [];
  let buffer = "";
  const req = httpGet(
    {
      host: "127.0.0.1",
      port,
      path: "/_canvas/events",
      headers: { Host: `127.0.0.1:${port}` },
    },
    (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buffer += chunk;
        let at;
        while ((at = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          // Only the canvas's state; `share` events say how sharing goes.
          if (!block.split("\n").includes("event: state")) continue;
          const data = block
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (!data) continue;
          const state = JSON.parse(data.slice(6));
          const next = waiting.shift();
          if (next) next(state);
          else queue.push(state);
        }
      });
    },
  );
  req.on("error", () => {});
  return {
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve) => waiting.push(resolve)),
    async until(match) {
      for (;;) {
        const state = await this.next();
        if (match(state)) return state;
      }
    },
    close: () => req.destroy(),
  };
}
