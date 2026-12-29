/**
 * Pages of one loaded kit share its prepared stylesheets: the same output as
 * composing each page alone, new styles once the kit is read again, nothing
 * shared between kits, a limit on what is kept, and the same errors.
 */
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { KitSource } from "../src/canvas/kit-source.mjs";
import { compose, loadKit } from "../src/kit.mjs";
import { makeKit } from "./helpers/kit-fixture.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-shared-styles-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

const HOME = "route:home@1280";
const ABOUT = "route:about@1280";
const BUTTON = "story:primitives-button--default@1280";

const editJson = (file, edit) => {
  const value = JSON.parse(readFileSync(file, "utf8"));
  edit(value);
  writeFileSync(file, JSON.stringify(value));
};

test("pages composed from one loaded kit are the pages composed alone, in any order", () => {
  const dir = makeKit(join(scratch, "same"));
  // Repeated and nested rules, so every kind of parsed rule is shared.
  writeFileSync(
    join(dir, "css/routes.css"),
    `@layer base;@layer base{.only-home{top:0}}
@media (min-width:1px){.title{color:red}.only-about{top:1px}}
.title{color:#123}.title{color:#123}@layer{.screen{padding:8px}}`,
  );
  writeFileSync(
    join(dir, "html/route--about@1280.html"),
    '<main data-kit-slot="main" class="only-about">About</main>',
  );
  const snippet = {
    slots: [
      { name: "main", content: `<kit-snippet id="${BUTTON}"></kit-snippet>` },
    ],
  };
  const pages = [
    { frame: HOME },
    { frame: ABOUT },
    { frame: HOME, css: "full" },
    { frame: BUTTON },
    { frame: HOME, ...snippet },
  ];
  const alone = pages.map((page) => compose(loadKit(dir), page));
  assert.equal(new Set(alone).size, pages.length);
  const shared = loadKit(dir);
  for (const order of [
    [0, 1, 2, 3, 4],
    [4, 3, 2, 1, 0],
  ])
    for (const at of order)
      assert.equal(compose(shared, pages[at]), alone[at], `page ${at}`);
});

test("a kit read again after a new capture composes pages with its new styles", () => {
  const dir = makeKit(join(scratch, "reload"));
  const source = new KitSource({ dir });
  source.load();
  const paths = ["screens/home@1280.html", "screens/about@390.html"];
  for (const path of paths)
    assert.match(source.document(path), /\.title\{color:#123\}/);
  writeFileSync(join(dir, "css/routes.css"), ".title{color:#abc}");
  editJson(join(dir, "manifest.json"), (manifest) => {
    manifest.built_at = "2026-12-02T00:00:00.000Z";
  });
  assert.equal(source.reload(), true);
  for (const path of paths) {
    const html = source.document(path);
    assert.match(html, /\.title\{color:#abc\}/);
    assert.doesNotMatch(html, /#123/);
  }
});

test("two kits in one process never get each other's styles", () => {
  const kits = ["#111", "#222"].map((color, at) => {
    const dir = makeKit(join(scratch, `kit-${at}`));
    writeFileSync(join(dir, "css/routes.css"), `.title{color:${color}}`);
    return { color, kit: loadKit(dir) };
  });
  for (const frame of [HOME, ABOUT, HOME])
    for (const { color, kit } of kits)
      assert.deepEqual(compose(kit, { frame }).match(/#(?:111|222)/g), [color]);
});

test("a loaded kit keeps only the stylesheet sets used last", () => {
  const dir = makeKit(join(scratch, "limit"));
  const frames = [];
  editJson(join(dir, "routes.json"), (rows) =>
    rows.slice(0, 6).forEach((row, at) => {
      row.css = `css/own-${at}.css`;
      frames.push(row.id);
    }),
  );
  const write = (color) =>
    frames.forEach((_, at) =>
      writeFileSync(join(dir, `css/own-${at}.css`), `.title{color:${color}}`),
    );
  write("#111");
  const kit = loadKit(dir);
  for (const frame of frames) compose(kit, { frame });
  // What is read from disk again was not kept.
  write("#222");
  assert.match(compose(kit, { frame: frames.at(-1) }), /#111/);
  assert.match(compose(kit, { frame: frames[0] }), /#222/);
});

test("a stylesheet that is missing or outside the kit is the same error for every page", (t) => {
  const outside = join(scratch, "outside.css");
  writeFileSync(outside, ".title{color:red}");
  const dir = makeKit(join(scratch, "errors"));
  const file = join(dir, "css/routes.css");
  const kit = loadKit(dir);
  const refused = (loaded, message) => {
    for (const frame of [HOME, ABOUT, HOME])
      assert.throws(() => compose(loaded, { frame }), {
        message: message(frame),
      });
  };
  // Also when pages were composed before the stylesheet went.
  compose(kit, { frame: HOME });
  rmSync(file);
  for (const loaded of [kit, loadKit(dir)])
    refused(loaded, (frame) => `the kit has no css/routes.css for ${frame}`);
  try {
    symlinkSync(outside, file);
  } catch (error) {
    if (process.platform !== "win32") throw error;
    t.skip("Windows makes a symbolic link only with the privilege for it");
    return;
  }
  for (const loaded of [kit, loadKit(dir)])
    refused(loaded, (frame) => `css/routes.css for ${frame} is not in the kit`);
});
