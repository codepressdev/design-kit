/**
 * Live iOS tiles' state in the kit canvas viewer (#31100): the simulator
 * pool's status, each card's live tile, and each card's snap-back Static
 * Twin, through the canvas server's `/_canvas/ios-live/*` (src/canvas/
 * ios-live.mjs), which alone talks to Terminal.
 *
 * Nothing is asked unless the server offers live tiles (`config.iosLive`,
 * never on a static site or a share) and the kit has an iOS screen. At rest
 * no stream is open: a card's stream opens only once it is live.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { planPagePaper, type PlanPagePaper } from "../src/shadowTwin.ts";
import type { KitIndex, KitScreen, KitTheme } from "./kit.ts";
import type { ViewerConfig } from "./model.ts";

export const IOS_LIVE_BASE = "/_canvas/ios-live";
/** The subprotocols a tile's stream offers: its own, and the write token. */
export const CANVAS_LIVE_PROTOCOL = "codepress.canvas-live.v1";
export const CANVAS_TOKEN_PROTOCOL_PREFIX = "codepress.canvas-token.";
/** How often the pool is read while the page is shown. */
export const IOS_STATUS_POLL_MS = 15_000;

/** #31100: a card's Home pressed outside its tile (the touch "⋯" menu):
 *  the tile holding that card's stream sends it. `detail` is the card id. */
export const IOS_HOME_EVENT = "cpv-ios-home";

export function pressIosHome(cardId: string): void {
  window.dispatchEvent(new CustomEvent(IOS_HOME_EVENT, { detail: cardId }));
}

export interface IosLease {
  deviceName: string;
  owner: "canvas" | "agent";
  screenId?: string;
  tabId?: string;
  mine: boolean;
  cardId?: string;
}

export interface IosLiveStatus {
  available: boolean;
  reason?: string;
  message?: string;
  active: number;
  max: number;
  leases: IosLease[];
  tiles: {
    cardId: string;
    sessionId: string;
    screenId: string;
    deviceName: string;
    theme: KitTheme;
    state: string;
  }[];
  maxTiles: number;
}

export type IosTilePhase = "attaching" | "live" | "stopping" | "error";

export interface IosHolder {
  kind?: string;
  tabId?: string;
  tab?: string;
  screenId?: string;
}

export interface IosTile {
  cardId: string;
  phase: IosTilePhase;
  deviceName: string;
  theme: KitTheme;
  state: string;
  sessionId?: string;
  /** The stream's path on this server. */
  stream?: string;
  warnings?: string[];
  /** Why it is not live (phase "error"). */
  message?: string;
  code?: string;
  holder?: IosHolder | null;
  /** When it went live here: a status read older than that is not news. */
  since?: number;
  screenId?: string;
  width?: number;
}

/** How long a tile just started or stopped ignores the pool's other word. */
const SETTLE_MS = 5_000;

export interface IosTwin {
  cardId: string;
  theme: KitTheme;
  state: string;
  rev: string;
  html: string;
  /** What it is drawn on, worked out once as it is read. */
  paper: PlanPagePaper;
}

/** As the server says it. */
type SaidTwin = Omit<IosTwin, "paper">;

/** What a card that can go live gives `start`. */
export interface IosCardRef {
  cardId: string;
  screenId: string;
  width: number;
  deviceName: string;
}

/** A card id's width (`screens/home@393` → 393). */
export function cardWidth(cardId: string): number | undefined {
  const match = /@(\d+)$/.exec(cardId);
  return match ? Number(match[1]) : undefined;
}

/** Whether a kit has any native iOS screen. */
export function kitHasIos(index: KitIndex | null): boolean {
  return Boolean(index?.screens.some((screen) => screen.ios?.bundle_id));
}

/** The device a screen was captured on, for "Acquiring warm iPhone 16 Pro…". */
export function iosDeviceName(screen: KitScreen): string {
  return screen.ios?.device || "iOS simulator";
}

/** A refusal in one short sentence, naming who holds the simulator. */
export function iosRefusalText(body: {
  error?: string;
  code?: string;
  holder?: IosHolder | null;
}): string {
  if (body.code === "device_busy") {
    const holder = body.holder;
    if (holder?.kind === "agent")
      return `Simulator busy: an agent${holder.tab ? ` in tab “${holder.tab}”` : holder.tabId ? ` (tab ${holder.tabId})` : ""} holds it. The Static Twin stays; try again once it is let go.`;
    if (holder?.kind === "canvas")
      return `Simulator busy: another live tile${holder.screenId ? ` (${holder.screenId})` : ""} holds it.`;
  }
  if (body.code === "simulator_disabled")
    return "Live simulators are off in Terminal's settings.";
  if (body.code === "no_device")
    return "No iOS simulator is free yet; try again in a moment.";
  return body.error || "The live simulator could not start.";
}

/** "Simulators: 1/4" words for the pool, by a lease's owner. */
export function poolSummary(
  status: IosLiveStatus,
  titleOf: (screenId: string) => string = (screenId) => screenId,
): string {
  const agents = status.leases.filter((lease) => lease.owner === "agent");
  const tiles = status.leases.filter((lease) => lease.owner === "canvas");
  const parts: string[] = [];
  if (agents.length)
    parts.push(
      `${agents.length} leased by agent tab${agents.length === 1 ? "" : "s"}`,
    );
  if (tiles.length)
    parts.push(
      `${tiles.length} live tile${tiles.length === 1 ? "" : "s"}${
        tiles[0]?.screenId && tiles.length === 1
          ? ` on ${titleOf(tiles[0].screenId)}`
          : ""
      }`,
    );
  return parts.join(", ");
}

async function api<T>(
  config: ViewerConfig,
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; body: T }> {
  const response = await fetch(`${IOS_LIVE_BASE}/${path}`, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    headers: {
      "x-canvas-token": config.writeToken ?? "",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let parsed: T;
  try {
    parsed = (await response.json()) as T;
  } catch {
    parsed = {} as T;
  }
  return { ok: response.ok, status: response.status, body: parsed };
}

export interface IosLive {
  /** Live tiles are offered here: a live server, an iOS kit. */
  enabled: boolean;
  status: IosLiveStatus | null;
  tiles: Record<string, IosTile>;
  twins: Record<string, IosTwin>;
  start: (card: IosCardRef, view: { theme: KitTheme; state: string }) => void;
  stop: (cardId: string) => void;
  stopAll: () => void;
  /** Takes away a tile's notice (busy, ended). */
  dismiss: (cardId: string) => void;
  /** The tile's stream ended on Terminal's side. */
  ended: (cardId: string, message?: string) => void;
}

export function useIosLive({
  config,
  index,
  liveEvent,
  theme,
  state,
}: {
  config: ViewerConfig;
  index: KitIndex | null;
  liveEvent: { seq: number; data: unknown } | null;
  theme: KitTheme;
  state: string;
}): IosLive {
  const enabled =
    config.mode === "live" && config.iosLive === true && kitHasIos(index);
  const [status, setStatus] = useState<IosLiveStatus | null>(null);
  const [tiles, setTiles] = useState<Record<string, IosTile>>({});
  const [twins, setTwins] = useState<Record<string, IosTwin>>({});
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const stoppedAt = useRef(new Map<string, number>());
  const twinsRef = useRef(twins);
  twinsRef.current = twins;

  const put = useCallback((cardId: string, tile: IosTile | null) => {
    setTiles((held) => {
      const next = { ...held };
      if (tile) next[cardId] = tile;
      else delete next[cardId];
      return next;
    });
  }, []);

  const takeStatus = useCallback((next: IosLiveStatus) => {
    setStatus(next);
    // A tile this page did not start (a reload, another window) is shown
    // live too; one the server no longer holds is over.
    setTiles((held) => {
      let changed = false;
      const out = { ...held };
      const known = new Set(next.tiles.map((tile) => tile.cardId));
      const now = Date.now();
      for (const tile of next.tiles)
        if (
          !out[tile.cardId] &&
          now - (stoppedAt.current.get(tile.cardId) ?? 0) > SETTLE_MS
        ) {
          out[tile.cardId] = {
            cardId: tile.cardId,
            phase: "live",
            sessionId: tile.sessionId,
            screenId: tile.screenId,
            width: cardWidth(tile.cardId),
            deviceName: tile.deviceName,
            theme: tile.theme,
            state: tile.state,
            stream: `${IOS_LIVE_BASE}/stream/${encodeURIComponent(tile.sessionId)}`,
            since: now,
          };
          changed = true;
        }
      for (const [cardId, tile] of Object.entries(out))
        if (
          tile.phase === "live" &&
          !known.has(cardId) &&
          now - (tile.since ?? 0) > SETTLE_MS
        ) {
          delete out[cardId];
          changed = true;
        }
      return changed ? out : held;
    });
  }, []);

  const readStatus = useCallback(async () => {
    try {
      const answer = await api<IosLiveStatus>(config, "status");
      if (answer.ok) takeStatus(answer.body);
    } catch {
      // The next read says it again.
    }
  }, [config, takeStatus]);

  // Every snap-back is kept here, so none is without its paper.
  const keepTwin = useCallback((cardId: string, said: SaidTwin) => {
    const twin = { ...said, paper: planPagePaper(said.html) };
    setTwins((held) => ({ ...held, [cardId]: twin }));
  }, []);

  const readTwin = useCallback(
    async (cardId: string) => {
      try {
        const answer = await api<SaidTwin>(
          config,
          `twin?card=${encodeURIComponent(cardId)}`,
        );
        if (answer.ok && answer.body.html) keepTwin(cardId, answer.body);
      } catch {
        // Its kit document stays.
      }
    },
    [config, keepTwin],
  );

  // Read at once, then while the page is shown.
  useEffect(() => {
    if (!enabled) return;
    void readStatus();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void readStatus();
    }, IOS_STATUS_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void readStatus();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, readStatus]);

  // The server's word that the pool changed, or a card snapped back.
  useEffect(() => {
    if (!enabled || !liveEvent) return;
    const data = liveEvent.data as {
      status?: IosLiveStatus;
      twin?: { cardId: string; rev: string };
    };
    if (data?.status) takeStatus(data.status);
    const twin = data?.twin;
    if (twin && twinsRef.current[twin.cardId]?.rev !== twin.rev)
      void readTwin(twin.cardId);
  }, [enabled, liveEvent, takeStatus, readTwin]);

  const start = useCallback(
    (card: IosCardRef, view: { theme: KitTheme; state: string }) => {
      const held = tilesRef.current[card.cardId];
      if (held && (held.phase === "live" || held.phase === "attaching")) return;
      put(card.cardId, {
        cardId: card.cardId,
        phase: "attaching",
        screenId: card.screenId,
        width: card.width,
        deviceName: card.deviceName,
        theme: view.theme,
        state: view.state,
      });
      void (async () => {
        try {
          const answer = await api<{
            sessionId?: string;
            deviceName?: string;
            stream?: string;
            warnings?: string[];
            replaced?: string;
            error?: string;
            code?: string;
            holder?: IosHolder | null;
          }>(config, "attach", {
            cardId: card.cardId,
            screenId: card.screenId,
            width: card.width,
            theme: view.theme,
            state: view.state,
          });
          if (!answer.ok || !answer.body.sessionId) {
            put(card.cardId, {
              cardId: card.cardId,
              phase: "error",
              deviceName: card.deviceName,
              theme: view.theme,
              state: view.state,
              message: iosRefusalText(answer.body),
              code: answer.body.code,
              holder: answer.body.holder ?? null,
            });
            void readStatus();
            return;
          }
          const replaced = answer.body.replaced;
          setTiles((before) => {
            const next = { ...before };
            if (replaced && replaced !== card.cardId) delete next[replaced];
            next[card.cardId] = {
              cardId: card.cardId,
              phase: "live",
              screenId: card.screenId,
              width: card.width,
              sessionId: answer.body.sessionId,
              deviceName: answer.body.deviceName ?? card.deviceName,
              stream: answer.body.stream,
              warnings: answer.body.warnings ?? [],
              theme: view.theme,
              state: view.state,
              since: Date.now(),
            };
            return next;
          });
        } catch {
          put(card.cardId, {
            cardId: card.cardId,
            phase: "error",
            deviceName: card.deviceName,
            theme: view.theme,
            state: view.state,
            message:
              "This canvas's server could not be reached. Check the terminal that runs design-kit canvas --kit.",
          });
        }
      })();
    },
    [config, put, readStatus],
  );

  const stop = useCallback(
    (cardId: string) => {
      const held = tilesRef.current[cardId];
      if (!held) return;
      if (held.phase === "error") {
        put(cardId, null);
        return;
      }
      stoppedAt.current.set(cardId, Date.now());
      put(cardId, { ...held, phase: "stopping" });
      void (async () => {
        try {
          const answer = await api<{ detached?: boolean; twin?: SaidTwin }>(
            config,
            "detach",
            { cardId, snapBack: true },
          );
          const twin = answer.body.twin;
          // The snap-back and the tile's end in one render: the last frame
          // stays until the card's new Static Twin is under it.
          if (twin) keepTwin(cardId, twin);
        } catch {
          // Its Static Twin from the kit stays.
        }
        put(cardId, null);
        void readStatus();
      })();
    },
    [config, keepTwin, put, readStatus],
  );

  const stopAll = useCallback(() => {
    for (const cardId of Object.keys(tilesRef.current))
      stoppedAt.current.set(cardId, Date.now());
    setTiles((held) => {
      const next: Record<string, IosTile> = {};
      for (const [cardId, tile] of Object.entries(held))
        if (tile.phase !== "error")
          next[cardId] = { ...tile, phase: "stopping" };
      return next;
    });
    void (async () => {
      try {
        await api(config, "stop-all", {});
      } catch {
        // The status read below says what is left.
      }
      setTiles({});
      void readStatus();
    })();
  }, [config, readStatus]);

  const dismiss = useCallback((cardId: string) => put(cardId, null), [put]);
  const ended = useCallback(
    (cardId: string, message?: string) => {
      const held = tilesRef.current[cardId];
      if (!held || held.phase === "stopping") return;
      stoppedAt.current.set(cardId, Date.now());
      put(
        cardId,
        message ? { ...held, phase: "error", message, code: "ended" } : null,
      );
      void readStatus();
    },
    [put, readStatus],
  );

  // The theme and Global State follow onto every live simulator.
  const following = useRef({ theme, state });
  useEffect(() => {
    const before = following.current;
    following.current = { theme, state };
    if (before.theme === theme && before.state === state) return;
    for (const tile of Object.values(tilesRef.current)) {
      if (tile.phase !== "live" || !tile.screenId || !tile.width) continue;
      put(tile.cardId, { ...tile, theme, state });
      void api(config, "attach", {
        cardId: tile.cardId,
        screenId: tile.screenId,
        width: tile.width,
        theme,
        state,
      }).catch(() => {});
    }
  }, [theme, state, config, put]);

  return useMemo(
    () => ({
      enabled,
      status,
      tiles,
      twins,
      start,
      stop,
      stopAll,
      dismiss,
      ended,
    }),
    [enabled, status, tiles, twins, start, stop, stopAll, dismiss, ended],
  );
}
