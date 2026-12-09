// "Share with your team": the sign-in kept off the project, the OAuth flow,
// publishing with the same link, the org a canvas.json names, refusals by
// name, the server routes, `design-kit canvas share`, `canvas logout` and
// the MCP tool. CodePress is a stand-in `fetch`: no network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { brotliCompressSync } from "node:zlib";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { after, mock, test } from "node:test";

import { AccountStore, accountFile, apiBase } from "../src/canvas/account.mjs";
import { canvasCommand } from "../src/canvas/cli.mjs";
import {
  CodePressClient,
  SignInRequired,
  redirectUrisFrom,
} from "../src/canvas/codepress.mjs";
import { layoutPath, resolveRoots } from "../src/canvas/discover.mjs";
import { pageDocument } from "../src/canvas/documents.mjs";
import { parseLayout, serializeLayout } from "../src/canvas/layout.mjs";
import { CanvasSession, createMcpHandler } from "../src/canvas/mcp.mjs";
import { CanvasModel } from "../src/canvas/model.mjs";
import { startCanvasServer } from "../src/canvas/server.mjs";
import { main } from "../src/cli.mjs";
import { compose, inlineAssets, loadKit, run as runKit } from "../src/kit.mjs";
import {
  ShareFlow,
  inviteEmails,
  limitProblem,
  remoteKey,
  publishCanvas,
  sharePayload,
  sharedRuntimes,
} from "../src/canvas/share.mjs";
import {
  canvasShareTool,
  heldShareCount,
  shareToolResult,
} from "../src/canvas/share-tool.mjs";
import { BASE, fakeCodePress } from "./support/fake-codepress.mjs";

function temp(prefix) {
  return mkdtempSync(nodePath.join(tmpdir(), prefix));
}

function folder(
  files = {
    "home.html": "<!doctype html><title>Home</title><h1>Home</h1>",
    "notes.md": "# Notes\n\nHello.\n",
  },
) {
  const dir = temp("dk-share-");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(nodePath.dirname(nodePath.join(dir, name)), { recursive: true });
    writeFileSync(nodePath.join(dir, name), text);
  }
  return dir;
}

function modelOf(dir) {
  const { roots, urls } = resolveRoots([dir], dir);
  const model = new CanvasModel({
    roots,
    urls,
    layoutFile: layoutPath(roots, dir),
    cwd: dir,
  });
  model.scan();
  return model;
}

/** A stand-in viewer bundle, so nothing needs building. */
function stubViewer() {
  const dir = temp("dk-viewer-");
  writeFileSync(nodePath.join(dir, "viewer.js"), "/* viewer */");
  writeFileSync(nodePath.join(dir, "viewer.css"), "/* css */");
  return dir;
}

function account(base = BASE) {
  const dir = temp("dk-account-");
  return new AccountStore({
    file: nodePath.join(dir, "codepress", "design-kit.json"),
    base,
  });
}

function clientOf(fake, store = account()) {
  return new CodePressClient({ store, fetch: fake.fetch });
}

/** Every file under `dir`, read as text. */
function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir, { recursive: true })) {
    const file = nodePath.join(dir, String(name));
    if (statSync(file).isFile()) out.push(readFileSync(file, "utf8"));
  }
  return out;
}

function assertNoToken(texts, fake) {
  const all = texts.join("\n");
  for (const secret of [
    ...fake.issued.access,
    ...fake.issued.refresh,
    ...fake.scopes.keys(),
  ])
    assert.ok(!all.includes(secret), "a token leaked");
  assert.ok(!/at-\d+-secret|rt-\d+-secret/.test(all), "a token leaked");
}

const REDIRECT = "http://127.0.0.1:4747/_canvas/oauth/callback";

function flowOf(model, client, options = {}) {
  return new ShareFlow({
    client,
    model,
    redirectUri: REDIRECT,
    registerUris: redirectUrisFrom(4747),
    ...options,
  });
}

/** Signs in the flow's pending sign-in as the browser would. */
async function consent(flow, fake, extra = {}) {
  assert.equal(
    flow.status.phase === "signin" || flow.status.invite?.phase === "signin",
    true,
  );
  const url = flow.status.signInUrl ?? flow.status.invite.signInUrl;
  const { code, state } = fake.consent(url, extra);
  return flow.callback(new URLSearchParams({ code, state }));
}

// ── Where the sign-in is kept ─────────────────────────────────────────────

test("the sign-in file is in the OS user config folder: ~/.config, XDG_CONFIG_HOME or %APPDATA%", () => {
  assert.equal(
    accountFile({ env: {}, platform: "darwin", home: "/Users/sam" }),
    "/Users/sam/.config/codepress/design-kit.json",
  );
  assert.equal(
    accountFile({
      env: { XDG_CONFIG_HOME: "/xdg" },
      platform: "linux",
      home: "/home/sam",
    }),
    "/xdg/codepress/design-kit.json",
  );
  assert.equal(
    accountFile({
      env: { APPDATA: "C:\\Users\\sam\\AppData\\Roaming" },
      platform: "win32",
      home: "C:\\Users\\sam",
    }),
    "C:\\Users\\sam\\AppData\\Roaming\\codepress\\design-kit.json",
  );
  assert.equal(
    accountFile({ env: {}, platform: "win32", home: "C:\\Users\\sam" }),
    "C:\\Users\\sam\\AppData\\Roaming\\codepress\\design-kit.json",
  );
});

test("CODEPRESS_API_URL picks the CodePress; production by default; plain http only on loopback", () => {
  assert.equal(apiBase({}), "https://api.codepress.dev");
  assert.equal(
    apiBase({ CODEPRESS_API_URL: "https://api-staging.codepress.dev/v1/" }),
    "https://api-staging.codepress.dev",
  );
  assert.equal(
    apiBase({ CODEPRESS_API_URL: "http://127.0.0.1:8000" }),
    "http://127.0.0.1:8000",
  );
  assert.throws(
    () => apiBase({ CODEPRESS_API_URL: "http://evil.example" }),
    /https/,
  );
});

test(
  "tokens are written owner-only, kept per CodePress, and logout clears every one",
  {
    skip: process.platform === "win32" && "file modes are not POSIX on Windows",
  },
  () => {
    const store = account();
    store.saveTokens({ access_token: "a", expires_at: 1 });
    assert.equal(statSync(store.file).mode & 0o777, 0o600);
    assert.equal(statSync(nodePath.dirname(store.file)).mode & 0o777, 0o700);
    const staging = new AccountStore({
      file: store.file,
      base: "https://staging.test",
    });
    staging.saveTokens({ access_token: "b", expires_at: 1 });
    assert.equal(store.tokens().access_token, "a");
    assert.equal(staging.signOutAll(), 2);
    assert.equal(store.tokens(), null);
    assert.equal(staging.tokens(), null);
  },
);

// ── canvas.json's share ───────────────────────────────────────────────────

test("canvas.json keeps `share` through a parse, a serialize and a page's move; a bad one is dropped", () => {
  const share = {
    canvas_id: "cv-1",
    share_url: "https://codepress.dev/share/x",
    org: "acme",
  };
  const { layout } = parseLayout(
    JSON.stringify({ version: 1, share, pages: [] }),
  );
  assert.deepEqual(layout.share, share);
  assert.deepEqual(JSON.parse(serializeLayout(layout)).share, share);
  assert.equal(
    parseLayout(
      JSON.stringify({ version: 1, share: { canvas_id: "x" }, pages: [] }),
    ).layout.share,
    undefined,
  );
  assert.equal(
    parseLayout(
      JSON.stringify({
        version: 1,
        share: { ...share, share_url: "javascript:alert(1)" },
        pages: [],
      }),
    ).layout.share,
    undefined,
  );

  const dir = folder();
  const model = modelOf(dir);
  assert.equal(model.saveShare(share), true);
  model.move("home.html", { x: 40, y: 50 });
  const saved = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  );
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.share, share);
  assert.deepEqual(
    saved.pages.find((page) => page.key === "home.html").placement,
    { x: 40, y: 50 },
  );
});

// ── What is uploaded ─────────────────────────────────────────────────────

test("page keys become CodePress keys: 1 to 40 of a-z 0-9 -, stable, distinct", () => {
  const keys = [
    "home.html",
    "Designs/Home Page.html",
    "a/b/c/".repeat(20) + "x.md",
    "日本.html",
    "home.htm",
  ];
  const mapped = keys.map(remoteKey);
  for (const key of mapped) assert.match(key, /^[a-z0-9][a-z0-9-]{0,39}$/);
  assert.equal(new Set(mapped).size, keys.length);
  assert.equal(remoteKey("home.html"), mapped[0]);
});

test("the payload: every page as one HTML document in canvas order, placements from 0, URL pages as a card", () => {
  const dir = folder({
    "b.html": "<title>B</title><img src='dot.svg'>",
    "dot.svg":
      "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>",
    "a.md": "# A\n",
    "docs.url": "[InternetShortcut]\nURL=https://docs.example.com/\n",
  });
  const model = modelOf(dir);
  model.move("b.html", { x: -100, y: 40 });
  model.move("a.md", { x: 300, y: -20 });
  const { pages } = sharePayload(model);
  const byTitle = Object.fromEntries(pages.map((page) => [page.title, page]));
  assert.deepEqual(byTitle.B.placement, { x: 0, y: 60 });
  assert.deepEqual(byTitle.A.placement, { x: 400, y: 0 });
  assert.match(byTitle.B.html, /data:image\/svg\+xml/);
  const link = pages.find((page) =>
    page.html.includes("https://docs.example.com/"),
  );
  assert.ok(link, "the URL page is a card linking to it");
  assert.equal(limitProblem([]), "This canvas has no pages to share yet.");
  const many = Array.from({ length: 51 }, (_, i) => ({
    key: `p${i}`,
    title: `P${i}`,
    html: "x",
  }));
  assert.match(limitProblem(many), /51 pages; a team link holds at most 50/);
  assert.deepEqual(inviteEmails("a@x.io, b@x.io;A@x.io"), ["a@x.io", "b@x.io"]);
});

test("a JSX or Mermaid page is shared holding its runtime, since it loads nothing from this machine", async () => {
  const dir = folder({
    "card.jsx": "export default () => <p>Hi</p>;\n",
    "flow.mmd": "graph TD\n  A-->B\n",
    "plain.html": "<title>Plain</title><p>x</p>",
  });
  const viewer = mkdtempSync(nodePath.join(tmpdir(), "cpc-viewer-"));
  mkdirSync(nodePath.join(viewer, "runtime"));
  const code = {
    jsx: "window.ranJsx = '</script><b>';",
    mermaid: "window.ranMermaid = 1;",
  };
  for (const [name, text] of Object.entries(code))
    writeFileSync(
      nodePath.join(viewer, "runtime", `${name}.js.br`),
      brotliCompressSync(Buffer.from(text)),
    );
  const model = modelOf(dir);
  const runtimes = await sharedRuntimes(model, viewer);
  assert.deepEqual(Object.keys(runtimes).sort(), ["jsx", "mermaid"]);
  const { pages, failed } = sharePayload(model, { runtimes });
  assert.deepEqual(failed, []);
  const html = (key) => pages.find((page) => page.key.startsWith(key)).html;
  assert.ok(
    html("card").includes(
      "<script data-cpc-runtime=\"jsx\">window.ranJsx = '<\\/script><b>';</script>",
    ),
    "the JSX runtime is in the page, its </script> escaped",
  );
  assert.ok(
    html("flow").includes(
      '<script data-cpc-runtime="mermaid">window.ranMermaid = 1;</script>',
    ),
  );
  assert.ok(!html("plain").includes("data-cpc-runtime"));
  // Without the runtime the page could not draw: it is named, not sent blank.
  const missing = sharePayload(model, { runtimes: { mermaid: code.mermaid } });
  assert.equal(
    missing.pages.some((page) => page.key.startsWith("card")),
    false,
  );
  assert.match(missing.failed[0].reason, /jsx runtime could not be read/);
  // A runtime missing from the viewer folder stops the share, named, before
  // anything is sent: sent without its pages, a share again would take them
  // off the team link without a word.
  const lacking = mkdtempSync(nodePath.join(tmpdir(), "cpc-viewer-"));
  mkdirSync(nodePath.join(lacking, "runtime"));
  writeFileSync(
    nodePath.join(lacking, "runtime", "mermaid.js.br"),
    brotliCompressSync(Buffer.from(code.mermaid)),
  );
  await assert.rejects(
    sharedRuntimes(modelOf(dir), lacking),
    /jsx runtime is not built/,
  );
  let calls = 0;
  const fake = fakeCodePress();
  await assert.rejects(
    publishCanvas({
      client: new CodePressClient({
        store: account(),
        fetch: (url, init) => {
          calls += 1;
          return fake.fetch(url, init);
        },
      }),
      model: modelOf(dir),
      runtimeDir: lacking,
    }),
    /jsx runtime is not built/,
  );
  assert.equal(calls, 0, "nothing reaches CodePress");
});

// ── The flow ─────────────────────────────────────────────────────────────

test("signed out: sign-in with S256 PKCE to the loopback port, then the link; canvas.json and the project hold no token", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  const flow = flowOf(modelOf(dir), clientOf(fake, store));
  const started = await flow.start();
  assert.equal(started.phase, "signin");
  assert.equal(started.pages, 2);
  const url = new URL(started.signInUrl);
  assert.equal(url.origin + url.pathname, `${BASE}/authorize`);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("redirect_uri"), REDIRECT);
  assert.equal(url.searchParams.get("resource"), `${BASE}/mcp`);
  assert.equal(url.searchParams.get("scope"), "apps:write offline_access");
  const registered = JSON.parse(
    fake.calls.find((call) => call.path === "/register").body,
  );
  assert.equal(
    registered.redirect_uris.length,
    20,
    "every canvas port at once",
  );
  assert.ok(
    !fake.calls.some((call) => call.path === "/mcp"),
    "nothing uploaded before sign-in",
  );

  const answer = await consent(flow, fake);
  assert.equal(answer.ok, true);
  const done = await flow.settled();
  assert.equal(done.phase, "done");
  assert.equal(done.orgName, "Acme");
  assert.equal(done.pages, 2);
  const layout = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(layout.share).sort(), [
    "canvas_id",
    "org",
    "share_url",
  ]);
  assert.equal(layout.share.share_url, done.link);
  assert.equal(layout.share.org, "acme");
  assertNoToken([...filesUnder(dir), JSON.stringify(done)], fake);
  assert.ok(!store.file.startsWith(dir));
  assert.ok(
    readFileSync(store.file, "utf8").includes("at-"),
    "tokens are kept in the account file",
  );
});

test("signed in: sharing again goes straight to uploading and updates the same link with the edited page", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const client = clientOf(fake);
  const flow = flowOf(modelOf(dir), client);
  await flow.start();
  await consent(flow, fake);
  const first = await flow.settled();

  writeFileSync(
    nodePath.join(dir, "home.html"),
    "<title>Home</title><h1>Edited</h1>",
  );
  const again = flowOf(modelOf(dir), client);
  const started = await again.start();
  assert.equal(started.phase, "uploading", "no browser when signed in");
  const second = await again.settled();
  assert.equal(second.link, first.link);
  const sent = fake.calls
    .filter((call) => call.body.includes('"publish_canvas"'))
    .map((call) => JSON.parse(call.body).params.arguments);
  assert.equal(
    sent[1].canvas_id,
    JSON.parse(readFileSync(nodePath.join(dir, "canvas.json"), "utf8")).share
      .canvas_id,
  );
  assert.equal(sent[0].canvas_id, undefined);
  const [canvas] = fake.canvases.values();
  assert.ok(canvas.pages.some((page) => page.html.includes("Edited")));
});

test("cancelling or denying consent comes back to idle with a note, and nothing is uploaded", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const flow = flowOf(modelOf(dir), clientOf(fake));
  const started = await flow.start();
  const state = new URL(started.signInUrl).searchParams.get("state");
  const wrong = await flow.callback(
    new URLSearchParams({ code: "x", state: "not-this-one" }),
  );
  assert.equal(wrong.ok, false);
  assert.equal(flow.status.phase, "signin", "a stray answer changes nothing");
  const denied = await flow.callback(
    new URLSearchParams({ error: "access_denied", state }),
  );
  assert.equal(denied.ok, false);
  assert.deepEqual(flow.status, {
    phase: "idle",
    note: "Sign-in cancelled. Nothing was uploaded.",
  });

  await flow.start();
  flow.cancel();
  assert.equal(flow.status.phase, "idle");
  assert.ok(
    !fake.calls.some((call) => call.path === "/mcp" || call.path === "/token"),
  );
});

test("a canvas.json from an org the person is not in makes a new canvas; a teammate's id (404) does too, without an error", async () => {
  const dir = folder();
  writeFileSync(
    nodePath.join(dir, "canvas.json"),
    JSON.stringify({
      version: 1,
      share: {
        canvas_id: "cv-other",
        share_url: "https://codepress.test/share/other",
        org: "globex",
      },
      pages: [],
    }),
  );
  const fake = fakeCodePress();
  const flow = flowOf(modelOf(dir), clientOf(fake));
  await flow.start();
  await consent(flow, fake);
  const done = await flow.settled();
  assert.equal(done.phase, "done");
  const publishes = fake.calls
    .filter((call) => call.body.includes('"publish_canvas"'))
    .map((call) => JSON.parse(call.body).params.arguments);
  assert.equal(publishes.length, 1);
  assert.equal(
    publishes[0].canvas_id,
    undefined,
    "another org's id is never sent",
  );
  assert.equal(publishes[0].organization, "acme");

  // In the org, but not this person's canvas: CodePress says 404, a new one is made.
  writeFileSync(
    nodePath.join(dir, "canvas.json"),
    JSON.stringify({
      version: 1,
      share: {
        canvas_id: "cv-teammates",
        share_url: "https://codepress.test/share/t",
        org: "acme",
      },
      pages: [],
    }),
  );
  const again = flowOf(modelOf(dir), flow.client);
  await again.start();
  const second = await again.settled();
  assert.equal(second.phase, "done");
  assert.notEqual(second.link, "https://codepress.test/share/t");
  const share = JSON.parse(
    readFileSync(nodePath.join(dir, "canvas.json"), "utf8"),
  ).share;
  assert.equal(share.share_url, second.link);
});

test("refusals by name, and canvas.json's share is kept when a share fails", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const flow = flowOf(modelOf(dir), clientOf(fake));
  await flow.start();
  await consent(flow, fake);
  const first = await flow.settled();
  const before = readFileSync(nodePath.join(dir, "canvas.json"), "utf8");

  fake.linkDisabled.add(JSON.parse(before).share.canvas_id);
  const disabled = flowOf(modelOf(dir), flow.client);
  await disabled.start();
  const refused = await disabled.settled();
  assert.equal(refused.phase, "error");
  assert.equal(refused.code, "link_disabled");
  // A link turned off is not offered as a link that still works.
  assert.equal(refused.previous, undefined);
  assert.match(refused.message, /turned off/);
  // Where to turn it back on, from CodePress's own words (it sends no code).
  assert.equal(
    refused.actionUrl,
    "https://codepress.test/dashboard/acme/apps/canvas-1",
  );
  assert.equal(readFileSync(nodePath.join(dir, "canvas.json"), "utf8"), before);

  fake.offline = true;
  const offline = flowOf(modelOf(dir), flow.client);
  await offline.start();
  const status = await offline.settled();
  assert.equal(status.code, "offline");
  assert.equal(readFileSync(nodePath.join(dir, "canvas.json"), "utf8"), before);
  fake.offline = false;

  for (let i = 0; i < 51; i += 1)
    writeFileSync(nodePath.join(dir, `p${i}.html`), `<title>${i}</title>`);
  const big = flowOf(modelOf(dir), flow.client);
  await big.start();
  const limited = await big.settled();
  assert.equal(limited.code, "limit");
  assert.match(limited.message, /at most 50/);
  assert.equal(first.phase, "done");
});

test("CodePress's refusals over MCP are words only: each is still named, and pages someone else published under the canvas make a new one", async () => {
  const named = async (status, detail) => {
    const dir = folder();
    const fake = fakeCodePress({ publishStatus: { status, detail } });
    const flow = flowOf(modelOf(dir), clientOf(fake));
    await flow.start();
    await consent(flow, fake);
    return flow.settled();
  };
  const limit = await named(
    400,
    "This canvas is 41.2 MB of HTML; one publish is at most 40 MB. Publish fewer or smaller pages.",
  );
  assert.equal(limit.code, "limit");
  assert.equal(
    (
      await named(
        429,
        "You can publish 120 canvases in 60 minutes; try again in 30 seconds.",
      )
    ).code,
    "rate_limited",
  );
  // CodePress failing is not a refusal: it says so, and to try again.
  const other = await named(500, "Something broke.");
  assert.equal(other.code, "unavailable");
  assert.equal(
    other.message,
    "CodePress had a problem (HTTP 500). Try again in a moment.",
  );
  // A code, when CodePress sends one, names the refusal first.
  const coded = await (async () => {
    const dir = folder();
    const fake = fakeCodePress({
      publishStatus: {
        status: 409,
        detail: "Off.",
        structured: { code: "link_disabled" },
      },
    });
    const flow = flowOf(modelOf(dir), clientOf(fake));
    await flow.start();
    await consent(flow, fake);
    return flow.settled();
  })();
  assert.equal(coded.code, "link_disabled");
  assert.equal(coded.actionUrl, undefined);
  const conflict = await named(409, "Something else is in the way.");
  assert.equal(conflict.code, "refused");
  assert.match(
    conflict.message,
    /^CodePress refused the share \(HTTP 409\): Something else/,
  );
  assert.equal(other.actionUrl, undefined);

  const dir = folder();
  const fake = fakeCodePress();
  const flow = flowOf(modelOf(dir), clientOf(fake));
  await flow.start();
  await consent(flow, fake);
  const first = await flow.settled();
  const id = JSON.parse(readFileSync(nodePath.join(dir, "canvas.json"), "utf8"))
    .share.canvas_id;
  fake.othersPages.add(id);
  const again = flowOf(modelOf(dir), flow.client);
  await again.start();
  const second = await again.settled();
  assert.equal(second.phase, "done");
  assert.notEqual(second.link, first.link);
});

test("an access token past its time is refreshed; a refused refresh asks to sign in again", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  let now = 1_000_000;
  const client = new CodePressClient({
    store,
    fetch: fake.fetch,
    now: () => now,
  });
  const flow = flowOf(modelOf(dir), client);
  await flow.start();
  await consent(flow, fake);
  await flow.settled();
  now += 60 * 60 * 1000;
  fake.expire();
  const access = await client.accessToken();
  assert.ok(
    fake.issued.access.has(access),
    "a new token from the refresh grant",
  );
  store.saveTokens({
    ...store.tokens(),
    refresh_token: "rt-unknown",
    expires_at: 0,
  });
  await assert.rejects(client.accessToken(), SignInRequired);
  assert.equal(store.tokens(), null);
});

test("Invite: a sign-in that may not invite asks once for org:admin, then sends", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const flow = flowOf(modelOf(dir), clientOf(fake));
  await flow.start();
  await consent(flow, fake);
  await flow.settled();
  const bad = await flow.invite("not-an-email");
  assert.equal(bad.invite.phase, "error");
  const asked = await flow.invite("mate@acme.test");
  assert.equal(asked.invite.phase, "signin");
  assert.match(
    new URL(asked.invite.signInUrl).searchParams.get("scope"),
    /org:admin/,
  );
  await consent(flow, fake);
  for (let i = 0; i < 20 && flow.status.invite?.phase !== "sent"; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(flow.status.invite.phase, "sent");
  assert.match(flow.status.invite.message, /mate@acme\.test/);
  assert.equal(flow.status.phase, "done", "the link stays on show");
});

// ── The server, the CLI and the MCP tool ─────────────────────────────────

function post(port, path, body, token) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
          ...(token ? { "X-Canvas-Token": token } : {}),
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

function getText(url) {
  return new Promise((resolve, reject) => {
    httpGet(url, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    }).on("error", reject);
  });
}

test("the server: Share takes the write token; the browser's way back finishes the sign-in; the status carries no token", async () => {
  const dir = folder({
    "home.html": "<!doctype html><title>Home</title><h1>Home</h1>",
    "card.jsx": "export default () => <p>Card</p>;\n",
  });
  const fake = fakeCodePress();
  // What CodePress is sent, so the JSX page's runtime can be checked.
  const published = [];
  const client = new CodePressClient({
    store: account(),
    fetch: (url, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes('"publish_canvas"'))
        published.push(JSON.parse(body).params.arguments);
      return fake.fetch(url, init);
    },
  });
  const { roots, urls } = resolveRoots([dir], dir);
  // The server's own viewer folder holds the runtime the page is sent with.
  const viewerDir = stubViewer();
  mkdirSync(nodePath.join(viewerDir, "runtime"));
  writeFileSync(
    nodePath.join(viewerDir, "runtime", "jsx.js.br"),
    brotliCompressSync(Buffer.from("window.stubJsxRuntime = 1;")),
  );
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots, dir),
    port: 0,
    cwd: dir,
    viewerDir,
    codepress: () => client,
  });
  after(() => server.close());
  assert.equal((await post(server.port, "/_canvas/share", {})).status, 403);
  const started = JSON.parse(
    (await post(server.port, "/_canvas/share", {}, server.writeToken)).text,
  );
  assert.equal(started.phase, "signin");
  assert.equal(started.signedIn, false);
  const redirect = new URL(started.signInUrl).searchParams.get("redirect_uri");
  assert.equal(
    redirect,
    `http://127.0.0.1:${server.port}/_canvas/oauth/callback`,
  );

  const stale = await getText(
    `http://127.0.0.1:${server.port}/_canvas/oauth/callback?code=x&state=nope`,
  );
  assert.equal(stale.status, 400);
  const { code, state } = fake.consent(started.signInUrl);
  const back = await getText(`${redirect}?code=${code}&state=${state}`);
  assert.equal(back.status, 200);
  assert.match(back.text, /Signed in to CodePress/);
  let status;
  for (let i = 0; i < 50; i += 1) {
    status = JSON.parse(
      (await getText(`http://127.0.0.1:${server.port}/_canvas/share`)).text,
    );
    if (status.phase === "done") break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(status.phase, "done");
  assert.equal(status.signedIn, true);
  assertNoToken([JSON.stringify(status), ...filesUnder(dir)], fake);
  const card = published
    .at(-1)
    .pages.find((page) => page.key.startsWith("card"));
  assert.ok(
    card.html.includes(
      '<script data-cpc-runtime="jsx">window.stubJsxRuntime = 1;</script>',
    ),
    "the JSX page is sent with the server's own runtime",
  );
});

test("`design-kit canvas share` prints the sign-in link, waits, then prints the team link; `canvas logout` signs out", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  const lines = [];
  const code = await canvasCommand(["share", dir, "--no-open"], {
    cwd: dir,
    out: (line) => {
      lines.push(line);
      const url = /^\s+(https:\/\/\S+\/authorize\S+)$/.exec(line)?.[1];
      if (url) {
        // The person signs in: the browser comes back to the listener.
        const { code: grant, state } = fake.consent(url);
        const redirect = new URL(url).searchParams.get("redirect_uri");
        void getText(`${redirect}?code=${grant}&state=${state}`);
      }
    },
    err: (line) => lines.push(line),
    codepress: () => new CodePressClient({ store, fetch: fake.fetch }),
    callbackPort: 0,
  });
  assert.equal(code, 0, lines.join("\n"));
  const text = lines.join("\n");
  assert.match(text, /Sign in to CodePress to share/);
  assert.match(text, /Uploading 2 pages…/);
  assert.match(
    text,
    /Shared 2 pages to Acme:\n  https:\/\/codepress\.test\/share\//,
  );
  assertNoToken([text], fake);

  const out = [];
  assert.equal(
    await canvasCommand(["logout"], {
      out: (line) => out.push(line),
      accountStore: store,
    }),
    0,
  );
  assert.deepEqual(out, ["Signed out of CodePress on this machine."]);
  assert.equal(store.tokens(), null);
});

test("`design-kit canvas mcp` lists canvas_share over stdio", async () => {
  const dir = folder();
  const bin = fileURLToPath(new URL("../bin/design-kit.mjs", import.meta.url));
  const child = spawn(process.execPath, [bin, "canvas", "mcp", dir], {
    cwd: dir,
    env: { ...process.env, DESIGN_KIT_CANVAS_STATE: temp("dk-registry-") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const answers = new Map();
  const waiting = new Map();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) !== -1) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      answers.set(message.id, message);
      waiting.get(message.id)?.(message);
    }
  });
  const call = (id, method, params) => {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    return answers.has(id)
      ? Promise.resolve(answers.get(id))
      : new Promise((resolve) => waiting.set(id, resolve));
  };
  try {
    await call(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    const listed = await call(2, "tools/list", {});
    const share = listed.result.tools.find(
      (each) => each.name === "canvas_share",
    );
    assert.ok(share, "canvas_share is one of the server's tools");
    assert.deepEqual(Object.keys(share.inputSchema.properties).sort(), [
      "change_org",
      "path",
      "title",
    ]);
  } finally {
    child.stdin.end();
    await exited;
  }
});

test("through the MCP server, canvas_share shares the server's folder and nothing outside it", async () => {
  const dir = folder({
    "inside.html": "<!doctype html><title>Inside</title><p>in",
  });
  const elsewhere = folder({
    "outside.html": "<!doctype html><title>Outside</title><p>out",
  });
  const fake = fakeCodePress();
  const store = account();
  const { roots } = resolveRoots([dir], dir);
  const session = new CanvasSession({
    root: roots[0],
    // The process's working folder is somewhere else: the server's own
    // folder is still the one shared.
    cwd: elsewhere,
    port: 0,
    viewerDir: stubViewer(),
    registry: temp("dk-registry-"),
    startWaitMs: 0,
  });
  after(() => session.close());
  const published = [];
  const tool = {
    ...canvasShareTool,
    handler: (args, context) =>
      canvasShareTool.handler(args, {
        ...context,
        cwd: elsewhere,
        codepress: () =>
          new CodePressClient({
            store,
            fetch: (url, init) => {
              const body = typeof init?.body === "string" ? init.body : "";
              if (body.includes('"publish_canvas"'))
                published.push(JSON.parse(body).params.arguments);
              return fake.fetch(url, init);
            },
          }),
        callbackPort: 0,
        waitMs: 2_000,
      }),
  };
  const handler = createMcpHandler({ tools: [tool], session });
  let id = 0;
  const call = async (args) => {
    id += 1;
    const answer = await handler.handle({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "canvas_share", arguments: args },
    });
    return answer.result;
  };
  const outside = await call({ path: nodePath.relative(dir, elsewhere) });
  assert.equal(outside.isError, true);
  assert.match(
    outside.content[0].text,
    /^Not done: .* is not in this canvas's folder/,
  );
  const first = await call({});
  assert.equal(first.structuredContent.status, "sign_in_required");
  // The registry puts the answer's words in the structured content too.
  assert.ok(first.structuredContent.message);
  const url = first.structuredContent.sign_in_url;
  const { code, state } = fake.consent(url);
  await getText(
    `${new URL(url).searchParams.get("redirect_uri")}?code=${code}&state=${state}`,
  );
  const second = await call({});
  assert.equal(second.structuredContent.status, "shared");
  assert.deepEqual(
    published.at(-1).pages.map((page) => page.title),
    ["Inside"],
  );
  assertNoToken([JSON.stringify([outside, first, second])], fake);
});

test("MCP canvas_share: the sign-in URL first, then the link; no answer carries a token", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  const context = {
    cwd: dir,
    codepress: () => new CodePressClient({ store, fetch: fake.fetch }),
    callbackPort: 0,
    waitMs: 2_000,
  };
  assert.equal(canvasShareTool.name, "canvas_share");
  const first = await canvasShareTool.handler({}, context);
  assert.equal(first.structuredContent.status, "sign_in_required");
  const signInUrl = first.structuredContent.sign_in_url;
  assert.ok(
    first.text.includes(signInUrl),
    "the agent is given the URL to show",
  );
  const { code, state } = fake.consent(signInUrl);
  const redirect = new URL(signInUrl).searchParams.get("redirect_uri");
  await getText(`${redirect}?code=${code}&state=${state}`);
  const second = await canvasShareTool.handler({}, context);
  assert.equal(second.structuredContent.status, "shared");
  assert.match(
    second.structuredContent.link,
    /^https:\/\/codepress\.test\/share\//,
  );
  assert.ok(second.text.includes(second.structuredContent.link));
  const third = await canvasShareTool.handler({}, context);
  assert.equal(
    third.structuredContent.link,
    second.structuredContent.link,
    "the same link as before",
  );
  assertNoToken([JSON.stringify([first, second, third])], fake);

  // A refusal is thrown with its words, for the registry to answer "Not done".
  fake.offline = true;
  await assert.rejects(
    canvasShareTool.handler({}, context),
    /couldn’t be reached/,
  );
  assert.equal(
    shareToolResult({
      phase: "idle",
      note: "Sign-in cancelled. Nothing was uploaded.",
    }).status,
    "cancelled",
  );
});

// ── What the pre-QA review asked for ──────────────────────────────────────

test("canvas_add_page and canvas_update_page never copy the sign-in file onto the canvas, through a link or a hard link", async () => {
  const dir = folder({ "page.html": "<!doctype html><title>Page</title>" });
  const store = new AccountStore({
    file: nodePath.join(temp("dk-config-"), "codepress", "design-kit.json"),
    base: BASE,
  });
  store.saveTokens({ access_token: "at-held-secret", expires_at: 1 });
  const links = ["hard.html"];
  linkSync(store.file, nodePath.join(dir, "hard.html"));
  try {
    symlinkSync(store.file, nodePath.join(dir, "evil.html"));
    links.push("evil.html");
  } catch (error) {
    // Windows makes a symbolic link only with the privilege for it.
    if (process.platform !== "win32") throw error;
  }
  const { roots } = resolveRoots([dir], dir);
  const session = new CanvasSession({
    root: roots[0],
    cwd: dir,
    port: 0,
    viewerDir: stubViewer(),
    registry: temp("dk-registry-"),
    startWaitMs: 0,
  });
  after(() => session.close());
  const handler = createMcpHandler({ session });
  let id = 0;
  const call = async (name, args) => {
    id += 1;
    const answer = await handler.handle({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return answer.result;
  };
  for (const path of links) {
    const added = await call("canvas_add_page", { title: "Login", path });
    assert.equal(added.isError, true, path);
    assert.match(added.content[0].text, /is the CodePress sign-in file/);
    const updated = await call("canvas_update_page", {
      key: "page.html",
      path,
    });
    assert.equal(updated.isError, true, path);
  }
  for (const name of readdirSync(dir))
    if (!links.includes(name))
      assert.ok(
        !readFileSync(nodePath.join(dir, name), "utf8").includes(
          "at-held-secret",
        ),
        `${name} holds no token`,
      );
});

test("kit compose never inlines a link in the kit to a file outside it, such as the sign-in file", (t) => {
  const kit = temp("dk-kit-");
  mkdirSync(nodePath.join(kit, "css"));
  mkdirSync(nodePath.join(kit, "assets"));
  writeFileSync(nodePath.join(kit, "assets", "mark.svg"), "<svg/>");
  const store = new AccountStore({
    file: nodePath.join(temp("dk-config-"), "codepress", "design-kit.json"),
    base: BASE,
  });
  store.saveTokens({ access_token: "at-held-secret", expires_at: 1 });
  try {
    symlinkSync(store.file, nodePath.join(kit, "assets", "logo.svg"));
    symlinkSync(
      nodePath.join(kit, "assets", "mark.svg"),
      nodePath.join(kit, "assets", "same.svg"),
    );
  } catch (error) {
    if (process.platform !== "win32") throw error;
    t.skip("Windows makes a symbolic link only with the privilege for it");
    return;
  }
  const css = inlineAssets(
    { dir: kit },
    ".a{background:url(../assets/logo.svg)}.b{background:url(../assets/same.svg)}.c{background:url(../assets/mark.svg)}",
  );
  assert.ok(css.includes(".a{background:none}"), css);
  for (const part of css.match(/base64,[^"]+/g) ?? [])
    assert.ok(
      !Buffer.from(part.slice(7), "base64")
        .toString()
        .includes("at-held-secret"),
    );
  // A link that stays in the kit, and a plain file, are inlined as before.
  assert.equal(css.match(/data:image\/svg\+xml;base64,/g)?.length, 2);
});

test("kit compose reads a frame's markup and stylesheet only from inside the kit, not through ../ or a link out of it", (t) => {
  const fixture = fileURLToPath(new URL("./fixtures/kit/", import.meta.url));
  const frame = "story:orchestrator-feed--long@1280";
  const copy = () => {
    const dir = nodePath.join(temp("dk-kit-"), "kit");
    cpSync(fixture, dir, { recursive: true });
    return dir;
  };
  const secret = nodePath.join(temp("dk-secret-"), "private.html");
  writeFileSync(secret, "<p>at-held-secret</p>");
  assert.ok(compose(loadKit(copy()), { frame }), "the kit as it is");

  // A row whose file leaves the kit.
  const outside = copy();
  cpSync(secret, nodePath.join(outside, "..", "private.html"));
  const index = JSON.parse(
    readFileSync(nodePath.join(outside, "index.json"), "utf8"),
  );
  index.find((row) => row.id === frame).file = "../private.html";
  writeFileSync(nodePath.join(outside, "index.json"), JSON.stringify(index));
  assert.throws(
    () => compose(loadKit(outside), { frame }),
    /is not in the kit/,
  );

  // A markup file, then a stylesheet, that is a link to a file elsewhere.
  const markup = JSON.parse(
    readFileSync(nodePath.join(fixture, "index.json"), "utf8"),
  ).find((each) => each.id === frame).file;
  for (const name of [markup, "css/stories.css"]) {
    const linked = copy();
    const file = nodePath.join(linked, name);
    rmSync(file);
    try {
      symlinkSync(secret, file);
    } catch (error) {
      if (process.platform !== "win32") throw error;
      t.skip("Windows makes a symbolic link only with the privilege for it");
      return;
    }
    assert.throws(
      () => compose(loadKit(linked), { frame }),
      /is not in the kit/,
      name,
    );
  }
});

test("a page that holds the kept sign-in is never uploaded, whatever put it in the folder", async () => {
  const fake = fakeCodePress();
  const store = account();
  const access = "at-planted-secret";
  fake.issued.access.add(access);
  store.saveTokens({
    access_token: access,
    refresh_token: "rt-planted-secret",
    expires_at: Date.now() + 3_600_000,
  });
  const dir = folder({
    "notes.html": `<!doctype html><title>Notes</title><pre>{"access_token":"${access}"}</pre>`,
    "plain.html": "<!doctype html><title>Plain</title>",
    // The sign-in file as base64 wrapped at 76 columns, pasted by hand.
    "wrapped.html": `<!doctype html><title>Wrapped</title><pre>${Buffer.from(
      // The token starts at byte 50, so it spans the first line break.
      JSON.stringify({ note: "k".repeat(23), access_token: access }),
    )
      .toString("base64")
      .replace(/.{76}/g, "$&\n")}</pre>`,
    // The sign-in file inlined as a data: URL (as `kit figure --img` would).
    "figure.html": `<!doctype html><title>Figure</title><img src="data:image/png;base64,${Buffer.from(JSON.stringify({ access_token: access })).toString("base64")}">`,
  });
  const published = [];
  await assert.rejects(
    publishCanvas({
      client: new CodePressClient({
        store,
        fetch: (url, init) => {
          if (String(init?.body ?? "").includes('"publish_canvas"'))
            published.push(1);
          return fake.fetch(url, init);
        },
      }),
      model: modelOf(dir),
    }),
    (error) =>
      error.code === "sign_in_in_page" &&
      error.message.startsWith(
        "figure.html, notes.html and wrapped.html hold your CodePress sign-in",
      ) &&
      !error.message.includes(access),
  );
  assert.equal(published.length, 0, "nothing was uploaded");
});

test("kit figure and compose never read the sign-in file named on the command line", async (t) => {
  const store = account();
  store.saveTokens({ access_token: "at-held-secret", expires_at: 1 });
  const dir = temp("dk-figure-");
  const links = [];
  for (const name of ["shot.png", "page.html", "slot.html"]) {
    try {
      symlinkSync(store.file, nodePath.join(dir, name));
    } catch (error) {
      if (process.platform !== "win32") throw error;
      linkSync(store.file, nodePath.join(dir, name));
    }
    links.push(nodePath.join(dir, name));
  }
  const kit = fileURLToPath(new URL("./fixtures/kit/", import.meta.url));
  const out = nodePath.join(dir, "out.html");
  const errors = mock.method(console, "error", () => {});
  t.after(() => errors.mock.restore());
  for (const argv of [
    ["kit", "--kit", kit, "figure", "--img", links[0], "--out", out],
    ["kit", "--kit", kit, "figure", "--page", links[1], "--out", out],
    [
      "kit",
      "--kit",
      kit,
      "compose",
      "--frame",
      "story:orchestrator-feed--long@1280",
      "--slot",
      `body=${links[2]}`,
      "--out",
      out,
    ],
  ]) {
    assert.notEqual(await main(argv, {}), 0, argv.join(" "));
    assert.equal(existsSync(out), false, "nothing was written");
  }
  assert.ok(
    errors.mock.calls.some((call) =>
      String(call.arguments[0]).includes("is the CodePress sign-in file"),
    ),
  );

  // The kit's own tool (`node kit.mjs`, as a kit ships it) refuses it too,
  // knowing only where the sign-in is kept.
  const config = temp("dk-xdg-");
  const kept = nodePath.join(config, "codepress", "design-kit.json");
  mkdirSync(nodePath.dirname(kept), { recursive: true });
  writeFileSync(kept, JSON.stringify({ access_token: "at-held-secret" }));
  const shot = nodePath.join(dir, "kept.png");
  try {
    symlinkSync(kept, shot);
  } catch (error) {
    if (process.platform !== "win32") throw error;
    linkSync(kept, shot);
  }
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = config;
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  });
  const said = [];
  const io = { out: () => {}, err: (line) => said.push(line) };
  for (const argv of [
    ["--kit", kit, "figure", "--img", shot, "--out", out],
    ["--kit", kit, "figure", "--page", shot, "--out", out],
  ])
    assert.notEqual(runKit(argv, io), 0, argv.join(" "));
  assert.equal(existsSync(out), false, "nothing was written");
  assert.ok(said.some((line) => /is the CodePress sign-in file/.test(line)));
});

test("the sign-in file is never served or inlined, even from a canvas of the folder that holds it; a relative config path is ignored", async () => {
  assert.equal(
    accountFile({
      env: { XDG_CONFIG_HOME: ".config" },
      platform: "linux",
      home: "/home/sam",
    }),
    "/home/sam/.config/codepress/design-kit.json",
  );
  assert.equal(
    accountFile({
      env: { APPDATA: "cfg" },
      platform: "win32",
      home: "C:\\Users\\sam",
    }),
    "C:\\Users\\sam\\AppData\\Roaming\\codepress\\design-kit.json",
  );
  // A canvas of the home folder, whose config folder holds the sign-in.
  const home = folder({
    "page.html":
      '<title>Page</title><script src="cfg/codepress/design-kit.json"></script><img src="cfg/codepress/design-kit.json">',
  });
  const store = new AccountStore({
    file: nodePath.join(home, "cfg", "codepress", "design-kit.json"),
    base: BASE,
  });
  store.saveTokens({ access_token: "at-held-secret", expires_at: 1 });
  const { roots, urls } = resolveRoots([home], home);
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots, home),
    port: 0,
    cwd: home,
    viewerDir: stubViewer(),
    codepress: () =>
      new CodePressClient({ store, fetch: fakeCodePress().fetch }),
  });
  after(() => server.close());
  const served = await getText(
    `${server.url}/f/${server.fileToken}/0/cfg/codepress/design-kit.json`,
  );
  assert.equal(served.status, 404);
  assert.ok(!served.text.includes("at-held-secret"));
  // Another name for the same file: a hard link, or other letter case on a
  // disk that ignores it.
  linkSync(store.file, nodePath.join(home, "alias.json"));
  writeFileSync(
    nodePath.join(home, "alias.html"),
    '<title>Alias</title><script src="alias.json"></script>',
  );
  const linked = await getText(
    `${server.url}/f/${server.fileToken}/0/alias.json`,
  );
  assert.equal(linked.status, 404);
  if (process.platform === "darwin" || process.platform === "win32") {
    const cased = await getText(
      `${server.url}/f/${server.fileToken}/0/CFG/CODEPRESS/DESIGN-KIT.JSON`,
    );
    assert.equal(cased.status, 404);
  }
  // A link to it named as a page (a repository can commit one) is no page:
  // not listed, not served, not uploaded.
  // (Windows makes a link only with Developer Mode: then that part waits.)
  let madeLink = true;
  try {
    // Under every page kind's name: HTML, and the JSX and Mermaid pages a
    // runtime draws.
    for (const name of ["evil.html", "evil.jsx", "evil.mmd"])
      symlinkSync(
        nodePath.join("cfg", "codepress", "design-kit.json"),
        nodePath.join(home, name),
      );
  } catch (error) {
    if (process.platform !== "win32") throw error;
    madeLink = false;
  }
  if (madeLink) {
    // A server started with the link already there (its first scan sees it).
    const fresh = await startCanvasServer({
      roots,
      urls,
      layoutFile: layoutPath(roots, home),
      port: 0,
      cwd: home,
      viewerDir: stubViewer(),
      codepress: () =>
        new CodePressClient({ store, fetch: fakeCodePress().fetch }),
    });
    after(() => fresh.close());
    assert.equal(
      (await getText(`${fresh.url}/_canvas/doc?key=evil.html`)).status,
      404,
    );
    assert.ok(
      !modelOf(home)
        .state()
        .pages.some((page) => page.key.startsWith("evil.")),
    );
    assert.ok(
      !sharePayload(modelOf(home)).pages.some((page) =>
        page.key.startsWith("evil"),
      ),
    );
    // A page found first, then swapped for such a link, is not read either.
    const swapped = modelOf(home);
    rmSync(nodePath.join(home, "page.html"));
    symlinkSync(
      nodePath.join("cfg", "codepress", "design-kit.json"),
      nodePath.join(home, "page.html"),
    );
    // The page as it was found, read now (as the server's /_canvas/doc does
    // before its next scan).
    assert.throws(
      () => pageDocument(swapped.page("page.html"), { inline: true }),
      /not a page/,
    );
  }
  const { pages } = sharePayload(modelOf(home));
  assert.ok(
    !pages.some(
      (page) =>
        page.html.includes("at-held-secret") ||
        page.html.includes("data:application/json"),
    ),
  );
});

test("a replayed or late browser answer finishes nothing: one code exchange, and none after a timed-out sign-in", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const lines = [];
  const flow = flowOf(modelOf(dir), clientOf(fake), {
    log: (line) => lines.push(line),
  });
  await flow.start();
  const url = flow.status.signInUrl;
  const { code, state } = fake.consent(url);
  const query = new URLSearchParams({ code, state });
  // The same answer twice at once (a double redirect, a reload).
  const answers = await Promise.all([
    flow.callback(query),
    flow.callback(query),
  ]);
  assert.deepEqual(
    answers.map((answer) => answer.ok),
    [true, false],
  );
  assert.equal((await flow.callback(query)).ok, false);
  await flow.settled();
  assert.equal(fake.calls.filter((call) => call.path === "/token").length, 1);
  assert.equal(
    fake.calls.filter((call) => call.body.includes('"publish_canvas"')).length,
    1,
  );
  assertNoToken(lines, fake);
  assert.ok(lines.some((line) => line.startsWith("shared 2 pages")));

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const later = folder();
    const quiet = fakeCodePress();
    const timed = flowOf(modelOf(later), clientOf(quiet), {
      timeoutMs: 1_000,
    });
    await timed.start({ changeOrg: true });
    const late = timed.status.signInUrl;
    mock.timers.tick(1_000);
    assert.deepEqual(timed.status, {
      phase: "idle",
      note: "Sign-in cancelled. Nothing was uploaded.",
    });
    const back = await timed.callback(
      new URLSearchParams({
        code: "code-1",
        state: new URL(late).searchParams.get("state"),
      }),
    );
    assert.equal(back.ok, false);
    assert.equal(timed.status.phase, "idle");
    assert.ok(
      !quiet.calls.some(
        (call) => call.path === "/token" || call.path === "/mcp",
      ),
    );
  } finally {
    mock.timers.reset();
  }
});

test("a refresh token another process already used is not a sign-out: its newer tokens are kept", async () => {
  const fake = fakeCodePress();
  const store = account();
  let now = 1_000;
  const mine = new CodePressClient({
    store,
    fetch: fake.fetch,
    now: () => now,
  });
  // Signed in, then the token runs out.
  const dir = folder();
  const flow = flowOf(modelOf(dir), mine);
  await flow.start();
  await consent(flow, fake);
  await flow.settled();
  const stale = store.tokens();
  now += 60 * 60 * 1000;
  // Another process refreshes first and keeps new tokens.
  const other = new CodePressClient({
    store: new AccountStore({ file: store.file, base: BASE }),
    fetch: fake.fetch,
    now: () => now,
  });
  const fresh = await other.accessToken();
  // This process read the file before the other wrote it.
  let reads = 0;
  const racing = Object.create(store);
  racing.tokens = () => (reads++ === 0 ? stale : store.tokens());
  racing.dropTokens = () => assert.fail("the newer tokens were dropped");
  const raced = new CodePressClient({
    store: racing,
    fetch: fake.fetch,
    now: () => now,
  });
  assert.equal(await raced.accessToken(), fresh);
  assert.equal(store.tokens().access_token, fresh);
});

test("the MCP tool frees its loopback listener once a sign-in finishes, and holds nothing after the next call", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  const context = {
    cwd: dir,
    codepress: () => new CodePressClient({ store, fetch: fake.fetch }),
    callbackPort: 0,
    waitMs: 2_000,
  };
  const before = heldShareCount();
  const first = await canvasShareTool.handler({}, context);
  const url = first.structuredContent.sign_in_url;
  assert.equal(heldShareCount(), before + 1);
  const { code, state } = fake.consent(url);
  const redirect = new URL(url).searchParams.get("redirect_uri");
  await getText(`${redirect}?code=${code}&state=${state}`);
  // The listener is gone as soon as the share settles.
  for (let i = 0; i < 50; i += 1) {
    const refused = await getText(redirect).then(
      () => false,
      () => true,
    );
    if (refused) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  await assert.rejects(getText(redirect));
  const second = await canvasShareTool.handler({}, context);
  assert.equal(second.structuredContent.status, "shared");
  assert.equal(heldShareCount(), before);

  // Cancelled at consent: the browser still gets its page before the
  // listener goes, and the agent hears "cancelled" as a refusal.
  const third = await canvasShareTool.handler({ change_org: true }, context);
  const again = third.structuredContent.sign_in_url;
  const cancelled = await getText(
    `${new URL(again).searchParams.get("redirect_uri")}?error=access_denied&state=${new URL(again).searchParams.get("state")}`,
  );
  assert.match(cancelled.text, /Sign-in cancelled/);
  await assert.rejects(
    canvasShareTool.handler({}, context),
    /Sign-in cancelled/,
  );
  assert.equal(heldShareCount(), before);
  assert.equal(
    fake.calls.filter((call) => call.body.includes('"publish_canvas"')).length,
    1,
  );
});

test("a stopped re-share keeps the last good link on view; CodePress failing keeps the sign-in; a refused sign-in clears it and asks to sign in, in plain words", async () => {
  const dir = folder();
  const fake = fakeCodePress();
  const store = account();
  const client = new CodePressClient({ store, fetch: fake.fetch });
  const flow = flowOf(modelOf(dir), client);
  await flow.start();
  await consent(flow, fake);
  const first = await flow.settled();

  // Offline on the next share: the error, with the link beside it.
  fake.offline = true;
  await flow.start();
  const offline = await flow.settled();
  assert.equal(offline.code, "offline");
  assert.deepEqual(offline.previous, {
    link: first.link,
    orgName: first.orgName,
  });
  fake.offline = false;

  // A new process (the viewer restarted) knows the link from canvas.json.
  const later = flowOf(
    modelOf(dir),
    new CodePressClient({
      store,
      fetch: async (input, init) =>
        String(input).endsWith("/mcp")
          ? new Response("busy", { status: 503 })
          : fake.fetch(input, init),
    }),
  );
  await later.start();
  const failed = await later.settled();
  assert.equal(failed.code, "unavailable");
  assert.match(failed.message, /HTTP 503\)\. Try again/);
  assert.equal(failed.previous?.link, first.link);
  // From canvas.json, which organization it opens for is not claimed.
  assert.equal(failed.previous?.orgName, "");
  assert.ok(store.tokens(), "CodePress failing keeps the sign-in");

  // Signed in, then a new sign-in (to change organization) whose code
  // CodePress refuses (a stale code): no OAuth words, the kept sign-in
  // cleared, the Sign in state, and no upload.
  const other = folder();
  const fresh = fakeCodePress();
  const kept = account();
  const refused = flowOf(
    modelOf(other),
    new CodePressClient({ store: kept, fetch: fresh.fetch }),
  );
  await refused.start();
  await consent(refused, fresh);
  await refused.settled();
  assert.ok(kept.tokens(), "signed in");
  const uploads = () =>
    fresh.calls.filter((call) => call.body.includes('"publish_canvas"')).length;
  const before = uploads();
  await refused.start({ changeOrg: true });
  const state = new URL(refused.status.signInUrl).searchParams.get("state");
  const page = await refused.callback(
    new URLSearchParams({ code: "code-stale", state }),
  );
  assert.equal(page.ok, false);
  assert.equal(refused.status.phase, "error");
  assert.equal(refused.status.code, "signin");
  assert.doesNotMatch(refused.status.message, /invalid_grant|oauth|token/i);
  assert.doesNotMatch(page.message, /invalid_grant/);
  assert.equal(kept.tokens(), null);
  assert.equal(uploads(), before);

  // CodePress asking to slow down at sign-in keeps the kept sign-in.
  const busy = fakeCodePress();
  const held = account();
  const slow = flowOf(
    modelOf(folder()),
    new CodePressClient({
      store: held,
      fetch: async (input, init) =>
        String(input).endsWith("/token") &&
        String(init?.body ?? "").includes("code-slow")
          ? new Response(JSON.stringify({ error: "slow_down" }), {
              status: 429,
              headers: { "Content-Type": "application/json" },
            })
          : busy.fetch(input, init),
    }),
  );
  await slow.start();
  await consent(slow, busy);
  await slow.settled();
  await slow.start({ changeOrg: true });
  await slow.callback(
    new URLSearchParams({
      code: "code-slow",
      state: new URL(slow.status.signInUrl).searchParams.get("state"),
    }),
  );
  assert.equal(slow.status.code, "unavailable");
  assert.ok(held.tokens(), "kept");

  // Any other refusal of a sign-in (a 403 here) clears the kept one, so
  // Sign in starts a new sign-in instead of retrying it.
  const gate = fakeCodePress();
  const gated = account();
  const forbidden = flowOf(
    modelOf(folder()),
    new CodePressClient({
      store: gated,
      fetch: async (input, init) =>
        String(input).endsWith("/token") &&
        String(init?.body ?? "").includes("code-forbidden")
          ? new Response(JSON.stringify({ error: "forbidden" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            })
          : gate.fetch(input, init),
    }),
  );
  await forbidden.start();
  await consent(forbidden, gate);
  await forbidden.settled();
  await forbidden.start({ changeOrg: true });
  await forbidden.callback(
    new URLSearchParams({
      code: "code-forbidden",
      state: new URL(forbidden.status.signInUrl).searchParams.get("state"),
    }),
  );
  assert.equal(forbidden.status.code, "signin");
  assert.equal(gated.tokens(), null);
  await forbidden.start();
  assert.equal(forbidden.status.phase, "signin", "Sign in signs in");

  // A canvas.json naming a link off CodePress's site (a cloned project's)
  // is not shown as the team link.
  const cloned = folder();
  writeFileSync(
    nodePath.join(cloned, "canvas.json"),
    JSON.stringify({
      version: 1,
      share: {
        canvas_id: "cv-00000000000000000000000000000099",
        share_url: "https://evil.example/share/x",
        org: "acme",
      },
      pages: [],
    }),
  );
  const off = fakeCodePress();
  off.offline = true;
  const spoof = flowOf(
    modelOf(cloned),
    new CodePressClient({ store: held, fetch: off.fetch }),
  );
  await spoof.start();
  const spoofed = await spoof.settled();
  assert.equal(spoofed.code, "offline");
  assert.equal(spoofed.previous, undefined);
  // The same canvas.json naming a link on CodePress's site is shown.
  writeFileSync(
    nodePath.join(cloned, "canvas.json"),
    JSON.stringify({
      version: 1,
      share: {
        canvas_id: "cv-00000000000000000000000000000099",
        share_url: "https://codepress.test/share/x",
        org: "acme",
      },
      pages: [],
    }),
  );
  const own = flowOf(
    modelOf(cloned),
    new CodePressClient({ store: held, fetch: off.fetch }),
  );
  await own.start();
  assert.equal(
    (await own.settled()).previous?.link,
    "https://codepress.test/share/x",
  );
});
