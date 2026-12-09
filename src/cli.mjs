/**
 * The `design-kit` command line: capture a design kit from a Storybook build
 * and a running app, and compose mockups from it. Run `design-kit --help`.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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
      [--storage github|codepress|s3|r2]
                    --workflow-only --force rewrites just the workflow;
                    with --storage it also sets where the kit is stored
  upload            upload a built kit to the configured storage
                    (codepress, s3 or r2; github uploads in the workflow)
      --dir <kit> [--config <file>] [--branch <name>] [--sha <commit>]
  fetch             download the newest kit, once per commit (cached under
                    $TMPDIR/design-kit-<sha>); prints path=, sha=, branch=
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
  kit <info|find|show|compose> ...
                    look up and compose from a kit (\`design-kit kit --help\`)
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
    session,
  });
}

async function kitCommand(argv, env) {
  const { run } = await import("./kit.mjs");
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
  return run(argv, undefined, env, defaultDir);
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
    if (command === "kit") return await kitCommand(argv.slice(1), env);
    if (command === "init") {
      const options = parse(argv.slice(1), {
        root: "value",
        "dry-run": "flag",
        force: "flag",
        "workflow-only": "flag",
        storage: "value",
      });
      const { init } = await import("./init.mjs");
      return init({
        root: options.root ?? ".",
        dryRun: Boolean(options["dry-run"]),
        force: Boolean(options.force),
        workflowOnly: Boolean(options["workflow-only"]),
        storage: options.storage,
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
          ? { dir: "value", sha: "value" }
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
    if (command === "capture" && sub === "stories")
      return await captureStories(rest);
    if (command === "capture" && sub === "pages")
      return await capturePagesCommand(rest);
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
