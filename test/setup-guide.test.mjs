import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";

import { main } from "../src/cli.mjs";

// Each guide command prints its packaged skill byte for byte and takes no options.
for (const [command, skill] of [
  ["setup-guide", "design-kit-setup"],
  ["storybook-guide", "storybook-setup"],
]) {
  test(`${command} prints the packaged ${skill} skill and takes no options`, async () => {
    const SKILL = new URL(`../skills/${skill}/SKILL.md`, import.meta.url);
    const written = [];
    const write = mock.method(process.stdout, "write", (chunk) => {
      written.push(String(chunk));
      return true;
    });
    let code;
    try {
      code = await main([command]);
    } finally {
      write.mock.restore();
    }
    assert.equal(code, 0);
    assert.equal(written.join(""), readFileSync(SKILL, "utf8"));

    const error = mock.method(console, "error", () => {});
    try {
      assert.equal(await main([command, "--root", "."]), 2);
    } finally {
      error.mock.restore();
    }
  });
}
