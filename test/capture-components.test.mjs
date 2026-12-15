import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import vm from "node:vm";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

import {
  COMPONENTS_SCHEMA_VERSION,
  buildPreviewBundle,
  capComponentsPerApp,
  captureComponents,
  componentAppGroup,
  decodeCpElementsMap,
  discoverSourceComponents,
  inferAppSlug,
  inferGroup,
  isSensitivePropKey,
  nativeStandInRows,
  normalizeComponentFilePath,
  parseComponentExports,
  parseCsfStoryFile,
  planPreviewGroups,
  sanitizeProps,
  scanPreviewBundleForForbidden,
  unifyComponents,
  writeComponentsKit,
} from "../src/capture-components.mjs";
import { loadConfig, validate } from "../src/config.mjs";
import { buildConfig, detectProject } from "../src/init.mjs";
import {
  compose,
  find,
  kitSummaryLine,
  loadKit,
  run,
  standInText,
} from "../src/kit.mjs";
import {
  checkFileFor,
  describeCheck,
  findReplica,
  parseReplicaTarget,
  recordCheck,
  replicaCheckStatus,
  replicaSha,
} from "../src/replica-check.mjs";
import {
  ESBUILD_VERSION,
  createReactNativeSupport,
  fileUsesReactNative,
  importedBindings,
  inspectNativePackage,
  installFailureMessage,
  isFlowSource,
  stripFlow,
} from "../src/react-native-preview.mjs";
import {
  seedReactNativeWebCache,
  writeBrokenDependency,
  writeMapViewReplica,
  writeReactNativeFixture,
  writeWebBuildNativePackage,
} from "./helpers/react-native-fixture.mjs";
import { builtInCases } from "./helpers/replica-cases.mjs";

const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-components-unit-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));

describe("sanitizeProps", () => {
  it("strips functions, DOM nodes, React elements, circular refs, and sensitive keys", () => {
    const circular = { label: "ok" };
    circular.self = circular;

    function handleToggle() {}
    const fakeDomNode = {
      nodeType: 1,
      nodeName: "DIV",
      innerHTML: "<p>hi</p>",
    };
    const fakeReact18El = {
      $$typeof: Symbol.for("react.element"),
      type: "span",
      props: { children: "nested" },
    };
    const fakeReact19El = {
      $$typeof: Symbol.for("react.transitional.element"),
      type: "button",
      props: {},
    };

    const result = sanitizeProps({
      title: "Pro Plan",
      price: 29,
      annual: true,
      empty: null,
      tags: ["popular", "teams"],
      nested: {
        ok: "kept",
        accessToken: "jwt-should-be-dropped",
        secretKey: "shh",
        userPassword: "pw",
        Authorization: "Bearer xyz",
        sessionCookie: "sid=123",
        apiKey: "sk-live-123",
        api_key: "sk-live-456",
      },
      // Top-level sensitive keys
      token: "tok-1",
      secret: "sec-1",
      password: "pw-1",
      authorization: "Bearer abc",
      cookie: "a=b",
      apiKey: "key-1",
      // Functions -> __cpFn markers
      onToggle: handleToggle,
      onClose: () => {},
      // Non-serializable values -> dropped
      domRef: fakeDomNode,
      icon: fakeReact18El,
      badge: fakeReact19El,
      children: [fakeReact18El, fakeReact19El],
      textChildren: "Save changes",
      cycle: circular,
      badNum: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      undef: undefined,
      sym: Symbol("x"),
      map: new Map([["a", 1]]),
      // Internal React keys -> dropped
      key: "item-1",
      ref: { current: fakeDomNode },
      date: new Date("2026-01-01T12:00:00.000Z"),
    });

    assert.deepEqual(result, {
      annual: true,
      cycle: { label: "ok" },
      date: "2026-01-01T12:00:00.000Z",
      empty: null,
      nested: { ok: "kept" },
      onClose: { __cpFn: "onClose" },
      onToggle: { __cpFn: "handleToggle" },
      price: 29,
      tags: ["popular", "teams"],
      textChildren: "Save changes",
      title: "Pro Plan",
    });

    const serialized = JSON.stringify(result);
    for (const leaked of [
      "tok-1",
      "sec-1",
      "pw-1",
      "Bearer",
      "sid=123",
      "sk-live",
      "jwt-should-be-dropped",
      "key-1",
    ]) {
      assert.equal(serialized.includes(leaked), false, `leaked ${leaked}`);
    }
    assert.equal(isSensitivePropKey("csrf_token"), true);
    assert.equal(isSensitivePropKey("X-Api-Key"), true);
    assert.equal(isSensitivePropKey("label"), false);
  });

  it("enforces nesting depth cap (default 6) and serialized byte size cap (default 32 KiB)", () => {
    // Build depth 10 nested object: d1 -> d2 -> ... -> d10
    let deep = { leaf: "too-deep" };
    for (let i = 9; i >= 1; i -= 1) {
      deep = { [`d${i}`]: deep, [`ok${i}`]: i };
    }
    const sanitizedDeep = sanitizeProps({ root: deep }, { maxDepth: 6 });
    // depth 0: props, depth 1: root, depth 2: d1, depth 3: d2, depth 4: d3,
    // depth 5: d4 (keeps primitive ok5 at depth 6, drops d5 object at depth 6)
    assert.equal(sanitizedDeep.root.d1.d2.d3.d4.ok5, 5);
    assert.equal("d5" in sanitizedDeep.root.d1.d2.d3.d4, false);

    // Byte size cap: 32 KiB default
    const huge = {
      smallLabel: "Keep me",
      bigA: "a".repeat(20 * 1024),
      bigB: "b".repeat(20 * 1024),
      bigC: "c".repeat(20 * 1024),
    };
    const cappedDefault = sanitizeProps(huge);
    const defaultBytes = Buffer.byteLength(
      JSON.stringify(cappedDefault),
      "utf8",
    );
    assert.ok(
      defaultBytes <= 32 * 1024,
      `expected <= 32768 bytes, got ${defaultBytes}`,
    );
    assert.equal(cappedDefault.smallLabel, "Keep me");

    // Tighter explicit cap
    const cappedTight = sanitizeProps(
      { a: "ok", b: "x".repeat(400), c: "y".repeat(400) },
      { maxBytes: 256 },
    );
    assert.ok(Buffer.byteLength(JSON.stringify(cappedTight), "utf8") <= 256);
    assert.equal(cappedTight.a, "ok");
  });
});

describe("path normalization, data-cp decoding, and source/CSF3 discovery", () => {
  it("normalizes Vite, file URL, and absolute paths relative to repo root and drops node_modules", () => {
    const root = "/workspace/my-app";
    assert.equal(
      normalizeComponentFilePath(
        "/workspace/my-app/src/components/Card.tsx",
        root,
      ),
      "src/components/Card.tsx",
    );
    assert.equal(
      normalizeComponentFilePath(
        "http://127.0.0.1:5173/src/components/Card.tsx?t=123",
        root,
      ),
      "src/components/Card.tsx",
    );
    assert.equal(
      normalizeComponentFilePath(
        "/@fs/workspace/my-app/packages/ui/src/Button.tsx",
        root,
      ),
      "packages/ui/src/Button.tsx",
    );
    assert.equal(
      normalizeComponentFilePath(
        "/workspace/my-app/node_modules/react/index.js",
        root,
      ),
      "",
    );
    assert.equal(
      inferAppSlug("apps/billing/src/components/Toggle.tsx"),
      "billing",
    );
    assert.equal(inferAppSlug("apps/backend/views.py"), undefined);
    assert.equal(inferGroup({ file: "packages/ui/src/Button.tsx" }), "ui");
    assert.equal(
      inferGroup({ file: "src/components/billing/Plan.tsx" }),
      "billing",
    );
  });

  it("decodes v3, v4, and v5 _codepress/elements.json maps", () => {
    const v3 = decodeCpElementsMap({
      abc12345: { file: "src/components/Card.tsx", component: "Card" },
    });
    assert.deepEqual(v3, {
      abc12345: { file: "src/components/Card.tsx", component: "Card" },
    });

    const v4 = decodeCpElementsMap({
      version: 4,
      files: {
        "src/components/Toggle.tsx": {
          components: ["PricingToggle"],
          elements: { el1: { at: [10, 4, 12, 10], in: 0 } },
        },
      },
    });
    assert.deepEqual(v4, {
      el1: { file: "src/components/Toggle.tsx", component: "PricingToggle" },
    });

    const expectedId = createHash("sha1")
      .update("src/components/Banner.tsx:8:2")
      .digest("hex")
      .slice(0, 8);
    const v5 = decodeCpElementsMap({
      version: 5,
      strings: ["Banner"],
      files: {
        "src/components/Banner.tsx": {
          elements: [[8, 2, 1, 10, 0, 0]],
        },
      },
    });
    assert.deepEqual(v5, {
      [expectedId]: { file: "src/components/Banner.tsx", component: "Banner" },
    });
  });

  it("discovers component exports and CSF 3 stories without Storybook installed", () => {
    const repo = join(scratch, "discovery-repo");
    mkdirSync(join(repo, "src/components"), { recursive: true });
    writeFileSync(
      join(repo, "src/components/PricingToggle.tsx"),
      `export const DEFAULT_PLAN = "monthly";
export type PricingProps = { defaultAnnual?: boolean };
export function PricingToggle({ defaultAnnual = false }: PricingProps) {
  return <button>{defaultAnnual ? "Annual" : "Monthly"}</button>;
}
export const PricingBadge = () => <span>Save 20%</span>;
`,
    );
    writeFileSync(
      join(repo, "src/components/PricingToggle.stories.tsx"),
      `import { PricingToggle } from "./PricingToggle";
const meta = {
  title: "Billing/PricingToggle",
  component: PricingToggle,
  args: { defaultAnnual: false },
};
export default meta;
export const Default = {};
export const Annual = { args: { defaultAnnual: true } };
`,
    );
    writeFileSync(
      join(repo, "src/components/PricingToggle.test.tsx"),
      `export function IgnoredTestHelper() { return null; }\n`,
    );

    const exports = parseComponentExports(
      `export default function HeroCard() { return <div />; }\nexport const MAX_WIDTH = 1200;\n`,
      "src/components/HeroCard.tsx",
    );
    assert.deepEqual(exports, [{ name: "HeroCard", export: "default" }]);

    const story = parseCsfStoryFile(
      `import { PricingToggle } from "./PricingToggle";
export default { title: "Billing/PricingToggle", component: PricingToggle };
export const Default = {};
export const Annual = { args: { defaultAnnual: true } };`,
      "src/components/PricingToggle.stories.tsx",
      repo,
    );
    assert.equal(story.name, "PricingToggle");
    assert.equal(story.componentFile, "src/components/PricingToggle.tsx");
    assert.deepEqual(
      story.variants.map((v) => v.story_export),
      ["Default", "Annual"],
    );

    const { components, stories } = discoverSourceComponents(repo);
    assert.deepEqual(
      components.map((c) => [c.name, c.file, c.export]),
      [
        ["PricingToggle", "src/components/PricingToggle.tsx", "PricingToggle"],
        ["PricingBadge", "src/components/PricingToggle.tsx", "PricingBadge"],
      ],
    );
    assert.equal(stories.length, 1);

    const unified = unifyComponents({
      sourceComponents: components,
      csfStories: stories,
      routeComponents: [
        {
          name: "PricingToggle",
          file: "src/components/PricingToggle.tsx",
          props: { defaultAnnual: false },
          static_html: "html/component--pricing-toggle@1280.html",
          routes: ["home"],
          widths: [1280],
        },
      ],
      storyRows: [
        {
          id: "story:ui-button--primary@1280",
          title: "UI/Button",
          name: "Primary",
          component: "Button",
          source_file: "packages/ui/src/Button.stories.tsx",
          file: "html/story--ui-button--primary@1280.html",
          width: 1280,
        },
      ],
    });
    const toggle = unified.find((c) => c.name === "PricingToggle");
    assert.equal(toggle.id, "component:pricing-toggle");
    assert.equal(toggle.group, "Billing");
    assert.deepEqual(toggle.props, { defaultAnnual: false });
    assert.equal(
      toggle.static_html,
      "html/component--pricing-toggle@1280.html",
    );
    assert.ok(toggle.variants.some((v) => v.story_export === "Annual"));

    const button = unified.find((c) => c.name === "Button");
    assert.equal(button.id, "component:button");
    assert.equal(
      button.static_html,
      "html/story--ui-button--primary@1280.html",
    );
  });
});

describe("config schema, init scaffolding, and kit.mjs component:* support", () => {
  it("validates and resolves the optional components section in design-kit.config.json", () => {
    const file = join(scratch, "components-config.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        out: "kit",
        components: {
          include: ["src/components/**/*.{tsx,jsx}"],
          interactive: true,
          propsMaxDepth: 5,
          propsMaxBytes: 16384,
        },
      }),
    );
    const loaded = loadConfig(file);
    assert.equal(loaded.components.enabled, true);
    assert.equal(loaded.components.extractFromPages, true);
    assert.equal(loaded.components.interactive, true);
    assert.equal(loaded.components.propsMaxDepth, 5);
    assert.equal(loaded.components.propsMaxBytes, 16384);

    assert.deepEqual(
      validate({
        version: 1,
        components: { interactive: "yes", bogus: 1 },
      }),
      [
        "components.interactive: must be a boolean, not a string",
        "components.bogus: unknown key",
      ],
    );
  });

  it("scaffolds components config in design-kit init when a React project has src/components", () => {
    const repo = join(scratch, "init-react-repo");
    mkdirSync(join(repo, "src/components"), { recursive: true });
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({
        name: "demo-app",
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        devDependencies: { vite: "^6.0.0" },
        scripts: { dev: "vite" },
      }),
    );
    const found = detectProject(repo);
    assert.deepEqual(found.components, {
      include: ["src/components/**/*.{tsx,jsx}"],
    });
    const cfg = buildConfig(found);
    assert.deepEqual(cfg.components, {
      include: ["src/components/**/*.{tsx,jsx}"],
      interactive: true,
    });
    assert.deepEqual(validate(cfg), []);
  });

  it("supports component:* rows in kit.mjs find, show, compose, and info", () => {
    const kitDir = join(scratch, "component-kit");
    mkdirSync(join(kitDir, "html"), { recursive: true });
    mkdirSync(join(kitDir, "css"), { recursive: true });
    writeFileSync(
      join(kitDir, "css/routes.css"),
      ".pricing-toggle { padding: 8px; }\n",
    );
    writeFileSync(
      join(kitDir, "routes.json"),
      JSON.stringify([
        {
          id: "route:home@1280",
          kind: "route",
          title: "Home (1280)",
          file: "html/route--home@1280.html",
          width: 1280,
          height: 800,
          bytes: 40,
          slots: ["main"],
          path: "/",
        },
      ]),
    );
    writeFileSync(
      join(kitDir, "html/route--home@1280.html"),
      '<main data-kit-slot="main"><h1>Home</h1></main>',
    );

    const htmlFiles = new Map([
      [
        "html/component--pricing-toggle@1280.html",
        '<div class="pricing-toggle"><button>Monthly</button></div>',
      ],
    ]);
    writeComponentsKit(kitDir, {
      components: [
        {
          id: "component:pricing-toggle",
          name: "PricingToggle",
          file: "src/components/PricingToggle.tsx",
          export: "PricingToggle",
          group: "Components",
          props: { defaultAnnual: false },
          variants: [
            {
              name: "default",
              label: "Default",
              width: 1280,
              static_html: "html/component--pricing-toggle@1280.html",
            },
          ],
          interactive: true,
          static_html: "html/component--pricing-toggle@1280.html",
          preview_entry: "preview/index.html?id=component:pricing-toggle",
          css: "css/routes.css",
        },
      ],
      htmlFiles,
      configDir: scratch,
      hasPreviewBundle: true,
    });

    const kit = loadKit(kitDir);
    assert.equal(kit.components.length, 1);
    assert.equal(kit.manifest.kit_version, COMPONENTS_SCHEMA_VERSION);
    assert.ok(kit.byId.has("component:pricing-toggle"));
    assert.match(kitSummaryLine(kit), /stories 0 · routes 1 · components 1 ·/);

    const found = find(kit, "PricingToggle");
    assert.equal(found[0].id, "component:pricing-toggle");

    const lines = [];
    assert.equal(
      run(["--kit", kitDir, "show", "component:pricing-toggle"], {
        out: (t) => lines.push(t),
        err: (t) => assert.fail(t),
      }),
      0,
    );
    assert.match(lines.join("\n"), /interactive: true/);
    assert.match(lines.join("\n"), /Monthly/);

    const composed = compose(kit, {
      frame: "route:home@1280",
      slots: [
        {
          name: "main",
          content: '<kit-snippet id="component:pricing-toggle" />',
        },
      ],
    });
    assert.match(composed, /data-kit-snippet="component:pricing-toggle"/);
    assert.match(composed, /pricing-toggle/);
  });

  it("scans emitted preview/ assets for forbidStrings, removes preview/ on hit, and isolates bundler failures", async () => {
    const repo = join(scratch, "bundler-guard-repo");
    mkdirSync(join(repo, "src/components"), { recursive: true });
    writeFileSync(
      join(repo, "src/components/GoodCard.tsx"),
      `export function GoodCard() { return <div>Good</div>; }\n`,
    );
    writeFileSync(
      join(repo, "src/components/BrokenCard.tsx"),
      `import "nonexistent-server-only-pkg";\nexport function BrokenCard() { return <div>Broken</div>; }\n`,
    );

    const out = join(scratch, "bundler-guard-kit");
    const components = [
      {
        id: "component:good-card",
        name: "GoodCard",
        file: "src/components/GoodCard.tsx",
        export: "GoodCard",
        variants: [],
      },
      {
        id: "component:broken-card",
        name: "BrokenCard",
        file: "src/components/BrokenCard.tsx",
        export: "BrokenCard",
        variants: [],
      },
    ];

    // 1. Vite fails -> falls back to esbuild -> culprit isolation removes BrokenCard -> succeeds for GoodCard!
    const calls = [];
    const buildRes = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out,
      components,
      bundlers: {
        vite: "/fake/vite.js",
        esbuild: "/fake/esbuild.js",
        async runVite() {
          calls.push("vite");
          throw new Error("vite plugin incompatibility");
        },
        async runEsbuild({ active, previewDir }) {
          calls.push(`esbuild:${active.map((c) => c.name).join(",")}`);
          if (active.some((c) => c.name === "BrokenCard")) {
            throw new Error(
              'Could not resolve "nonexistent-server-only-pkg" in src/components/BrokenCard.tsx',
            );
          }
          mkdirSync(join(previewDir, "assets"), { recursive: true });
          writeFileSync(join(previewDir, "index.html"), "<html></html>");
          writeFileSync(
            join(previewDir, "assets/preview.js"),
            'console.log("clean");',
          );
          return { bundler: "esbuild" };
        },
      },
    });
    assert.equal(buildRes.built, true);
    assert.equal(buildRes.bundler, "esbuild");
    assert.deepEqual(buildRes.bundledIds, ["component:good-card"]);
    assert.match(
      buildRes.buildFailed.get("component:broken-card") ?? "",
      /bundle error:/,
    );
    // The bundler that named the culprit retries without it.
    assert.deepEqual(calls, [
      "vite",
      "esbuild:BrokenCard,GoodCard",
      "esbuild:GoodCard",
    ]);

    // 2. Preview bundle forbidStrings leak guard: removes preview/ and throws when a secret appears.
    const leakDir = join(scratch, "preview-leak-kit");
    mkdirSync(join(leakDir, "preview/assets"), { recursive: true });
    writeFileSync(
      join(leakDir, "preview/assets/bundle.js"),
      'const key = "TOP_SECRET_FIXTURE_TOKEN";\n',
    );
    const hit = scanPreviewBundleForForbidden(join(leakDir, "preview"), [
      "TOP_SECRET_FIXTURE_TOKEN",
    ]);
    assert.deepEqual(hit, {
      file: "assets/bundle.js",
      needle: "TOP_SECRET_FIXTURE_TOKEN",
    });

    const leakRepo = join(scratch, "preview-leak-repo");
    mkdirSync(join(leakRepo, "src/components"), { recursive: true });
    writeFileSync(
      join(leakRepo, "src/components/LeakCard.tsx"),
      `export function LeakCard() { return <div>TOP_SECRET_FIXTURE_TOKEN</div>; }\n`,
    );
    const leakOut = join(scratch, "preview-leak-out");
    await assert.rejects(
      () =>
        captureComponents(
          {
            configDir: leakRepo,
            out: leakOut,
            pages: { forbidStrings: ["TOP_SECRET_FIXTURE_TOKEN"] },
            components: {
              include: ["src/components/**/*.{tsx,jsx}"],
              interactive: true,
            },
          },
          {
            interactive: true,
            bundlers: {
              vite: null,
              esbuild: "/fake/esbuild.js",
              async runEsbuild({ previewDir }) {
                mkdirSync(join(previewDir, "assets"), { recursive: true });
                writeFileSync(join(previewDir, "index.html"), "<html></html>");
                writeFileSync(
                  join(previewDir, "assets/preview.js"),
                  'export const x = "TOP_SECRET_FIXTURE_TOKEN";',
                );
                return { bundler: "esbuild" };
              },
            },
          },
        ),
      /carries a forbidStrings value; removed preview\//,
    );
    assert.equal(existsSync(join(leakOut, "preview")), false);
  });
});

// ---------------------------------------------------------------------------
// Shared App repositories: per-App caps and per-App preview bundles (#31032)

/** A shared App repository: three Apps plus packages/ui, built once. */
function writeMultiAppTemplate(root) {
  const put = (rel, text) => {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, text);
  };
  // alpha: its components need alpha's own `@/` alias, also inside a glob.
  put("apps/alpha/package.json", '{"name":"alpha"}\n');
  put(
    "apps/alpha/vite.config.ts",
    'export default { resolve: { alias: { "@": "./src" } } };\n',
  );
  put("apps/alpha/src/lib/format.ts", "export const fmt = (v) => String(v);\n");
  put("apps/alpha/src/data/plans.json", '{"pro":1}\n');
  put(
    "apps/alpha/src/components/Card.tsx",
    `import { fmt } from "@/lib/format";
const data = import.meta.glob("@/data/*.json", { eager: true });
export function Card() { return <div>{fmt(Object.keys(data).length)}</div>; }
`,
  );
  put(
    "apps/alpha/src/components/PlanBadge.tsx",
    `import { fmt } from "@/lib/format";\nexport function PlanBadge() { return <b>{fmt(1)}</b>; }\n`,
  );
  // beta: one file whose `?raw` import does not exist anywhere.
  put("apps/beta/package.json", '{"name":"beta"}\n');
  put(
    "apps/beta/src/components/Proof.tsx",
    `import doc from "./missing.html?raw";
export function ProofFrame() { return <div dangerouslySetInnerHTML={{ __html: doc }} />; }
export function ProofList() { return <ul>{doc.length}</ul>; }
`,
  );
  // gamma: clean, and exports the same name as alpha.
  put("apps/gamma/package.json", '{"name":"gamma"}\n');
  put(
    "apps/gamma/src/components/Card.tsx",
    `export function Card() { return <div>gamma</div>; }\n`,
  );
  put(
    "apps/gamma/src/components/Hero.tsx",
    `export function Hero() { return <h1>Hello</h1>; }\n`,
  );
  put("packages/ui/package.json", '{"name":"@acme/ui"}\n');
  put(
    "packages/ui/src/Button.tsx",
    `export function Button() { return <button>Go</button>; }\n`,
  );
}

const multiAppTemplate = join(scratch, "multi-app-template");
writeMultiAppTemplate(multiAppTemplate);
let multiAppCopies = 0;
function multiAppRepo() {
  multiAppCopies += 1;
  const repo = join(scratch, `multi-app-${multiAppCopies}`);
  cpSync(multiAppTemplate, repo, { recursive: true });
  return repo;
}

/**
 * Injected bundlers that resolve the way Vite and esbuild do for this
 * fixture: `@/` inside `import.meta.glob` needs the App's own Vite config, and
 * a `?raw` import of a missing file fails in every bundler, naming its file.
 */
function fixtureBundlers({ calls, extraBundleText = () => "" } = {}) {
  const build = (kind, ctx) => {
    calls?.push(`${ctx.group || "shared"}:${kind}`);
    for (const comp of ctx.active) {
      const source = readFileSync(join(ctx.rootDir, comp.file), "utf8");
      const raw = /from "(\.[^"]+)\?raw"/.exec(source);
      if (raw && !existsSync(join(ctx.rootDir, comp.file, "..", raw[1]))) {
        throw new Error(
          `Could not load ${raw[1]}?raw (imported by ${comp.file}): ENOENT`,
        );
      }
      if (source.includes('import.meta.glob("@/') && kind !== "app-vite") {
        throw new Error(
          `Invalid glob: "@/data/*.json" (resolved: "@/data/*.json"). It must start with '/' or './'`,
        );
      }
    }
    mkdirSync(join(ctx.previewDir, "assets"), { recursive: true });
    writeFileSync(
      join(ctx.previewDir, "index.html"),
      `<!doctype html><script type="module" src="./assets/preview.js"></script>\n`,
    );
    writeFileSync(
      join(ctx.previewDir, "assets/preview.js"),
      `export const ids = ${JSON.stringify(ctx.active.map((c) => c.id))};\n${extraBundleText(ctx)}`,
    );
    return { bundler: kind === "esbuild" ? "esbuild" : "vite" };
  };
  return {
    vite: "/fake/vite.js",
    esbuild: "/fake/esbuild.js",
    async runVite(ctx) {
      return build(ctx.viteConfigFile ? "app-vite" : "vite", ctx);
    },
    async runEsbuild(ctx) {
      return build("esbuild", ctx);
    },
  };
}

/**
 * A Playwright stand-in: each `goto` really loads the page from the preview
 * server (a wrong `preview_entry` is a 404), then reports the component ready.
 */
function fakePlaywright() {
  const newPage = () => {
    let current = null;
    return {
      on() {},
      off() {},
      setDefaultTimeout() {},
      async goto(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`goto ${url}: ${res.status}`);
        current = new URL(url).searchParams.get("id");
      },
      async waitForFunction() {},
      async evaluate(_fn, captureStatic) {
        const status = { state: "ready", id: current };
        if (!captureStatic) return { status };
        return {
          status,
          html: `<div class="cp-card">${current}</div>`,
          sheets: [{ href: null, media: "", rules: [".cp-card{color:red}"] }],
        };
      },
      async close() {},
    };
  };
  return {
    chromium: {
      async launch() {
        return {
          async newContext() {
            return {
              async route() {},
              async newPage() {
                return newPage();
              },
              async close() {},
            };
          },
          async close() {},
        };
      },
    },
  };
}

/** Run the root router's inline script for `search` at `pathname`. */
function runRouter(html, pathname, search) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const replaced = [];
  const el = { setAttribute() {}, textContent: "" };
  const window = {
    location: { pathname, search, hash: "", replace: (u) => replaced.push(u) },
  };
  vm.runInNewContext(script, {
    window,
    document: { getElementById: () => el },
    URLSearchParams,
  });
  return { replaced, status: window.__CP_PREVIEW_STATUS__ ?? null };
}

function multiAppConfig(repo, out, extra = {}) {
  return {
    configDir: repo,
    out,
    components: {
      include: [
        "apps/*/src/components/**/*.{tsx,jsx}",
        "packages/ui/src/**/*.{tsx,jsx}",
      ],
      ...extra,
    },
  };
}

function readComponents(out) {
  const doc = JSON.parse(readFileSync(join(out, "components.json"), "utf8"));
  return new Map(doc.components.map((c) => [c.id, c]));
}

describe("shared App repositories", () => {
  it("caps per App and shares the overall ceiling round-robin, so every App keeps components", async () => {
    // Pure: the first App alphabetically has more than the whole ceiling.
    const comps = [
      ...["a1", "a2", "a3", "a4", "a5", "a6"].map((n) => ({
        id: `component:aaa--${n}`,
        app_slug: "aaa",
      })),
      { id: "component:bbb--b1", app_slug: "bbb" },
      { id: "component:bbb--b2", app_slug: "bbb" },
      { id: "component:ccc--c1", file: "apps/ccc/src/components/C1.tsx" },
      { id: "component:ui-button", file: "packages/ui/src/Button.tsx" },
    ];
    const ceiling = capComponentsPerApp(comps, { maxPerApp: 150, maxTotal: 5 });
    assert.deepEqual(
      ceiling.components.map((c) => c.id),
      [
        "component:aaa--a1",
        "component:aaa--a2",
        "component:bbb--b1",
        "component:ccc--c1",
        "component:ui-button",
      ],
    );
    assert.deepEqual(ceiling.capped, [
      { group: "aaa", kept: 2, total: 6 },
      { group: "bbb", kept: 1, total: 2 },
    ]);
    const perApp = capComponentsPerApp(comps, { maxPerApp: 3, maxTotal: 5000 });
    assert.equal(perApp.components.length, 3 + 2 + 1 + 1);
    assert.deepEqual(perApp.capped, [{ group: "aaa", kept: 3, total: 6 }]);
    assert.equal(componentAppGroup({ file: "packages/ui/src/Button.tsx" }), "");

    // Through the command: a ceiling of 4 leaves alpha, beta, gamma and the
    // shared packages/ui one component each.
    const repo = multiAppRepo();
    const logs = [];
    const capped = await captureComponents(
      multiAppConfig(repo, join(repo, "kit-capped")),
      { maxComponents: 4, log: (m) => logs.push(m) },
    );
    assert.equal(capped.total, 4);
    const apps = [...readComponents(join(repo, "kit-capped")).values()].map(
      (c) => componentAppGroup(c),
    );
    assert.deepEqual(apps.sort(), ["", "alpha", "beta", "gamma"]);
    assert.ok(logs.some((m) => /capped App alpha: kept 1 of 2/.test(m)));

    // Defaults keep every component (each App is under 150).
    const all = await captureComponents(
      multiAppConfig(repo, join(repo, "kit-all")),
      { log: () => {} },
    );
    assert.equal(all.total, 7);
    const ids = [...readComponents(join(repo, "kit-all")).keys()];
    assert.ok(ids.includes("component:alpha--card"));
    assert.ok(ids.includes("component:gamma--card"));
  });

  it("builds one preview per App, so one App's broken import costs only that App", async () => {
    const repo = multiAppRepo();
    const out = join(repo, "kit");
    const calls = [];
    const result = await captureComponents(multiAppConfig(repo, out), {
      interactive: true,
      log: () => {},
      bundlers: fixtureBundlers({ calls }),
      playwright: fakePlaywright(),
    });
    const comps = readComponents(out);

    // alpha resolves `@/` (also in its glob) with its own Vite config.
    for (const id of ["component:alpha--card", "component:alpha--plan-badge"]) {
      const comp = comps.get(id);
      assert.equal(comp.interactive, true, id);
      assert.equal(comp.preview_entry, `apps/alpha/index.html?id=${id}`);
    }
    // beta's missing `?raw` import fails every bundler: beta only.
    for (const id of [
      "component:beta--proof-frame",
      "component:beta--proof-list",
    ]) {
      const comp = comps.get(id);
      assert.equal(comp.interactive, false, id);
      assert.match(comp.interactive_reason, /missing\.html\?raw/);
      assert.equal(comp.preview_entry, undefined);
    }
    // gamma is clean: interactive with its own static HTML, and its Card
    // keeps an id apart from alpha's.
    for (const id of ["component:gamma--card", "component:gamma--hero"]) {
      const comp = comps.get(id);
      assert.equal(comp.interactive, true, id);
      assert.equal(comp.preview_entry, `apps/gamma/index.html?id=${id}`);
      assert.ok(existsSync(join(out, comp.static_html)), comp.static_html);
    }
    assert.equal(
      comps.get("component:button").preview_entry,
      "shared/index.html?id=component:button",
    );

    // Each preview_entry names a file in preview/, the root the backend
    // serves; the root page routes `?id=` for a missing entry.
    for (const comp of comps.values()) {
      if (!comp.preview_entry) continue;
      const file = comp.preview_entry.split("?")[0];
      assert.ok(existsSync(join(out, "preview", file)), file);
    }
    const router = readFileSync(join(out, "preview/index.html"), "utf8");
    assert.match(router, /"component:gamma--hero":"apps\/gamma"/);
    // The router sends a known id to its App's page, also under a gateway
    // prefix it was served for as a fallback, and never follows an inherited
    // key such as `constructor` (that redirected forever).
    assert.deepEqual(
      runRouter(router, "/v1/tok/preview/index.html", "?id=gamma--hero")
        .replaced,
      ["/v1/tok/apps/gamma/index.html?id=gamma--hero"],
    );
    for (const id of [
      "constructor",
      "__proto__",
      "toString",
      "component:nope",
    ]) {
      const run = runRouter(router, "/index.html", `?id=${id}`);
      assert.deepEqual(run.replaced, [], id);
      assert.equal(run.status?.state, "error", id);
    }
    assert.doesNotMatch(router, /beta/);
    assert.equal(existsSync(join(out, "preview/apps/beta")), false);

    // alpha used its config; gamma, with none, the shared Vite build; beta
    // dropped one culprit, then fell through to esbuild and gave up.
    assert.ok(calls.includes("alpha:app-vite"));
    assert.ok(!calls.includes("alpha:vite"));
    assert.ok(calls.includes("gamma:vite"));
    assert.ok(calls.includes("beta:esbuild"));
    assert.equal(result.interactive, 5);
    assert.equal(result.staticOnly, 2);
  });

  it("refuses the kit when one App's bundle carries a forbidStrings value", async () => {
    const repo = multiAppRepo();
    const out = join(repo, "kit-leak");
    await assert.rejects(
      () =>
        captureComponents(
          {
            ...multiAppConfig(repo, out),
            pages: { forbidStrings: ["GAMMA_ONLY_SECRET"] },
          },
          {
            interactive: true,
            log: () => {},
            bundlers: fixtureBundlers({
              extraBundleText: (ctx) =>
                ctx.group === "gamma" ? 'const k = "GAMMA_ONLY_SECRET";\n' : "",
            }),
            playwright: fakePlaywright(),
          },
        ),
      /preview\/apps\/gamma\/assets\/preview\.js carries a forbidStrings value/,
    );
    assert.equal(existsSync(join(out, "preview")), false);
    assert.equal(existsSync(join(out, "components.json")), false);
  });

  it("leaves out the largest App bundles when preview/ would pass its size budget", async () => {
    const repo = multiAppRepo();
    const out = join(repo, "kit-budget");
    const logs = [];
    await captureComponents(multiAppConfig(repo, out), {
      interactive: true,
      maxPreviewBytes: 64 * 1024,
      log: (m) => logs.push(m),
      bundlers: fixtureBundlers({
        extraBundleText: (ctx) =>
          ctx.group === "gamma" ? `// ${"x".repeat(96 * 1024)}\n` : "",
      }),
      playwright: fakePlaywright(),
    });
    const comps = readComponents(out);
    const hero = comps.get("component:gamma--hero");
    assert.equal(hero.interactive, false);
    assert.match(hero.interactive_reason, /App gamma left out: .* budget/);
    assert.equal(existsSync(join(out, "preview/apps/gamma")), false);
    assert.equal(comps.get("component:alpha--card").interactive, true);
    assert.doesNotMatch(
      readFileSync(join(out, "preview/index.html"), "utf8"),
      /gamma/,
    );
    assert.ok(logs.some((m) => /App gamma left out/.test(m)));
  });

  it("plans one root bundle for a single-App repository and none for an App without files", () => {
    const repo = multiAppRepo();
    const single = planPreviewGroups(
      [
        {
          id: "component:alpha--card",
          app_slug: "alpha",
          file: "apps/alpha/src/components/Card.tsx",
        },
      ],
      repo,
    );
    assert.deepEqual(
      single.map((g) => [g.key, g.dir]),
      [["alpha", ""]],
    );
    const groups = planPreviewGroups(
      [
        {
          id: "component:alpha--card",
          app_slug: "alpha",
          file: "apps/alpha/src/components/Card.tsx",
        },
        {
          id: "component:delta--gone",
          app_slug: "delta",
          file: "apps/delta/src/components/Gone.tsx",
        },
        { id: "component:ui-button", file: "packages/ui/src/Button.tsx" },
      ],
      repo,
    );
    assert.deepEqual(
      groups.map((g) => [g.key, g.dir]),
      [
        ["", "shared"],
        ["alpha", "apps/alpha"],
      ],
    );
  });
});

describe("React Native projects without a web build", () => {
  const RN_COMPONENTS = [
    ["ProfileCard", "src/components/ProfileCard.tsx"],
    ["LocationCard", "src/components/LocationCard.tsx"],
    ["BadgeRow", "src/components/BadgeRow.tsx"],
  ].map(([name, file]) => ({
    id: `component:${name.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase())}`,
    name,
    file,
    export: name,
    variants: [],
  }));

  /** Bundle the fixture with the real esbuild and return the emitted JS. */
  async function bundleFixture(repo, name, { cacheDir, ...reactNative } = {}) {
    const out = join(scratch, `${name}-kit`);
    const logs = [];
    const result = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out,
      components: RN_COMPONENTS.map((c) => ({ ...c })),
      bundlers: { vite: null },
      reactNative: {
        cacheDir:
          cacheDir ?? seedReactNativeWebCache(join(scratch, `${name}-cache`)),
        ...reactNative,
      },
      log: (line) => logs.push(line),
    });
    const assets = join(out, "preview/assets");
    const js = readdirSync(assets)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(assets, f), "utf8"))
      .join("\n");
    return { result, js, logs, out };
  }

  it("bundles a plain React Native card through the kit's react-native-web, stands in the native package and transpiles Flow and JSX dependencies", async () => {
    const repo = writeReactNativeFixture(join(scratch, "rn-plain"));
    assert.equal(
      fileUsesReactNative("src/components/ProfileCard.tsx", repo),
      true,
    );

    const { result, js, logs, out } = await bundleFixture(repo, "rn-plain");
    assert.equal(result.built, true, logs.join("\n"));
    assert.equal(result.bundler, "esbuild");
    assert.deepEqual(
      [...result.bundledIds].sort(),
      RN_COMPONENTS.map((c) => c.id).sort(),
    );
    assert.equal(result.buildFailed.size, 0);
    assert.ok(existsSync(join(out, "preview/index.html")));
    // The project has no react-native-web: the kit's cache folder supplied it.
    assert.match(logs.join("\n"), /rendering through react-native-web/);
    // StyleSheet values from the card and from the Flow-typed dependency.
    assert.match(js, /rgb\(255, 247, 237\)/);
    assert.match(js, /rgb\(220, 252, 231\)/);
    // The native package's JS is never bundled; its stand-in is.
    assert.doesNotMatch(js, /native module code must not be bundled/);
    assert.match(js, /react-native-fake-maps/);
    // The untranspiled-JSX package under an unknown name failed once and was
    // transpiled on the retry.
    assert.ok(
      logs.some((l) => /transpiling cool-jsx-lib/.test(l)),
      logs.join("\n"),
    );
  });

  it("a project without the packages the kit has replicas for builds byte for byte the same with the kit's replica library as with none", async () => {
    const repo = writeReactNativeFixture(join(scratch, "rn-same"));
    const cacheDir = seedReactNativeWebCache(join(scratch, "rn-same-cache"));
    const emptyReplicas = join(scratch, "rn-same-no-replicas");
    mkdirSync(emptyReplicas, { recursive: true });
    // esbuild names chunks by a hash that covers the build's temporary
    // folder, so two builds of the same project differ in those names only:
    // they are read as <chunk>-HASH.js.
    const unhashed = (text) =>
      text.replace(/\b(chunk|preview)-[A-Z0-9]{8}\.js\b/g, "$1-HASH.js");
    const files = (out) => {
      const root = join(out, "preview");
      return readdirSync(root, { recursive: true })
        .map(String)
        .filter((f) => statSync(join(root, f)).isFile())
        .map(
          (f) =>
            `${unhashed(f)}\n${unhashed(readFileSync(join(root, f), "utf8"))}`,
        )
        .sort();
    };
    // The same out folder for both builds, so no path differs between them.
    const withLibrary = await bundleFixture(repo, "rn-same", { cacheDir });
    const withKitReplicas = files(withLibrary.out);
    rmSync(withLibrary.out, { recursive: true, force: true });
    const without = await bundleFixture(repo, "rn-same", {
      cacheDir,
      kitReplicasDir: emptyReplicas,
    });
    assert.equal(withLibrary.result.built, true);
    assert.equal(without.result.built, true);
    assert.deepEqual(withKitReplicas, files(without.out));
  });

  it("uses a replica from .design-kit/replicas instead of the placeholder", async () => {
    const repo = writeReactNativeFixture(join(scratch, "rn-replica"));
    writeMapViewReplica(repo);
    const { result, js } = await bundleFixture(repo, "rn-replica");
    assert.equal(result.built, true);
    assert.match(js, /Map replica/);
    assert.doesNotMatch(js, /native module code must not be bundled/);
  });

  it("a download that fails (offline) leaves every row static-only with a reason naming what to install, and the capture still writes the kit", async () => {
    const offline = (dir, packages) => {
      throw new Error(
        `could not install ${packages.join(" ")} (npm ERR! network request failed: offline)`,
      );
    };
    const cases = [
      {
        // No react-native-web anywhere.
        name: "rn-offline",
        cacheDir: join(scratch, "rn-offline-empty-cache"),
        bundlers: { vite: null },
        installs: ["react-native-web@0.21.3"],
        reason:
          /^React Native preview unavailable: could not install react-native-web@0\.21\.3 .*offline/,
      },
      {
        // react-native-web in the cache, but no Vite or esbuild anywhere.
        name: "rn-offline-esbuild",
        cacheDir: seedReactNativeWebCache(
          join(scratch, "rn-offline-esbuild-cache"),
        ),
        bundlers: { vite: null, esbuild: null },
        installs: [`esbuild@${ESBUILD_VERSION}`],
        reason:
          /^React Native preview unavailable: no Vite or esbuild to build the preview: add esbuild@0\.27\.4 \(or vite\) to the project's devDependencies\. Installing esbuild .*offline/,
      },
    ];
    for (const c of cases) {
      const repo = writeReactNativeFixture(join(scratch, c.name));
      const out = join(scratch, `${c.name}-kit`);
      const installs = [];
      const res = await captureComponents(
        {
          configDir: repo,
          out,
          components: {
            include: ["src/components/**/*.{tsx,jsx}"],
            interactive: true,
          },
        },
        {
          interactive: true,
          log: () => {},
          bundlers: c.bundlers,
          reactNative: {
            cacheDir: c.cacheDir,
            install(dir, packages) {
              installs.push(packages.join(" "));
              offline(dir, packages);
            },
          },
        },
      );
      assert.deepEqual(installs, c.installs, c.name);
      assert.equal(res.interactive, 0);
      assert.equal(res.hasPreviewBundle, false);
      assert.equal(existsSync(join(out, "preview")), false);
      const doc = JSON.parse(
        readFileSync(join(out, "components.json"), "utf8"),
      );
      assert.deepEqual(doc.components.map((comp) => comp.name).sort(), [
        "BadgeRow",
        "LocationCard",
        "ProfileCard",
      ]);
      for (const comp of doc.components) {
        assert.equal(comp.interactive, false);
        assert.match(comp.interactive_reason, c.reason, c.name);
        // The reason travels with an uploaded kit: no local paths in it.
        assert.equal(comp.interactive_reason.includes(c.cacheDir), false);
      }
    }
    // Nor from a cache folder that cannot be created: its error names it.
    const blocker = join(scratch, "rn-cache-blocker");
    writeFileSync(blocker, "a file, not a folder\n");
    const unwritable = await buildPreviewBundle({
      rootDir: writeReactNativeFixture(join(scratch, "rn-unwritable")),
      configDir: join(scratch, "rn-unwritable"),
      out: join(scratch, "rn-unwritable-kit"),
      components: RN_COMPONENTS.map((c) => ({ ...c })),
      bundlers: { vite: null },
      reactNative: { cacheDir: join(blocker, "cache") },
      log: () => {},
    });
    assert.equal(unwritable.built, false);
    for (const reason of unwritable.buildFailed.values()) {
      assert.match(reason, /^React Native preview unavailable: /);
      assert.equal(reason.includes(scratch), false, reason);
    }
    // Nor from npm's own output, which names cache and log folders.
    const home = "/Users/someone/Library/Caches/codepress-design-kit";
    const npmOutputs = [
      `npm error code ECONNREFUSED\nnpm error A complete log of this run can be found in: ${home}/_logs/debug.log\n`,
      `npm error EACCES: permission denied, mkdir '${home}/esbuild-0.27.4'\n`,
      `npm error ENOENT: no such file or directory, open 'C:\\Users\\someone\\cache\\package.json'\n`,
    ];
    for (const stderr of npmOutputs) {
      const message = installFailureMessage(["esbuild@0.27.4"], {
        status: 1,
        stderr,
      });
      assert.match(message, /^could not install esbuild@0\.27\.4 .*\(npm: /);
      assert.doesNotMatch(message, /someone/, stderr);
    }
  });

  it("without Vite or esbuild of its own, a React Native project builds with the kit's pinned esbuild from the cache folder", async () => {
    // The pin follows the kit's own esbuild devDependency.
    const kitPkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    assert.equal(ESBUILD_VERSION, kitPkg.devDependencies.esbuild);
    const kitEsbuild = realpathSync(
      dirname(createRequire(import.meta.url).resolve("esbuild/package.json")),
    );
    const repo = writeReactNativeFixture(join(scratch, "rn-no-bundler"));
    const installs = [];
    const result = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out: join(scratch, "rn-no-bundler-kit"),
      components: RN_COMPONENTS.map((c) => ({ ...c })),
      bundlers: { vite: null, esbuild: null },
      reactNative: {
        cacheDir: seedReactNativeWebCache(join(scratch, "rn-no-bundler-cache")),
        // What npm leaves: esbuild with this machine's binary beside it.
        install(dir, packages) {
          installs.push(packages.join(" "));
          mkdirSync(join(dir, "node_modules"), { recursive: true });
          symlinkSync(
            kitEsbuild,
            join(dir, "node_modules/esbuild"),
            "junction",
          );
        },
      },
    });
    assert.deepEqual(installs, [`esbuild@${ESBUILD_VERSION}`]);
    assert.equal(result.built, true);
    assert.equal(result.bundler, "esbuild");
    assert.equal(result.bundledIds.length, RN_COMPONENTS.length);
  });

  it("bundles a native package's web build: its ESM module and .web files, with a Node built-in it imports stood in", async () => {
    const repo = writeReactNativeFixture(join(scratch, "rn-web-build"));
    writeWebBuildNativePackage(repo);
    const out = join(scratch, "rn-web-build-kit");
    const svg = {
      id: "component:svg-badge",
      name: "SvgBadge",
      file: "src/components/SvgBadge.tsx",
      export: "SvgBadge",
      variants: [],
    };
    const logs = [];
    const result = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out,
      components: [svg],
      bundlers: { vite: null },
      reactNative: {
        cacheDir: seedReactNativeWebCache(join(scratch, "rn-web-build-cache")),
      },
      log: (line) => logs.push(line),
    });
    assert.equal(result.built, true, logs.join("\n"));
    assert.deepEqual(result.bundledIds, [svg.id]);
    const js = readdirSync(join(out, "preview/assets"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(out, "preview/assets", f), "utf8"))
      .join("\n");
    assert.match(js, /svg:/);
    assert.doesNotMatch(js, /commonjs build must not be bundled/);
    assert.doesNotMatch(js, /native-file-must-not-be-bundled/);
  });

  it("a dependency that does not build leaves out only the components that import it, each with the reason", async () => {
    const repo = writeReactNativeFixture(join(scratch, "rn-broken-dep"));
    writeBrokenDependency(repo);
    const cast = {
      id: "component:cast-use",
      name: "CastUse",
      file: "src/components/CastUse.tsx",
      export: "CastUse",
      variants: [],
    };
    const result = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out: join(scratch, "rn-broken-dep-kit"),
      components: [...RN_COMPONENTS, cast].map((c) => ({ ...c })),
      bundlers: { vite: null },
      reactNative: {
        cacheDir: seedReactNativeWebCache(join(scratch, "rn-broken-dep-cache")),
      },
    });
    assert.equal(result.built, true);
    assert.deepEqual(
      [...result.bundledIds].sort(),
      RN_COMPONENTS.map((c) => c.id).sort(),
    );
    assert.deepEqual([...result.buildFailed.keys()], [cast.id]);
    assert.match(
      result.buildFailed.get(cast.id),
      /^bundle error in react-native-flow-cast: node_modules\/react-native-flow-cast\/index\.js:\d+:\d+: ERROR: /,
    );
  });

  it("leaves a web project's preview build alone: no React Native support is set up", async () => {
    const repo = join(scratch, "web-not-rn");
    mkdirSync(join(repo, "src/components"), { recursive: true });
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      }),
    );
    writeFileSync(
      join(repo, "src/components/Card.tsx"),
      `export function Card() { return <div>Card</div>; }\n`,
    );
    assert.equal(fileUsesReactNative("src/components/Card.tsx", repo), false);
    const seen = [];
    const res = await buildPreviewBundle({
      rootDir: repo,
      configDir: repo,
      out: join(scratch, "web-not-rn-kit"),
      components: [
        {
          id: "component:card",
          name: "Card",
          file: "src/components/Card.tsx",
          export: "Card",
          variants: [],
        },
      ],
      bundlers: {
        vite: null,
        esbuild: "/fake/esbuild.js",
        async runEsbuild(ctx) {
          seen.push(ctx.rn);
          return { bundler: "esbuild" };
        },
      },
    });
    assert.equal(res.built, true);
    assert.deepEqual(seen, [null]);
  });

  it("decides React Native per App: a React Native App renders through react-native-web, and the web App beside it builds exactly as without React Native support", async () => {
    // react-native only in apps/mobile/package.json, not at the root.
    const repo = join(scratch, "rn-monorepo");
    writeFileSync(
      join(mkdirSync(repo, { recursive: true }) ?? repo, "package.json"),
      JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*"] }),
    );
    writeReactNativeFixture(join(repo, "apps/mobile"));
    mkdirSync(join(repo, "apps/web/src/components"), { recursive: true });
    writeFileSync(
      join(repo, "apps/web/package.json"),
      JSON.stringify({
        name: "web",
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      }),
    );
    writeFileSync(
      join(repo, "apps/web/src/components/WebCard.tsx"),
      `import { label } from "./Label";\nexport function WebCard() { return <div style={{ color: "rgb(1, 2, 3)" }}>{label}</div>; }\n`,
    );
    // React Native resolution would pick Label.web.tsx; a web build does not.
    writeFileSync(
      join(repo, "apps/web/src/components/Label.tsx"),
      `export const label = "plain label";\n`,
    );
    writeFileSync(
      join(repo, "apps/web/src/components/Label.web.tsx"),
      `export const label = "web-file label";\n`,
    );
    assert.equal(
      fileUsesReactNative("apps/mobile/src/components/ProfileCard.tsx", repo),
      true,
    );
    assert.equal(
      fileUsesReactNative("apps/web/src/components/WebCard.tsx", repo),
      false,
    );
    const components = () => [
      ...RN_COMPONENTS.map((c) => ({ ...c, file: `apps/mobile/${c.file}` })),
      {
        id: "component:web-card",
        name: "WebCard",
        file: "apps/web/src/components/WebCard.tsx",
        export: "WebCard",
        variants: [],
      },
    ];
    const build = async (name, reactNative) => {
      const out = join(scratch, name);
      const logs = [];
      const result = await buildPreviewBundle({
        rootDir: repo,
        configDir: repo,
        out,
        components: components(),
        bundlers: { vite: null },
        reactNative,
        log: (line) => logs.push(line),
      });
      return { out, result, logs };
    };
    const cacheDir = seedReactNativeWebCache(
      join(scratch, "rn-monorepo-cache"),
    );
    const both = await build("rn-monorepo-kit", { cacheDir });
    assert.equal(both.result.built, true, both.logs.join("\n"));
    assert.deepEqual(
      [...both.result.bundledIds].sort(),
      [...RN_COMPONENTS.map((c) => c.id), "component:web-card"].sort(),
    );
    assert.equal(both.result.buildFailed.size, 0);
    assert.ok(
      both.logs.some((l) =>
        /React Native \(App mobile\): rendering through react-native-web/.test(
          l,
        ),
      ),
      both.logs.join("\n"),
    );
    const jsIn = (dir) =>
      readdirSync(join(dir, "assets"))
        .filter((f) => f.endsWith(".js"))
        .map((f) => readFileSync(join(dir, "assets", f), "utf8"))
        .join("\n");
    const mobileJs = jsIn(join(both.out, "preview/apps/mobile"));
    assert.match(mobileJs, /rgb\(255, 247, 237\)/);
    assert.match(mobileJs, /react-native-fake-maps/);

    // The web App's files are byte-identical to a build with React Native
    // support off, which is how every App was built before. The entry's
    // hashed name differs from run to run anyway (esbuild hashes the build's
    // temp folder into it), so that one name is normalized.
    const off = await build("rn-monorepo-off-kit", { enabled: false });
    const entryName = /preview-[A-Z0-9]+\.js/g;
    const files = (dir) =>
      readdirSync(dir, { recursive: true })
        .filter((f) => !statSync(join(dir, f)).isDirectory())
        .map((f) => [
          f.replace(entryName, "preview.js"),
          readFileSync(join(dir, f), "utf8").replace(entryName, "preview.js"),
        ])
        .sort(([a], [b]) => a.localeCompare(b));
    const web = files(join(both.out, "preview/apps/web"));
    assert.ok(web.some(([f]) => f.endsWith(".js")));
    assert.deepEqual(web, files(join(off.out, "preview/apps/web")));
    const webJs = jsIn(join(both.out, "preview/apps/web"));
    assert.match(webJs, /plain label/);
    assert.doesNotMatch(webJs, /web-file label|react-native/);
  });

  it("strips Flow down to TypeScript-shaped syntax and tells native packages from ones with a web entry", async () => {
    const flow = `/* @flow */
import type { Node } from "react";
import typeof TypeofThing from "./thing";
import { typeof Other, useState } from "react";
export type Props = {|
  +label: string,
  count?: ?number,
  ...OtherProps,
|};
opaque type Id: string = string;
export interface Shape { area(): number }
declare var __SECRET__: boolean;
const message = "keep: ?this {| text |}";
export function Badge({ label }: Props): ?Node {
  const n: ?number = null;
  return <span>{label}{message}{n}</span>;
}
`;
    assert.equal(isFlowSource(flow), true);
    assert.equal(isFlowSource("export const a = 1;\n"), false);
    const stripped = stripFlow(flow);
    assert.equal(stripped.split("\n").length, flow.split("\n").length);
    assert.match(stripped, /import \{\s+useState \} from "react";/);
    assert.match(stripped, /"keep: \?this \{\| text \|\}"/);
    assert.doesNotMatch(
      stripped,
      /OtherProps|opaque|interface|__SECRET__|TypeofThing/,
    );
    const { transform } = await import("esbuild");
    const { code } = await transform(stripped, {
      loader: "tsx",
      jsx: "automatic",
    });
    assert.match(code, /function Badge\(\{ label \}\)/);

    assert.deepEqual(
      (({ names, defaultLocal, hasDefault, required }) => ({
        names: [...names].sort(),
        defaultLocal,
        hasDefault,
        required,
      }))(
        importedBindings(
          `import Maps, { MapView, type Region, Marker as M } from "maps";
import * as All from "maps";
export { PROVIDER } from "maps";
All.getToken(); <All.Callout />;`,
          "maps",
        ),
      ),
      {
        names: ["Callout", "MapView", "Marker", "PROVIDER", "getToken"],
        defaultLocal: "Maps",
        hasDefault: true,
        required: false,
      },
    );

    const pkgs = join(scratch, "native-pkgs/node_modules");
    const make = (name, files) => {
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(join(pkgs, name, rel, ".."), { recursive: true });
        writeFileSync(join(pkgs, name, rel), text);
      }
      return join(pkgs, name);
    };
    const pkgJson = (name, extra = {}) =>
      JSON.stringify({ name, main: "index.js", ...extra });
    assert.deepEqual(
      inspectNativePackage(
        make("ios-only", {
          "package.json": pkgJson("ios-only"),
          "index.js": "",
          "ios/A.m": "",
        }),
      ),
      { name: "ios-only", native: true, web: false },
    );
    assert.deepEqual(
      inspectNativePackage(
        make("with-web", {
          "package.json": pkgJson("with-web"),
          "android/build.gradle": "",
          "lib/View.web.js": "",
        }),
      ),
      { name: "with-web", native: true, web: true },
    );
    assert.equal(
      inspectNativePackage(
        make("codegen", {
          "package.json": pkgJson("codegen", { codegenConfig: { name: "X" } }),
        }),
      ).native,
      true,
    );
    assert.equal(
      inspectNativePackage(
        make("expo-thing", {
          "package.json": pkgJson("expo-thing"),
          "expo-module.config.json": "{}",
        }),
      ).native,
      true,
    );
    assert.equal(
      inspectNativePackage(
        make("plain-js", { "package.json": pkgJson("plain-js") }),
      ).native,
      false,
    );

    // The build-error retry names the package whose file failed, once.
    const rn = createReactNativeSupport({
      rootDir: join(scratch, "native-pkgs"),
      searchDirs: [join(scratch, "native-pkgs")],
      shimDir: join(scratch, "native-pkgs-shims"),
      reactEntry: null,
      cacheDir: seedReactNativeWebCache(join(scratch, "native-pkgs-cache")),
    });
    const failure =
      "Build failed with 1 error:\n/x/node_modules/.pnpm/a@1/node_modules/@acme/widgets/lib/index.js:3:9: ERROR: The JSX syntax extension is not currently enabled";
    assert.equal(rn.retryWithTranspile(failure), "@acme/widgets");
    assert.equal(rn.retryWithTranspile(failure), null);
    assert.equal(
      rn.shouldTranspile("/x/node_modules/@acme/widgets/lib/index.js"),
      true,
    );
    assert.equal(
      rn.shouldTranspile("/x/node_modules/react-native-svg/lib/index.js"),
      true,
    );
    assert.equal(rn.shouldTranspile("/x/node_modules/lodash/index.js"), false);
    assert.equal(rn.shouldTranspile("/x/src/App.js"), false);
  });
});

describe("native replicas' checks", () => {
  /** A project with one replica, and its check file when `checks` are given. */
  function projectWithReplica(name, checks) {
    const repo = join(scratch, name);
    const file = join(repo, ".design-kit/replicas/expo-blur/BlurView.web.tsx");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      "export default function BlurView() { return null; }\n",
    );
    if (checks) {
      const sha = replicaSha(file);
      let doc = null;
      for (const c of checks)
        doc = recordCheck(doc, { replica_sha: sha, ...c });
      writeFileSync(checkFileFor(file), JSON.stringify(doc));
    }
    return { repo, file };
  }
  const passing = (theme, extra = {}) => ({
    replica: "expo-blur/BlurView",
    reference: `blur.${theme}.png`,
    score: theme === "light" ? 2.5 : 3.1,
    threshold: 12,
    passed: true,
    theme,
    platform: "ios",
    reference_source: "ios-simulator",
    ...extra,
  });
  const row = (
    repo,
    platform = "ios",
    replica = "project:expo-blur/BlurView.web.tsx",
  ) =>
    nativeStandInRows(
      [{ package: "expo-blur", export: "BlurView", kind: "replica", replica }],
      { rootDir: repo, platform },
    )[0];

  it("every built-in iOS replica has a current, passing iOS simulator check in light and dark; MapView (approximated) has none and is unchecked; every Android look is unchecked", () => {
    for (const entry of builtInCases()) {
      const { pkg, exportName } = parseReplicaTarget(entry.replica);
      const found = findReplica({ rootDir: null, pkg, exportName });
      assert.equal(found?.source, "kit", entry.replica);
      assert.equal(replicaCheckStatus(found.file, "android"), "unchecked");
      const status = replicaCheckStatus(found.file, "ios");
      if (entry.approximated) {
        assert.equal(status, "unchecked", entry.replica);
        assert.equal(existsSync(checkFileFor(found.file)), false);
        continue;
      }
      // Run `node scripts/check-replicas.mjs` after changing a replica.
      assert.notEqual(
        status,
        "unchecked",
        `${entry.replica}: re-run scripts/check-replicas.mjs`,
      );
      assert.deepEqual(status.themes, ["dark", "light"]);
      assert.equal(status.reference_source, "ios-simulator");
      assert.ok(status.score <= status.threshold, entry.replica);
    }
  });

  it("a project replica with no check file is unchecked, and a check counts only while the replica is unchanged and passing, for its platform, against a simulator", () => {
    const bare = projectWithReplica("replica-no-check");
    assert.deepEqual(row(bare.repo), {
      package: "expo-blur",
      export: "BlurView",
      kind: "replica",
      source: "project",
      platform: "ios",
      check: "unchecked",
    });

    const checked = projectWithReplica("replica-checked", [
      passing("light"),
      passing("dark"),
    ]);
    assert.deepEqual(row(checked.repo).check, {
      score: 3.1,
      threshold: 12,
      reference_source: "ios-simulator",
      themes: ["dark", "light"],
    });
    // The same replica drawn with the Android look: unchecked, no score.
    assert.equal(row(checked.repo, "android").check, "unchecked");
    // Edited after its check: unchecked until it is checked again.
    writeFileSync(
      checked.file,
      "export default function BlurView() { return 1; }\n",
    );
    assert.equal(row(checked.repo).check, "unchecked");

    const failing = projectWithReplica("replica-failing", [
      passing("light"),
      passing("dark", { score: 15, passed: false }),
    ]);
    assert.equal(row(failing.repo).check, "unchecked");
    const published = projectWithReplica("replica-published", [
      passing("light", { reference_source: "published" }),
    ]);
    assert.equal(row(published.repo).check, "unchecked");
    // A record that names no replica file, or one outside the folders.
    assert.equal(row(bare.repo, "ios", undefined).check, "unchecked");
    assert.equal(
      row(bare.repo, "ios", "project:../x/BlurView.web.tsx").check,
      "unchecked",
    );
  });

  it("kit show says a replica's score and where it was checked, or unchecked, never a score for the Android look", () => {
    const base = { package: "expo-blur", export: "BlurView", kind: "replica" };
    assert.equal(
      standInText({
        ...base,
        check: { score: 1.2, reference_source: "ios-simulator" },
      }),
      "BlurView (expo-blur, replica, 1.2% from iOS simulator)",
    );
    assert.equal(
      standInText({ ...base, platform: "android", check: "unchecked" }),
      "BlurView (expo-blur, replica, unchecked, Android look)",
    );
    assert.equal(
      standInText({ ...base, check: undefined }),
      "BlurView (expo-blur, replica, unchecked)",
    );
    assert.equal(
      standInText({
        package: "react-native-maps",
        export: "default",
        kind: "placeholder",
      }),
      "default (react-native-maps, placeholder)",
    );
    assert.equal(describeCheck("unchecked"), "unchecked");
    assert.equal(
      describeCheck({ score: 4, reference_source: "android-emulator" }),
      "4% from Android emulator",
    );
  });

  it("recordCheck keeps one check per reference, theme, platform and case, the latest on top", () => {
    let doc = recordCheck(null, passing("light"));
    doc = recordCheck(doc, passing("dark"));
    doc = recordCheck(doc, passing("light", { score: 1 }));
    assert.equal(doc.score, 1);
    assert.deepEqual(
      doc.checks.map((c) => [c.theme, c.score]),
      [
        ["dark", 3.1],
        ["light", 1],
      ],
    );
    doc = recordCheck(doc, passing("light", { platform: "android", score: 6 }));
    assert.equal(doc.checks.length, 3);
    assert.equal("checks" in doc.checks[0], false);
  });

  it("parseReplicaTarget splits <package>/<Export>, scoped packages and default exports included, and refuses anything else", () => {
    assert.deepEqual(parseReplicaTarget("expo-blur/BlurView"), {
      pkg: "expo-blur",
      exportName: "BlurView",
    });
    assert.deepEqual(
      parseReplicaTarget(
        "@react-native-segmented-control/segmented-control/default",
      ),
      {
        pkg: "@react-native-segmented-control/segmented-control",
        exportName: "default",
      },
    );
    for (const bad of [
      "BlurView",
      "expo-blur/",
      "../x/BlurView",
      "expo-blur/Blur-View",
      "",
    ])
      assert.throws(() => parseReplicaTarget(bad), /<package>\/<Export>/, bad);
  });
});
