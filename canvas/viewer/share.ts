/**
 * "Share with your team": the one handler the viewer's Share button calls.
 * Today it opens CodePress (`config.shareUrl`, https://codepress.dev) in a
 * new tab. The sign-in and team-link flow replaces this function's body and
 * may resolve a link for the button to show; the button already waits on it.
 */
import type { ViewerConfig, ViewerState } from "./model.ts";

export interface ShareContext {
  config: ViewerConfig;
  state: ViewerState;
  /** Opens a URL in a new tab; a test's stand-in, else `window.open`. */
  open?: (url: string) => void;
}

/** What sharing gave: nothing yet but the page it opened. */
export interface ShareResult {
  opened: string;
}

export async function shareCanvas({
  config,
  open,
}: ShareContext): Promise<ShareResult> {
  const url = config.shareUrl;
  (
    open ??
    ((href: string) => window.open(href, "_blank", "noopener,noreferrer"))
  )(url);
  return { opened: url };
}
