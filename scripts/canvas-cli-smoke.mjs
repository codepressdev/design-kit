#!/usr/bin/env node
/**
 * The canvas as someone who installs the package runs it, on any OS (the
 * public mirror's CI runs it on Linux, macOS and Windows, Node 20 and 22):
 * packs this package with `npm pack` (`dist/canvas` must be built first,
 * `npm run build:canvas`), installs the tarball into an empty project with no
 * other dependency, and from that install, in an empty folder:
 *
 * - `design-kit canvas --port 0` starts on 127.0.0.1 and serves the viewer
 *   (the page's module script is the real bundle and parses); a page saved
 *   into the folder appears in its state; the process stops;
 * - `design-kit canvas build --out canvas.html` writes one file holding the
 *   page and the viewer;
 * - with this package's test kit (#30659): `design-kit kit canvas build`
 *   writes the static kit site (index.html, canvas-index.json, a document
 *   per screen and width), and `design-kit canvas --kit` serves the same
 *   index and documents;
 * - `scripts/canvas-mcp-smoke.mjs` runs against the installed bin
 *   (`design-kit canvas mcp`: initialize, the tool list, a page added).
 *
 * `DESIGN_KIT_TARBALL=<file.tgz>` installs that tarball instead of packing
 * (a release already on npm, `npm pack @codepress/design-kit@<version>`).
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-cli-smoke-"),
);
const windows = process.platform === "win32";

function fail(message) {
  throw new Error(`canvas cli smoke: ${message}`);
}

/** npm, through the shell on Windows, where it is npm.cmd. */
function npm(args, cwd) {
  const result = spawnSync(windows ? "npm.cmd" : "npm", args, {
    cwd,
    encoding: "utf8",
    shell: windows,
    windowsHide: true,
  });
  if (result.status !== 0)
    fail(`npm ${args.join(" ")} exited ${result.status}:\n${result.stderr}`);
  return result.stdout;
}

function getText(url) {
  return new Promise((done, reject) => {
    get(url, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () =>
        done({
          status: response.statusCode,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    }).on("error", reject);
  });
}

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) fail(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

let canvas = null;
try {
  // The package, packed and installed as npm would install it.
  let tarball = process.env.DESIGN_KIT_TARBALL;
  if (tarball) tarball = resolve(tarball);
  else {
    if (!existsSync(join(root, "dist", "canvas", "viewer.js")))
      fail("dist/canvas is missing; run `npm run build:canvas` first");
    const [packed] = JSON.parse(
      npm(
        ["pack", "--json", "--ignore-scripts", "--pack-destination", scratch],
        root,
      ),
    );
    tarball = join(scratch, packed.filename);
  }
  const project = join(scratch, "project");
  mkdirSync(project);
  writeFileSync(
    join(project, "package.json"),
    '{ "name": "smoke", "private": true }\n',
  );
  npm(
    ["install", tarball, "--no-audit", "--no-fund", "--ignore-scripts"],
    project,
  );
  const installed = join(project, "node_modules", "@codepress", "design-kit");
  const bin = join(installed, "bin", "design-kit.mjs");
  const shim = join(
    project,
    "node_modules",
    ".bin",
    windows ? "design-kit.cmd" : "design-kit",
  );
  if (!existsSync(shim)) fail(`npm made no ${shim}`);
  const others = readdirSync(join(project, "node_modules")).filter(
    (name) => !name.startsWith(".") && name !== "@codepress",
  );
  if (others.length)
    fail(`installing pulled in dependencies: ${others.join(", ")}`);
  const { version } = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  );
  console.log(`installed @codepress/design-kit@${version}`);

  // `design-kit canvas` in an empty folder.
  const empty = join(scratch, "empty");
  mkdirSync(empty);
  canvas = spawn(process.execPath, [bin, "canvas", "--port", "0"], {
    cwd: empty,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const exited = new Promise((done) => canvas.on("exit", done));
  for (const stream of [canvas.stdout, canvas.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  const address = await until(
    "the canvas's address",
    () => {
      if (canvas.exitCode !== null)
        fail(`design-kit canvas exited ${canvas.exitCode}:\n${output}`);
      return /(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
    },
    30_000,
  );
  const home = await getText(`${address}/`);
  if (home.status !== 200)
    fail(`GET / answered ${home.status}:\n${home.body.slice(0, 300)}`);
  // The viewer the page loads: served, the real bundle (it draws the
  // `canvas-frame` frames the browser tests look for), and valid JavaScript.
  const src = /<script type="module" src="([^"]+)"/.exec(home.body)?.[1];
  if (!src)
    fail(`the page loads no viewer script:\n${home.body.slice(0, 300)}`);
  const viewer = await getText(new URL(src, address).href);
  if (viewer.status !== 200 || !viewer.body.includes("canvas-frame"))
    fail(
      `GET ${src} answered ${viewer.status} with ${viewer.body.length} bytes, not the viewer bundle`,
    );
  const viewerFile = join(scratch, "viewer-check.mjs");
  writeFileSync(viewerFile, viewer.body);
  const parsed = spawnSync(process.execPath, ["--check", viewerFile], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (parsed.status !== 0)
    fail(`the viewer bundle does not parse:\n${parsed.stderr.slice(0, 500)}`);
  const empty0 = JSON.parse((await getText(`${address}/_canvas/state`)).body);
  if (empty0.pages.length !== 0)
    fail(`an empty folder shows pages: ${JSON.stringify(empty0.pages)}`);
  writeFileSync(
    join(empty, "hello.html"),
    "<!doctype html><title>Hello</title><h1>Hello from the smoke test</h1>",
  );
  await until("hello.html on the canvas", async () => {
    const state = JSON.parse((await getText(`${address}/_canvas/state`)).body);
    return state.pages.some((page) => page.key === "hello.html");
  });
  canvas.kill();
  await exited;
  console.log(`design-kit canvas: served ${address} and showed hello.html`);

  // `design-kit canvas build`.
  const out = join(scratch, "export", "canvas.html");
  const built = spawnSync(
    process.execPath,
    [bin, "canvas", "build", empty, "--out", out],
    { encoding: "utf8", windowsHide: true },
  );
  if (built.status !== 0)
    fail(`canvas build exited ${built.status}:\n${built.stderr}`);
  const html = readFileSync(out, "utf8");
  if (!html.includes("Hello from the smoke test"))
    fail("the built canvas does not hold hello.html");
  console.log(`design-kit canvas build: ${built.stdout.trim()}`);

  // The kit canvas, from the package's test kit.
  const fixture = join(root, "test", "fixtures", "kit");
  const site = join(scratch, "kit-site");
  const kitBuilt = spawnSync(
    process.execPath,
    [bin, "kit", "canvas", "build", fixture, "--out", site],
    { encoding: "utf8", windowsHide: true },
  );
  if (kitBuilt.status !== 0)
    fail(`kit canvas build exited ${kitBuilt.status}:\n${kitBuilt.stderr}`);
  const siteIndex = JSON.parse(
    readFileSync(join(site, "canvas-index.json"), "utf8"),
  );
  if (siteIndex.schema_version !== 1 || !siteIndex.screens.length)
    fail(
      `the kit site's index is not one: ${JSON.stringify(siteIndex).slice(0, 300)}`,
    );
  const firstDoc =
    siteIndex.screens[0].files[siteIndex.screens[0].widths[0]].light;
  if (
    !existsSync(join(site, `${firstDoc}.bin`)) ||
    !existsSync(join(site, "assets", "viewer.js"))
  )
    fail(`the kit site lacks ${firstDoc}.bin or its viewer`);
  console.log(`design-kit kit canvas build: ${kitBuilt.stdout.trim()}`);

  canvas = spawn(
    process.execPath,
    [bin, "canvas", "--kit", fixture, "--port", "0"],
    { cwd: empty, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let kitOutput = "";
  const kitExited = new Promise((done) => canvas.on("exit", done));
  for (const stream of [canvas.stdout, canvas.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => (kitOutput += chunk));
  const kitAddress = await until(
    "the kit canvas's address",
    () => {
      if (canvas.exitCode !== null)
        fail(
          `design-kit canvas --kit exited ${canvas.exitCode}:\n${kitOutput}`,
        );
      return /(http:\/\/127\.0\.0\.1:\d+)/.exec(kitOutput)?.[1];
    },
    30_000,
  );
  const served = JSON.parse(
    (await getText(`${kitAddress}/canvas-index.json`)).body,
  );
  if (served.sha !== siteIndex.sha)
    fail(`canvas --kit serves another kit: ${served.sha}`);
  const doc = await getText(`${kitAddress}/${firstDoc}`);
  if (doc.status !== 200 || !doc.body.includes("<html"))
    fail(`GET /${firstDoc} answered ${doc.status}`);
  canvas.kill();
  await kitExited;
  console.log(`design-kit canvas --kit: served ${kitAddress} and ${firstDoc}`);

  // `design-kit canvas mcp`, from the install.
  const mcp = spawnSync(
    process.execPath,
    [join(root, "scripts", "canvas-mcp-smoke.mjs")],
    {
      env: { ...process.env, DESIGN_KIT_BIN: bin },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  if (mcp.status !== 0) fail(`the MCP smoke test exited ${mcp.status}`);
  console.log("canvas cli smoke: ok");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (canvas && canvas.exitCode === null) canvas.kill();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
