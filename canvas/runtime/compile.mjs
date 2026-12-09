/**
 * A Claude-style React artifact (`.jsx`/`.tsx`) as code the canvas can run:
 * compiled with sucrase (JSX, TypeScript types, ES imports as `require`),
 * its imports read from the result, and run against the modules the canvas
 * bundles. Plain JavaScript, so the JSX runtime (`canvas/runtime/jsx.tsx`)
 * bundles it and the tests import it as it is.
 */
import { transform } from "sucrase";

/** The packages an artifact may import: what the JSX runtime bundles. */
export const BUNDLED_MODULES = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "lucide-react",
  "recharts",
];

/** What the cards say is bundled, without the React entry points. */
export const BUNDLED_PACKAGES = [
  "react",
  "react-dom",
  "lucide-react",
  "recharts",
];

const REQUIRE = /\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g;

/**
 * Compiles `source`. `typescript` strips types (a `.tsx` file). Resolves
 * `{ ok: true, code, imports, unsupported }`, where `imports` is every
 * module the compiled code requires and `unsupported` those not bundled, or
 * `{ ok: false, error: { message, line, column } }` for a syntax error.
 */
export function compileArtifact(source, { typescript = false } = {}) {
  let code;
  try {
    code = transform(String(source), {
      transforms: typescript
        ? ["jsx", "typescript", "imports"]
        : ["jsx", "imports"],
      jsxRuntime: "automatic",
      production: true,
    }).code;
  } catch (error) {
    const loc = error?.loc;
    const message = String(error?.message ?? error).replace(
      /\s*\(\d+:\d+\)\s*$/,
      "",
    );
    return {
      ok: false,
      error: {
        message,
        line: Number.isInteger(loc?.line) ? loc.line : null,
        column: Number.isInteger(loc?.column) ? loc.column + 1 : null,
      },
    };
  }
  const imports = [];
  for (const match of code.matchAll(REQUIRE))
    if (!imports.includes(match[2])) imports.push(match[2]);
  const unsupported = imports.filter((name) => !BUNDLED_MODULES.includes(name));
  return { ok: true, code, imports, unsupported };
}

/**
 * Runs compiled code with `modules` (name → module) and returns its
 * exports, made a function with `new Function`: the live canvas's way,
 * which a page under a policy without `'unsafe-eval'` cannot use.
 */
export function evaluateArtifact(code, modules) {
  // eslint-disable-next-line no-new-func
  return runArtifact(new Function(...ARTIFACT_PARAMS, code), modules);
}

/** The parameters compiled code runs with, in order. */
export const ARTIFACT_PARAMS = ["require", "module", "exports"];

/**
 * Runs `run`, compiled code already made a function of `require`, `module`
 * and `exports` (an exported canvas puts it in the page as a script, so the
 * page runs under a policy that forbids eval), with `modules` (name →
 * module), and returns its exports. A module that is not given throws,
 * naming it.
 */
export function runArtifact(run, modules) {
  const exports = {};
  const module = { exports };
  const require = (name) => {
    if (Object.prototype.hasOwnProperty.call(modules, name))
      return modules[name];
    throw Object.assign(new Error(`unsupported import: ${name}`), {
      unsupportedImport: name,
    });
  };
  run(require, module, module.exports);
  return module.exports;
}

/**
 * The component an artifact's exports name: its default export, else an
 * export named `App`, else its only function export; or null.
 */
export function pickComponent(exports) {
  if (!exports) return null;
  const isComponent = (value) =>
    typeof value === "function" ||
    (typeof value === "object" && value !== null && "$$typeof" in value);
  if (isComponent(exports.default)) return exports.default;
  if (isComponent(exports.App)) return exports.App;
  const functions = Object.keys(exports)
    .filter((key) => key !== "__esModule" && key !== "default")
    .map((key) => exports[key])
    .filter(isComponent);
  return functions.length === 1 ? functions[0] : null;
}

/** A module as `require` gives it: its namespace, with `default` set, so
 *  both `import React from` and `import { useState } from` work. */
export function asModule(namespace) {
  const out = { ...namespace, __esModule: true };
  if (!("default" in namespace)) out.default = namespace;
  return out;
}
