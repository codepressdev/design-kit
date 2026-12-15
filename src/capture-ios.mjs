/**
 * `design-kit capture ios`: the screens of a native iOS app captured into
 * the kit as `route:` frames, from one warm, headless iOS Simulator per
 * configured device profile.
 *
 * For each device: find its simulator (its `udid`, else one of its name that
 * is already booted, else the first available), boot it headless (never
 * opening Simulator.app) only when it is not already booted, install the app
 * once and launch it once. Then for each screen and state: switch in place
 * (the app's preview harness, else its deep link with `simctl openurl`, else
 * a relaunch with its launch arguments), wait `settleMs`, and in each
 * appearance (`simctl ui appearance`, flipped live on the running app) take a
 * screenshot and, when `idb` is installed, the accessibility elements. Each
 * capture is rendered by ios.mjs. A capture that fails is a gaps.json row and
 * the rest go on. At the end, only simulators this run booted are shut down,
 * and a simulator that was already booted gets its appearance back.
 *
 * The simulator is reached through a `driver` (see `simctlDriver`), which a
 * caller can replace: tests use a fake one, and a host without Xcode can
 * bring its own. The default driver needs macOS; elsewhere the capture stops
 * before anything runs, with exit 2.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { rowFiles, themedGaps, themedRows } from "./capture-pages.mjs";
import { ConfigError } from "./config.mjs";
import {
  IOS_ROUTE_CSS,
  imageDataUri,
  iosRow,
  iosTargets,
  normalizeElements,
  renderIosScreenHtml,
  screenDevices,
} from "./ios.mjs";
import { kitText, kitTextJson } from "./kit.mjs";
import {
  byKey,
  isRouteGap,
  kitJson,
  kitRouteId,
  mergeGaps,
  mergeManifest,
  mergeRoutes,
  routeCssFile,
  routeRowPage,
  selectPages,
  sourceCollisions,
} from "./pages.mjs";

/** The message a host without the iOS Simulator gets (exit 2). */
export function unsupportedPlatformMessage(platform = process.platform) {
  const name =
    { linux: "Linux", win32: "Windows" }[platform] ?? String(platform);
  return `design-kit capture ios is not available on ${name}: it needs macOS with Xcode and its iOS Simulator (xcrun simctl), or CodePress Terminal with x86sim. Run it on a Mac, or pass a driver to captureIos.`;
}

// ── the default driver: xcrun simctl, and idb when installed ────────────────

/** Runs a command and resolves with its stdout (a Buffer when `binary`). */
function run(file, args, { binary = false, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: binary ? "buffer" : "utf8",
        maxBuffer: 256 * 1024 * 1024,
        timeout: timeoutMs,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr ?? "").trim();
          error.message = `${file} ${args.join(" ")}: ${detail || error.message}`;
          reject(error);
        } else resolve(stdout);
      },
    );
  });
}

/** idb's process failed to start: not installed. */
const isMissing = (error) => error?.code === "ENOENT";

/**
 * The default driver: `xcrun simctl` for the simulator, `idb` (when on
 * PATH) for accessibility elements, both through `child_process.execFile`.
 * Every method takes the simulator's udid first.
 *
 * A driver is `{ listDevices, boot, shutdown, installApp, launchApp,
 * terminateApp, openUrl, setAppearance, screenshot }`, with optional
 * `getAppearance`, `describeUi` (null when it cannot), `harnessNavigate`
 * and `supported()` (false: the capture stops with exit 2). A `boot` that
 * started the simulator and then failed sets `started` on its error, so the
 * capture still shuts it down; any other boot error leaves it alone.
 * `simctlDriver({ exec })` runs each command through `exec(file, args,
 * { timeoutMs })` instead of `execFile`.
 */
export function simctlDriver({ platform = process.platform, exec = run } = {}) {
  const simctl = (args, options) => exec("xcrun", ["simctl", ...args], options);
  return {
    name: "simctl",
    supported: () => platform === "darwin",
    async listDevices() {
      const json = JSON.parse(
        await simctl(["list", "devices", "available", "--json"]),
      );
      const out = [];
      // Newest runtime first, so a name picks the newest iOS.
      const runtimes = Object.keys(json.devices ?? {})
        .sort()
        .reverse();
      for (const runtime of runtimes)
        for (const device of json.devices[runtime] ?? [])
          out.push({
            udid: device.udid,
            name: device.name,
            state: device.state,
            runtime,
          });
      return out;
    },
    async boot(udid) {
      // Headless: `simctl boot` starts no Simulator.app window. Its own
      // failure (another process is booting it: "current state") started
      // nothing; one killed on its timeout may have, so it is this run's.
      try {
        await simctl(["boot", udid], { timeoutMs: 300_000 });
      } catch (error) {
        if (error?.killed || error?.signal) error.started = true;
        throw error;
      }
      try {
        await simctl(["bootstatus", udid, "-b"], { timeoutMs: 300_000 });
      } catch (error) {
        // Started, then never finished booting: still this run's to stop.
        error.started = true;
        throw error;
      }
    },
    shutdown: (udid) => simctl(["shutdown", udid]),
    installApp: (udid, appPath) =>
      simctl(["install", udid, appPath], { timeoutMs: 300_000 }),
    launchApp: (udid, bundleId, args = []) =>
      simctl(["launch", udid, bundleId, ...args]),
    async terminateApp(udid, bundleId) {
      // Not running is fine: the next launch starts it.
      await simctl(["terminate", udid, bundleId]).catch(() => {});
    },
    openUrl: (udid, url) => simctl(["openurl", udid, url]),
    setAppearance: (udid, appearance) =>
      simctl(["ui", udid, "appearance", appearance]),
    async getAppearance(udid) {
      const value = String(await simctl(["ui", udid, "appearance"])).trim();
      return value === "dark" || value === "light" ? value : null;
    },
    async screenshot(udid) {
      const file = path.join(
        fs.mkdtempSync(
          path.join(process.env.TMPDIR || os.tmpdir(), "design-kit-ios-"),
        ),
        "screen.png",
      );
      try {
        await simctl(["io", udid, "screenshot", "--type=png", file]);
        return fs.readFileSync(file);
      } finally {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
      }
    },
    async describeUi(udid) {
      try {
        const out = await run("idb", [
          "ui",
          "describe-all",
          "--udid",
          udid,
          "--json",
        ]);
        return parseIdbJson(out);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    harnessNavigate,
  };
}

/** idb prints one JSON array, or (older versions) one element per line. */
export function parseIdbJson(out) {
  const textOut = String(out ?? "").trim();
  if (!textOut) return [];
  try {
    const value = JSON.parse(textOut);
    return Array.isArray(value) ? value : [value];
  } catch {
    return textOut
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
  }
}

/**
 * Asks the app's preview harness to show `route`: an HTTP POST of
 * `{"route": …}` to an http(s) URL, or that message over a WebSocket
 * (Node 22's global WebSocket), answered by any message.
 */
export async function harnessNavigate(
  harnessUrl,
  route,
  { timeoutMs = 10_000 } = {},
) {
  const body = JSON.stringify({ route });
  if (/^https?:/i.test(harnessUrl)) {
    const response = await fetch(harnessUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok)
      throw new Error(`the preview harness answered ${response.status}`);
    return;
  }
  if (typeof globalThis.WebSocket !== "function")
    throw new Error(
      "a WebSocket harnessUrl needs Node 22 or later; use an http(s) harnessUrl",
    );
  await new Promise((resolve, reject) => {
    const socket = new globalThis.WebSocket(harnessUrl);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("the preview harness did not answer"));
    }, timeoutMs);
    const done = (error) => {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve();
    };
    socket.addEventListener("open", () => socket.send(body));
    socket.addEventListener("message", () => done());
    socket.addEventListener("error", () =>
      done(new Error("the preview harness could not be reached")),
    );
  });
}

// ── the capture ─────────────────────────────────────────────────────────────

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The simulator a device profile uses, and whether it is already booted. */
function pickSimulator(device, available) {
  if (device.udid) {
    const found = available.find((sim) => sim.udid === device.udid);
    if (!found)
      throw new Error(
        `no available simulator has udid ${device.udid} (xcrun simctl list devices)`,
      );
    return found;
  }
  const named = available.filter((sim) => sim.name === device.name);
  const found = named.find((sim) => sim.state === "Booted") ?? named[0];
  if (!found)
    throw new Error(
      `no available simulator is named "${device.name}"; create one in Xcode (Window › Devices and Simulators) or set its udid`,
    );
  return found;
}

/** Runs `buildCommand` in the config's folder; rejects when it fails. */
function runBuild(command, cwd, log) {
  log(`building the app: ${command}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`ios.buildCommand exited with ${code}`)),
    );
  });
}

const reasonOf = (error) =>
  String(error?.message ?? error)
    .split("\n")
    .slice(0, 3)
    .join(" ");

/**
 * Captures the configured iOS screens into `out`.
 *
 * Options (all optional): `out`, `only` (screen names), `device` (one device
 * profile's name), `dark` (false captures light only), `driver` (see
 * `simctlDriver`), `platform`, `log`, `delay(ms)` (how waits wait; tests pass
 * one that returns at once), `now()` and `sha` (the manifest's time and
 * commit), and `session` ({ interrupted }: set `interrupted`, as
 * `watchSignals` does on Ctrl-C, to stop between captures; the simulators
 * are still shut down and restored, and nothing is written).
 *
 * Returns `{ out, captured, failed, booted, shutdown, interrupted }`. Throws a
 * ConfigError (exit 2) for a config the run cannot use, or on a host the
 * default driver does not support.
 */
export async function captureIos(config, options = {}) {
  const settings = config.ios;
  if (!settings)
    throw new ConfigError(
      "design-kit.config.json has no ios section; add one to capture ios",
    );
  const log =
    options.log ??
    ((message) => process.stderr.write(`[design-kit] ${message}\n`));
  const delay = options.delay ?? wait;
  const session = options.session ?? { interrupted: false };
  const driver = options.driver ?? simctlDriver({ platform: options.platform });
  if (driver.supported && !driver.supported())
    throw new ConfigError(
      unsupportedPlatformMessage(options.platform ?? process.platform),
    );
  const out = path.resolve(
    options.out ??
      config.out ??
      path.join(process.env.TMPDIR || os.tmpdir(), "design-kit"),
  );
  const source = settings.source;
  let screens;
  try {
    screens = selectPages(settings.screens, { only: options.only });
  } catch (error) {
    throw new ConfigError(
      error.message
        .replace("unknown page", "unknown screen")
        .replace("; pages are", "; ios.screens are"),
    );
  }
  let devices = settings.devices;
  if (options.device) {
    devices = devices.filter((device) => device.name === options.device);
    if (!devices.length)
      throw new ConfigError(
        `unknown device "${options.device}"; ios.devices are ${settings.devices.map((d) => d.name).join(", ")}`,
      );
  }
  const themes =
    options.dark === false
      ? settings.themes.filter((theme) => theme === "light")
      : settings.themes;
  if (!themes.length)
    throw new ConfigError(
      "--no-dark leaves no theme: ios.themes has only dark",
    );
  const themed = themes.length > 1;
  const declared = new Set(settings.screens.map((screen) => screen.name));
  assertNoCollision(out, source, declared);

  if (settings.buildCommand)
    await runBuild(settings.buildCommand, settings.cwd, log);
  if (settings.appPath && !fs.existsSync(settings.appPath))
    throw new ConfigError(
      `ios.appPath: ${settings.appPath} does not exist${settings.buildCommand ? " after ios.buildCommand" : ""}`,
    );

  const files = new Map();
  const captures = new Map();
  const rows = [];
  const gaps = [];
  const booted = [];
  const shutdown = [];
  let warnedIdb = false;
  let available = null;

  for (const device of devices) {
    if (session.interrupted) break;
    const targets = screens
      .filter((screen) => screenDevices(screen, [device]).length)
      .flatMap((screen) =>
        iosTargets(screen, { harnessUrl: settings.harnessUrl }),
      );
    if (!targets.length) continue;
    const gapFor = (target, reason, failedThemes = themes) => {
      gaps.push({
        id: kitRouteId(target.screen.name, device.width, target.state?.name),
        route: target.screen.name,
        ...(target.state ? { state: target.state.name } : {}),
        source,
        device: device.name,
        ...(themed ? { themes: failedThemes } : {}),
        reason,
      });
      log(
        `gap ${kitRouteId(target.screen.name, device.width, target.state?.name)}${themed && failedThemes.length < themes.length ? ` (${failedThemes.join(", ")})` : ""}: ${reason}`,
      );
    };

    let udid;
    let bootedHere = false;
    let restoreAppearance = null;
    try {
      available ??= await driver.listDevices();
      const sim = pickSimulator(device, available);
      udid = sim.udid;
      if (sim.state !== "Booted") {
        log(`booting ${device.name} (${udid}) headless`);
        try {
          await driver.boot(udid);
        } catch (error) {
          // A boot that started the simulator and then failed (its boot
          // status timed out) leaves it this run's to stop; one that never
          // started it (another process is booting it) does not.
          if (error?.started) bootedHere = true;
          throw error;
        }
        bootedHere = true;
        booted.push(udid);
      } else log(`using ${device.name} (${udid}), already booted`);
      // The simulator keeps its appearance across reboots, so every one
      // gets back the appearance it had, booted here or not.
      restoreAppearance = (await driver.getAppearance?.(udid)) ?? null;
      if (settings.appPath) {
        log(`installing ${path.basename(settings.appPath)} on ${device.name}`);
        await driver.installApp(udid, settings.appPath);
      }
      await driver.launchApp(udid, settings.bundleId, []);
      await delay(settings.settleMs);
    } catch (error) {
      const reason = `${device.name}: ${reasonOf(error)}`;
      for (const target of targets) gapFor(target, reason);
      if (bootedHere) {
        if (restoreAppearance)
          await driver.setAppearance(udid, restoreAppearance).catch(() => {});
        await stopSimulator(driver, udid, shutdown, log);
      }
      continue;
    }

    // What the simulator shows now, when known: no flip to reach it.
    let appearance = restoreAppearance;
    try {
      for (const target of targets) {
        if (session.interrupted) break;
        const label = kitRouteId(
          target.screen.name,
          device.width,
          target.state?.name,
        );
        try {
          if (target.how === "harness")
            await (driver.harnessNavigate ?? harnessNavigate)(
              settings.harnessUrl,
              target.harnessRoute,
            );
          else if (target.how === "url") await driver.openUrl(udid, target.url);
          else {
            await driver.terminateApp(udid, settings.bundleId);
            await driver.launchApp(udid, settings.bundleId, target.launchArgs);
          }
          await delay(settings.settleMs);
        } catch (error) {
          gapFor(target, reasonOf(error));
          continue;
        }
        // The appearance the simulator is already in goes first, so
        // consecutive screens share a flip: light, dark | dark, light | …
        const order =
          appearance && themes.includes(appearance)
            ? [appearance, ...themes.filter((theme) => theme !== appearance)]
            : themes;
        const failed = [];
        let firstReason = null;
        for (const theme of order) {
          if (session.interrupted) break;
          try {
            if (appearance !== theme) {
              await driver.setAppearance(udid, theme);
              appearance = theme;
              await delay(settings.settleMs);
            }
            const shot = await driver.screenshot(udid);
            let elements = [];
            if (driver.describeUi) {
              try {
                const raw = await driver.describeUi(udid);
                if (raw === null) {
                  if (!warnedIdb)
                    log(
                      "warning: idb is not installed, so screens are captured without their accessibility elements (brew install idb-companion, pip install fb-idb)",
                    );
                  warnedIdb = true;
                } else elements = normalizeElements(raw);
              } catch (error) {
                log(
                  `warning: ${label} (${theme}): no accessibility elements: ${reasonOf(error)}`,
                );
              }
            }
            const html = renderIosScreenHtml({
              imageDataUri: imageDataUri(shot),
              width: device.width,
              height: device.height,
              elements,
              theme,
            });
            const row = iosRow({
              screen: target.screen,
              state: target.state,
              device,
              theme,
              themed,
              html,
              source,
              bundleId: settings.bundleId,
              url: target.url,
            });
            files.set(row.file, html);
            if (themed) {
              if (!captures.has(row.id)) captures.set(row.id, {});
              captures.get(row.id)[theme] = row;
            } else rows.push(row);
            log(
              `captured ${label}${themed ? ` (${theme})` : ""} (${elements.length} elements, ${Math.round(Buffer.byteLength(html) / 1024)} KB)`,
            );
          } catch (error) {
            failed.push(theme);
            firstReason ??= reasonOf(error);
          }
        }
        if (failed.length)
          gapFor(
            target,
            firstReason,
            themes.filter((theme) => failed.includes(theme)),
          );
      }
    } finally {
      if (restoreAppearance && appearance !== restoreAppearance)
        await driver.setAppearance(udid, restoreAppearance).catch(() => {});
      if (bootedHere) await stopSimulator(driver, udid, shutdown, log);
    }
  }
  if (session.interrupted) {
    log("interrupted: nothing was written");
    return {
      out,
      captured: 0,
      failed: 0,
      booted,
      shutdown,
      interrupted: true,
    };
  }
  rows.push(...themedRows(captures, themes));
  const gapRows = themed ? themedGaps(gaps) : gaps;

  writeIosKit(out, {
    rows,
    files,
    gaps: gapRows,
    source,
    declared,
    selected: new Set(screens.map((screen) => screen.name)),
    widths: devices.map((device) => device.width),
    allWidths: settings.devices.map((device) => device.width),
    themes,
    sha: options.sha ?? gitSha(config.configDir),
    builtAt: (options.now?.() ?? new Date()).toISOString(),
    order: settings.screens.map((screen) => screen.name),
  });
  log(`done: ${rows.length} captured, ${gapRows.length} gaps, into ${out}`);
  return {
    out,
    captured: rows.length,
    failed: gapRows.length,
    booted,
    shutdown,
    interrupted: false,
  };
}

async function stopSimulator(driver, udid, shutdown, log) {
  try {
    await driver.shutdown(udid);
    shutdown.push(udid);
  } catch (error) {
    log(`warning: could not shut down ${udid}: ${reasonOf(error)}`);
  }
}

/**
 * Sets `session.interrupted` on Ctrl-C, SIGTERM or SIGHUP instead of
 * exiting, so `captureIos` stops between captures and still shuts down the
 * simulators it booted and restores their appearance. Returns the function
 * that removes the handlers.
 */
export function watchSignals(
  session,
  signals = ["SIGINT", "SIGTERM", "SIGHUP"],
) {
  const onSignal = () => {
    session.interrupted = true;
  };
  for (const signal of signals) process.on(signal, onSignal);
  return () => {
    for (const signal of signals) process.off(signal, onSignal);
  };
}

/** A screen this source declares that another source already captured. */
function assertNoCollision(out, source, declared) {
  const clashes = sourceCollisions(
    [
      ...asArray(readJson(path.join(out, "routes.json"))),
      ...asArray(readJson(path.join(out, "gaps.json"))),
    ],
    { source, pageNames: declared },
  );
  if (clashes.length)
    throw new ConfigError(
      clashes
        .map(
          ({ name, other }) =>
            `screen "${name}" is declared by ios source "${source}" and source "${other}" already captured it into ${out}; page names must be unique across sources`,
        )
        .join("\n"),
    );
}

/**
 * Writes an iOS capture into the kit at `out`, replacing only this source's
 * rows, files and gap rows for the screens and widths it captured (`--only`
 * and `--device` keep the rest), and every other source's untouched.
 */
export function writeIosKit(
  out,
  {
    rows,
    files,
    gaps,
    source,
    declared,
    selected = declared,
    widths,
    allWidths = widths,
    themes,
    sha,
    builtAt,
    order = [...declared],
  },
) {
  const partial =
    selected.size < declared.size || widths.length < allWidths.length;
  const widthOf = (row) =>
    Number.isInteger(row.width)
      ? row.width
      : Number(/@(\d+)$/.exec(String(row.id ?? ""))?.[1]);
  const owns = (row) => {
    const page = routeRowPage(row);
    const mine =
      row.source != null ? row.source === source : declared.has(page);
    if (!mine) return false;
    // A full run replaces every row of its source, screens it no longer
    // declares too; a partial one only what it captured.
    if (!partial) return true;
    return selected.has(page) && widths.includes(widthOf(row));
  };
  assertNoCollision(out, source, declared);
  const routesPath = path.join(out, "routes.json");
  const existingRows = readJson(routesPath);
  const sortedRows = mergeRoutes(existingRows, rows, owns);
  const read = (file) =>
    files.get(file) ?? fs.readFileSync(path.join(out, file), "utf8");
  const textJson = kitTextJson(
    kitText(
      [...asArray(readJson(path.join(out, "index.json"))), ...sortedRows],
      read,
    ),
  );
  fs.mkdirSync(path.join(out, "html"), { recursive: true });
  fs.mkdirSync(path.join(out, "css"), { recursive: true });
  const stale = new Set(
    asArray(existingRows)
      .filter((row) => row && typeof row === "object" && owns(row))
      .flatMap(rowFiles)
      .filter((file) => /^html\/route[-:]/.test(file) && !file.includes("..")),
  );
  for (const file of stale)
    if (!files.has(file)) fs.rmSync(path.join(out, file), { force: true });
  for (const [file, html] of [...files].sort(byKey(([file]) => file)))
    fs.writeFileSync(path.join(out, file), html);
  fs.writeFileSync(routesPath, kitJson(sortedRows));
  fs.writeFileSync(path.join(out, routeCssFile(source)), IOS_ROUTE_CSS);
  fs.writeFileSync(path.join(out, "text.json"), textJson);
  const tool = path.join(out, "kit.mjs");
  if (!fs.existsSync(tool))
    fs.copyFileSync(new URL("./kit.mjs", import.meta.url), tool);

  const gapsPath = path.join(out, "gaps.json");
  const mergedGaps = mergeGaps(readJson(gapsPath), gaps, owns);
  fs.writeFileSync(gapsPath, kitJson(mergedGaps));

  const routeGaps = mergedGaps.filter(isRouteGap);
  const mineRows = sortedRows.filter(
    (row) => row.source === source && row.kind === "route",
  );
  const mineGaps = routeGaps.filter((row) => row.source === source);
  const manifestPath = path.join(out, "manifest.json");
  const existing = readJson(manifestPath);
  const listed = asArray(existing?.sources?.routes?.pages).map(String);
  const allPages = [
    ...new Set([...sortedRows, ...routeGaps].map(routeRowPage)),
  ];
  // Pages keep the order the kit listed them in, this source's in its
  // config's order after them, so the canvas shows screens as configured.
  const pages = [
    ...listed.filter((name) => allPages.includes(name) && !declared.has(name)),
    ...order.filter((name) => allPages.includes(name)),
    ...allPages
      .filter((name) => !listed.includes(name) && !declared.has(name))
      .sort(),
  ];
  const manifest = mergeManifest(existing, {
    sha,
    builtAt,
    captured: mineRows.length,
    failed: mineGaps.length,
    pages: order.filter((name) =>
      [...mineRows, ...mineGaps].some((row) => routeRowPage(row) === name),
    ),
    widths: [...allWidths].sort((a, b) => b - a),
    themes,
    source,
    total: {
      captured: sortedRows.length,
      failed: routeGaps.length,
      pages,
      widths: [
        ...new Set(sortedRows.map((row) => row.width).filter(Number.isInteger)),
      ].sort((a, b) => b - a),
    },
  });
  fs.writeFileSync(manifestPath, kitJson(manifest));
}

const asArray = (value) => (Array.isArray(value) ? value : []);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function gitSha(cwd) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}
