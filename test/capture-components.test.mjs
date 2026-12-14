import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  COMPONENTS_SCHEMA_VERSION,
  buildPreviewBundle,
  captureComponents,
  decodeCpElementsMap,
  discoverSourceComponents,
  inferAppSlug,
  inferGroup,
  isSensitivePropKey,
  normalizeComponentFilePath,
  parseComponentExports,
  parseCsfStoryFile,
  sanitizeProps,
  scanPreviewBundleForForbidden,
  unifyComponents,
  writeComponentsKit,
} from "../src/capture-components.mjs";
import { loadConfig, validate } from "../src/config.mjs";
import { buildConfig, detectProject } from "../src/init.mjs";
import { compose, find, kitSummaryLine, loadKit, run } from "../src/kit.mjs";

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
    assert.deepEqual(calls, [
      "vite",
      "esbuild:GoodCard,BrokenCard",
      "vite",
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
