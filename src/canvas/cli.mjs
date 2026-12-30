/**
 * `design-kit canvas [paths|urls…]`, `design-kit canvas build`,
 * `design-kit canvas share` and `design-kit canvas logout`.
 */
import { mkdirSync, statSync } from "node:fs";
import nodePath from "node:path";

import { ConfigError } from "../config.mjs";
import { layoutPath, resolveRoots } from "./discover.mjs";
import { displayPath } from "./paths.mjs";

export const CANVAS_USAGE = `usage: design-kit canvas [paths|urls…] [--port <n>] [--open] [--title <text>]
       design-kit canvas build [paths|urls…] --out <file.html> [--title <text>]
       design-kit canvas --kit [kit folder] [--poll <seconds>] [--live-tiles <n>] [--no-simulators] [--port <n>] [--open]
       design-kit canvas build --kit [kit folder] --out <folder> [--no-components] [--complete-pages]
       design-kit canvas --live <local-url> [paths…] [--config <file>] [--port <n>]
       design-kit canvas mcp [folder] [--port <n>]

  canvas            serve a canvas of a folder's pages at http://127.0.0.1:4747
                    (or the next free port), reloading as files change. Pages:
                    .html .htm .svg .png .jpg .webp .gif .md, React artifacts
                    (.jsx .tsx), Mermaid (.mmd), .url files and URLs given
                    here (framed when the site allows it, else a link card).
                    Each page's place is saved in canvas.json beside them
                    when you drag it. Default path: .
      --port <n>    the first port to try (default 4747)
      --open        open the canvas in your browser
      --title       the canvas's name (default: canvas.json's, else the folder's)
  canvas build      write the canvas as one self-contained HTML file that
                    opens offline, with no server
  canvas --kit [kit folder]
                    the whole app from its design kit: every captured page
                    as a screen, grouped by its config "group", at each
                    width, with Default / Loading / Empty / Error (each
                    state captured) flipped on every screen at once, and a
                    Components view of the Storybook stories. Without a
                    folder: DESIGN_KIT_DIR, the config's "out", ./design-kit,
                    else the newest kit fetched from the config's storage
                    (github, codepress, s3 or r2). Reloads the screens that
                    changed when manifest.json changes. Alias: design-kit kit
                    canvas [kit folder]
      --poll <s>    also ask the storage for a newer kit every <s> seconds
      --branch <b>  the branch whose kit is fetched or polled
                    Native iOS screens (design-kit capture ios) show as
                    Static Twins; with CodePress Terminal running on this
                    machine (macOS, or x86sim), ▶ Live on a screen opens it
                    in a pooled simulator to tap and type into, and Stop
                    draws its Static Twin again from the last picture
                    (CODEPRESS_TERMINAL_SIMULATOR_URL and
                    CODEPRESS_TERMINAL_HOST_SECRET name another Terminal)
      --live-tiles <n>  live simulators this canvas holds at once (1–8,
                    default 1: another card's Live moves the one)
      --no-simulators   no live simulators: Static Twins only
      --config <f>  the design-kit.config.json to read (default: the nearest)
  canvas build --kit [kit folder] --out <folder>
                    the kit canvas as a static site (index.html,
                    canvas-index.json, assets/, screens/, components/ and
                    parts/) for GitHub Pages, Cloudflare Pages, Vercel or an
                    S3/R2 bucket: no server needed. The fonts, styles and
                    images the pages share are stored once, in parts/
      --no-components   leave the Storybook components out
      --complete-pages  write each page as one complete HTML file instead,
                    to link straight to screens/<id>@<width>.html (larger)
  canvas --live <local-url>
                    the config's pages side by side, framed live from your
                    app's dev server at each configured width, so hot reload
                    shows on every screen. Only that origin is framed this
                    way: .url files, URLs given and + Add never frame a
                    loopback or private address
  canvas mcp [folder] [--port <n>]
                    an MCP server (stdio) for agents: canvas_add_page,
                    canvas_update_page, canvas_list_pages, canvas_remove_page
                    and canvas_show write pages into the folder (made if
                    missing; default .). The first call opens the canvas on
                    127.0.0.1 if none is open on the folder, and every
                    answer gives its address
  canvas share      share the canvas with your team on CodePress: prints a
                    sign-in link when you are not signed in (a new account
                    gets a workspace), waits for it, then prints the team
                    link. Sharing again updates the same link.
      --no-open     print the sign-in link without opening the browser
      --change-org  sign in again to share to another organization
  canvas logout     forget the CodePress sign-in kept on this machine
                    (CODEPRESS_API_URL picks another CodePress, e.g. staging)`;

/**
 * `design-kit kit canvas [kit folder] …` as `canvas --kit [kit folder] …`,
 * and `kit canvas build …` as `canvas build --kit …`; a `--kit` given there
 * is kept as it is.
 */
export function kitCanvasArgs(argv) {
  const build = argv[0] === "build";
  const rest = build ? argv.slice(1) : argv;
  const given = rest.some((arg) => arg === "--kit" || arg.startsWith("--kit="));
  // `--kit` takes the folder after it, when one is given first.
  const args = given ? rest : ["--kit", ...rest];
  return build ? ["build", ...args] : args;
}

/** Splits `argv` into positionals and the options `spec` names. */
export function parseCanvasArgs(argv, spec) {
  const options = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (!(name in spec))
      throw new ConfigError(`unknown option ${arg}\n\n${CANVAS_USAGE}`);
    if (spec[name] === "flag") {
      options[name] = true;
      continue;
    }
    // A value that may be left out (`--kit` alone): the next argument
    // unless it is another option.
    if (spec[name] === "optional") {
      if (inline !== undefined) options[name] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) {
        options[name] = argv[i + 1];
        i += 1;
      } else options[name] = true;
      continue;
    }
    const value = inline ?? argv[i + 1];
    if (value === undefined) throw new ConfigError(`--${name} needs a value`);
    if (inline === undefined) i += 1;
    options[name] = value;
  }
  return { options, positionals };
}

function rootsOf(positionals, cwd) {
  try {
    return resolveRoots(positionals, cwd);
  } catch (error) {
    throw new ConfigError(error.message);
  }
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function printSkipped(skipped, out) {
  if (!skipped.length) return;
  const shown = skipped
    .slice(0, 10)
    .map((each) => `${each.key} (${each.reason})`);
  out(
    `  skipped ${plural(skipped.length, "file")}: ${shown.join(", ")}${skipped.length > 10 ? ", …" : ""}`,
  );
}

/**
 * Runs `design-kit canvas …`. `io` carries `out`/`err` (lines), `cwd`, and
 * `onServer` (tests) or `waitForExit` (false in tests).
 */
export async function canvasCommand(argv, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const err = io.err ?? ((line) => console.error(line));
  const cwd = io.cwd ?? process.cwd();
  if (argv[0] === "build") {
    const { options, positionals } = parseCanvasArgs(argv.slice(1), {
      out: "value",
      title: "value",
      kit: "optional",
      config: "value",
      branch: "value",
      "no-components": "flag",
      "complete-pages": "flag",
    });
    if (options.kit !== undefined)
      return buildKitCommand({ options, positionals, cwd, io, out, err });
    for (const name of ["config", "branch", "no-components"])
      if (options[name] !== undefined)
        throw new ConfigError(`--${name} goes with --kit\n\n${CANVAS_USAGE}`);
    if (!options.out)
      throw new ConfigError(
        `canvas build needs --out <file.html>\n\n${CANVAS_USAGE}`,
      );
    const { roots, urls } = rootsOf(positionals, cwd);
    const { buildCanvasFile } = await import("./build.mjs");
    const outFile = nodePath.resolve(cwd, options.out);
    const { state, failed } = await buildCanvasFile({
      roots,
      urls,
      layoutFile: layoutPath(roots, cwd),
      title: options.title,
      viewerDir: io.viewerDir,
      ...(io.frameCheck ? { frameCheck: io.frameCheck } : {}),
      cwd,
      out: outFile,
    });
    for (const warning of state.warnings) err(`design-kit canvas: ${warning}`);
    for (const each of failed)
      err(`design-kit canvas: left out ${each.key}: ${each.reason}`);
    out(
      `Wrote ${displayPath(outFile, cwd)}: ${plural(state.pages.length - failed.length, "page")}`,
    );
    printSkipped(state.skipped, out);
    return 0;
  }

  if (argv[0] === "mcp") return mcpCommand(argv.slice(1), io, { cwd, err });

  if (argv[0] === "logout") {
    const { AccountStore } = await import("./account.mjs");
    const store = io.accountStore ?? new AccountStore();
    const count = store.signOutAll();
    out(
      count
        ? "Signed out of CodePress on this machine."
        : "Not signed in to CodePress on this machine.",
    );
    return 0;
  }

  if (argv[0] === "share") {
    const { options, positionals } = parseCanvasArgs(argv.slice(1), {
      title: "value",
      "no-open": "flag",
      "change-org": "flag",
    });
    const { roots, urls } = rootsOf(positionals, cwd);
    return shareCommand({ roots, urls, options, cwd, io, out, err });
  }

  const { options, positionals } = parseCanvasArgs(argv, {
    port: "value",
    open: "flag",
    title: "value",
    kit: "optional",
    poll: "value",
    live: "value",
    config: "value",
    branch: "value",
    "live-tiles": "value",
    "no-simulators": "flag",
  });
  const port = portOption(options.port);
  if (
    (options["live-tiles"] !== undefined || options["no-simulators"]) &&
    options.kit === undefined
  )
    throw new ConfigError(
      `--live-tiles and --no-simulators go with --kit\n\n${CANVAS_USAGE}`,
    );
  const liveTiles =
    options["live-tiles"] === undefined
      ? undefined
      : Number(options["live-tiles"]);
  if (
    liveTiles !== undefined &&
    !(Number.isInteger(liveTiles) && liveTiles >= 1 && liveTiles <= 8)
  )
    throw new ConfigError("--live-tiles takes a whole number from 1 to 8");
  if (options.kit !== undefined && options.live !== undefined)
    throw new ConfigError(
      `--kit and --live are two canvases; give one\n\n${CANVAS_USAGE}`,
    );
  if (options.poll !== undefined && options.kit === undefined)
    throw new ConfigError(`--poll goes with --kit\n\n${CANVAS_USAGE}`);
  // `--kit --poll 30 ./kit`: the folder may come after the other options.
  if (options.kit === true && positionals.length === 1)
    options.kit = positionals.pop();
  if (options.kit !== undefined && positionals.length)
    throw new ConfigError(
      `canvas --kit takes one kit folder (after --kit), not ${positionals.join(" ")}`,
    );
  const kitSetup =
    options.kit !== undefined ? await kitFor(options, { cwd, io, err }) : null;
  const liveSetup =
    options.live !== undefined ? await liveFor(options, { cwd, io }) : null;
  // `--kit` and `--live` alone show no folder; `--live` with paths shows
  // them too (their .url files checked as always).
  const { roots, urls } =
    kitSetup || (liveSetup && !positionals.length)
      ? { roots: [], urls: [] }
      : rootsOf(positionals, cwd);
  // `--live` alone keeps its moves beside the config.
  if (liveSetup && !roots.length)
    mkdirSync(nodePath.dirname(liveSetup.layoutFile), { recursive: true });
  const { DEFAULT_PORT, startCanvasServer } = await import("./server.mjs");
  const asked = port ?? DEFAULT_PORT;
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile:
      liveSetup && !roots.length
        ? liveSetup.layoutFile
        : layoutPath(roots, cwd),
    title: options.title ?? kitSetup?.source.title ?? liveSetup?.title,
    port: asked,
    viewerDir: io.viewerDir,
    ...(io.frameCheck ? { frameCheck: io.frameCheck } : {}),
    ...(io.codepress ? { codepress: io.codepress } : {}),
    ...(kitSetup
      ? { kit: kitSetup.source, kitShareDir: kitSetup.shareDir }
      : {}),
    ...(kitSetup
      ? {
          iosLive: options["no-simulators"]
            ? false
            : {
                ...(liveTiles ? { maxTiles: liveTiles } : {}),
                ...(io.iosLive ?? {}),
              },
        }
      : {}),
    ...(liveSetup ? { live: liveSetup.pages } : {}),
    cwd,
    log: (line) => out(`  ${line}`),
  });
  const state = server.model.state();
  if (kitSetup) {
    const index = kitSetup.source.index;
    out(
      `design-kit canvas: ${plural(index.counts.screens, "screen")} and ${plural(index.counts.components, "component")} from the kit of ${String(index.sha).slice(0, 7)} (${kitSetup.dir})`,
    );
    if (kitSetup.polling)
      out(
        `  asking ${kitSetup.polling} for a newer kit every ${options.poll}s`,
      );
    else out("  reloading screens when the kit's manifest.json changes");
  } else if (liveSetup) {
    out(
      `design-kit canvas: ${plural(liveSetup.pages.length, "live page")} from ${liveSetup.origin}${roots.length ? `, and ${plural(state.pages.length - liveSetup.pages.length, "page")} from ${state.roots.join(", ")}` : ""}`,
    );
    for (const each of liveSetup.skipped)
      err(`  left out ${each.name}: ${each.reason}`);
  } else
    out(
      `design-kit canvas: ${plural(state.pages.length, "page")} from ${state.roots.join(", ")}`,
    );
  printSkipped(state.skipped, out);
  for (const warning of state.warnings) err(`  warning: ${warning}`);
  out(`  layout: ${state.layoutFile}`);
  out(
    `  ${server.url}${asked !== 0 && server.port !== asked ? `  (port ${asked} was taken)` : ""}`,
  );
  out("  Press Ctrl+C to stop.");
  if (options.open) {
    const { openBrowserUrl } = await import("../annotate-cli.mjs");
    openBrowserUrl(server.url);
  }
  // A canvas of one folder is where agents' tools on that folder look
  // first, so they add pages to this one rather than open another.
  // A server the caller keeps (`waitForExit: false`, tests) is registered
  // only in the registry folder it names.
  const registered =
    !kitSetup &&
    !liveSetup &&
    roots.length === 1 &&
    roots[0].type === "dir" &&
    !urls.length &&
    (io.waitForExit !== false || io.registry)
      ? await registerViewer(roots[0].real, server, io.registry)
      : {};
  const claim = registered.claim ?? null;
  // Both show the same folder; agents keep adding pages through the first.
  if (registered.other)
    out(
      `  another canvas is open on this folder at ${registered.other}; agents' pages go there, and show here too`,
    );
  io.onServer?.(server, kitSetup?.source ?? null);
  if (io.waitForExit === false) return 0;
  await new Promise((resolve) => {
    const stop = () => {
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
        process.off(signal, stop);
      claim?.release();
      kitSetup?.source.close();
      server.close().then(resolve);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      process.on(signal, stop);
  });
  return 0;
}

/**
 * `--kit [folder]`: the kit found (or fetched) as a `KitSource`, read,
 * watching its manifest.json, and polling the store with `--poll`.
 * Resolves `{ source, dir, shareDir, polling }`.
 */
async function kitFor(options, { cwd, io, err }) {
  const { KitSource, openStore, resolveKit } = await import("./kit-source.mjs");
  const seconds = options.poll === undefined ? null : Number(options.poll);
  if (seconds !== null && !(Number.isFinite(seconds) && seconds >= 5))
    throw new ConfigError("--poll takes a number of seconds, 5 or more");
  const io2 = {
    cwd,
    env: io.env ?? process.env,
    config: options.config,
    branch: options.branch,
    openStore: io.openStore,
    log: (line) => err(`design-kit canvas: ${line}`),
  };
  const found = await resolveKit(
    typeof options.kit === "string" ? options.kit : undefined,
    io2,
  );
  const source = new KitSource({
    dir: found.dir,
    branch: found.branch ?? options.branch,
    title: options.title ?? (await kitTitle(found.config, cwd)),
    components: options["no-components"] !== true,
    log: (line) => err(`design-kit canvas: ${line}`),
    ...(io.kitWatch ? { watch: io.kitWatch } : {}),
    ...(io.timers ? { timers: io.timers } : {}),
  });
  source.load();
  source.watch();
  let polling = null;
  if (seconds !== null) {
    if (!found.config)
      throw new ConfigError(
        "--poll asks the storage design-kit.config.json names for a newer kit, and there is no config here; pass --config <file>",
      );
    const { store, branch, type } = await openStore(found.config, io2);
    source.startPolling({ store, branch: options.branch ?? branch, seconds });
    polling = `${type} storage`;
  }
  const { createHash } = await import("node:crypto");
  const { tmpdir } = await import("node:os");
  const identity = found.config?.file ?? found.dir;
  const shareDir = nodePath.join(
    (io.env ?? process.env).TMPDIR || tmpdir(),
    `design-kit-kit-share-${createHash("sha1").update(identity).digest("hex").slice(0, 12)}`,
  );
  return { source, dir: found.dir, shareDir, polling };
}

/** The kit canvas's name: the repository (owner/name), else the config's
 *  folder, else "Design Kit". */
async function kitTitle(config, cwd) {
  const { findRepo } = await import("../storage/common.mjs");
  const repo = findRepo({ cwd: config?.configDir ?? cwd });
  if (repo) return repo;
  return config ? nodePath.basename(config.configDir) : "Design Kit";
}

/** `--live <url>`: the config's pages on that origin. */
async function liveFor(options, { cwd, io }) {
  const { liveOrigin, livePages } = await import("./live-source.mjs");
  const { findConfig, loadConfig } = await import("../config.mjs");
  const origin = liveOrigin(options.live);
  const file = options.config
    ? nodePath.resolve(cwd, options.config)
    : findConfig(cwd);
  if (!file)
    throw new ConfigError(
      "--live shows the pages design-kit.config.json lists, and there is none here; pass --config <file>",
    );
  const config = loadConfig(file);
  const { pages, skipped } = livePages(config, origin);
  const layoutDir =
    io.liveLayoutDir ?? nodePath.join(config.configDir, ".design-kit");
  return {
    origin,
    pages,
    skipped,
    title: options.title ?? `Live · ${new URL(origin).host}`,
    // Where moves are kept when no folder is shown.
    layoutFile: nodePath.join(layoutDir, "live-canvas.json"),
  };
}

/** `canvas build --kit [folder] --out <folder>`: the static kit site. */
async function buildKitCommand({ options, positionals, cwd, io, out, err }) {
  if (!options.out)
    throw new ConfigError(
      `canvas build --kit needs --out <folder>\n\n${CANVAS_USAGE}`,
    );
  if (options.kit === true && positionals.length === 1)
    options.kit = positionals.pop();
  if (positionals.length)
    throw new ConfigError(
      `canvas build --kit takes one kit folder (after --kit), not ${positionals.join(" ")}`,
    );
  const outDir = nodePath.resolve(cwd, options.out);
  if (/\.html?$/i.test(outDir))
    throw new ConfigError(
      `canvas build --kit writes a folder (index.html, canvas-index.json, screens/…); give --out a folder, not ${options.out}`,
    );
  const { KitSource, resolveKit } = await import("./kit-source.mjs");
  const found = await resolveKit(
    typeof options.kit === "string" ? options.kit : undefined,
    {
      cwd,
      env: io.env ?? process.env,
      config: options.config,
      branch: options.branch,
      openStore: io.openStore,
      log: (line) => err(`design-kit canvas: ${line}`),
    },
  );
  const source = new KitSource({
    dir: found.dir,
    branch: found.branch ?? options.branch ?? io.env?.GITHUB_REF_NAME,
    title: options.title ?? (await kitTitle(found.config, cwd)),
    components: options["no-components"] !== true,
  });
  source.load();
  const { buildKitSite } = await import("./build.mjs");
  const { index, written, failed, whole } = await buildKitSite({
    source,
    out: outDir,
    viewerDir: io.viewerDir,
    completePages: options["complete-pages"] === true,
    log: (line) => out(`  ${line}`),
  });
  for (const each of failed)
    err(`design-kit canvas: left out ${each.path}: ${each.reason}`);
  for (const path of whole)
    err(`design-kit canvas: stored ${path} whole: it could not be split`);
  out(
    `Wrote ${displayPath(outDir, cwd)}: ${plural(index.counts.screens, "screen")}, ${plural(index.counts.components, "component")}, ${plural(written, "document")} (kit ${String(index.sha).slice(0, 7)})`,
  );
  return failed.length && !written ? 1 : 0;
}

function portOption(value) {
  const port = value === undefined ? undefined : Number(value);
  if (
    port !== undefined &&
    !(Number.isInteger(port) && port >= 0 && port < 65536)
  )
    throw new ConfigError("--port takes a port number");
  return port;
}

/**
 * Records `server` as the viewer of `rootReal` unless another viewer
 * already is. Resolves `{ claim }` (released on stop), `{ other }` (the
 * address of the viewer already open, which agents keep using) or `{}`.
 */
async function registerViewer(rootReal, server, registry) {
  try {
    const { findOrClaimViewer } = await import("./registry.mjs");
    const found = await findOrClaimViewer(rootReal, {
      startWaitMs: 0,
      ...(registry ? { dir: registry } : {}),
    });
    if (found.url) return { other: found.url };
    if (!found.claim) return {};
    if (found.claim.ready(server.url, server.port))
      return { claim: found.claim };
    found.claim.release();
    return {};
  } catch {
    return {}; // the registry is a convenience; the canvas runs without it
  }
}

/**
 * `design-kit canvas mcp [folder]`: the MCP server on stdin/stdout. `io`
 * may carry `stdin`/`stdout` (tests), `registry` and `viewerDir`. Resolves
 * once stdin ends, after closing the viewer it started.
 */
async function mcpCommand(argv, io, { cwd, err }) {
  const { options, positionals } = parseCanvasArgs(argv, { port: "value" });
  const port = portOption(options.port);
  if (positionals.length > 1)
    throw new ConfigError(`canvas mcp takes one folder\n\n${CANVAS_USAGE}`);
  const folder = nodePath.resolve(cwd, positionals[0] ?? ".");
  try {
    mkdirSync(folder, { recursive: true });
  } catch (error) {
    throw new ConfigError(`${positionals[0]}: ${error.message}`);
  }
  if (!statSync(folder).isDirectory())
    throw new ConfigError(`${positionals[0]} is not a folder`);
  const { roots } = rootsOf([folder], cwd);
  const { CanvasSession, createMcpHandler, serveStdio } =
    await import("./mcp.mjs");
  const session = new CanvasSession({
    root: roots[0],
    cwd,
    ...(port === undefined ? {} : { port }),
    viewerDir: io.viewerDir,
    ...(io.registry ? { registry: io.registry } : {}),
    log: (line) => err(`design-kit canvas: ${line}`),
  });
  const handler = createMcpHandler({ session });
  const stop = () => session.close().then(() => process.exit(0));
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, stop);
  try {
    await serveStdio({
      handler,
      input: io.stdin ?? process.stdin,
      output: io.stdout ?? process.stdout,
    });
  } finally {
    for (const signal of signals) process.off(signal, stop);
    await session.close();
  }
  return 0;
}

/** `design-kit canvas share`: the viewer's Share, headless. */
async function shareCommand({ roots, urls, options, cwd, io, out, err }) {
  const { CanvasModel } = await import("./model.mjs");
  const { AccountStore } = await import("./account.mjs");
  const { CodePressClient, redirectUrisFrom } = await import("./codepress.mjs");
  const { ShareFlow, startCallbackServer } = await import("./share.mjs");
  const { DEFAULT_PORT, PORT_ATTEMPTS } = await import("./server.mjs");
  const model = new CanvasModel({
    roots,
    urls,
    layoutFile: layoutPath(roots, cwd),
    title: options.title,
    cwd,
  });
  model.scan();
  let client;
  try {
    client =
      io.codepress?.() ?? new CodePressClient({ store: new AccountStore() });
  } catch (error) {
    throw new ConfigError(String(error?.message ?? error));
  }
  let flow = null;
  const listener = await startCallbackServer({
    port: io.callbackPort ?? DEFAULT_PORT,
    onCallback: (query) => flow.callback(query),
  });
  const inRange =
    listener.port >= DEFAULT_PORT &&
    listener.port < DEFAULT_PORT + PORT_ATTEMPTS;
  let shownSignIn = null;
  let shownUpload = false;
  const openUrl =
    io.openUrl ??
    (async (url) => {
      const { openBrowserUrl } = await import("../annotate-cli.mjs");
      openBrowserUrl(url);
    });
  flow = new ShareFlow({
    client,
    model,
    redirectUri: listener.redirectUri,
    registerUris: inRange
      ? redirectUrisFrom(DEFAULT_PORT, PORT_ATTEMPTS)
      : undefined,
    onChange: (status) => {
      if (status.phase === "signin" && status.signInUrl !== shownSignIn) {
        shownSignIn = status.signInUrl;
        out(
          "Sign in to CodePress to share (new here? sign up: your workspace is made for you):",
        );
        out(`  ${status.signInUrl}`);
        if (!options["no-open"]) void openUrl(status.signInUrl);
        out("Waiting for the browser…");
      }
      if (status.phase === "uploading" && !shownUpload) {
        shownUpload = true;
        out(`Uploading ${plural(status.pages, "page")}…`);
      }
    },
  });
  try {
    await flow.start({ changeOrg: options["change-org"] === true });
    const status = await flow.settled();
    if (status.phase === "done") {
      out(`Shared ${plural(status.pages, "page")} to ${status.orgName}:`);
      out(`  ${status.link}`);
      out(
        `Only people in ${status.orgName} can open it. Sharing again updates the same link.`,
      );
      if (!status.saved)
        err(
          "design-kit canvas: canvas.json could not be written, so the next share makes a new link.",
        );
      for (const key of status.left) err(`design-kit canvas: left out ${key}`);
      return 0;
    }
    if (status.phase === "idle") {
      err(status.note ?? "Sign-in cancelled. Nothing was uploaded.");
      return 1;
    }
    if (status.phase === "signin") {
      flow.cancel();
      err("Sign-in timed out. Nothing was uploaded; run it again to share.");
      return 1;
    }
    err(`design-kit canvas: ${status.message}`);
    return 1;
  } finally {
    flow.close();
    await listener.close();
  }
}
