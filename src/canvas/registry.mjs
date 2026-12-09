/**
 * Which canvas viewer is open on which folder, so every agent session (each
 * a `design-kit canvas mcp` process) and a `design-kit canvas` the person
 * started share one viewer per folder instead of each starting its own.
 *
 * One small file per folder, in a per-user state folder (never in the
 * person's folder), named by a hash of the folder's real path:
 *
 *     { "pid", "state": "starting" | "ready", "url"?, "port"?, "root" }
 *
 * The file is also the claim: it is created exclusively (hard-linked into
 * place, so never seen half written) before a viewer starts, so of two
 * sessions starting at once one starts the viewer and the other waits for
 * its address. An entry belongs to its process while that process runs: it
 * is taken over (under a short lock, and only if unchanged) once its
 * process is gone or its port refuses or answers as something else. An
 * entry still starting, or whose viewer is slow to answer, is waited for
 * and never removed.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import nodePath from "node:path";

import { writeFileAtomic } from "./layout.mjs";
import { CANVAS_APP } from "./server.mjs";

/** How long a session waits for another one's viewer to start. */
export const START_WAIT_MS = 15_000;
const POLL_MS = 100;
const HELLO_TIMEOUT_MS = 1_500;

/** The folder the registry is kept in: `DESIGN_KIT_CANVAS_STATE`, else the
 *  per-user cache folder (`%LOCALAPPDATA%` on Windows, `$XDG_CACHE_HOME`
 *  or `~/.cache` elsewhere). */
export function registryDir(env = process.env, platform = process.platform) {
  if (env.DESIGN_KIT_CANVAS_STATE) return env.DESIGN_KIT_CANVAS_STATE;
  const base =
    platform === "win32"
      ? (env.LOCALAPPDATA ?? nodePath.join(homedir(), "AppData", "Local"))
      : (env.XDG_CACHE_HOME ?? nodePath.join(homedir(), ".cache"));
  return nodePath.join(base, "design-kit", "canvas-viewers");
}

/** The registry file for the folder whose real path is `rootReal`. Paths
 *  differ only in case on macOS and Windows are the same folder there. */
export function registryFile(rootReal, dir = registryDir()) {
  const id =
    process.platform === "win32" || process.platform === "darwin"
      ? rootReal.toLowerCase()
      : rootReal;
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 24);
  return nodePath.join(dir, `${hash}.json`);
}

/** Whether process `pid` is running (a process of another user counts). */
export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** The entry in `file`: null when there is none, `{}` when it cannot be
 *  read as one. */
export function readEntry(file) {
  try {
    const entry = JSON.parse(readFileSync(file, "utf8"));
    return entry && typeof entry === "object" ? entry : {};
  } catch (error) {
    return error?.code === "ENOENT" ? null : {};
  }
}

/**
 * `GET /_canvas/hello` at `port`: resolves `{ status: "answer", body }`,
 * `{ status: "refused" }` (nothing listens there) or `{ status: "unknown" }`
 * (a timeout, or an answer that is not JSON).
 */
export function hello(port, timeoutMs = HELLO_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/_canvas/hello",
        headers: { Host: `127.0.0.1:${port}` },
        timeout: timeoutMs,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          try {
            resolve({
              status: "answer",
              body:
                response.statusCode === 200
                  ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
                  : null,
            });
          } catch {
            resolve({ status: "answer", body: null });
          }
        });
        response.on("error", () => resolve({ status: "unknown" }));
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", (error) =>
      resolve({
        status: error?.code === "ECONNREFUSED" ? "refused" : "unknown",
      }),
    );
    request.end();
  });
}

function sameRoot(a, b) {
  return process.platform === "win32" || process.platform === "darwin"
    ? String(a).toLowerCase() === String(b).toLowerCase()
    : a === b;
}

/** How old a file is, in ms (Infinity when it cannot be read). */
function ageOf(file) {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return Infinity;
  }
}

/** How long after it was made an entry still `starting` is stale. */
export const STARTING_STALE_MS = 2 * START_WAIT_MS;

/** How long an unreadable entry or a takeover lock is given before it is
 *  taken as left behind by a process that died mid-write. */
export const ABANDONED_MS = 10_000;

/**
 * What an entry read from `file` is: `live` (a viewer of `rootReal` answers
 * at its port as its process), `stale` (its process is gone, nothing
 * listens at its port, or something else answers there), or `unknown` (it
 * is still starting, or its viewer did not answer in time). Only a stale
 * entry is ever taken over: an entry whose process is alive belongs to it.
 */
async function judge(entry, file, rootReal, helloTimeoutMs) {
  if (!Number.isInteger(entry.pid))
    return ageOf(file) > ABANDONED_MS ? "stale" : "unknown";
  if (!processAlive(entry.pid)) return "stale";
  if (entry.state !== "ready" || !Number.isInteger(entry.port))
    // A viewer starts in well under a second: an entry still starting long
    // after it was made is left by a process that died mid-start and whose
    // pid now belongs to another process.
    return Number.isFinite(entry.at) &&
      Date.now() - entry.at > STARTING_STALE_MS
      ? "stale"
      : "unknown";
  const said = await hello(entry.port, helloTimeoutMs);
  if (said.status === "refused") return "stale";
  if (said.status !== "answer") return "unknown";
  const body = said.body;
  return body?.app === CANVAS_APP &&
    body.pid === entry.pid &&
    Array.isArray(body.roots) &&
    body.roots.length === 1 &&
    sameRoot(body.roots[0], rootReal)
    ? "live"
    : "stale";
}

/**
 * Creates `file` holding `text` only if there is none, all at once: the
 * text goes to a file beside it that is then hard-linked into place, so no
 * reader ever sees it empty or half written. Resolves true when created.
 */
export function createExclusive(file, text) {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, text);
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    // A file system without hard links: an exclusive create instead.
    try {
      writeFileSync(file, text, { flag: "wx" });
      return true;
    } catch (fallback) {
      if (fallback?.code === "EEXIST") return false;
      throw fallback;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Removes the stale entry `seen` from `file`, one process at a time: under
 * `<file>.lock`, and only if the file still holds `seen`. Two processes
 * that judged the same entry stale cannot both remove it, and neither can
 * remove the claim one of them made since. Resolves false when another
 * process holds the lock.
 */
export function takeOver(file, seen) {
  const lock = `${file}.lock`;
  if (!createExclusive(lock, String(process.pid))) {
    if (ageOf(lock) > ABANDONED_MS) rmSync(lock, { force: true });
    return false;
  }
  try {
    const now = readEntry(file);
    if (now !== null && JSON.stringify(now) === JSON.stringify(seen))
      rmSync(file, { force: true });
    return true;
  } finally {
    rmSync(lock, { force: true });
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The viewer open on `rootReal`, or a claim to start one. Resolves
 * `{ url, port, pid }` for a running viewer; `{ claim }` when this process
 * holds the claim and must start one, then call `claim.ready(url, port)`
 * (or `claim.release()` if it cannot); or `{ busy: true }` when, after
 * `startWaitMs`, another live process still holds the folder without a
 * viewer that answers (it is starting, or too busy to say): the caller may
 * open a viewer of its own, but records nothing.
 */
export async function findOrClaimViewer(
  rootReal,
  {
    dir = registryDir(),
    startWaitMs = START_WAIT_MS,
    helloTimeoutMs = HELLO_TIMEOUT_MS,
  } = {},
) {
  mkdirSync(dir, { recursive: true });
  const file = registryFile(rootReal, dir);
  const deadline = Date.now() + startWaitMs;
  for (;;) {
    const claim = JSON.stringify({
      pid: process.pid,
      state: "starting",
      at: Date.now(),
      root: rootReal,
    });
    if (createExclusive(file, claim))
      return { claim: makeClaim(file, rootReal) };
    const entry = readEntry(file);
    if (entry === null) continue; // removed meanwhile: claim it
    const verdict = await judge(entry, file, rootReal, helloTimeoutMs);
    if (verdict === "live")
      return { url: entry.url, port: entry.port, pid: entry.pid };
    if (verdict === "stale" && takeOver(file, entry)) continue;
    if (Date.now() >= deadline) return { busy: true };
    await wait(POLL_MS);
  }
}

function makeClaim(file, rootReal) {
  let held = true;
  const mine = () => readEntry(file)?.pid === process.pid;
  return {
    file,
    /** Records the started viewer's address for the other sessions;
     *  false, writing nothing, when the entry is no longer this
     *  process's. */
    ready(url, port) {
      if (!held || !mine()) return false;
      writeFileAtomic(
        file,
        JSON.stringify({
          pid: process.pid,
          state: "ready",
          at: Date.now(),
          url,
          port,
          root: rootReal,
        }),
      );
      return true;
    },
    /** Gives the folder up: removes the file while it is still this
     *  process's. */
    release() {
      if (!held) return;
      held = false;
      if (mine()) rmSync(file, { force: true });
    },
  };
}
