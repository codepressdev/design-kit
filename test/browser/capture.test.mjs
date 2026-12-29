/**
 * The captures against real inputs, in Chromium: a Storybook 8 static build
 * of a small React + Vite project (../fixtures/storybook-react, built into
 * ../fixtures/storybook-react/build), a small signed-in app
 * (../fixtures/static-app), and an Expo app's react-native-web export
 * (../fixtures/expo-web, built into ../fixtures/expo-web/build). Run with `pnpm test:browser`; it needs
 * Playwright's Chromium (`pnpm exec playwright install chromium`).
 *
 * A capture mostly waits: for a quiet DOM, an idle network, or a story that
 * never answers. So the page captures, one after another, and the capture of
 * the hostile stories, in a process of its own, start with the file and run
 * beside the story captures; each has its test below. Story captures share
 * the pages they park, so in this process they run one after another.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";

import { main } from "../../src/cli.mjs";
import { run } from "../../src/kit.mjs";

const fixture = (name) =>
  fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const BIN = fileURLToPath(new URL("../../bin/design-kit.mjs", import.meta.url));
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-browser-"),
);

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function writeConfig(name, value) {
  const file = join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

// What the CLI prints in this process goes to the call that printed it, two
// at a time or not, and stays out of the test log.
const printed = new AsyncLocalStorage();
for (const [target, name] of [
  [console, "log"],
  [console, "error"],
  [process.stderr, "write"],
]) {
  const print = target[name];
  mock.method(target, name, function (text, ...rest) {
    const lines = printed.getStore();
    if (!lines) return print.call(this, text, ...rest);
    lines.push(String(text));
    return true;
  });
}

/** Runs the CLI in this process: its exit code and what it printed. */
const cli = (args) =>
  printed.run([], async () => ({
    code: await main(args),
    output: printed.getStore().join("\n"),
  }));

/** What a browser and Node need of the environment: no one's credentials. */
const PLAIN_ENV =
  /^(PATH|HOME|USERPROFILE|LOCALAPPDATA|SYSTEMROOT|TMPDIR|TMP|TEMP|LANG|LC_ALL|LD_LIBRARY_PATH|DBUS_SESSION_BUS_ADDRESS|PLAYWRIGHT_BROWSERS_PATH|XDG_CACHE_HOME|XDG_RUNTIME_DIR)$/i;

/** The same in a process of its own, with `env` and PLAIN_ENV alone. */
const cliProcess = (args, env) =>
  new Promise((resolve) => {
    const own = Object.entries(process.env).filter(([name]) =>
      PLAIN_ENV.test(name),
    );
    execFile(
      process.execPath,
      [BIN, ...args],
      { env: { ...Object.fromEntries(own), ...env }, timeout: 25_000 },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (error.code ?? error.signal) : 0,
          output: `${stdout}\n${stderr}`,
        }),
    );
  });

/** Runs `work` with `env` set, and puts what was there back. */
async function withEnv(env, work) {
  const saved = Object.keys(env).map((name) => [name, process.env[name]]);
  Object.assign(process.env, env);
  try {
    return await work();
  } finally {
    for (const [name, value] of saved)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A storageState file with the static app's session cookie. */
function signedInState() {
  const state = join(scratch, "state.json");
  writeFileSync(
    state,
    JSON.stringify({
      cookies: [
        {
          name: "session",
          value: "ok",
          domain: "127.0.0.1",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    }),
  );
  return state;
}

/** Captures `pages` of the static app, with its token as a forbidden string. */
async function captureApp(name, pages) {
  const out = join(scratch, `${name}-kit`);
  const port = await freePort();
  const config = writeConfig(name, {
    version: 1,
    pages: {
      startCommand: `"${process.execPath}" "${join(fixture("static-app"), "server.mjs")}" ${port}`,
      waitUrl: `http://127.0.0.1:${port}/login`,
      auth: { storageState: signedInState() },
      shellReady: '[data-testid="shell"]',
      widths: [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ],
      timeoutMs: 10000,
      forbidStrings: [
        "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.c2lnbmVkLWJ5LW5vYm9keQ",
      ],
      pages: pages.map((page) => ({
        ready: "main h1",
        slots: { main: ["main"] },
        ...page,
      })),
    },
  });
  const args = ["capture", "pages", "--config", config, "--out", out];
  return { out, result: await cli(args) };
}

/** Captures the Expo export, served by `design-kit serve`. */
async function captureExpo() {
  const out = join(scratch, "expo-kit");
  const port = await freePort();
  const slot = ['[data-testid="main"]'];
  const config = writeConfig("expo", {
    version: 1,
    pages: {
      startCommand: `"${process.execPath}" "${BIN}" serve "${join(fixture("expo-web"), "build")}" --port ${port}`,
      waitUrl: `http://127.0.0.1:${port}/`,
      widths: [{ width: 390, height: 844 }],
      timeoutMs: 10000,
      pages: [
        // Each ready selector is a testID, which react-native-web renders
        // as data-testid, on what each screen renders after first paint.
        {
          name: "home",
          path: "/",
          ready: '[data-testid="synced"]',
          slots: { main: slot },
        },
        {
          name: "settings",
          path: "/settings",
          ready: '[data-testid="settings-card"]',
          slots: { main: slot },
        },
      ],
    },
  });
  const args = ["capture", "pages", "--config", config, "--out", out];
  return { out, result: await cli([...args, "--no-extract-components"]) };
}

/** Captures the stories that never answer, on short budgets. */
async function captureHostile() {
  const out = join(scratch, "hostile-kit");
  const config = writeConfig("hostile", {
    version: 1,
    stories: {
      root: fixture("storybook-react"),
      storybookDir: join(fixture("storybook-react"), "build"),
    },
  });
  const only =
    "hostile-card--zero-widths,hostile-card--busy,hostile-card--busy-after-render,hostile-card--phone-only-held-desktop";
  const args = ["capture", "stories", "--config", config, "--out", out];
  // The retry's own budget is only a little longer than the first pass's,
  // so the busy rows cost little more in their second attempt.
  const result = await cliProcess([...args, "--only", only], {
    DESIGN_KIT_STORY_TIMEOUT_MS: "2000",
    DESIGN_KIT_RETRY_TIMEOUT_MS: "2500",
    DESIGN_KIT_PARAMS_READ_MS: "250",
  });
  return { out, result };
}

/** The captures that run beside the others, by name, as promises. */
const beside = {};
before(() => {
  beside.hostile = captureHostile();
  beside.app = captureApp("pages", [
    { name: "home", path: "/" },
    { name: "tabbed", path: "/?tab=settings" },
    { name: "moved", path: "/moved" },
  ]);

  const leaky = () =>
    captureApp("leaky", [
      { name: "home", path: "/" },
      { name: "leaky", path: "/leaky" },
    ]);
  beside.leaky = beside.app.then(leaky, leaky);
  beside.expo = beside.leaky.then(captureExpo, captureExpo);
  // A failure is its own test's, which waits for it below.
  for (const each of Object.values(beside)) each.catch(() => {});
});
after(
  async () => {
    // One whose test did not run may still be writing.
    await Promise.allSettled(Object.values(beside));
    rmSync(scratch, { recursive: true, force: true });
  },
  // slow-test-ok: waits for the real captures a failed or filtered-out test left running
  { timeout: 30_000 },
);

/** Captures stories of `build` (the config's `stories`) in this process. */
const captureStories = (config, out, ...rest) =>
  cli(["capture", "stories", "--config", config, "--out", out, ...rest]);

test(
  "a Storybook built from a plain React + Vite project captures, compose sets data-theme, and a story beside a zero-JS sandboxed frame, and a frame inside it, is captured, not timed out",
  // slow-test-ok: captures stories in a real browser, each after 600 ms of quiet
  { timeout: 30_000 },
  async () => {
    const out = join(scratch, "stories-kit");
    // Storybook 10 and later put a hidden #storybook-highlights-root in every
    // preview body, and addon-a11y a zero-size #storybook-a11y-vision-filters
    // SVG. The fixture is an 8.6 build, so a copy of it gets both, and no
    // capture may keep either.
    const build = join(scratch, "storybook-react-build");
    cpSync(join(fixture("storybook-react"), "build"), build, {
      recursive: true,
    });
    const iframe = join(build, "iframe.html");
    const addToBody = (markup) =>
      writeFileSync(
        iframe,
        readFileSync(iframe, "utf8").replace("<body>", `<body>\n${markup}`),
      );
    addToBody(
      '<div id="storybook-highlights-root" style="display: none"><span>highlight</span></div>\n<svg id="storybook-a11y-vision-filters" style="position:absolute;width:0;height:0;overflow:hidden"><defs><filter id="storybook-a11y-vision-blurred-vision"><feGaussianBlur stdDeviation="2"></feGaussianBlur></filter></defs></svg>',
    );
    const config = writeConfig("stories", {
      version: 1,
      theme: {
        attribute: "data-theme",
        dark: "dark",
        light: "light",
        targets: ["html"],
      },
      stories: {
        root: fixture("storybook-react"),
        storybookDir: build,
        widths: [{ titles: "^Pages/", width: 390, height: 844 }],
        gaps: { componentGlob: "src/**/[A-Z]*.jsx" },
      },
    });
    const result = await captureStories(
      config,
      out,
      // The Hostile/ stories have their own test below.
      "--only",
      [
        "controls-button--long-label",
        "controls-button--primary",
        "pages-card--default",
        "pages-card--phone-only",
        "pages-card--phone-only-broken",
      ].join(","),
    );
    assert.equal(result.code, 0, result.output);

    const gaps = readJson(join(out, "gaps.json"));
    // Leaving 1280 out of its widths is not a gap; failing at a width it lists
    // is.
    assert.deepEqual(
      gaps
        .filter((row) => row.id)
        .map((row) => [row.id, row.reason, row.detail]),
      [
        [
          "story:pages-card--phone-only-broken@390",
          "threw",
          "play: broken at every width",
        ],
      ],
      JSON.stringify(gaps),
    );
    assert.ok(
      gaps.some(
        (row) =>
          row.reason === "no story" && row.component.endsWith("src/Badge.jsx"),
      ),
      JSON.stringify(gaps),
    );
    const rows = readJson(join(out, "index.json"));
    assert.deepEqual(
      rows.map((row) => row.id),
      [
        "story:controls-button--long-label@1280",
        "story:controls-button--primary@1280",
        "story:pages-card--default@1280",
        "story:pages-card--default@390",
        // A phone-only story listing its own widths: 390 and never 1280.
        "story:pages-card--phone-only@390",
      ],
    );
    const button = rows.find(
      (row) => row.id === "story:controls-button--primary@1280",
    );
    assert.equal(button.component, "Button");
    assert.match(
      button.source_file,
      /storybook-react\/src\/Button\.stories\.jsx$/,
    );
    assert.match(readFileSync(join(out, button.file), "utf8"), /Save changes/);
    for (const row of rows) {
      const markup = readFileSync(join(out, row.file), "utf8");
      assert.doesNotMatch(
        markup,
        /storybook-highlights-root|storybook-a11y-vision/,
        row.id,
      );
    }

    // No configured fonts: the preview's own face travels in the kit.
    const css = readFileSync(join(out, "css/stories.css"), "utf8");
    assert.match(css, /url\("\.\.\/fonts\/fixture-sans\.woff2"\)/);
    assert.match(css, /\[data-theme="dark"\]/);
    assert.doesNotMatch(css, /127\.0\.0\.1/);
    assert.ok(existsSync(join(out, "fonts/fixture-sans.woff2")));

    const manifest = readJson(join(out, "manifest.json"));
    assert.equal(manifest.theme.attribute, "data-theme");
    assert.equal(manifest.sources.stories.captured, 5);

    const page = join(scratch, "dark.html");
    const io = { out: () => {}, err: (text) => assert.fail(text) };
    const compose = ["compose", "--frame", button.id, "--theme", "dark"];
    assert.equal(run(["--kit", out, ...compose, "--out", page], io), 0);
    const html = readFileSync(page, "utf8");
    assert.match(html, /<html [^>]*data-theme="dark"/);
    assert.match(html, /Save changes/);
    assert.match(html, /url\("data:font\/woff2;base64,/);

    // text.json holds every row's on-screen words, and an incremental build
    // that recaptures one story keeps text for the rows it copies from the
    // base.
    assert.equal(
      readJson(join(out, "text.json"))["story:controls-button--primary@1280"],
      "Save changes",
    );
    // That story now stands beside a `sandbox=""` srcdoc frame (no
    // allow-scripts) with a frame inside it. Neither runs a timer or observer
    // callback, so a settle evaluated in one never answered, and every such
    // story timed out after it rendered. Short budgets: on a capture that
    // waits on the frame, the row fails fast.
    addToBody(
      `<iframe sandbox="" srcdoc="<p>Zero-JS preview</p><iframe srcdoc='<p>Nested</p>'></iframe>"></iframe>`,
    );
    const next = join(scratch, "stories-kit-incremental");
    const incremental = await withEnv(
      {
        DESIGN_KIT_STORY_TIMEOUT_MS: "2000",
        DESIGN_KIT_RETRY_TIMEOUT_MS: "2500",
      },
      () =>
        captureStories(
          config,
          next,
          "--base",
          out,
          "--only",
          "controls-button--primary",
        ),
    );
    assert.equal(incremental.code, 0, incremental.output);
    // No gap but the one the base had.
    assert.deepEqual(
      readJson(join(next, "gaps.json"))
        .filter((row) => row.id)
        .map((row) => row.id),
      ["story:pages-card--phone-only-broken@390"],
    );
    assert.deepEqual(
      readJson(join(next, "index.json")).map((row) => row.id),
      rows.map((row) => row.id),
    );
    // The frame is kept, without its document, as every frame is.
    const framed = readFileSync(join(next, button.file), "utf8");
    assert.match(framed, /<iframe sandbox=""><\/iframe>/);
    assert.doesNotMatch(framed, /Zero-JS preview/);
    const text = readJson(join(next, "text.json"));
    assert.deepEqual(
      Object.keys(text),
      rows.map((row) => row.id),
    );
    assert.match(
      text["story:controls-button--long-label@1280"],
      /close the editor/,
    );
    const lines = [];
    assert.equal(
      run(["--kit", next, "find", "close the editor"], {
        ...io,
        out: (line) => lines.push(line),
      }),
      0,
    );
    assert.match(
      lines.join("\n"),
      /^story:controls-button--long-label@1280 .*"Save every change made in this session and close the editor"$/,
    );
  },
);

test(
  "a timer-driven story is captured settled, a declared phone story once, another host is refused, and the plan and sheet cache change no output",
  // slow-test-ok: captures stories twice in a real browser, each after 600 ms of quiet
  { timeout: 30_000 },
  async (t) => {
    // Another port on this machine, which the OtherHost story asks (its
    // number in other-port.txt beside a copy of the build): the capture's
    // browser reaches only the Storybook server, so it never connects here.
    let reached = 0;
    const other = createServer((socket) => {
      reached += 1;
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
    });
    await new Promise((done) => other.listen(0, "127.0.0.1", done));
    t.after(() => other.close());
    const build = join(scratch, "settle-build");
    cpSync(join(fixture("storybook-react"), "build"), build, {
      recursive: true,
    });
    writeFileSync(join(build, "other-port.txt"), String(other.address().port));

    const config = writeConfig("settle", {
      version: 1,
      stories: {
        root: fixture("storybook-react"),
        storybookDir: build,
        widths: [{ titles: "^Pages/", width: 390, height: 844 }],
      },
    });
    const only = [
      "settle-card--timer",
      "settle-card--phone",
      "settle-card--other-host",
      "settle-card--restyled",
      "controls-button--primary",
      "pages-card--default",
    ].join(",");
    const capture = async (name, env) => {
      const out = join(scratch, name);
      const timings = `${out}.timings.json`;
      const result = await withEnv(
        { ...env, DESIGN_KIT_TIMINGS_FILE: timings },
        () => captureStories(config, out, "--only", only),
      );
      assert.equal(result.code, 0, result.output);
      return { out, timings: readJson(timings) };
    };
    // Every story planned by a capture at the default viewport, and every
    // sheet read at every capture.
    const without = await capture("settle-without", {
      DESIGN_KIT_PLAN: "0",
      DESIGN_KIT_SHEET_CACHE: "0",
    });
    // Two pages at a time: Restyled is the fifth story by id, so at least
    // three before it have read the theme sheet into the run's cache when
    // Restyled changes it.
    const planned = await capture("settle-planned", {
      DESIGN_KIT_CONCURRENCY: "2",
    });

    const rows = readJson(join(planned.out, "index.json"));
    assert.deepEqual(
      rows.map((row) => [row.id, row.width, row.height]),
      [
        ["story:controls-button--primary@1280", 1280, 800],
        ["story:pages-card--default@1280", 1280, 800],
        ["story:pages-card--default@390", 390, 844],
        ["story:settle-card--other-host@1280", 1280, 800],
        ["story:settle-card--phone@390", 390, 844],
        ["story:settle-card--restyled@1280", 1280, 800],
        ["story:settle-card--timer@1280", 1280, 800],
      ],
    );
    const html = (out, id) =>
      readFileSync(join(out, rows.find((row) => row.id === id).file), "utf8");
    // Negative: the story a 300 ms timer moves on is never captured as its
    // skeleton.
    const timer = html(planned.out, "story:settle-card--timer@1280");
    assert.match(timer, /Settled content\./);
    assert.doesNotMatch(timer, /fx-skeleton|Loading/);
    // A request to another host fails as it would offline.
    assert.match(
      html(planned.out, "story:settle-card--other-host@1280"),
      /<p class="fx-remote">refused refused<\/p>/,
    );
    assert.equal(reached, 0);

    // The phone story was captured at 390 once; unplanned, it was first
    // captured at 1280 only to learn its viewport, and that capture was thrown
    // away.
    assert.equal(without.timings.discarded, 1);
    assert.equal(planned.timings.discarded, 0);
    assert.equal(planned.timings.planned, 6);
    assert.ok(planned.timings.sheet_cache > 0);
    assert.equal(without.timings.sheet_cache, 0);
    assert.equal(planned.timings.captures, without.timings.captures - 1);

    // A rule a story restyled through the CSSOM is in the kit, though the
    // sheet was cached unchanged by the stories before it.
    assert.match(
      readFileSync(join(planned.out, "css/stories.css"), "utf8"),
      /border-color: rgb\(1, 2, 3\)/,
    );

    // The same kit either way: every frame, the CSS and the index.
    for (const row of rows)
      assert.equal(
        html(planned.out, row.id),
        html(without.out, row.id),
        row.id,
      );
    for (const file of ["css/stories.css", "index.json", "gaps.json"])
      assert.equal(
        readFileSync(join(planned.out, file), "utf8"),
        readFileSync(join(without.out, file), "utf8"),
        file,
      );
  },
);

test(
  "capture pages signs in from storageState and marks the main slot",
  // slow-test-ok: waits for a page capture in a real browser
  { timeout: 30_000 },
  async () => {
    const { out, result } = await beside.app;
    assert.equal(result.code, 0, result.output);

    const rows = readJson(join(out, "routes.json"));
    const home = rows.filter((row) => row.id.startsWith("route:home@"));
    assert.deepEqual(
      home.map((row) => [row.id, row.slots]),
      [
        ["route:home@1280", ["main"]],
        ["route:home@390", ["main"]],
      ],
    );
    const html = readFileSync(join(out, home[0].file), "utf8");
    assert.match(html, /<main data-kit-slot="main">/);
    assert.match(html, /src="data:image\/svg\+xml;base64,/);
    assert.doesNotMatch(html, /<script|127\.0\.0\.1/);
    assert.deepEqual(home[0].html_attrs, { "data-theme": "light", lang: "en" });

    const css = readFileSync(join(out, "css/routes.css"), "utf8");
    assert.match(css, /url\("\.\.\/fonts\/app-sans\.woff2"\)/);
    assert.match(css, /url\("data:image\/svg\+xml;base64,/);
    assert.equal(
      readFileSync(join(out, "fonts/app-sans.woff2"), "utf8"),
      "wOF2-app-sans-bytes",
    );
    // A pages-only kit carries its own tool.
    assert.ok(existsSync(join(out, "kit.mjs")));
  },
);

test(
  "a path's query is not a redirect, and a page that redirects is a gap",
  // slow-test-ok: waits for a page capture in a real browser
  { timeout: 30_000 },
  async () => {
    const { out, result } = await beside.app;
    assert.equal(result.code, 0, result.output);
    // Every row there is: none of the page that moved.
    assert.deepEqual(
      readJson(join(out, "routes.json")).map((row) => [row.id, row.path]),
      [
        ["route:home@1280", "/"],
        ["route:home@390", "/"],
        ["route:tabbed@1280", "/?tab=settings"],
        ["route:tabbed@390", "/?tab=settings"],
      ],
    );
    // And every gap: the page that moved, at both widths.
    const gaps = readJson(join(out, "gaps.json"));
    assert.equal(gaps.length, 2, JSON.stringify(gaps));
    for (const gap of gaps)
      assert.match(JSON.stringify(gap), /redirected from \/moved to \//);
  },
);

test(
  "a page whose markup carries a forbidStrings value fails the capture and writes nothing",
  // slow-test-ok: waits for a page capture in a real browser
  { timeout: 30_000 },
  async () => {
    const { out, result } = await beside.leaky;
    assert.equal(result.code, 1, result.output);
    assert.match(
      result.output,
      /route:leaky@1280, route:leaky@390 carried a forbidStrings value; nothing was written/,
    );
    // The clean page is not written either: the run leaves no kit to upload.
    assert.ok(!existsSync(out));
  },
);

test(
  "an Expo react-native-web export captures through design-kit serve, keeps its late and grouped class rules, and composes with them",
  // slow-test-ok: waits for a page capture and draws its pages in a real browser
  { timeout: 30_000 },
  async () => {
    const { out, result } = await beside.expo;
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(readJson(join(out, "gaps.json")), []);
    const rows = readJson(join(out, "routes.json"));
    assert.deepEqual(
      rows.map((row) => [row.id, row.slots]),
      [
        ["route:home@390", ["main"]],
        ["route:settings@390", ["main"]],
      ],
    );
    const home = readFileSync(join(out, rows[0].file), "utf8");
    assert.match(home, />Inbox</);
    assert.match(home, />Synced</);
    assert.match(home, /data-kit-slot="main" data-testid="main"/);
    assert.doesNotMatch(home, /<script|127\.0\.0\.1/);

    // react-native-web writes every rule with insertRule (its <style> has no
    // text); the badge's rules were inserted after first paint.
    const css = readFileSync(join(out, "css/routes.css"), "utf8");
    assert.match(css, /\.css-[a-z0-9]+ \{ align-content: flex-start;/);
    assert.match(
      css,
      /\.r-[a-z0-9]+ \{ background-color: rgb\(10, 125, 79\); \}/,
    );
    // Settings' late paddingHorizontal rule stays in its group, ahead of the
    // paddingLeft rule of the later group that overrides it.
    const late = css.indexOf("padding-left: 32px; padding-right: 32px;");
    assert.ok(late > 0, css);
    assert.ok(late < css.indexOf('[stylesheet-group="3"]'), css);

    const fragment = join(scratch, "expo-fragment.html");
    writeFileSync(
      fragment,
      '<p data-testid="drafted" data-kit-new>Drafted with the kit</p>',
    );
    const compose = async (name, ...args) => {
      const page = join(scratch, `expo-${name}.html`);
      const frame = ["--kit", out, "--frame", `route:${name}@390`];
      const composed = await cli([
        ...["kit", "compose", ...frame, ...args, "--out", page],
      ]);
      assert.equal(composed.code, 0, composed.output);
      return pathToFileURL(page).href;
    };
    const homePage = await compose("home", "--slot", `main=${fragment}`);
    const settingsPage = await compose("settings");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      await page.goto(homePage);
      const drawn = await page.evaluate(() => {
        const style = (selector, property) =>
          getComputedStyle(document.querySelector(selector))[property];
        return {
          drafted: document.querySelector('[data-kit-slot="main"]').innerText,
          screen: style('[data-testid="home-screen"]', "backgroundColor"),
          badge: style('[data-testid="synced"]', "backgroundColor"),
          title: style("h1", "fontSize"),
        };
      });
      assert.deepEqual(drawn, {
        drafted: "Drafted with the kit",
        screen: "rgb(246, 247, 249)",
        badge: "rgb(10, 125, 79)",
        title: "28px",
      });
      await page.goto(settingsPage);
      assert.equal(
        await page.evaluate(
          () =>
            getComputedStyle(
              document.querySelector('[data-testid="settings-card"]'),
            ).paddingLeft,
        ),
        "4px",
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "a story with an unusable width list, or one holding the main thread before or after it renders, still becomes a gap, and one held at a width it does not list is captured at its own",
  // slow-test-ok: waits for stories that never answer to run out of their budgets
  { timeout: 30_000 },
  async () => {
    const { out, result } = await beside.hostile;
    assert.equal(result.code, 0, result.output);
    // Held at 1280, which it does not list: its widths still arrive, so 1280
    // is neither a row nor a gap and 390 is captured.
    assert.deepEqual(
      readJson(join(out, "index.json")).map((row) => row.id),
      ["story:hostile-card--phone-only-held-desktop@390"],
    );
    const gaps = readJson(join(out, "gaps.json")).filter((row) => row.id);
    assert.deepEqual(
      gaps.map((row) => [row.id, row.reason]),
      [
        ["story:hostile-card--busy-after-render@1280", "timeout"],
        ["story:hostile-card--busy@1280", "timeout"],
        ["story:hostile-card--zero-widths@1280", "threw"],
      ],
    );
    const [afterRender, busy] = gaps;
    // Each timeout was captured once more, in a new browser, and held again.
    // (The story that threw is retried only if a loaded machine timed it out
    // first, so its attempts are not asserted.)
    assert.equal(afterRender.attempts, 2);
    assert.equal(busy.attempts, 2);
    assert.match(result.output, /retry: 0 of \d+ recovered/);
    // The second attempt ran with the retry's budget.
    assert.equal(busy.detail, "no storyRendered within 2500ms");
    // Held after it rendered: the bound on the settle, not the render wait.
    assert.match(afterRender.detail, /after storyRendered/);
  },
);
