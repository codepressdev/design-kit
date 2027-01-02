/**
 * The `design-kit` command line: capture a design kit from a Storybook build
 * and a running app, and compose mockups from it. Run `design-kit --help`.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { ConfigError, loadConfig } from "./config.mjs";

const VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

/** The `design-kit-setup` skill, printed by `design-kit setup-guide`. */
const SETUP_GUIDE = new URL(
  "../skills/design-kit-setup/SKILL.md",
  import.meta.url,
);

/** The `storybook-setup` skill, printed by `design-kit storybook-guide`. */
const STORYBOOK_GUIDE = new URL(
  "../skills/storybook-setup/SKILL.md",
  import.meta.url,
);

const USAGE = `usage: design-kit <command> [options]

  init              set a kit up in this repository: the config, a daily
                    GitHub Actions build, and a skill for its agents
      [--root <dir>] [--dry-run] [--force] [--workflow-only]
      [--storage github|codepress|s3|r2] [--pages]
                    --workflow-only --force rewrites just the workflow;
                    with --storage it also sets where the kit is stored;
                    --pages adds a job that deploys the kit canvas to
                    GitHub Pages after each build
  upload            upload a built kit to the configured storage
                    (codepress, s3 or r2; github uploads in the workflow)
      --dir <kit> [--config <file>] [--branch <name>] [--sha <commit>]
      [--canvas]    s3 and r2: also publish the static kit canvas to
                    <prefix>/<branch>/canvas/ (or set storage.canvas: true)
      [--complete-pages]  with the canvas: one complete HTML file a page, to
                    link straight to screens/<id>@<width>.html (larger)
  fetch             download the newest kit, once per stored kit (cached in
                    its own folder in $TMPDIR); prints path=, sha=, branch=
                    and the kit's summary line
      [--branch <name>] [--out <dir>] [--config <file>] [--repo <owner/name>]
      [--token-file <path>]   codepress: the API key, if not CODEPRESS_API_KEY
      --url <download_url> --sha <commit> [--branch <name>] [--out <dir>]
                    install from the download_url of the latest route (read
                    through the Platform MCP): no key and no config needed
  latest            print the newest kit's sha= and created=
      [--branch <name>] [--config <file>] [--repo <owner/name>]
      [--token-file <path>]
  capture stories   capture every story of a Storybook 7-9 static build
      [--config <file>] [--out <dir>] [--storybook-dir <dir>]
      [--only <id,...> | --only-file <file>] [--base <previous kit>]
  capture pages     capture the configured pages of a running app
      [--config <file>] [--out <dir>] [--base-url <url>] [--only <name,...>]
      [--ready <name>=<selector>] [--screenshots <dir>] [--timeout <ms>]
      [--extract-components | --no-extract-components]
  capture ios       capture the configured screens of a native iOS app from
                    one warm, headless iOS Simulator per device (macOS with
                    Xcode; not available on Linux or Windows)
      [--config <file>] [--out <dir>] [--only <name,...>] [--device <name>]
      [--no-dark]
  capture components
                    discover React components and CSF 3 stories with zero
                    Storybook installed, emit components.json, and optionally
                    compile and smoke-check a stateful JS preview bundle
      [--config <file>] [--out <dir>] [--root <dir>] [--interactive]
      [--no-interactive] [--only <id,...>] [--timeout <ms>]
  replica check <package>/<Export> --reference <png>
                    render a native component's replica in headless Chromium,
                    compare it with a simulator screenshot and record the score
      [--props <json>] [--width <pt> --height <pt>] [--theme light|dark]
      [--platform ios|android]   design-kit replica --help for the rest
  replica list      the kit's native stand-ins and their checks
  serve <dir>       serve a static web build (an Expo app's
                    \`expo export --platform web\` output) for capture pages:
                    <path>, <path>.html, <path>/index.html, else index.html
      [--port <n>] [--host <h>]   default 127.0.0.1:8090
  annotate [<url>]  attach live in-app annotation and Send to Fix to a running
                    local server (zero code changes); writes .design-kit/redlines/
                    and optionally spawns a local coding agent
      [--agent claude|codex|agy|<cmd>] [--agent-arg <arg>]
      [--port <n>] [--root <dir>] [--endpoint <url>] [--no-open]
  canvas [paths|urls…]
                    serve a live canvas of a folder's pages (.html, .svg,
                    images, .md, .url) on 127.0.0.1:4747, saving where you
                    drag each page in canvas.json (\`design-kit canvas --help\`)
      [--port <n>] [--open] [--title <text>]
  canvas build [paths|urls…] --out <file.html>
                    write the canvas as one HTML file that opens offline
  canvas share [paths|urls…]
                    share the canvas with your team on CodePress: sign in
                    in the browser if needed, then print the team link
  canvas logout     forget the CodePress sign-in kept on this machine
  canvas --kit [kit folder] [--poll <seconds>]
                    the whole app from its kit: every screen, grouped, at
                    each width, with its captured states (Default, Loading,
                    Empty, Error) flipped at once, and a Components view.
                    Without a folder it fetches the newest kit from the
                    config's storage. Alias: kit canvas [kit folder]
  canvas build --kit [kit folder] --out <folder>
                    the kit canvas as a static site (GitHub Pages, S3, R2…)
  canvas --live <local-url> [--config <file>]
                    the config's pages framed live from your dev server
  kit <info|find|show|compose> ...
                    look up and compose from a kit (\`design-kit kit --help\`)
      kit compose … --canvas <folder> [--out <file in it>]
                    write the composed page into a canvas folder, with the
                    frame's size in its canvas.json
      [--kit <dir>]   default: DESIGN_KIT_DIR, the config's "out", ./design-kit
  validate          check design-kit.config.json against the v1 schema
      [--config <file>]
  ci-check          in CI: print build=true|false and the reason. Builds
                    when a "watch" path changed since the newest kit, there
                    is no kit, it is DESIGN_KIT_MAX_AGE_DAYS (75) old, or
                    --force or --package is given
      [--config <file>] [--since <sha> --kit-created <iso> | --no-kit]
      [--force] [--package <spec>] [--max-age-days <n>]
      [--repo <owner/name>] [--branch <name>]
  ci-cleanup        in CI: delete the branch's kits older than --keep
      --keep <artifact id> [--repo <owner/name>] [--branch <name>]
  setup-guide       print the guide for setting a kit up in a repository as
                    one reviewable pull request (an agent skill)
  storybook-guide   print the guide for adding Storybook, with stories for
                    every existing component, as one reviewable pull request
                    (an agent skill)

The config is the nearest design-kit.config.json at or above the working
directory unless --config names one. Exit codes: 0 done, 1 a capture could
not run, a store refused or could not be reached (or init found the
repository already set up), 2 a config or usage error.`;

function parse(argv, spec) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    const name = arg.replace(/^--/, "");
    if (!arg.startsWith("--") || !(name in spec)) {
      throw new ConfigError(`unknown option ${arg}\n\n${USAGE}`);
    }
    if (spec[name] === "flag") {
      options[name] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new ConfigError(`${arg} needs a value`);
    i += 1;
    if (spec[name] === "list") (options[name] ??= []).push(value);
    else options[name] = value;
  }
  return options;
}

async function captureStories(argv) {
  const options = parse(argv, {
    config: "value",
    out: "value",
    "storybook-dir": "value",
    only: "value",
    "only-file": "value",
    base: "value",
  });
  const config = loadConfig(options.config);
  const { captureStories: run, parseOnly } =
    await import("./capture-stories.mjs");
  const only =
    options.only !== undefined
      ? parseOnly(options.only)
      : options["only-file"] !== undefined
        ? parseOnly(readFileSync(options["only-file"], "utf8"))
        : undefined;
  await run(config, {
    out: options.out,
    storybookDir: options["storybook-dir"],
    only,
    base: options.base ? resolve(options.base) : undefined,
  });
  return 0;
}

async function capturePagesCommand(argv) {
  const options = parse(argv, {
    config: "value",
    out: "value",
    "base-url": "value",
    only: "value",
    ready: "list",
    screenshots: "value",
    timeout: "value",
    "extract-components": "flag",
    "no-extract-components": "flag",
  });
  const config = loadConfig(options.config);
  const ready = {};
  for (const raw of options.ready ?? []) {
    const at = raw.indexOf("=");
    if (at < 1)
      throw new ConfigError(`--ready takes <page>=<selector>, got ${raw}`);
    ready[raw.slice(0, at)] = raw.slice(at + 1);
  }
  const timeoutMs =
    options.timeout === undefined ? undefined : Number(options.timeout);
  if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0))
    throw new ConfigError("--timeout takes a positive number of milliseconds");
  const extractComponents = options["no-extract-components"]
    ? false
    : options["extract-components"]
      ? true
      : undefined;
  const { capturePages } = await import("./capture-pages.mjs");
  const session = { interrupted: false, browser: null };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      session.interrupted = true;
    });
  }
  return capturePages(config, {
    out: options.out,
    baseUrl: options["base-url"],
    only: options.only?.split(",").filter(Boolean),
    ready,
    screenshots: options.screenshots ? resolve(options.screenshots) : undefined,
    timeoutMs,
    extractComponents,
    session,
  });
}

async function captureIosCommand(argv) {
  const options = parse(argv, {
    config: "value",
    out: "value",
    only: "value",
    device: "value",
    "no-dark": "flag",
  });
  const config = loadConfig(options.config);
  const { captureIos, watchSignals } = await import("./capture-ios.mjs");
  // Ctrl-C stops between captures; the simulators this run booted are
  // still shut down and every one gets its appearance back.
  const session = { interrupted: false };
  const unwatch = watchSignals(session);
  try {
    const result = await captureIos(config, {
      out: options.out,
      only: options.only?.split(",").filter(Boolean),
      device: options.device,
      dark: options["no-dark"] ? false : undefined,
      session,
    });
    return result.interrupted ? 130 : 0;
  } finally {
    unwatch();
  }
}

async function captureComponentsCommand(argv) {
  const options = parse(argv, {
    config: "value",
    out: "value",
    root: "value",
    interactive: "flag",
    "no-interactive": "flag",
    only: "value",
    timeout: "value",
  });
  const timeoutMs =
    options.timeout === undefined ? undefined : Number(options.timeout);
  if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0))
    throw new ConfigError("--timeout takes a positive number of milliseconds");
  let config = null;
  try {
    config = loadConfig(options.config);
  } catch (error) {
    if (options.config || (!options.root && !options.out)) throw error;
    config = {
      file: null,
      configDir: resolve(options.root ?? "."),
      raw: {},
      out: options.out ? resolve(options.out) : undefined,
    };
  }
  const interactive = options["no-interactive"]
    ? false
    : options.interactive
      ? true
      : undefined;
  const { captureComponents } = await import("./capture-components.mjs");
  await captureComponents(config, {
    out: options.out,
    root: options.root ? resolve(options.root) : undefined,
    interactive,
    only: options.only?.split(",").filter(Boolean),
    timeoutMs,
  });
  return 0;
}

/**
 * `kit compose … --canvas <dir>`: `kit.mjs` ships alone inside every kit,
 * so the canvas part is here. Takes `--canvas` (and `--out`) out of `argv`:
 * the page is written into the canvas folder, as `--out` names it (inside
 * the folder) or as `<frame id>.html`. Returns `{ argv, canvas }` with the
 * `--out` the kit tool is given, or null when there is no `--canvas`.
 */
export function composeCanvasArgs(argv, cwd = process.cwd()) {
  const at = argv.indexOf("--canvas");
  if (at === -1) return null;
  const dir = argv[at + 1];
  if (dir === undefined || dir.startsWith("--"))
    throw new ConfigError("--canvas needs a folder");
  const rest = [...argv.slice(0, at), ...argv.slice(at + 2)];
  if (!rest.includes("compose"))
    throw new ConfigError("--canvas goes with kit compose");
  const frameAt = rest.indexOf("--frame");
  const frame = frameAt === -1 ? undefined : rest[frameAt + 1];
  if (!frame) throw new ConfigError("compose needs --frame <id>");
  const root = resolve(cwd, dir);
  const outAt = rest.indexOf("--out");
  let out;
  if (outAt !== -1) {
    if (rest[outAt + 1] === undefined)
      throw new ConfigError("--out needs a value");
    out = resolve(cwd, rest[outAt + 1]);
    rest.splice(outAt, 2);
  }
  return { argv: rest, frame, root, out, dir };
}

/**
 * Throws unless `out` is a file inside the canvas folder `root`, by real
 * path (a link inside the folder to elsewhere does not count), with no part
 * of its path a name Windows keeps for a device.
 */
async function checkCanvasOut(root, out, given) {
  const { isInside, realPathOf, reservedDeviceName, reservedNameMessage } =
    await import("./canvas/paths.mjs");
  // Compared by real path: the folder and --out may be spelled through
  // different links (/tmp and /private/tmp on macOS, a cwd reached by a
  // linked folder), and a link inside the folder may lead out of it.
  const realRoot = realPathOf(root);
  const realOut = realPathOf(out);
  const inside = relative(realRoot, realOut);
  if (
    !inside ||
    inside.startsWith("..") ||
    isAbsolute(inside) ||
    !isInside(realRoot, realOut)
  )
    throw new ConfigError(
      `--out ${relative(process.cwd(), out) || out} is not inside the canvas folder ${given}`,
    );
  // A link at the name (one that points nowhere yet included) would take
  // the write wherever it points.
  let link = false;
  try {
    link = lstatSync(out).isSymbolicLink();
  } catch {
    // Nothing there yet.
  }
  if (link)
    throw new ConfigError(
      `--out ${relative(process.cwd(), out) || out} is a link; give a file name in the canvas folder ${given}`,
    );
  for (const segment of inside.split(/[\\/]/))
    if (reservedDeviceName(segment))
      throw new ConfigError(reservedNameMessage(segment));
}

/** After a compose into a canvas: the page's entry in `canvas.json`, with
 *  the frame's size as its viewport. */
async function placeComposedPage({ root, out, frame, kitDir }, io) {
  const { loadKit } = await import("./kit.mjs");
  const row = loadKit(kitDir).byId?.get(frame);
  const viewport =
    Number.isFinite(row?.width) && row.width > 0
      ? {
          width: row.width,
          ...(Number.isFinite(row?.height) && row.height > 0
            ? { height: row.height }
            : {}),
        }
      : null;
  const { resolveRoots, layoutPath } = await import("./canvas/discover.mjs");
  const { CanvasModel } = await import("./canvas/model.mjs");
  const { toKey, realPathOf } = await import("./canvas/paths.mjs");
  const { roots } = resolveRoots([root]);
  const model = new CanvasModel({
    roots,
    layoutFile: layoutPath(roots),
  });
  model.scan();
  // By real path, as checkCanvasOut compared them.
  const key = toKey(relative(realPathOf(root), realPathOf(out)));
  const result = model.updateEntries(
    new Map([[key, viewport ? { viewport } : {}]]),
  );
  if (!result.saved)
    io.err(
      `design-kit: ${key} is in the canvas folder, but canvas.json could not take its size (${result.heldFor})`,
    );
  else
    io.out(
      `on the canvas as ${key}${viewport ? ` at ${viewport.width}×${viewport.height ?? "auto"}` : ""}`,
    );
}

/**
 * The files a kit command reads from the command line (`--img`, `--page`,
 * `--slot <name>=<file>`): never the CodePress sign-in, under any name or
 * link, which would land in the page it writes.
 */
async function refuseSignInFiles(argv) {
  const { isPrivatePath } = await import("./canvas/account.mjs");
  for (let at = 0; at < argv.length - 1; at += 1) {
    const flag = argv[at];
    if (flag !== "--img" && flag !== "--page" && flag !== "--slot") continue;
    const value = argv[at + 1];
    const given =
      flag === "--slot" ? value.slice(value.indexOf("=") + 1) : value;
    if (given && existsSync(given) && isPrivatePath(resolve(given)))
      throw new ConfigError(
        `${flag} ${value}: that is the CodePress sign-in file; it is never put on a page.`,
      );
  }
}

async function kitCommand(
  argv,
  env,
  io = { out: console.log, err: console.error },
) {
  const { run } = await import("./kit.mjs");
  await refuseSignInFiles(argv);
  let defaultDir = resolve("design-kit");
  if (!argv.includes("--kit") && !env.DESIGN_KIT_DIR) {
    try {
      const config = loadConfig();
      if (config.out) defaultDir = config.out;
    } catch {
      // No usable config: the kit folder comes from --kit or ./design-kit.
    }
    if (!existsSync(defaultDir)) defaultDir = process.cwd();
  }
  const canvas = composeCanvasArgs(argv);
  if (!canvas) return run(argv, undefined, env, defaultDir);
  const { titleFileName } = await import("./canvas/pages.mjs");
  let out = canvas.out;
  if (!out) {
    try {
      out = resolve(canvas.root, titleFileName(canvas.frame, ".html"));
    } catch (error) {
      throw new ConfigError(error.message);
    }
  }
  await checkCanvasOut(canvas.root, out, canvas.dir);
  mkdirSync(dirname(out), { recursive: true });
  const code = run([...canvas.argv, "--out", out], undefined, env, defaultDir);
  if (code !== 0) return code;
  const kitAt = argv.indexOf("--kit");
  const kitDir = resolve(
    kitAt !== -1 ? argv[kitAt + 1] : (env.DESIGN_KIT_DIR ?? defaultDir),
  );
  await placeComposedPage({ ...canvas, out, kitDir }, io);
  return 0;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const [command, sub, ...rest] = argv;
  try {
    if (!command) {
      console.log(USAGE);
      return 2;
    }
    if (command === "canvas") {
      if (argv.some((arg) => arg === "--help" || arg === "-h")) {
        const { CANVAS_USAGE } = await import("./canvas/cli.mjs");
        console.log(CANVAS_USAGE);
        return 0;
      }
      const { canvasCommand } = await import("./canvas/cli.mjs");
      return await canvasCommand(argv.slice(1));
    }
    if (command === "replica") {
      const { replicaCommand } = await import("./replica-check.mjs");
      return await replicaCommand(argv.slice(1));
    }
    // `kit --help` is the kit tool's own usage; anywhere else, this one.
    if (
      command !== "kit" &&
      argv.some((arg) => arg === "--help" || arg === "-h")
    ) {
      console.log(USAGE);
      return 0;
    }
    if (command === "--version") {
      console.log(VERSION);
      return 0;
    }
    // `kit canvas …` is `canvas --kit …`.
    if (command === "kit" && sub === "canvas") {
      const { CANVAS_USAGE, canvasCommand, kitCanvasArgs } =
        await import("./canvas/cli.mjs");
      if (rest.some((arg) => arg === "--help" || arg === "-h")) {
        console.log(CANVAS_USAGE);
        return 0;
      }
      return await canvasCommand(kitCanvasArgs(rest), { env });
    }
    if (command === "kit") return await kitCommand(argv.slice(1), env);
    if (command === "init") {
      const options = parse(argv.slice(1), {
        root: "value",
        "dry-run": "flag",
        force: "flag",
        "workflow-only": "flag",
        storage: "value",
        pages: "flag",
      });
      const { init } = await import("./init.mjs");
      return init({
        root: options.root ?? ".",
        dryRun: Boolean(options["dry-run"]),
        force: Boolean(options.force),
        workflowOnly: Boolean(options["workflow-only"]),
        storage: options.storage,
        pages: Boolean(options.pages),
      });
    }
    if (command === "ci-check") {
      const options = parse(argv.slice(1), {
        config: "value",
        since: "value",
        "kit-created": "value",
        "no-kit": "flag",
        force: "flag",
        package: "value",
        "max-age-days": "value",
        repo: "value",
        branch: "value",
      });
      const { ciCheckCommand } = await import("./ci.mjs");
      return await ciCheckCommand(options, { env });
    }
    if (command === "ci-cleanup") {
      const options = parse(argv.slice(1), {
        keep: "value",
        repo: "value",
        branch: "value",
      });
      const { ciCleanupCommand } = await import("./ci.mjs");
      return ciCleanupCommand(options, { env });
    }
    if (command === "upload" || command === "fetch" || command === "latest") {
      const spec = {
        config: "value",
        branch: "value",
        repo: "value",
        ...(command === "upload"
          ? {
              dir: "value",
              sha: "value",
              canvas: "flag",
              "complete-pages": "flag",
            }
          : { "token-file": "value" }),
        ...(command === "fetch"
          ? { out: "value", url: "value", sha: "value" }
          : {}),
      };
      const options = parse(argv.slice(1), spec);
      const storage = await import("./storage/index.mjs");
      const run = {
        upload: storage.uploadCommand,
        fetch: storage.fetchCommand,
        latest: storage.latestCommand,
      }[command];
      return await run(options, { env });
    }
    if (command === "setup-guide") {
      parse(argv.slice(1), {});
      process.stdout.write(readFileSync(SETUP_GUIDE, "utf8"));
      return 0;
    }
    if (command === "storybook-guide") {
      parse(argv.slice(1), {});
      process.stdout.write(readFileSync(STORYBOOK_GUIDE, "utf8"));
      return 0;
    }
    if (command === "validate") {
      const options = parse(argv.slice(1), { config: "value" });
      const config = loadConfig(options.config);
      console.log(`${config.file}: valid (version 1)`);
      return 0;
    }
    if (command === "serve") {
      const { serveCommand } = await import("./serve.mjs");
      return await serveCommand(argv.slice(1));
    }
    if (command === "capture" && sub === "stories")
      return await captureStories(rest);
    if (command === "capture" && sub === "pages")
      return await capturePagesCommand(rest);
    if (command === "capture" && sub === "ios")
      return await captureIosCommand(rest);
    if (command === "capture" && sub === "components")
      return await captureComponentsCommand(rest);
    if (command === "annotate") {
      const { annotateCommand } = await import("./annotate-cli.mjs");
      return await annotateCommand(argv.slice(1));
    }
    throw new ConfigError(`unknown command "${argv.join(" ")}"\n\n${USAGE}`);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`design-kit: ${error.message}`);
      return 2;
    }
    console.error(`design-kit: ${error?.message ?? error}`);
    return 1;
  }
}
