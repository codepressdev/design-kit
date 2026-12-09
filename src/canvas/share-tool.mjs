/**
 * `canvas_share`, the MCP tool an agent shares a canvas with: the same flow
 * as the viewer's Share with your team button and `design-kit canvas share`.
 *
 * Exported as a definition (`name`, `title`, `description`, `inputSchema`,
 * `annotations`, `handler`) in the shape of the design-kit MCP server's
 * `CANVAS_TOOLS` registry: `handler(args, context)` resolves `{ text,
 * structuredContent }`, and a refusal (cancelled, offline, a limit, a link
 * turned off) is thrown as the registry's `PageError`, which it answers as
 * "Not done: …". This module makes no server of its own.
 *
 * Signed in, one call uploads and answers the team link. Signed out, the
 * first call answers `sign_in_required` with the URL for the agent to show
 * the person; the next call waits for that sign-in to finish (up to
 * `waitMs`) and answers the link. The agent never sees a token: the
 * sign-in comes back to a loopback listener in this process, and tokens are
 * kept only in the OS user config folder.
 */
import nodePath from "node:path";

import { AccountStore } from "./account.mjs";
import { CodePressClient, redirectUrisFrom } from "./codepress.mjs";
import { layoutPath, resolveRoots } from "./discover.mjs";
import { CanvasModel } from "./model.mjs";
import { PageError } from "./pages.mjs";
import { isInside } from "./paths.mjs";
import { DEFAULT_PORT, PORT_ATTEMPTS } from "./server.mjs";
import { ShareFlow, startCallbackServer } from "./share.mjs";

/** How long one call waits for a sign-in in progress, or an upload. */
export const SHARE_TOOL_WAIT_MS = 50_000;

/** The flows in progress in this process, by canvas.json path. */
const flows = new Map();

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The tool's answer for a status: what an agent shows, never a token. */
export function shareToolResult(status) {
  switch (status.phase) {
    case "done":
      return {
        status: "shared",
        link: status.link,
        org: status.org,
        org_name: status.orgName,
        pages: status.pages,
        message: `Shared ${plural(status.pages, "page")} to ${status.orgName}: ${status.link}. Only people in ${status.orgName} can open it; sharing again updates the same link.`,
      };
    case "signin":
      return {
        status: "sign_in_required",
        sign_in_url: status.signInUrl,
        message:
          "Show the person this link to sign in to CodePress (a new account gets a workspace). Once they have, call canvas_share again to get the team link.",
      };
    case "uploading":
      return {
        status: "uploading",
        pages: status.pages,
        message: "Still uploading. Call canvas_share again for the link.",
      };
    case "idle":
      return {
        status: "cancelled",
        message: status.note ?? "Sign-in cancelled. Nothing was uploaded.",
      };
    default:
      return {
        status: "error",
        code: status.code ?? "failed",
        message: status.message ?? "Sharing failed.",
      };
  }
}

/**
 * Runs `canvas_share` for `args` (`path`, `title`, `change_org`).
 * `context` carries `cwd`, and for tests `codepress` (the client),
 * `callbackPort` and `waitMs`.
 */
export async function runCanvasShare(args = {}, context = {}) {
  // Through `design-kit canvas mcp`, the server's canvas (`context.canvas`,
  // its `CanvasSession`) is the one shared, and a `path` names a part of it:
  // nothing outside the folder the person opened the server on is uploaded.
  const sessionRoot =
    typeof context.canvas?.root?.real === "string"
      ? context.canvas.root.real
      : null;
  const cwd = sessionRoot ?? context.cwd ?? process.cwd();
  const waitMs = context.waitMs ?? SHARE_TOOL_WAIT_MS;
  const paths = typeof args.path === "string" && args.path ? [args.path] : [];
  let roots;
  let urls;
  try {
    ({ roots, urls } = resolveRoots(paths, cwd));
  } catch (error) {
    return {
      status: "error",
      code: "path",
      message: String(error?.message ?? error),
    };
  }
  if (
    sessionRoot &&
    (urls.length || roots.some((root) => !isInside(sessionRoot, root.real)))
  )
    return {
      status: "error",
      code: "path",
      message: `${args.path} is not in this canvas's folder; canvas_share shares the canvas this server shows, or a folder inside it.`,
    };
  const layoutFile = layoutPath(roots, cwd);
  const key = nodePath.resolve(layoutFile);
  const held = flows.get(key);
  if (held && !args.change_org) {
    if (held.flow.busy) {
      const status = await held.flow.settled(waitMs);
      if (!held.flow.busy) await forget(key);
      return shareToolResult(status);
    }
    // A sign-in the last call started has since finished: its outcome,
    // once, while it is fresh; else a new share.
    if (held.result && Date.now() - held.result.at < RESULT_KEPT_MS) {
      await forget(key);
      return shareToolResult(held.result.status);
    }
  }
  if (held) await forget(key);

  const model = new CanvasModel({
    roots,
    urls,
    layoutFile,
    title: args.title,
    cwd,
  });
  model.scan();
  const client =
    context.codepress?.() ?? new CodePressClient({ store: new AccountStore() });
  let flow = null;
  const listener = await startCallbackServer({
    port: context.callbackPort ?? DEFAULT_PORT,
    onCallback: (query) => flow.callback(query),
  });
  const inRange =
    listener.port >= DEFAULT_PORT &&
    listener.port < DEFAULT_PORT + PORT_ATTEMPTS;
  const entry = { flow: null, listener, result: null };
  flow = new ShareFlow({
    client,
    model,
    redirectUri: listener.redirectUri,
    registerUris: inRange
      ? redirectUrisFrom(DEFAULT_PORT, PORT_ATTEMPTS)
      : undefined,
    // Settled (shared, cancelled, timed out, refused): the loopback
    // listener goes at once; the outcome waits for the next call.
    onChange: (status) => {
      if (status.phase === "signin" || status.phase === "uploading") return;
      entry.result = { status, at: Date.now() };
      void listener.close();
    },
  });
  entry.flow = flow;
  flows.set(key, entry);
  const started = await flow.start({ changeOrg: args.change_org === true });
  if (started.phase === "signin") return shareToolResult(started);
  const status = await flow.settled(waitMs);
  if (!flow.busy) await forget(key);
  return shareToolResult(status);
}

/** How long a finished sign-in's outcome waits for the agent's next call. */
const RESULT_KEPT_MS = 10 * 60_000;

/** How many shares this process holds (signing in, uploading, or an
 *  outcome not yet collected). */
export function heldShareCount() {
  return flows.size;
}

async function forget(key) {
  const held = flows.get(key);
  if (!held) return;
  flows.delete(key);
  held.flow.close();
  await held.listener.close();
}

export async function closeCanvasShares() {
  await Promise.all([...flows.keys()].map(forget));
}

export const canvasShareTool = {
  name: "canvas_share",
  title: "Share the canvas with your team",
  annotations: { readOnlyHint: false, openWorldHint: true },
  description:
    "Share a local design-kit canvas (a folder of .html, .svg, image, .md, .jsx/.tsx, .mmd and .url pages) with the person's team on CodePress as a team-only link. Signed in, it uploads and returns the link. Otherwise it returns sign_in_required with a sign_in_url: show that URL to the person, and once they have signed in (a new account gets a workspace) call canvas_share again to get the link. Sharing again updates the same link. Never returns credentials.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "The canvas's folder (or file): relative to the canvas folder, and inside it, through design-kit canvas mcp; else relative to the working folder. Default: that folder.",
      },
      title: {
        type: "string",
        description:
          "The canvas's name on CodePress. Default: canvas.json's title, else the folder's name.",
      },
      change_org: {
        type: "boolean",
        description:
          "Sign in again so the person can pick another organization to share to.",
      },
    },
    additionalProperties: false,
  },
  handler: canvasShareHandler,
};

/**
 * `canvas_share` as the MCP registry calls it: `{ text, structuredContent }`
 * for a link or a sign-in to show, a thrown refusal for anything that
 * stopped the share. Neither ever carries a token.
 */
export async function canvasShareHandler(args = {}, context = {}) {
  const result = await runCanvasShare(args, context);
  if (result.status === "error" || result.status === "cancelled")
    throw new PageError(result.message);
  const text =
    result.status === "sign_in_required"
      ? `${result.message}\n\n${result.sign_in_url}`
      : result.message;
  return { text, structuredContent: result };
}
