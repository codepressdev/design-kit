import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The plan canvas (#29092) is part of this package, which installs on its
 * own: its source reaches nothing outside `canvas/src` but React, the package
 * keeps no runtime dependencies, and its stylesheet's classes are its own.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CANVAS = join(root, "canvas", "src");

/** The packages the canvas may import: React, which the host provides. */
const HOST_PACKAGES = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
]);

/** Every module specifier in `text`: static, re-exported and dynamic. */
export function moduleSpecifiers(text) {
  const out = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern)) out.push(match[1]);
  return out;
}

/**
 * What a canvas file at `file` (under `dir`) imports that the package cannot
 * ship on its own: a path out of `dir`, or a package other than React.
 */
export function canvasImportProblems(file, text, dir = CANVAS) {
  const problems = [];
  for (const specifier of moduleSpecifiers(text)) {
    if (specifier.startsWith(".")) {
      const target = resolve(dirname(file), specifier);
      if (target !== dir && !target.startsWith(dir + sep))
        problems.push(`${specifier} (outside canvas/src)`);
    } else if (!HOST_PACKAGES.has(specifier)) problems.push(specifier);
  }
  return problems;
}

/** The names under `dependencies` in a package.json. */
export const runtimeDependencies = (manifest) =>
  Object.keys(manifest.dependencies ?? {});

/** Every class a stylesheet's selectors name. */
export const stylesheetClasses = (css) =>
  [
    ...css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{[^{}]*\}/g, "{}")
      .matchAll(/\.(-?[A-Za-z_][\w-]*)/g),
  ].map((match) => match[1]);

/** Every class name a component's literal `className`s and `cx(...)` give. */
export const componentClasses = (text) =>
  [
    ...text.matchAll(/className="([^"]*)"/g),
    ...[...text.matchAll(/\bcx\(([^)]*)\)/g)].flatMap((call) => [
      ...call[1].matchAll(/"([^"]*)"/g),
    ]),
  ].flatMap((match) => match[1].split(/\s+/).filter(Boolean));

const canvasFiles = (dir = CANVAS) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? canvasFiles(join(dir, entry.name))
      : [join(dir, entry.name)],
  );

const sources = canvasFiles().filter((file) => /\.[cm]?tsx?$/.test(file));

test("the canvas imports only its own files and React", () => {
  assert.ok(sources.length > 5, "canvas/src has its sources");
  const found = sources.flatMap((file) =>
    canvasImportProblems(file, readFileSync(file, "utf8")).map(
      (problem) => `${relative(root, file)}: ${problem}`,
    ),
  );
  assert.deepEqual(found, []);
});

test("an import of CodePress's UI package, or a path out of canvas/src, is refused", () => {
  const file = join(CANVAS, "PlanCanvas.tsx");
  assert.deepEqual(
    canvasImportProblems(
      file,
      [
        'import { cn } from "../../lib/utils";',
        'import { Button } from "@codepress/ui/primitives/button";',
        'export * from "@codepress/ui";',
        'import { Link2 } from "lucide-react";',
        'const later = import("../outside.ts");',
        'import "../theme.css";',
        'import { useState } from "react";',
        'import { createPortal } from "react-dom";',
        'import { layoutPages } from "./canvasModel.ts";',
        'export { isChromium } from "./engine.ts";',
      ].join("\n"),
    ),
    [
      "../../lib/utils (outside canvas/src)",
      "@codepress/ui/primitives/button",
      "@codepress/ui",
      "lucide-react",
      "../theme.css (outside canvas/src)",
      "../outside.ts (outside canvas/src)",
    ],
  );
});

test("the package keeps no runtime dependencies; React is an optional peer", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.deepEqual(runtimeDependencies(manifest), []);
  for (const name of ["react", "react-dom"]) {
    assert.ok(manifest.peerDependencies?.[name], `${name} is a peer`);
    assert.equal(manifest.peerDependenciesMeta?.[name]?.optional, true);
  }
});

test("a runtime dependency added to package.json is caught", () => {
  assert.deepEqual(
    runtimeDependencies({ dependencies: { "lucide-react": "^0.541.0" } }),
    ["lucide-react"],
  );
  assert.deepEqual(runtimeDependencies({ dependencies: {} }), []);
});

test("the canvas's stylesheet and component use only cpc- classes", () => {
  const css = readFileSync(join(CANVAS, "canvas.css"), "utf8");
  const styled = new Set(stylesheetClasses(css));
  assert.ok(styled.has("cpc-canvas"));
  assert.deepEqual(
    [...styled].filter((name) => !name.startsWith("cpc-")),
    [],
  );
  const used = sources
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) => componentClasses(readFileSync(file, "utf8")));
  // Lucide's own class names stay on its icon, as they were.
  const own = used.filter((name) => !name.startsWith("lucide"));
  assert.deepEqual(
    own.filter((name) => !name.startsWith("cpc-")),
    [],
  );
  assert.deepEqual(
    [...new Set(own)].filter((name) => !styled.has(name)).sort(),
    [],
    "every cpc- class the component uses is styled",
  );
});

test("a Tailwind class in the stylesheet or a component is caught", () => {
  assert.deepEqual(
    stylesheetClasses(".cpc-a { color: red } .bg-muted:hover { x: y }"),
    ["cpc-a", "bg-muted"],
  );
  assert.deepEqual(
    componentClasses(
      '<div className="cpc-a flex" /><b className={cx("cpc-b", on && "ring-1")} />',
    ),
    ["cpc-a", "flex", "cpc-b", "ring-1"],
  );
});
