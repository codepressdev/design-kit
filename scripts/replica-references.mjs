#!/usr/bin/env node
/**
 * Retakes the iOS simulator references the built-in replicas are checked
 * against (test/fixtures/replica-references/<case>.ios-<theme>.png), on a
 * machine with Xcode:
 *
 *   node scripts/replica-references.mjs [--device "iPhone 17"] [--only <case,…>]
 *
 * It builds the reference app (test/fixtures/replica-references/app, an
 * Xcode project with a UIKit app and a UI test) with xcodebuild, boots the
 * device, and for each case in cases.json and each theme launches the app
 * with the case and takes a screenshot (`xcrun simctl io <device>
 * screenshot`); a case with `native.tap` runs the UI test instead, which taps
 * the canvas first. Each screenshot is cropped to the case's canvas and
 * scaled to 2x with sips, so each reference stays small. macOS only: the iOS
 * simulator runs nowhere else.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REFS = fileURLToPath(
  new URL("../test/fixtures/replica-references/", import.meta.url),
);
const APP_ID = "dev.codepress.design-kit.replica-reference";
/** The app draws each case's canvas this far down the screen (points). */
const CANVAS_TOP = 200;
/** The scale references are kept at. */
const KEEP_SCALE = 2;

if (process.platform !== "darwin") {
  console.error(
    "replica-references: needs Xcode and the iOS simulator (macOS)",
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const deviceName = option("--device") ?? "iPhone 17";
const only = option("--only")?.split(",").filter(Boolean);

const run = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { encoding: "utf8", ...opts });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const { cases } = JSON.parse(readFileSync(join(REFS, "cases.json"), "utf8"));
const work = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "replica-references-"),
);

/** Builds the app and its UI test with xcodebuild (the checked-in project). */
function buildApp(destination) {
  run("xcodebuild", ["build-for-testing", ...xcodeArgs(destination)], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return join(
    work,
    "build/Build/Products/Debug-iphonesimulator/ReferenceApp.app",
  );
}

function xcodeArgs(destination) {
  return [
    "-project",
    join(REFS, "app/ReferenceApp.xcodeproj"),
    "-scheme",
    "ReferenceApp",
    "-destination",
    destination,
    "-derivedDataPath",
    join(work, "build"),
    "-quiet",
  ];
}

/**
 * A case with `native.tap` (the video player, whose controls show only after
 * a tap, which simctl cannot send) runs through the UI test, which taps the
 * canvas and writes the screenshot.
 */
function tapAndShoot(destination, entry, theme, shot) {
  run("xcodebuild", ["test-without-building", ...xcodeArgs(destination)], {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      TEST_RUNNER_REFERENCE_CASE: JSON.stringify(entry),
      TEST_RUNNER_REFERENCE_THEME: theme,
      TEST_RUNNER_REFERENCE_OUT: shot,
    },
  });
}

/**
 * Re-encodes a busy reference (the map) with a small palette so it stays
 * small; with ffmpeg when it is installed, else the PNG is kept as it is.
 */
function quantize(file, colors) {
  const tmp = `${file}.q.png`;
  const result = spawnSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    file,
    "-vf",
    `split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=full[p];[b][p]paletteuse=dither=none`,
    tmp,
  ]);
  if (result.status === 0) copyFileSync(tmp, file);
  rmSync(tmp, { force: true });
}

function deviceId() {
  const { devices } = JSON.parse(
    run("xcrun", ["simctl", "list", "devices", "available", "--json"]),
  );
  const all = Object.values(devices).flat();
  const device =
    all.find((d) => d.name === deviceName && d.state === "Booted") ??
    all.find((d) => d.name === deviceName);
  if (!device) throw new Error(`no simulator named ${deviceName}`);
  return device;
}

/** Re-encodes a PNG losslessly at the smallest size ffmpeg finds, when it is installed. */
function recompress(file) {
  const tmp = `${file}.z.png`;
  const result = spawnSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    file,
    "-pred",
    "mixed",
    "-compression_level",
    "100",
    tmp,
  ]);
  if (result.status === 0 && statSync(tmp).size < statSync(file).size)
    copyFileSync(tmp, file);
  rmSync(tmp, { force: true });
}

async function main() {
  const device = deviceId();
  if (device.state !== "Booted") {
    run("xcrun", ["simctl", "boot", device.udid]);
    run("xcrun", ["simctl", "bootstatus", device.udid, "-b"]);
  }
  const destination = `id=${device.udid}`;
  const app = buildApp(destination);
  run("xcrun", ["simctl", "install", device.udid, app]);
  // A fixed status bar keeps every screenshot the same outside the crop too.
  spawnSync("xcrun", [
    "simctl",
    "status_bar",
    device.udid,
    "override",
    "--time",
    "9:41",
  ]);
  const shot = join(work, "shot.png");
  let total = 0;
  for (const entry of cases) {
    if (!entry.native || (only && !only.includes(entry.id))) continue;
    if (entry.reference && entry.reference !== entry.id) continue;
    for (const theme of entry.themes ?? ["light", "dark"]) {
      spawnSync("xcrun", ["simctl", "terminate", device.udid, APP_ID]);
      if (entry.native.tap) {
        tapAndShoot(destination, entry, theme, shot);
      } else {
        run("xcrun", [
          "simctl",
          "launch",
          device.udid,
          APP_ID,
          "-case",
          JSON.stringify(entry),
          "-theme",
          theme,
        ]);
        await sleep(entry.native.settleMs ?? 2500);
        run("xcrun", ["simctl", "io", device.udid, "screenshot", shot], {
          stdio: "ignore",
        });
      }
      const info = run("sips", ["-g", "pixelWidth", shot]);
      const screenWidth = Number(/pixelWidth: (\d+)/.exec(info)[1]);
      const scale = screenWidth / 402 >= 2.9 ? 3 : 2;
      const [w, h] = entry.size;
      const x = Math.round(((screenWidth / scale - w) / 2) * scale);
      const out = join(REFS, `${entry.id}.ios-${theme}.png`);
      run("sips", [
        "-c",
        String(h * scale),
        String(w * scale),
        "--cropOffset",
        String(CANVAS_TOP * scale),
        String(x),
        shot,
        "--out",
        out,
      ]);
      run("sips", [
        "-z",
        String(h * KEEP_SCALE),
        String(w * KEEP_SCALE),
        out,
        "--out",
        out,
      ]);
      if (entry.native.colors) quantize(out, entry.native.colors);
      recompress(out);
      total += statSync(out).size;
      console.log(`${entry.id} ${theme}: ${statSync(out).size} bytes`);
    }
  }
  spawnSync("xcrun", ["simctl", "terminate", device.udid, APP_ID]);
  console.log(`total ${total} bytes`);
}

try {
  await main();
} finally {
  rmSync(work, { recursive: true, force: true });
}
