/**
 * The built-in native replicas against their iOS simulator references
 * (test/fixtures/replica-references): each passes the default threshold in
 * light and dark, the map (approximated) is drawn but never passes, and a
 * replica compared with another component's reference fails.
 *
 * Every score is logged, so a CI run shows the margin under the threshold.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadPlaywright } from "../../src/playwright.mjs";
import {
  DEFAULT_REPLICA_THRESHOLD,
  runReplicaCheck,
} from "../../src/replica-check.mjs";
import { builtInCases, referenceFile } from "../helpers/replica-cases.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
let browser;

before(async () => {
  const { chromium } = loadPlaywright(ROOT);
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

function check(entry, theme, extra = {}) {
  return runReplicaCheck({
    rootDir: ROOT,
    target: entry.replica,
    reference: referenceFile(entry, theme),
    props: entry.props,
    width: entry.size[0],
    height: entry.size[1],
    theme,
    backdrop: entry.backdrop,
    caseId: entry.id,
    browser,
    ...extra,
  });
}

const cases = builtInCases();

test("negative: the BlurView replica checked against the segmented control's reference fails, far over the threshold", async () => {
  const blur = cases.find((c) => c.id === "expo-blur");
  const segmented = cases.find((c) => c.id === "segmented-control");
  for (const theme of ["light", "dark"]) {
    const { entry: result } = await check(blur, theme, {
      reference: referenceFile(segmented, theme),
      width: segmented.size[0],
      height: segmented.size[1],
    });
    console.log(
      `replica score expo-blur vs segmented-control ${theme}: ${result.score}%`,
    );
    assert.equal(result.passed, false);
    assert.ok(result.score > DEFAULT_REPLICA_THRESHOLD * 2, `${result.score}%`);
  }
});
