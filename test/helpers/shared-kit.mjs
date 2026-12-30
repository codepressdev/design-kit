/**
 * The kit canvas's small kit (kit-fixture.mjs) with what real kits repeat on
 * every page: a font in each stylesheet and an image two screens share. The
 * bytes are made from `seed`, so they are the same on every run.
 */
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

import { makeKit } from "./kit-fixture.mjs";

/** `bytes` bytes that do not compress, as base64. */
function noise(seed, bytes) {
  const blocks = [];
  for (let n = 0; n * 32 < bytes; n += 1)
    blocks.push(createHash("sha256").update(`${seed}:${n}`).digest());
  return Buffer.concat(blocks).subarray(0, bytes).toString("base64");
}

export function makeSharedKit(dir, { seed = 1, ...options } = {}) {
  makeKit(dir, options);
  const font = (name, bytes) =>
    `\n@font-face{font-family:${name};src:url(data:font/woff2;base64,${noise(`${seed}${name}`, bytes)}) format("woff2")}`;
  appendFileSync(
    join(dir, "css", "routes.css"),
    `${font("Shared", 90_000)}${font("Second", 60_000)}\n.screen{font-family:Shared,Second}`,
  );
  appendFileSync(
    join(dir, "css", "stories.css"),
    `${font("Shared", 90_000)}\n.btn{font-family:Shared}`,
  );
  const image = `<img alt="" src="data:image/png;base64,${noise(`${seed}image`, 30_000)}">`;
  for (const page of ["home", "settings"])
    for (const width of [1280, 390])
      appendFileSync(join(dir, "html", `route--${page}@${width}.html`), image);
  return dir;
}

/** Every file under `dir`: its path with `/` → its bytes. */
export function files(dir) {
  const out = {};
  for (const entry of readdirSync(dir, {
    withFileTypes: true,
    recursive: true,
  }))
    if (entry.isFile()) {
      const file = join(entry.parentPath ?? entry.path, entry.name);
      out[
        file
          .slice(dir.length + 1)
          .split(sep)
          .join("/")
      ] = readFileSync(file);
    }
  return out;
}
