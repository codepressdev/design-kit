import { useCallback, useSyncExternalStore } from "react";

const COARSE_POINTER_QUERY = "(pointer: coarse)";

/** Whether `query` matches now; false where `matchMedia` is missing. */
function matches(query: string): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches
  );
}

/** Whether `query` matches, followed live; false on the server and where
 *  `matchMedia` is missing (jsdom without a polyfill). */
function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (
        typeof window === "undefined" ||
        typeof window.matchMedia !== "function"
      )
        return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matches(query),
    () => false,
  );
}

/**
 * The primary pointer is coarse (a finger), whatever the viewport width: an
 * iPad at desktop width still swipes. Followed live (#10356). The first
 * client render already has the real answer; server rendering, and a runtime
 * without `matchMedia` (jsdom without a polyfill), answer false.
 */
export function useCoarsePointer(): boolean {
  return useMediaQuery(COARSE_POINTER_QUERY);
}

/** The person asked for less motion (#30586): no fades. */
export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

/** The person's system is dark, followed live: the scheme a page that asks
 *  for it (`prefers-color-scheme`) is drawn in, live or as a twin, and so
 *  the one its picture has to have (#33478). */
export function useDarkScheme(): boolean {
  return useMediaQuery("(prefers-color-scheme: dark)");
}
