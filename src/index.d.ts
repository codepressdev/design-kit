/** Types for @codepress/design-kit's programmatic API. */

export const CONFIG_NAME: "design-kit.config.json";
export const SCHEMA_PATH: string;

export class ConfigError extends Error {
  exitCode: 2;
}

export interface Size {
  width: number;
  height: number;
}

export interface PageConfig {
  name: string;
  title?: string;
  path: string;
  ready: string;
  sourceFile?: string;
  slots: { main: string[]; [slot: string]: string[] };
  layoutSlots?: Record<string, { main: string[]; [slot: string]: string[] }>;
  /** This page's frame selector instead of `pages.shellReady`; false waits for none. */
  shellReady?: string | false;
}

/** A loaded, validated config with its paths resolved. */
export interface DesignKitConfig {
  file: string;
  configDir: string;
  raw: Record<string, unknown>;
  out?: string;
  theme?: {
    attribute: string;
    dark: string;
    light?: string;
    targets: ("html" | "body")[];
  };
  stories?: Record<string, unknown>;
  pages?: {
    /** The page source this config captures; null replaces every page. */
    source: string | null;
    baseUrl?: string;
    fixedTime: string;
    widths: Size[];
    /** The colour schemes each page is captured in. Default ["light"]. */
    themes: ("light" | "dark")[];
    pages: PageConfig[];
    [key: string]: unknown;
  };
  components?: {
    enabled: boolean;
    root: string;
    extractFromPages: boolean;
    interactive: boolean;
    include: string[] | null;
    exclude: string[];
    css: string[] | null;
    widths: Size[];
    maxComponents: number;
    maxComponentsPerApp: number;
    maxPreviewBytes: number;
    smokeTimeoutMs: number;
    propsMaxBytes: number;
    propsMaxDepth: number;
  };
}

export function findConfig(from?: string): string | null;
export function loadConfig(file?: string): DesignKitConfig;
export function resolveConfig(raw: unknown, path: string): DesignKitConfig;
/** "<field>: <problem>" for every place `value` breaks the v1 schema. */
export function validate(value: unknown): string[];

export function playwrightVersion(from?: string): string;

export function captureStories(
  config: DesignKitConfig,
  options?: {
    out?: string;
    storybookDir?: string;
    only?: string[];
    base?: string;
    log?: (message: string) => void;
  },
): Promise<{ out: string; rows: number; failed: number }>;

/** Returned by a `page` hook; each runs inside the capture of one page. */
export interface PageHookResult {
  /** After the shell shows, before the ready selector: reach the page by a click. */
  beforeReady?(): void | Promise<void>;
  /** The ready selector never appeared; may throw a clearer error. */
  readyFailed?(): void | Promise<void>;
  /** Runs just before serialization, in place of the optional screenshot. */
  beforeSerialize?(info: { shotPath: string }): void | Promise<void>;
}

export interface CaptureHookInfo {
  page: PageConfig;
  viewport: Size;
  /** The colour scheme this capture runs in (one of `pages.themes`). */
  theme: "light" | "dark";
}

export interface CapturePagesOptions {
  out?: string;
  only?: string[];
  ready?: Record<string, string>;
  screenshots?: string;
  timeoutMs?: number;
  baseUrl?: string;
  /** A storageState file path or a Playwright storage state object. */
  storageState?: string | object;
  forbidStrings?: string[];
  stripOrigins?: string[];
  hooks?: {
    /** Runs on each fresh context; may return a cleanup. */
    context?(
      context: unknown,
      info: CaptureHookInfo,
    ): void | (() => Promise<void>) | Promise<void | (() => Promise<void>)>;
    /** Runs on each page before it navigates. */
    page?(
      page: unknown,
      info: CaptureHookInfo,
    ): void | PageHookResult | Promise<void | PageHookResult>;
  };
  /** The Playwright to drive; default the project's own. */
  playwright?: { chromium: unknown };
  log?: (message: string) => void;
  /** Extract rendered React components and sanitized fiber props during page capture. */
  extractComponents?: boolean;
  /** Set `interrupted` to stop between pages; `browser` is set once launched. */
  session?: { interrupted: boolean; browser: unknown };
}

/** 0, or 130 when `session.interrupted` stopped the run (nothing written). */
export function capturePages(
  config: DesignKitConfig,
  options?: CapturePagesOptions,
): Promise<number>;

export const COMPONENTS_SCHEMA_VERSION: 1;

export interface ComponentVariant {
  name: string;
  label: string;
  width?: number;
  route?: string;
  props?: Record<string, unknown>;
  static_html?: string;
  story_id?: string;
  story_file?: string;
  story_export?: string;
}

export interface KitComponentEntry {
  id: string;
  name: string;
  file: string;
  export: string;
  app_slug?: string;
  group: string;
  props?: Record<string, unknown>;
  variants: ComponentVariant[];
  interactive: boolean;
  static_html: string | null;
  preview_entry?: string;
  interactive_reason?: string;
  /** Native-only exports a React Native component rendered or called, stood in by the preview build. */
  native_stand_ins?: NativeStandIn[];
  css?: string;
  routes?: string[];
  widths?: number[];
}

export interface NativeStandIn {
  /** The npm package, such as `react-native-maps`. */
  package: string;
  /** The export, such as `MapView`, or `default`. */
  export: string;
  /** A labelled placeholder, or a replica from `.design-kit/replicas/<package>/<Export>.web.tsx`. */
  kind: "placeholder" | "replica";
}

export interface CaptureComponentsOptions {
  out?: string;
  root?: string;
  interactive?: boolean;
  only?: string[];
  timeoutMs?: number;
  maxComponents?: number;
  maxComponentsPerApp?: number;
  maxPreviewBytes?: number;
  smokeConcurrency?: number;
  forbidStrings?: string[];
  playwright?: { chromium: unknown };
  log?: (message: string) => void;
  /**
   * React Native projects (those that depend on `react-native`): where the kit
   * caches the react-native-web (and react-dom) it installs when the project
   * has none. Default: `DESIGN_KIT_CACHE_DIR`, else the OS cache folder.
   */
  reactNative?: { cacheDir?: string };
}

export function captureComponents(
  config: DesignKitConfig,
  options?: CaptureComponentsOptions,
): Promise<{
  out: string;
  total: number;
  interactive: number;
  staticOnly: number;
  hasPreviewBundle: boolean;
}>;

export function sanitizeProps(
  props: unknown,
  options?: { maxDepth?: number; maxBytes?: number },
): Record<string, unknown>;

export function discoverSourceComponents(
  rootDir: string,
  options?: { include?: string[] | null; exclude?: string[] },
): {
  components: Record<string, unknown>[];
  stories: Record<string, unknown>[];
};

export function unifyComponents(options?: {
  routeComponents?: Record<string, unknown>[];
  sourceComponents?: Record<string, unknown>[];
  csfStories?: Record<string, unknown>[];
  storyRows?: Record<string, unknown>[];
}): KitComponentEntry[];

/**
 * Throws a ConfigError (exitCode 2) when a page the config declares is already
 * in the kit at `out` from another page source. `capturePages` calls it before
 * starting anything; a harness that starts its own servers can call it first.
 */
export function assertPageSources(config: DesignKitConfig, out: string): void;

/** What to look for per forbidden value: as written, a token's long segments, and escaped. */
export function forbiddenNeedles(values: string[]): string[];
/** The first needle `text` contains, or null. */
export function findForbidden(text: string, needles: string[]): string | null;

export function loadKit(dir: string): unknown;
export function find(kit: unknown, query: string): unknown[];
export function compose(
  kit: unknown,
  options: {
    frame: string;
    slots?: { name: string; content: string }[];
    theme?: "light" | "dark";
    showNew?: boolean;
  },
): string;
/** Runs one `kit` command; returns its exit code. */
export function runKit(
  argv: string[],
  io?: { out(text: string): void; err(text: string): void },
  env?: Record<string, string | undefined>,
  defaultDir?: string,
): number;

/**
 * The kit canvas's index (#30659): `canvas-index.json`, version 1, as
 * `design-kit canvas --kit`, `canvas build --kit` and a hosted indexer
 * write it. Its JSON Schema is `@codepress/design-kit/canvas-index.schema.json`.
 */
export const CANVAS_INDEX_VERSION: 1;
export const CANVAS_INDEX_FILE: "canvas-index.json";
export const CANVAS_INDEX_SCHEMA_PATH: string;
export type CanvasTheme = "light" | "dark";
export interface CanvasIndexItem {
  id: string;
  title: string;
  widths: number[];
  viewports: Record<string, { width: number; height?: number }>;
  /** Its states, `default` (the page itself) first. */
  states: string[];
  /** The state shown first, by width. */
  main: Record<string, string>;
  /** Each width's kit row ids, by state. */
  rows: Record<string, Record<string, string>>;
  /** Each width's document, relative to the index, by theme. */
  files: Record<string, Partial<Record<CanvasTheme, string>>>;
  /** Changes whenever that width's document does. */
  rev: Record<string, string>;
}
export interface CanvasIndexScreen extends CanvasIndexItem {
  path?: string;
  group?: string;
  source?: string;
  gaps: { id: string; state: string; width?: number; reason: string }[];
}
export interface CanvasIndexComponent extends CanvasIndexItem {
  group: string;
  story_count: number;
}
export interface CanvasIndex {
  schema_version: 1;
  generator?: string;
  kit_version: number;
  sha: string;
  branch?: string;
  built_at: string;
  kit_built_at?: string;
  title: string;
  /** The `data-kit-state` group every document's states are in. */
  state_group: string;
  states: string[];
  themes: CanvasTheme[];
  groups: { id: string; title: string; screens: string[] }[];
  screens: CanvasIndexScreen[];
  component_groups: { id: string; title: string; components: string[] }[];
  components: CanvasIndexComponent[];
  gaps: { id: string; reason: string }[];
  counts: {
    screens: number;
    routes: number;
    components: number;
    stories: number;
    gaps: number;
  };
}
/** The index of a kit `loadKit` read. */
export function buildCanvasIndex(
  kit: unknown,
  options?: {
    branch?: string | null;
    title?: string;
    builtAt?: string;
    gaps?: { id: string; reason?: string; state?: string }[];
    generator?: string;
    /** CSS file sizes by kit-relative path, for revisions. */
    cssSize?: Record<string, number>;
    /** False leaves the Storybook components out. */
    components?: boolean;
  },
): CanvasIndex;
/** The schema, parsed. */
export function canvasIndexSchema(): Record<string, unknown>;
/** What is wrong with `index`, one line each; empty when it is valid. */
export function validateCanvasIndex(index: unknown): string[];
/** `screens/<id>@<width>.html`, or `.dark.html`. */
export function documentPath(
  folder: "screens" | "components",
  id: string,
  width: number,
  theme?: CanvasTheme,
): string;
export function parseDocumentPath(path: string): {
  folder: "screens" | "components";
  id: string;
  width: number;
  theme: CanvasTheme;
} | null;
/** Every document an index names, with the item and width it is of. */
export function indexDocuments(index: CanvasIndex): {
  path: string;
  folder: "screens" | "components";
  id: string;
  width: number;
  theme: CanvasTheme;
}[];
