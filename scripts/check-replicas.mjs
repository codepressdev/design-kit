#!/usr/bin/env node
/**
 * Checks every built-in replica against its iOS simulator references
 * (test/fixtures/replica-references, cases.json) in light and dark, and
 * records each result in src/replicas/<package>/<Export>.check.json, the
 * file the kit reads a built-in's score from. A case marked `approximated`
 * (the map) is compared for its side-by-side only and never recorded, so its
 * replica stays unchecked. Side-by-side PNGs go to --out
 * (default $TMPDIR/design-kit-replica-checks).
 *
 *   node scripts/check-replicas.mjs [--only <case,…>] [--out <dir>] [--no-write]
 *
 * Exits 1 when a check fails. test/replicas.test.mjs runs the same checks.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadPlaywright } from "../src/playwright.mjs";
import {
  checkFileFor,
  DEFAULT_REPLICA_THRESHOLD,
  recordCheck,
  runReplicaCheck,
} from "../src/replica-check.mjs";
import { builtInCases, referenceFile } from "../test/helpers/replica-cases.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const only = option("--only")?.split(",").filter(Boolean);
const out =
  option("--out") ??
  join(process.env.TMPDIR || tmpdir(), "design-kit-replica-checks");
const write = !args.includes("--no-write");
mkdirSync(out, { recursive: true });

const { chromium } = loadPlaywright(ROOT);
const browser = await chromium.launch({ headless: true });
const docs = new Map();
let failed = 0;
try {
  for (const entry of builtInCases()) {
    if (only && !only.includes(entry.id)) continue;
    for (const theme of entry.themes) {
      const result = await runReplicaCheck({
        rootDir: ROOT,
        target: entry.replica,
        reference: referenceFile(entry, theme),
        props: entry.props,
        width: entry.size[0],
        height: entry.size[1],
        theme,
        backdrop: entry.backdrop,
        threshold: DEFAULT_REPLICA_THRESHOLD,
        caseId: entry.id,
        browser,
      });
      const { score, passed } = result.entry;
      writeFileSync(join(out, `${entry.id}.${theme}.png`), result.sideBySide);
      if (entry.approximated) {
        // Compared only for its side-by-side: never recorded, so unchecked.
        console.log(`approximated ${entry.id} ${theme}: ${score}%`);
        continue;
      }
      if (!passed) failed += 1;
      console.log(
        `${passed ? "pass" : "FAIL"} ${entry.id} ${theme}: ${score}%`,
      );
      const file = checkFileFor(result.replicaFile);
      const { checked_at: _time, ...stable } = result.entry;
      docs.set(file, recordCheck(docs.get(file) ?? null, stable));
    }
  }
} finally {
  await browser.close();
}
if (write && !only) {
  for (const [file, doc] of docs) {
    rmSync(file, { force: true });
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  }
}
console.log(`side by side: ${out}`);
process.exit(failed ? 1 : 0);
