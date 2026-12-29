/**
 * A surface checks a promise it makes ("what was typed is still there", "the
 * linked line is on screen") and says how that went, so that a host's recorder
 * can count a miss under the click or page change that led to it (#34168).
 * Nothing about the content is said: no text, value, name, path or line. With
 * nobody listening it does nothing.
 */
export const SURFACE_CHECK_EVENT = "codepress:interaction-surface";

/** `input_lost`: something typed was not given back. `target_hidden`: what the
 *  person was taken to is off screen. `rest_stale`: a design's still copy misses
 *  content that its live page shows (#36475). */
export type SurfaceSignal = "input_lost" | "target_hidden" | "rest_stale";

/** What a failed `rest_stale` found. */
export interface RestStale {
  /** Pieces of text and pictures seen in the copy, and in the live page. */
  piecesAtRest: number;
  piecesLive: number;
  /** Characters of text seen, where they were counted. */
  charsAtRest?: number;
  charsLive?: number;
  /** From the start of the live page until it first showed more. */
  liveMs: number;
  /** That came after the live page had first finished settling: by a request,
   *  say. Otherwise the copy was taken too early. */
  afterSettle: boolean;
}

export interface SurfaceCheckDetail {
  /** Opaque: the same for one check's two events, and nothing else's. */
  id: string;
  signal: SurfaceSignal;
  /** Every `checking` is followed by one of the others. */
  phase: "checking" | "failed" | "passed" | "cancelled";
  /** When the check began (`Date.now()`), in both of its events. */
  began: number;
  /** How many inputs were lost, for a failed `input_lost`. */
  count?: number;
  /** For a failed `rest_stale`. */
  rest?: RestStale;
}

export interface SurfaceCheck {
  /** Says how it ended, and what a failed one found: how many, or what a
   *  `rest_stale` saw. Only the first call counts. */
  end(
    phase: "failed" | "passed" | "cancelled",
    found?: number | RestStale,
  ): void;
}

let begun = 0;

export function beginSurfaceCheck(signal: SurfaceSignal): SurfaceCheck {
  const began = Date.now();
  const id = `${began.toString(36)}-${Math.random().toString(36).slice(2, 10)}-${++begun}`;
  let open = true;
  const say = (
    phase: SurfaceCheckDetail["phase"],
    found?: number | RestStale,
  ) => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent<SurfaceCheckDetail>(SURFACE_CHECK_EVENT, {
        detail: {
          id,
          signal,
          phase,
          began,
          ...(typeof found === "number" ? { count: found } : {}),
          ...(typeof found === "object" ? { rest: found } : {}),
        },
      }),
    );
  };
  say("checking");
  return {
    end(phase, found) {
      if (!open) return;
      open = false;
      say(phase, found);
    },
  };
}
