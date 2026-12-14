/**
 * The kit canvas viewer (#30659): a design kit's whole app on the plan
 * canvas, from its `canvas-index.json` (`design-kit canvas --kit`, or the
 * static site `design-kit canvas build --kit` writes).
 *
 * - The bar: the kit's name, branch and commit, a filter, and Share with
 *   your team (as on a folder's canvas).
 * - The controls: App Screens or Components, Both widths / Desktop / Phone,
 *   Light or Dark, the Global State (Default, Loading, Empty, Error: every
 *   state the kit captured), and the zoom.
 * - The canvas: each screen at each width, in its group's rows; a
 *   component's stories are its states. Every card's document holds all of
 *   its states (`data-kit-state="kitview:<state>"`), so the Global State
 *   switches each card in place, its live frame through the plan bridge
 *   (`cp-plan-set-kit-state`) and its Static Twin by rewriting its HTML,
 *   with nothing mounted again; a card without that state keeps its main
 *   one. Each card's own strip still switches it alone.
 *
 * A newer kit (the server's `kit` event) reads the index again and only the
 * cards whose revision changed read their document again; the view's pan
 * and zoom stay.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  PlanCanvas,
  usePlanCanvasView,
  type PlanCanvasPage,
} from "../src/PlanCanvas.tsx";
import { PlanSkeleton } from "../src/parts.tsx";
import { applyKitStatesToHtml } from "../src/kitStates.ts";
import { injectPlanBridge } from "../src/planBridge.ts";
import { planPagePaper } from "../src/shadowTwin.ts";
import { PageAlone } from "./App.tsx";
import { ShareControl } from "./Bar.tsx";
import { AlertIcon, CanvasMark, MaximizeIcon, XIcon } from "./icons.tsx";
import {
  agoLabel,
  indexUrl,
  kitCards,
  kitPlacements,
  kitWidthKinds,
  stateLabel,
  useKitDocs,
  useKitIndex,
  type KitCard,
  type KitIndex,
  type KitSurface,
  type KitTheme,
  type KitViewport,
} from "./kit.ts";
import type { ViewerConfig, ViewerPage, ViewerState } from "./model.ts";
import { ZoomControls } from "./Toolbar.tsx";

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en-US")} ${
    count === 1
      ? word
      : /[^aeiou]y$/.test(word)
        ? `${word.slice(0, -1)}ies`
        : `${word}s`
  }`;

/** A row of buttons of which one is pressed. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  testId,
  className = "",
}: {
  label: string;
  value: T;
  options: { value: T; words: string; title?: string }[];
  onChange: (value: T) => void;
  testId: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`cpv-segmented ${className}`}
      data-testid={testId}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="cpv-segment"
          aria-pressed={value === option.value}
          title={option.title}
          data-value={option.value}
          onClick={() => onChange(option.value)}
        >
          {option.words}
        </button>
      ))}
    </div>
  );
}

/** What the share control is given: the screens it uploads, by count. */
function shareState(index: KitIndex | null): ViewerState {
  const pages: ViewerPage[] = [];
  for (const screen of index?.screens ?? [])
    for (const width of screen.widths)
      pages.push({
        key: `${screen.id}@${width}.html`,
        kind: "html",
        title: screen.title,
        viewport: screen.viewports[String(width)] ?? null,
        placement: null,
        updatedAt: null,
        version: 1,
      });
  return {
    title: index?.title ?? "Design Kit",
    roots: [],
    layoutFile: "canvas.json",
    pages,
    skipped: [],
    warnings: [],
  };
}

export function KitApp({ config }: { config: ViewerConfig }) {
  const { load, share, retry: retryIndex, updatedAt } = useKitIndex(config);
  const index = load.status === "ready" ? load.index : null;
  const [surface, setSurface] = useState<KitSurface>("screens");
  const [viewport, setViewport] = useState<KitViewport>("both");
  const [theme, setTheme] = useState<KitTheme>("light");
  const [state, setState] = useState("default");
  const [search, setSearch] = useState("");
  const [alone, setAlone] = useState<string | null>(null);
  const [inView, setInView] = useState<string | null>(null);
  const [gapsDismissed, setGapsDismissed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The view fits again when the surface, the widths or the filter change;
  // a newer kit keeps where it is.
  const view = usePlanCanvasView(`${surface}|${viewport}|${search.trim()}`);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (index) document.title = `${index.title} · design kit`;
  }, [index]);

  const kinds = useMemo(
    () => (index ? kitWidthKinds(index) : { desktop: [], phone: [] }),
    [index],
  );
  const cards = useMemo(
    () => (index ? kitCards(index, { surface, viewport, search, theme }) : []),
    [index, surface, viewport, search, theme],
  );
  const base = useMemo(() => indexUrl(config), [config]);
  const { docs, retry } = useKitDocs(base, cards, [alone, inView]);

  const placements = useMemo(
    () =>
      kitPlacements(
        cards.map((card) => ({
          id: card.id,
          group: card.group,
          item: card.item.id,
          width: card.width,
          height: card.item.viewports[String(card.width)]?.height,
        })),
      ),
    [cards],
  );

  const pages: PlanCanvasPage[] = useMemo(
    () =>
      cards.map((card) => {
        const doc = docs[card.id];
        const ready = doc?.status === "ready" ? doc : null;
        const item = card.item;
        const main = item.main[String(card.width)] ?? item.states[0] ?? "";
        const states = item.rows[String(card.width)] ?? {};
        const shown = state in states ? state : main;
        const many = item.widths.length > 1;
        const path = "path" in item ? item.path : undefined;
        const gaps = "gaps" in item ? item.gaps.length : 0;
        // The card's group leads its meta, so a row of the layout says
        // which part of the app it is.
        const meta = [
          card.group,
          path ?? null,
          card.kind === "components" && "story_count" in item
            ? plural(item.story_count, "story")
            : null,
          gaps ? plural(gaps, "capture gap") : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          key: `${card.id}|${card.rev}|${ready ? "ready" : (doc?.status ?? "loading")}`,
          id: card.id,
          title: many ? `${item.title} · ${card.width}` : item.title,
          meta: meta || null,
          placement: placements.get(card.id) ?? null,
          viewport: item.viewports[String(card.width)] ?? {
            width: card.width,
          },
          ...(ready
            ? { html: ready.html, paper: planPagePaper(ready.html) }
            : {}),
          kitState: index ? { [index.state_group]: shown } : null,
          actions: (
            <button
              type="button"
              className="cpv-icon-button"
              aria-label={`Open ${item.title}`}
              title={`Open ${item.title}`}
              data-testid="canvas-open-page"
              onClick={() => setAlone(card.id)}
            >
              <MaximizeIcon />
            </button>
          ),
          render: (frame) => {
            if (ready)
              return (
                <iframe
                  ref={frame.ref}
                  style={{
                    ...frame.style,
                    ...frame.reveal,
                    ...planPagePaper(ready.html),
                  }}
                  onLoad={frame.onLoad}
                  title={item.title}
                  sandbox="allow-scripts"
                  srcDoc={injectPlanBridge(ready.html)}
                  referrerPolicy="no-referrer"
                  data-testid="canvas-frame"
                  data-key={card.id}
                />
              );
            return (
              <div
                style={frame.style}
                className="cpv-page-wait"
                data-testid={
                  doc?.status === "error"
                    ? "canvas-page-error"
                    : "canvas-page-loading"
                }
              >
                {doc?.status === "error" ? (
                  <div className="cpv-page-error">
                    <p>Couldn't load {item.title}</p>
                    <button
                      type="button"
                      className="cpv-button cpv-button--small"
                      onClick={() => retry(card)}
                    >
                      Try again
                    </button>
                  </div>
                ) : (
                  <PlanSkeleton />
                )}
              </div>
            );
          },
        };
      }),
    [cards, docs, placements, state, index, retry],
  );

  const states = index?.states ?? ["default"];
  const aloneCard: KitCard | undefined = alone
    ? cards.find((card) => card.id === alone)
    : undefined;
  const aloneDoc = aloneCard ? docs[aloneCard.id] : undefined;
  const count =
    surface === "screens"
      ? (index?.counts.screens ?? 0)
      : (index?.counts.components ?? 0);
  const ago = agoLabel(index?.kit_built_at ?? index?.built_at, now);
  const justUpdated = updatedAt !== null && now - updatedAt < 60_000;

  const onSearch = useCallback((value: string) => setSearch(value), []);
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <div
      className="cpv-app cpv-kit"
      data-mode={config.mode}
      data-kit-surface={surface}
    >
      <header className="cpv-bar cpv-kit-bar" data-testid="canvas-bar">
        <CanvasMark />
        <strong className="cpv-name">Design Kit</strong>
        <span
          className="cpv-kit-chip cpv-kit-title"
          title={index?.title}
          data-testid="kit-title"
        >
          {index?.title ?? "…"}
        </span>
        {index?.branch ? (
          <span
            className="cpv-kit-chip cpv-kit-branch cpv-mono"
            title={index.branch}
            data-testid="kit-branch"
          >
            {index.branch}
          </span>
        ) : null}
        {index ? (
          <span
            className={`cpv-kit-status${justUpdated ? " cpv-kit-status--new" : ""}`}
            data-testid="kit-status"
            title={`Kit of ${index.sha}${index.kit_built_at ? `, captured ${index.kit_built_at}` : ""}`}
          >
            <span className="cpv-kit-dot" aria-hidden="true" />
            <span className="cpv-kit-status-text">
              {index.sha.slice(0, 7)}
              <span className="cpv-wide">
                {" "}
                · {plural(index.counts.screens, "screen")}
              </span>
              {justUpdated ? " · updated just now" : ago ? ` · ${ago}` : ""}
            </span>
          </span>
        ) : null}
        <span className="cpv-spacer" />
        <input
          ref={searchRef}
          type="search"
          className="cpv-input cpv-kit-search"
          placeholder={`Filter ${plural(count, surface === "screens" ? "screen" : "component")}…`}
          aria-label="Filter screens"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          data-testid="kit-search"
        />
        {config.canShare === false ? null : (
          <ShareControl
            config={config}
            state={shareState(index)}
            status={share}
          />
        )}
      </header>
      <div className="cpv-kitbar" data-testid="kit-controls">
        <Segmented
          label="Surface"
          testId="kit-surface"
          className="cpv-kit-surface"
          value={surface}
          onChange={setSurface}
          options={[
            {
              value: "screens",
              words: `App Screens (${(index?.counts.screens ?? 0).toLocaleString("en-US")})`,
            },
            {
              value: "components",
              words: `Components (${(index?.counts.components ?? 0).toLocaleString("en-US")})`,
            },
          ]}
        />
        {kinds.desktop.length && kinds.phone.length ? (
          <Segmented
            label="Widths"
            testId="kit-viewport"
            className="cpv-kit-viewport"
            value={viewport}
            onChange={setViewport}
            options={[
              { value: "both", words: "Both widths" },
              {
                value: "desktop",
                words:
                  kinds.desktop.length === 1
                    ? `Desktop ${kinds.desktop[0]}`
                    : "Desktop",
              },
              {
                value: "phone",
                words:
                  kinds.phone.length === 1
                    ? `Phone ${kinds.phone[0]}`
                    : "Phone",
              },
            ]}
          />
        ) : null}
        <Segmented
          label="Theme"
          testId="kit-theme"
          className="cpv-kit-theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "light", words: "Light" },
            { value: "dark", words: "Dark" },
          ]}
        />
        <span className="cpv-spacer cpv-kit-gap" />
        <div className="cpv-kit-states">
          <span className="cpv-kit-label" id="cpv-kit-state-label">
            Global state
          </span>
          <div className="cpv-kit-rail">
            <Segmented
              label="Global state"
              testId="kit-state"
              value={state}
              onChange={setState}
              options={states.map((each) => ({
                value: each,
                words: stateLabel(each),
                title: `Show every screen ${stateLabel(each).toLowerCase()} where it was captured`,
              }))}
            />
          </div>
        </div>
        <div className="cpv-kit-zoom">
          <ZoomControls canvas={view} />
        </div>
      </div>
      {index && index.counts.gaps > 0 && !gapsDismissed ? (
        <div className="cpv-banners" data-testid="canvas-banners">
          <div className="cpv-banner" role="status" data-testid="kit-gaps">
            <AlertIcon />
            <span>
              {plural(index.counts.gaps, "capture")} failed on commit{" "}
              {index.sha.slice(0, 7)}
              <span className="cpv-wide">
                ; the screens that captured are shown
                {index.gaps[0]
                  ? ` (first: ${index.gaps[0].id}, ${index.gaps[0].reason})`
                  : ""}
              </span>
              .
            </span>
            <button
              type="button"
              className="cpv-icon-button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => setGapsDismissed(true)}
            >
              <XIcon />
            </button>
          </div>
        </div>
      ) : null}
      <main className="cpv-stage">
        {load.status === "error" ? (
          <div className="cpv-empty" data-testid="kit-error">
            <p className="cpv-panel-title">Couldn't load this kit canvas</p>
            <p className="cpv-muted">
              {config.kit?.index ?? "canvas-index.json"}: {load.message}.{" "}
              {config.mode === "live"
                ? "Check the terminal that runs design-kit canvas --kit."
                : "Build this site again with design-kit canvas build --kit <kit folder> --out <folder>."}
            </p>
            <button
              type="button"
              className="cpv-button cpv-button--small"
              onClick={retryIndex}
            >
              Try again
            </button>
          </div>
        ) : load.status === "loading" ? (
          <div className="cpv-empty" data-testid="kit-loading">
            <PlanSkeleton />
          </div>
        ) : cards.length === 0 ? (
          <div className="cpv-empty" data-testid="canvas-empty">
            <p className="cpv-panel-title">
              {search.trim()
                ? `Nothing matches “${search.trim()}”`
                : surface === "screens"
                  ? "No screens in this kit yet"
                  : "No components in this kit"}
            </p>
            <p className="cpv-muted">
              {search.trim()
                ? "Clear the filter to see every screen."
                : surface === "screens"
                  ? "List your app's pages in design-kit.config.json and run design-kit capture pages."
                  : "Add a stories section to design-kit.config.json and run design-kit capture stories."}
            </p>
          </div>
        ) : (
          <PlanCanvas view={view} pages={pages} onPageInView={setInView} />
        )}
      </main>
      {aloneCard ? (
        <PageAlone
          page={{
            key: aloneCard.id,
            kind: "html",
            title: aloneCard.item.title,
            viewport: aloneCard.item.viewports[String(aloneCard.width)] ?? null,
            placement: null,
            updatedAt: null,
            version: 1,
          }}
          doc={
            aloneDoc?.status === "ready" && index
              ? {
                  status: "ready",
                  // Opened alone in the state the canvas shows it in.
                  html: applyKitStatesToHtml(aloneDoc.html, {
                    [index.state_group]:
                      state in
                      (aloneCard.item.rows[String(aloneCard.width)] ?? {})
                        ? state
                        : (aloneCard.item.main[String(aloneCard.width)] ?? ""),
                  }),
                  version: 1,
                }
              : { status: "loading" }
          }
          onClose={() => setAlone(null)}
        />
      ) : null}
    </div>
  );
}
