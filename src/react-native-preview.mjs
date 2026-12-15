/**
 * React Native support for the component preview build
 * (`design-kit capture components --interactive`).
 *
 * A project that depends on `react-native` and has no web build is rendered
 * through react-native-web:
 * - `react-native` resolves to react-native-web (from the project, else the
 *   kit's cache folder, where it is installed on first use), and platform
 *   files (`.web.tsx`, `.web.ts`, `.web.jsx`, `.web.js`) win over plain ones.
 * - `__DEV__`, `process.env.NODE_ENV` and `global` are defined.
 * - Packages under node_modules that ship JSX or Flow (`react-native-*`,
 *   `@react-native/*`, `@react-native-community/*`, and any package whose
 *   file fails to parse) are transpiled: JSX with the bundler's own `jsx`
 *   loader, Flow by a narrow strip of its type-only syntax and the `tsx`
 *   loader.
 * - A package with native code (`ios/` or `android/`, `expo-module.config.json`
 *   or `codegenConfig`) and no web entry resolves to a generated stand-in:
 *   its functions and constants are inert, and its components render a sized,
 *   labelled placeholder, unless a replica is registered for the export
 *   (`.design-kit/replicas/<package>/<Export>.web.tsx` in the project, then
 *   this package's `src/replicas/<package>/<Export>.web.tsx`).
 *
 * Every stand-in records what it stood in for on
 * `window.__CP_NATIVE_STAND_INS__` while it renders or is called; the smoke
 * check copies that list into the component's `native_stand_ins` row.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The esbuild the kit installs when a React Native project has neither Vite
 * nor esbuild (Metro is its bundler): the version of the kit's own
 * devDependency.
 */
export const ESBUILD_VERSION = "0.27.4";

/** The react-native-web the kit installs when the project has none. */
export const REACT_NATIVE_WEB_VERSION = "0.21.3";

/** Where a project's own replicas live, relative to the project root. */
export const PROJECT_REPLICAS_DIR = ".design-kit/replicas";

/** This package's built-in replicas. */
export const KIT_REPLICAS_DIR = fileURLToPath(
  new URL("./replicas", import.meta.url),
);

/**
 * A package's folder under KIT_REPLICAS_DIR: `@scope/name` is kept as
 * `scope/name`, as this repository's tracked paths may not hold `@`. A
 * project's own replicas keep the package name as it is.
 */
export function kitReplicaFolder(pkg) {
  return pkg.replace(/^@/, "");
}

/** The `window` key stand-ins record themselves on. */
export const STAND_INS_GLOBAL = "__CP_NATIVE_STAND_INS__";

/** The global replicas read their platform look from ("ios" or "android"). */
export const REPLICA_PLATFORM_GLOBAL = "__CP_REPLICA_PLATFORM__";

/**
 * Prefix of the specifier a generated module uses to reach a package's own
 * web build (`resolve()` gives it back through `realImport()`).
 */
export const REAL_IMPORT_PREFIX = "design-kit-real:";

export const PLATFORM_EXTENSIONS = [
  ".web.tsx",
  ".web.ts",
  ".web.jsx",
  ".web.js",
  ".tsx",
  ".ts",
  ".jsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
];

const REPLICA_EXTENSIONS = [".web.tsx", ".web.ts", ".web.jsx", ".web.js"];

const TRANSPILE_NAME_RE =
  /^(?:react-native-|@react-native\/|@react-native-community\/)/;

const TRANSPILE_FILE_RE = /\.(?:m?js|jsx)$/;

/** Packages the preview build supplies itself; never stood in. */
const NEVER_STAND_IN = new Set([
  "react",
  "react-dom",
  "react-native",
  "react-native-web",
  "scheduler",
]);

// ---------------------------------------------------------------------------
// Project detection

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function allDeps(pkg) {
  return {
    ...pkg?.peerDependencies,
    ...pkg?.devDependencies,
    ...pkg?.dependencies,
  };
}

/**
 * True when a component file belongs to a React Native package: the nearest
 * `package.json` with dependencies at or above its folder (up to `rootDir`)
 * lists `react-native`, or, when none below the root has dependencies, the
 * root's does. In a repository with one preview per App, this is how a React
 * Native App under `apps/<slug>` is told from a web App beside it.
 */
export function fileUsesReactNative(file, rootDir) {
  const root = path.resolve(rootDir);
  let dir = path.dirname(path.resolve(root, file));
  while (dir.startsWith(root + path.sep)) {
    const deps = allDeps(readJson(path.join(dir, "package.json")));
    if (Object.keys(deps).length) return "react-native" in deps;
    dir = path.dirname(dir);
  }
  return "react-native" in allDeps(readJson(path.join(root, "package.json")));
}

// ---------------------------------------------------------------------------
// Package lookup

/** `@scope/name/sub` -> `@scope/name`; `name/sub` -> `name`; else null. */
export function packageNameOf(specifier) {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("\0") ||
    specifier.startsWith("#") ||
    path.isAbsolute(specifier) ||
    /^[a-z][a-z0-9+.-]*:/i.test(specifier)
  ) {
    return null;
  }
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) {
    if (parts.length < 2 || parts[0].length < 2 || !parts[1]) return null;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || null;
}

/** The package a file under node_modules belongs to, or null. */
export function packageOfFile(file) {
  const norm = String(file).replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/node_modules/");
  if (idx < 0) return null;
  const rest = norm.slice(idx + "/node_modules/".length).split("/");
  if (rest[0]?.startsWith("@")) return rest[1] ? `${rest[0]}/${rest[1]}` : null;
  return rest[0] || null;
}

/** Find `<name>`'s package folder from `fromDirs`, walking up node_modules. */
export function findPackageDir(name, fromDirs) {
  for (const start of fromDirs) {
    if (!start) continue;
    let dir = path.resolve(start);
    for (let i = 0; i < 64; i += 1) {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        try {
          return fs.realpathSync(candidate);
        } catch {
          return candidate;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

function hasBrowserCondition(exportsField, depth = 0) {
  if (!exportsField || typeof exportsField !== "object" || depth > 6)
    return false;
  for (const [key, value] of Object.entries(exportsField)) {
    if (key === "browser" || key === "react-native-web") return true;
    if (hasBrowserCondition(value, depth + 1)) return true;
  }
  return false;
}

const WEB_FILE_RE = /\.web\.(?:[cm]?js|jsx|ts|tsx)$/;
const WEB_SCAN_SKIP = new Set([
  "node_modules",
  "ios",
  "android",
  "__tests__",
  "__mocks__",
  "example",
  "examples",
]);

function containsWebFile(pkgDir) {
  let seen = 0;
  const walk = (dir, depth) => {
    if (depth > 5 || seen > 4000) return false;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      seen += 1;
      if (entry.isFile() && WEB_FILE_RE.test(entry.name)) return true;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !WEB_SCAN_SKIP.has(entry.name) &&
        walk(path.join(dir, entry.name), depth + 1)
      )
        return true;
    }
    return false;
  };
  return walk(pkgDir, 0);
}

/**
 * How a package folder looks to the preview build: whether it carries native
 * code and whether it has a web entry.
 */
export function inspectNativePackage(pkgDir) {
  const pkg = readJson(path.join(pkgDir, "package.json")) ?? {};
  const isDir = (name) => {
    try {
      return fs.statSync(path.join(pkgDir, name)).isDirectory();
    } catch {
      return false;
    }
  };
  const native =
    isDir("ios") ||
    isDir("android") ||
    fs.existsSync(path.join(pkgDir, "expo-module.config.json")) ||
    Boolean(pkg.codegenConfig);
  const web =
    Boolean(pkg.browser) ||
    hasBrowserCondition(pkg.exports) ||
    "react-native-web" in allDeps(pkg) ||
    (native && containsWebFile(pkgDir));
  return { name: pkg.name ?? null, native, web };
}

// ---------------------------------------------------------------------------
// Flow strip

/**
 * Replace string and comment contents with spaces (newlines kept, quote
 * characters kept), so the scans below only see code. Template literals are
 * treated as strings whole.
 */
function maskCode(code) {
  const out = code.split("");
  const blank = (from, to) => {
    for (let i = from; i < to; i += 1) if (out[i] !== "\n") out[i] = " ";
  };
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end < 0 ? code.length : end;
      blank(i, stop);
      i = stop;
    } else if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      let depth = 0;
      while (j < code.length) {
        const c = code[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (ch === "`" && c === "$" && code[j + 1] === "{") {
          depth += 1;
          j += 2;
          continue;
        }
        if (ch === "`" && depth > 0 && c === "}") {
          depth -= 1;
          j += 1;
          continue;
        }
        if (c === ch && depth === 0) break;
        if (c === "\n" && ch !== "`") break;
        j += 1;
      }
      blank(i + 1, j);
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

const CONTINUES_AFTER = new Set(["=", "|", "&", ",", ":", "<", "(", "{", "["]);
const CONTINUES_BEFORE = new Set(["|", "&", "=", ".", "?", ">", "{"]);

/**
 * The end of the type-only statement starting at `start` in masked code: the
 * `;` at depth 0, the close of the first top-level block for an interface or
 * declare, or a newline at depth 0 that ends the statement.
 */
function statementEnd(masked, start, blockEnds) {
  let depth = 0;
  for (let i = start; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0 && ch === "}" && blockEnds) {
        let j = i + 1;
        while (j < masked.length && /[ \t]/.test(masked[j])) j += 1;
        return masked[j] === ";" ? j + 1 : i + 1;
      }
    } else if (ch === "<") depth += 1;
    else if (ch === ">" && masked[i - 1] !== "=") depth -= 1;
    else if (ch === ";" && depth <= 0) return i + 1;
    else if (ch === "\n" && depth <= 0) {
      const before = masked.slice(start, i).trimEnd();
      const last = before[before.length - 1];
      let j = i + 1;
      while (j < masked.length && /\s/.test(masked[j])) j += 1;
      const first = masked[j];
      if (!CONTINUES_AFTER.has(last) && !CONTINUES_BEFORE.has(first)) return i;
    }
  }
  return masked.length;
}

const FLOW_STATEMENT_RE =
  /(^|[;\n])([ \t]*)((?:export[ \t]+)?(?:declare[ \t]+(?:export[ \t]+)?(?:default[ \t]+)?)?(?:opaque[ \t]+)?(?:type[ \t]+[A-Za-z_$][\w$]*[ \t]*(?:<|=|:)|type[ \t]*\{|interface[ \t]+[A-Za-z_$]|(?:var|let|const|function|class|module|interface)\b)|import[ \t]+(?:type|typeof)\b(?![ \t]*(?:,|from\b))|export[ \t]+type[ \t]*(?:\{|\*))/g;

/** True when a source file looks like Flow. */
export function isFlowSource(code) {
  const head = code.slice(0, 4096);
  if (/@flow\b/.test(head)) return true;
  const masked = maskCode(code);
  return /(^|\n)[ \t]*(?:import[ \t]+(?:type|typeof)\b(?![ \t]*(?:,|from\b))|export[ \t]+type[ \t]*[{*]|(?:export[ \t]+)?opaque[ \t]+type\b|(?:export[ \t]+)?type[ \t]+[A-Za-z_$][\w$]*[ \t]*(?:<[^>\n]*>)?[ \t]*=[^=>])/.test(
    masked,
  );
}

/**
 * A narrow Flow strip: removes the type-only statements (type aliases, opaque
 * types, interfaces, `declare`, `import type`/`import typeof`, `export type`)
 * and rewrites the Flow-only annotation syntax TypeScript lacks (`?T` maybe
 * types, `{| |}` exact objects, `%checks`, `typeof` import specifiers). What
 * is left is annotation syntax TypeScript shares, which the bundler's `tsx`
 * loader erases. Line numbers are kept.
 */
export function stripFlow(code) {
  let masked = maskCode(code);
  const out = code.split("");
  const blank = (from, to) => {
    for (let i = from; i < to; i += 1) {
      if (out[i] !== "\n") out[i] = " ";
    }
  };
  const ranges = [];
  FLOW_STATEMENT_RE.lastIndex = 0;
  let match;
  while ((match = FLOW_STATEMENT_RE.exec(masked))) {
    const start = match.index + match[1].length + match[2].length;
    const keyword = match[3];
    // A bare `class`/`function`/`var` only counts after `declare`.
    if (
      /^(?:export[ \t]+)?(?:var|let|const|function|class|module|interface)\b/.test(
        keyword,
      ) &&
      !/^interface[ \t]+[A-Za-z_$]/.test(keyword) &&
      !/^export[ \t]+interface/.test(keyword)
    ) {
      continue;
    }
    const blockEnds =
      /\binterface\b/.test(keyword) ||
      (/\bdeclare\b/.test(keyword) && !/\btype\b/.test(keyword));
    const end = statementEnd(masked, start, blockEnds);
    ranges.push([start, end]);
    FLOW_STATEMENT_RE.lastIndex = Math.max(end, start + 1);
  }
  for (const [from, to] of ranges) blank(from, to);
  let text = out.join("");
  masked = maskCode(text);

  // Code-only rewrites, applied through the mask so strings stay untouched.
  const edits = [];
  const collect = (re, replace) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(masked))) {
      edits.push([m.index, m[0].length, replace(m)]);
      if (m[0].length === 0) re.lastIndex += 1;
    }
  };
  // `import { typeof X, Y }` -> `import { Y }`.
  collect(/\bimport\s*\{[^}]*\}/g, (m) =>
    m[0].replace(
      /\btypeof\s+[A-Za-z_$][\w$]*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s*,?/g,
      (s) => " ".repeat(s.length),
    ),
  );
  collect(/\{\|/g, () => "{ ");
  collect(/\|\}/g, () => " }");
  collect(/%checks\b/g, () => "       ");
  collect(/([:<,|&(][ \t]*)\?(?=[ \t]*[A-Za-z_$({[])/g, (m) => `${m[1]} `);
  edits.sort((a, b) => b[0] - a[0]);
  for (const [index, length, replacement] of edits) {
    text = text.slice(0, index) + replacement + text.slice(index + length);
  }
  return text;
}

// ---------------------------------------------------------------------------
// What an importer takes from a module

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The bindings `source` takes from `specifier`: named imports and re-exports,
 * the default import's local name, members read through a namespace import,
 * and whether it is `require`d.
 */
export function importedBindings(source, specifier) {
  const result = {
    names: new Set(),
    defaultLocal: null,
    hasDefault: false,
    required: false,
  };
  if (!source) return result;
  const spec = escapeRe(specifier);
  const quoted = `['"]${spec}['"]`;
  const importRe = new RegExp(
    `\\bimport\\s+(type\\s+)?([\\w$*{}\\s,]+?)\\s+from\\s*${quoted}`,
    "g",
  );
  let m;
  while ((m = importRe.exec(source))) {
    if (m[1]) continue;
    const clause = m[2].trim();
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const raw of braces[1].split(",")) {
        const part = raw.trim();
        if (!part || /^(?:type|typeof)\s/.test(part)) continue;
        const [imported] = part.split(/\s+as\s+/);
        if (imported === "default") result.hasDefault = true;
        else if (imported) result.names.add(imported.trim());
      }
    }
    const outside = clause.replace(/\{[^}]*\}/, "").trim();
    const ns = outside.match(/\*\s*as\s+([A-Za-z_$][\w$]*)/);
    if (ns) {
      const memberRe = new RegExp(
        `\\b${escapeRe(ns[1])}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`,
        "g",
      );
      let mm;
      while ((mm = memberRe.exec(source))) {
        if (mm[1] === "default") result.hasDefault = true;
        else result.names.add(mm[1]);
      }
    }
    const def = outside
      .replace(/\*\s*as\s+[A-Za-z_$][\w$]*/, "")
      .replace(/,/g, " ")
      .trim();
    if (/^[A-Za-z_$][\w$]*$/.test(def)) {
      result.hasDefault = true;
      result.defaultLocal = def;
    }
  }
  const reexportRe = new RegExp(
    `\\bexport\\s+(type\\s+)?\\{([^}]*)\\}\\s*from\\s*${quoted}`,
    "g",
  );
  while ((m = reexportRe.exec(source))) {
    if (m[1]) continue;
    for (const raw of m[2].split(",")) {
      const part = raw.trim();
      if (!part || /^type\s/.test(part)) continue;
      const [imported] = part.split(/\s+as\s+/);
      if (imported === "default") result.hasDefault = true;
      else if (imported) result.names.add(imported.trim());
    }
  }
  if (new RegExp(`\\brequire\\s*\\(\\s*${quoted}\\s*\\)`).test(source))
    result.required = true;
  if (new RegExp(`\\bimport\\s*\\(\\s*${quoted}\\s*\\)`).test(source))
    result.hasDefault = true;
  return result;
}

/** The export names of an ES module's source (`export {…}`, declarations). */
export function moduleExportNames(source) {
  const names = new Set();
  const listRe = /\bexport\s*\{([^}]*)\}/g;
  let m;
  while ((m = listRe.exec(source))) {
    for (const raw of m[1].split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const pieces = part.split(/\s+as\s+/);
      names.add((pieces[1] ?? pieces[0]).trim());
    }
  }
  const declRe =
    /\bexport\s+(?:const|let|var|function\*?|class|async\s+function)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = declRe.exec(source))) names.add(m[1]);
  return names;
}

// ---------------------------------------------------------------------------
// Stand-in runtime (written into the preview build's shim folder)

/** Source of the module every generated stand-in imports. */
export function standInRuntimeSource(platform = "ios") {
  return `import React from "react";
import { StyleSheet, Text, View } from "react-native";

const KEY = ${JSON.stringify(STAND_INS_GLOBAL)};

// The look replicas draw (they read it when they render).
globalThis[${JSON.stringify(REPLICA_PLATFORM_GLOBAL)}] = ${JSON.stringify(platform === "android" ? "android" : "ios")};

function record(pkg, name, kind, replica) {
  if (typeof window === "undefined") return;
  const list = window[KEY] || (window[KEY] = []);
  if (!list.some((r) => r.package === pkg && r.export === name && r.kind === kind)) {
    list.push(replica ? { package: pkg, export: name, kind, replica } : { package: pkg, export: name, kind });
  }
}

const isConstantName = (name) => /^[A-Z][A-Z0-9_]*$/.test(name) && name.length > 1;
const isComponentName = (name) => /^[A-Z]/.test(name) && !isConstantName(name);

// An inert value: any property, call or construction gives itself back, it
// converts to "" or 0, iterates as empty, and as a promise never settles.
const inertTarget = function () {};
export const INERT = new Proxy(inertTarget, {
  get(target, key) {
    if (key === Symbol.toPrimitive) return (hint) => (hint === "number" ? 0 : "");
    if (key === Symbol.iterator) return function* () {};
    if (key === Symbol.asyncIterator) return async function* () {};
    if (typeof key === "symbol") return undefined;
    if (key === "prototype") return target.prototype;
    if (key === "toString" || key === "toLocaleString" || key === "valueOf") return () => "";
    if (key === "toJSON") return () => null;
    if (key === "$$typeof") return undefined;
    if (key === "then" || key === "catch" || key === "finally") return () => INERT;
    return INERT;
  },
  apply() {
    return INERT;
  },
  construct() {
    return INERT;
  },
});

function inertFunction(pkg, name) {
  const fn = function () {
    record(pkg, name, "placeholder");
    return INERT;
  };
  Object.defineProperty(fn, "name", { value: name.split(".").pop() });
  return fn;
}

// Names React reads off a component type; a stand-in answers them honestly.
const REACT_KEYS = new Set([
  "$$typeof", "_context", "_init", "_payload", "childContextTypes", "compare",
  "contextType", "contextTypes", "defaultProps", "getDefaultProps",
  "getDerivedStateFromError", "getDerivedStateFromProps", "isReactComponent",
  "propTypes", "render", "then", "toJSON", "type",
]);

function withMembers(component, pkg, name) {
  const cache = new Map();
  return new Proxy(component, {
    get(target, key) {
      if (key in target || typeof key === "symbol" || REACT_KEYS.has(key)) return target[key];
      if (!cache.has(key)) {
        const member = name + "." + key;
        cache.set(
          key,
          isComponentName(key)
            ? placeholderComponent(pkg, member)
            : isConstantName(key)
              ? INERT
              : inertFunction(pkg, member),
        );
      }
      return cache.get(key);
    },
  });
}

function summarize(props) {
  const parts = [];
  for (const [key, value] of Object.entries(props || {})) {
    if (key === "children" || key === "style" || key === "testID" || value == null) continue;
    if (parts.length >= 6) {
      parts.push("…");
      break;
    }
    if (typeof value === "function") parts.push(key + "()");
    else if (typeof value === "string")
      parts.push(key + '="' + (value.length > 24 ? value.slice(0, 23) + "…" : value) + '"');
    else if (typeof value === "number" || typeof value === "boolean")
      parts.push(key + "={" + value + "}");
    else if (Array.isArray(value)) parts.push(key + "=[" + value.length + "]");
    else parts.push(key + "={…}");
  }
  return parts.join(" · ");
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
    padding: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#94a3b8",
    borderRadius: 8,
    backgroundColor: "#f1f5f9",
    overflow: "hidden",
  },
  unsized: { alignSelf: "stretch", minHeight: 64 },
  name: { fontSize: 13, fontWeight: "600", color: "#334155", textAlign: "center" },
  pkg: { fontSize: 11, color: "#64748b", textAlign: "center" },
  props: { marginTop: 2, fontSize: 11, color: "#64748b", textAlign: "center" },
});

const SIZE_KEYS = ["width", "height", "flex", "flexGrow", "flexBasis", "aspectRatio", "minHeight"];

function placeholderComponent(pkg, name) {
  function NativeStandIn(props) {
    record(pkg, name, "placeholder");
    const flat = StyleSheet.flatten(props.style) || {};
    const sized = SIZE_KEYS.some((key) => flat[key] != null);
    const summary = summarize(props);
    return React.createElement(
      View,
      {
        style: [styles.box, !sized && styles.unsized, props.style],
        dataSet: { cpNativeStandIn: pkg + ":" + name, cpStandInKind: "placeholder" },
        testID: props.testID,
        accessibilityLabel: name + " (stand-in for " + pkg + ")",
      },
      React.createElement(Text, { style: styles.name, numberOfLines: 1 }, name),
      React.createElement(Text, { style: styles.pkg, numberOfLines: 1 }, pkg),
      summary ? React.createElement(Text, { style: styles.props, numberOfLines: 2 }, summary) : null,
      props.children ?? null,
    );
  }
  NativeStandIn.displayName = "NativeStandIn(" + name + ")";
  return withMembers(NativeStandIn, pkg, name);
}

function replicaOf(pkg, name, label, Replica, file) {
  if (typeof Replica === "function" || (Replica && typeof Replica === "object" && "$$typeof" in Replica)) {
    if (isComponentName(label)) {
      function NativeReplica(props) {
        record(pkg, name, "replica", file);
        return React.createElement(Replica, props);
      }
      NativeReplica.displayName = "NativeReplica(" + label + ")";
      return new Proxy(NativeReplica, {
        get(target, key) {
          if (key in target || typeof key === "symbol" || REACT_KEYS.has(key)) return target[key];
          return Replica[key];
        },
      });
    }
    if (typeof Replica === "function") {
      return function (...args) {
        record(pkg, name, "replica", file);
        return Replica.apply(this, args);
      };
    }
  }
  return Replica;
}

/**
 * The stand-in for one export of a native package: its replica when one is
 * registered, else a placeholder component, an inert constant or an inert
 * function, by the export's name. \`file\` names the replica in the record
 * ("kit:<package>/<Export>.web.tsx" or "project:…").
 */
export function standIn(pkg, name, replicaModule, label, file) {
  const shown = label || name;
  if (replicaModule) {
    const value =
      replicaModule.default !== undefined
        ? replicaModule.default
        : replicaModule[name] !== undefined
          ? replicaModule[name]
          : replicaModule[shown];
    if (value !== undefined) return replicaOf(pkg, name, shown, value, file);
  }
  if (isComponentName(shown)) return placeholderComponent(pkg, name);
  if (isConstantName(shown)) return INERT;
  return inertFunction(pkg, name);
}

/** A whole stand-in module, for \`require()\`: every member is a stand-in. */
export function standInNamespace(pkg) {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === "symbol") return undefined;
        if (key === "__esModule") return false;
        if (!cache.has(key)) cache.set(key, standIn(pkg, key, null, key === "default" ? "Default" : key));
        return cache.get(key);
      },
    },
  );
}
`;
}

// ---------------------------------------------------------------------------
// Build errors

/**
 * The node_modules package whose file a build error names (the innermost one
 * on the first line that names a node_modules file), or null.
 */
export function failingPackageOf(message) {
  const firstLine = String(message ?? "")
    .replace(/\\/g, "/")
    .split("\n")
    .find((line) => line.includes("node_modules/"));
  if (!firstLine) return null;
  const found = [
    ...firstLine.matchAll(/node_modules\/((?:@[^/\s"']+\/)?[^/\s"':]+)\//g),
  ]
    .map((m) => m[1])
    .filter((name) => !name.startsWith("."));
  return found[found.length - 1] ?? null;
}

const IMPORT_SPEC_RE =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bexport\s*\*\s*from\s*)["']([^"'\n]+)["']/g;

/**
 * Whether `file`, or a project file it imports through relative paths, imports
 * package `pkg` (or a subpath of it). Follows at most `limit` files.
 */
export function importsPackage(
  file,
  pkg,
  extensions = PLATFORM_EXTENSIONS,
  limit = 400,
) {
  const seen = new Set();
  const queue = [path.resolve(file)];
  const resolveLocal = (from, spec) => {
    const base = path.resolve(path.dirname(from), spec);
    for (const candidate of [
      base,
      ...extensions.map((ext) => base + ext),
      ...extensions.map((ext) => path.join(base, `index${ext}`)),
    ]) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // next
      }
    }
    return null;
  };
  while (queue.length && seen.size < limit) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const m of sourceOf(current).matchAll(IMPORT_SPEC_RE)) {
      const spec = m[1];
      if (spec === pkg || spec.startsWith(`${pkg}/`)) return true;
      if (spec.startsWith(".")) {
        const next = resolveLocal(current, spec);
        if (next && !next.includes(`${path.sep}node_modules${path.sep}`))
          queue.push(next);
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// The support object both bundlers use

function cacheRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.DESIGN_KIT_CACHE_DIR)
    return path.resolve(process.env.DESIGN_KIT_CACHE_DIR);
  if (process.platform === "win32" && process.env.LOCALAPPDATA)
    return path.join(process.env.LOCALAPPDATA, "codepress-design-kit");
  if (process.platform === "darwin")
    return path.join(os.homedir(), "Library", "Caches", "codepress-design-kit");
  return path.join(
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"),
    "codepress-design-kit",
  );
}

function versionAt(pkgDir) {
  return readJson(path.join(pkgDir, "package.json"))?.version ?? null;
}

/** The short reason an npm install failed: its error code or first error line. */
/**
 * `text` with every local path (`/Users/…`, `C:\…`) replaced by `…`; URLs are
 * kept. A reason written into components.json travels with an uploaded kit,
 * so it never names a folder on the machine that captured it.
 */
export function withoutLocalPaths(text) {
  return String(text).replace(
    /(^|[\s'"(=:])(?:[A-Za-z]:[\\/]|\/(?!\/))[^\s'")]*/g,
    "$1…",
  );
}

function npmFailure(result) {
  if (result.error?.code === "ETIMEDOUT")
    return " (npm install timed out after 3 minutes)";
  if (result.error?.code === "ENOENT") return " (npm was not found)";
  const lines = String(result.stderr || result.error?.message || "")
    .split("\n")
    .map((line) => line.replace(/^npm (?:ERR!|error)\s*/, "").trim())
    .filter((line) => line && !/complete log|^A complete|\.log$/i.test(line));
  const code = lines.find((line) => /^code\s+\S+/.test(line));
  const first = code ?? lines[0];
  return first ? ` (npm: ${withoutLocalPaths(first).slice(0, 80)})` : "";
}

/**
 * Why `npm install <packages>` (its spawnSync `result`) failed, and what to do.
 * The text is written into components.json, which travels with an uploaded
 * kit, so it never carries a local path.
 */
export function installFailureMessage(packages, result) {
  const them = packages.length > 1 ? "them" : "it";
  return `could not install ${packages.join(" ")} for the React Native preview build${npmFailure(result)}. Add ${them} to the project's devDependencies, or install ${them} into the kit's cache folder (DESIGN_KIT_CACHE_DIR) yourself.`;
}

function npmInstall(dir, packages, log) {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, "package.json")))
    fs.writeFileSync(
      path.join(dir, "package.json"),
      `${JSON.stringify({ name: "design-kit-cache", private: true }, null, 2)}\n`,
    );
  log(`installing ${packages.join(" ")} into ${dir}`);
  // A cache install on the customer's machine, outside any workspace: npm
  // ships with Node, while pnpm or yarn may not be installed there.
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    npm,
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--no-save",
      "--no-package-lock",
      "--ignore-scripts",
      // Offline or a registry that is down fails in seconds, not minutes.
      "--fetch-retries=1",
      "--fetch-retry-mintimeout=2000",
      "--fetch-retry-maxtimeout=10000",
      "--fetch-timeout=60000",
      ...packages,
    ],
    {
      cwd: dir,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 3 * 60_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(installFailureMessage(packages, result));
  }
}

/**
 * Find react-native-web, and a react-dom at the project's react version, for
 * the preview build: from the project, else the kit's cache folder, where a
 * missing one is installed (`npm install`) on first use.
 */
export function ensureReactNativeWeb({
  searchDirs,
  reactVersion,
  cacheDir = null,
  install = npmInstall,
  log = () => {},
}) {
  const root = cacheRoot(cacheDir);
  const rnwCache = path.join(
    root,
    `react-native-web-${REACT_NATIVE_WEB_VERSION}`,
  );
  let rnwDir =
    findPackageDir("react-native-web", searchDirs) ??
    findPackageDir("react-native-web", [rnwCache]);
  if (!rnwDir) {
    install(rnwCache, [`react-native-web@${REACT_NATIVE_WEB_VERSION}`], log);
    rnwDir = findPackageDir("react-native-web", [rnwCache]);
    if (!rnwDir)
      throw new Error(
        "react-native-web was not found in the kit's cache folder after installing it",
      );
  }

  const kitDir = path.dirname(fileURLToPath(import.meta.url));
  const matches = (dir) =>
    dir && (!reactVersion || versionAt(dir) === reactVersion);
  let reactDomDir = [
    findPackageDir("react-dom", searchDirs),
    reactVersion
      ? findPackageDir("react-dom", [
          path.join(root, `react-dom-${reactVersion}`),
        ])
      : null,
    findPackageDir("react-dom", [kitDir]),
  ].find(matches);
  if (!reactDomDir) {
    if (!reactVersion)
      throw new Error(
        "react-dom was not found for the React Native preview build; add react-dom at the project's react version to its devDependencies",
      );
    const domCache = path.join(root, `react-dom-${reactVersion}`);
    install(domCache, [`react-dom@${reactVersion}`], log);
    reactDomDir = findPackageDir("react-dom", [domCache]);
    if (!reactDomDir)
      throw new Error(
        "react-dom was not found in the kit's cache folder after installing it",
      );
  }

  const rnwPkg = readJson(path.join(rnwDir, "package.json")) ?? {};
  const rnwEntry = path.join(
    rnwDir,
    rnwPkg.module || rnwPkg.main || "index.js",
  );
  return { rnwDir, rnwEntry, reactDomDir };
}

/**
 * An esbuild for the preview build of a React Native project that has no
 * bundler of its own: the kit's cache folder, where it is installed
 * (`npm install`, which fetches the binary for this machine) on first use.
 * Returns the path of its JS API.
 */
export function ensureEsbuild({
  cacheDir = null,
  install = npmInstall,
  log = () => {},
}) {
  const dir = path.join(cacheRoot(cacheDir), `esbuild-${ESBUILD_VERSION}`);
  const resolveIn = () => {
    const pkgDir = findPackageDir("esbuild", [dir]);
    if (!pkgDir || versionAt(pkgDir) !== ESBUILD_VERSION) return null;
    try {
      return createRequire(path.join(pkgDir, "package.json")).resolve(
        "esbuild",
      );
    } catch {
      return null;
    }
  };
  const found = resolveIn();
  if (found) return found;
  log("no Vite or esbuild in the project: using the kit's esbuild");
  const action = `add esbuild@${ESBUILD_VERSION} (or vite) to the project's devDependencies`;
  try {
    install(dir, [`esbuild@${ESBUILD_VERSION}`], log);
  } catch (err) {
    throw new Error(
      `no Vite or esbuild to build the preview: ${action}. Installing esbuild into the kit's cache folder failed: ${String(err?.message ?? err).split("\n")[0]}`,
    );
  }
  const installed = resolveIn();
  if (!installed)
    throw new Error(
      `no Vite or esbuild to build the preview: ${action}. esbuild was not found in the kit's cache folder after installing it.`,
    );
  return installed;
}

function domEntries(reactDomDir) {
  const req = createRequire(path.join(reactDomDir, "package.json"));
  const tryResolve = (spec) => {
    try {
      return req.resolve(spec);
    } catch {
      return null;
    }
  };
  return {
    "react-dom": tryResolve("react-dom"),
    "react-dom/client": tryResolve("react-dom/client"),
  };
}

function sourceOf(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * Everything the preview bundlers need for a React Native project.
 * `searchDirs` are where the project's packages resolve from; `shimDir` is the
 * preview build's shim folder.
 */
export function createReactNativeSupport({
  rootDir,
  searchDirs,
  shimDir,
  reactEntry,
  cacheDir = null,
  install,
  kitReplicasDir = KIT_REPLICAS_DIR,
  reactNativeReplicas = [],
  replicaPlatform = "ios",
  log = () => {},
}) {
  let reactVersion = null;
  if (reactEntry) {
    let dir = path.dirname(reactEntry);
    for (let i = 0; i < 4; i += 1) {
      const pkg = readJson(path.join(dir, "package.json"));
      if (pkg?.name === "react") {
        reactVersion = pkg.version ?? null;
        break;
      }
      dir = path.dirname(dir);
    }
  }
  const { rnwEntry, reactDomDir } = ensureReactNativeWeb({
    searchDirs,
    reactVersion,
    cacheDir,
    install,
    log,
  });
  const dom = domEntries(reactDomDir);
  const rnwExports = moduleExportNames(sourceOf(rnwEntry));
  const runtimePath = path.join(shimDir, "native-stand-in.mjs");
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(runtimePath, standInRuntimeSource(replicaPlatform));

  const nativeCache = new Map();
  const transpilePackages = new Set();
  const virtualModules = new Map();
  const norm = (p) => p.replace(/\\/g, "/");

  const isNative = (pkgDir) => {
    if (!nativeCache.has(pkgDir)) {
      const info = inspectNativePackage(pkgDir);
      nativeCache.set(pkgDir, info.native && !info.web);
    }
    return nativeCache.get(pkgDir);
  };

  const coreReplicas = new Set(reactNativeReplicas);
  const realImports = new Map();
  /** Keys of imports of web-built packages no replica applies to. */
  const plainKeys = new Set();

  /**
   * The replica file for an export of `pkg` (the first of `names` that has
   * one), the project's before the kit's: `{ file, label }`, or null. The
   * kit's `react-native` replicas (Switch, ActivityIndicator) are opt-in,
   * through `components.reactNativeReplicas`.
   */
  const replicaFor = (pkg, names) => {
    for (const [source, base] of [
      ["project", path.join(rootDir, PROJECT_REPLICAS_DIR)],
      ["kit", kitReplicasDir],
    ]) {
      for (const name of names) {
        if (!name) continue;
        if (
          source === "kit" &&
          pkg === "react-native" &&
          !coreReplicas.has(name)
        )
          continue;
        for (const ext of REPLICA_EXTENSIONS) {
          const folder = source === "kit" ? kitReplicaFolder(pkg) : pkg;
          const file = path.join(base, folder, `${name}${ext}`);
          if (fs.existsSync(file))
            return { file, label: `${source}:${pkg}/${name}${ext}` };
        }
      }
    }
    return null;
  };

  /** Generated module source for `pkg` as `importer` takes it. */
  const standInSource = (pkg, specifier, importer) => {
    const used = importedBindings(sourceOf(importer), specifier);
    const runtime = JSON.stringify(norm(runtimePath));
    if (used.required) {
      return {
        loader: "js",
        contents: `const { standInNamespace } = require(${runtime});\nmodule.exports = standInNamespace(${JSON.stringify(pkg)});\n`,
      };
    }
    const lines = [`import { standIn } from ${runtime};`];
    const replicaImport = replicaImporter(pkg, lines);
    for (const name of [...used.names].sort()) {
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      const replica = replicaImport([name]);
      lines.push(
        `export const ${name} = standIn(${JSON.stringify(pkg)}, ${JSON.stringify(name)}, ${replica.module}, undefined, ${replica.label});`,
      );
    }
    if (used.hasDefault) {
      const label = used.defaultLocal ?? "Default";
      const replica = replicaImport(["default", used.defaultLocal]);
      lines.push(
        `export default standIn(${JSON.stringify(pkg)}, "default", ${replica.module}, ${JSON.stringify(label)}, ${replica.label});`,
      );
    }
    return { loader: "js", contents: `${lines.join("\n")}\n` };
  };

  /** Adds a replica's import to `lines`; gives the module's local name and label. */
  function replicaImporter(pkg, lines) {
    let n = 0;
    return (names) => {
      const found = replicaFor(pkg, names);
      if (!found) return { module: "null", label: "undefined" };
      const local = `__replica${n++}`;
      lines.push(
        `import * as ${local} from ${JSON.stringify(norm(found.file))};`,
      );
      return { module: local, label: JSON.stringify(found.label) };
    };
  }

  /**
   * A package with its own web build, as `importer` takes it, when a replica
   * is registered for something it imports: the package itself (through a
   * `design-kit-real:` specifier), with the replicated exports replaced.
   * Null when no replica applies, so the package resolves as before.
   */
  const replicaOverSource = (pkg, specifier, importer) => {
    const used = importedBindings(sourceOf(importer), specifier);
    if (used.required) return null;
    const names = [...used.names]
      .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name))
      .sort()
      .filter((name) => replicaFor(pkg, [name]));
    const defaultReplica = used.hasDefault
      ? replicaFor(pkg, ["default", used.defaultLocal])
      : null;
    if (!names.length && !defaultReplica) return null;
    const realKey = `${REAL_IMPORT_PREFIX}${createHash("sha1")
      .update(`${specifier}\0${importer ?? ""}`)
      .digest("hex")
      .slice(0, 16)}`;
    realImports.set(realKey, { specifier, importer });
    const real = JSON.stringify(realKey);
    const runtime = JSON.stringify(norm(runtimePath));
    const lines = [
      `import { standIn } from ${runtime};`,
      `export * from ${real};`,
      `import * as __real from ${real};`,
    ];
    const replicaImport = replicaImporter(pkg, lines);
    for (const name of names) {
      const replica = replicaImport([name]);
      lines.push(
        `export const ${name} = standIn(${JSON.stringify(pkg)}, ${JSON.stringify(name)}, ${replica.module}, undefined, ${replica.label});`,
      );
    }
    if (used.hasDefault) {
      if (defaultReplica) {
        const label = used.defaultLocal ?? "Default";
        const replica = replicaImport(["default", used.defaultLocal]);
        lines.push(
          `export default standIn(${JSON.stringify(pkg)}, "default", ${replica.module}, ${JSON.stringify(label)}, ${replica.label});`,
        );
      } else {
        lines.push(`export default __real.default;`);
      }
    }
    return { loader: "js", contents: `${lines.join("\n")}\n` };
  };

  /** `react-native` as `importer` takes it: react-native-web, plus stand-ins for what it lacks. */
  const reactNativeSource = (importer) => {
    const used = importedBindings(sourceOf(importer), "react-native");
    const missing = [...used.names].filter(
      (name) => !rnwExports.has(name) && /^[A-Za-z_$][\w$]*$/.test(name),
    );
    // react-native-web exports with a replica (the project's, or the kit's
    // opted-in Switch and ActivityIndicator) draw the native look instead.
    const replaced = [...used.names]
      .filter(
        (name) => rnwExports.has(name) && replicaFor("react-native", [name]),
      )
      .sort();
    if (
      !missing.length &&
      !replaced.length &&
      !used.hasDefault &&
      !used.required
    )
      return null;
    const entry = JSON.stringify(norm(rnwEntry));
    const runtime = JSON.stringify(norm(runtimePath));
    if (used.required) {
      return {
        loader: "js",
        contents: `const { standInNamespace } = require(${runtime});\nconst rnw = require(${entry});\nconst stand = standInNamespace("react-native");\nmodule.exports = new Proxy(rnw, { get: (t, k) => (k in t ? t[k] : stand[k]) });\n`,
      };
    }
    const lines = [
      `export * from ${entry};`,
      `import * as __rnw from ${entry};`,
      `import { standIn } from ${runtime};`,
      ...missing
        .sort()
        .map(
          (name) =>
            `export const ${name} = standIn("react-native", ${JSON.stringify(name)}, null);`,
        ),
    ];
    const replicaImport = replicaImporter("react-native", lines);
    for (const name of replaced) {
      const replica = replicaImport([name]);
      lines.push(
        `export const ${name} = standIn("react-native", ${JSON.stringify(name)}, ${replica.module}, undefined, ${replica.label});`,
      );
    }
    if (used.hasDefault) lines.push("export default __rnw;");
    return { loader: "js", contents: `${lines.join("\n")}\n` };
  };

  const virtual = (key, build) => {
    if (!virtualModules.has(key)) virtualModules.set(key, build());
    return key;
  };

  return {
    rnwEntry,
    reactDom: dom["react-dom"],
    reactDomClient: dom["react-dom/client"],
    reactVersion,
    runtimePath,
    extensions: PLATFORM_EXTENSIONS,
    define: {
      __DEV__: "false",
      global: "globalThis",
      "process.env.NODE_ENV": '"production"',
    },
    /**
     * Resolve a specifier the React Native way. Returns `{ path }` for a real
     * file, `{ virtual }` for a generated module (its key), or null.
     */
    resolve(specifier, importer) {
      if (specifier === "react-dom" && dom["react-dom"])
        return { path: dom["react-dom"] };
      if (specifier === "react-dom/client" && dom["react-dom/client"])
        return { path: dom["react-dom/client"] };
      if (specifier === "react-native") {
        if (!importer || norm(importer) === norm(runtimePath))
          return { path: rnwEntry };
        const key = `react-native::${createHash("sha1").update(importer).digest("hex").slice(0, 12)}`;
        if (!virtualModules.has(key)) {
          const generated = reactNativeSource(importer);
          if (!generated) return { path: rnwEntry };
          virtualModules.set(key, generated);
        }
        return { virtual: key };
      }
      // A Node built-in (`buffer`, `node:fs`) has no browser version unless
      // the project installed one (the `buffer` package): an inert stand-in.
      if (isBuiltin(specifier)) {
        const name = specifier.replace(/^node:/, "");
        const base = name.split("/")[0];
        const polyfill = specifier.startsWith("node:")
          ? null
          : findPackageDir(base, [
              importer ? path.dirname(importer) : null,
              ...searchDirs,
            ]);
        if (polyfill) return null;
        const key = `${specifier}::${createHash("sha1")
          .update(importer ?? "")
          .digest("hex")
          .slice(0, 12)}`;
        return {
          virtual: virtual(key, () => standInSource(name, specifier, importer)),
        };
      }
      const pkg = packageNameOf(specifier);
      if (!pkg || (NEVER_STAND_IN.has(pkg) && pkg !== "react-native"))
        return null;
      if (pkg === "react-native") {
        // Deep imports of react-native internals have no web version.
        const key = `${specifier}::${createHash("sha1")
          .update(importer ?? "")
          .digest("hex")
          .slice(0, 12)}`;
        return {
          virtual: virtual(key, () =>
            standInSource("react-native", specifier, importer),
          ),
        };
      }
      const pkgDir = findPackageDir(pkg, [
        importer ? path.dirname(importer) : null,
        ...searchDirs,
      ]);
      if (!pkgDir || !norm(pkgDir).includes("/node_modules/")) return null;
      const key = `${specifier}::${createHash("sha1")
        .update(importer ?? "")
        .digest("hex")
        .slice(0, 12)}`;
      if (!isNative(pkgDir)) {
        // A package with a web build of its own keeps it, except for the
        // exports a replica is registered for.
        if (!importer || plainKeys.has(key)) return null;
        if (!virtualModules.has(key)) {
          const generated = replicaOverSource(pkg, specifier, importer);
          if (!generated) {
            plainKeys.add(key);
            return null;
          }
          virtualModules.set(key, generated);
        }
        return { virtual: key };
      }
      return {
        virtual: virtual(key, () => standInSource(pkg, specifier, importer)),
      };
    },
    /**
     * For a `design-kit-real:` specifier from a generated module, the package
     * specifier and importer to resolve the usual way (the package's own web
     * build); null for any other specifier.
     */
    realImport(specifier) {
      if (!specifier?.startsWith(REAL_IMPORT_PREFIX)) return null;
      return realImports.get(specifier) ?? null;
    },
    /** The generated module for a `resolve()` virtual key. */
    load(key) {
      return virtualModules.get(key) ?? null;
    },
    /** True when a file under node_modules should be transpiled (JSX or Flow). */
    shouldTranspile(file) {
      if (!TRANSPILE_FILE_RE.test(file)) return false;
      const pkg = packageOfFile(file);
      if (!pkg || pkg === "react-native-web") return false;
      return TRANSPILE_NAME_RE.test(pkg) || transpilePackages.has(pkg);
    },
    /** The source to bundle for a transpiled file, and the loader for it. */
    prepare(code) {
      if (isFlowSource(code))
        return { contents: stripFlow(code), loader: "tsx" };
      return { contents: code, loader: "jsx" };
    },
    /**
     * From a build error, the node_modules package whose file failed, when it
     * is not transpiled yet: it is added, and the build should run again.
     */
    retryWithTranspile(message) {
      const pkg = failingPackageOf(message);
      if (
        !pkg ||
        NEVER_STAND_IN.has(pkg) ||
        TRANSPILE_NAME_RE.test(pkg) ||
        transpilePackages.has(pkg)
      )
        return null;
      transpilePackages.add(pkg);
      return pkg;
    },
  };
}
