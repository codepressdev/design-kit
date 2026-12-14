/**
 * "Share with your team": a local canvas becomes a team link on CodePress.
 *
 * The one flow the viewer's button, `design-kit canvas share` and the MCP
 * tool `canvas_share` all run (`ShareFlow`):
 *
 *   idle → signin (the browser finishes sign-in or sign-up and consent; a
 *   new account gets a workspace there) → uploading → done (the link), or
 *   back to idle with "Sign-in cancelled" when the person cancels or denies,
 *   with nothing uploaded; or error, naming what refused (offline, a limit,
 *   a link turned off in CodePress).
 *
 * Signed in already, it goes straight to uploading. The link is kept in
 * `canvas.json` as `share: { canvas_id, share_url, org }`, so sharing again
 * updates the same link. That id is used only in its own organization, and
 * only when the person can act there; another org's id, or one CodePress
 * does not know for this person (a teammate's, from a cloned repository),
 * makes a new canvas and never fails the share. The `share` entry is
 * replaced only once the new publish succeeds.
 *
 * Statuses carry no token: they go to the viewer, the terminal and agents.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";

import {
  CALLBACK_PATH,
  OfflineError,
  SIGN_IN_TIMEOUT_MS,
  SignInCancelled,
  SignInRequired,
  ToolRefusal,
  callbackUri,
} from "./codepress.mjs";
import { RUNTIME_ATTR, pageDocument } from "./documents.mjs";
import { runtimeAsset, runtimeFor } from "./runtime.mjs";
import { listen } from "./server.mjs";

/** CodePress's limits on one publish (`canvas_publish.py`). */
export const MAX_PAGES = 50;
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const PLACEMENT_MAX = 20_000;
const VIEWPORT_WIDTH = [240, 3_840];
const VIEWPORT_HEIGHT = [240, 8_000];
const MAX_TITLE = 255;
/** The most invitations one Invite sends. */
export const MAX_INVITES = 20;

/**
 * CodePress's key for a page: 1 to 40 lowercase letters, digits and
 * hyphens. A readable part of the local key and a hash of all of it, so the
 * same file keeps its key (and its page) from one share to the next.
 */
export function remoteKey(localKey) {
  const hash = createHash("sha256").update(localKey).digest("hex").slice(0, 8);
  const stem = localKey
    .replace(/\.[^./]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 31)
    .replace(/-+$/, "");
  return stem ? `${stem}-${hash}` : hash;
}

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** A URL page as CodePress shows it: a card that opens the address. */
export function linkDocument(title, url) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#18181b;color:#fafafa;display:grid;place-items:center;min-height:100vh}main{padding:24px;max-width:90vw}p{color:#a1a1aa;word-break:break-all;margin:4px 0 12px}a{color:#fafafa}</style></head><body><main><strong>${escapeHtml(title)}</strong><p>${escapeHtml(url)}</p><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in browser</a></main></body></html>`;
}

const clamp = (value, [low, high]) => Math.min(high, Math.max(low, value));

/**
 * What `publish_canvas` is sent for the canvas in `model`: its title and
 * its pages in canvas order (the first heads the canvas on CodePress), each
 * as one self-contained HTML document. Placements are moved so the
 * top-left one is at 0, 0, as CodePress takes none below it. A JSX or
 * Mermaid page holds its runtime's code, from `runtimes` (name → code; see
 * `sharedRuntimes`), since a shared page loads nothing from this machine.
 * Returns `{ title, pages, failed }`.
 */
export function sharePayload(model, { runtimes = {} } = {}) {
  model.scan();
  const state = model.state();
  const pages = [];
  const failed = [];
  for (const entry of state.pages) {
    // A `--live` page is this machine's dev server: nobody else can open it.
    if (entry.live) continue;
    let html;
    try {
      if (entry.kind === "link") html = linkDocument(entry.title, entry.url);
      else {
        const page = model.page(entry.key);
        html = pageDocument(page, {
          inline: true,
          rootReal: model.roots[page.root].real,
        });
        const runtime = runtimeFor(page.kind);
        if (runtime && typeof html === "string")
          html = withRuntime(html, runtime, runtimes[runtime]);
      }
    } catch (error) {
      failed.push({ key: entry.key, reason: String(error?.message ?? error) });
      continue;
    }
    if (typeof html !== "string") continue;
    const title =
      String(entry.title ?? "")
        .trim()
        .slice(0, MAX_TITLE) || entry.key.slice(0, MAX_TITLE);
    const page = { key: remoteKey(entry.key), title, html };
    if (entry.viewport?.width > 0) {
      page.viewport = {
        width: clamp(Math.round(entry.viewport.width), VIEWPORT_WIDTH),
      };
      if (entry.viewport.height > 0)
        page.viewport.height = clamp(
          Math.round(entry.viewport.height),
          VIEWPORT_HEIGHT,
        );
    }
    if (entry.placement) page.placement = { ...entry.placement };
    pages.push(page);
  }
  const placed = pages.filter((page) => page.placement);
  if (placed.length) {
    const minX = Math.min(...placed.map((page) => page.placement.x));
    const minY = Math.min(...placed.map((page) => page.placement.y));
    for (const page of placed)
      page.placement = {
        x: clamp(Math.round(page.placement.x - minX), [0, PLACEMENT_MAX]),
        y: clamp(Math.round(page.placement.y - minY), [0, PLACEMENT_MAX]),
      };
  }
  return {
    title: String(state.title).slice(0, MAX_TITLE) || "canvas",
    pages,
    failed,
  };
}

/** The code of each runtime the pages in `model` run with (name → code),
 *  read from `dir` (the prebuilt viewer's folder by default). One that
 *  cannot be read stops the share, named: sent without its pages, a share
 *  again would take those pages off the team link without a word. */
export async function sharedRuntimes(model, dir) {
  model.scan();
  const names = new Set();
  for (const entry of model.state().pages) {
    const name = runtimeFor(entry.kind);
    if (name) names.add(name);
  }
  const runtimes = {};
  for (const name of names)
    runtimes[name] = (await runtimeAsset(name, dir)).code;
  return runtimes;
}

/** `html` with runtime `name`'s empty tag holding `code`, the way an
 *  exported canvas fills it (`canvas/viewer/runtimes.ts`). Without the code
 *  the page could not draw, so that is an error. */
function withRuntime(html, name, code) {
  if (typeof code !== "string")
    throw new Error(`the canvas's ${name} runtime could not be read`);
  const tag = `<script ${RUNTIME_ATTR}="${name}"></script>`;
  const at = html.indexOf(tag);
  if (at < 0) return html;
  const script = `<script ${RUNTIME_ATTR}="${name}">${code.replace(/<\/script/gi, "<\\/script")}</script>`;
  return html.slice(0, at) + script + html.slice(at + tag.length);
}

const megabytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The limit `pages` crosses, in words, or null. Checked before uploading
 *  so a share that cannot fit says why without sending anything. */
export function limitProblem(pages) {
  if (!pages.length) return "This canvas has no pages to share yet.";
  if (pages.length > MAX_PAGES)
    return `This canvas has ${pages.length} pages; a team link holds at most ${MAX_PAGES}. Share a smaller folder.`;
  let total = 0;
  for (const page of pages) {
    const size = Buffer.byteLength(page.html, "utf8");
    if (size > MAX_PAGE_BYTES)
      return `“${page.title}” is ${megabytes(size)}; a page can be at most ${MAX_PAGE_BYTES / (1024 * 1024)} MB.`;
    total += size;
  }
  if (total > MAX_TOTAL_BYTES)
    return `This canvas is ${megabytes(total)}; one share is at most ${MAX_TOTAL_BYTES / (1024 * 1024)} MB. Share fewer or smaller pages.`;
  return null;
}

/** A share that cannot go ahead, with a `code` the viewer shows it by. */
/**
 * `text` and, after it, every base64 run in it decoded (a file inlined as a
 * `data:` URL), so a sign-in carried that way is found as well.
 */
function withDecoded(text) {
  const decoded = [];
  // Base64 wrapped in lines (76 columns), as JSON writes its line breaks.
  const joined = text.replace(/\\r|\\n|\s/g, "");
  for (const source of [text, joined])
    for (const [run] of source.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g))
      decoded.push(Buffer.from(run, "base64").toString("latin1"));
  return decoded.length ? `${text}\n${decoded.join("\n")}` : text;
}

/**
 * A share stopped because pages hold this machine's CodePress sign-in: it
 * names them (a few, then how many more), and is not retried as it is.
 */
function signInInPage(keys) {
  const shown = keys.slice(0, 3);
  const more = keys.length - shown.length;
  const names =
    shown.length === 1
      ? shown[0]
      : `${shown.slice(0, -1).join(", ")}${more ? ", " : " and "}${shown.at(-1)}${more ? ` and ${more} more` : ""}`;
  const one = keys.length === 1;
  return new ShareProblem(
    "sign_in_in_page",
    `${names} ${one ? "holds" : "hold"} your CodePress sign-in, so nothing was uploaded. Remove ${one ? "it" : "them"} from the folder, or take the sign-in out, then share again.`,
  );
}

export class ShareProblem extends Error {
  /** `actionUrl`: where in CodePress the person fixes it, when one is named. */
  constructor(code, message, actionUrl = null) {
    super(message);
    this.name = "ShareProblem";
    this.code = code;
    this.actionUrl = actionUrl;
  }
}

/** The first https (or loopback http) address in `text`, or null. */
export function addressIn(text) {
  for (const match of String(text ?? "").matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    const raw = match[0].replace(/[.,;:)]+$/, "");
    try {
      const url = new URL(raw);
      if (
        url.protocol === "https:" ||
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      )
        return url.href;
    } catch {
      // Not an address: the next one.
    }
  }
  return null;
}

/** The organizations the sign-in can act in: `{ default, organizations }`,
 *  each `{ slug, name }`. Empty when CodePress does not say. */
async function organizations(client) {
  try {
    const body = await client.callTool("list_organizations", {});
    const list = Array.isArray(body?.organizations)
      ? body.organizations
          .filter((org) => typeof org?.slug === "string" && org.slug)
          .map((org) => ({
            slug: org.slug,
            name: String(org.name ?? org.slug),
          }))
      : [];
    return { default: String(body?.default ?? ""), organizations: list };
  } catch (error) {
    if (error instanceof SignInRequired || error instanceof OfflineError)
      throw error;
    return { default: "", organizations: [] };
  }
}

/**
 * A refusal from `publish_canvas`, by name. A route's refusal reaches an
 * MCP client as text only (`HTTP <status>: <detail>`), so it is named by its
 * status and words; a `code`, when CodePress sends one, is read first.
 */
function publishProblem(error) {
  if (!(error instanceof ToolRefusal)) return error;
  const words = error.message;
  if (
    error.code === "link_disabled" ||
    (error.status === 409 && /\blink was turned off\b/i.test(words))
  )
    return new ShareProblem("link_disabled", words, addressIn(words));
  if (
    error.code === "canvas_limit_exceeded" ||
    (error.status === 400 && /\bat (most|least)\b/i.test(words))
  )
    return new ShareProblem("limit", words);
  if (error.code === "rate_limited" || error.status === 429)
    return new ShareProblem("rate_limited", words);
  if (error.status >= 500) return unavailable(error.status);
  // Any other refusal: its status and CodePress's own words, never a bare
  // "couldn't share".
  return new ShareProblem(
    "refused",
    error.status
      ? `CodePress refused the share (HTTP ${error.status}): ${words}`
      : `CodePress refused the share: ${words}`,
  );
}

/** The site (the last two labels of the host) of an address. */
function siteOf(address) {
  try {
    const { hostname } = new URL(address);
    return hostname.split(".").slice(-2).join(".");
  } catch {
    return null;
  }
}

/** Whether `link` is on the same site as CodePress at `base`
 *  (staging.codepress.dev and api-staging-….codepress.dev are). */
export function sameSite(link, base) {
  const site = siteOf(link);
  return Boolean(site && base && site === siteOf(base));
}

/** CodePress itself failed (a 5xx): not a refusal, so try again. */
function unavailable(status) {
  return new ShareProblem(
    "unavailable",
    `CodePress had a problem${status ? ` (HTTP ${status})` : ""}. Try again in a moment.`,
  );
}

/** A canvas this person cannot update (a teammate's, one removed, pages
 *  someone else published under it): CodePress says publish a new one. */
function needsNewCanvas(error) {
  return (
    error instanceof ToolRefusal &&
    (error.status === 404 ||
      (error.status === 409 && /without canvas_id/i.test(error.message)))
  );
}

/**
 * Publishes the canvas in `model` with a signed-in `client`, and records
 * the link in `canvas.json`. `changeOrg` (after the person chose another
 * organization at consent) shares to the sign-in's default organization
 * whatever `canvas.json` names. Resolves the done status's fields.
 */
export async function publishCanvas({
  client,
  model,
  changeOrg = false,
  onUploading,
  runtimeDir,
}) {
  const runtimes = await sharedRuntimes(model, runtimeDir);
  const { title, pages, failed } = sharePayload(model, { runtimes });
  const problem = limitProblem(pages);
  if (problem) throw new ShareProblem("limit", problem);
  const orgs = await organizations(client);
  const stored = model.share();
  const member = (slug) => orgs.organizations.some((org) => org.slug === slug);
  const target =
    !changeOrg && stored && member(stored.org)
      ? stored.org
      : orgs.default || undefined;
  const canvasId =
    stored && target && stored.org === target ? stored.canvas_id : undefined;
  // A backstop for every way a file reaches a page: a page that holds this
  // machine's CodePress sign-in is never uploaded.
  const held = [
    client.store?.tokens?.()?.access_token,
    client.store?.tokens?.()?.refresh_token,
  ].filter((token) => typeof token === "string" && token.length >= 8);
  if (held.length) {
    const local = new Map(
      model.state().pages.map((entry) => [remoteKey(entry.key), entry.key]),
    );
    const holding = pages
      .filter((page) => {
        const sent = withDecoded(JSON.stringify(page));
        return held.some((token) => sent.includes(token));
      })
      // Only the folder's own paths: a page's title is its own text.
      .map((page) => local.get(page.key) ?? "a page");
    if (holding.length) throw signInInPage(holding);
  }
  onUploading?.(pages.length);
  const call = (id) =>
    client.callTool("publish_canvas", {
      title,
      pages,
      ...(id ? { canvas_id: id } : {}),
      ...(target ? { organization: target } : {}),
    });
  let answer;
  try {
    answer = await call(canvasId);
  } catch (error) {
    // A canvas this person cannot update there (a teammate's, one removed):
    // a new canvas, never a failed share.
    if (canvasId && needsNewCanvas(error))
      answer = await call(undefined).catch((again) => {
        throw publishProblem(again);
      });
    else throw publishProblem(error);
  }
  if (typeof answer?.share_url !== "string" || !answer.share_url)
    throw new ShareProblem(
      "refused",
      "CodePress published the canvas but gave no link. Turn its sharing on in CodePress, then share again.",
    );
  const org = String(answer.org_slug ?? target ?? "");
  const saved = model.saveShare({
    canvas_id: String(answer.canvas_id),
    share_url: answer.share_url,
    org,
  });
  return {
    link: answer.share_url,
    org,
    orgName: String(answer.org_name ?? org),
    orgCount: orgs.organizations.length,
    pages: Number(answer.page_count ?? pages.length),
    created: Boolean(answer.created),
    saved,
    left: failed.map((each) => each.key),
  };
}

/** Normalizes invite addresses: split on commas, spaces and semicolons. */
export function inviteEmails(input) {
  const raw = Array.isArray(input) ? input.join(",") : String(input ?? "");
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((each) => each.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

const looksLikeEmail = (text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

const CANCELLED_NOTE = "Sign-in cancelled. Nothing was uploaded.";

/** What the browser shows on the loopback redirect. */
export function callbackPage({ ok, message }) {
  const heading = ok ? "Signed in to CodePress" : "Sign-in did not finish";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(heading)}</title><style>body{margin:0;font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;background:#18181b;color:#fafafa}main{max-width:28rem;padding:24px}p{color:#a1a1aa}</style></head><body><main><h1 style="font-size:18px">${escapeHtml(heading)}</h1><p>${escapeHtml(message)}</p></main><script>setTimeout(function(){try{window.close()}catch(e){}},1500)</script></body></html>`;
}

/**
 * One canvas's sharing, as a state machine whose status is safe to show
 * anyone: `{ phase, … }`.
 *
 * - `idle` (`note` after a cancelled sign-in)
 * - `signin`: `{ signInUrl, pages }`; the browser finishes it and comes back
 *   to `redirectUri`, which calls `callback(query)`
 * - `uploading`: `{ pages }`
 * - `done`: `{ link, org, orgName, orgCount, pages, invite? }`; `invite` is
 *   `{ phase: signin|sending|sent|error, message, signInUrl? }`
 * - `error`: `{ code, message }`, `code` one of offline, limit,
 *   link_disabled, rate_limited, refused, signin, failed
 */
export class ShareFlow {
  /**
   * @param {{ client: import("./codepress.mjs").CodePressClient,
   *   model: import("./model.mjs").CanvasModel, redirectUri: string,
   *   registerUris?: string[], onChange?: (status: object) => void,
   *   timeoutMs?: number, log?: (line: string) => void,
   *   runtimeDir?: string }} options `runtimeDir` is the prebuilt viewer
   *   folder the JSX and Mermaid runtimes are read from (the package's own
   *   by default).
   */
  constructor({
    client,
    model,
    redirectUri,
    registerUris,
    runtimeDir,
    onChange = () => {},
    timeoutMs = SIGN_IN_TIMEOUT_MS,
    log = () => {},
  }) {
    this.client = client;
    this.model = model;
    this.runtimeDir = runtimeDir;
    /** The last link shared in this process: `{ link, orgName }`. */
    this.lastShared = null;
    this.redirectUri = redirectUri;
    this.registerUris = registerUris;
    this.onChange = onChange;
    this.timeoutMs = timeoutMs;
    this.log = log;
    this.status = { phase: "idle" };
    /** The sign-in the browser is finishing: `{ state, finish, purpose,
     *  emails?, timer }`. */
    this.pending = null;
    this.waiters = new Set();
  }

  #set(status) {
    this.status = status;
    this.onChange(status);
    if (!["signin", "uploading"].includes(status.phase)) {
      for (const resolve of this.waiters) resolve(status);
      this.waiters.clear();
    }
  }

  /** Resolves the status once sharing is no longer signing in or uploading
   *  (or after `timeoutMs`, with the status then). */
  settled(timeoutMs = this.timeoutMs) {
    if (!["signin", "uploading"].includes(this.status.phase))
      return Promise.resolve(this.status);
    return new Promise((resolve) => {
      const done = (status) => {
        clearTimeout(timer);
        resolve(status);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(done);
        resolve(this.status);
      }, timeoutMs);
      timer.unref?.();
      this.waiters.add(done);
    });
  }

  get busy() {
    return this.status.phase === "uploading" || this.pending !== null;
  }

  /**
   * Shares: straight to uploading when signed in, else a sign-in (the
   * status then names the URL to open). `changeOrg` signs in again so the
   * person can pick another organization at consent. Resolves the status.
   */
  async start({ changeOrg = false } = {}) {
    if (this.status.phase === "uploading") return this.status;
    if (this.status.phase === "signin" && !changeOrg) return this.status;
    if (!changeOrg && this.client.signedIn()) {
      // Resolves with `uploading`; `settled()` waits for the link.
      void this.#upload({ changeOrg: false });
      return this.status;
    }
    await this.#signIn(changeOrg ? "changeOrg" : "share");
    return this.status;
  }

  async #signIn(purpose, extra = {}) {
    this.#clearPending();
    let begun;
    try {
      begun = await this.client.beginSignIn({
        redirectUri: this.redirectUri,
        registerUris: this.registerUris,
        ...(extra.scope ? { scope: extra.scope } : {}),
      });
    } catch (error) {
      this.#fail(error, purpose === "invite");
      return;
    }
    const timer = setTimeout(() => this.cancel(), this.timeoutMs);
    timer.unref?.();
    this.pending = {
      state: begun.state,
      finish: begun.finish,
      purpose,
      timer,
      ...extra,
    };
    if (purpose === "invite")
      this.#set({
        ...this.status,
        invite: {
          phase: "signin",
          signInUrl: begun.url,
          message:
            "CodePress asks you to allow inviting people. Finish in your browser.",
        },
      });
    else
      this.#set({
        phase: "signin",
        signInUrl: begun.url,
        pages: this.#pageCount(),
      });
  }

  #pageCount() {
    try {
      this.model.scan();
      return this.model.state().pages.length;
    } catch {
      return 0;
    }
  }

  #clearPending() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
  }

  /**
   * The browser came back to the redirect with `query`. Resolves what its
   * page says: `{ ok, message }`. A query for no sign-in this flow started
   * is refused and changes nothing.
   */
  async callback(query) {
    const params =
      query instanceof URLSearchParams ? query : new URLSearchParams(query);
    const pending = this.pending;
    if (!pending || params.get("state") !== pending.state)
      return {
        ok: false,
        status: 400,
        message:
          "This sign-in link is out of date. Go back to the canvas and share again.",
      };
    this.#clearPending();
    try {
      await pending.finish(params);
    } catch (error) {
      if (error instanceof SignInCancelled) {
        this.#cancelled(pending.purpose);
        return { ok: false, message: CANCELLED_NOTE };
      }
      this.#fail(error, pending.purpose === "invite");
      return { ok: false, message: this.#errorMessage(error) };
    }
    if (pending.purpose === "invite") {
      void this.#invite(pending.emails, true);
      return {
        ok: true,
        message: "You can close this tab: the invitation is on its way.",
      };
    }
    void this.#upload({ changeOrg: pending.purpose === "changeOrg" });
    return {
      ok: true,
      message:
        "You can close this tab and go back to your canvas: your pages are uploading.",
    };
  }

  /** Stops a sign-in in progress (the person closed the tab, or pressed
   *  Cancel): back to idle with a note, nothing uploaded. */
  cancel() {
    const pending = this.pending;
    if (!pending) return this.status;
    this.#clearPending();
    this.#cancelled(pending.purpose);
    return this.status;
  }

  #cancelled(purpose) {
    if (purpose === "invite")
      this.#set({
        ...this.status,
        invite: {
          phase: "error",
          message: "Sign-in cancelled. No one was invited.",
        },
      });
    else {
      const previous = this.#previous();
      this.#set({
        phase: "idle",
        note: CANCELLED_NOTE,
        ...(previous ? { previous } : {}),
      });
    }
  }

  async #upload({ changeOrg }) {
    this.#set({ phase: "uploading", pages: this.#pageCount() });
    try {
      const done = await publishCanvas({
        client: this.client,
        model: this.model,
        changeOrg,
        runtimeDir: this.runtimeDir,
        onUploading: (pages) => {
          if (this.status.pages !== pages)
            this.#set({ phase: "uploading", pages });
        },
      });
      this.log(
        `shared ${done.pages} page${done.pages === 1 ? "" : "s"} to ${done.orgName}: ${done.link}`,
      );
      this.lastShared = { link: done.link, orgName: done.orgName };
      this.#set({ phase: "done", ...done });
    } catch (error) {
      if (error instanceof SignInRequired) {
        // The kept sign-in was refused (revoked, expired): sign in again.
        await this.#signIn(changeOrg ? "changeOrg" : "share");
        return;
      }
      this.#fail(error, false);
    }
  }

  /**
   * What stopped a share, named for the person: offline, CodePress having a
   * problem (5xx), a sign-in that has ended or was refused (no OAuth words:
   * the kept sign-in is cleared, and the panel offers Sign in), or a refusal
   * by name.
   */
  #problemOf(error) {
    if (error instanceof OfflineError)
      return { code: "offline", message: error.message };
    if (error instanceof ShareProblem)
      return { code: error.code, message: error.message };
    // CodePress failing (5xx) keeps the sign-in: it is not the sign-in's fault.
    if (error?.status >= 500) {
      const problem = unavailable(error.status);
      return { code: problem.code, message: problem.message };
    }
    // CodePress asking to slow down is not the sign-in's fault either.
    if (error?.oauthError && error.status === 429)
      return {
        code: "unavailable",
        message: "CodePress is busy. Try again in a moment.",
      };
    // A sign-in that ended (the client has already cleared it, or kept a
    // newer one another process saved) or one CodePress refused: the kept
    // sign-in goes, so Sign in starts a new one.
    if (error instanceof SignInRequired || error?.oauthError) {
      // Any refusal but "slow down" (taken above) and CodePress failing:
      // the kept sign-in goes, or Sign in would only retry it.
      if (error?.oauthError && error.status >= 400 && error.status < 500)
        this.client.store?.dropTokens?.();
      return {
        code: "signin",
        message:
          "Your CodePress sign-in has ended or didn’t go through. Sign in again to share.",
      };
    }
    if (error instanceof ToolRefusal)
      return { code: "refused", message: error.message };
    return {
      code: "failed",
      message: `Sharing failed: ${String(error?.message ?? error)}`,
    };
  }

  #errorMessage(error) {
    return this.#problemOf(error).message;
  }

  /** The last link this canvas was shared at, kept on view beside what
   *  stopped a later share: `{ link, orgName }`, or null. */
  #previous() {
    if (this.lastShared) return this.lastShared;
    // From canvas.json (a viewer restarted): only a link on CodePress's own
    // site, since a cloned project's canvas.json can name any address.
    const stored = this.model.share?.();
    if (!stored?.share_url || !sameSite(stored.share_url, this.client.base))
      return null;
    // Which organization it opens for is not known here: no name is shown.
    return { link: stored.share_url, orgName: "" };
  }

  #fail(error, invite) {
    const { code, message } = this.#problemOf(error);
    if (invite) {
      this.#set({ ...this.status, invite: { phase: "error", message } });
      return;
    }
    // A link turned off is no working link: it is not offered to copy.
    const previous = code === "link_disabled" ? null : this.#previous();
    this.#set({
      phase: "error",
      code,
      message,
      ...(error?.actionUrl ? { actionUrl: error.actionUrl } : {}),
      ...(previous ? { previous } : {}),
    });
  }

  /**
   * Invites `emails` to the organization the canvas was shared to. A
   * sign-in that may not invite (`needs_org_admin`) asks CodePress for
   * that once, in the browser, then sends. Resolves the status.
   */
  async invite(input) {
    if (this.status.phase !== "done") return this.status;
    const emails = inviteEmails(input);
    const bad = emails.find((each) => !looksLikeEmail(each));
    if (!emails.length || bad) {
      this.#set({
        ...this.status,
        invite: {
          phase: "error",
          message: bad
            ? `“${bad}” is not an email address.`
            : "Type an email address to invite.",
        },
      });
      return this.status;
    }
    if (emails.length > MAX_INVITES) {
      this.#set({
        ...this.status,
        invite: {
          phase: "error",
          message: `Invite at most ${MAX_INVITES} people at once.`,
        },
      });
      return this.status;
    }
    await this.#invite(emails, false);
    return this.status;
  }

  async #invite(emails, steppedUp) {
    const org = this.status.org;
    this.#set({
      ...this.status,
      invite: { phase: "sending", message: "Inviting…" },
    });
    try {
      const answer = await this.client.callTool("invite_to_workspace", {
        emails,
        ...(org ? { organization: org } : {}),
      });
      const results = Array.isArray(answer?.results) ? answer.results : [];
      const sent = results
        .filter((each) => each.invited)
        .map((each) => each.email);
      const refused = results.filter((each) => !each.invited);
      const message = [
        sent.length
          ? `Invited ${sent.join(", ")} to ${answer.org_name ?? this.status.orgName}.`
          : "",
        ...refused.map(
          (each) => `${each.email}: ${each.error ?? "not invited"}`,
        ),
      ]
        .filter(Boolean)
        .join(" ");
      this.#set({
        ...this.status,
        invite: {
          phase: refused.length && !sent.length ? "error" : "sent",
          message,
        },
      });
    } catch (error) {
      if (
        error instanceof ToolRefusal &&
        error.code === "needs_org_admin" &&
        !steppedUp
      ) {
        await this.#signIn("invite", {
          emails,
          scope: "apps:write org:admin offline_access",
        });
        return;
      }
      if (error instanceof SignInRequired && !steppedUp) {
        await this.#signIn("invite", {
          emails,
          scope: "apps:write org:admin offline_access",
        });
        return;
      }
      this.#fail(error, true);
    }
  }

  close() {
    this.#clearPending();
    for (const resolve of this.waiters) resolve(this.status);
    this.waiters.clear();
  }
}

/**
 * A loopback listener for the sign-in's redirect when no canvas server is
 * running (`design-kit canvas share`, the MCP tool): 127.0.0.1 only, the
 * first free port from `port`, answering only `CALLBACK_PATH` addressed to
 * it by name. `onCallback(query)` resolves `{ ok, message, status? }`.
 * Resolves `{ port, redirectUri, close }`.
 */
export async function startCallbackServer({ port, onCallback }) {
  let bound = 0;
  const server = createServer((request, response) => {
    const host = String(request.headers.host ?? "").toLowerCase();
    if (host !== `127.0.0.1:${bound}` && host !== `localhost:${bound}`) {
      response.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Wrong host");
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    Promise.resolve(onCallback(url.searchParams))
      .catch((error) => ({
        ok: false,
        message: String(error?.message ?? error),
      }))
      .then((result) => {
        response.writeHead(result.status ?? 200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(callbackPage(result));
      });
  });
  bound = await listen(server, { port });
  let closing = null;
  return {
    port: bound,
    redirectUri: callbackUri(bound),
    /** Stops listening; calling it again waits for the same close. */
    close: () =>
      (closing ??= new Promise((resolve) => {
        // An answer still being written (the browser's "Sign-in did not
        // finish" page) is let finish; idle connections go now.
        server.close(() => resolve());
        server.closeIdleConnections?.();
      })),
  };
}
