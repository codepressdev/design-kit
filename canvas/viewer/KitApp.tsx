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
 *
 * Native iOS screens (#31100) are Static Twins at rest. On a live-capable
 * server (`config.iosLive`), a `Simulators: N/M` pill shows Terminal's pool
 * (its leases and Stop live in its popover, a banner when it is full), and
 * each iOS card's ▶ Live (or a double-click on it) opens it in a pooled
 * simulator over its Static Twin (`IosLiveTile`); the theme and Global
 * State follow onto it, and Stop draws its Static Twin again from the last
 * picture. A static site and the hosted app show no Live control.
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
import type { DocLoad } from "./data.ts";
import { ShareControl } from "./Bar.tsx";
import {
  AlertIcon,
  CanvasMark,
  HomeIcon,
  MaximizeIcon,
  PlayIcon,
  SmartphoneIcon,
  XIcon,
} from "./icons.tsx";
import { IosLiveTile } from "./IosLiveTile.tsx";
import {
  iosDeviceName,
  kitHasIos,
  poolSummary,
  pressIosHome,
  useIosLive,
  type IosLive,
} from "./iosLive.ts";
import { Popover } from "./popover.tsx";
import {
  agoLabel,
  indexUrl,
  kitCards,
  type KitScreen,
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
  const {
    load,
    share,
    retry: retryIndex,
    updatedAt,
    liveEvent,
  } = useKitIndex(config);
  const index = load.status === "ready" ? load.index : null;
  const [surface, setSurface] = useState<KitSurface>("screens");
  const [viewport, setViewport] = useState<KitViewport>("both");
  const [theme, setTheme] = useState<KitTheme>("light");
  const [state, setState] = useState("default");
  const [search, setSearch] = useState("");
  const [alone, setAlone] = useState<string | null>(null);
  const [inView, setInView] = useState<string | null>(null);
  // Every card on screen: read and shown before a nearer one that is off it.
  const [shown, setShown] = useState<string[]>([]);
  const [gapsDismissed, setGapsDismissed] = useState(false);
  const [poolOpen, setPoolOpen] = useState(false);
  const [fullDismissed, setFullDismissed] = useState(false);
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

  const ios = useIosLive({ config, index, liveEvent, theme, state });
  const liveReady = ios.enabled && ios.status?.available === true;
  const poolFull =
    liveReady &&
    (ios.status?.max ?? 0) > 0 &&
    (ios.status?.active ?? 0) >= (ios.status?.max ?? 0);
  useEffect(() => {
    if (!poolFull) setFullDismissed(false);
  }, [poolFull]);

  const kinds = useMemo(
    () => (index ? kitWidthKinds(index) : { desktop: [], phone: [] }),
    [index],
  );
  const cards = useMemo(
    () => (index ? kitCards(index, { surface, viewport, search, theme }) : []),
    [index, surface, viewport, search, theme],
  );
  const base = useMemo(() => indexUrl(config), [config]);
  const { docs, retry } = useKitDocs(base, cards, [alone, inView, ...shown]);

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
        const screenIos =
          card.kind === "screens" ? (item as KitScreen).ios : undefined;
        const twin = screenIos ? ios.twins[card.id] : undefined;
        // A snap-back is this card's newest picture in its theme and state.
        const snapped =
          twin && twin.theme === theme && twin.state === shown ? twin : null;
        const { html, paper } = snapped ?? ready ?? {};
        const tile = screenIos ? ios.tiles[card.id] : undefined;
        const meta = [
          card.group,
          screenIos ? "ios" : null,
          screenIos?.url ?? path ?? null,
          card.kind === "components" && "story_count" in item
            ? plural(item.story_count, "story")
            : null,
          gaps ? plural(gaps, "capture gap") : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const liveButton =
          screenIos && liveReady ? (
            <button
              type="button"
              className="cpv-icon-button cpv-live-button"
              aria-pressed={Boolean(tile && tile.phase !== "error")}
              aria-label={
                tile && tile.phase !== "error"
                  ? `Stop live ${item.title}`
                  : `Open ${item.title} live in a simulator`
              }
              title={
                tile && tile.phase !== "error"
                  ? "Stop the live simulator (Escape)"
                  : `Live: open in a pooled ${iosDeviceName(item as KitScreen)} (or double-click the screen)`
              }
              data-testid="ios-live-toggle"
              data-live={tile?.phase}
              onClick={() =>
                tile && tile.phase !== "error"
                  ? ios.stop(card.id)
                  : startLive(ios, card, theme, shown)
              }
            >
              {tile && tile.phase !== "error" ? (
                <span className="cpv-live-dot" aria-hidden="true" />
              ) : (
                <PlayIcon />
              )}
              <span className="cpv-live-word">Live</span>
            </button>
          ) : null;
        return {
          key: `${card.id}|${card.rev}|${snapped ? snapped.rev : ready ? "ready" : (doc?.status ?? "loading")}`,
          id: card.id,
          title: `${many ? `${item.title} · ${card.width}` : item.title}${screenIos ? " · iOS" : ""}`,
          meta: meta || null,
          placement: placements.get(card.id) ?? null,
          viewport: item.viewports[String(card.width)] ?? {
            width: card.width,
          },
          ...(html ? { html, paper } : {}),
          ...(tile ? { pinnedLive: true } : {}),
          kitState: index ? { [index.state_group]: shown } : null,
          actions: (
            <>
              {liveButton}
              {tile?.phase === "live" ? (
                // On a touch screen the tile's own bar is too small to
                // press at canvas zoom: Home is in the card's menu too.
                <button
                  type="button"
                  className="cpv-icon-button cpv-touch-only"
                  aria-label={`Home on ${item.title}'s simulator`}
                  title="Home"
                  data-testid="ios-live-menu-home"
                  onClick={() => pressIosHome(card.id)}
                >
                  <HomeIcon />
                </button>
              ) : null}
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
            </>
          ),
          render: (frame) => {
            if (html) {
              const iframe = (
                <iframe
                  ref={frame.ref}
                  style={{
                    ...frame.style,
                    ...frame.reveal,
                    ...paper,
                  }}
                  onLoad={frame.onLoad}
                  title={item.title}
                  sandbox="allow-scripts"
                  srcDoc={injectPlanBridge(html)}
                  referrerPolicy="no-referrer"
                  data-testid="canvas-frame"
                  data-key={card.id}
                  data-snapback={snapped ? snapped.rev : undefined}
                />
              );
              if (!tile) return iframe;
              return (
                <IosLiveTile
                  tile={tile}
                  token={config.writeToken ?? ""}
                  width={frame.style.width}
                  height={frame.style.height}
                  onStop={() => ios.stop(card.id)}
                  onDismiss={() => ios.dismiss(card.id)}
                  onEnded={(message) => ios.ended(card.id, message)}
                >
                  {iframe}
                </IosLiveTile>
              );
            }
            return (
              <div
                style={frame.style}
                className="cpv-page-wait cpv-page-wait--kit"
                data-testid={
                  doc?.status === "error"
                    ? "canvas-page-error"
                    : "canvas-page-loading"
                }
              >
                {doc?.status === "error" ? (
                  <div className="cpv-page-error cpv-page-error--kit">
                    <p>Couldn't load {item.title}</p>
                    {doc.reason ? (
                      <p className="cpv-page-error-reason">{doc.reason}</p>
                    ) : null}
                    <button
                      type="button"
                      className="cpv-button cpv-button--primary"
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
    [
      cards,
      docs,
      placements,
      state,
      index,
      retry,
      ios,
      liveReady,
      theme,
      config.writeToken,
    ],
  );

  // A double-click on an iOS screen opens it live (a native listener: the
  // canvas keeps a page's double-click to itself).
  const stage = useRef<HTMLElement>(null);
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const liveRef = useRef({ ios, liveReady, theme, state });
  liveRef.current = { ios, liveReady, theme, state };
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onDouble = (event: MouseEvent) => {
      const now = liveRef.current;
      if (!now.liveReady) return;
      const box = (event.target as Element | null)?.closest?.(
        "[data-page-key]",
      );
      if (!box || (event.target as Element).closest(".cpv-ios-tile")) return;
      const id = box.getAttribute("data-page-key")?.split("|")[0];
      const card = cardsRef.current.find((each) => each.id === id);
      if (!card || card.kind !== "screens" || !(card.item as KitScreen).ios)
        return;
      if (now.ios.tiles[card.id]?.phase === "live") return;
      const rows = card.item.rows[String(card.width)] ?? {};
      const main =
        card.item.main[String(card.width)] ?? card.item.states[0] ?? "";
      startLive(now.ios, card, now.theme, now.state in rows ? now.state : main);
    };
    element.addEventListener("dblclick", onDouble, true);
    return () => element.removeEventListener("dblclick", onDouble, true);
  }, []);

  const states = index?.states ?? ["default"];
  const aloneCard: KitCard | undefined = alone
    ? cards.find((card) => card.id === alone)
    : undefined;
  const aloneDoc = aloneCard ? docs[aloneCard.id] : undefined;
  // Opened alone in the state the canvas shows it in.
  const aloneState = !aloneCard
    ? ""
    : state in (aloneCard.item.rows[String(aloneCard.width)] ?? {})
      ? state
      : (aloneCard.item.main[String(aloneCard.width)] ?? "");
  const stateGroup = index?.state_group;
  const aloneLoad = useMemo((): DocLoad => {
    if (aloneDoc?.status === "error")
      return { status: "error", version: 1, reason: aloneDoc.reason };
    if (aloneDoc?.status !== "ready" || stateGroup === undefined)
      return { status: "loading" };
    const html = applyKitStatesToHtml(aloneDoc.html, {
      [stateGroup]: aloneState,
    });
    return { status: "ready", html, paper: planPagePaper(html), version: 1 };
  }, [aloneDoc, stateGroup, aloneState]);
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
        {index && kitHasIos(index) ? (
          <SimulatorPill
            ios={ios}
            mode={config.mode}
            hosted={!config.iosLive}
            open={poolOpen}
            onOpenChange={setPoolOpen}
            titleOf={(screenId) =>
              index.screens.find((screen) => screen.id === screenId)?.title ??
              screenId
            }
          />
        ) : null}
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
      {poolFull && !fullDismissed && ios.status ? (
        <div className="cpv-banners" data-testid="ios-pool-banners">
          <div
            className="cpv-banner cpv-banner--warn"
            role="status"
            data-testid="ios-pool-full"
          >
            <AlertIcon />
            <span>
              <strong>
                Simulator pool full ({ios.status.active}/{ios.status.max}):
              </strong>{" "}
              {poolSummary(
                ios.status,
                (screenId) =>
                  index?.screens.find((screen) => screen.id === screenId)
                    ?.title ?? screenId,
              )}
              .
              <span className="cpv-wide">
                {" "}
                {ios.status.leases.some((lease) => lease.mine)
                  ? "Stop a live tile or wait for an agent lease to open another live simulator."
                  : "Wait for an agent lease to end to open a live simulator."}
              </span>
            </span>
            <button
              type="button"
              className="cpv-button cpv-button--small"
              onClick={() => setPoolOpen(true)}
              data-testid="ios-pool-view"
            >
              View leases
            </button>
            <button
              type="button"
              className="cpv-icon-button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => setFullDismissed(true)}
            >
              <XIcon />
            </button>
          </div>
        </div>
      ) : null}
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
      <main className="cpv-stage" ref={stage}>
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
          <PlanCanvas
            view={view}
            pages={pages}
            onPageInView={setInView}
            onPagesInView={setShown}
          />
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
          doc={aloneLoad}
          onRetry={() => retry(aloneCard)}
          onClose={() => setAlone(null)}
        />
      ) : null}
    </div>
  );
}

/** Starts a card live, in the theme and state it is shown in. */
function startLive(
  ios: IosLive,
  card: KitCard,
  theme: KitTheme,
  state: string,
) {
  const screen = card.item as KitScreen;
  ios.start(
    {
      cardId: card.id,
      screenId: screen.id,
      width: card.width,
      deviceName: iosDeviceName(screen),
    },
    { theme, state },
  );
}

/**
 * The bar's `Simulators: N/M` pill (`N/M` on a phone): Terminal's pool, its
 * leases and Stop live in its popover; warning-toned when the pool is full.
 * Off (no Terminal, no simulator) it says so; on a static site or the
 * hosted app it says live simulators are local only.
 */
function SimulatorPill({
  ios,
  mode,
  hosted,
  open,
  onOpenChange,
  titleOf,
}: {
  ios: IosLive;
  mode: ViewerConfig["mode"];
  hosted: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleOf: (screenId: string) => string;
}) {
  if (mode !== "live")
    return (
      <span
        className="cpv-sim-pill cpv-sim-pill--muted"
        data-testid="ios-sim-pill"
        data-tone="static"
        title="These iOS screens are Static Twins. Run design-kit canvas --kit on a machine with CodePress Terminal to open one live in a simulator."
      >
        <SmartphoneIcon />
        <span className="cpv-sim-words">Live simulator: local only</span>
      </span>
    );
  if (hosted)
    return (
      <span
        className="cpv-sim-pill cpv-sim-pill--muted"
        data-testid="ios-sim-pill"
        data-tone="off"
        title="This canvas was started with --no-simulators: iOS screens are Static Twins."
      >
        <SmartphoneIcon />
        <span className="cpv-sim-words">Live simulator: off</span>
      </span>
    );
  const status = ios.status;
  if (!status) return null;
  const full =
    status.available && status.max > 0 && status.active >= status.max;
  const tone = !status.available ? "off" : full ? "full" : "ok";
  const mine = status.leases.some((lease) => lease.mine);
  const label = status.available
    ? `Simulators: ${status.active} of ${status.max} in use`
    : `Live simulators off: ${status.message ?? ""}`;
  return (
    <Popover
      label={label}
      testId="ios-sim-pill"
      triggerClassName={`cpv-sim-pill cpv-sim-pill--${tone}`}
      panelClassName="cpv-sim-panel"
      open={open}
      onOpenChange={onOpenChange}
      fixed
      trigger={() =>
        status.available ? (
          <>
            <span className="cpv-sim-dot" aria-hidden="true" />
            <span className="cpv-sim-words">Simulators:</span>
            <span className="cpv-sim-count" data-testid="ios-sim-count">
              {status.active}/{status.max}
            </span>
            <span className="cpv-sim-active">active</span>
          </>
        ) : (
          <>
            <SmartphoneIcon />
            <span className="cpv-sim-words">Live simulator: off</span>
          </>
        )
      }
    >
      {(close) => (
        <div className="cpv-sim-body">
          <p className="cpv-panel-title">Simulator pool</p>
          {status.available ? (
            <p className="cpv-muted">
              {status.active} of {status.max} simulators in use on this machine.
              Agents' leases are never taken over.
            </p>
          ) : (
            <p className="cpv-muted">{status.message}</p>
          )}
          {status.leases.length ? (
            <ul className="cpv-sim-list" data-testid="ios-sim-leases">
              {status.leases.map((lease, at) => (
                <li key={`${lease.owner}-${lease.tabId ?? lease.cardId ?? at}`}>
                  <span
                    className={`cpv-sim-dot${lease.owner === "agent" ? " cpv-sim-dot--agent" : ""}`}
                    aria-hidden="true"
                  />
                  <span className="cpv-sim-lease">
                    <strong>{lease.deviceName}</strong>
                    <span className="cpv-muted">
                      {lease.owner === "agent"
                        ? `Agent tab${lease.tabId ? ` ${lease.tabId}` : ""}`
                        : lease.mine
                          ? `Live here · ${lease.screenId ? titleOf(lease.screenId) : "a screen"}`
                          : `Another canvas${lease.screenId ? ` · ${lease.screenId}` : ""}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : status.available ? (
            <p className="cpv-muted">No simulator is in use.</p>
          ) : null}
          {mine ? (
            <button
              type="button"
              className="cpv-button cpv-button--small"
              data-testid="ios-sim-stop-all"
              onClick={() => {
                ios.stopAll();
                close();
              }}
            >
              Stop live
            </button>
          ) : null}
        </div>
      )}
    </Popover>
  );
}
