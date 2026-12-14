/**
 * `design-kit capture pages` with page `group` and `states` (#30659): each
 * state is captured as route:<name>:<state>@<width> beside the page's own
 * route:<name>@<width>, its row carries `basePage` and `state`, and the kit
 * stays `kit_version: 1`. A config without either captures exactly the rows
 * it did before. The browser is a stand-in that answers each page from its
 * URL, so no Chromium and no app.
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { capturePages } from "../src/capture-pages.mjs";
import { ConfigError, resolveConfig } from "../src/config.mjs";
import { compose, loadKit } from "../src/kit.mjs";
import { kitHtmlFile, kitRouteId, pageCaptures } from "../src/pages.mjs";

const scratch = mkdtempSync(join(tmpdir(), "design-kit-capture-pages-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;

/**
 * A Playwright stand-in: every page "renders" a main slot naming the URL it
 * was opened at, so each capture's markup says which path and query it got.
 * `visits` records each URL, in order.
 */
function fakePlaywright(visits) {
  const tab = () => {
    let at = null;
    return {
      clock: { setFixedTime: async () => {} },
      addInitScript: async () => {},
      setDefaultTimeout: () => {},
      goto: async (url) => {
        at = url;
        visits.push(url);
      },
      locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
      waitForLoadState: async () => {},
      url: () => at,
      screenshot: async () => {},
      close: async () => {},
      evaluate: async (_fn, arg) => {
        if (!arg || !("slots" in arg)) return undefined;
        const url = new URL(at);
        return {
          html: `<main data-kit-slot="main"><h1>${url.pathname}${url.search.replace(/&/g, "&amp;")}</h1></main>`,
          layout: "default",
          slots: ["main"],
          htmlAttrs: { lang: "en" },
          bodyAttrs: { class: "app" },
          sheets: [{ href: null, rules: ["h1{color:#111}"] }],
          images: [],
          finalPath: url.pathname,
        };
      },
    };
  };
  return {
    chromium: {
      launch: async () => ({
        newContext: async () => ({
          newPage: async () => tab(),
          close: async () => {},
          request: { get: async () => ({ ok: () => false, body: () => "" }) },
        }),
        close: async () => {},
      }),
    },
  };
}

function config(pages, extra = {}) {
  const dir = join(scratch, `config-${(counter += 1)}`);
  mkdirSync(dir, { recursive: true });
  const raw = {
    version: 1,
    pages: {
      baseUrl: "http://127.0.0.1:9",
      widths: [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ],
      pages,
      ...extra,
    },
  };
  const file = join(dir, "design-kit.config.json");
  writeFileSync(file, JSON.stringify(raw));
  return resolveConfig(JSON.parse(JSON.stringify(raw)), file);
}

const HOME = {
  name: "home",
  title: "Home",
  path: "/apps",
  ready: "main h1",
  slots: { main: ["main"] },
};

async function capture(cfg, { hooks } = {}) {
  const out = join(scratch, `kit-${(counter += 1)}`);
  const visits = [];
  const code = await capturePages(cfg, {
    out,
    playwright: fakePlaywright(visits),
    log: () => {},
    hooks,
  });
  assert.equal(code, 0);
  const json = (name) => JSON.parse(readFileSync(join(out, name), "utf8"));
  return {
    out,
    visits,
    routes: json("routes.json"),
    manifest: json("manifest.json"),
    gaps: json("gaps.json"),
  };
}

test("a page's group and loading, empty and error states are captured beside the page, kit_version 1 kept", async () => {
  const seen = [];
  const cfg = config([
    {
      ...HOME,
      group: "Core Workspace",
      states: {
        loading: { query: { state: "loading", slow: "1" } },
        empty: { path: "/apps/empty" },
        error: { hook: "fail-apps", ready: "[role=alert]", title: "Failed" },
      },
    },
  ]);
  const { out, visits, routes, manifest } = await capture(cfg, {
    hooks: {
      page: async (_tab, info) => {
        seen.push({
          width: info.viewport.width,
          state: info.state,
          path: info.page.path,
          ready: info.page.ready,
        });
        return {};
      },
    },
  });

  assert.equal(manifest.kit_version, 1);
  assert.deepEqual(
    routes.map((row) => row.id),
    [
      "route:home:empty@1280",
      "route:home:empty@390",
      "route:home:error@1280",
      "route:home:error@390",
      "route:home:loading@1280",
      "route:home:loading@390",
      "route:home@1280",
      "route:home@390",
    ],
  );
  const byId = new Map(routes.map((row) => [row.id, row]));
  // The page itself: as before, plus its group; no state fields.
  const home = byId.get("route:home@1280");
  assert.equal(home.group, "Core Workspace");
  assert.equal(home.basePage, undefined);
  assert.equal(home.state, undefined);
  assert.equal(home.title, "Home (1280)");
  assert.equal(home.file, "html/route--home@1280.html");
  // Each state: its base page, state, group, and its own file and path.
  const empty = byId.get("route:home:empty@390");
  assert.deepEqual(
    {
      basePage: empty.basePage,
      state: empty.state,
      group: empty.group,
      path: empty.path,
      file: empty.file,
      title: empty.title,
    },
    {
      basePage: "home",
      state: "empty",
      group: "Core Workspace",
      path: "/apps/empty",
      file: "html/route--home.empty@390.html",
      title: "Home · Empty (390)",
    },
  );
  assert.equal(byId.get("route:home:error@1280").title, "Home · Failed (1280)");
  assert.equal(
    byId.get("route:home:loading@1280").path,
    "/apps?state=loading&slow=1",
  );
  // No ":" in any file name (GitHub Actions artifacts refuse it).
  for (const row of routes) {
    assert.doesNotMatch(row.file, /:/);
    assert.ok(existsSync(join(out, row.file)), row.file);
  }
  assert.match(
    readFileSync(join(out, "html/route--home.loading@1280.html"), "utf8"),
    /\/apps\?state=loading&amp;slow=1/,
  );
  // The manifest counts one page, every state included.
  assert.deepEqual(manifest.sources.routes.pages, ["home"]);
  assert.equal(manifest.sources.routes.captured, 8);

  // Every capture opened its own URL, and the hooks were told the state.
  assert.ok(visits.includes("http://127.0.0.1:9/apps/empty"));
  assert.ok(visits.includes("http://127.0.0.1:9/apps?state=loading&slow=1"));
  const error = seen.find((each) => each.state?.name === "error");
  assert.deepEqual(error.state, {
    name: "error",
    title: "Failed",
    hook: "fail-apps",
    path: "/apps",
    ready: "[role=alert]",
  });
  assert.equal(error.ready, "[role=alert]");
  assert.equal(seen.find((each) => each.state === null).ready, "main h1");

  // kit find/show/compose read a state row like any other frame.
  const kit = loadKit(out);
  const page = compose(kit, { frame: "route:home:empty@1280" });
  assert.match(page, /data-kit-id="route:home:empty@1280"/);
  assert.match(page, /\/apps\/empty/);
});

test("a config without group or states validates and captures exactly the rows it did before", async () => {
  const plain = await capture(config([HOME]));
  assert.deepEqual(
    plain.routes.map((row) => row.id),
    ["route:home@1280", "route:home@390"],
  );
  for (const row of plain.routes) {
    assert.deepEqual(Object.keys(row).sort(), [
      "body_attrs",
      "body_class",
      "bytes",
      "file",
      "height",
      "html_attrs",
      "id",
      "kind",
      "path",
      "slots",
      "title",
      "width",
    ]);
  }
  // The same page with states: its own rows are byte for byte the plain
  // capture's, apart from the group it now names.
  const stated = await capture(
    config([{ ...HOME, group: "Main", states: { empty: {} } }]),
  );
  for (const row of plain.routes) {
    const again = stated.routes.find((each) => each.id === row.id);
    const { group, ...rest } = again;
    assert.equal(group, "Main");
    assert.deepEqual(rest, row);
    assert.equal(
      readFileSync(join(stated.out, row.file), "utf8"),
      readFileSync(join(plain.out, row.file), "utf8"),
    );
  }
});

test("a state that fails is a gap row naming its page and state", async () => {
  const cfg = config([{ ...HOME, states: { error: { hook: "boom" } } }]);
  const out = join(scratch, `kit-${(counter += 1)}`);
  await capturePages(cfg, {
    out,
    playwright: fakePlaywright([]),
    log: () => {},
    hooks: {
      page: async (_tab, info) => {
        if (info.state?.hook === "boom") throw new Error("mock refused");
        return {};
      },
    },
  });
  const gaps = JSON.parse(readFileSync(join(out, "gaps.json"), "utf8"));
  assert.deepEqual(
    gaps.map((gap) => [gap.id, gap.route, gap.state]),
    [
      ["route:home:error@1280", "home", "error"],
      ["route:home:error@390", "home", "error"],
    ],
  );
  const routes = JSON.parse(readFileSync(join(out, "routes.json"), "utf8"));
  assert.deepEqual(
    routes.map((row) => row.id),
    ["route:home@1280", "route:home@390"],
  );
});

test("state names are checked: lower case words, and never default", () => {
  assert.throws(
    () => config([{ ...HOME, states: { Loading: {} } }]),
    (error) =>
      error instanceof ConfigError &&
      /states\.Loading: a state name is lower case/.test(error.message),
  );
  assert.throws(
    () => config([{ ...HOME, states: { default: {} } }]),
    (error) =>
      error instanceof ConfigError &&
      /states\.default: "default" is the page itself/.test(error.message),
  );
  assert.throws(
    () => config([{ ...HOME, states: { empty: { selector: "x" } } }]),
    (error) =>
      error instanceof ConfigError &&
      /states\.empty\.selector: unknown key/.test(error.message),
  );
  assert.throws(
    () => config([{ ...HOME, group: "" }]),
    (error) =>
      error instanceof ConfigError &&
      /group: must not be empty/.test(error.message),
  );
});

test("ids and file names: a state's colon becomes a dot no page name holds", () => {
  assert.equal(kitRouteId("home", 1280), "route:home@1280");
  assert.equal(kitRouteId("home", 390, "empty"), "route:home:empty@390");
  assert.equal(
    kitHtmlFile("route:home:empty@390"),
    "html/route--home.empty@390.html",
  );
  assert.deepEqual(
    pageCaptures({
      ...HOME,
      states: { a: { path: "/x", query: { q: "1" } } },
    }).map((each) => [each.page.path, each.state?.name ?? null]),
    [
      ["/apps", null],
      ["/x?q=1", "a"],
    ],
  );
});
