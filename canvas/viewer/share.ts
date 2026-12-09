/**
 * "Share with your team": the one handler the viewer's Share button calls,
 * and the popover's Cancel, Invite and change-organization writes.
 *
 * Live, the server runs the share (`ShareFlow` in src/canvas/share.mjs) and
 * sends its progress as `share` events; this asks it to start. When a
 * sign-in is needed the browser opens CodePress in a new tab: a blank one
 * opened on the click itself when no sign-in is kept, so a popup blocker
 * lets it through, then pointed at the sign-in page. An export (no server)
 * opens CodePress (`config.shareUrl`) instead.
 */
import type { ShareStatus, ViewerConfig, ViewerState } from "./model.ts";

export interface ShareContext {
  config: ViewerConfig;
  state: ViewerState;
  /** What the server last said about sharing. */
  status?: ShareStatus;
  /** Sign in again to pick another organization. */
  changeOrg?: boolean;
  /** Opens a URL in a new tab; a test's stand-in, else `window.open`. */
  open?: (url: string) => void;
}

/** What sharing gave: the share's status, or (an export) the page opened. */
export type ShareResult =
  | { opened: string; status?: undefined }
  | { status: ShareStatus; opened?: string; blocked?: boolean };

const offline = (message: string): ShareStatus => ({
  phase: "error",
  code: "offline",
  message,
});

async function post(
  config: ViewerConfig,
  path: string,
  body: unknown,
): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Canvas-Token": config.writeToken ?? "",
    },
    body: JSON.stringify(body ?? {}),
  });
}

/** A new tab for `url`, cut off from this page; null when blocked. */
function newTab(url: string): Window | null {
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return tab;
}

export async function shareCanvas({
  config,
  status,
  changeOrg = false,
  open,
}: ShareContext): Promise<ShareResult> {
  if (config.mode !== "live") {
    const url = config.shareUrl;
    (
      open ??
      ((href: string) => window.open(href, "_blank", "noopener,noreferrer"))
    )(url);
    return { opened: url };
  }
  // A sign-in is likely: the tab is opened now, on the click.
  const early =
    !open && (changeOrg || status?.signedIn !== true) ? newTab("") : null;
  let next: ShareStatus;
  try {
    const response = await post(config, "/_canvas/share", { changeOrg });
    next = response.ok
      ? ((await response.json()) as ShareStatus)
      : {
          phase: "error",
          code: "failed",
          message: `The canvas said ${response.status}.`,
        };
  } catch {
    next = offline("The canvas server is not answering. Is it still running?");
  }
  if (next.phase !== "signin") {
    early?.close();
    return { status: next };
  }
  if (open) {
    open(next.signInUrl);
    return { status: next, opened: next.signInUrl };
  }
  if (early && !early.closed) {
    early.location.href = next.signInUrl;
    return { status: next, opened: next.signInUrl };
  }
  const tab = newTab(next.signInUrl);
  return tab
    ? { status: next, opened: next.signInUrl }
    : { status: next, blocked: true };
}

/** Stops a sign-in in progress: back to idle, nothing uploaded. */
export async function cancelShare(config: ViewerConfig): Promise<void> {
  try {
    await post(config, "/_canvas/share/cancel", {});
  } catch {
    // The server's next event says where it is.
  }
}

/** Invites people to the organization the canvas was shared to. */
export async function inviteToShare(
  config: ViewerConfig,
  emails: string,
): Promise<ShareStatus | null> {
  try {
    const response = await post(config, "/_canvas/invite", { emails });
    if (!response.ok) return null;
    const status = (await response.json()) as ShareStatus;
    if (
      status.phase === "done" &&
      status.invite?.phase === "signin" &&
      status.invite.signInUrl
    )
      newTab(status.invite.signInUrl);
    return status;
  } catch {
    return null;
  }
}
