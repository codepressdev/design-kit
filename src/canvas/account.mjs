/**
 * The person's CodePress sign-in for sharing a canvas: which CodePress it
 * talks to, and the OAuth client and tokens it holds for it.
 *
 * Kept in the OS user config folder, never in a project:
 * `$XDG_CONFIG_HOME/codepress/design-kit.json` (else
 * `~/.config/codepress/design-kit.json`) on macOS and Linux, and
 * `%APPDATA%\codepress\design-kit.json` on Windows. The file is written with
 * owner-only permissions (0600, in a 0700 folder); on Windows the per-user
 * `%APPDATA%` folder is what keeps it private.
 *
 *     { "version": 1, "servers": { "<api base>": {
 *         "clients": [{ "client_id", "redirect_uris": [...] }],
 *         "tokens"?: { "access_token", "refresh_token"?, "expires_at", "scope"? } } } }
 *
 * Each CodePress (production, a staging namespace) has its own entry, so
 * signing in to one never signs out of another. Nothing here is ever logged
 * or returned to an agent.
 */
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import nodePath from "node:path";

export const DEFAULT_API_URL = "https://api.codepress.dev";
const STORE_VERSION = 1;

/** The CodePress API this machine shares to: `CODEPRESS_API_URL`, else
 *  production. A trailing `/` or `/v1` is dropped. */
export function apiBase(env = process.env) {
  const raw = String(env.CODEPRESS_API_URL ?? "").trim() || DEFAULT_API_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`CODEPRESS_API_URL is not a URL: ${raw}`);
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new Error("CODEPRESS_API_URL must be an https URL.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
}

/** Where the sign-in is kept on this machine. A relative `XDG_CONFIG_HOME`
 *  or `APPDATA` is ignored (as the XDG spec says), so the file never lands
 *  in the working folder. */
export function accountFile({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
} = {}) {
  const path = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const absolute = (value) => (value && path.isAbsolute(value) ? value : "");
  if (platform === "win32") {
    const appData =
      absolute(env.APPDATA) || path.join(home, "AppData", "Roaming");
    return path.join(appData, "codepress", "design-kit.json");
  }
  const config = absolute(env.XDG_CONFIG_HOME) || path.join(home, ".config");
  return path.join(config, "codepress", "design-kit.json");
}

/** The sign-in files (the default one, and any store's). */
const privateFiles = new Set();

function keepPrivate(file) {
  privateFiles.add(nodePath.resolve(file));
}

// This process's sign-in file, and where another process on this machine
// (another shell, an agent with its own environment) would keep one: each
// is guarded, whichever one is in use.
try {
  keepPrivate(accountFile());
  const home = os.homedir();
  keepPrivate(nodePath.join(home, ".config", "codepress", "design-kit.json"));
  keepPrivate(
    nodePath.join(home, "AppData", "Roaming", "codepress", "design-kit.json"),
  );
  for (const dir of [process.env.XDG_CONFIG_HOME, process.env.APPDATA])
    if (dir && nodePath.isAbsolute(dir))
      keepPrivate(nodePath.join(dir, "codepress", "design-kit.json"));
} catch {
  // No home folder: nothing kept there to guard.
}

/** A file's identity (device and inode), or null. */
function identity(target) {
  try {
    const stat = statSync(target, { bigint: true });
    return stat.ino ? { dev: stat.dev, ino: stat.ino } : null;
  } catch {
    return null;
  }
}

const same = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);

/** Folded for a compare on macOS and Windows, whose disks ignore case. */
const folded = (text) =>
  process.platform === "darwin" || process.platform === "win32"
    ? text.toLowerCase()
    : text;

function realOrResolved(target) {
  try {
    return realpathSync.native(target);
  } catch {
    return nodePath.resolve(target);
  }
}

/**
 * Whether `real` is a sign-in file, or a file beside one in its folder (its
 * temporary copy while it is written). Judged by the file's identity (device
 * and inode), so another name for it (a hard link, a path in other letter
 * case) is caught too, and by its path as well. The canvas server never
 * serves such a file and a page never inlines one, even when a canvas's
 * folder holds the user config folder (a canvas of the home folder).
 */
export function isPrivatePath(real) {
  const target = identity(real);
  const parent = identity(nodePath.dirname(real));
  const path = folded(realOrResolved(real));
  for (const file of privateFiles) {
    if (same(identity(file), target)) return true;
    const dir = nodePath.dirname(file);
    if (same(identity(dir), parent)) return true;
    const rel = nodePath.relative(folded(realOrResolved(dir)), path);
    if (rel === "" || (!rel.startsWith("..") && !nodePath.isAbsolute(rel)))
      return true;
  }
  return false;
}

function emptyStore() {
  return { version: STORE_VERSION, servers: {} };
}

/**
 * The sign-in file: read, changed and written whole. A file that is not
 * this shape is read as empty (signed out) and replaced on the next write.
 */
export class AccountStore {
  /** @param {{ file?: string, base?: string }} [options] */
  constructor({ file = accountFile(), base = apiBase() } = {}) {
    this.file = file;
    this.base = base;
    keepPrivate(file);
  }

  read() {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (
        data &&
        typeof data === "object" &&
        data.version === STORE_VERSION &&
        data.servers &&
        typeof data.servers === "object"
      )
        return data;
    } catch {
      // Missing or unreadable: signed out.
    }
    return emptyStore();
  }

  /** This CodePress's entry: `{ clients, tokens? }`. */
  server() {
    const entry = this.read().servers[this.base];
    return {
      clients: Array.isArray(entry?.clients) ? entry.clients : [],
      tokens: entry?.tokens ?? null,
    };
  }

  /** Changes this CodePress's entry with `change(entry)` and writes the file. */
  update(change) {
    const store = this.read();
    const entry = this.server();
    store.servers[this.base] = change({ ...entry }) ?? entry;
    this.#write(store);
  }

  tokens() {
    const tokens = this.server().tokens;
    return tokens && typeof tokens.access_token === "string" ? tokens : null;
  }

  saveTokens(tokens) {
    this.update((entry) => ({ ...entry, tokens }));
  }

  /** The client registered for `redirectUri`, or null. */
  clientFor(redirectUri) {
    return (
      this.server().clients.find(
        (client) =>
          typeof client?.client_id === "string" &&
          Array.isArray(client.redirect_uris) &&
          client.redirect_uris.includes(redirectUri),
      ) ?? null
    );
  }

  addClient(client) {
    this.update((entry) => ({
      ...entry,
      clients: [...entry.clients, client].slice(-8),
    }));
  }

  /** Forgets this CodePress's tokens (a refused refresh, a revoked grant). */
  dropTokens() {
    const store = this.read();
    if (!store.servers[this.base]?.tokens) return;
    delete store.servers[this.base].tokens;
    this.#write(store);
  }

  /** Signs out everywhere: every CodePress's tokens go (the registered
   *  clients, which hold no secret, stay). Resolves how many there were. */
  signOutAll() {
    const store = this.read();
    let count = 0;
    for (const entry of Object.values(store.servers)) {
      if (entry?.tokens) count += 1;
      if (entry) delete entry.tokens;
    }
    if (count) this.#write(store);
    return count;
  }

  #write(store) {
    const dir = nodePath.dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      // `mode` applies when the file is made; chmod covers one that was.
      writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, {
        mode: 0o600,
      });
      chmodSync(temp, 0o600);
      renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
}
