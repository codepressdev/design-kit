/**
 * The local canvas server (`design-kit canvas`): Node built-ins only.
 *
 * - Listens on 127.0.0.1 alone, at `port` or the next free one, and answers
 *   only requests addressed to it by that name (`Host`), so a page on another
 *   site cannot reach it through a rebound DNS name.
 * - Serves the viewer, the canvas's state (`/_canvas/state`, and each change
 *   over server-sent events at `/_canvas/events`), each page's document
 *   (`/_canvas/doc`), and the roots' files under `/f/<token>/<root>/<path>`,
 *   where the token is random per run. Nothing outside a root is served: a
 *   `..`, a malformed path or a symlink out of the root is a 404.
 * - Every document it serves for a page carries `Content-Security-Policy:
 *   sandbox allow-scripts`, so a page opened on its own still runs with an
 *   opaque origin, as it does in its frame on the canvas.
 * - Writes (a page's move into `canvas.json`, a dropped file, a pasted URL)
 *   take a JSON or file body and the per-run write token, which only the
 *   viewer's own page carries.
 * - Watches the roots (`fs.watch`) and, after a short quiet spell, reads them
 *   again and tells the viewer what changed.
 * - Serves the page runtimes (`/_canvas/runtime/<name>.js`) a JSX or Mermaid
 *   page loads, and asks each URL page's site once whether it may be framed
 *   (`framing.mjs`), telling the viewer when it has answered.
 * - Shares the canvas with the person's team (`ShareFlow`): `POST
 *   /_canvas/share`, `/_canvas/share/cancel` and `/_canvas/invite` take the
 *   write token; the sign-in's browser comes back to `GET
 *   /_canvas/oauth/callback`, which only a sign-in this server started (its
 *   random `state`) is answered by. The share's status goes to the viewer
 *   as `share` events; it never carries a token.
 * - A kit canvas (`design-kit canvas --kit`, `kit`: a `KitSource`) serves
 *   `canvas-index.json` and each document it names (`screens/…`,
 *   `components/…`, composed when asked), the same paths a static export
 *   holds, and a `kit` event whenever the kit changes. Sharing it shares its
 *   screens, composed into `kitShareDir` first.
 * - `--live` pages (`live`) are framed from the app's dev server without
 *   being asked (live-source.mjs); every other URL page still is.
 * - A kit canvas with native iOS screens opens any of them live in a
 *   simulator from CodePress Terminal's pool (ios-live.mjs): the routes under
 *   `/_canvas/ios-live/` and its stream's WebSocket take the write token,
 *   and changes go to the viewer as `ios-live` events. Terminal's address
 *   and host secret never leave this server.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  watch as fsWatch,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import nodePath from "node:path";
import { pipeline } from "node:stream";

import { AccountStore, isPrivatePath } from "./account.mjs";
import {
  CALLBACK_PATH,
  CodePressClient,
  callbackUri,
  redirectUrisFrom,
} from "./codepress.mjs";
import {
  LAYOUT_FILE,
  httpUrl,
  pageKind,
  resolveRoots,
  urlFileText,
} from "./discover.mjs";
import { CANVAS_INDEX_FILE } from "./kit-index.mjs";
import { mimeType, pageDocument } from "./documents.mjs";
import { checkFraming } from "./framing.mjs";
import { CanvasModel } from "./model.mjs";
import {
  ignoredWatchPath,
  isInside,
  keyToUrlPath,
  reservedDeviceName,
  reservedNameMessage,
  resolveUnder,
} from "./paths.mjs";
import {
  createIosLiveBridge,
  DEFAULT_MAX_TILES,
  IOS_LIVE_STREAM_PREFIX,
} from "./ios-live.mjs";
import { RUNTIME_FOR_KIND, runtimeAsset, runtimeFor } from "./runtime.mjs";
import { refuseUpgrade } from "./ws.mjs";
import { ShareFlow, callbackPage } from "./share.mjs";
import { viewerAssets, viewerHtml } from "./viewer-shell.mjs";

export const DEFAULT_PORT = 4747;
/** How many ports after the asked one are tried. */
export const PORT_ATTEMPTS = 20;
/** The quiet spell after a file event before the roots are read again. */
export const WATCH_DEBOUNCE_MS = 150;
/** The biggest file a drop may add. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;

/** Where a page's frame points the people who want the real thing. */
export const SHARE_URL = "https://codepress.dev";

const SANDBOX_CSP = "sandbox allow-scripts";

/** What `/_canvas/hello` answers as `app`. */
export const CANVAS_APP = "design-kit-canvas";

/**
 * Listens on `host` at `port`, or the next free port up to `attempts`
 * tries; resolves the port it got. `port` 0 takes any free port.
 */
export function listen(
  server,
  { port, host = "127.0.0.1", attempts = PORT_ATTEMPTS },
) {
  return new Promise((resolve, reject) => {
    let tried = 0;
    const attempt = (at) => {
      const onError = (error) => {
        server.off("listening", onListening);
        tried += 1;
        if (error?.code === "EADDRINUSE" && at !== 0 && tried < attempts)
          attempt(at + 1);
        else reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve(server.address().port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(at, host);
    };
    attempt(port);
  });
}

/** A file name a drop may add: its base name, without characters no OS
 *  allows in one, of a page type; or null. A name Windows keeps for a device
 *  (`nul.html`) throws a `ReservedNameError`, so the drop says why. */
export function uploadName(raw) {
  if (typeof raw !== "string") return null;
  const base = raw.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base
    .replace(/[<>:"|?*\u0000-\u001f]/g, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!clean || clean.length > 200 || !pageKind(clean)) return null;
  if (reservedDeviceName(clean)) throw new ReservedNameError(clean);
  return clean;
}

/** A file name no Windows folder can hold (`con`, `nul`, `com1`…). */
export class ReservedNameError extends Error {
  constructor(name) {
    super(reservedNameMessage(name));
    this.name = "ReservedNameError";
  }
}

/** `dir/name`, or `dir/name (2).ext` and so on when it is taken. */
export function freeName(dir, name) {
  const ext = nodePath.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = nodePath.join(
      dir,
      n === 1 ? name : `${stem} (${n})${ext}`,
    );
    if (!existsSync(candidate)) return candidate;
  }
  return null;
}

/** A `.url` file's name for `url`: its host and path, as a file name. */
export function linkFileName(url) {
  const parsed = new URL(url);
  const words = `${parsed.hostname}${parsed.pathname}`
    .replace(/\/+$/, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${words || "link"}.url`;
}

async function readJsonBody(request) {
  const text = (await readBody(request, MAX_JSON_BYTES)).toString("utf8");
  return text.trim() ? JSON.parse(text) : {};
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

/**
 * Starts the canvas server. Resolves `{ url, port, host, model, close }`.
 *
 * @param {{ roots: object[], urls?: string[], layoutFile: string,
 *   title?: string, port?: number, host?: string, viewerDir?: string,
 *   cwd?: string, debounceMs?: number, log?: (line: string) => void,
 *   frameCheck?: (url: string) => Promise<{ frame: string, reason?: string }>,
 *   watch?: typeof import("node:fs").watch,
 *   codepress?: () => import("./codepress.mjs").CodePressClient }} options
 *   `codepress` makes the client sharing signs in and publishes with
 *   (tests give one with a stand-in `fetch`); by default the sign-in kept
 *   in the OS user config folder, for `CODEPRESS_API_URL` or production.
 *   `iosLive` (a kit canvas only): `false` turns live simulator tiles off;
 *   an object sets `maxTiles` and, for tests, `discover` (where Terminal's
 *   pool is) and `request`.
 */
export async function startCanvasServer({
  roots,
  urls = [],
  layoutFile,
  title,
  port = DEFAULT_PORT,
  host = "127.0.0.1",
  viewerDir,
  cwd = process.cwd(),
  debounceMs = WATCH_DEBOUNCE_MS,
  log = () => {},
  frameCheck = checkFraming,
  watch = fsWatch,
  codepress = () => new CodePressClient({ store: new AccountStore() }),
  kit = null,
  kitShareDir = null,
  live = [],
  iosLive = {},
}) {
  const assets = await viewerAssets(viewerDir);
  const model = new CanvasModel({ roots, urls, layoutFile, title, cwd, live });
  model.scan();
  const fileToken = randomBytes(12).toString("hex");
  const writeToken = randomBytes(24).toString("hex");
  const uploadDir = roots.find((root) => root.type === "dir")?.path ?? null;
  const clients = new Set();
  let boundPort = 0;

  const allowedHosts = () =>
    new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);

  const broadcast = () => {
    const data = `event: state\ndata: ${JSON.stringify(model.state())}\n\n`;
    for (const client of clients) client.write(data);
  };
  // A kit canvas: each change of the kit (manifest.json, a newer kit
  // polled) tells the viewer, which reads canvas-index.json again.
  const kitEvent = () =>
    `event: kit\ndata: ${JSON.stringify({ version: kit.version, sha: kit.sha })}\n\n`;
  const stopKit = kit
    ? kit.onChange(() => {
        const data = kitEvent();
        for (const client of clients) client.write(data);
      })
    : null;

  // A kit canvas's live iOS tiles: Terminal's simulators, through here.
  const iosBridge =
    kit && iosLive !== false
      ? createIosLiveBridge({
          kit,
          maxTiles: iosLive?.maxTiles ?? DEFAULT_MAX_TILES,
          ...(iosLive?.discover ? { discover: iosLive.discover } : {}),
          ...(iosLive?.request ? { request: iosLive.request } : {}),
          log,
          broadcast: (event) => {
            const data = `event: ios-live\ndata: ${JSON.stringify(event)}\n\n`;
            for (const client of clients) client.write(data);
          },
        })
      : null;

  // Each URL page's site is asked once whether it may be framed; one that
  // could not be reached is asked again on a later read, a minute on.
  const asking = new Set();
  let closed = false;
  const askFrames = () => {
    for (const url of model.linkUrls()) {
      const known = model.frames.get(url);
      if (asking.has(url)) continue;
      if (
        known &&
        !(known.frame === "unknown" && Date.now() - known.at > 60_000)
      )
        continue;
      asking.add(url);
      Promise.resolve()
        .then(() => frameCheck(url))
        .catch(() => ({ frame: "unknown" }))
        .then((result) => {
          asking.delete(url);
          if (closed) return;
          const changed = model.setFrame(url, {
            frame: result?.frame ?? "unknown",
            ...(result?.reason ? { reason: result.reason } : {}),
            at: Date.now(),
          });
          if (changed) broadcast();
        });
    }
  };

  // Sharing: made on first use, as its client reads the sign-in file.
  let shareFlow = null;
  const shareEvent = (status) =>
    `event: share\ndata: ${JSON.stringify(status)}\n\n`;
  /** Whether a sign-in is kept (so the viewer knows to open a window for
   *  one on the click itself, before a popup blocker would refuse it). */
  const signedIn = () => {
    try {
      return flow().client.signedIn();
    } catch {
      return false;
    }
  };
  const shareStatus = () => ({
    ...(shareFlow?.status ?? { phase: "idle" }),
    signedIn: signedIn(),
  });
  const flow = () => {
    if (shareFlow) return shareFlow;
    // Every port `design-kit canvas` tries is registered at once, so moving
    // to the next port never needs a new registration.
    const inRange =
      boundPort >= DEFAULT_PORT && boundPort < DEFAULT_PORT + PORT_ATTEMPTS;
    shareFlow = new ShareFlow({
      client: codepress(),
      model: kit ? kitShareModel() : model,
      redirectUri: callbackUri(boundPort),
      runtimeDir: assets.dir,
      registerUris: inRange
        ? redirectUrisFrom(DEFAULT_PORT, PORT_ATTEMPTS)
        : undefined,
      log,
      onChange: (status) => {
        const data = shareEvent({ ...status, signedIn: signedIn() });
        for (const client of clients) client.write(data);
      },
    });
    return shareFlow;
  };

  // A kit canvas shares its screens: composed into a folder of their own,
  // whose canvas.json keeps the team link, so sharing again updates it.
  // Composed only when Share is pressed: reading the share's status does
  // not compose the kit.
  let shareModel = null;
  const kitShareModel = () => {
    if (shareModel) return shareModel;
    mkdirSync(kitShareDir, { recursive: true });
    shareModel = new CanvasModel({
      roots: resolveRoots([kitShareDir]).roots,
      layoutFile: nodePath.join(kitShareDir, LAYOUT_FILE),
      title: kit.title,
    });
    return shareModel;
  };

  const rescan = () => {
    try {
      if (model.scan()) broadcast();
      askFrames();
    } catch (error) {
      log(`could not read the canvas again: ${error?.message ?? error}`);
    }
  };

  let timer = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      rescan();
    }, debounceMs);
  };

  // Watching: each folder root recursively, each file root's folder, and the
  // layout file's folder. A folder fs.watch cannot watch is read every
  // second instead. Under a folder root, changes in `node_modules`, `.git`
  // and dot-folders are ignored, as discovery ignores them, so an install
  // or a git checkout in the folder reads nothing again.
  const watchers = [];
  const watched = new Set();
  let polling = null;
  const watchDir = (dir, recursive, filter) => {
    const id = `${dir}|${recursive}`;
    if (watched.has(id)) return;
    watched.add(id);
    try {
      const watcher = watch(dir, { recursive }, (_event, name) => {
        if (filter && name && !filter(String(name))) return;
        schedule();
      });
      watcher.on("error", () => startPolling());
      watchers.push(watcher);
    } catch {
      startPolling();
    }
  };
  const startPolling = () => {
    if (polling) return;
    polling = setInterval(rescan, 1_000);
    polling.unref?.();
  };
  for (const root of roots) {
    if (root.type === "dir")
      watchDir(root.path, true, (name) => !ignoredWatchPath(name));
    else {
      const base = nodePath.basename(root.path);
      watchDir(nodePath.dirname(root.path), false, (name) => name === base);
    }
  }
  if (
    !kit &&
    !roots.some(
      (root) => root.type === "dir" && isInside(root.path, layoutFile),
    )
  )
    watchDir(
      nodePath.dirname(layoutFile),
      false,
      (name) => name === LAYOUT_FILE,
    );

  const send = (response, status, body, headers = {}) => {
    response.writeHead(status, {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    });
    response.end(body);
  };
  const json = (response, status, value) =>
    send(response, status, JSON.stringify(value), {
      "Content-Type": "application/json; charset=utf-8",
    });
  const notFound = (response) =>
    send(response, 404, "Not found", {
      "Content-Type": "text/plain; charset=utf-8",
    });

  /** The URL path a page's root is served at. */
  const rootHref = (index) => `/f/${fileToken}/${index}/`;

  /** Where a page loads runtime `name` from: its hash in the URL, so a
   *  frame drawn again takes it from the browser's cache. */
  const runtimeHref = (name, hash) => `/_canvas/runtime/${name}.js?v=${hash}`;

  const pageDocFor = async (page) => {
    const runtime = runtimeFor(page.kind);
    const asset = runtime ? await runtimeAsset(runtime, assets.dir) : null;
    const runtimeSrc = asset ? (name) => runtimeHref(name, asset.hash) : null;
    const root = roots[page.root];
    const prefix = rootHref(page.root);
    if (root.type === "file")
      return pageDocument(page, {
        baseHref: prefix,
        fileHref: prefix + encodeURIComponent(nodePath.basename(root.path)),
        runtimeSrc,
      });
    const cut = page.rel.lastIndexOf("/");
    const dirRel = cut === -1 ? "" : page.rel.slice(0, cut);
    return pageDocument(page, {
      baseHref: prefix + (dirRel ? `${keyToUrlPath(dirRel)}/` : ""),
      fileHref: prefix + keyToUrlPath(page.rel),
      runtimeSrc,
    });
  };

  /** The real file a `/f/<token>/<root>/<path>` names, or null. */
  const servedFile = (rest) => {
    const slash = rest.indexOf("/");
    if (slash < 1) return null;
    const index = Number(rest.slice(0, slash));
    const root = Number.isInteger(index) ? roots[index] : undefined;
    if (!root) return null;
    const urlPath = rest.slice(slash + 1);
    let target;
    if (root.type === "file") {
      // A file root serves that one file, by its name.
      if (decodeURIComponentSafe(urlPath) !== nodePath.basename(root.path))
        return null;
      target = root.path;
    } else {
      target = resolveUnder(root.path, urlPath);
      if (!target) return null;
    }
    try {
      const real = realpathSync(target);
      const inside =
        root.type === "file" ? real === root.real : isInside(root.real, real);
      // A sign-in file is never served, even from inside a root.
      if (!inside || isPrivatePath(real)) return null;
      const stat = statSync(real);
      return stat.isFile() ? { real, stat } : null;
    } catch {
      return null;
    }
  };

  const handle = async (request, response) => {
    if (!allowedHosts().has(String(request.headers.host ?? "").toLowerCase()))
      return send(response, 421, "Wrong host", {
        "Content-Type": "text/plain; charset=utf-8",
      });
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = request.method ?? "GET";

    if (method === "GET" || method === "HEAD") {
      if (path === "/" || path === "/index.html") {
        const state = model.state();
        return send(
          response,
          200,
          viewerHtml({
            title: state.title,
            config: {
              mode: "live",
              writeToken,
              shareUrl: SHARE_URL,
              canAdd: uploadDir !== null,
              ...(kit ? { kit: { index: CANVAS_INDEX_FILE } } : {}),
              ...(iosBridge ? { iosLive: true } : {}),
            },
          }),
          {
            "Content-Type": "text/html; charset=utf-8",
            "Referrer-Policy": "no-referrer",
            // The viewer's own page: never framed by another site.
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "frame-ancestors 'none'",
          },
        );
      }
      if (path === "/_canvas/viewer.js")
        return send(response, 200, assets.js, {
          "Content-Type": "text/javascript; charset=utf-8",
        });
      if (path === "/_canvas/viewer.css")
        return send(response, 200, assets.css, {
          "Content-Type": "text/css; charset=utf-8",
        });
      if (path === "/_canvas/state") return json(response, 200, model.state());
      if (kit && path === `/${CANVAS_INDEX_FILE}`)
        return json(response, 200, kit.index);
      if (
        kit &&
        (path.startsWith("/screens/") || path.startsWith("/components/"))
      ) {
        let doc;
        try {
          doc = kit.document(decodeURIComponentSafe(path.slice(1)) ?? "");
        } catch (error) {
          log(`could not compose ${path}: ${error?.message ?? error}`);
          return send(response, 500, "This screen could not be composed.", {
            "Content-Type": "text/plain; charset=utf-8",
          });
        }
        if (doc === null) return notFound(response);
        return send(response, 200, method === "HEAD" ? "" : doc, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": SANDBOX_CSP,
          "Referrer-Policy": "no-referrer",
        });
      }
      // Who this is: another process (an agent's `design-kit canvas mcp`)
      // looking for a canvas already open on its folder asks here.
      if (path === "/_canvas/hello")
        return json(response, 200, {
          app: CANVAS_APP,
          pid: process.pid,
          roots: roots.map((root) => root.real),
        });
      if (path === "/_canvas/share") return json(response, 200, shareStatus());
      if (iosBridge?.handles(path)) {
        const answer = await iosBridge.route({
          method: "GET",
          path,
          searchParams: url.searchParams,
          token: request.headers["x-canvas-token"],
          writeToken,
          readJson: async () => ({}),
        });
        return answer
          ? json(response, answer.status, answer.body)
          : notFound(response);
      }
      if (path === CALLBACK_PATH) {
        // The browser's way back from sign-in: answered only for the
        // sign-in this server started (its `state`), and never cached.
        const result = shareFlow
          ? await shareFlow.callback(url.searchParams)
          : {
              ok: false,
              status: 400,
              message:
                "This sign-in link is out of date. Go back to the canvas and share again.",
            };
        return send(response, result.status ?? 200, callbackPage(result), {
          "Content-Type": "text/html; charset=utf-8",
          "Referrer-Policy": "no-referrer",
        });
      }
      if (path === "/_canvas/events") {
        response.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        response.write(
          `retry: 1000\nevent: state\ndata: ${JSON.stringify(model.state())}\n\n`,
        );
        response.write(shareEvent(shareStatus()));
        if (kit) response.write(kitEvent());
        clients.add(response);
        request.on("close", () => clients.delete(response));
        return undefined;
      }
      if (path === "/_canvas/doc") {
        const page = model.page(url.searchParams.get("key") ?? "");
        if (!page || page.kind === "link") return notFound(response);
        let doc;
        try {
          doc = await pageDocFor(page);
        } catch (error) {
          if (runtimeFor(page.kind))
            log(`could not load a page runtime: ${error?.message ?? error}`);
          return notFound(response);
        }
        return send(response, 200, doc, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": SANDBOX_CSP,
          "Referrer-Policy": "no-referrer",
        });
      }
      const runtime = /^\/_canvas\/runtime\/([a-z]+)\.js$/.exec(path);
      if (runtime) {
        if (!Object.values(RUNTIME_FOR_KIND).includes(runtime[1]))
          return notFound(response);
        let asset;
        try {
          asset = await runtimeAsset(runtime[1], assets.dir);
        } catch (error) {
          log(`could not load a page runtime: ${error?.message ?? error}`);
          return send(response, 500, "This page runtime is not built.", {
            "Content-Type": "text/plain; charset=utf-8",
          });
        }
        // The same script for as long as its hash names it.
        const current = url.searchParams.get("v") === asset.hash;
        return send(response, 200, method === "HEAD" ? "" : asset.code, {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": current
            ? "public, max-age=31536000, immutable"
            : "no-store",
          // Pages run with an opaque origin.
          "Access-Control-Allow-Origin": "*",
          "Cross-Origin-Resource-Policy": "cross-origin",
        });
      }
      const prefix = `/f/${fileToken}/`;
      if (path.startsWith(prefix)) {
        const found = servedFile(path.slice(prefix.length));
        if (!found) return notFound(response);
        // Opened before answering: a file removed meanwhile, without
        // permission or held by another process on Windows is a 404.
        let fd;
        try {
          fd = openSync(found.real, "r");
        } catch {
          return notFound(response);
        }
        response.writeHead(200, {
          "Content-Type": mimeType(found.real),
          "Content-Length": found.stat.size,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          // Pages run with an opaque origin; they may read their own folder
          // (a module script, a fetch), which only they know the path of.
          "Access-Control-Allow-Origin": "*",
          "Content-Security-Policy": SANDBOX_CSP,
          "Referrer-Policy": "no-referrer",
        });
        if (method === "HEAD") {
          closeSync(fd);
          return response.end();
        }
        // A read that fails ends this response, not the server; a client
        // that goes away closes the file.
        pipeline(createReadStream(null, { fd }), response, () => {});
        return undefined;
      }
      return notFound(response);
    }

    if (method === "POST") {
      // Only the viewer's own page knows the token; a header also keeps
      // a plain cross-site form from ever reaching here.
      if (request.headers["x-canvas-token"] !== writeToken)
        return send(response, 403, "Forbidden");
      try {
        if (iosBridge?.handles(path)) {
          const answer = await iosBridge.route({
            method: "POST",
            path,
            searchParams: url.searchParams,
            token: request.headers["x-canvas-token"],
            writeToken,
            readJson: () => readJsonBody(request),
          });
          return answer
            ? json(response, answer.status, answer.body)
            : notFound(response);
        }
        if (path === "/_canvas/move") {
          const body = JSON.parse(
            (await readBody(request, MAX_JSON_BYTES)).toString("utf8"),
          );
          const point = (value) =>
            value && Number.isFinite(value.x) && Number.isFinite(value.y);
          if (typeof body?.key !== "string" || !point(body.placement))
            return json(response, 400, { error: "bad move" });
          const carried = Array.isArray(body.carried)
            ? body.carried.filter(
                (each) => typeof each?.id === "string" && point(each.placement),
              )
            : [];
          const result = model.move(body.key, body.placement, carried);
          broadcast();
          return json(response, 200, result);
        }
        if (path === "/_canvas/share") {
          const body = await readJsonBody(request);
          let status;
          try {
            // The screens as they are now go into the share's folder.
            if (kit) kit.prepareShare(kitShareDir);
            status = await flow().start({
              changeOrg: body?.changeOrg === true,
            });
          } catch (error) {
            status = {
              phase: "error",
              code: "failed",
              message: String(error?.message ?? error),
            };
          }
          return json(response, 200, { ...status, signedIn: signedIn() });
        }
        if (path === "/_canvas/share/cancel") {
          shareFlow?.cancel();
          return json(response, 200, shareStatus());
        }
        if (path === "/_canvas/invite") {
          const body = await readJsonBody(request);
          if (!shareFlow) return json(response, 409, { error: "Share first." });
          return json(response, 200, await shareFlow.invite(body?.emails));
        }
        if (path === "/_canvas/upload") {
          if (!uploadDir)
            return json(response, 409, {
              error: "This canvas has no folder to add files to.",
            });
          let name;
          try {
            name = uploadName(url.searchParams.get("name"));
          } catch (error) {
            if (error instanceof ReservedNameError)
              return json(response, 400, { error: error.message });
            throw error;
          }
          if (!name)
            return json(response, 400, {
              error:
                "Only .html, .svg, image, .md, .jsx, .tsx, .mmd and .url files can be added.",
            });
          const bytes = await readBody(request, MAX_UPLOAD_BYTES);
          const target = freeName(uploadDir, name);
          if (!target)
            return json(response, 409, { error: "That name is taken." });
          writeFileSync(target, bytes, { flag: "wx" });
          log(`added ${nodePath.basename(target)}`);
          rescan();
          return json(response, 200, { name: nodePath.basename(target) });
        }
        if (path === "/_canvas/link") {
          if (!uploadDir)
            return json(response, 409, {
              error: "This canvas has no folder to add links to.",
            });
          const body = JSON.parse(
            (await readBody(request, MAX_JSON_BYTES)).toString("utf8"),
          );
          const link = httpUrl(body?.url);
          if (!link)
            return json(response, 400, {
              error: "Paste an http or https URL.",
            });
          const target = freeName(uploadDir, linkFileName(link));
          if (!target)
            return json(response, 409, { error: "That name is taken." });
          writeFileSync(target, urlFileText(link), { flag: "wx" });
          log(`added ${nodePath.basename(target)}`);
          rescan();
          return json(response, 200, { name: nodePath.basename(target) });
        }
      } catch (error) {
        if (error?.status === 413)
          return json(response, 413, { error: "That file is too large." });
        if (error instanceof SyntaxError)
          return json(response, 400, { error: "bad request" });
        return json(response, 500, { error: String(error?.message ?? error) });
      }
      return notFound(response);
    }
    return send(response, 405, "Method not allowed", {
      Allow: "GET, HEAD, POST",
    });
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent)
        send(response, 500, String(error?.message ?? error));
      else response.destroy();
    });
  });
  // Only a live tile's stream is a WebSocket; every other upgrade is refused.
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => {});
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (!iosBridge || !path.startsWith(IOS_LIVE_STREAM_PREFIX))
      return refuseUpgrade(socket, "404 Not Found");
    return iosBridge.upgrade(request, socket, head, {
      allowedHosts: allowedHosts(),
      writeToken,
    });
  });
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(": keep-alive\n\n");
  }, 25_000);
  heartbeat.unref?.();

  boundPort = await listen(server, { port, host });
  askFrames();
  const close = () =>
    new Promise((resolve) => {
      closed = true;
      // Each simulator a live tile held is let go of (best effort, briefly).
      const released = iosBridge ? iosBridge.close() : Promise.resolve();
      stopKit?.();
      if (timer) clearTimeout(timer);
      shareFlow?.close();
      clearInterval(heartbeat);
      if (polling) clearInterval(polling);
      for (const watcher of watchers) watcher.close();
      for (const client of clients) client.end();
      clients.clear();
      released.finally(() => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    });
  return {
    url: `http://127.0.0.1:${boundPort}`,
    port: boundPort,
    host,
    model,
    server,
    fileToken,
    writeToken,
    rescan,
    broadcast,
    iosLive: iosBridge,
    close,
  };
}

function decodeURIComponentSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}
