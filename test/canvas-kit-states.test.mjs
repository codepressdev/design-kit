/**
 * #30658: a page's `data-kit-state` groups on the canvas: the bridge's
 * `cp-plan-kit-states` message checked, the messages the canvas sends, and
 * the groups read from and switched in a Static Twin's HTML. The browser half
 * (the strip on a live frame and a twin) is test/browser/canvas-twin.test.mjs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { loadCanvas } from "./helpers/canvas.mjs";

const {
  PLAN_BRIDGE_SCRIPT,
  applyKitStatesToHtml,
  kitGroupsOfHtml,
  kitStateHiddenOfHtml,
  parseKitGroups,
  parsePlanBridgeMessage,
  planResetKitState,
  planSetKitState,
  switchableKitGroups,
} = await loadCanvas();

const PAGE = `<!doctype html><html><head><style>[data-kit-state][hidden]{display:none}</style>
<script>var s = '<div data-kit-state="page:fake">';</script></head><body>
<!-- <div data-kit-state="page:commented"> -->
<div class="a" data-kit-state="page:default">Default</div>
<div data-kit-state='page:loading' hidden="">Loading</div>
<section title="x > y" data-kit-state="page:empty" HIDDEN>Empty</section>
<div data-kit-state="page:error" hidden class="hidden">Error</div>
<p data-kit-state="toast:none" hidden>none</p><p data-kit-state="toast:saved">Saved</p>
<p data-kit-state="label:two words" hidden>two</p><p data-kit-state="label:one">one</p>
<p data-kit-state="nogroup">kept in order</p>
<template><p data-kit-state="page:templated">t</p></template>
</body></html>`;

test("the groups a page's HTML shows: states once, in order, the shown one active; scripts, comments and templates skipped", () => {
  assert.deepEqual(kitGroupsOfHtml(PAGE), [
    {
      group: "page",
      states: ["default", "loading", "empty", "error"],
      active: "default",
    },
    { group: "toast", states: ["none", "saved"], active: "saved" },
    { group: "label", states: ["two words", "one"], active: "one" },
  ]);
  assert.deepEqual(kitGroupsOfHtml(""), []);
  assert.deepEqual(kitGroupsOfHtml(null), []);
  assert.deepEqual(kitGroupsOfHtml("<p>No groups</p>"), []);
  // Every [data-kit-state] element, in the order querySelectorAll has them.
  assert.deepEqual(kitStateHiddenOfHtml(PAGE), [
    false,
    true,
    true,
    true,
    true,
    false,
    true,
    false,
    false,
  ]);
});

test("switching a group in the HTML shows its state's elements and hides the rest, changing nothing else", () => {
  const html = applyKitStatesToHtml(PAGE, { page: "empty", toast: "none" });
  assert.deepEqual(kitGroupsOfHtml(html), [
    {
      group: "page",
      states: ["default", "loading", "empty", "error"],
      active: "empty",
    },
    { group: "toast", states: ["none", "saved"], active: "none" },
    { group: "label", states: ["two words", "one"], active: "one" },
  ]);
  assert.match(html, /<div hidden class="a" data-kit-state="page:default">/);
  assert.match(html, /<section title="x > y" data-kit-state="page:empty">/);
  // A class named hidden is not the attribute.
  assert.match(html, /<div data-kit-state="page:error" hidden class="hidden">/);
  // The script's string and the comment are left as they were.
  assert.match(html, /var s = '<div data-kit-state="page:fake">'/);
  assert.match(html, /<!-- <div data-kit-state="page:commented"> -->/);
  // Back to the start, the HTML is the same groups again.
  const back = applyKitStatesToHtml(html, { page: "default", toast: "saved" });
  assert.deepEqual(kitGroupsOfHtml(back), kitGroupsOfHtml(PAGE));
  // Nothing to switch: the same string.
  assert.equal(applyKitStatesToHtml(PAGE, { page: "default" }), PAGE);
  assert.equal(applyKitStatesToHtml(PAGE, {}), PAGE);
  assert.equal(
    applyKitStatesToHtml("<p>x</p>", { page: "default" }),
    "<p>x</p>",
  );
  // A state with a space.
  const spaced = applyKitStatesToHtml(PAGE, { label: "two words" });
  assert.equal(
    kitGroupsOfHtml(spaced).find((g) => g.group === "label").active,
    "two words",
  );
});

test("the kit-states message is checked and bounded; the canvas's messages are what the bridge reads", () => {
  assert.deepEqual(
    parsePlanBridgeMessage({
      type: "cp-plan-kit-states",
      groups: [
        { group: "page", states: ["a", "b", "a", 5, ""], active: "b" },
        { group: "page", states: ["dup"], active: "dup" },
        { group: "x", states: ["one"], active: "missing" },
        null,
        { states: ["no group"] },
      ],
    }),
    {
      type: "kit-states",
      groups: [
        { group: "page", states: ["a", "b"], active: "b" },
        { group: "x", states: ["one"], active: "" },
      ],
    },
  );
  assert.equal(
    parsePlanBridgeMessage({ type: "cp-plan-kit-states", groups: "x" }),
    null,
  );
  const many = Array.from({ length: 60 }, (_, i) => ({
    group: `g${i}`,
    states: Array.from({ length: 60 }, (_, j) => `s${j}`),
    active: "s0",
  }));
  const bounded = parseKitGroups(many);
  assert.equal(bounded.length, 24);
  assert.equal(bounded[0].states.length, 24);
  assert.equal(
    parseKitGroups([{ group: "x".repeat(201), states: [] }]).length,
    0,
  );
  assert.deepEqual(planSetKitState("page", "empty"), {
    type: "cp-plan-set-kit-state",
    group: "page",
    state: "empty",
  });
  assert.deepEqual(planResetKitState(), { type: "cp-plan-reset-kit-state" });
  assert.deepEqual(planResetKitState("page"), {
    type: "cp-plan-reset-kit-state",
    group: "page",
  });
  // Only groups of two states or more get a strip.
  assert.deepEqual(
    switchableKitGroups([
      { group: "a", states: ["x"], active: "x" },
      { group: "b", states: ["x", "y"], active: "x" },
    ]).map((g) => g.group),
    ["b"],
  );
  assert.deepEqual(switchableKitGroups(null), []);
});

test("the bridge script still parses with the kit-state handlers in it", () => {
  assert.doesNotThrow(() => new vm.Script(PLAN_BRIDGE_SCRIPT));
  for (const name of [
    "cp-plan-kit-states",
    "cp-plan-set-kit-state",
    "cp-plan-reset-kit-state",
    "design-kit:states",
  ])
    assert.ok(PLAN_BRIDGE_SCRIPT.includes(name), name);
});

test("a custom element named like a raw-text one (title-bar, template-card) is not read as one: later groups are still found, in the DOM's order", () => {
  const html = `<body><title-bar data-kit-state="bar:one">Bar</title-bar>
<template-card></template-card><style-switcher></style-switcher>
<div data-kit-state="g:one">One</div><div data-kit-state="g:two" hidden>Two</div>
<title>real <div data-kit-state="g:skipped"></title></body>`;
  assert.deepEqual(
    kitGroupsOfHtml(html).map((g) => [g.group, g.states, g.active]),
    [
      ["bar", ["one"], "one"],
      ["g", ["one", "two"], "one"],
    ],
  );
  // One flag per element querySelectorAll finds, in its order.
  assert.deepEqual(kitStateHiddenOfHtml(html), [false, false, true]);
  assert.match(
    applyKitStatesToHtml(html, { g: "two" }),
    /<div hidden data-kit-state="g:one">One<\/div><div data-kit-state="g:two">Two/,
  );
});
