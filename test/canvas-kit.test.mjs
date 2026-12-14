/**
 * The whole-app kit canvas (#30659): `canvas-index.json` built from a kit
 * (one screen per page, every width and state of it, grouped; Storybook
 * components with their stories as states), its schema, each screen's
 * states composed into one document, `design-kit canvas build --kit --out`
 * writing a static site, and `design-kit canvas --kit` serving the same
 * paths, reloading what changed when the kit's manifest.json changes or a
 * newer kit is polled, and fetching the newest kit from the configured
 * store when there is no kit folder. No browser: the viewer is a stand-in.
 */
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { canvasCommand, kitCanvasArgs } from "../src/canvas/cli.mjs";
import {
  CANVAS_INDEX_VERSION,
  buildCanvasIndex,
  documentPath,
  indexDocuments,
  parseDocumentPath,
  validateCanvasIndex,
} from "../src/canvas/kit-index.mjs";
import { KitSource, resolveKit } from "../src/canvas/kit-source.mjs";
import * as api from "../src/index.mjs";
import { loadKit } from "../src/kit.mjs";
import { makeKit } from "./helpers/kit-fixture.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-kit-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => join(scratch, `${name}-${(counter += 1)}`);

/** A stand-in viewer bundle: the server and the site only copy it. */
const viewerDir = join(scratch, "viewer");
mkdirSync(viewerDir, { recursive: true });
writeFileSync(join(viewerDir, "viewer.js"), "/* kit viewer */\n");
writeFileSync(join(viewerDir, "viewer.css"), "/* kit viewer css */\n");

function getText(url) {
  return new Promise((done, reject) => {
    get(url, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () =>
        done({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    }).on("error", reject);
  });
}

const io = (extra = {}) => {
  const lines = [];
  return {
    lines,
    io: {
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      viewerDir,
      waitForExit: false,
      env: { TMPDIR: scratch },
      ...extra,
    },
  };
};

test("canvas-index.json: screens grouped with their widths and states, components by story prefix, valid against the shared schema", () => {
  const kit = loadKit(makeKit(fresh("kit")));
  const gaps = JSON.parse(readFileSync(join(kit.dir, "gaps.json"), "utf8"));
  const index = buildCanvasIndex(kit, {
    branch: "main",
    title: "acme/app",
    gaps,
    builtAt: "2026-12-02T00:00:00.000Z",
  });
  assert.deepEqual(validateCanvasIndex(index), []);
  assert.equal(index.schema_version, CANVAS_INDEX_VERSION);
  assert.equal(index.sha, "a".repeat(40));
  assert.equal(index.branch, "main");
  assert.equal(index.kit_built_at, "2026-12-01T00:00:00.000Z");
  assert.deepEqual(index.states, ["default", "loading", "empty", "error"]);
  // Groups in the capture's page order; ungrouped screens last.
  assert.deepEqual(
    index.groups.map((group) => [group.title, group.screens]),
    [
      ["Core Workspace", ["home"]],
      ["Settings", ["settings"]],
      ["Screens", ["about"]],
    ],
  );
  const home = index.screens.find((screen) => screen.id === "home");
  assert.equal(home.title, "Home");
  assert.equal(home.path, "/home");
  assert.equal(home.group, "Core Workspace");
  assert.deepEqual(home.widths, [1280, 390]);
  assert.deepEqual(home.states, ["default", "loading", "empty", "error"]);
  assert.deepEqual(home.rows["390"], {
    default: "route:home@390",
    loading: "route:home:loading@390",
    empty: "route:home:empty@390",
    error: "route:home:error@390",
  });
  assert.deepEqual(home.files["1280"], {
    light: "screens/home@1280.html",
    dark: "screens/home@1280.dark.html",
  });
  assert.deepEqual(home.viewports["390"], { width: 390, height: 844 });
  assert.equal(index.screens.find((s) => s.id === "about").group, undefined);
  // The failed capture is counted and listed.
  assert.deepEqual(index.gaps, [
    { id: "route:billing@1280", reason: "ready selector never appeared" },
  ]);
  // Components: one card per Storybook component, its stories its states.
  assert.deepEqual(
    index.components.map((each) => [
      each.id,
      each.title,
      each.group,
      each.states,
    ]),
    [
      [
        "primitives-button",
        "Primitives/Button",
        "Primitives",
        ["default", "loading", "disabled"],
      ],
      ["shell-rail", "Shell/Rail", "Shell", ["default"]],
    ],
  );
  assert.deepEqual(
    index.component_groups.map((group) => group.title),
    ["Primitives", "Shell"],
  );
  assert.deepEqual(index.counts, {
    screens: 3,
    routes: 12,
    components: 2,
    stories: 4,
    gaps: 1,
  });
  // Exported from the package for a hosted indexer.
  assert.equal(api.buildCanvasIndex, buildCanvasIndex);
  assert.equal(api.validateCanvasIndex, validateCanvasIndex);
  assert.ok(existsSync(api.CANVAS_INDEX_SCHEMA_PATH));
  // A broken index is refused, by field.
  assert.match(
    validateCanvasIndex({ ...index, screens: [{ id: "Home" }] }).join("\n"),
    /screens\[0\]\.id: must match/,
  );
  assert.match(
    validateCanvasIndex({ ...index, schema_version: 2 }).join("\n"),
    /reads version 1, not 2/,
  );
  // Paths read back.
  assert.deepEqual(
    parseDocumentPath(documentPath("screens", "home", 390, "dark")),
    {
      folder: "screens",
      id: "home",
      width: 390,
      theme: "dark",
    },
  );
  assert.equal(parseDocumentPath("screens/../x@1.html"), null);
});

test("a screen's document holds every state as kitview states, the default shown, one behaviour script", () => {
  const source = new KitSource({ dir: makeKit(fresh("kit")) });
  source.load();
  const html = source.document("screens/home@1280.html");
  const states = [
    ...html.matchAll(/data-kit-state="([^"]+)"[^>]*?(hidden)?>/g),
  ].map((match) => [match[1], Boolean(match[2])]);
  assert.deepEqual(states, [
    ["kitview:default", false],
    ["kitview:loading", true],
    ["kitview:empty", true],
    ["kitview:error", true],
  ]);
  for (const text of [
    "Home is loading",
    "Home is empty",
    "Home is error",
    ">Home<",
  ])
    assert.ok(html.includes(text), text);
  assert.equal(html.match(/data-kit-behaviours/g).length, 1);
  // The state wrappers take no box of their own.
  assert.match(html, /style="display:contents"/);
  // Pruned to what any state uses.
  assert.match(html, /\.title\{color:#123\}/);
  assert.doesNotMatch(html, /\.unused/);
  // Unknown and malformed paths are no document.
  assert.equal(source.document("screens/nope@1280.html"), null);
  assert.equal(source.document("screens/home@999.html"), null);
  assert.equal(source.document("../manifest.json"), null);
  // A component's stories are its states.
  const button = source.document("components/primitives-button@1280.html");
  assert.match(button, /kitview:loading/);
  assert.match(button, /kitview:disabled/);
});

test("canvas build --kit --out writes a static site: index.html, canvas-index.json, viewer assets and every document", async () => {
  const kit = makeKit(fresh("kit"));
  const site = fresh("site");
  // Something the site's owner keeps is never removed.
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "CNAME"), "kit.example.com\n");
  mkdirSync(join(site, "screens"), { recursive: true });
  writeFileSync(join(site, "screens", "gone@1280.html"), "old");
  const { lines, io: options } = io();
  const code = await canvasCommand(
    ["build", "--kit", kit, "--out", site, "--title", "acme/app"],
    options,
  );
  assert.equal(code, 0, lines.join("\n"));
  assert.match(
    lines.join("\n"),
    /Wrote .*3 screens, 2 components, 16 documents/,
  );
  const index = JSON.parse(
    readFileSync(join(site, "canvas-index.json"), "utf8"),
  );
  assert.deepEqual(validateCanvasIndex(index), []);
  assert.equal(index.title, "acme/app");
  for (const doc of indexDocuments(index))
    assert.ok(existsSync(join(site, doc.path)), doc.path);
  assert.equal(existsSync(join(site, "screens", "gone@1280.html")), false);
  assert.equal(readFileSync(join(site, "CNAME"), "utf8"), "kit.example.com\n");
  assert.ok(existsSync(join(site, ".nojekyll")));
  assert.equal(
    readFileSync(join(site, "assets", "viewer.js"), "utf8"),
    "/* kit viewer */\n",
  );
  // Every path relative: the site works under a project's /<repo>/ path.
  const page = readFileSync(join(site, "index.html"), "utf8");
  assert.match(page, /<script type="module" src="assets\/viewer\.js">/);
  assert.match(page, /<link rel="stylesheet" href="assets\/viewer\.css">/);
  const config = JSON.parse(
    /<script type="application\/json" id="cpc-viewer-config">([^<]*)<\/script>/.exec(
      page,
    )[1],
  );
  assert.deepEqual(config.kit, { index: "canvas-index.json" });
  assert.equal(config.mode, "static");
  // Dark documents are composed dark.
  assert.match(
    readFileSync(join(site, "screens", "home@1280.dark.html"), "utf8"),
    /<html[^>]*class="[^"]*dark/,
  );

  // --no-components leaves the Storybook cards out.
  const lean = fresh("site");
  await canvasCommand(
    ["build", "--kit", kit, "--out", lean, "--no-components"],
    io().io,
  );
  assert.equal(existsSync(join(lean, "components")), false);
  // A file name is not a folder.
  await assert.rejects(
    canvasCommand(
      ["build", "--kit", kit, "--out", join(lean, "x.html")],
      io().io,
    ),
    /give --out a folder/,
  );
});

test("canvas --kit serves the index and documents, and reloads only what changed when manifest.json changes", async () => {
  const kit = makeKit(fresh("kit"));
  let fired = null;
  const fakeWatch = (_dir, _options, listener) => {
    fired = listener;
    return { close() {}, on() {} };
  };
  const pending = [];
  const timers = {
    setTimeout: (fn) => (pending.push(fn), pending.length),
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  };
  let server;
  let source;
  const { lines, io: options } = io({
    kitWatch: fakeWatch,
    timers,
    onServer: (s, kitSource) => {
      server = s;
      source = kitSource;
    },
  });
  await canvasCommand(["--kit", kit, "--port", "0"], options);
  try {
    assert.match(
      lines.join("\n"),
      /3 screens and 2 components from the kit of aaaaaaa/,
    );
    const home = await getText(`${server.url}/`);
    assert.equal(home.status, 200);
    assert.match(home.body, /"kit":\{"index":"canvas-index.json"\}/);
    const first = JSON.parse(
      (await getText(`${server.url}/canvas-index.json`)).body,
    );
    assert.deepEqual(validateCanvasIndex(first), []);
    const doc = await getText(`${server.url}/screens/home@390.html`);
    assert.equal(doc.status, 200);
    assert.equal(
      doc.headers["content-security-policy"],
      "sandbox allow-scripts",
    );
    assert.match(doc.body, /kitview:empty/);
    assert.equal(
      (await getText(`${server.url}/screens/home@391.html`)).status,
      404,
    );
    assert.equal(
      (await getText(`${server.url}/screens/..%2Fmanifest.json`)).status,
      404,
    );

    // A new capture of the home page only: manifest.json is written last.
    const changes = [];
    source.onChange((index) => changes.push(index));
    writeFileSync(
      join(kit, "html", "route--home@1280.html"),
      '<main data-kit-slot="main" class="screen"><h1 class="title">Home, redesigned</h1></main>',
    );
    const routes = JSON.parse(readFileSync(join(kit, "routes.json"), "utf8"));
    routes.find((row) => row.id === "route:home@1280").bytes = 99;
    writeFileSync(join(kit, "routes.json"), JSON.stringify(routes));
    writeFileSync(
      join(kit, "manifest.json"),
      readFileSync(join(kit, "manifest.json"), "utf8").replace(
        "a".repeat(40),
        "b".repeat(40),
      ),
    );
    // Other files are not the signal; manifest.json is, after a quiet spell.
    fired("change", "routes.json");
    assert.equal(pending.length, 0);
    fired("change", "manifest.json");
    assert.equal(pending.length, 1);
    pending.shift()();
    assert.equal(changes.length, 1);
    const next = JSON.parse(
      (await getText(`${server.url}/canvas-index.json`)).body,
    );
    assert.equal(next.sha, "b".repeat(40));
    const rev = (index, id, width) =>
      index.screens.find((screen) => screen.id === id).rev[width];
    assert.notEqual(rev(next, "home", "1280"), rev(first, "home", "1280"));
    assert.equal(rev(next, "home", "390"), rev(first, "home", "390"));
    assert.equal(rev(next, "settings", "1280"), rev(first, "settings", "1280"));
    assert.match(
      (await getText(`${server.url}/screens/home@1280.html`)).body,
      /Home, redesigned/,
    );
    // Reading the same kit again changes nothing and tells no one.
    assert.equal(source.reload(), false);
    assert.equal(changes.length, 1);
  } finally {
    source?.close();
    await server?.close();
  }
});

test("the server's kit event says each new version to an open viewer", async () => {
  const kit = makeKit(fresh("kit"));
  let server;
  let source;
  await canvasCommand(["--kit", kit, "--port", "0"], {
    ...io().io,
    kitWatch: () => ({ close() {}, on() {} }),
    onServer: (s, k) => {
      server = s;
      source = k;
    },
  });
  try {
    const events = await new Promise((done, reject) => {
      const req = get(`${server.url}/_canvas/events`, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          text += chunk;
          if (text.includes('"version":1') && !text.includes('"version":2')) {
            writeFileSync(
              join(kit, "manifest.json"),
              readFileSync(join(kit, "manifest.json"), "utf8").replace(
                "a".repeat(40),
                "c".repeat(40),
              ),
            );
            source.reload();
          }
          if (text.includes('"version":2')) {
            req.destroy();
            done(text);
          }
        });
      });
      req.on("error", (error) => {
        if (error.code !== "ECONNRESET") reject(error);
      });
    });
    assert.match(events, /event: kit\ndata: \{"version":1,"sha":"a{40}"\}/);
    assert.match(events, /event: kit\ndata: \{"version":2,"sha":"c{40}"\}/);
  } finally {
    source?.close();
    await server?.close();
  }
});

test("with no kit folder, canvas --kit fetches the newest kit from the configured store, and --poll moves to a newer one", async () => {
  const repo = fresh("repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    join(repo, "design-kit.config.json"),
    JSON.stringify({
      version: 1,
      out: "design-kit",
      storage: { type: "r2", accountId: "abc123", bucket: "kits" },
      pages: {
        baseUrl: "http://127.0.0.1:3000",
        pages: [
          { name: "home", path: "/", ready: "main", slots: { main: ["main"] } },
        ],
      },
    }),
  );
  const stored = {
    a: makeKit(fresh("stored"), { sha: "a".repeat(40) }),
    b: makeKit(fresh("stored"), { sha: "b".repeat(40), homeText: "Home v2" }),
  };
  let newest = "a";
  const calls = [];
  const store = {
    latest: async ({ branch }) => {
      calls.push(["latest", branch]);
      return { sha: newest.repeat(40) };
    },
    fetch: async ({ branch }) => {
      calls.push(["fetch", branch]);
      const path = fresh("cache");
      cpSync(stored[newest], path, { recursive: true });
      return { path, sha: newest.repeat(40), branch: "main" };
    },
  };
  const opened = [];
  const openStore = async (config) => {
    opened.push(config.storage.type);
    return { store, branch: "main", type: config.storage.type };
  };
  let interval = null;
  const timers = {
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: (fn, ms) => ((interval = { fn, ms }), 1),
    clearInterval: () => {},
  };
  let server;
  let source;
  const { lines, io: options } = io({
    cwd: repo,
    openStore,
    timers,
    kitWatch: () => ({ close() {}, on() {} }),
    onServer: (s, k) => {
      server = s;
      source = k;
    },
  });
  await canvasCommand(["--kit", "--poll", "30", "--port", "0"], options);
  try {
    assert.deepEqual(opened, ["r2", "r2"]);
    assert.deepEqual(calls, [["fetch", "main"]]);
    assert.match(lines.join("\n"), /fetching the newest kit from r2 storage/);
    assert.match(
      lines.join("\n"),
      /asking r2 storage for a newer kit every 30s/,
    );
    assert.equal(source.sha, "a".repeat(40));
    assert.equal(interval.ms, 30_000);
    // No newer kit: nothing fetched.
    assert.equal(await source.pollOnce(), false);
    // CI finished a newer kit: fetched, read, and the viewer told.
    newest = "b";
    const changes = [];
    source.onChange((index) => changes.push(index.sha));
    assert.equal(await source.pollOnce(), true);
    assert.deepEqual(changes, ["b".repeat(40)]);
    assert.match(
      (await getText(`${server.url}/screens/home@1280.html`)).body,
      /Home v2/,
    );
  } finally {
    source?.close();
    await server?.close();
  }

  // A kit folder in the repository is used before any fetch.
  makeKit(join(repo, "design-kit"));
  const found = await resolveKit(undefined, { cwd: repo, env: {}, openStore });
  assert.equal(found.how, "config");
  assert.equal(found.dir, join(repo, "design-kit"));
  // DESIGN_KIT_DIR first of all.
  const elsewhere = makeKit(fresh("env-kit"));
  assert.equal(
    (
      await resolveKit(undefined, {
        cwd: repo,
        env: { DESIGN_KIT_DIR: elsewhere },
      })
    ).how,
    "env",
  );
  // No kit and no config: says what to do.
  const empty = fresh("empty");
  mkdirSync(empty);
  await assert.rejects(
    resolveKit(undefined, { cwd: empty, env: {} }),
    /no kit here: pass --kit <folder>/,
  );
  await assert.rejects(
    resolveKit(fresh("missing"), { cwd: scratch, env: {} }),
    /is not a kit/,
  );
});

test("kit canvas is canvas --kit; flags that need --kit say so", async () => {
  assert.deepEqual(kitCanvasArgs([]), ["--kit"]);
  assert.deepEqual(kitCanvasArgs(["./kit", "--poll", "60"]), [
    "--kit",
    "./kit",
    "--poll",
    "60",
  ]);
  assert.deepEqual(kitCanvasArgs(["--kit", "k"]), ["--kit", "k"]);
  assert.deepEqual(kitCanvasArgs(["build", "--out", "site"]), [
    "build",
    "--kit",
    "--out",
    "site",
  ]);
  await assert.rejects(
    canvasCommand(["--poll", "30"], io().io),
    /--poll goes with --kit/,
  );
  await assert.rejects(
    canvasCommand(["--kit", "--live", "http://localhost:3000"], io().io),
    /--kit and --live are two canvases/,
  );
  await assert.rejects(
    canvasCommand(["build", "--no-components", "--out", "x.html"], io().io),
    /--no-components goes with --kit/,
  );
  await assert.rejects(
    canvasCommand(["--kit", makeKit(fresh("kit")), "--poll", "1"], io().io),
    /--poll takes a number of seconds, 5 or more/,
  );
});
