/**
 * `design-kit canvas --live <local-url>` (#30659): the config's pages, each
 * state with its own path or query, at each configured width, framed live
 * from the app's dev server, and nothing else let through. The SSRF
 * boundary: only the exact `--live` origin is framed without asking, and a
 * `.url` file, a URL given on the command line or one added with + Add
 * that names the same loopback address is still refused (framing.mjs's
 * private-address rule), with no request ever reaching that server.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { canvasCommand } from "../src/canvas/cli.mjs";
import {
  PRIVATE_ADDRESS_REASON,
  checkFraming,
} from "../src/canvas/framing.mjs";
import { liveOrigin, livePages } from "../src/canvas/live-source.mjs";
import { resolveConfig } from "../src/config.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-canvas-live-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => {
  const dir = join(scratch, `${name}-${(counter += 1)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const viewerDir = fresh("viewer");
writeFileSync(join(viewerDir, "viewer.js"), "/* viewer */\n");
writeFileSync(join(viewerDir, "viewer.css"), "/* viewer */\n");

const PAGES = [
  {
    name: "home",
    title: "Home",
    path: "/",
    group: "Core",
    ready: "main",
    slots: { main: ["main"] },
    states: {
      empty: { query: { demo: "empty" } },
      error: { path: "/broken" },
      // Made by the capture's hooks alone: nothing to show live.
      loading: { hook: "slow" },
    },
  },
  {
    name: "settings",
    path: "/settings",
    ready: "main",
    slots: { main: ["main"] },
  },
  {
    // Leaves the origin: never framed.
    name: "elsewhere",
    path: "//evil.example/steal",
    ready: "main",
    slots: { main: ["main"] },
  },
];

function writeConfig(dir) {
  const raw = {
    version: 1,
    out: "design-kit",
    pages: {
      baseUrl: "http://127.0.0.1:9",
      widths: [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ],
      pages: PAGES,
    },
  };
  const file = join(dir, "design-kit.config.json");
  writeFileSync(file, JSON.stringify(raw));
  return { file, config: resolveConfig(JSON.parse(JSON.stringify(raw)), file) };
}

/** A stand-in dev server on loopback that records every request. */
async function devServer() {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.end("<main>app</main>");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  after(() => server.close());
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
  };
}

function post(server, path, body) {
  return new Promise((done, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${server.port}`,
          "X-Canvas-Token": server.writeToken,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => done({ status: res.statusCode, body: text }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("liveOrigin takes an http(s) origin only; livePages lists each page and each state with its own URL, grouped, off-origin paths left out", () => {
  assert.equal(
    liveOrigin("http://localhost:3000/app?x=1"),
    "http://localhost:3000",
  );
  for (const bad of [
    "ftp://localhost",
    "javascript:alert(1)",
    "localhost:3000",
    "http://u:p@localhost:3000",
  ])
    assert.throws(() => liveOrigin(bad), /--live/);
  const { config } = writeConfig(fresh("repo"));
  const { pages, skipped } = livePages(config, "http://localhost:3000");
  assert.deepEqual(
    pages.map((page) => [page.key, page.url]),
    [
      ["live:home@1280", "http://localhost:3000/"],
      ["live:home@390", "http://localhost:3000/"],
      ["live:home:empty@1280", "http://localhost:3000/?demo=empty"],
      ["live:home:empty@390", "http://localhost:3000/?demo=empty"],
      ["live:home:error@1280", "http://localhost:3000/broken"],
      ["live:home:error@390", "http://localhost:3000/broken"],
      ["live:settings@1280", "http://localhost:3000/settings"],
      ["live:settings@390", "http://localhost:3000/settings"],
    ],
  );
  assert.equal(pages[2].title, "Home · Empty (1280)");
  assert.deepEqual(pages[1].viewport, { width: 390, height: 844 });
  // A screen's widths side by side; the next screen further along.
  assert.equal(pages[1].placement.y, pages[0].placement.y);
  assert.equal(pages[1].placement.x, 1280 + 80);
  assert.equal(pages[2].placement.x, 1280 + 80 + 390 + 200);
  // Every page placed, none on top of another.
  const places = new Set(
    pages.map((page) => `${page.placement.x},${page.placement.y}`),
  );
  assert.equal(places.size, pages.length);
  assert.deepEqual(skipped, [
    {
      name: "elsewhere",
      reason: "its path //evil.example/steal is not on http://localhost:3000",
    },
  ]);
});

test("canvas --live frames only its origin: a .url file, a given URL and + Add naming the same loopback server are still refused, and nothing asks that server (negative)", async () => {
  const dev = await devServer();
  const repo = fresh("repo");
  const { file } = writeConfig(repo);
  const folder = fresh("mocks");
  // A .url file naming the dev server itself.
  writeFileSync(
    join(folder, "same-origin.url"),
    `[InternetShortcut]\nURL=${dev.origin}/settings\n`,
  );
  const asked = [];
  const frameCheck = (url) => {
    const answer = checkFraming(url, { timeoutMs: 2_000 });
    asked.push({ url, answer });
    return answer;
  };
  let server;
  const lines = [];
  await canvasCommand(
    [
      "--live",
      dev.origin,
      "--config",
      file,
      "--port",
      "0",
      folder,
      `${dev.origin}/admin`,
    ],
    {
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      viewerDir,
      waitForExit: false,
      frameCheck,
      onServer: (s) => (server = s),
    },
  );
  try {
    assert.match(
      lines.join("\n"),
      /8 live pages from http:\/\/127\.0\.0\.1:\d+/,
    );
    assert.match(
      lines.join("\n"),
      /left out elsewhere: its path \/\/evil\.example\/steal/,
    );
    // + Add with the dev server's address.
    const added = await post(server, "/_canvas/link", {
      url: `${dev.origin}/billing`,
    });
    assert.equal(added.status, 200, added.body);
    server.model.state(); // reads the folder again, as a viewer's next read does
    // Each asked once; the answers settled and applied.
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(asked.map((each) => each.answer));
      await Promise.resolve();
      server.model.state();
    }
    await Promise.all(asked.map((each) => each.answer));
    const pages = server.model.state().pages;
    const live = pages.filter((page) => page.live);
    assert.equal(live.length, 8);
    for (const page of live) {
      assert.equal(page.frame, "allowed");
      assert.ok(page.url.startsWith(`${dev.origin}/`), page.url);
      assert.ok(page.placement, page.key);
    }
    // The live pages are never asked about: they are not URL pages.
    assert.deepEqual(
      asked.map((each) => each.url).sort(),
      [
        `${dev.origin}/admin`,
        `${dev.origin}/billing`,
        `${dev.origin}/settings`,
      ].sort(),
    );
    for (const each of asked)
      assert.deepEqual(await each.answer, {
        frame: "unknown",
        reason: PRIVATE_ADDRESS_REASON,
      });
    const refused = pages.filter((page) => !page.live && page.kind === "link");
    assert.equal(refused.length, 3);
    for (const page of refused) {
      assert.notEqual(page.frame, "allowed", page.key);
      // Even the one whose URL is exactly a live page's.
      if (page.url === `${dev.origin}/settings`)
        assert.equal(page.frameReason, PRIVATE_ADDRESS_REASON);
    }
    // Not one request reached the dev server from the canvas.
    assert.deepEqual(dev.requests, []);
    // Moves are kept in the folder given; nothing live is written to it.
    assert.equal(existsSync(join(repo, ".design-kit")), false);
  } finally {
    await server?.close();
  }
});

test("canvas --live alone keeps its layout beside the config; it needs a config with pages", async () => {
  const dev = await devServer();
  const repo = fresh("repo");
  const { file } = writeConfig(repo);
  let server;
  await canvasCommand(["--live", dev.origin, "--config", file, "--port", "0"], {
    out: () => {},
    err: () => {},
    viewerDir,
    waitForExit: false,
    frameCheck: () => assert.fail("nothing to ask"),
    onServer: (s) => (server = s),
  });
  try {
    const state = server.model.state();
    assert.equal(state.pages.length, 8);
    assert.deepEqual(state.roots, []);
    assert.equal(
      server.model.layoutFile,
      join(repo, ".design-kit", "live-canvas.json"),
    );
  } finally {
    await server?.close();
  }
  const bare = fresh("bare");
  writeFileSync(
    join(bare, "design-kit.config.json"),
    JSON.stringify({
      version: 1,
      out: "design-kit",
      stories: { root: "ui", staticDir: "storybook-static" },
    }),
  );
  await assert.rejects(
    canvasCommand(["--live", dev.origin, "--port", "0"], {
      cwd: bare,
      out: () => {},
      err: () => {},
      viewerDir,
      waitForExit: false,
    }),
    /lists no pages to show live/,
  );
  await assert.rejects(
    canvasCommand(["--live", "file:///etc/passwd"], { cwd: bare }),
    /--live/,
  );
});
