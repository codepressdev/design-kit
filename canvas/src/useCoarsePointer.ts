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

/**
 * The primary pointer is coarse (a finger), whatever the viewport width: an
 * iPad at desktop width still swipes. Followed live (#10356). The first
 * client render already has the real answer; server rendering, and a runtime
 * without `matchMedia` (jsdom without a polyfill), answer false.
 */
export function useCoarsePointer(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    )
      return () => {};
    const list = window.matchMedia(COARSE_POINTER_QUERY);
    list.addEventListener?.("change", onChange);
    return () => list.removeEventListener?.("change", onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => matches(COARSE_POINTER_QUERY),
    () => false,
  );
}
