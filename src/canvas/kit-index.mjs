/**
 * `canvas-index.json` (#30659): what a whole-app kit canvas shows, as one
 * versioned JSON file that every reader shares: `design-kit canvas --kit`,
 * the static site `design-kit canvas build --kit --out <dir>` writes, and a
 * hosted indexer (CodePress builds the same file for its kit canvas). Its
 * schema ships as `schema/canvas-index.schema.json`
 * (`@codepress/design-kit/canvas-index.schema.json`); `validateCanvasIndex`
 * checks a value against it.
 *
 * It lists the kit's app screens (its `route:` rows, one screen per page,
 * every width and captured state of it), grouped by each page's `group`, and
 * its components (its `story:` rows, one card per Storybook component, its
 * stories as the card's states). Each screen and component names, per width
 * and theme, the relative path of its one composed HTML document: every
 * state of it in one page, as the states of the `kitview` group
 * (`data-kit-state="kitview:<state>"`), so a canvas flips states in place.
 * A native iOS screen (`design-kit capture ios`) also carries `ios`: its
 * bundle id, device and deep links, for a canvas that opens it live.
 * Pure: reading the kit and composing are the caller's.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { validate } from "../config.mjs";
import { screenIosMeta } from "../ios.mjs";

/** The `schema_version` this package writes and reads. */
export const CANVAS_INDEX_VERSION = 1;

/** The index's file name, beside the documents it names. */
export const CANVAS_INDEX_FILE = "canvas-index.json";

/** The schema's path in this package. */
export const CANVAS_INDEX_SCHEMA_PATH = fileURLToPath(
  new URL("../../schema/canvas-index.schema.json", import.meta.url),
);

/** The state group a composed screen's states are in. */
export const KIT_STATE_GROUP = "kitview";

/** A screen's own capture, as a state. */
export const DEFAULT_STATE = "default";

/** The states a canvas offers first, in this order, when a kit has them. */
export const STATE_ORDER = [DEFAULT_STATE, "loading", "empty", "error"];

/** The most states one document holds (the plan canvas's own limit). */
export const MAX_STATES = 24;

/** Where screens without a `group` are listed. */
export const UNGROUPED = "Screens";

/** The themes each document is composed in. */
export const THEMES = ["light", "dark"];

let schemaCache = null;
/** The index's JSON Schema. */
export function canvasIndexSchema() {
  schemaCache ??= JSON.parse(readFileSync(CANVAS_INDEX_SCHEMA_PATH, "utf8"));
  return schemaCache;
}

/** Every place `value` breaks the schema, as "<field>: <problem>". */
export function validateCanvasIndex(value) {
  const schema = canvasIndexSchema();
  const errors = validate(value, schema);
  if (!errors.length && value?.schema_version !== CANVAS_INDEX_VERSION)
    errors.push(
      `schema_version: this design-kit reads version ${CANVAS_INDEX_VERSION}, not ${value?.schema_version}`,
    );
  return errors;
}

/** Lower case words joined by `-`: a group's or component's id. */
export function slug(text) {
  return (
    String(text ?? "")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "item"
  );
}

/** A document's path: `<folder>/<id>@<width>.html`, `.dark.html` for dark. */
export function documentPath(folder, id, width, theme = "light") {
  return `${folder}/${id}@${width}${theme === "light" ? "" : `.${theme}`}.html`;
}

/** What `documentPath` wrote, read back: `{ folder, id, width, theme }`. */
export function parseDocumentPath(path) {
  const match =
    /^(screens|components)\/([a-z0-9][a-z0-9._-]*)@(\d+)(?:\.(dark))?\.html$/.exec(
      String(path ?? ""),
    );
  if (!match) return null;
  return {
    folder: match[1],
    id: match[2],
    width: Number(match[3]),
    theme: match[4] ?? "light",
  };
}

const widthOf = (id) => Number(/@(\d+)$/.exec(id)?.[1]);

/** States in canvas order: the usual ones first, then as found. */
function orderStates(states) {
  const known = STATE_ORDER.filter((state) => states.includes(state));
  return [...known, ...states.filter((state) => !STATE_ORDER.includes(state))];
}

/** A short hash of what a document is composed from: changes when any of
 *  its rows (file, size, attributes) or their stylesheets change. */
function revision(rows, cssSize) {
  const hash = createHash("sha1");
  for (const row of rows)
    hash.update(
      JSON.stringify([
        row.id,
        row.file,
        row.bytes,
        row.width,
        row.height,
        row.body_class,
        row.html_attrs,
        row.body_attrs,
        row.variants,
        cssSize?.(row) ?? null,
      ]),
    );
  return hash.digest("hex").slice(0, 12);
}

/** A route row's page name: its `basePage`, else its id's. */
function rowPage(row) {
  if (typeof row.basePage === "string") return row.basePage;
  return String(row.id)
    .replace(/^route:/, "")
    .replace(/@\d+$/, "")
    .replace(/:.*$/, "");
}

/** A route row's state: its `state`, else its id's, else the default. */
function rowState(row) {
  if (typeof row.state === "string" && row.state) return row.state;
  const base = String(row.id)
    .replace(/^route:/, "")
    .replace(/@\d+$/, "");
  const at = base.indexOf(":");
  return at === -1 ? DEFAULT_STATE : base.slice(at + 1);
}

/** "Home" from "Home (1280)" or "Home · Loading (1280)". */
function screenTitle(row) {
  let title = String(row.title ?? rowPage(row)).replace(/\s*\(\d+\)$/, "");
  if (rowState(row) !== DEFAULT_STATE)
    title = title.replace(/\s+·\s+[^·]*$/, "");
  return title || rowPage(row);
}

/** The page a gaps.json row is for. */
const gapPage = (gap) => (gap.route != null ? String(gap.route) : rowPage(gap));

/**
 * Each document's per-width entries for a set of rows that share one
 * screen or component: `rows[width][state] = id`, the main state (the
 * default when captured, else the first), `files`, `viewports` and `rev`.
 */
function perWidth(byWidth, folder, id, cssSize) {
  const widths = [...byWidth.keys()].sort((a, b) => b - a);
  const out = { widths, viewports: {}, rows: {}, files: {}, rev: {}, main: {} };
  const states = [];
  for (const width of widths) {
    const entries = byWidth.get(width);
    const names = orderStates([...entries.keys()]).slice(0, MAX_STATES);
    const first = entries.get(names[0]);
    out.viewports[width] = {
      width,
      ...(Number.isFinite(first.height) && first.height > 0
        ? { height: first.height }
        : {}),
    };
    out.rows[width] = Object.fromEntries(
      names.map((name) => [name, entries.get(name).id]),
    );
    out.main[width] = names[0];
    out.files[width] = Object.fromEntries(
      THEMES.map((theme) => [theme, documentPath(folder, id, width, theme)]),
    );
    out.rev[width] = revision(
      names.map((name) => entries.get(name)),
      cssSize,
    );
    for (const name of names) if (!states.includes(name)) states.push(name);
  }
  return { ...out, states: orderStates(states) };
}

/**
 * The kit's app screens: one per page (its `basePage`), with every width
 * and state captured, in the order the capture listed its pages
 * (`manifest.sources.routes.pages`), then by name. `gaps` (gaps.json rows)
 * adds each screen's failed captures.
 */
export function kitScreens(kit, { gaps = [], cssSize } = {}) {
  const pages = new Map();
  for (const row of kit.rows) {
    if (!(row.kind === "route" || String(row.id).startsWith("route:")))
      continue;
    const width = Number.isInteger(row.width) ? row.width : widthOf(row.id);
    if (!Number.isFinite(width)) continue;
    const name = rowPage(row);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
    let page = pages.get(name);
    if (!page) {
      page = { name, byWidth: new Map(), rows: [] };
      pages.set(name, page);
    }
    if (!page.byWidth.has(width)) page.byWidth.set(width, new Map());
    page.byWidth.get(width).set(rowState(row), row);
    page.rows.push(row);
  }
  const listed = kit.manifest?.sources?.routes?.pages;
  const order = Array.isArray(listed) ? listed.map(String) : [];
  const rank = (name) => {
    const at = order.indexOf(name);
    return at === -1 ? order.length : at;
  };
  const gapRows = (Array.isArray(gaps) ? gaps : []).filter(
    (gap) =>
      gap && (gap.route != null || String(gap.id ?? "").startsWith("route:")),
  );
  return [...pages.values()]
    .sort((a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? -1 : 1))
    .map((page) => {
      const own =
        page.rows.find((row) => rowState(row) === DEFAULT_STATE) ??
        page.rows[0];
      const widths = perWidth(page.byWidth, "screens", page.name, cssSize);
      const group =
        page.rows.find((row) => typeof row.group === "string" && row.group)
          ?.group ?? null;
      const screenGaps = gapRows
        .filter((gap) => gapPage(gap) === page.name)
        .map((gap) => ({
          id: String(gap.id ?? ""),
          state: typeof gap.state === "string" ? gap.state : rowState(gap),
          ...(Number.isFinite(widthOf(gap.id))
            ? { width: widthOf(gap.id) }
            : {}),
          reason: String(gap.reason ?? ""),
        }));
      const ios = screenIosMeta(own, page.rows);
      return {
        id: page.name,
        title: screenTitle(own),
        ...(typeof own.path === "string" ? { path: own.path } : {}),
        ...(group ? { group } : {}),
        ...(typeof own.source === "string" ? { source: own.source } : {}),
        ...(ios ? { ios } : {}),
        widths: widths.widths,
        viewports: widths.viewports,
        states: widths.states,
        main: widths.main,
        rows: widths.rows,
        files: widths.files,
        rev: widths.rev,
        gaps: screenGaps,
      };
    });
}

/**
 * The kit's components: Storybook stories that share a component (the
 * part of the story id before `--`), one card each, its stories as the
 * card's states (the `Default` story first, as for screens; the first
 * `MAX_STATES`), grouped by the first part of the stories' title.
 */
export function kitComponents(kit, { cssSize } = {}) {
  const components = new Map();
  for (const row of kit.rows) {
    if (!(row.kind === "story" || String(row.id).startsWith("story:")))
      continue;
    const base = String(row.id)
      .replace(/^story:/, "")
      .replace(/@\d+$/, "");
    const cut = base.indexOf("--");
    const id = slug(cut === -1 ? base : base.slice(0, cut));
    const state = slug(cut === -1 ? DEFAULT_STATE : base.slice(cut + 2));
    const width = Number.isInteger(row.width) ? row.width : widthOf(row.id);
    if (!Number.isFinite(width)) continue;
    let component = components.get(id);
    if (!component) {
      const parts = String(row.title ?? id)
        .split("/")
        .map((part) => part.trim());
      const title =
        parts.length > 1 ? parts.slice(0, -1).join("/") : parts[0] || id;
      component = {
        id,
        title,
        group: parts.length > 1 ? parts[0] : title,
        byWidth: new Map(),
        stories: new Set(),
      };
      components.set(id, component);
    }
    if (!component.byWidth.has(width)) component.byWidth.set(width, new Map());
    const at = component.byWidth.get(width);
    if (!at.has(state)) at.set(state, row);
    component.stories.add(state);
  }
  return [...components.values()]
    .sort((a, b) =>
      a.title.toLowerCase() < b.title.toLowerCase()
        ? -1
        : a.title.toLowerCase() > b.title.toLowerCase()
          ? 1
          : a.id < b.id
            ? -1
            : 1,
    )
    .map((component) => {
      const widths = perWidth(
        component.byWidth,
        "components",
        component.id,
        cssSize,
      );
      return {
        id: component.id,
        title: component.title,
        group: component.group,
        widths: widths.widths,
        viewports: widths.viewports,
        states: widths.states,
        story_count: component.stories.size,
        main: widths.main,
        rows: widths.rows,
        files: widths.files,
        rev: widths.rev,
      };
    });
}

/** Groups in first-seen order, each with its members' ids. */
function groupsOf(items, title) {
  const out = new Map();
  for (const item of items) {
    const name = title(item);
    const id = slug(name);
    if (!out.has(id)) out.set(id, { id, title: name, members: [] });
    out.get(id).members.push(item.id);
  }
  return [...out.values()];
}

/**
 * The index for a loaded kit (`loadKit`). `options`: `branch`, `title`,
 * `builtAt` (an ISO time; default now), `gaps` (gaps.json rows),
 * `generator` (who wrote it), `cssSize(row)` (a number that changes with the
 * row's stylesheet, for the revisions) and `components` (false leaves them
 * out).
 */
export function buildCanvasIndex(kit, options = {}) {
  const {
    branch,
    title,
    builtAt = new Date().toISOString(),
    gaps = [],
    generator,
    cssSize,
    components: withComponents = true,
  } = options;
  const screens = kitScreens(kit, { gaps, cssSize });
  // Ungrouped screens come after every named group.
  const named = screens.filter((screen) => screen.group);
  const groups = groupsOf(
    [...named, ...screens.filter((screen) => !screen.group)],
    (screen) => screen.group ?? UNGROUPED,
  ).map((group) => ({
    id: group.id,
    title: group.title,
    screens: group.members,
  }));
  const components = withComponents ? kitComponents(kit, { cssSize }) : [];
  const componentGroups = groupsOf(components, (item) => item.group).map(
    (group) => ({
      id: group.id,
      title: group.title,
      components: group.members,
    }),
  );
  const states = orderStates([
    ...new Set(screens.flatMap((screen) => screen.states)),
  ]);
  const gapRows = (Array.isArray(gaps) ? gaps : []).filter(
    (gap) => gap && typeof gap === "object" && typeof gap.id === "string",
  );
  const manifest = kit.manifest ?? {};
  const stories = kit.rows.filter(
    (row) => row.kind === "story" || String(row.id).startsWith("story:"),
  ).length;
  return {
    schema_version: CANVAS_INDEX_VERSION,
    ...(generator ? { generator } : {}),
    kit_version: Number.isInteger(manifest.kit_version)
      ? manifest.kit_version
      : 1,
    sha: typeof manifest.sha === "string" ? manifest.sha : "unknown",
    ...(branch ? { branch: String(branch) } : {}),
    built_at: builtAt,
    ...(typeof manifest.built_at === "string"
      ? { kit_built_at: manifest.built_at }
      : {}),
    title: String(title ?? "Design Kit"),
    state_group: KIT_STATE_GROUP,
    states: states.length ? states : [DEFAULT_STATE],
    themes: THEMES,
    groups,
    screens,
    component_groups: componentGroups,
    components,
    gaps: gapRows.map((gap) => ({
      id: gap.id,
      reason: String(gap.reason ?? ""),
    })),
    counts: {
      screens: screens.length,
      routes: kit.rows.filter(
        (row) => row.kind === "route" || String(row.id).startsWith("route:"),
      ).length,
      components: components.length,
      stories,
      gaps: gapRows.length,
    },
  };
}

/**
 * Every document an index names: `{ path, folder, id, width, theme, item }`
 * (`item` its screen or component), in index order.
 */
export function indexDocuments(index) {
  const out = [];
  for (const [folder, items] of [
    ["screens", index.screens ?? []],
    ["components", index.components ?? []],
  ])
    for (const item of items)
      for (const width of item.widths ?? [])
        for (const [theme, path] of Object.entries(item.files?.[width] ?? {}))
          out.push({ path, folder, id: item.id, width, theme, item });
  return out;
}

/**
 * Where each card goes on the canvas: groups one under another; in a
 * group, each screen's cards (its widths) side by side, `gap` apart, and
 * screens left to right, `screenGap` apart, a new row when the next screen
 * would pass `rowWidth` (a screen is never split across rows). The canvas
 * fits its width, so the default row holds two screens at 1280 and 390.
 * `items` are `{ key, group, item?, width, height }` in order, `item`
 * naming the screen (default: the key); returns key → `{ x, y }`.
 */
export function gridPlacements(
  items,
  { gap = 80, screenGap = 200, groupGap = 320, rowWidth = 3800 } = {},
) {
  // Consecutive cards of one screen, in one group, are one unit.
  const units = [];
  for (const card of items) {
    const last = units.at(-1);
    const item = card.item ?? card.key;
    if (last && last.group === card.group && last.item === item)
      last.cards.push(card);
    else units.push({ group: card.group, item, cards: [card] });
  }
  const out = new Map();
  let y = 0;
  let x = 0;
  let rowHeight = 0;
  let group;
  for (const unit of units) {
    const width =
      unit.cards.reduce((sum, card) => sum + card.width, 0) +
      gap * (unit.cards.length - 1);
    if (group !== undefined && unit.group !== group) {
      y += rowHeight + groupGap;
      x = 0;
      rowHeight = 0;
    } else if (x > 0 && x + width > rowWidth) {
      y += rowHeight + screenGap;
      x = 0;
      rowHeight = 0;
    }
    group = unit.group;
    for (const card of unit.cards) {
      out.set(card.key, { x, y });
      x += card.width + gap;
      const height = card.height > 0 ? card.height : card.width * 0.625;
      rowHeight = Math.max(rowHeight, height);
    }
    x += screenGap - gap;
  }
  return out;
}
