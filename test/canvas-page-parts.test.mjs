/**
 * Canvas pages stored in parts: `page-parts.mjs` splits pages into shared
 * files and recipes, `page-parts-reader.mjs` joins them, and `design-kit
 * canvas build --kit` writes a site in that form (or, with
 * `--complete-pages`, of complete pages). No browser: the viewer's side is
 * test/browser/canvas-page-parts.test.mjs.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

import { buildKitSite } from "../src/canvas/build.mjs";
import { canvasCommand } from "../src/canvas/cli.mjs";
import {
  indexDocuments,
  validateCanvasIndex,
} from "../src/canvas/kit-index.mjs";
import { KitSource } from "../src/canvas/kit-source.mjs";
import {
  createPageReader,
  DOWNLOAD_STALL_MS,
  downloadBytes,
  pagePartNames,
  parseStoredPage,
  partNameFromUrl,
  partPath,
  sha256InScript,
  storedPagePath,
} from "../src/canvas/page-parts-reader.mjs";
import { createPagePartsWriter, cutPage } from "../src/canvas/page-parts.mjs";
import { files, makeSharedKit } from "./helpers/shared-kit.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-page-parts-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
const fresh = (name) => join(scratch, `${name}-${(made += 1)}`);

/** Incompressible text of `n` characters, so sizes mean something. */
const blob = (n) =>
  randomBytes(Math.ceil((n * 3) / 4))
    .toString("base64")
    .slice(0, n);
const url = (body) => `data:image/png;base64,${body}`;
const font = (body) =>
  `@font-face{font-family:A;src:url(data:font/woff2;base64,${body})}`;

/** Writes `pages` ([path, html]) in parts; what `finish` returned and `out`. */
function split(pages, options = {}) {
  const out = fresh("out");
  const temp = fresh("scratch");
  const writer = createPagePartsWriter({ out, scratch: temp, ...options });
  try {
    for (const [path, html] of pages) writer.add(path, html);
    return { out, ...writer.finish() };
  } finally {
    writer.close();
    assert.deepEqual(readdirSync(temp), [], "the scratch folder is removed");
  }
}

const recipeOf = (out, path) =>
  parseStoredPage(gunzipSync(readFileSync(join(out, storedPagePath(path)))));

/** Opens a page from the folder, as a viewer does. */
const open = (out, path, reader = readerOf(out)) =>
  reader.open({
    fetchPage: () => readFileSync(join(out, storedPagePath(path))),
  });
const readerOf = (out, options = {}) =>
  createPageReader({
    fetchPart: (name) => readFileSync(join(out, partPath(name))),
    ...options,
  });

test("pages join to exactly what they were, whatever they share", async () => {
  const [a, b, c, d] = [20_000, 30_000, 40_000, 17_000].map(blob);
  const pages = [
    ["screens/plain@1.html", "<p>nothing shared</p>"],
    ["screens/empty@1.html", ""],
    // Text outside ASCII on both sides of a cut, and a lone surrogate.
    ["screens/one@1.html", `<style>${font(a)} é</style>☃<img src="${url(b)}">`],
    ["screens/two@1.html", `<style>${font(a)}\n</style>\ud800<i>${url(b)}</i>`],
    // The same piece twice, and in another order.
    ["screens/twice@1.html", `${url(b)} ${url(c)} ${url(b)} ${url(c)} `],
    ["screens/again@1.html", `${url(b)} ${url(c)} ${url(b)} ${url(c)} x`],
    ["screens/back@1.html", `${url(d)} y ${url(c)} x ${url(b)}`],
    ["screens/forth@1.html", `${url(b)} x ${url(c)} y ${url(d)}`],
    ["screens/alone@1.html", `<img src="${url(blob(50_000))}">`],
  ];
  const { out, partFiles, pageParts, whole } = split(pages);
  assert.deepEqual(whole, []);
  for (const [path, html] of pages) {
    const expected = Buffer.from(html, "utf8").toString("utf8");
    assert.equal(await open(out, path), expected, path);
    const recipe = recipeOf(out, path);
    assert.deepEqual(
      recipe.parts,
      pageParts.get(path).map((n) => partFiles[n]),
      path,
    );
    assert.ok(recipe.parts.length <= 5, path);
  }
  assert.deepEqual(readdirSync(join(out, "parts")).sort(), [
    ...partFiles.map((name) => `${name}.bin`).sort(),
  ]);
  // One page's image is nobody else's: it stays in the page.
  assert.deepEqual(pageParts.get("screens/alone@1.html"), []);
  // Every file is one gzip stream, and a shared one is named by its content.
  for (const name of partFiles) {
    const bytes = readFileSync(join(out, partPath(name)));
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1f, 0x8b]);
    const { createHash } = await import("node:crypto");
    assert.equal(
      createHash("sha256").update(gunzipSync(bytes)).digest("hex"),
      name,
    );
  }
});

test("a page on more than five shared files keeps the five that save the most", async () => {
  // Seven images, each also on a page of its own, so each is its own file.
  const images = [17, 18, 19, 20, 21, 22, 23].map((kb) => url(blob(kb * 1024)));
  const pages = [
    ["screens/all@1.html", images.join(" ")],
    ...images.map((each, n) => [`screens/only-${n}@1.html`, `${each} `]),
  ];
  const { out, partFiles, pageParts } = split(pages);
  assert.equal(pageParts.get("screens/all@1.html").length, 5);
  // The two smallest are then on one page each, so they are not shared.
  assert.equal(partFiles.length, 5);
  assert.deepEqual(pageParts.get("screens/only-0@1.html"), []);
  for (const [path, html] of pages) assert.equal(await open(out, path), html);
});

test("an image some pages repeat and others have once is shared once", async () => {
  const image = url(blob(20_000));
  const pages = [
    ["screens/twice-a@1.html", `a ${image} ${image}`],
    ["screens/twice-b@1.html", `b ${image} ${image}`],
    ["screens/once@1.html", `c ${image}`],
  ];
  const { out, partFiles, pageParts, whole } = split(pages);
  assert.deepEqual(whole, []);
  assert.equal(partFiles.length, 1);
  for (const [path, html] of pages) {
    assert.deepEqual(pageParts.get(path), [0], path);
    assert.equal(await open(out, path), html);
  }
});

test("a page that would not join again exactly is stored whole", async () => {
  const image = url(blob(20_000));
  const pages = [
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ];
  const { out, whole, pageParts, partFiles } = split(pages, {
    verify: () => false,
  });
  assert.deepEqual(whole, ["screens/a@1.html", "screens/b@1.html"]);
  assert.deepEqual(pageParts.get("screens/a@1.html"), []);
  // No page uses the shared file, so there is none.
  assert.deepEqual(partFiles, []);
  assert.deepEqual(readdirSync(join(out, "parts")), []);
  for (const [path, html] of pages) assert.equal(await open(out, path), html);
});

test("cuts: only font runs and data: URLs of 16 KB or more", () => {
  const cut = (text) =>
    cutPage(Buffer.from(text)).map(([from, to]) => text.slice(from, to));
  const small = blob(9_000);
  const big = blob(17_000);
  assert.deepEqual(cut(`<img src="${url(small)}">`), []);
  assert.deepEqual(cut(`<img src="${url(big)}">`), [url(big)]);
  // Two rules under the limit are one run over it; its spaces go with it.
  const run = `${font(small)}\n  ${font(small)} `;
  assert.deepEqual(cut(`<style>a{}${run}b{}</style>`), [run]);
  // Unfinished text is no reason to fail.
  assert.deepEqual(cut(`@font-face{${big}`), []);
  assert.deepEqual(cut(`@font-face ${url(big)}`), [url(big)]);
});

test("a reader fetches each shared file once, with the page, and drops the oldest over its limit", async () => {
  const [a, b] = [url(blob(20_000)), url(blob(24_000))];
  const pages = [
    ["screens/1@1.html", `1 ${a}`],
    ["screens/2@1.html", `2 ${a}`],
    ["screens/3@1.html", `3 ${b}`],
    ["screens/4@1.html", `4 ${b}`],
  ];
  const { out, partFiles, pageParts } = split(pages);
  const asked = [];
  const viewer = (maxBytes) => {
    asked.length = 0;
    const reader = createPageReader({
      fetchPart: async (name) => {
        asked.push(name);
        return readFileSync(join(out, partPath(name)));
      },
      maxBytes,
    });
    return (path) =>
      reader.open({
        fetchPage: async () => {
          // The index's list lets the part start before the page arrives.
          assert.ok(asked.includes(partFiles[pageParts.get(path)[0]]), path);
          return readFileSync(join(out, storedPagePath(path)));
        },
        parts: pageParts.get(path).map((n) => partFiles[n]),
      });
  };
  // At the same time, then again.
  const all = viewer(undefined);
  for (const round of [1, 2])
    assert.deepEqual(
      await Promise.all(pages.map(([path]) => all(path))),
      pages.map(([, html]) => html),
      `round ${round}`,
    );
  assert.equal(asked.length, 2);
  // Room for one of the two: the first is fetched again after the second.
  const tight = viewer(30_000);
  for (const [path] of [pages[0], pages[1], pages[2], pages[0]])
    await tight(path);
  assert.equal(asked.length, 3);
});

test("one open fetches a shared file once, though it came before the page and is too large to keep", async () => {
  const image = url(blob(20_000));
  const { out, partFiles: parts } = split([
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ]);
  const good = readFileSync(join(out, partPath(parts[0])));
  const stored = (path) => readFileSync(join(out, storedPagePath(path)));
  let asked = 0;
  let first = good;
  const reader = createPageReader({
    fetchPart: () => ((asked += 1) === 1 ? first : good),
    maxBytes: 2,
  });
  /** Page a, which arrives once `ready` has. */
  const openA = (ready) =>
    reader.open({
      fetchPage: async () => {
        await ready();
        return stored("screens/a@1.html");
      },
      parts,
    });
  // Page b shares the fetch page a began, so once b is open it is over.
  const b = { fetchPage: () => stored("screens/b@1.html"), parts };
  assert.equal(await openA(() => reader.open(b)), `a ${image}`);
  assert.equal(asked, 1);
  assert.equal(reader.cachedBytes, 0);
  // One that failed before the page came is asked for again.
  asked = 0;
  first = new Response("no", { status: 503 });
  const failed = () => new Promise((resolve) => setImmediate(resolve));
  assert.equal(await openA(failed), `a ${image}`);
  assert.equal(asked, 2);
});

test("beforeJoin waits until every file is here, and what it throws rejects the open", async () => {
  const image = url(blob(20_000));
  const { out, partFiles: parts } = split([
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ]);
  const steps = [];
  const reader = createPageReader({
    fetchPart: async (name) => {
      steps.push("part");
      return readFileSync(join(out, partPath(name)));
    },
  });
  const openA = (beforeJoin) =>
    reader.open({
      fetchPage: async () => {
        steps.push("page");
        return readFileSync(join(out, storedPagePath("screens/a@1.html")));
      },
      parts,
      beforeJoin,
    });
  const html = await openA(() => {
    steps.push(`join, ${reader.cachedBytes > 0}`);
  });
  assert.equal(html, `a ${image}`);
  assert.deepEqual(steps, ["part", "page", "join, true"]);
  await assert.rejects(
    openA(() => {
      throw new Error("closed");
    }),
    /closed/,
  );
});

test("a download is given up once nothing arrives, however far it got, and never while it keeps arriving", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settled = () => new Promise((done) => setImmediate(done));
  let send;
  const body = () =>
    new Response(
      new ReadableStream({ start: (stream) => void (send = stream) }),
    );
  let signal;
  const slow = downloadBytes(() => body(), { stallMs: 1000 });
  for (const text of ["a", "b", "c", "d"]) {
    await settled();
    t.mock.timers.tick(900);
    send.enqueue(Buffer.from(text));
  }
  await settled();
  send.close();
  assert.equal(new TextDecoder().decode(await slow), "abcd");

  const half = downloadBytes(
    (given) => {
      signal = given;
      return body();
    },
    { stallMs: 1000 },
  );
  await settled();
  send.enqueue(Buffer.from("a"));
  await settled();
  t.mock.timers.tick(999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(half, /nothing arrived for 1 s/);
  assert.equal(signal.aborted, true);

  // One that never answers at all.
  const silent = downloadBytes(() => new Promise(() => {}), { stallMs: 1000 });
  t.mock.timers.tick(1000);
  await assert.rejects(silent, /nothing arrived/);
});

test("a shared file that stops arriving is asked for again, but only from a new source for a caller that names it", async (t) => {
  const image = url(blob(20_000));
  const { out, partFiles } = split([
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ]);
  const good = readFileSync(join(out, partPath(partFiles[0])));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const named of [true, false]) {
    let source = "first link";
    let answer = new Promise(() => {});
    let asked = 0;
    const reader = createPageReader({
      fetchPart: () => {
        asked += 1;
        return answer;
      },
      ...(named ? { partSource: () => source } : {}),
    });
    const waiting = open(out, "screens/a@1.html", reader);
    // The page's own file comes first, and says which shared file it needs.
    while (!asked) await new Promise((done) => setImmediate(done));
    t.mock.timers.tick(DOWNLOAD_STALL_MS);
    await assert.rejects(waiting, { code: "fetch_failed", part: partFiles[0] });
    asked = 0;
    answer = good;
    if (!named) {
      assert.equal(await open(out, "screens/b@1.html", reader), `b ${image}`);
      continue;
    }
    await assert.rejects(open(out, "screens/b@1.html", reader), {
      code: "fetch_failed",
      part: partFiles[0],
    });
    assert.equal(asked, 0);
    source = "link signed since";
    assert.equal(await open(out, "screens/b@1.html", reader), `b ${image}`);
  }
});

test("a missing or damaged shared file is an error that names it, and is asked for again", async () => {
  const image = url(blob(20_000));
  const { out, partFiles } = split([
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ]);
  const [name] = partFiles;
  const good = readFileSync(join(out, partPath(name)));
  const other = Buffer.alloc(gunzipSync(good).length, "x");
  let answer;
  const reader = createPageReader({ fetchPart: () => answer });
  const page = () => open(out, "screens/a@1.html", reader);
  for (const [bad, code] of [
    [new Response("no", { status: 404 }), "fetch_failed"],
    [good.subarray(0, 900), "damaged"],
    [gzipSync(gunzipSync(good).subarray(0, 900)), "damaged"],
    // Whole files that are not this one: a sign-in page, and the same length.
    [new Response("<html>Sign in</html>".repeat(2000)), "damaged"],
    [gzipSync(other), "damaged"],
  ]) {
    answer = bad;
    await assert.rejects(page(), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.part, name);
      assert.ok(error.message.includes(name.slice(0, 12)));
      return true;
    });
  }
  // A host that sent `Content-Encoding: gzip`: the bytes come decompressed.
  answer = new Response(gunzipSync(good));
  assert.equal(await page(), `a ${image}`);
});

test("a shared file is checked where the browser gives no crypto.subtle", async (t) => {
  // Every length around a block's end, then a view into a larger buffer.
  const bytes = randomBytes(300);
  for (let n = 0; n <= 200; n += 1)
    assert.equal(
      sha256InScript(bytes.subarray(7, 7 + n)),
      createHash("sha256")
        .update(bytes.subarray(7, 7 + n))
        .digest("hex"),
      `${n} bytes`,
    );
  // A site on plain http, not on localhost.
  const { crypto } = globalThis;
  Object.defineProperty(globalThis, "crypto", {
    value: {},
    configurable: true,
  });
  t.after(() =>
    Object.defineProperty(globalThis, "crypto", {
      value: crypto,
      configurable: true,
    }),
  );
  const image = url(blob(20_000));
  const { out, partFiles } = split([
    ["screens/a@1.html", `a ${image}`],
    ["screens/b@1.html", `b ${image}`],
  ]);
  const good = readFileSync(join(out, partPath(partFiles[0])));
  let answer = gzipSync(Buffer.alloc(gunzipSync(good).length, "x"));
  const reader = createPageReader({ fetchPart: () => answer });
  await assert.rejects(open(out, "screens/a@1.html", reader), {
    code: "damaged",
    part: partFiles[0],
  });
  answer = good;
  assert.equal(await open(out, "screens/a@1.html", reader), `a ${image}`);
});

test("a page file the format does not allow is refused", () => {
  const name = "a".repeat(64);
  const stored = (recipe, own = "") =>
    Buffer.from(`${JSON.stringify(recipe)}\n${own}`);
  const base = { v: 1, size: 3, parts: [name], segments: [1, [0, 0, 2]] };
  assert.equal(parseStoredPage(stored(base, "x")).size, 3);
  for (const [what, recipe, own] of [
    ["another size", { ...base, size: 4 }, "x"],
    ["too few own bytes", base, ""],
    ["six parts", { ...base, parts: Array(6).fill(name) }, "x"],
    ["a part's name", { ...base, parts: ["../x"] }, "x"],
    ["no such part", { ...base, segments: [1, [1, 0, 2]] }, "x"],
    [
      "going back",
      {
        ...base,
        segments: [
          [0, 1, 1],
          [0, 0, 2],
        ],
      },
    ],
    ["an own length below zero", { ...base, segments: [-1, [0, 0, 4]] }, ""],
  ])
    assert.throws(
      () => parseStoredPage(stored(recipe, own)),
      { code: "damaged" },
      what,
    );
  assert.throws(() => parseStoredPage(stored({ ...base, v: 2 }, "x")), {
    code: "unsupported_version",
  });
  assert.throws(() => parseStoredPage(Buffer.from("<html>")), {
    code: "damaged",
  });
});

test("a browser that cannot open gzip files says so", async () => {
  const { out } = split([["screens/a@1.html", "a"]]);
  const kept = globalThis.DecompressionStream;
  globalThis.DecompressionStream = undefined;
  try {
    await assert.rejects(open(out, "screens/a@1.html"), {
      code: "unsupported_browser",
      message: /too old.*Chrome or Edge 111, Safari 16\.4, Firefox 115/,
    });
  } finally {
    globalThis.DecompressionStream = kept;
  }
});

test("the part a signed link is of", () => {
  const name = "0f".repeat(32);
  assert.equal(partNameFromUrl(partPath(name)), name);
  assert.equal(
    partNameFromUrl(`https://bucket.example/run/parts/${name}.bin?sig=1`),
    name,
  );
  assert.equal(partNameFromUrl("https://x.example/screens/a.html.bin"), null);
});

// ── design-kit canvas build --kit ───────────────────────────────────────────

const viewerDir = fresh("viewer");
mkdirSync(viewerDir);
writeFileSync(join(viewerDir, "viewer.js"), "/* viewer */");
writeFileSync(join(viewerDir, "viewer.css"), "/* viewer */");
const quiet = { out: () => {}, err: () => {}, viewerDir };

const build = async (kit, site, ...options) => {
  assert.equal(
    await canvasCommand(
      ["build", "--kit", kit, "--out", site, "--title", "acme", ...options],
      quiet,
    ),
    0,
  );
  return JSON.parse(readFileSync(join(site, "canvas-index.json"), "utf8"));
};

/** The files of `site` but the index's own time. */
const stable = (site) =>
  Object.fromEntries(
    Object.entries(files(site)).filter(
      ([name]) => !["index.html", "canvas-index.json"].includes(name),
    ),
  );

test("the kit site: every page joins to what the kit composes, the shared bytes stored once", async () => {
  const kit = makeSharedKit(fresh("kit"));
  const site = fresh("site");
  const index = await build(kit, site);
  assert.deepEqual(validateCanvasIndex(index), []);
  const source = new KitSource({ dir: kit });
  source.load();
  const items = new Map(
    indexDocuments(source.index).map((each) => [each.path, each]),
  );
  const reader = readerOf(site);
  let complete = 0;
  for (const doc of indexDocuments(index)) {
    const { item, width, theme } = items.get(doc.path);
    const html = source.compose(item, width, theme);
    complete += html.length;
    const names = pagePartNames(index, doc.item, doc.width, doc.theme);
    assert.deepEqual(names, recipeOf(site, doc.path).parts, doc.path);
    assert.equal(await open(site, doc.path, reader), html, doc.path);
    assert.equal(existsSync(join(site, doc.path)), false, doc.path);
  }
  const stored = Object.values(files(site)).reduce(
    (sum, each) => sum + each.length,
    0,
  );
  assert.ok(stored < complete / 5, `${stored} of ${complete} bytes`);
  // The index the kit serves is not touched.
  assert.equal("part_files" in source.index, false);
  // The same kit gives the same files.
  const second = fresh("site");
  await build(kit, second);
  assert.deepEqual(stable(second), stable(site));
});

test("--complete-pages writes the pages themselves, and each build clears the other's files", async () => {
  const kit = makeSharedKit(fresh("kit"));
  const site = fresh("site");
  // Files of the site's owner, one of them in a folder called parts.
  mkdirSync(join(site, "parts"), { recursive: true });
  writeFileSync(join(site, "parts", "mine.txt"), "mine");
  const inParts = await build(kit, site);
  assert.ok(inParts.part_files.length > 0);

  const index = await build(kit, site, "--complete-pages");
  assert.equal("part_files" in index, false);
  const source = new KitSource({ dir: kit, title: "acme" });
  source.load();
  const { built_at: _a, ...shown } = index;
  const { built_at: _b, ...expected } = source.index;
  assert.deepEqual(shown, expected);
  for (const { path, item, width, theme } of indexDocuments(source.index))
    assert.equal(
      readFileSync(join(site, path), "utf8"),
      source.compose(item, width, theme),
    );
  assert.deepEqual(
    Object.keys(files(site)).sort(),
    [
      ".nojekyll",
      "assets/viewer.css",
      "assets/viewer.js",
      "canvas-index.json",
      "index.html",
      "parts/mine.txt",
      ...indexDocuments(index).map((doc) => doc.path),
    ].sort(),
  );
  assert.match(
    readFileSync(join(site, "index.html"), "utf8"),
    /src="assets\/viewer\.js"/,
  );

  // A newer kit in the same folder: only the parts it names are there.
  const newer = await build(makeSharedKit(fresh("kit"), { seed: 7 }), site);
  assert.notDeepEqual(newer.part_files, inParts.part_files);
  assert.deepEqual(
    readdirSync(join(site, "parts")).sort(),
    [...newer.part_files.map((name) => `${name}.bin`), "mine.txt"].sort(),
  );
  assert.equal(existsSync(join(site, indexDocuments(index)[0].path)), false);
});

test("a kit captured by an earlier version, with separate font files, builds in parts", async () => {
  const kit = fileURLToPath(new URL("fixtures/kit", import.meta.url));
  const site = fresh("site");
  const index = await build(kit, site);
  const source = new KitSource({ dir: kit });
  source.load();
  for (const { path, item, width, theme } of indexDocuments(source.index))
    assert.equal(await open(site, path), source.compose(item, width, theme));
  assert.deepEqual(validateCanvasIndex(index), []);
});

test("a page that cannot be composed is left out, and the others are written", async () => {
  const source = new KitSource({ dir: makeSharedKit(fresh("kit")) });
  source.load();
  const [bad, ...rest] = indexDocuments(source.index).map((doc) => doc.path);
  let first = true;
  const site = fresh("site");
  const { failed, written, index } = await buildKitSite({
    source: {
      index: source.index,
      compose: (...args) => {
        if (first) {
          first = false;
          throw new Error("no such row");
        }
        return source.compose(...args);
      },
    },
    out: site,
    viewerDir,
    scratch,
  });
  assert.deepEqual(failed, [{ path: bad, reason: "no such row" }]);
  assert.equal(written, rest.length);
  assert.equal(existsSync(join(site, storedPagePath(bad))), false);
  assert.ok(existsSync(join(site, storedPagePath(rest[0]))));
  assert.deepEqual(validateCanvasIndex(index), []);
});
