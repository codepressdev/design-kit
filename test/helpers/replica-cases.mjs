/**
 * The built-in replicas' reference cases (test/fixtures/replica-references/
 * cases.json) and the simulator screenshots they are checked against.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REFERENCES_DIR = fileURLToPath(
  new URL("../fixtures/replica-references", import.meta.url),
);

/** Every case, with `themes` and an absolute `backdrop`. */
export function builtInCases() {
  const { cases } = JSON.parse(
    readFileSync(join(REFERENCES_DIR, "cases.json"), "utf8"),
  );
  return cases.map((entry) => ({
    ...entry,
    themes: entry.themes ?? ["light", "dark"],
    backdrop: entry.backdrop ? join(REFERENCES_DIR, entry.backdrop) : null,
  }));
}

/** The iOS simulator screenshot a case is checked against. */
export function referenceFile(entry, theme) {
  return join(
    REFERENCES_DIR,
    `${entry.reference ?? entry.id}.ios-${theme}.png`,
  );
}
