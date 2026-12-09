/**
 * `design-kit canvas [paths|urls…]` and `design-kit canvas build`.
 */
import nodePath from "node:path";

import { ConfigError } from "../config.mjs";
import { layoutPath, resolveRoots } from "./discover.mjs";
import { displayPath } from "./paths.mjs";

export const CANVAS_USAGE = `usage: design-kit canvas [paths|urls…] [--port <n>] [--open] [--title <text>]
       design-kit canvas build [paths|urls…] --out <file.html> [--title <text>]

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
                    opens offline, with no server`;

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
    });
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

  const { options, positionals } = parseCanvasArgs(argv, {
    port: "value",
    open: "flag",
    title: "value",
  });
  const port = options.port === undefined ? undefined : Number(options.port);
  if (
    port !== undefined &&
    !(Number.isInteger(port) && port >= 0 && port < 65536)
  )
    throw new ConfigError("--port takes a port number");
  const { roots, urls } = rootsOf(positionals, cwd);
  const { DEFAULT_PORT, startCanvasServer } = await import("./server.mjs");
  const asked = port ?? DEFAULT_PORT;
  const server = await startCanvasServer({
    roots,
    urls,
    layoutFile: layoutPath(roots, cwd),
    title: options.title,
    port: asked,
    viewerDir: io.viewerDir,
    ...(io.frameCheck ? { frameCheck: io.frameCheck } : {}),
    cwd,
    log: (line) => out(`  ${line}`),
  });
  const state = server.model.state();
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
  io.onServer?.(server);
  if (io.waitForExit === false) return 0;
  await new Promise((resolve) => {
    const stop = () => {
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
        process.off(signal, stop);
      server.close().then(resolve);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      process.on(signal, stop);
  });
  return 0;
}
