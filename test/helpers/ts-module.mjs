/**
 * Imports a TypeScript module that has no imports of its own (a viewer
 * helper such as `canvas/viewer/paste.ts`) on any Node the package supports.
 * Node 20, the oldest in `engines`, cannot load `.ts`, and the public
 * mirror's CI runs the tests there, so the module goes through esbuild (a
 * devDependency) and is imported from a data: URL, which is why the module
 * may import nothing itself.
 */
import { readFileSync } from "node:fs";

export async function importTypeScript(url) {
  const { transform } = await import("esbuild");
  const { code } = await transform(readFileSync(url, "utf8"), {
    loader: "ts",
    format: "esm",
    target: "node20",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  );
}
