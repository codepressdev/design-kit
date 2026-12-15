/**
 * `design-kit capture ios` (#31098): the `ios` config section, the warm
 * simulator capture through an injected fake driver (no Xcode, no waiting),
 * the Static Twin snippet with its accessibility overlay, its rows merged
 * beside another source's, and `canvas-index.json`'s `screen.ios`.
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
import { after, mock, test } from "node:test";

import { main } from "../src/cli.mjs";
import {
  captureIos,
  simctlDriver,
  watchSignals,
  writeIosKit,
} from "../src/capture-ios.mjs";
import {
  buildCanvasIndex,
  validateCanvasIndex,
} from "../src/canvas/kit-index.mjs";
import { ConfigError, resolveConfig } from "../src/config.mjs";
import * as api from "../src/index.mjs";
import {
  imageDataUri,
  normalizeElements,
  renderIosScreenHtml,
} from "../src/ios.mjs";
import { compose, loadKit } from "../src/kit.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-ios-test-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => join(scratch, `${name}-${(counter += 1)}`);

/** A PNG header of `width`×`height` pixels with `tag` after it. */
function png(tag = "", width = 1179, height = 2556) {
  const head = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(tag)]);
}

const IDB_ELEMENTS = [
  {
    AXLabel: "Send Money",
    AXUniqueId: "sendMoney",
    role: "AXButton",
    type: "Button",
    frame: { x: 24, y: 640, width: 345, height: 48 },
  },
  {
    AXLabel: "Total Balance",
    AXValue: "$14,820.40",
    type: "StaticText",
    AXFrame: "{{20, 120}, {353, 60}}",
  },
  // Nothing to say: left out.
  { type: "Other", frame: { x: 0, y: 0, width: 393, height: 852 } },
];

/**
 * A simulator driver that records every call. `booted` lists udids already
 * booted; `fail` maps a method to a predicate over its arguments that makes
 * it throw.
 */
function fakeDriver({
  booted = [],
  fail = {},
  idb = true,
  appearance = "light",
  partialBoot = false,
  foreignBoot = false,
  onCall = () => {},
} = {}) {
  const calls = [];
  const state = { appearance, screen: "launch", booted: new Set(booted) };
  const call = (name, args) => {
    calls.push([name, ...args]);
    onCall(name, args);
    if (fail[name]?.(...args)) throw new Error(`${name} failed`);
  };
  return {
    calls,
    state,
    count: (name) => calls.filter(([method]) => method === name).length,
    driver: {
      name: "fake",
      async listDevices() {
        call("listDevices", []);
        // Newest runtime first, as simctlDriver lists them.
        return [
          {
            udid: "SIM-16PRO",
            name: "iPhone 16 Pro",
            state: state.booted.has("SIM-16PRO") ? "Booted" : "Shutdown",
            runtime: "iOS-18",
          },
          {
            udid: "SIM-IPAD",
            name: "iPad Pro",
            state: state.booted.has("SIM-IPAD") ? "Booted" : "Shutdown",
            runtime: "iOS-18",
          },
          {
            udid: "OLD-16PRO",
            name: "iPhone 16 Pro",
            state: "Shutdown",
            runtime: "iOS-17",
          },
        ];
      },
      async boot(udid) {
        if (partialBoot) {
          // `simctl boot` started it, then `bootstatus` failed.
          state.booted.add(udid);
          calls.push(["boot", udid]);
          throw Object.assign(new Error("bootstatus timed out"), {
            started: true,
          });
        }
        if (foreignBoot) {
          // Another process booted it after the list was read.
          state.booted.add(udid);
          calls.push(["boot", udid]);
          throw new Error("Unable to boot device in current state: Booted");
        }
        call("boot", [udid]);
        state.booted.add(udid);
      },
      async shutdown(udid) {
        call("shutdown", [udid]);
        if (!state.booted.has(udid))
          throw new Error(
            "Unable to shutdown device in current state: Shutdown",
          );
        state.booted.delete(udid);
      },
      async installApp(udid, appPath) {
        call("installApp", [udid, appPath]);
      },
      async launchApp(udid, bundleId, args) {
        call("launchApp", [udid, bundleId, args]);
        state.screen = `launch:${args.join(" ")}`;
      },
      async terminateApp(udid, bundleId) {
        call("terminateApp", [udid, bundleId]);
      },
      async openUrl(udid, url) {
        call("openUrl", [udid, url]);
        state.screen = url;
      },
      async setAppearance(udid, value) {
        call("setAppearance", [udid, value]);
        state.appearance = value;
      },
      async getAppearance(udid) {
        call("getAppearance", [udid]);
        return state.appearance;
      },
      async screenshot(udid) {
        call("screenshot", [udid, state.screen, state.appearance]);
        return png(`${state.screen}|${state.appearance}`);
      },
      async describeUi(udid) {
        call("describeUi", [udid]);
        return idb ? IDB_ELEMENTS : null;
      },
      async harnessNavigate(url, route) {
        call("harnessNavigate", [url, route]);
        state.screen = `harness:${route}`;
      },
    },
  };
}

/** A resolved config: `ios` (merged over four screens with one state
 *  each), and any other sections. */
function iosConfig(ios = {}, rest = {}) {
  const dir = fresh("config");
  mkdirSync(join(dir, "build", "Wallet.app"), { recursive: true });
  return resolveConfig(
    {
      version: 1,
      ios: {
        appPath: "build/Wallet.app",
        bundleId: "com.example.wallet",
        devices: [{ name: "iPhone 16 Pro", width: 393, height: 852 }],
        screens: ["home", "transfer", "cards", "settings"].map((name) => ({
          name,
          title: name[0].toUpperCase() + name.slice(1),
          group: "Core Flows",
          url: `wallet://${name}`,
          states: { empty: { url: `wallet://${name}?state=empty` } },
        })),
        ...ios,
      },
      ...rest,
    },
    join(dir, "design-kit.config.json"),
  );
}

const quiet = () => {
  const lines = [];
  return { lines, log: (line) => lines.push(line) };
};

/** captureIos with the fake driver, no waits, and a fixed time and sha. */
async function capture(config, fake, options = {}) {
  const { lines, log } = quiet();
  const delays = [];
  const result = await captureIos(config, {
    driver: fake.driver,
    log,
    delay: async (ms) => {
      delays.push(ms);
    },
    now: () => new Date("2026-12-01T00:00:00.000Z"),
    sha: "b".repeat(40),
    ...options,
  });
  return { result, lines, delays };
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

// ── config ──────────────────────────────────────────────────────────────────

test("an ios section passes alone and beside pages and stories, with its defaults", () => {
  const alone = iosConfig();
  assert.equal(alone.ios.source, "ios");
  assert.deepEqual(alone.ios.themes, ["light", "dark"]);
  assert.equal(alone.ios.settleMs, 350);
  assert.equal(alone.ios.harnessUrl, null);
  assert.ok(alone.ios.appPath.endsWith(join("build", "Wallet.app")));
  assert.equal(alone.ios.devices[0].udid, null);

  const both = iosConfig(
    { source: "native", settleMs: 0, themes: ["dark"] },
    {
      pages: {
        source: "web",
        baseUrl: "http://localhost:3000",
        pages: [
          {
            name: "landing",
            path: "/",
            ready: "main",
            slots: { main: ["main"] },
          },
        ],
      },
      stories: { storybookDir: "storybook-static" },
    },
  );
  assert.equal(both.ios.source, "native");
  assert.equal(both.ios.settleMs, 0);
  assert.equal(both.pages.source, "web");
  assert.ok(both.stories);
});

test("an ios section that cannot capture fails naming the field", () => {
  const fails = (ios, pattern, rest = {}) => {
    const raw = {
      version: 1,
      ios: {
        bundleId: "com.example.wallet",
        devices: [{ name: "iPhone 16 Pro", width: 393, height: 852 }],
        screens: [{ name: "home", url: "wallet://home" }],
        ...ios,
      },
      ...rest,
    };
    for (const [key, value] of Object.entries(ios))
      if (value === undefined) delete raw.ios[key];
    assert.throws(
      () => resolveConfig(raw, join(scratch, "design-kit.config.json")),
      (error) =>
        error instanceof ConfigError &&
        error.exitCode === 2 &&
        pattern.test(error.message),
    );
  };
  fails({ bundleId: undefined }, /ios\.bundleId: is required/);
  fails(
    { screens: [{ name: "home" }, { name: "home" }] },
    /ios\.screens\[1\]\.name: "home" is used twice/,
  );
  fails(
    { screens: [{ name: "home", states: { "Bad State": {} } }] },
    /ios\.screens\[0\]\.states\.Bad State: a state name is lower case/,
  );
  fails(
    { screens: [{ name: "home", states: { default: {} } }] },
    /ios\.screens\[0\]\.states\.default:/,
  );
  fails(
    {
      devices: [
        { name: "iPhone 16 Pro", width: 393, height: 852 },
        { name: "iPhone 16", width: 393, height: 852 },
      ],
    },
    /ios\.devices\[1\]\.width: another device is 393 wide/,
  );
  fails(
    { screens: [{ name: "home", devices: ["iPad"] }] },
    /ios\.screens\[0\]\.devices\[0\]: no device in ios\.devices is named "iPad"/,
  );
  fails(
    { buildCommand: "make app" },
    /ios\.appPath: is required with ios\.buildCommand/,
  );
  fails(
    { themes: ["light", "dusk"] },
    /ios\.themes\[1\]: must be "light" or "dark"/,
  );
  fails({ screens: [{ name: "Home" }] }, /ios\.screens\[0\]\.name: must match/);
  fails({ harnessUrl: "localhost:9000" }, /ios\.harnessUrl: must match/);
  fails({ unknown: true }, /ios\.unknown: unknown key/);
  fails({}, /ios\.screens\[0\]\.name: "home" is a pages\.pages name too/, {
    pages: {
      baseUrl: "http://localhost:3000",
      pages: [
        { name: "home", path: "/", ready: "main", slots: { main: ["main"] } },
      ],
    },
  });
});

// ── the warm simulator ──────────────────────────────────────────────────────

test("4 screens × 2 states × light and dark boot one simulator once, install once, and flip appearance live", async () => {
  const config = iosConfig();
  const fake = fakeDriver();
  const out = fresh("kit");
  const { result, delays } = await capture(config, fake, { out });

  assert.equal(fake.count("boot"), 1);
  assert.deepEqual(
    fake.calls.find(([m]) => m === "boot"),
    ["boot", "SIM-16PRO"],
  );
  assert.equal(fake.count("installApp"), 1);
  assert.equal(fake.count("launchApp"), 1, "launched once, then deep links");
  assert.equal(fake.count("terminateApp"), 0);
  assert.equal(fake.count("openUrl"), 8);
  assert.equal(fake.count("screenshot"), 16);
  // The appearance the simulator is in goes first, so one flip per screen:
  // the appearance it is left in is the next screen's first.
  assert.equal(fake.count("setAppearance"), 8);
  assert.equal(fake.state.appearance, "light", "its appearance is put back");
  // It booted this simulator, so it shuts it (only it) down.
  assert.deepEqual(result.booted, ["SIM-16PRO"]);
  assert.deepEqual(result.shutdown, ["SIM-16PRO"]);
  assert.equal(result.captured, 8);
  assert.equal(result.failed, 0);
  assert.ok(delays.every((ms) => ms === 350));

  // Every screenshot was taken in the screen and appearance it is filed as.
  const rows = readJson(join(out, "routes.json"));
  const home = rows.find((row) => row.id === "route:home@393");
  const html = readFileSync(join(out, home.file), "utf8");
  const dark = readFileSync(join(out, home.variants.dark.file), "utf8");
  const decode = (text) =>
    Buffer.from(/base64,([^"]+)"/.exec(text)[1], "base64").toString("latin1");
  assert.match(decode(html), /wallet:\/\/home\|light$/);
  assert.match(decode(dark), /wallet:\/\/home\|dark$/);
  const empty = rows.find((row) => row.id === "route:home:empty@393");
  assert.match(
    decode(readFileSync(join(out, empty.variants.dark.file), "utf8")),
    /wallet:\/\/home\?state=empty\|dark$/,
  );
});

test("a simulator that is already booted is reused, never booted or shut down, and gets its appearance back", async () => {
  const config = iosConfig();
  const fake = fakeDriver({ booted: ["SIM-16PRO"], appearance: "dark" });
  const { result, lines } = await capture(config, fake, { out: fresh("kit") });
  assert.equal(fake.count("boot"), 0);
  assert.equal(fake.count("shutdown"), 0);
  assert.equal(fake.count("installApp"), 1);
  assert.deepEqual(result.booted, []);
  assert.deepEqual(result.shutdown, []);
  assert.equal(fake.state.appearance, "dark");
  assert.ok(lines.some((line) => /already booted/.test(line)));
  // Dark first, as the simulator already was: one flip per screen.
  assert.equal(fake.count("setAppearance"), 8);
  assert.equal(
    fake.calls.filter(([m]) => m === "setAppearance").at(-1)[2],
    "dark",
  );
});

test("a screen without a deep link is relaunched with its launch arguments; a harness route switches in place", async () => {
  const config = iosConfig({
    harnessUrl: "http://127.0.0.1:9100/route",
    screens: [
      { name: "home", launchArgs: ["-screen", "home"] },
      {
        name: "cards",
        harnessRoute: "cards",
        states: { error: { harnessRoute: "cards/error" } },
      },
    ],
    themes: ["light"],
  });
  const fake = fakeDriver();
  await capture(config, fake, { out: fresh("kit") });
  assert.deepEqual(
    fake.calls.filter(([m]) =>
      /launchApp|terminateApp|harnessNavigate/.test(m),
    ),
    [
      ["launchApp", "SIM-16PRO", "com.example.wallet", []],
      ["terminateApp", "SIM-16PRO", "com.example.wallet"],
      ["launchApp", "SIM-16PRO", "com.example.wallet", ["-screen", "home"]],
      ["harnessNavigate", "http://127.0.0.1:9100/route", "cards"],
      ["harnessNavigate", "http://127.0.0.1:9100/route", "cards/error"],
    ],
  );
  assert.equal(fake.count("openUrl"), 0);
});

// ── the kit ─────────────────────────────────────────────────────────────────

test("renderIosScreenHtml is the screenshot in a main slot of the viewport's size, with positioned accessibility nodes", () => {
  const src = imageDataUri(png("x"));
  const options = {
    imageDataUri: src,
    width: 393,
    height: 852,
    elements: IDB_ELEMENTS,
    theme: "dark",
  };
  const html = renderIosScreenHtml(options);
  assert.equal(renderIosScreenHtml(options), html, "pure");
  assert.match(
    html,
    /^<div data-kit-slot="main" data-cp-ios-screen="" data-cp-ios-theme="dark" style="[^"]*width:393px;height:852px;[^"]*overflow:hidden/,
  );
  assert.ok(html.includes(`<img src="${src}"`));
  assert.match(html, /object-fit:contain/);
  assert.match(
    html,
    /<div data-cp-ios-node="0" data-cp-ios-role="AXButton" data-cp-ios-id="sendMoney" data-cp-ios-label="Send Money" role="button" aria-label="Send Money" style="position:absolute;left:24px;top:640px;width:345px;height:48px;/,
  );
  assert.match(
    html,
    /data-cp-ios-node="1" data-cp-ios-role="StaticText" data-cp-ios-label="Total Balance" data-cp-ios-value="\$14,820.40" aria-label="Total Balance" style="position:absolute;left:20px;top:120px;width:353px;height:60px;/,
  );
  assert.ok(!html.includes('data-cp-ios-node="2"'));
  assert.match(html, />Total Balance \$14,820.40<\/span>/);

  const tricky = renderIosScreenHtml({
    imageDataUri: src,
    width: 10,
    height: 10,
    elements: [
      {
        role: "AXStaticText",
        label: '<b>"Hi"</b> & bye',
        frame: { x: 0, y: 0, width: 5, height: 5 },
      },
    ],
  });
  assert.ok(
    tricky.includes('aria-label="&lt;b&gt;&quot;Hi&quot;&lt;/b&gt; &amp; bye"'),
  );
  assert.ok(!tricky.includes("<b>"));
  assert.deepEqual(normalizeElements(IDB_ELEMENTS)[1].frame, {
    x: 20,
    y: 120,
    width: 353,
    height: 60,
  });
  assert.equal(api.renderIosScreenHtml, renderIosScreenHtml);
});

test("the capture writes route: rows with the overlay, light and dark, and a valid canvas-index.json v1 with screen.ios, keeping web rows untouched", async () => {
  const out = fresh("kit");
  mkdirSync(join(out, "html"), { recursive: true });
  mkdirSync(join(out, "css"), { recursive: true });
  // A kit another source (web) already captured into.
  const web = {
    id: "route:landing@1280",
    kind: "route",
    title: "Landing (1280)",
    file: "html/route--landing@1280.html",
    width: 1280,
    height: 800,
    bytes: 31,
    slots: ["main"],
    source: "web",
    css: "css/routes--web.css",
    path: "/",
    body_class: "",
    html_attrs: {},
    body_attrs: {},
  };
  const webGap = {
    id: "route:pricing@1280",
    route: "pricing",
    source: "web",
    reason: "timed out",
  };
  writeFileSync(join(out, web.file), '<main data-kit-slot="main">Hi</main>');
  writeFileSync(join(out, "css/routes--web.css"), "main{color:red}\n");
  writeFileSync(join(out, "routes.json"), JSON.stringify([web]));
  writeFileSync(join(out, "gaps.json"), JSON.stringify([webGap]));
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify({
      kit_version: 1,
      sources: {
        routes: {
          captured: 1,
          failed: 1,
          pages: ["landing", "pricing"],
          widths: [1280],
          page_sources: {
            web: {
              captured: 1,
              failed: 1,
              pages: ["landing", "pricing"],
              widths: [1280],
            },
          },
        },
      },
      counts: { routes: 1, failed: 1 },
    }),
  );

  const fake = fakeDriver();
  await capture(iosConfig(), fake, { out });

  const rows = readJson(join(out, "routes.json"));
  assert.deepEqual(
    rows.find((row) => row.id === web.id),
    web,
  );
  assert.equal(
    readFileSync(join(out, web.file), "utf8"),
    '<main data-kit-slot="main">Hi</main>',
  );
  assert.equal(
    readFileSync(join(out, "css/routes--web.css"), "utf8"),
    "main{color:red}\n",
  );
  assert.deepEqual(readJson(join(out, "gaps.json")), [webGap]);

  const home = rows.find((row) => row.id === "route:home@393");
  assert.deepEqual(
    {
      ...home,
      bytes: undefined,
    },
    {
      id: "route:home@393",
      kind: "route",
      title: "Home (393)",
      file: "html/route--home@393.html",
      width: 393,
      height: 852,
      bytes: undefined,
      slots: ["main"],
      source: "ios",
      css: "css/routes--ios.css",
      body_class: "",
      html_attrs: {},
      body_attrs: {},
      group: "Core Flows",
      ios: {
        bundle_id: "com.example.wallet",
        device: "iPhone 16 Pro",
        url: "wallet://home",
      },
      theme: "light",
      theme_switch: "capture",
      variants: {
        dark: {
          file: "html/route--home@393.dark.html",
          bytes: home.variants.dark.bytes,
          slots: ["main"],
          body_class: "",
          html_attrs: {},
          body_attrs: {},
        },
      },
    },
  );
  const html = readFileSync(join(out, home.file), "utf8");
  assert.match(html, /data-kit-slot="main"/);
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.match(
    html,
    /data-cp-ios-node="0"[^>]*style="position:absolute;left:24px;top:640px/,
  );
  assert.ok(existsSync(join(out, "html/route--home.empty@393.dark.html")));
  assert.match(
    readFileSync(join(out, "css/routes--ios.css"), "utf8"),
    /margin:0/,
  );
  assert.match(
    readJson(join(out, "text.json"))["route:home@393"],
    /Send Money/,
  );

  const manifest = readJson(join(out, "manifest.json"));
  assert.deepEqual(manifest.sources.routes.page_sources.web.pages, [
    "landing",
    "pricing",
  ]);
  assert.deepEqual(manifest.sources.routes.page_sources.ios, {
    captured: 8,
    failed: 0,
    pages: ["home", "transfer", "cards", "settings"],
    widths: [393],
    themes: ["light", "dark"],
  });
  assert.deepEqual(manifest.sources.routes.pages, [
    "landing",
    "pricing",
    "home",
    "transfer",
    "cards",
    "settings",
  ]);

  // Composes in either theme, and kit find reaches its words.
  const kit = loadKit(out);
  assert.match(
    compose(kit, { frame: "route:home@393", theme: "dark" }),
    /data-cp-ios-theme="dark"/,
  );
  assert.match(
    compose(kit, { frame: "route:home@393" }),
    /data-cp-ios-theme="light"/,
  );
  assert.ok(
    api.find(kit, "Send Money").some((hit) => hit.id === "route:home@393"),
  );

  const index = buildCanvasIndex(kit, {
    gaps: readJson(join(out, "gaps.json")),
    builtAt: "2026-12-01T00:00:00.000Z",
  });
  assert.deepEqual(validateCanvasIndex(index), []);
  const screen = index.screens.find((item) => item.id === "home");
  assert.equal(screen.source, "ios");
  assert.deepEqual(screen.ios, {
    bundle_id: "com.example.wallet",
    device: "iPhone 16 Pro",
    url: "wallet://home",
    states_urls: { empty: "wallet://home?state=empty" },
  });
  assert.deepEqual(screen.states, ["default", "empty"]);
  assert.deepEqual(screen.files["393"], {
    light: "screens/home@393.html",
    dark: "screens/home@393.dark.html",
  });
  assert.equal(
    index.screens.find((item) => item.id === "landing").ios,
    undefined,
  );
  assert.deepEqual(
    index.screens.map((item) => item.id),
    ["landing", "home", "transfer", "cards", "settings"],
  );
  assert.deepEqual(
    index.groups.find((group) => group.id === "core-flows").screens,
    ["home", "transfer", "cards", "settings"],
  );
});

test("--only home recaptures home and keeps the other iOS screens", async () => {
  const out = fresh("kit");
  const config = iosConfig();
  await capture(config, fakeDriver(), { out });
  const before = readJson(join(out, "routes.json"));
  const cardsFile = readFileSync(
    join(out, "html/route--cards@393.html"),
    "utf8",
  );

  const fake = fakeDriver({ booted: ["SIM-16PRO"] });
  const { result } = await capture(config, fake, { out, only: ["home"] });
  assert.equal(result.captured, 2);
  assert.deepEqual(
    fake.calls.filter(([m]) => m === "openUrl").map(([, , url]) => url),
    ["wallet://home", "wallet://home?state=empty"],
  );
  const rows = readJson(join(out, "routes.json"));
  assert.equal(rows.length, before.length);
  for (const row of before.filter((row) => !row.id.startsWith("route:home")))
    assert.deepEqual(
      rows.find((other) => other.id === row.id),
      row,
    );
  assert.equal(
    readFileSync(join(out, "html/route--cards@393.html"), "utf8"),
    cardsFile,
  );
  assert.deepEqual(
    readJson(join(out, "manifest.json")).sources.routes.page_sources.ios.pages,
    ["home", "transfer", "cards", "settings"],
  );

  await assert.rejects(
    capture(config, fakeDriver(), { out, only: ["nope"] }),
    (error) =>
      error instanceof ConfigError &&
      /unknown screen "nope"; ios\.screens are home/.test(error.message),
  );
});

test("a screen whose deep link or screenshot fails is a gaps.json row and the rest are captured", async () => {
  const out = fresh("kit");
  const fake = fakeDriver({
    fail: {
      openUrl: (_udid, url) => url === "wallet://transfer",
      screenshot: (_udid, screen, appearance) =>
        screen === "wallet://cards?state=empty" && appearance === "dark",
    },
  });
  const { result, lines } = await capture(iosConfig(), fake, { out });
  assert.equal(result.captured, 7);
  const gaps = readJson(join(out, "gaps.json"));
  assert.deepEqual(gaps, [
    {
      id: "route:cards:empty@393",
      route: "cards",
      state: "empty",
      source: "ios",
      device: "iPhone 16 Pro",
      themes: ["dark"],
      reason: "screenshot failed",
    },
    {
      id: "route:transfer@393",
      route: "transfer",
      source: "ios",
      device: "iPhone 16 Pro",
      themes: ["light", "dark"],
      reason: "openUrl failed",
    },
  ]);
  const rows = readJson(join(out, "routes.json"));
  assert.ok(rows.some((row) => row.id === "route:transfer:empty@393"));
  assert.ok(rows.some((row) => row.id === "route:settings@393"));
  // Light only for the state whose dark screenshot failed.
  const cardsEmpty = rows.find((row) => row.id === "route:cards:empty@393");
  assert.equal(cardsEmpty.variants, undefined);
  assert.ok(
    lines.some((line) => /^gap route:transfer@393: openUrl failed/.test(line)),
  );

  // The canvas lists the failures on their screens, and stays valid.
  const index = buildCanvasIndex(loadKit(out), { gaps });
  assert.deepEqual(validateCanvasIndex(index), []);
  assert.equal(
    index.screens.find((item) => item.id === "transfer").gaps[0].reason,
    "openUrl failed",
  );

  // A device that cannot boot fails each of its screens, not the run.
  const broken = fakeDriver({ fail: { boot: () => true } });
  const second = await capture(iosConfig(), broken, { out: fresh("kit") });
  assert.equal(second.result.captured, 0);
  assert.equal(second.result.failed, 8);
  assert.equal(broken.count("shutdown"), 0);
});

test("without idb the screenshots are still captured, with one warning", async () => {
  const out = fresh("kit");
  const fake = fakeDriver({ idb: false });
  const { result, lines } = await capture(iosConfig(), fake, { out });
  assert.equal(result.captured, 8);
  assert.equal(
    lines.filter((line) => /idb is not installed/.test(line)).length,
    1,
  );
  const html = readFileSync(join(out, "html/route--home@393.html"), "utf8");
  assert.match(html, /data:image\/png;base64,/);
  assert.ok(!html.includes("data-cp-ios-node="));
});

test("--device and --no-dark narrow the run and keep the other device's rows", async () => {
  const out = fresh("kit");
  const config = iosConfig({
    devices: [
      { name: "iPhone 16 Pro", width: 393, height: 852 },
      { name: "iPad Pro", width: 834, height: 1194, scale: 2 },
    ],
    screens: [
      { name: "home", url: "wallet://home" },
      { name: "cards", url: "wallet://cards", devices: ["iPhone 16 Pro"] },
    ],
  });
  const first = fakeDriver();
  await capture(config, first, { out });
  assert.equal(first.count("boot"), 2, "one simulator per device profile");
  assert.equal(first.count("installApp"), 2);
  assert.deepEqual(
    readJson(join(out, "routes.json")).map((row) => row.id),
    ["route:cards@393", "route:home@393", "route:home@834"],
  );

  const fake = fakeDriver();
  await capture(config, fake, { out, device: "iPad Pro", dark: false });
  assert.equal(fake.count("boot"), 1);
  // Already light: nothing to flip, and every screenshot is light.
  assert.equal(fake.count("setAppearance"), 0);
  assert.ok(
    fake.calls
      .filter(([m]) => m === "screenshot")
      .every(([, , , appearance]) => appearance === "light"),
  );
  const rows = readJson(join(out, "routes.json"));
  assert.deepEqual(
    rows.map((row) => row.id),
    ["route:cards@393", "route:home@393", "route:home@834"],
  );
  const ipad = rows.find((row) => row.id === "route:home@834");
  assert.equal(ipad.ios.device, "iPad Pro");
  assert.equal(ipad.variants, undefined);
  assert.ok(rows.find((row) => row.id === "route:home@393").variants.dark);
  assert.ok(existsSync(join(out, "html/route--home@393.dark.html")));
  assert.ok(!existsSync(join(out, "html/route--home@834.dark.html")));

  await assert.rejects(
    capture(config, fakeDriver(), { out, device: "Pixel" }),
    (error) =>
      error instanceof ConfigError &&
      /unknown device "Pixel"/.test(error.message),
  );
});

test("a screen another source already captured is a config error before any simulator starts", async () => {
  const out = fresh("kit");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "routes.json"),
    JSON.stringify([
      {
        id: "route:home@1280",
        kind: "route",
        source: "web",
        file: "html/route--home@1280.html",
      },
    ]),
  );
  const fake = fakeDriver();
  await assert.rejects(
    capture(iosConfig(), fake, { out }),
    (error) =>
      error instanceof ConfigError &&
      /screen "home".*source "web"/.test(error.message),
  );
  assert.equal(fake.calls.length, 0);
});

test("the default driver stops with exit 2 off macOS, naming what it needs", async () => {
  const config = iosConfig();
  for (const platform of ["linux", "win32"]) {
    await assert.rejects(
      captureIos(config, { platform, out: fresh("kit"), log: () => {} }),
      (error) =>
        error instanceof ConfigError &&
        error.exitCode === 2 &&
        /not available on (Linux|Windows): it needs macOS with Xcode and its iOS Simulator \(xcrun simctl\), or CodePress Terminal with x86sim/.test(
          error.message,
        ),
    );
  }
  assert.equal(simctlDriver({ platform: "darwin" }).supported(), true);
  assert.equal(simctlDriver({ platform: "linux" }).supported(), false);
});

test("design-kit capture ios: a config without ios, or an unknown option, exits 2", async () => {
  const errors = [];
  const restore = mock.method(console, "error", (text) => errors.push(text));
  try {
    const file = join(fresh("cli"), "design-kit.config.json");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        stories: { storybookDir: "storybook-static" },
      }),
    );
    assert.equal(await main(["capture", "ios", "--config", file]), 2);
    assert.match(errors.join("\n"), /has no ios section/);
    assert.equal(await main(["capture", "ios", "--config", file, "--dark"]), 2);
    assert.match(errors.join("\n"), /unknown option --dark/);
  } finally {
    restore.mock.restore();
  }
});

test("writeIosKit with nothing captured still leaves other sources alone", () => {
  const out = fresh("kit");
  mkdirSync(out, { recursive: true });
  const web = {
    id: "route:landing@1280",
    kind: "route",
    source: "web",
    file: "html/route--landing@1280.html",
    width: 1280,
  };
  writeFileSync(join(out, "routes.json"), JSON.stringify([web]));
  mkdirSync(join(out, "html"));
  writeFileSync(join(out, web.file), "<main>Hi</main>");
  writeIosKit(out, {
    rows: [],
    files: new Map(),
    gaps: [],
    source: "ios",
    declared: new Set(["home"]),
    widths: [393],
    themes: ["light"],
    sha: "c".repeat(40),
    builtAt: "2026-12-01T00:00:00.000Z",
  });
  assert.deepEqual(readJson(join(out, "routes.json")), [web]);
});

test("an interrupted capture stops between captures, shuts down what it booted, restores the appearance and writes nothing", async () => {
  const out = fresh("kit");
  const session = { interrupted: false };
  let flips = 0;
  const fake = fakeDriver({
    onCall: (name) => {
      // Ctrl-C right after the first flip to dark.
      if (name === "setAppearance" && (flips += 1) === 1)
        session.interrupted = true;
    },
  });
  const { result, lines } = await capture(iosConfig(), fake, { out, session });
  assert.equal(result.interrupted, true);
  assert.deepEqual(result.shutdown, ["SIM-16PRO"]);
  assert.equal(fake.state.booted.has("SIM-16PRO"), false);
  const flipsMade = fake.calls.filter(([m]) => m === "setAppearance");
  assert.deepEqual(flipsMade.at(-1), ["setAppearance", "SIM-16PRO", "light"]);
  assert.equal(fake.state.appearance, "light");
  // Restored before it is shut down.
  const names = fake.calls.map(([m]) => m);
  assert.ok(names.lastIndexOf("setAppearance") < names.indexOf("shutdown"));
  // The capture under way finishes; no other screen is reached.
  assert.equal(fake.count("screenshot"), 2);
  assert.equal(fake.count("openUrl"), 1);
  assert.equal(existsSync(join(out, "routes.json")), false);
  assert.ok(
    lines.some((line) => /interrupted: nothing was written/.test(line)),
  );
});

test("Ctrl-C, SIGTERM and SIGHUP mark the session interrupted while watched, and not after", () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const before = process.listenerCount(signal);
    const session = { interrupted: false };
    const unwatch = watchSignals(session);
    assert.equal(process.listenerCount(signal), before + 1, signal);
    process.emit(signal);
    assert.equal(session.interrupted, true, signal);
    unwatch();
    assert.equal(
      process.listenerCount(signal),
      before,
      `${signal} handler removed`,
    );
  }
});

test("a simulator whose boot started it and then failed is still shut down; one another process booted, or that never started, is not", async () => {
  const partial = fakeDriver({ partialBoot: true });
  const { result } = await capture(iosConfig(), partial, {
    out: fresh("kit"),
  });
  assert.equal(result.failed, 8);
  assert.equal(partial.count("shutdown"), 1);
  assert.deepEqual(result.shutdown, ["SIM-16PRO"]);
  assert.equal(partial.state.booted.has("SIM-16PRO"), false);
  assert.deepEqual(result.booted, []);

  const foreign = fakeDriver({ foreignBoot: true });
  const other = await capture(iosConfig(), foreign, { out: fresh("kit") });
  assert.equal(other.result.failed, 8);
  assert.equal(foreign.count("shutdown"), 0);
  assert.deepEqual(other.result.shutdown, []);
  assert.equal(foreign.state.booted.has("SIM-16PRO"), true, "left running");

  const never = fakeDriver({ fail: { boot: () => true } });
  const second = await capture(iosConfig(), never, { out: fresh("kit") });
  assert.equal(never.count("shutdown"), 0);
  assert.deepEqual(second.result.shutdown, []);
});

test("simctlDriver's boot owns a simulator its boot command started, and not one another process is booting", async () => {
  /** A driver whose commands answer from `answer(args)`: a value, or an error to throw. */
  const driverWith = (answer) => {
    const calls = [];
    const driver = simctlDriver({
      platform: "darwin",
      exec: async (file, args) => {
        calls.push([file, ...args]);
        const result = answer(args);
        if (result instanceof Error) throw result;
        return result ?? "";
      },
    });
    return { driver, calls };
  };
  const failWith = (message, extra = {}) =>
    Object.assign(new Error(message), extra);

  const ok = driverWith(() => "");
  await ok.driver.boot("U1");
  assert.deepEqual(ok.calls, [
    ["xcrun", "simctl", "boot", "U1"],
    ["xcrun", "simctl", "bootstatus", "U1", "-b"],
  ]);

  // Booted, then its boot status timed out.
  const slow = driverWith((args) =>
    args[1] === "bootstatus" ? failWith("timed out", { killed: true }) : "",
  );
  await assert.rejects(
    slow.driver.boot("U1"),
    (error) => error.started === true,
  );

  // The boot command itself was killed on its timeout.
  const killed = driverWith(() =>
    failWith("timed out", { killed: true, signal: "SIGTERM" }),
  );
  await assert.rejects(
    killed.driver.boot("U1"),
    (error) => error.started === true,
  );

  // Another process is booting it: refused at once, nothing started.
  const foreign = driverWith(() =>
    failWith("Unable to boot device in current state: Booted", { code: 149 }),
  );
  await assert.rejects(
    foreign.driver.boot("U1"),
    (error) => error.started === undefined,
  );
  assert.equal(foreign.calls.length, 1);
});
