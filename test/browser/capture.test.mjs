/**
 * The captures against real inputs, in Chromium: a Storybook 8 static build
 * of a small React + Vite project (../fixtures/storybook-react, built into
 * ../fixtures/storybook-react/build), a small signed-in app
 * (../fixtures/static-app), and an Expo app's react-native-web export
 * (../fixtures/expo-web, built into ../fixtures/expo-web/build). Run with `pnpm test:browser`; it needs
 * Playwright's Chromium (`pnpm exec playwright install chromium`).
 */
import assert from "node:assert/strict";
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
import { after, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";

import { main } from "../../src/cli.mjs";
import { run } from "../../src/kit.mjs";

const fixture = (name) =>
  fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-browser-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function writeConfig(name, value) {
  const file = join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

/** Runs the CLI in-process and keeps its console output out of the test log. */
async function cli(args) {
  const lines = [];
  const quiet = (text) => lines.push(String(text));
  const spies = [
    mock.method(console, "log", quiet),
    mock.method(console, "error", quiet),
    mock.method(process.stderr, "write", (text) => (quiet(text), true)),
  ];
  try {
    return { code: await main(args), output: lines.join("\n") };
  } finally {
    for (const spy of spies) spy.mock.restore();
  }
}

test("a Storybook built from a plain React + Vite project captures, and compose sets data-theme", async () => {
  const out = join(scratch, "stories-kit");
  // Storybook 10 and later put a hidden #storybook-highlights-root in every
  // preview body, and addon-a11y a zero-size #storybook-a11y-vision-filters
  // SVG. The fixture is an 8.6 build, so a copy of it gets both, and no
  // capture may keep either.
  const build = join(scratch, "storybook-react-build");
  cpSync(join(fixture("storybook-react"), "build"), build, { recursive: true });
  const iframe = join(build, "iframe.html");
  writeFileSync(
    iframe,
    readFileSync(iframe, "utf8").replace(
      "<body>",
      '<body>\n    <div id="storybook-highlights-root" style="display: none"><span>highlight</span></div>\n    <svg id="storybook-a11y-vision-filters" style="position:absolute;width:0;height:0;overflow:hidden"><defs><filter id="storybook-a11y-vision-blurred-vision"><feGaussianBlur stdDeviation="2"></feGaussianBlur></filter></defs></svg>',
    ),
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
  const result = await cli([
    "capture",
    "stories",
    "--config",
    config,
    "--out",
    out,
    // The Hostile/ stories have their own test below, with a short budget.
    "--only",
    [
      "controls-button--long-label",
      "controls-button--primary",
      "pages-card--default",
      "pages-card--phone-only",
      "pages-card--phone-only-broken",
    ].join(","),
  ]);
  assert.equal(result.code, 0, result.output);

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
    assert.doesNotMatch(
      readFileSync(join(out, row.file), "utf8"),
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

  const gaps = readJson(join(out, "gaps.json"));
  assert.ok(
    gaps.some(
      (row) =>
        row.reason === "no story" && row.component.endsWith("src/Badge.jsx"),
    ),
    JSON.stringify(gaps),
  );
  // Leaving 1280 out of its widths is not a gap; failing at a width it lists is.
  assert.deepEqual(
    gaps.filter((row) => row.id).map((row) => [row.id, row.reason, row.detail]),
    [
      [
        "story:pages-card--phone-only-broken@390",
        "threw",
        "play: broken at every width",
      ],
    ],
    JSON.stringify(gaps),
  );
  const manifest = readJson(join(out, "manifest.json"));
  assert.equal(manifest.theme.attribute, "data-theme");
  assert.equal(manifest.sources.stories.captured, 5);

  const page = join(scratch, "dark.html");
  const io = { out: () => {}, err: (text) => assert.fail(text) };
  assert.equal(
    run(
      [
        "--kit",
        out,
        "compose",
        "--frame",
        button.id,
        "--theme",
        "dark",
        "--out",
        page,
      ],
      io,
    ),
    0,
  );
  const html = readFileSync(page, "utf8");
  assert.match(html, /<html [^>]*data-theme="dark"/);
  assert.match(html, /Save changes/);
  assert.match(html, /url\("data:font\/woff2;base64,/);

  // text.json holds every row's on-screen words, and an incremental build
  // that recaptures one story keeps text for the rows it copies from the base.
  assert.equal(
    readJson(join(out, "text.json"))["story:controls-button--primary@1280"],
    "Save changes",
  );
  const next = join(scratch, "stories-kit-incremental");
  const incremental = await cli([
    "capture",
    "stories",
    "--config",
    config,
    "--out",
    next,
    "--base",
    out,
    "--only",
    "controls-button--primary",
  ]);
  assert.equal(incremental.code, 0, incremental.output);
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
      out: (line) => lines.push(line),
      err: (line) => assert.fail(line),
    }),
    0,
  );
  assert.match(
    lines.join("\n"),
    /^story:controls-button--long-label@1280 .*"Save every change made in this session and close the editor"$/,
  );
});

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

/** A pages config for the static app, with its token as a forbidden string. */
function pagesConfig(name, port, pages, extra = {}) {
  return writeConfig(name, {
    version: 1,
    pages: {
      ...extra,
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
}

test("a story with an unusable width list, or one holding the main thread before or after it renders, still becomes a gap, and one held at a width it does not list is captured at its own", async () => {
  const out = join(scratch, "hostile-kit");
  const config = writeConfig("hostile", {
    version: 1,
    stories: {
      root: fixture("storybook-react"),
      storybookDir: join(fixture("storybook-react"), "build"),
    },
  });
  // The retry's own budget is only a little longer than the first pass's,
  // so the busy rows cost the test little more in their second attempt.
  const budgets = {
    DESIGN_KIT_STORY_TIMEOUT_MS: "2000",
    DESIGN_KIT_RETRY_TIMEOUT_MS: "2500",
  };
  const previous = Object.keys(budgets).map((name) => process.env[name]);
  Object.assign(process.env, budgets);
  let result;
  try {
    result = await cli([
      "capture",
      "stories",
      "--config",
      config,
      "--out",
      out,
      "--only",
      "hostile-card--zero-widths,hostile-card--busy,hostile-card--busy-after-render,hostile-card--phone-only-held-desktop",
    ]);
  } finally {
    Object.keys(budgets).forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
  assert.equal(result.code, 0, result.output);
  // Held at 1280, which it does not list: its widths still arrive, so 1280
  // is neither a row nor a gap and 390 is captured.
  assert.deepEqual(
    readJson(join(out, "index.json")).map((row) => row.id),
    ["story:hostile-card--phone-only-held-desktop@390"],
  );
  assert.deepEqual(
    readJson(join(out, "gaps.json"))
      .filter((row) => row.id)
      .map((row) => [row.id, row.reason]),
    [
      ["story:hostile-card--busy-after-render@1280", "timeout"],
      ["story:hostile-card--busy@1280", "timeout"],
      ["story:hostile-card--zero-widths@1280", "threw"],
    ],
  );
  // Each timeout was captured once more, in a new browser, and held again.
  // (The story that threw is retried only if a loaded machine timed it out
  // first, so its attempts are not asserted.)
  for (const id of [
    "story:hostile-card--busy-after-render@1280",
    "story:hostile-card--busy@1280",
  ])
    assert.equal(
      readJson(join(out, "gaps.json")).find((row) => row.id === id).attempts,
      2,
      id,
    );
  assert.match(result.output, /retry: 0 of \d+ recovered/);
  // The second attempt ran with the retry's budget.
  assert.equal(
    readJson(join(out, "gaps.json")).find(
      (row) => row.id === "story:hostile-card--busy@1280",
    ).detail,
    "no storyRendered within 2500ms",
  );
  // Held after it rendered: the bound on the settle, not the render wait.
  assert.match(
    readJson(join(out, "gaps.json")).find(
      (row) => row.id === "story:hostile-card--busy-after-render@1280",
    ).detail,
    /after storyRendered/,
  );
});

test("a story beside a zero-JS sandboxed frame, and a frame inside it, is captured, not timed out", async () => {
  // A `sandbox=""` srcdoc frame (no allow-scripts) runs no timer or observer
  // callback, so a settle evaluated in it, or in a frame inside it, never
  // answered and every such story timed out after it rendered.
  const build = join(scratch, "scriptless-build");
  cpSync(join(fixture("storybook-react"), "build"), build, { recursive: true });
  const iframe = join(build, "iframe.html");
  writeFileSync(
    iframe,
    readFileSync(iframe, "utf8").replace(
      "<body>",
      `<body>\n    <iframe sandbox="" srcdoc="<p>Zero-JS preview</p><iframe srcdoc='<p>Nested</p>'></iframe>"></iframe>`,
    ),
  );
  const out = join(scratch, "scriptless-kit");
  const config = writeConfig("scriptless", {
    version: 1,
    stories: { root: fixture("storybook-react"), storybookDir: build },
  });
  // Short budgets: on a capture that waits on the frame, the row fails fast.
  const budgets = {
    DESIGN_KIT_STORY_TIMEOUT_MS: "2000",
    DESIGN_KIT_RETRY_TIMEOUT_MS: "2500",
  };
  const previous = Object.keys(budgets).map((name) => process.env[name]);
  Object.assign(process.env, budgets);
  let result;
  try {
    result = await cli([
      "capture",
      "stories",
      "--config",
      config,
      "--out",
      out,
      "--only",
      "controls-button--primary",
    ]);
  } finally {
    Object.keys(budgets).forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(
    readJson(join(out, "gaps.json")).filter((row) => row.id),
    [],
  );
  const rows = readJson(join(out, "index.json"));
  assert.deepEqual(
    rows.map((row) => row.id),
    ["story:controls-button--primary@1280"],
  );
  // The frame is kept, without its document, as every frame is.
  const html = readFileSync(join(out, rows[0].file), "utf8");
  assert.match(html, /<iframe sandbox=""><\/iframe>/);
  assert.doesNotMatch(html, /Zero-JS preview/);
});

test("a timer-driven story is captured settled, a declared phone story once, another host is refused, and the plan and sheet cache change no output", async (t) => {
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
  cpSync(join(fixture("storybook-react"), "build"), build, { recursive: true });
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
  const knobs = [
    "DESIGN_KIT_CONCURRENCY",
    "DESIGN_KIT_PLAN",
    "DESIGN_KIT_SHEET_CACHE",
    "DESIGN_KIT_TIMINGS_FILE",
  ];
  const saved = Object.fromEntries(knobs.map((k) => [k, process.env[k]]));
  const capture = async (name, env) => {
    const out = join(scratch, name);
    Object.assign(process.env, env, {
      DESIGN_KIT_TIMINGS_FILE: `${out}.timings.json`,
    });
    try {
      const result = await cli([
        "capture",
        "stories",
        "--config",
        config,
        "--out",
        out,
        "--only",
        only,
      ]);
      assert.equal(result.code, 0, result.output);
    } finally {
      for (const [k, v] of Object.entries(saved))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    return { out, timings: readJson(`${out}.timings.json`) };
  };
  // As before this change: every story planned by a capture at the default
  // viewport, and every sheet read at every capture.
  const before = await capture("settle-before", {
    DESIGN_KIT_PLAN: "0",
    DESIGN_KIT_SHEET_CACHE: "0",
  });
  // One page at a time, so the stories before Restyled have read the theme
  // sheet into the run's cache before Restyled changes it.
  const after = await capture("settle-after", { DESIGN_KIT_CONCURRENCY: "1" });

  const rows = readJson(join(after.out, "index.json"));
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
  const timer = html(after.out, "story:settle-card--timer@1280");
  assert.match(timer, /Settled content\./);
  assert.doesNotMatch(timer, /fx-skeleton|Loading/);
  // A request to another host fails as it would offline.
  assert.match(
    html(after.out, "story:settle-card--other-host@1280"),
    /<p class="fx-remote">refused refused<\/p>/,
  );

  assert.equal(reached, 0);

  // The phone story was captured at 390 once; unplanned, it was first
  // captured at 1280 only to learn its viewport, and that capture was thrown
  // away.
  assert.equal(before.timings.discarded, 1);
  assert.equal(after.timings.discarded, 0);
  assert.equal(after.timings.planned, 6);
  assert.ok(after.timings.sheet_cache > 0);
  assert.equal(before.timings.sheet_cache, 0);
  assert.equal(after.timings.captures, before.timings.captures - 1);

  // A rule a story restyled through the CSSOM is in the kit, though the
  // sheet was cached unchanged by the stories before it.
  assert.match(
    readFileSync(join(after.out, "css/stories.css"), "utf8"),
    /border-color: rgb\(1, 2, 3\)/,
  );

  // The same kit either way: every frame, the CSS and the index.
  for (const row of rows)
    assert.equal(html(after.out, row.id), html(before.out, row.id), row.id);
  for (const file of ["css/stories.css", "index.json", "gaps.json"])
    assert.equal(
      readFileSync(join(after.out, file), "utf8"),
      readFileSync(join(before.out, file), "utf8"),
      file,
    );
});

test("capture pages signs in from storageState and marks the main slot", async () => {
  const out = join(scratch, "pages-kit");
  const config = pagesConfig("pages", await freePort(), [
    { name: "home", path: "/" },
  ]);
  const result = await cli([
    "capture",
    "pages",
    "--config",
    config,
    "--out",
    out,
  ]);
  assert.equal(result.code, 0, result.output);

  const rows = readJson(join(out, "routes.json"));
  assert.deepEqual(
    rows.map((row) => [row.id, row.slots]),
    [
      ["route:home@1280", ["main"]],
      ["route:home@390", ["main"]],
    ],
  );
  const html = readFileSync(join(out, rows[0].file), "utf8");
  assert.match(html, /<main data-kit-slot="main">/);
  assert.match(html, /src="data:image\/svg\+xml;base64,/);
  assert.doesNotMatch(html, /<script|127\.0\.0\.1/);
  assert.deepEqual(rows[0].html_attrs, { "data-theme": "light", lang: "en" });
  assert.deepEqual(readJson(join(out, "gaps.json")), []);

  const css = readFileSync(join(out, "css/routes.css"), "utf8");
  assert.match(css, /url\("\.\.\/fonts\/app-sans\.woff2"\)/);
  assert.match(css, /url\("data:image\/svg\+xml;base64,/);
  assert.equal(
    readFileSync(join(out, "fonts/app-sans.woff2"), "utf8"),
    "wOF2-app-sans-bytes",
  );
  // A pages-only kit carries its own tool.
  assert.ok(existsSync(join(out, "kit.mjs")));
});

test("a path's query is not a redirect, and a page that redirects is a gap", async () => {
  const out = join(scratch, "redirect-kit");
  const config = pagesConfig("redirect", await freePort(), [
    { name: "tabbed", path: "/?tab=settings" },
    { name: "moved", path: "/moved" },
  ]);
  const result = await cli([
    "capture",
    "pages",
    "--config",
    config,
    "--out",
    out,
  ]);
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(
    readJson(join(out, "routes.json")).map((row) => [row.id, row.path]),
    [
      ["route:tabbed@1280", "/?tab=settings"],
      ["route:tabbed@390", "/?tab=settings"],
    ],
  );
  const gaps = readJson(join(out, "gaps.json"));
  assert.equal(gaps.length, 2, JSON.stringify(gaps));
  for (const gap of gaps)
    assert.match(JSON.stringify(gap), /redirected from \/moved to \//);
});

test("a page whose markup carries a forbidStrings value fails the capture and writes nothing", async () => {
  const out = join(scratch, "leaky-kit");
  const config = pagesConfig("leaky", await freePort(), [
    { name: "home", path: "/" },
    { name: "leaky", path: "/leaky" },
  ]);
  const result = await cli([
    "capture",
    "pages",
    "--config",
    config,
    "--out",
    out,
  ]);
  assert.equal(result.code, 1, result.output);
  assert.match(
    result.output,
    /route:leaky@1280, route:leaky@390 carried a forbidStrings value; nothing was written/,
  );
  // The clean page is not written either: the run leaves no kit to upload.
  assert.ok(!existsSync(out));
});

test("two sourced captures into one kit each rewrite only their own source's frames", async () => {
  const out = join(scratch, "sources-kit");
  const capture = async (source, pages) => {
    const config = pagesConfig(`source-${source}`, await freePort(), pages, {
      source,
    });
    const result = await cli([
      "capture",
      "pages",
      "--config",
      config,
      "--out",
      out,
    ]);
    assert.equal(result.code, 0, result.output);
  };
  const ids = () =>
    readJson(join(out, "routes.json")).map((row) => [
      row.id,
      row.source,
      row.css,
    ]);

  await capture("web", [{ name: "home", path: "/" }]);
  // A page that redirects is a gap row, and it carries its source too.
  await capture("terminal", [
    { name: "terminal-home", path: "/?tab=settings" },
    { name: "terminal-moved", path: "/moved" },
  ]);
  const terminalGaps = () =>
    readJson(join(out, "gaps.json")).map((gap) => [gap.id, gap.source]);
  const gaps = [
    ["route:terminal-moved@1280", "terminal"],
    ["route:terminal-moved@390", "terminal"],
  ];
  assert.deepEqual(terminalGaps(), gaps);
  const both = [
    ["route:home@1280", "web", "css/routes--web.css"],
    ["route:home@390", "web", "css/routes--web.css"],
    ["route:terminal-home@1280", "terminal", "css/routes--terminal.css"],
    ["route:terminal-home@390", "terminal", "css/routes--terminal.css"],
  ];
  assert.deepEqual(ids(), both);
  // And the reverse: web again leaves terminal's frames and sheet in place.
  await capture("web", [{ name: "home", path: "/" }]);
  assert.deepEqual(ids(), both);
  assert.deepEqual(terminalGaps(), gaps);
  for (const file of [
    "html/route--terminal-home@1280.html",
    "css/routes--terminal.css",
    "css/routes--web.css",
  ])
    assert.ok(existsSync(join(out, file)), file);
  assert.deepEqual(
    Object.keys(
      readJson(join(out, "manifest.json")).sources.routes.page_sources,
    ).sort(),
    ["terminal", "web"],
  );
});

test("a retry whose deadline has passed is skipped, and the story that timed out keeps its first-pass gap", async () => {
  const out = join(scratch, "deadline-kit");
  const config = writeConfig("deadline", {
    version: 1,
    stories: {
      root: fixture("storybook-react"),
      storybookDir: join(fixture("storybook-react"), "build"),
    },
  });
  const settings = {
    DESIGN_KIT_STORY_TIMEOUT_MS: "2000",
    // Long past: the job has no time left for the retry.
    DESIGN_KIT_RETRY_UNTIL: "1",
  };
  const previous = Object.keys(settings).map((name) => process.env[name]);
  Object.assign(process.env, settings);
  let result;
  try {
    result = await cli([
      "capture",
      "stories",
      "--config",
      config,
      "--out",
      out,
      "--only",
      "hostile-card--busy",
    ]);
  } finally {
    Object.keys(settings).forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /retry: skipped; 1 timed-out rows stay gaps/);
  assert.deepEqual(
    readJson(join(out, "gaps.json"))
      .filter((row) => row.id)
      .map((row) => [row.id, row.reason, row.attempts]),
    [["story:hostile-card--busy@1280", "timeout", undefined]],
  );
});

test("an Expo react-native-web export captures through design-kit serve, keeps its late and grouped class rules, and composes with them", async () => {
  const out = join(scratch, "expo-kit");
  const port = await freePort();
  const bin = fileURLToPath(
    new URL("../../bin/design-kit.mjs", import.meta.url),
  );
  const main = ['[data-testid="main"]'];
  const config = writeConfig("expo", {
    version: 1,
    pages: {
      startCommand: `"${process.execPath}" "${bin}" serve "${join(fixture("expo-web"), "build")}" --port ${port}`,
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
          slots: { main },
        },
        {
          name: "settings",
          path: "/settings",
          ready: '[data-testid="settings-card"]',
          slots: { main },
        },
      ],
    },
  });
  const result = await cli([
    "capture",
    "pages",
    "--config",
    config,
    "--out",
    out,
    "--no-extract-components",
  ]);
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
  const composed = (name) => join(scratch, `expo-${name}.html`);
  for (const [name, args] of [
    ["home", ["--slot", `main=${fragment}`]],
    ["settings", []],
  ]) {
    const composedResult = await cli([
      "kit",
      "compose",
      "--kit",
      out,
      "--frame",
      `route:${name}@390`,
      ...args,
      "--out",
      composed(name),
    ]);
    assert.equal(composedResult.code, 0, composedResult.output);
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.goto(pathToFileURL(composed("home")).href);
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
    await page.goto(pathToFileURL(composed("settings")).href);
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
});
