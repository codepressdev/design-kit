/**
 * A design kit as a whole-app canvas (`design-kit canvas --kit`, #30659):
 * the kit folder read into `canvas-index.json` (kit-index.mjs), and each
 * screen's and component's document composed when it is first asked for
 * (`kit.mjs`'s `compose` with every state of it in one page), so a kit of
 * thousands of stories opens at once.
 *
 * It watches `<kit>/manifest.json` (a capture writes it last) and, with
 * `startPolling`, asks the configured store for a newer kit every so many
 * seconds and moves to it once fetched. Either way the index is built
 * again and `onChange` told when anything a canvas shows changed, so a
 * viewer swaps the changed screens in place.
 *
 * `resolveKit` finds the kit when none is named: DESIGN_KIT_DIR, the
 * config's `out`, `./design-kit`, and else a fetch from the store the
 * config names (github, codepress, s3 or r2).
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  watch as fsWatch,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { ConfigError, findConfig, loadConfig } from "../config.mjs";
import { compose, loadKit } from "../kit.mjs";
import { resolveRoots } from "./discover.mjs";
import {
  KIT_STATE_GROUP,
  buildCanvasIndex,
  gridPlacements,
  parseDocumentPath,
} from "./kit-index.mjs";
import { CanvasModel } from "./model.mjs";

const PACKAGE = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

/** What wrote an index: this package, by version. */
export const GENERATOR = `${PACKAGE.name}@${PACKAGE.version}`;

/** The quiet spell after manifest.json changes before the kit is read. */
export const KIT_WATCH_DEBOUNCE_MS = 300;

/** How many composed documents are kept. */
const DOC_CACHE = 64;

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** Whether `dir` holds a kit. */
export function isKitDir(dir) {
  return Boolean(dir) && existsSync(nodePath.join(dir, "manifest.json"));
}

export class KitSource {
  /**
   * @param {{ dir: string, branch?: string, title?: string,
   *   components?: boolean, log?: (line: string) => void,
   *   debounceMs?: number, watch?: typeof fsWatch,
   *   timers?: { setTimeout: Function, clearTimeout: Function,
   *     setInterval: Function, clearInterval: Function } }} options
   */
  constructor({
    dir,
    branch,
    title,
    components = true,
    log = () => {},
    debounceMs = KIT_WATCH_DEBOUNCE_MS,
    watch = fsWatch,
    timers = globalThis,
  }) {
    this.dir = nodePath.resolve(dir);
    this.branch = branch ?? null;
    this.title = title ?? "Design Kit";
    this.components = components;
    this.log = log;
    this.debounceMs = debounceMs;
    this.watchFs = watch;
    this.timers = timers;
    this.kit = null;
    this.index = null;
    /** Goes up whenever the index changes what a canvas shows. */
    this.version = 0;
    this.docs = new Map();
    this.listeners = new Set();
    this.watcher = null;
    this.timer = null;
    this.poller = null;
    this.polling = false;
    this.signature = "";
    this.closed = false;
  }

  /** The kit's commit. */
  get sha() {
    return this.index?.sha ?? null;
  }

  /** Calls `listener(index)` after each change; returns the unsubscribe. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Reads the kit and builds the index. True when what a canvas shows
   * changed (always, the first time). Throws when the folder is no kit; a
   * kit that cannot be read later (mid-write) keeps the last index.
   */
  load() {
    if (!isKitDir(this.dir))
      throw new ConfigError(`${this.dir} is not a kit (no manifest.json)`);
    const kit = loadKit(this.dir);
    const sizes = new Map();
    const cssSize = (row) => {
      const file =
        typeof row.css === "string"
          ? row.css
          : row.kind === "story" || String(row.id).startsWith("story:")
            ? "css/stories.css"
            : "css/routes.css";
      if (!sizes.has(file)) {
        try {
          sizes.set(file, statSync(nodePath.join(this.dir, file)).size);
        } catch {
          sizes.set(file, null);
        }
      }
      return sizes.get(file);
    };
    const index = buildCanvasIndex(kit, {
      branch: this.branch ?? undefined,
      title: this.title,
      gaps: readJson(nodePath.join(this.dir, "gaps.json"), []),
      generator: GENERATOR,
      cssSize,
      components: this.components,
    });
    this.kit = kit;
    this.index = index;
    const { built_at: _builtAt, ...shown } = index;
    const signature = JSON.stringify(shown);
    const changed = signature !== this.signature;
    this.signature = signature;
    if (changed) {
      this.version += 1;
      this.docs.clear();
    }
    return changed;
  }

  /** Reads the kit again and tells the listeners when it changed. */
  reload() {
    let changed = false;
    try {
      changed = this.load();
    } catch (error) {
      this.log(`could not read the kit again: ${error?.message ?? error}`);
      return false;
    }
    if (changed && !this.closed)
      for (const listener of this.listeners) listener(this.index);
    return changed;
  }

  /** Moves to the kit in `dir` (a newer one fetched), and reads it. */
  setDir(dir, { branch } = {}) {
    this.dir = nodePath.resolve(dir);
    if (branch) this.branch = branch;
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
      this.watch();
    }
    return this.reload();
  }

  /** The document at `path` (`screens/<id>@<width>.html`, …), composed, or
   *  null when the index names no such document. */
  document(path) {
    const at = parseDocumentPath(path);
    if (!at || !this.index) return null;
    const items =
      at.folder === "screens" ? this.index.screens : this.index.components;
    const item = items.find((each) => each.id === at.id);
    if (!item || !item.widths.includes(at.width)) return null;
    const rev = `${item.rev[at.width]}:${at.theme}`;
    const known = this.docs.get(path);
    if (known && known.rev === rev) return known.html;
    const html = this.compose(item, at.width, at.theme);
    this.docs.delete(path);
    this.docs.set(path, { rev, html });
    if (this.docs.size > DOC_CACHE)
      this.docs.delete(this.docs.keys().next().value);
    return html;
  }

  /** One screen's or component's document at `width`, every state in it. */
  compose(item, width, theme = "light") {
    const rows = item.rows[width];
    const main = item.main[width];
    const warnings = [];
    return compose(this.kit, {
      frame: rows[main],
      theme: theme === "light" ? undefined : theme,
      stateGroup: KIT_STATE_GROUP,
      stateName: main,
      states: Object.entries(rows)
        .filter(([name]) => name !== main)
        .map(([name, frame]) => ({ name, frame })),
      warn: (line) => warnings.push(line),
    });
  }

  /** Watches `<kit>/manifest.json`: a new capture is read once it is done. */
  watch() {
    if (this.watcher || this.closed) return;
    try {
      this.watcher = this.watchFs(
        this.dir,
        { recursive: false },
        (_event, name) => {
          if (name && String(name) !== "manifest.json") return;
          if (this.timer) this.timers.clearTimeout(this.timer);
          this.timer = this.timers.setTimeout(() => {
            this.timer = null;
            this.reload();
          }, this.debounceMs);
        },
      );
      this.watcher.on?.("error", () => {});
    } catch (error) {
      this.log(`could not watch ${this.dir}: ${error?.message ?? error}`);
    }
  }

  /**
   * Every `seconds`, asks `store` (a configured store: `latest`, `fetch`)
   * for the newest kit of `branch`, and moves to it once fetched.
   */
  startPolling({ store, branch, seconds }) {
    this.store = store;
    this.pollBranch = branch;
    if (this.poller) this.timers.clearInterval(this.poller);
    this.poller = this.timers.setInterval(
      () => void this.pollOnce(),
      Math.max(1, seconds) * 1000,
    );
    this.poller?.unref?.();
  }

  /** One poll: resolves true when a newer kit was fetched and read. */
  async pollOnce() {
    if (this.polling || !this.store || this.closed) return false;
    this.polling = true;
    try {
      const latest = await this.store.latest({ branch: this.pollBranch });
      if (!latest?.sha || latest.sha === this.sha) return false;
      const fetched = await this.store.fetch({ branch: this.pollBranch });
      if (this.closed) return false;
      this.log(`newer kit ${String(fetched.sha).slice(0, 7)}: ${fetched.path}`);
      return this.setDir(fetched.path, { branch: fetched.branch });
    } catch (error) {
      this.log(`--poll: ${error?.message ?? error}`);
      return false;
    } finally {
      this.polling = false;
    }
  }

  /**
   * Writes every screen (light, every width, every state in each) into
   * `dir` with its title, size and place in canvas.json, removing the
   * screens no longer in the kit, for sharing. Resolves the `CanvasModel`
   * of `dir` (whose canvas.json keeps the team link between shares).
   */
  prepareShare(dir) {
    mkdirSync(dir, { recursive: true });
    const wanted = new Map();
    const items = [];
    const byId = new Map(
      (this.index?.screens ?? []).map((screen) => [screen.id, screen]),
    );
    // In the index's group order, as the viewer lays them out.
    const screens = (this.index?.groups ?? []).flatMap((group) =>
      group.screens.map((id) => byId.get(id)).filter(Boolean),
    );
    for (const screen of screens)
      for (const width of screen.widths) {
        const name = `${screen.id}@${width}.html`;
        wanted.set(name, { screen, width });
        items.push({
          key: name,
          item: screen.id,
          group: screen.group ?? "",
          width,
          height: screen.viewports[width]?.height ?? 0,
        });
      }
    for (const entry of readdirSync(dir))
      if (entry.endsWith(".html") && !wanted.has(entry))
        rmSync(nodePath.join(dir, entry), { force: true });
    for (const [name, { screen, width }] of wanted)
      writeFileSync(nodePath.join(dir, name), this.compose(screen, width));
    const places = gridPlacements(items);
    const { roots } = resolveRoots([dir]);
    const model = new CanvasModel({
      roots,
      layoutFile: nodePath.join(dir, "canvas.json"),
      title: this.title,
    });
    model.scan();
    const changes = new Map();
    for (const [name, { screen, width }] of wanted)
      changes.set(name, {
        title: `${screen.title} (${width})`,
        viewport: screen.viewports[width],
        placement: places.get(name),
      });
    model.updateEntries(changes);
    return model;
  }

  close() {
    this.closed = true;
    if (this.timer) this.timers.clearTimeout(this.timer);
    if (this.poller) this.timers.clearInterval(this.poller);
    this.watcher?.close();
    this.watcher = null;
    this.listeners.clear();
  }
}

/**
 * Where `design-kit canvas --kit [dir]` reads its kit. `given` (the
 * folder after --kit) must be a kit. Without it: DESIGN_KIT_DIR, the
 * config's `out`, `./design-kit`, and else, with a config, a fetch of the
 * newest kit from the store it names. Resolves `{ dir, how, config, sha?,
 * branch? }`; `how` is given, env, config, local or fetched.
 *
 * `io`: `cwd`, `env`, `config` (a config file), `branch`, `log`, and
 * `openStore(config)` (default: `configuredStore`, which tests replace).
 */
export async function resolveKit(given, io = {}) {
  const cwd = io.cwd ?? process.cwd();
  const env = io.env ?? process.env;
  if (given) {
    const dir = nodePath.resolve(cwd, given);
    if (!isKitDir(dir))
      throw new ConfigError(
        `${given} is not a kit (no manifest.json); pass the folder a capture or design-kit fetch wrote`,
      );
    return { dir, how: "given", config: tryConfig(io.config, cwd) };
  }
  if (env.DESIGN_KIT_DIR && isKitDir(nodePath.resolve(cwd, env.DESIGN_KIT_DIR)))
    return {
      dir: nodePath.resolve(cwd, env.DESIGN_KIT_DIR),
      how: "env",
      config: tryConfig(io.config, cwd),
    };
  const config = tryConfig(io.config, cwd, Boolean(io.config));
  if (config?.out && isKitDir(config.out))
    return { dir: config.out, how: "config", config };
  const local = nodePath.resolve(cwd, "design-kit");
  if (isKitDir(local)) return { dir: local, how: "local", config };
  if (!config)
    throw new ConfigError(
      "no kit here: pass --kit <folder>, or run this where a design-kit.config.json names the store to fetch the newest kit from",
    );
  const { store, branch, type } = await openStore(config, io);
  io.log?.(`fetching the newest kit from ${type} storage…`);
  const kit = await store.fetch({ branch });
  return {
    dir: kit.path,
    how: "fetched",
    config,
    sha: kit.sha,
    branch: kit.branch ?? branch,
  };
}

/** The store a config names (`configuredStore`), or a test's. */
export async function openStore(config, io = {}) {
  if (io.openStore) return io.openStore(config);
  const { configuredStore } = await import("../storage/index.mjs");
  return configuredStore(config, io.branch ? { branch: io.branch } : {}, {
    env: io.env ?? process.env,
  });
}

/** The config at `file`, or the nearest above `cwd`; null when there is
 *  none (or, unless `strict`, it does not load). */
function tryConfig(file, cwd, strict = false) {
  const path = file ? nodePath.resolve(cwd, file) : findConfig(cwd);
  if (!path) return null;
  try {
    return loadConfig(path);
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}
