/**
 * `design-kit serve <dir>`: serves a static web build, such as an Expo app's
 * `expo export --platform web` output, for `capture pages`. A path is the
 * file itself, then `<path>.html` (an Expo Router static route), then
 * `<path>/index.html`; a path with no extension that matches none of them
 * gets the root index.html (a single-page app). Zero dependencies.
 */
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";

import { ConfigError } from "./config.mjs";

export const DEFAULT_SERVE_PORT = 8090;
export const DEFAULT_SERVE_HOST = "127.0.0.1";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The file under `root` that answers `pathname`, or null. Never a file
 * outside `root`.
 */
export function resolveStaticFile(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const base = resolve(root, `.${decoded}`);
  if (base !== root && !base.startsWith(root + sep)) return null;
  const candidates = [
    base,
    `${base}.html`,
    join(base, "index.html"),
    ...(extname(decoded) ? [] : [join(root, "index.html")]),
  ];
  return candidates.find(isFile) ?? null;
}

/** Starts the server; resolves with it once it listens. */
export function serveStatic(dir, { port = DEFAULT_SERVE_PORT, host } = {}) {
  const root = resolve(dir);
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", "http://x");
    const file = resolveStaticFile(root, pathname);
    if (!file) {
      response.writeHead(404, { "content-type": TYPES[".txt"] });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type":
        TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).pipe(response);
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host ?? DEFAULT_SERVE_HOST, () => {
      server.off("error", fail);
      done(server);
    });
  });
}

/**
 * The command: serves until SIGINT or SIGTERM (the capture stops its start
 * command with SIGTERM), then exits 0.
 */
export async function serveCommand(args, { log = console.log } = {}) {
  const [dir, ...rest] = args;
  if (!dir || dir.startsWith("--"))
    throw new ConfigError(
      "serve needs the folder to serve: design-kit serve <dir> [--port <n>]",
    );
  let port = DEFAULT_SERVE_PORT;
  let host = DEFAULT_SERVE_HOST;
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]];
    if (value === undefined) throw new ConfigError(`${name} needs a value`);
    if (name === "--port") {
      port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new ConfigError(`--port takes a port number, got ${value}`);
    } else if (name === "--host") host = value;
    else throw new ConfigError(`serve: unknown option ${name}`);
  }
  const root = resolve(dir);
  let stat = null;
  try {
    stat = statSync(root);
  } catch {
    // reported below
  }
  if (!stat?.isDirectory())
    throw new ConfigError(
      `${root}: no such folder. Build the app first (for Expo: expo export --platform web).`,
    );
  const server = await serveStatic(root, { port, host });
  const address = server.address();
  log(`design-kit: serving ${root} at http://${host}:${address.port}/`);
  return new Promise((done) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      server.close(() => done(0));
      server.closeAllConnections?.();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}
