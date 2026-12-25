/** What `isChromium` reads of `navigator`. */
export interface EngineNavigator {
  userAgent: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string }> };
}

/** Safari and iOS WebViews, including browsers with a different user agent. */
export function isWebKit(): boolean {
  return (
    typeof window !== "undefined" &&
    /^Apple/.test(window.navigator?.vendor ?? "")
  );
}

/**
 * WebKit on Linux (WebKitGTK, which the desktop app uses there, and
 * Playwright's build). Told by the platform: its user agent may say Macintosh.
 */
export function isLinuxWebKit(): boolean {
  return isWebKit() && /^Linux/.test(window.navigator.platform);
}

/**
 * Whether the page runs in Chromium (#11454): Chrome, Edge, Electron and
 * Android's WebView, not Safari or Terminal's WKWebView (Chrome on iOS is
 * WebKit too, and says `CriOS`). The plan canvas works around a Chromium
 * bug only there; the same `packages/ui` code runs in Terminal (WebKit) and
 * in the web app, so it is told at run time, once per canvas.
 */
export function isChromium(
  nav: EngineNavigator | undefined = typeof navigator === "undefined"
    ? undefined
    : navigator,
): boolean {
  if (!nav) return false;
  if (nav.userAgentData?.brands?.some((entry) => entry.brand === "Chromium"))
    return true;
  return /Chrom(e|ium)\//.test(nav.userAgent);
}
