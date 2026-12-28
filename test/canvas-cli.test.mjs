/**
 * `design-kit canvas` (#29093): which files are pages, `canvas.json`, the
 * paths the server serves (Windows paths too), the server itself (loopback
 * only, the next free port, no `..` or symlink out of a root, writes behind
 * a token, live reload over server-sent events) and `canvas build`.
 *
 * The server is given a stand-in viewer bundle (`viewerDir`), so nothing
 * here needs the browser build.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import {
  request as httpRequest,
  get as httpGet,
  createServer,
} from "node:http";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import nodePath from "node:path";
import { after, test } from "node:test";

import { canvasCommand, parseCanvasArgs } from "../src/canvas/cli.mjs";
import {
  discoverPages,
  httpUrl,
  imageSize,
  layoutPath,
  parseUrlFile,
  resolveRoots,
  svgSize,
} from "../src/canvas/discover.mjs";
import { insertAtHeadStart, pageDocument } from "../src/canvas/documents.mjs";
import {
  parseLayout,
  readLayout,
  saveLayout,
  serializeLayout,
  writeFileAtomic,
} from "../src/canvas/layout.mjs";
import { renderMarkdown } from "../src/canvas/markdown.mjs";
import { CanvasModel } from "../src/canvas/model.mjs";
import {
  displayPath,
  isInside,
  keyToUrlPath,
  resolveUnder,
  toKey,
} from "../src/canvas/paths.mjs";
import {
  freeName,
  linkFileName,
  listen,
  startCanvasServer,
  uploadName,
} from "../src/canvas/server.mjs";
import { scriptJson } from "../src/canvas/viewer-shell.mjs";

const scratch = mkdtempSync(
  nodePath.join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-cli-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
/** A fresh folder under the scratch folder. */
function folder(name = "f") {
  made += 1;
  const dir = nodePath.join(scratch, `${made}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A 1×1 PNG of `width` × `height` as its header says (the data is not read). */
function pngHeader(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** The acceptance folder: two HTML pages, an SVG, an image, Markdown and a
 *  `.url`, plus a file that is not a page. */
function sampleFolder() {
  const dir = folder("artifacts");
  mkdirSync(nodePath.join(dir, "screens"));
  writeFileSync(
    nodePath.join(dir, "plan.html"),
    '<!doctype html><html><head><title>Q4 plan</title></head><body><h1>Plan</h1><img src="screens/logo.svg"></body></html>',
  );
  writeFileSync(
    nodePath.join(dir, "screens", "desktop.htm"),
    "<html><body>Desktop</body></html>",
  );
  writeFileSync(
    nodePath.join(dir, "screens", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><title>Logo</title></svg>',
  );
  writeFileSync(nodePath.join(dir, "shot.png"), pngHeader(390, 844));
  writeFileSync(
    nodePath.join(dir, "notes.md"),
    "# Launch notes\n\nHello *there*.\n",
  );
  writeFileSync(
    nodePath.join(dir, "docs.url"),
    "[InternetShortcut]\r\nURL=https://docs.example.com/guide\r\n",
  );
  writeFileSync(nodePath.join(dir, "data.csv"), "a,b\n");
  return dir;
}

// ── Discovery ──────────────────────────────────────────────────────────

test("a folder's HTML, SVG, image, Markdown and .url files are its pages; others are skipped", () => {
  const dir = sampleFolder();
  const { roots, urls } = resolveRoots([dir]);
  const { pages, skipped } = discoverPages({
    roots,
    urls,
    layoutFile: layoutPath(roots),
  });
  assert.deepEqual(
    pages.map((page) => [page.key, page.kind, page.title]),
    [
      ["docs.url", "link", "docs"],
      ["notes.md", "markdown", "Launch notes"],
      ["plan.html", "html", "Q4 plan"],
      ["screens/desktop.htm", "html", "desktop"],
      ["screens/logo.svg", "svg", "Logo"],
      ["shot.png", "image", "shot"],
    ],
  );
  assert.deepEqual(skipped, [{ key: "data.csv", reason: "not a page type" }]);
  assert.equal(
    pages.find((page) => page.kind === "link").url,
    "https://docs.example.com/guide",
  );
  assert.deepEqual(pages.find((page) => page.kind === "image").viewport, {
    width: 390,
    height: 844,
  });
  assert.deepEqual(pages.find((page) => page.kind === "svg").viewport, {
    width: 120,
    height: 40,
  });
});

test("a composed page is found at the screen it was drawn for; a plan that shows one, and a plain page, at none (#36159)", () => {
  const dir = sampleFolder();
  const write = (name, html) => writeFileSync(nodePath.join(dir, name), html);
  write("wide.html", '<html data-kit-id="route:chat@1280"></html>');
  write("phone.html", '<html data-kit-id="route:chat@390"></html>');
  write("whole.html", '<html data-kit-viewport="1280x800"></html>');
  write(
    "figure.html",
    '<html lang="en"><body><cp-page-html data-kit-id="route:chat@1280"></cp-page-html></body></html>',
  );
  const { roots, urls } = resolveRoots([dir]);
  const { pages } = discoverPages({ roots, urls });
  const viewportOf = (key) => pages.find((page) => page.key === key).viewport;
  assert.deepEqual(viewportOf("wide.html"), { width: 1280 });
  assert.deepEqual(viewportOf("phone.html"), { width: 390 });
  assert.deepEqual(viewportOf("whole.html"), { width: 1280, height: 800 });
  assert.equal(viewportOf("figure.html") ?? null, null);
  assert.equal(viewportOf("plan.html") ?? null, null);
});

test("URLs on the command line are link pages, and do not change the files' keys", () => {
  const dir = sampleFolder();
  const { roots, urls } = resolveRoots(
    [dir, "https://example.org/a/", "not-a-url-or-path"].slice(0, 2),
  );
  const { pages } = discoverPages({ roots, urls });
  assert.ok(pages.some((page) => page.key === "plan.html"));
  const link = pages.find((page) => page.key === "https://example.org/a/");
  assert.equal(link.kind, "link");
  assert.equal(link.title, "example.org/a");
  assert.throws(
    () => resolveRoots(["./does-not-exist"], dir),
    /no such file or folder/,
  );
});

test("several roots key their pages by root name; the layout lives in the first folder", () => {
  const a = sampleFolder();
  const b = folder("more");
  writeFileSync(nodePath.join(b, "extra.html"), "<p>x</p>");
  const { roots } = resolveRoots([a, b]);
  const { pages } = discoverPages({ roots });
  assert.ok(
    pages.some((page) => page.key === `${nodePath.basename(a)}/plan.html`),
  );
  assert.ok(
    pages.some((page) => page.key === `${nodePath.basename(b)}/extra.html`),
  );
  assert.equal(layoutPath(roots), nodePath.join(a, "canvas.json"));
});

test("canvas.json, hidden files, node_modules and an exported canvas are not pages", () => {
  const dir = folder();
  writeFileSync(nodePath.join(dir, "canvas.json"), "{}");
  writeFileSync(nodePath.join(dir, ".secret.html"), "x");
  mkdirSync(nodePath.join(dir, "node_modules"));
  writeFileSync(nodePath.join(dir, "node_modules", "x.html"), "x");
  writeFileSync(
    nodePath.join(dir, "export.html"),
    '<head><meta name="design-kit-canvas-export" content="1"></head>',
  );
  writeFileSync(nodePath.join(dir, "page.html"), "<p>x</p>");
  const { roots } = resolveRoots([dir]);
  const { pages, skipped } = discoverPages({
    roots,
    layoutFile: layoutPath(roots),
  });
  assert.deepEqual(
    pages.map((page) => page.key),
    ["page.html"],
  );
  assert.deepEqual(skipped, [
    { key: "export.html", reason: "an exported canvas" },
  ]);
});

test("image sizes are read from PNG, GIF, JPEG and WebP headers", () => {
  assert.deepEqual(imageSize(pngHeader(640, 480)), { width: 640, height: 480 });
  const gif = Buffer.alloc(10);
  gif.write("GIF89a", 0, "latin1");
  gif.writeUInt16LE(32, 6);
  gif.writeUInt16LE(16, 8);
  assert.deepEqual(imageSize(gif), { width: 32, height: 16 });
  // SOI, an APP0 of 16 bytes, then SOF0 with height 100 and width 200.
  const jpeg = Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x10,
    ...Array(14).fill(0),
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    0x00,
    0x64,
    0x00,
    0xc8,
    0x03,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  assert.deepEqual(imageSize(jpeg), { width: 200, height: 100 });
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "latin1");
  webp.write("WEBP", 8, "latin1");
  webp.write("VP8X", 12, "latin1");
  webp.writeUIntLE(799, 24, 3);
  webp.writeUIntLE(599, 27, 3);
  assert.deepEqual(imageSize(webp), { width: 800, height: 600 });
  assert.equal(imageSize(Buffer.from("not an image")), null);
});

test("an SVG's size comes from width and height, else its viewBox", () => {
  assert.deepEqual(svgSize('<svg width="300px" height="150">'), {
    width: 300,
    height: 150,
  });
  assert.deepEqual(svgSize('<svg viewBox="0 0 800 400">'), {
    width: 800,
    height: 400,
  });
  assert.deepEqual(svgSize('<svg width="400" viewBox="0 0 800 400">'), {
    width: 400,
    height: 200,
  });
  assert.equal(svgSize('<svg width="100%">'), null);
});

test(".url files: an Internet Shortcut or a bare URL, http(s) only", () => {
  assert.equal(
    parseUrlFile("[InternetShortcut]\r\nURL=https://a.example/x\r\n"),
    "https://a.example/x",
  );
  assert.equal(parseUrlFile("\nhttps://b.example\n"), "https://b.example/");
  assert.equal(parseUrlFile("URL=javascript:alert(1)"), null);
  assert.equal(parseUrlFile("file:///etc/hosts"), null);
  assert.equal(httpUrl("ftp://x"), null);
});

// ── canvas.json ────────────────────────────────────────────────────────

test("canvas.json: a valid layout is read, bad entries dropped", () => {
  const read = parseLayout(
    JSON.stringify({
      version: 1,
      title: " Launch ",
      pages: [
        {
          key: "a.html",
          placement: { x: 10.4, y: 20 },
          viewport: { width: 390, height: 844 },
          title: "A",
        },
        { key: "a.html", placement: { x: 0, y: 0 } },
        { key: "b.html", placement: { x: "1", y: 2 }, viewport: { width: -1 } },
        { nokey: true },
      ],
    }),
  );
  assert.equal(read.status, "ok");
  assert.deepEqual(read.layout, {
    version: 1,
    title: "Launch",
    pages: [
      {
        key: "a.html",
        title: "A",
        viewport: { width: 390, height: 844 },
        placement: { x: 10, y: 20 },
      },
      { key: "b.html" },
    ],
  });
});

test("a corrupt or unknown-version canvas.json gives an automatic layout and a warning (no crash)", () => {
  for (const [text, status] of [
    ["{not json", "corrupt"],
    ["[]", "corrupt"],
    ['{"version":1}', "corrupt"],
    ['{"version":2,"pages":[]}', "unsupported"],
  ]) {
    const read = parseLayout(text);
    assert.equal(read.status, status, text);
    assert.deepEqual(read.layout.pages, []);
    assert.match(read.warning, /laid out automatically/);
    // A corrupt file says the first move replaces it and keeps it as .bak;
    // a newer version says it is never written.
    if (status === "corrupt")
      assert.match(read.warning, /first move replaces it.*canvas\.json\.bak/);
    else assert.match(read.warning, /moves are not saved/);
  }
});

test("saving keeps a corrupt canvas.json as .bak, and never overwrites a newer version", () => {
  const dir = folder();
  const file = nodePath.join(dir, "canvas.json");
  writeFileSync(file, "{oops");
  assert.equal(
    saveLayout(
      file,
      { version: 1, pages: [{ key: "a", placement: { x: 1, y: 2 } }] },
      "corrupt",
    ),
    true,
  );
  assert.equal(readFileSync(`${file}.bak`, "utf8"), "{oops");
  assert.equal(readLayout(file).status, "ok");
  writeFileSync(file, '{"version":9,"pages":[]}');
  assert.equal(
    saveLayout(file, { version: 1, pages: [] }, "unsupported"),
    false,
  );
  assert.equal(readFileSync(file, "utf8"), '{"version":9,"pages":[]}');
});

test("the atomic write retries a rename Windows refuses for a moment", () => {
  const dir = folder();
  const file = nodePath.join(dir, "canvas.json");
  writeFileAtomic(file, "one", { wait: () => {} });
  assert.equal(readFileSync(file, "utf8"), "one");
  // A rename onto a folder fails for good (EISDIR/EPERM/ENOTEMPTY): the
  // temporary file is removed and the error raised.
  const blocked = nodePath.join(dir, "blocked");
  mkdirSync(nodePath.join(blocked, "inner"), { recursive: true });
  assert.throws(() =>
    writeFileAtomic(blocked, "two", { attempts: 2, wait: () => {} }),
  );
  assert.deepEqual(readFileSync(file, "utf8"), "one");
  // EPERM twice (another process has the file open), then the rename goes
  // through: the write is tried again, not given up.
  let refused = 0;
  const waits = [];
  writeFileAtomic(file, "three", {
    wait: (ms) => waits.push(ms),
    rename: (from, to) => {
      if (refused < 2) {
        refused += 1;
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      }
      renameSync(from, to);
    },
  });
  assert.equal(readFileSync(file, "utf8"), "three");
  assert.deepEqual(waits, [20, 40]);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".tmp")),
    [],
  );
  assert.equal(
    serializeLayout({ version: 1, pages: [{ key: "k" }] }),
    '{\n  "version": 1,\n  "pages": [\n    {\n      "key": "k"\n    }\n  ]\n}\n',
  );
});

test("a moved page keeps its place across a restart, an edit, and a delete-and-recreate", () => {
  const dir = sampleFolder();
  const { roots } = resolveRoots([dir]);
  const layoutFile = layoutPath(roots);
  const first = new CanvasModel({ roots, layoutFile });
  first.scan();
  const before = first.state().pages.map((page) => page.key);
  assert.deepEqual(
    first.move("plan.html", { x: 900, y: 40 }, [
      { id: "notes.md", placement: { x: 10, y: 700 } },
    ]),
    { saved: true },
  );
  const saved = JSON.parse(readFileSync(layoutFile, "utf8"));
  assert.equal(saved.version, 1);
  // Every page is written, in canvas order, so the order holds.
  assert.deepEqual(
    saved.pages.map((page) => page.key),
    before,
  );

  const restarted = new CanvasModel({ roots, layoutFile });
  restarted.scan();
  const placement = (model, key) =>
    model.state().pages.find((page) => page.key === key)?.placement;
  assert.deepEqual(placement(restarted, "plan.html"), { x: 900, y: 40 });
  assert.deepEqual(placement(restarted, "notes.md"), { x: 10, y: 700 });

  writeFileSync(
    nodePath.join(dir, "plan.html"),
    "<title>Q4 plan v2</title><p>edited and longer</p>",
  );
  assert.equal(restarted.scan(), true);
  const edited = restarted
    .state()
    .pages.find((page) => page.key === "plan.html");
  assert.equal(edited.version, 2);
  assert.deepEqual(edited.placement, { x: 900, y: 40 });

  unlinkSync(nodePath.join(dir, "plan.html"));
  restarted.scan();
  assert.equal(placement(restarted, "plan.html"), undefined);
  writeFileSync(nodePath.join(dir, "plan.html"), "<title>back</title>");
  restarted.scan();
  const back = restarted.state().pages.find((page) => page.key === "plan.html");
  assert.deepEqual(back.placement, { x: 900, y: 40 });
  assert.ok(back.version > edited.version);
});

test("with an unknown-version canvas.json, moves are kept in memory and say so", () => {
  const dir = sampleFolder();
  const { roots } = resolveRoots([dir]);
  const layoutFile = layoutPath(roots);
  writeFileSync(layoutFile, '{"version":2,"pages":[]}');
  const model = new CanvasModel({ roots, layoutFile });
  model.scan();
  assert.equal(model.state().warnings.length, 1);
  assert.deepEqual(model.move("plan.html", { x: 5, y: 6 }), {
    saved: false,
    heldFor: "unsupported",
  });
  assert.deepEqual(
    model.state().pages.find((page) => page.key === "plan.html").placement,
    { x: 5, y: 6 },
  );
  assert.equal(readFileSync(layoutFile, "utf8"), '{"version":2,"pages":[]}');

  // Repaired to a version-1 file: the file is what the canvas shows, and
  // moves are saved again; nothing held from before overrides them.
  writeFileSync(
    layoutFile,
    '{"version":1,"pages":[{"key":"plan.html","placement":{"x":500,"y":500}}]}',
  );
  model.scan();
  assert.equal(model.unsaved.size, 0);
  const placement = () =>
    model.state().pages.find((page) => page.key === "plan.html").placement;
  assert.deepEqual(placement(), { x: 500, y: 500 });
  assert.deepEqual(model.move("plan.html", { x: 7, y: 8 }), { saved: true });
  assert.deepEqual(placement(), { x: 7, y: 8 });
  const fresh = new CanvasModel({ roots, layoutFile });
  fresh.scan();
  assert.deepEqual(
    fresh.state().pages.find((page) => page.key === "plan.html").placement,
    { x: 7, y: 8 },
  );

  // Moved while unsupported, then the file deleted before a scan: the move
  // reads the file again, saves, and drops what it held.
  writeFileSync(layoutFile, '{"version":2,"pages":[]}');
  model.scan();
  model.move("notes.md", { x: 1, y: 2 });
  assert.equal(model.unsaved.size, 1);
  unlinkSync(layoutFile);
  assert.deepEqual(model.move("plan.html", { x: 3, y: 4 }), { saved: true });
  assert.equal(model.unsaved.size, 0);
  assert.deepEqual(placement(), { x: 3, y: 4 });
});

test("a canvas.json that cannot be read (a folder) gives an automatic layout and a warning; moves stay in memory", () => {
  const dir = sampleFolder();
  const { roots } = resolveRoots([dir]);
  const layoutFile = layoutPath(roots);
  mkdirSync(layoutFile);
  const model = new CanvasModel({ roots, layoutFile });
  model.scan();
  assert.match(
    model.state().warnings[0],
    /canvas\.json cannot be read .*moves are saved once it can be read/,
  );
  assert.deepEqual(model.move("plan.html", { x: 5, y: 6 }), {
    saved: false,
    heldFor: "unreadable",
  });
  assert.deepEqual(
    model.state().pages.find((page) => page.key === "plan.html").placement,
    { x: 5, y: 6 },
  );
  assert.ok(statSync(layoutFile).isDirectory());
});

test("a move made while canvas.json cannot be read for a moment is written once it can (forced with file modes)", (t) => {
  const dir = sampleFolder();
  const { roots } = resolveRoots([dir]);
  const layoutFile = layoutPath(roots);
  const seeded =
    '{"version":1,"pages":[{"key":"notes.md","placement":{"x":9,"y":9}}]}';
  const saved = () => JSON.parse(readFileSync(layoutFile, "utf8"));
  const at = (key) => saved().pages.find((page) => page.key === key)?.placement;
  const lock = () => chmodSync(layoutFile, 0o000);
  const unlock = () => chmodSync(layoutFile, 0o644);
  writeFileSync(layoutFile, seeded);
  lock();
  let readable = false;
  try {
    readFileSync(layoutFile);
    readable = true; // Windows, or running as root: modes do not lock it
  } catch {
    // locked, as wanted
  }
  if (readable) {
    unlock();
    t.skip("file modes do not stop reads here");
    return;
  }
  try {
    // Unlocked, then a scan: the held move is written.
    const model = new CanvasModel({ roots, layoutFile });
    model.scan();
    assert.deepEqual(model.move("plan.html", { x: 5, y: 6 }), {
      saved: false,
      heldFor: "unreadable",
    });
    unlock();
    model.scan();
    assert.equal(model.unsaved.size, 0);
    assert.deepEqual(at("plan.html"), { x: 5, y: 6 });
    assert.deepEqual(at("notes.md"), { x: 9, y: 9 });

    // Unlocked, then another move before any scan: both are written.
    lock();
    model.scan();
    model.move("plan.html", { x: 70, y: 80 });
    unlock();
    assert.deepEqual(model.move("notes.md", { x: 1, y: 2 }), { saved: true });
    assert.equal(model.unsaved.size, 0);
    assert.deepEqual(at("plan.html"), { x: 70, y: 80 });
    assert.deepEqual(at("notes.md"), { x: 1, y: 2 });
  } finally {
    unlock();
  }
});

test("two canvases on one folder: a move keeps the other's saved move (stale read, forced)", () => {
  const dir = sampleFolder();
  const { roots } = resolveRoots([dir]);
  const layoutFile = layoutPath(roots);
  const a = new CanvasModel({ roots, layoutFile });
  const b = new CanvasModel({ roots, layoutFile });
  a.scan();
  b.scan();
  // B saves a move; A has not scanned since, so its last read is stale.
  b.move("plan.html", { x: 111, y: 222 });
  a.move("notes.md", { x: 333, y: 444 });
  const saved = JSON.parse(readFileSync(layoutFile, "utf8"));
  const at = (key) => saved.pages.find((page) => page.key === key)?.placement;
  assert.deepEqual(at("plan.html"), { x: 111, y: 222 });
  assert.deepEqual(at("notes.md"), { x: 333, y: 444 });
});

// ── Paths (Windows too) ────────────────────────────────────────────────

test("request paths stay inside their root, on POSIX and Windows paths", () => {
  const posix = nodePath.posix;
  assert.equal(
    resolveUnder("/srv/root", "a/b%20c.html", posix),
    "/srv/root/a/b c.html",
  );
  for (const bad of [
    "../etc/hosts",
    "a/../../x",
    "%2e%2e/x",
    "a%2F..%2F..%2Fx",
    "a%5C..%5Cx",
    "",
    "a//b",
    "./a",
    "a/%00",
    "%E0%A4%A",
  ])
    assert.equal(resolveUnder("/srv/root", bad, posix), null, bad);

  const win = nodePath.win32;
  assert.equal(
    resolveUnder("C:\\work\\root", "screens/a.html", win),
    "C:\\work\\root\\screens\\a.html",
  );
  for (const bad of [
    "..%5C..%5CWindows%5Cwin.ini",
    "C%3A%5CWindows",
    "a%3Astream",
    "..\\x",
    "%2e%2e/win.ini",
    "a/..",
    "D:/x",
  ])
    assert.equal(resolveUnder("C:\\work\\root", bad, win), null, bad);

  assert.equal(isInside("C:\\work\\root", "C:\\work\\root\\a", win), true);
  assert.equal(isInside("C:\\work\\root", "C:\\work\\rootless", win), false);
  assert.equal(isInside("C:\\work\\root", "D:\\work\\root\\a", win), false);
  assert.equal(isInside("C:\\work\\root", "C:\\work", win), false);
  assert.equal(toKey("screens\\phone\\a.html", win), "screens/phone/a.html");
  assert.equal(
    displayPath("C:\\work\\root\\artifacts", "C:\\work\\root", win),
    "./artifacts",
  );
  assert.equal(displayPath("D:\\other", "C:\\work\\root", win), "D:/other");
  assert.equal(keyToUrlPath("a b/c#d.html"), "a%20b/c%23d.html");
});

test("drop file names are kept to a page type and a plain base name", () => {
  assert.equal(uploadName("mock.html"), "mock.html");
  assert.equal(uploadName("..\\..\\evil.html"), "evil.html");
  assert.equal(uploadName("../../evil.svg"), "evil.svg");
  assert.equal(uploadName("a:b*c?.md"), "a-b-c-.md");
  assert.equal(uploadName(".bashrc"), null);
  assert.equal(uploadName("run.sh"), null);
  assert.equal(uploadName("canvas.json"), null);
  assert.equal(
    linkFileName("https://docs.example.com/guide/start/"),
    "docs.example.com-guide-start.url",
  );
  const dir = folder();
  writeFileSync(nodePath.join(dir, "a.html"), "");
  assert.equal(freeName(dir, "a.html"), nodePath.join(dir, "a (2).html"));
});

// ── Documents ──────────────────────────────────────────────────────────

test("Markdown is rendered with raw HTML and script links neutralised", () => {
  const html = renderMarkdown(
    "# T\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [y](https://e.com) `<b>`\n\n- a\n- [x] b\n",
  );
  assert.match(html, /<h1>T<\/h1>/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /href="#"/);
  assert.match(html, /href="https:\/\/e.com"/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
  assert.match(html, /<li><input type="checkbox" disabled checked> b<\/li>/);
});

test("a page's document gets a <base> live and its files inlined in an export", () => {
  assert.equal(
    insertAtHeadStart("<html><head><title>x</title></head></html>", "<base>"),
    "<html><head><base><title>x</title></head></html>",
  );
  assert.equal(
    insertAtHeadStart("<!DOCTYPE html><p>x</p>", "<base>"),
    "<!DOCTYPE html><base><p>x</p>",
  );
  const dir = sampleFolder();
  writeFileSync(
    nodePath.join(dir, "style.css"),
    "body{background:url(screens/logo.svg)}",
  );
  writeFileSync(
    nodePath.join(dir, "styled.html"),
    '<html><head><link rel="stylesheet" href="style.css"></head><body><img src="screens/logo.svg"><img src="../outside.png"><img src="https://x.example/a.png"></body></html>',
  );
  writeFileSync(nodePath.join(scratch, "outside.png"), pngHeader(1, 1));
  const { roots } = resolveRoots([dir]);
  const page = discoverPages({ roots }).pages.find(
    (each) => each.key === "styled.html",
  );
  const live = pageDocument(page, { baseHref: "/f/t/0/" });
  assert.match(live, /^<html><head><base href="\/f\/t\/0\/">/);
  const inlined = pageDocument(page, { inline: true, rootReal: roots[0].real });
  assert.match(
    inlined,
    /<style>body\{background:url\("data:image\/svg\+xml;base64,/,
  );
  assert.match(inlined, /<img src="data:image\/svg\+xml;base64,/);
  // Outside the root, or remote: left as it is.
  assert.match(inlined, /<img src="\.\.\/outside\.png">/);
  assert.match(inlined, /<img src="https:\/\/x\.example\/a\.png">/);
  assert.equal(
    scriptJson({ a: "</script><!--\u2028" }),
    '{"a":"\\u003c/script>\\u003c!--\\u2028"}',
  );
});

// ── The server ─────────────────────────────────────────────────────────

/** URL pages' framing, answered without the network. */
const offline = async () => ({ frame: "unknown" });

/** A stand-in viewer bundle. */
function stubViewer() {
  const dir = folder("viewer");
  writeFileSync(nodePath.join(dir, "viewer.js"), "/* viewer */");
  writeFileSync(nodePath.join(dir, "viewer.css"), "/* css */");
  return dir;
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
    frameCheck: offline,
    ...options,
  });
  after(() => server.close());
  return server;
}

/** A raw request, path as written (no URL normalising), on 127.0.0.1. */
function raw(
  port,
  path,
  { method = "GET", host = `127.0.0.1:${port}`, headers = {}, body } = {},
) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { Host: host, ...headers },
      },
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
    req.end(body);
  });
}

/** The bytes a socket gets for a request line sent exactly as given. */
function rawLine(port, line) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () =>
      socket.end(
        `${line}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
      ),
    );
    let text = "";
    socket.on("data", (chunk) => (text += chunk));
    socket.on("end", () => resolve(text));
    socket.on("error", reject);
  });
}

test("the server serves the viewer, the state and each page's sandboxed document", async () => {
  const dir = sampleFolder();
  const server = await startOn(dir);
  const index = await raw(server.port, "/");
  assert.equal(index.status, 200);
  assert.match(index.body, /id="cpc-viewer-config"/);
  assert.equal(index.headers["x-frame-options"], "DENY");
  const state = JSON.parse((await raw(server.port, "/_canvas/state")).body);
  assert.equal(state.pages.length, 6);
  const doc = await raw(
    server.port,
    `/_canvas/doc?key=${encodeURIComponent("screens/desktop.htm")}`,
  );
  assert.equal(doc.status, 200);
  assert.equal(doc.headers["content-security-policy"], "sandbox allow-scripts");
  assert.match(
    doc.body,
    new RegExp(`<base href="/f/${server.fileToken}/0/screens/">`),
  );
  const file = await raw(
    server.port,
    `/f/${server.fileToken}/0/screens/logo.svg`,
  );
  assert.equal(file.status, 200);
  assert.equal(file.headers["content-type"], "image/svg+xml");
  assert.equal(
    file.headers["content-security-policy"],
    "sandbox allow-scripts",
  );
});

test("nothing outside a root is served: .., encoded .., a wrong token, a symlink out (negative)", async (t) => {
  const dir = sampleFolder();
  const secret = nodePath.join(scratch, "secret.html");
  writeFileSync(secret, "secret");
  let linked = true;
  try {
    symlinkSync(secret, nodePath.join(dir, "escape.html"));
  } catch {
    linked = false; // Windows without the symlink privilege
  }
  const server = await startOn(dir);
  const token = server.fileToken;
  for (const line of [
    "GET /../etc/hosts HTTP/1.1",
    `GET /f/${token}/0/../../etc/hosts HTTP/1.1`,
    `GET /f/${token}/0/..%2F..%2F${encodeURIComponent(nodePath.basename(secret))} HTTP/1.1`,
    `GET /f/${token}/0/%2e%2e/secret.html HTTP/1.1`,
    `GET /f/${token}/0/..%5Csecret.html HTTP/1.1`,
    `GET /f/${token}/9/plan.html HTTP/1.1`,
    "GET /f/wrong/0/plan.html HTTP/1.1",
    `GET /f/${token}/0/C:%5CWindows%5Cwin.ini HTTP/1.1`,
  ])
    assert.match(await rawLine(server.port, line), /^HTTP\/1\.1 404 /, line);
  if (linked) {
    assert.equal(
      (await raw(server.port, `/f/${token}/0/escape.html`)).status,
      404,
    );
    assert.equal(
      (await raw(server.port, `/_canvas/doc?key=escape.html`)).status,
      404,
    );
  } else
    t.diagnostic(
      "symlinks unavailable here; the symlink case ran nowhere in this run",
    );
  assert.equal(
    (await raw(server.port, "/_canvas/doc?key=..%2F..%2Fsecret.html")).status,
    404,
  );
  assert.equal((await raw(server.port, "/anything-else")).status, 404);
});

test("a file that cannot be opened is a 404, and the server keeps running", async (t) => {
  const dir = sampleFolder();
  const locked = nodePath.join(dir, "locked.png");
  writeFileSync(locked, pngHeader(4, 4));
  chmodSync(locked, 0o000);
  let readable = false;
  try {
    readFileSync(locked);
    readable = true; // Windows, or running as root: modes do not lock it
  } catch {
    // locked, as wanted
  }
  if (readable) {
    t.skip("file modes do not stop reads here");
    return;
  }
  const server = await startOn(dir);
  try {
    assert.equal(
      (await raw(server.port, `/f/${server.fileToken}/0/locked.png`)).status,
      404,
    );
    assert.equal((await raw(server.port, "/_canvas/state")).status, 200);
  } finally {
    chmodSync(locked, 0o644);
  }
});

test("the server listens on 127.0.0.1 only, and answers only to its own host name", async () => {
  const server = await startOn(sampleFolder());
  assert.equal(server.server.address().address, "127.0.0.1");
  // A rebound DNS name reaching the same socket is refused.
  assert.equal(
    (
      await raw(server.port, "/_canvas/state", {
        host: `evil.example:${server.port}`,
      })
    ).status,
    421,
  );
  assert.equal(
    (
      await raw(server.port, "/_canvas/state", {
        host: `localhost:${server.port}`,
      })
    ).status,
    200,
  );
  // Not reachable on this machine's LAN addresses.
  const lan = Object.values(networkInterfaces())
    .flat()
    .filter((each) => each && !each.internal && each.family === "IPv4")
    .map((each) => each.address);
  for (const address of lan)
    await assert.rejects(
      new Promise((resolve, reject) => {
        const socket = connect(server.port, address, () => {
          socket.destroy();
          resolve();
        });
        socket.on("error", reject);
      }),
      /ECONNREFUSED|EADDRNOTAVAIL|ENETUNREACH|EHOSTUNREACH/,
      address,
    );
});

test("port taken → the next free port, which the CLI prints", async () => {
  const blocker = createServer();
  const taken = await listen(blocker, { port: 0 });
  after(() => blocker.close());
  const lines = [];
  let started;
  await canvasCommand([sampleFolder(), "--port", String(taken)], {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    viewerDir: stubViewer(),
    frameCheck: offline,
    waitForExit: false,
    onServer: (server) => (started = server),
  });
  after(() => started.close());
  assert.ok(started.port > taken, `${started.port} after ${taken}`);
  assert.ok(
    lines.includes(
      `  http://127.0.0.1:${started.port}  (port ${taken} was taken)`,
    ),
    lines.join("\n"),
  );
  assert.ok(lines.some((line) => /6 pages from/.test(line)));
  assert.ok(
    lines.some((line) =>
      /skipped 1 file: data\.csv \(not a page type\)/.test(line),
    ),
  );
});

test("writes need the viewer's token; a move is saved to canvas.json", async () => {
  const dir = sampleFolder();
  const server = await startOn(dir);
  const move = JSON.stringify({
    key: "plan.html",
    placement: { x: 400, y: 80 },
    carried: [],
  });
  assert.equal(
    (
      await raw(server.port, "/_canvas/move", {
        method: "POST",
        body: move,
        headers: { "Content-Type": "application/json" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await raw(server.port, "/_canvas/move", {
        method: "POST",
        body: move,
        headers: { "X-Canvas-Token": "nope" },
      })
    ).status,
    403,
  );
  const ok = await raw(server.port, "/_canvas/move", {
    method: "POST",
    body: move,
    headers: {
      "X-Canvas-Token": server.writeToken,
      "Content-Type": "application/json",
    },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { saved: true });
  const saved = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  );
  assert.deepEqual(
    saved.pages.find((page) => page.key === "plan.html").placement,
    { x: 400, y: 80 },
  );
});

test("a dropped file or a pasted URL is written into the root", async () => {
  const dir = sampleFolder();
  const server = await startOn(dir);
  const auth = { "X-Canvas-Token": server.writeToken };
  const up = await raw(
    server.port,
    `/_canvas/upload?name=${encodeURIComponent("../new mock.html")}`,
    { method: "POST", body: "<p>new</p>", headers: auth },
  );
  assert.equal(up.status, 200);
  assert.equal(
    readFileSync(nodePath.join(dir, "new mock.html"), "utf8"),
    "<p>new</p>",
  );
  assert.equal(
    (
      await raw(server.port, "/_canvas/upload?name=run.sh", {
        method: "POST",
        body: "x",
        headers: auth,
      })
    ).status,
    400,
  );
  const link = await raw(server.port, "/_canvas/link", {
    method: "POST",
    body: JSON.stringify({ url: "https://example.com/a" }),
    headers: auth,
  });
  assert.deepEqual(JSON.parse(link.body), { name: "example.com-a.url" });
  assert.equal(
    (
      await raw(server.port, "/_canvas/link", {
        method: "POST",
        body: JSON.stringify({ url: "javascript:x" }),
        headers: auth,
      })
    ).status,
    400,
  );
  assert.ok(
    server.model.state().pages.some((page) => page.key === "new mock.html"),
  );
  assert.ok(
    server.model.state().pages.some((page) => page.key === "example.com-a.url"),
  );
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
          const lines = block.split("\n");
          // Only the canvas's state; `share` events say how sharing goes.
          if (!lines.includes("event: state")) continue;
          const data = lines.find((line) => line.startsWith("data: "));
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
    /** The first state `match` accepts. */
    async until(match) {
      for (;;) {
        const state = await this.next();
        if (match(state)) return state;
      }
    },
    close: () => req.destroy(),
  };
}

test(
  "an edit, a delete and a re-create reach the viewer over server-sent events, keeping the placement",
  { timeout: 5_000 },
  async () => {
    const dir = sampleFolder();
    const server = await startOn(dir);
    server.model.move("notes.md", { x: 1200, y: 30 });
    const stream = events(server.port);
    after(() => stream.close());
    const first = await stream.next();
    const version = first.pages.find((page) => page.key === "notes.md").version;

    writeFileSync(
      nodePath.join(dir, "notes.md"),
      "# Launch notes\n\nEdited, and longer than before.\n",
    );
    const edited = await stream.until(
      (state) =>
        state.pages.find((page) => page.key === "notes.md")?.version > version,
    );
    assert.deepEqual(
      edited.pages.find((page) => page.key === "notes.md").placement,
      { x: 1200, y: 30 },
    );

    unlinkSync(nodePath.join(dir, "notes.md"));
    await stream.until(
      (state) => !state.pages.some((page) => page.key === "notes.md"),
    );

    writeFileSync(nodePath.join(dir, "notes.md"), "# Back\n");
    const back = await stream.until((state) =>
      state.pages.some((page) => page.key === "notes.md"),
    );
    assert.deepEqual(
      back.pages.find((page) => page.key === "notes.md").placement,
      { x: 1200, y: 30 },
    );
  },
);

test("a corrupt canvas.json starts the server with a warning, and the first move repairs it", async () => {
  const dir = sampleFolder();
  writeFileSync(nodePath.join(dir, "canvas.json"), "{ not json");
  const server = await startOn(dir);
  const state = server.model.state();
  assert.equal(state.pages.length, 6);
  assert.match(state.warnings[0], /not valid JSON/);
  assert.ok(state.pages.every((page) => page.placement === null));
  server.model.move("plan.html", { x: 1, y: 2 });
  assert.ok(existsSync(nodePath.join(dir, "canvas.json.bak")));
  assert.deepEqual(server.model.state().warnings, []);
});

// ── The CLI and the export ─────────────────────────────────────────────

test("canvas build writes one file with every page inlined", async () => {
  const dir = sampleFolder();
  const out = nodePath.join(folder("out"), "canvas.html");
  const lines = [];
  const code = await canvasCommand(["build", dir, "--out", out], {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    viewerDir: stubViewer(),
    frameCheck: offline,
  });
  assert.equal(code, 0);
  assert.match(lines[0], /: 6 pages$/);
  const html = readFileSync(out, "utf8");
  assert.match(html, /<meta name="design-kit-canvas-export" content="1">/);
  assert.match(html, /\/\* viewer \*\//);
  const config = JSON.parse(
    /<script type="application\/json" id="cpc-viewer-config">(.*?)<\/script>/s.exec(
      html,
    )[1],
  );
  assert.equal(config.mode, "static");
  assert.equal(config.state.pages.length, 6);
  assert.deepEqual(Object.keys(config.docs).sort(), [
    "notes.md",
    "plan.html",
    "screens/desktop.htm",
    "screens/logo.svg",
    "shot.png",
  ]);
  assert.match(config.docs["shot.png"], /data:image\/png;base64,/);
  assert.match(
    config.docs["plan.html"],
    /<img src="data:image\/svg\+xml;base64,/,
  );
  assert.doesNotMatch(html, /\/f\/[0-9a-f]{24}\//);
  // Building into the folder again does not make the export a page.
  const inside = nodePath.join(dir, "export.html");
  await canvasCommand(["build", dir, "--out", inside], {
    out: () => {},
    err: () => {},
    viewerDir: stubViewer(),
    frameCheck: offline,
  });
  await canvasCommand(["build", dir, "--out", inside], {
    out: (line) => lines.push(line),
    err: () => {},
    viewerDir: stubViewer(),
    frameCheck: offline,
  });
  assert.match(lines.at(-2), /: 6 pages$/);
});

test("canvas arguments: paths, --opt value and --opt=value, unknown options refused", () => {
  assert.deepEqual(
    parseCanvasArgs(["a", "--port=5000", "b", "--open"], {
      port: "value",
      open: "flag",
    }),
    {
      options: { port: "5000", open: true },
      positionals: ["a", "b"],
    },
  );
  assert.throws(() => parseCanvasArgs(["--nope"], {}), /unknown option --nope/);
  assert.throws(
    () => parseCanvasArgs(["--port"], { port: "value" }),
    /--port needs a value/,
  );
});
