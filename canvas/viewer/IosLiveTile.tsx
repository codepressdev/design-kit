/**
 * One iOS card's live tile (#31100): the card's Static Twin (its frame,
 * `children`) with a real simulator drawn over it once frames arrive, so the
 * card never flashes black.
 *
 * - Attaching (or switching screens): the Static Twin stays, under a small
 *   status pill ("Acquiring warm iPhone 16 Pro…").
 * - Live: each frame is drawn in an `<img>` the size of the device's
 *   viewport; a tap or a drag is sent as fractions of the frame (CSS px on
 *   any zoom map to device points the same), the wheel as a swipe, typing as
 *   text; Home presses the simulator's Home button, Stop or Escape ends it.
 * - Stopping: the last frame stays until the card's new Static Twin is
 *   under it.
 * - A refusal (device_busy, no simulator) keeps the Static Twin and says
 *   why, naming who holds the simulator.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { HomeIcon, StopIcon } from "./icons.tsx";
import {
  CANVAS_LIVE_PROTOCOL,
  IOS_HOME_EVENT,
  CANVAS_TOKEN_PROTOCOL_PREFIX,
  type IosTile,
} from "./iosLive.ts";

/** A drag shorter than this (CSS px on screen) is a tap. */
const TAP_SLOP = 6;
/** The wheel's turns are sent as one swipe after this quiet spell. */
const WHEEL_QUIET_MS = 120;
/** Typing is sent in runs, after this quiet spell. */
const TYPE_QUIET_MS = 80;
/** A stream that drops is opened again this many times. */
const RECONNECTS = 3;

type Point = { x: number; y: number };

/** Where `event` is on `box`, as fractions (0–1) of it. */
export function fractionOf(
  box: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): Point {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: clamp(box.width > 0 ? (clientX - box.left) / box.width : 0.5),
    y: clamp(box.height > 0 ? (clientY - box.top) / box.height : 0.5),
  };
}

export function IosLiveTile({
  tile,
  token,
  width,
  height,
  children,
  onStop,
  onDismiss,
  onEnded,
}: {
  tile: IosTile;
  token: string;
  width: number | string | undefined;
  height: number | string | undefined;
  /** The card's frame: its Static Twin. */
  children: ReactNode;
  onStop: () => void;
  onDismiss: () => void;
  onEnded: (message?: string) => void;
}) {
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [fps, setFps] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const urls = useRef<string[]>([]);
  const live = tile.phase === "live" && Boolean(tile.stream);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  const box = useRef<HTMLDivElement>(null);
  // The tile's own controls keep a readable size on screen at any zoom:
  // drawn larger, up to 1.8×, as the canvas zooms out.
  const [grow, setGrow] = useState(1);
  useEffect(() => {
    let frame = 0;
    const check = () => {
      const element = box.current;
      if (element && element.offsetWidth > 0) {
        const scale =
          element.getBoundingClientRect().width / element.offsetWidth;
        const next =
          Math.round(Math.min(1.8, Math.max(1, 1 / scale)) * 20) / 20;
        setGrow((before) => (Math.abs(before - next) > 0.01 ? next : before));
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, []);

  // The stream: opened only while live, and again if it drops.
  useEffect(() => {
    if (!live || !tile.stream) return;
    let attempts = 0;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      const url = new URL(tile.stream!, window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(url.href, [
        CANVAS_LIVE_PROTOCOL,
        `${CANVAS_TOKEN_PROTOCOL_PREFIX}${token}`,
      ]);
      ws.binaryType = "blob";
      socket.current = ws;
      ws.onopen = () => {
        attempts = 0;
        setNotice(null);
      };
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          try {
            const message = JSON.parse(event.data) as {
              type?: string;
              state?: string;
              fps?: number;
              message?: string;
              reason?: string;
            };
            if (message.type === "state" || message.type === "fps") {
              if (Number.isFinite(message.fps)) setFps(message.fps ?? null);
              if (message.state === "ended")
                ended.current(
                  "This live simulator ended. Press Live to start again.",
                );
            } else if (message.type === "error" && message.message)
              setNotice(message.message);
          } catch {
            // Not JSON: nothing to show.
          }
          return;
        }
        const next = URL.createObjectURL(event.data as Blob);
        urls.current.push(next);
        setFrameUrl(next);
      };
      ws.onclose = (event) => {
        if (socket.current === ws) socket.current = null;
        if (stopped) return;
        // 4000: Terminal let the simulator go; 4001: the slot moved to
        // another card.
        if (event.code === 4000 || event.code === 4001) {
          ended.current(
            event.code === 4000
              ? "This live simulator ended. Press Live to start again."
              : undefined,
          );
          return;
        }
        if (attempts < RECONNECTS) {
          attempts += 1;
          retry = setTimeout(open, 500 * attempts);
          return;
        }
        ended.current(
          "The live simulator's stream closed. Press Live to try again.",
        );
      };
    };
    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      socket.current?.close(1000, "tile closed");
      socket.current = null;
    };
  }, [live, tile.stream, token]);

  // Frames already drawn are let go of; the last one stays until unmount.
  useEffect(() => {
    const held = urls.current;
    while (held.length > 2) URL.revokeObjectURL(held.shift()!);
  }, [frameUrl]);
  useEffect(
    () => () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current = [];
    },
    [],
  );
  // Back to the Static Twin: no live frame is shown until the next one.
  useEffect(() => {
    if (tile.phase === "attaching" || tile.phase === "error") setShown(false);
  }, [tile.phase]);

  const send = useCallback((message: Record<string, unknown>) => {
    const ws = socket.current;
    if (ws && ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify(message));
  }, []);

  // Home from the card's touch menu, outside this tile.
  useEffect(() => {
    const onHome = (event: Event) => {
      if ((event as CustomEvent<string>).detail === tile.cardId)
        send({ type: "button", button: "home" });
    };
    window.addEventListener(IOS_HOME_EVENT, onHome);
    return () => window.removeEventListener(IOS_HOME_EVENT, onHome);
  }, [send, tile.cardId]);

  // A tap or a drag.
  const press = useRef<{ x: number; y: number; at: number; id: number } | null>(
    null,
  );
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!live || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    surface.current?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    press.current = {
      x: event.clientX,
      y: event.clientY,
      at: performance.now(),
      id: event.pointerId,
    };
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = press.current;
    press.current = null;
    if (!start || start.id !== event.pointerId) return;
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const from = fractionOf(box, start.x, start.y);
    const to = fractionOf(box, event.clientX, event.clientY);
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < TAP_SLOP)
      send({ type: "tap", x: from.x, y: from.y });
    else
      send({
        type: "swipe",
        from,
        to,
        durationMs: Math.round(
          Math.min(2_000, Math.max(80, performance.now() - start.at)),
        ),
      });
  };

  // The wheel scrolls the app, not the canvas: one swipe per turn.
  useEffect(() => {
    const element = surface.current;
    if (!element || !live) return;
    let total = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      total += event.deltaY;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const box = element.getBoundingClientRect();
        const move = Math.max(
          -0.4,
          Math.min(0.4, total / Math.max(1, box.height)),
        );
        total = 0;
        if (Math.abs(move) < 0.01) return;
        send({
          type: "swipe",
          from: { x: 0.5, y: 0.5 + move / 2 },
          to: { x: 0.5, y: 0.5 - move / 2 },
          durationMs: 250,
        });
      }, WHEEL_QUIET_MS);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      if (timer) clearTimeout(timer);
    };
  }, [live, send]);

  // Typing goes to the simulator in runs; Escape leaves live mode.
  const typed = useRef("");
  const typeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onStop();
      return;
    }
    if (!live || event.metaKey || event.ctrlKey || event.altKey) return;
    const text =
      event.key === "Enter" ? "\n" : event.key.length === 1 ? event.key : null;
    if (text === null) return;
    event.preventDefault();
    event.stopPropagation();
    typed.current += text;
    if (typeTimer.current) clearTimeout(typeTimer.current);
    typeTimer.current = setTimeout(() => {
      const run = typed.current;
      typed.current = "";
      if (run) send({ type: "text", text: run });
    }, TYPE_QUIET_MS);
  };
  useEffect(
    () => () => {
      if (typeTimer.current) clearTimeout(typeTimer.current);
    },
    [],
  );

  const drawn = shown && (tile.phase === "live" || tile.phase === "stopping");
  const label =
    tile.phase === "attaching"
      ? `Acquiring warm ${tile.deviceName}…`
      : tile.phase === "stopping"
        ? "Saving the Static Twin…"
        : live && !shown
          ? `Connecting to ${tile.deviceName}…`
          : null;
  // Once the tile is live, the bar says what is going on (connecting,
  // saving) in its own line, so nothing is drawn over its Stop.
  const barOn = tile.phase === "live" || tile.phase === "stopping";
  const where = `${tile.deviceName}${fps ? ` · ${fps} fps` : ""}`;

  return (
    <div
      ref={box}
      className="cpv-ios-tile"
      data-testid="ios-live-tile"
      data-phase={tile.phase}
      data-streaming={drawn || undefined}
      style={{ width, height, ["--cpv-ios-grow" as string]: String(grow) }}
    >
      {children}
      {frameUrl && (tile.phase === "live" || tile.phase === "stopping") ? (
        <img
          className="cpv-ios-frame"
          src={frameUrl}
          alt=""
          draggable={false}
          style={{ opacity: drawn ? 1 : 0 }}
          onLoad={() => setShown(true)}
          data-testid="ios-live-frame"
        />
      ) : null}
      {live ? (
        <div
          ref={surface}
          className="cpv-ios-surface"
          role="application"
          aria-label={`Live ${tile.deviceName}: tap, drag, scroll and type; Escape stops`}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            press.current = null;
          }}
          onKeyDown={onKeyDown}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          data-testid="ios-live-surface"
        />
      ) : null}
      <div className="cpv-ios-chrome">
        {barOn ? (
          <div
            className="cpv-ios-bar"
            data-testid="ios-live-bar"
            title={label ?? `Live · ${where}`}
          >
            {label ? (
              <span className="cpv-ios-spinner" aria-hidden="true" />
            ) : (
              <span className="cpv-ios-bar-dot" aria-hidden="true" />
            )}
            <span
              className="cpv-ios-bar-text"
              role={label ? "status" : undefined}
              data-testid={label ? "ios-live-status" : undefined}
            >
              {label ?? where}
            </span>
            <button
              type="button"
              className="cpv-ios-bar-button cpv-ios-bar-icon"
              onClick={(event) => {
                event.stopPropagation();
                send({ type: "button", button: "home" });
              }}
              disabled={!drawn}
              aria-label="Home"
              title="Home"
              data-testid="ios-live-home"
            >
              <HomeIcon />
            </button>
            <button
              type="button"
              className="cpv-ios-bar-button cpv-ios-bar-icon"
              onClick={(event) => {
                event.stopPropagation();
                onStop();
              }}
              disabled={tile.phase === "stopping"}
              aria-label="Stop the live simulator"
              title="Stop (Escape)"
              data-testid="ios-live-stop"
            >
              <StopIcon />
            </button>
          </div>
        ) : null}
        {label && !barOn ? (
          <div
            className="cpv-ios-pill"
            role="status"
            data-testid="ios-live-status"
          >
            <span className="cpv-ios-spinner" aria-hidden="true" />
            {label}
          </div>
        ) : null}
        {tile.phase === "error" || notice ? (
          <div
            className="cpv-ios-notice"
            role="alert"
            data-testid="ios-live-notice"
            data-code={tile.code}
          >
            <span>{tile.phase === "error" ? tile.message : notice}</span>
            <button
              type="button"
              className="cpv-ios-bar-button"
              onClick={(event) => {
                event.stopPropagation();
                if (tile.phase === "error") onDismiss();
                else setNotice(null);
              }}
            >
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
