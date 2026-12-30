/**
 * The kit canvas's data (#30659): `canvas-index.json` (src/canvas/
 * kit-index.mjs writes it; its schema is schema/canvas-index.schema.json),
 * read from beside the viewer: from `design-kit canvas --kit`, which says
 * over server-sent events when the kit changed, or from a static site.
 * Each screen's document is read when the canvas wants it, a few at once,
 * and read again only when its revision changes, so a newer kit swaps the
 * changed screens in place.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createPlanFetchQueue,
  planFetchRanks,
  PLAN_FETCH_CONCURRENCY,
} from "../src/fetchQueue.ts";
import { createPageTurns } from "../src/pageTurns.ts";
import { planPagePaper, type PlanPagePaper } from "../src/shadowTwin.ts";
import {
  createPageReader,
  pagePartNames,
  PagePartsError,
  partPath,
  storedPagePath,
} from "../../src/canvas/page-parts-reader.mjs";
import type { ShareStatus, ViewerConfig } from "./model.ts";

export type KitTheme = "light" | "dark";

interface KitItemBase {
  id: string;
  title: string;
  widths: number[];
  viewports: Record<string, { width: number; height?: number }>;
  states: string[];
  main: Record<string, string>;
  rows: Record<string, Record<string, string>>;
  files: Record<string, Partial<Record<KitTheme, string>>>;
  /** Which of the index's `part_files` each document needs. */
  parts?: Record<string, Partial<Record<KitTheme, number[]>>>;
  rev: Record<string, string>;
}

/** A native iOS screen's own metadata (`design-kit capture ios`). */
export interface KitIosMeta {
  bundle_id: string;
  device?: string;
  url?: string;
  states_urls?: Record<string, string>;
}

export interface KitScreen extends KitItemBase {
  path?: string;
  group?: string;
  source?: string;
  ios?: KitIosMeta;
  gaps: { id: string; state: string; width?: number; reason: string }[];
}

export interface KitComponent extends KitItemBase {
  group: string;
  story_count: number;
}

export interface KitIndex {
  schema_version: number;
  generator?: string;
  kit_version: number;
  sha: string;
  branch?: string;
  built_at: string;
  kit_built_at?: string;
  title: string;
  state_group: string;
  states: string[];
  themes: KitTheme[];
  groups: { id: string; title: string; screens: string[] }[];
  /** The pages are stored in parts (src/canvas/page-parts-reader.mjs), and
   *  these are the shared files; absent when each is a complete page. */
  part_files?: string[];
  screens: KitScreen[];
  component_groups: { id: string; title: string; components: string[] }[];
  components: KitComponent[];
  gaps: { id: string; reason: string }[];
  counts: {
    screens: number;
    routes: number;
    components: number;
    stories: number;
    gaps: number;
  };
}

/** The `schema_version` this viewer reads. */
export const KIT_INDEX_VERSION = 1;

export type KitSurface = "screens" | "components";
export type KitViewport = "both" | "desktop" | "phone";

/** Widths below this are phones. */
export const PHONE_MAX_WIDTH = 767;

/** "Loading" for "loading", "Variant 01" for "variant-01". */
export function stateLabel(state: string): string {
  if (!state) return state;
  return state.charAt(0).toUpperCase() + state.slice(1).replace(/-/g, " ");
}

/** The index's address, beside the viewer's page. */
export function indexUrl(config: ViewerConfig): string {
  return new URL(config.kit?.index ?? "canvas-index.json", window.location.href)
    .href;
}

/** Whether `value` is an index this viewer reads. */
export function isKitIndex(value: unknown): value is KitIndex {
  const index = value as KitIndex | null;
  return (
    !!index &&
    typeof index === "object" &&
    index.schema_version === KIT_INDEX_VERSION &&
    Array.isArray(index.screens) &&
    Array.isArray(index.components) &&
    Array.isArray(index.groups)
  );
}

export type KitLoad =
  | { status: "loading" }
  | { status: "ready"; index: KitIndex; version: number }
  | { status: "error"; message: string };

/**
 * The index: read once (a static site), or read again each time the
 * server's `kit` event says the kit changed. Until the new one has arrived
 * the last stays, so a reload never empties the canvas. Live, the share's
 * progress arrives on the same events.
 */
export function useKitIndex(config: ViewerConfig): {
  load: KitLoad;
  share: ShareStatus;
  retry: () => void;
  updatedAt: number | null;
  /** #31100: the latest `ios-live` event (the simulator pool changed). */
  liveEvent: { seq: number; data: unknown } | null;
} {
  const [load, setLoad] = useState<KitLoad>({ status: "loading" });
  const [share, setShare] = useState<ShareStatus>({ phase: "idle" });
  const [attempt, setAttempt] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [liveEvent, setLiveEvent] = useState<{
    seq: number;
    data: unknown;
  } | null>(null);
  const asked = useRef(0);
  const read = useCallback(
    async (version: number) => {
      const ticket = (asked.current += 1);
      try {
        const url = new URL(indexUrl(config));
        if (version) url.searchParams.set("v", String(version));
        const response = await fetch(url.href, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const value: unknown = await response.json();
        if (!isKitIndex(value))
          throw new Error(
            "canvas-index.json is not a version this viewer reads",
          );
        if (ticket !== asked.current) return;
        setLoad((before) => {
          if (before.status === "ready") setUpdatedAt(Date.now());
          return { status: "ready", index: value, version };
        });
      } catch (error) {
        if (ticket !== asked.current) return;
        setLoad((before) =>
          before.status === "ready"
            ? before
            : {
                status: "error",
                message: String((error as Error)?.message ?? error),
              },
        );
      }
    },
    [config],
  );
  useEffect(() => {
    if (config.mode !== "live") {
      void read(0);
      return;
    }
    const source = new EventSource("/_canvas/events");
    source.addEventListener("kit", (event) => {
      try {
        const { version } = JSON.parse(
          (event as MessageEvent<string>).data,
        ) as { version: number };
        void read(Number(version) || 0);
      } catch {
        // The next event says it again.
      }
    });
    source.addEventListener("ios-live", (event) => {
      try {
        const data: unknown = JSON.parse((event as MessageEvent<string>).data);
        setLiveEvent((before) => ({ seq: (before?.seq ?? 0) + 1, data }));
      } catch {
        // The next event says it again.
      }
    });
    source.addEventListener("share", (event) => {
      try {
        setShare(
          JSON.parse((event as MessageEvent<string>).data) as ShareStatus,
        );
      } catch {
        // The next event says it again.
      }
    });
    return () => source.close();
  }, [config.mode, read, attempt]);
  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    if (config.mode === "live") setAttempt((n) => n + 1);
    else void read(0);
  }, [config.mode, read]);
  return { load, share, retry, updatedAt, liveEvent };
}

/** One card on the canvas: a screen or component at one width. */
export interface KitCard {
  /** Stable across themes and kits: its place and size are kept. */
  id: string;
  kind: KitSurface;
  item: KitScreen | KitComponent;
  width: number;
  /** The document's path, relative to the index, in the theme shown. */
  path: string;
  /** The shared files it needs, when the site's pages are stored in parts;
   *  null when `path` is the complete page. */
  parts: string[] | null;
  /** Changes whenever the document does. */
  rev: string;
  group: string;
}

/**
 * The cards a surface shows: in its groups' order, each item at each width
 * the viewport filter keeps, those whose title, path or group match
 * `search` (case ignored).
 */
export function kitCards(
  index: KitIndex,
  {
    surface,
    viewport,
    search,
    theme,
  }: {
    surface: KitSurface;
    viewport: KitViewport;
    search: string;
    theme: KitTheme;
  },
): KitCard[] {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (item: KitScreen | KitComponent, group: string) => {
    if (!words.length) return true;
    const text = [
      item.title,
      item.id,
      group,
      "path" in item ? (item.path ?? "") : "",
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const keep = (width: number) =>
    viewport === "both" ||
    (viewport === "phone" ? width <= PHONE_MAX_WIDTH : width > PHONE_MAX_WIDTH);
  const out: KitCard[] = [];
  const add = (item: KitScreen | KitComponent, group: string) => {
    if (!matches(item, group)) return;
    for (const width of item.widths) {
      if (!keep(width)) continue;
      const files = item.files[String(width)] ?? {};
      const shown = files[theme] ? theme : "light";
      const path = files[shown];
      if (!path) continue;
      out.push({
        id: `${surface}/${item.id}@${width}`,
        kind: surface,
        item,
        width,
        path,
        parts: pagePartNames(index, item, width, shown),
        rev: `${item.rev[String(width)] ?? ""}:${theme}`,
        group,
      });
    }
  };
  if (surface === "screens") {
    const byId = new Map(index.screens.map((screen) => [screen.id, screen]));
    for (const group of index.groups)
      for (const id of group.screens) {
        const screen = byId.get(id);
        if (screen) add(screen, group.title);
      }
  } else {
    const byId = new Map(index.components.map((each) => [each.id, each]));
    for (const group of index.component_groups)
      for (const id of group.components) {
        const component = byId.get(id);
        if (component) add(component, group.title);
      }
  }
  return out;
}

/** Which widths the index has: desktop ones, phone ones. */
export function kitWidthKinds(index: KitIndex): {
  desktop: number[];
  phone: number[];
} {
  const all = new Set<number>();
  for (const screen of index.screens)
    for (const width of screen.widths) all.add(width);
  const sorted = [...all].sort((a, b) => b - a);
  return {
    desktop: sorted.filter((width) => width > PHONE_MAX_WIDTH),
    phone: sorted.filter((width) => width <= PHONE_MAX_WIDTH),
  };
}

/**
 * Each card's place, as src/canvas/kit-index.mjs's `gridPlacements` lays
 * out the static site, `--live` and a share: groups one under another; in a
 * group, a screen's widths side by side and screens left to right, a new
 * row when the next screen would pass `rowWidth` (the canvas fits its
 * width, so a row holds two screens at 1280 and 390).
 */
export function kitPlacements(
  cards: readonly {
    id: string;
    group: string;
    item: string;
    width: number;
    height?: number;
  }[],
  { gap = 80, screenGap = 200, groupGap = 320, rowWidth = 3800 } = {},
): Map<string, { x: number; y: number }> {
  type Unit = { group: string; item: string; cards: (typeof cards)[number][] };
  const units: Unit[] = [];
  for (const card of cards) {
    const last = units[units.length - 1];
    if (last && last.group === card.group && last.item === card.item)
      last.cards.push(card);
    else units.push({ group: card.group, item: card.item, cards: [card] });
  }
  const out = new Map<string, { x: number; y: number }>();
  let y = 0;
  let x = 0;
  let rowHeight = 0;
  let group: string | undefined;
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
      out.set(card.id, { x, y });
      x += card.width + gap;
      const height =
        card.height && card.height > 0 ? card.height : card.width * 0.625;
      rowHeight = Math.max(rowHeight, height);
    }
    x += screenGap - gap;
  }
  return out;
}

export type KitDoc =
  | { status: "loading" }
  /** `paper`: as a folder's page has it (`DocLoad`). */
  | { status: "ready"; html: string; paper: PlanPagePaper; rev: string }
  /** `reason`: what went wrong, when it says more than "could not load". */
  | { status: "error"; rev: string; reason?: string };

/**
 * Each card's document, by card id, from beside the index (`baseUrl`):
 * read a few at once, the `first` cards
 * (the one in view, the one opened) before the rest, and again only when a
 * card's revision changes, the old one staying on the canvas until then.
 */
export function useKitDocs(
  baseUrl: string,
  cards: readonly KitCard[],
  first: readonly (string | null | undefined)[] = [],
): { docs: Record<string, KitDoc>; retry: (card: KitCard) => void } {
  const [docs, setDocs] = useState<Record<string, KitDoc>>({});
  const asked = useRef<Record<string, string>>({});
  const tokens = useRef<Record<string, number>>({});
  const ranks = useRef<Map<string, number>>(new Map());
  ranks.current = planFetchRanks(
    cards.map((card) => card.id),
    first,
  );
  const [queue] = useState(() =>
    createPlanFetchQueue({
      concurrency: PLAN_FETCH_CONCURRENCY,
      rank: (key) => ranks.current.get(key) ?? Infinity,
    }),
  );
  // Pages in parts are joined and shown one at a time, the one in view first.
  const [turns] = useState(() =>
    createPageTurns({ rank: (key) => ranks.current.get(key) ?? Infinity }),
  );
  // Shared files that failed: the browser may have kept the answer.
  const failedParts = useRef(new Set<string>());
  // Counts Try again: one that stopped arriving is asked for again then.
  const tries = useRef(0);
  const reader = useMemo(
    () =>
      createPageReader({
        fetchPart: (name, signal) =>
          // Named by its content, so a copy the browser has is the file.
          fetch(new URL(partPath(name), baseUrl).href, {
            cache: failedParts.current.has(name) ? "reload" : "default",
            signal,
          }),
        partSource: () => tries.current,
      }),
    [baseUrl],
  );
  useEffect(() => {
    const held = tokens.current;
    return () => {
      for (const key of Object.keys(held)) held[key] = (held[key] ?? 0) + 1;
      asked.current = {};
      queue.clear();
    };
  }, [queue]);
  const load = useCallback(
    (card: KitCard, urgent: boolean) => {
      const { id, rev, path, parts } = card;
      asked.current[id] = rev;
      const token = (tokens.current[id] = (tokens.current[id] ?? 0) + 1);
      const current = () => tokens.current[id] === token;
      const settle = (next: KitDoc) => {
        if (current()) setDocs((held) => ({ ...held, [id]: next }));
      };
      setDocs((held) =>
        held[id]?.status === "ready"
          ? held
          : { ...held, [id]: { status: "loading" } },
      );
      queue.add(
        id,
        async () => {
          if (!current()) return;
          try {
            const url = new URL(parts ? storedPagePath(path) : path, baseUrl);
            url.searchParams.set("rev", rev);
            const fetchPage = (signal?: AbortSignal) =>
              fetch(url.href, { cache: "no-store", signal });
            let html: string;
            if (parts)
              html = await reader.open({
                fetchPage,
                parts,
                beforeJoin: async () => {
                  if (!(await turns.take(id, current)))
                    throw new Error("The page is no longer wanted");
                },
              });
            else {
              const response = await fetchPage();
              if (!response.ok) throw new Error(String(response.status));
              html = await response.text();
            }
            const paper = planPagePaper(html);
            settle({ status: "ready", html, paper, rev });
          } catch (error) {
            if (!(error instanceof PagePartsError)) {
              settle({ status: "error", rev });
              return;
            }
            if (error.part) failedParts.current.add(error.part);
            settle({ status: "error", rev, reason: error.message });
          }
        },
        { urgent },
      );
    },
    [queue, baseUrl, reader, turns],
  );
  useEffect(() => {
    for (const card of cards) {
      const before = asked.current[card.id];
      if (before === card.rev) continue;
      load(card, before !== undefined);
    }
  }, [cards, load]);
  const retry = useCallback(
    (card: KitCard) => {
      tries.current += 1;
      setDocs((held) => ({ ...held, [card.id]: { status: "loading" } }));
      load(card, true);
    },
    [load],
  );
  return { docs, retry };
}

/** "updated 2h ago" for an ISO time, or null. */
export function agoLabel(iso: string | undefined, now: number): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
