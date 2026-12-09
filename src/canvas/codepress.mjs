/**
 * Talking to CodePress for "Share with your team": sign-in over OAuth 2.1
 * (discovery, dynamic client registration on first use, S256 PKCE and a
 * loopback redirect to this machine), then Platform MCP tool calls
 * (`publish_canvas`, `invite_to_workspace`, `list_organizations`) with the
 * access token, refreshed when it runs out.
 *
 * Tokens live only in the `AccountStore` (the OS user config folder). No
 * error, log line or result this module makes carries one.
 */
import { createHash, randomBytes } from "node:crypto";

/** The path the loopback redirect comes back to, on the canvas's port. */
export const CALLBACK_PATH = "/_canvas/oauth/callback";
/** What sharing asks for: publishing canvases, and a refresh token. */
export const SHARE_SCOPES = "apps:write offline_access";
export const CLIENT_NAME = "design-kit canvas";
/** How long before it runs out an access token is refreshed. */
const REFRESH_EARLY_MS = 60_000;
/** How long one sign-in waits for the browser before it is abandoned. */
export const SIGN_IN_TIMEOUT_MS = 15 * 60_000;

export function callbackUri(port) {
  return `http://127.0.0.1:${port}${CALLBACK_PATH}`;
}

/** The redirect URIs of the client one registration makes: every port
 *  `design-kit canvas` tries (the server allows 20 to a client). */
export function redirectUrisFrom(first, count = 20) {
  return Array.from({ length: count }, (_, i) => callbackUri(first + i));
}

const base64url = (bytes) =>
  Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export function pkcePair() {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Sign-in is needed: no tokens, or CodePress refused them. */
export class SignInRequired extends Error {
  constructor(message = "Sign in to CodePress to share.") {
    super(message);
    this.name = "SignInRequired";
  }
}

/** CodePress could not be reached (offline, DNS, a timeout). */
export class OfflineError extends Error {
  constructor(
    message = "CodePress couldn’t be reached. Check your connection, then try again.",
  ) {
    super(message);
    this.name = "OfflineError";
  }
}

/** A tool answered with a refusal: `code`, `reason` and `detail` when it
 *  named one, and the HTTP status it carried. */
export class ToolRefusal extends Error {
  constructor({ text, code, reason, detail, status }) {
    super(detail || text || "CodePress refused the request.");
    this.name = "ToolRefusal";
    this.code = code ?? null;
    this.reason = reason ?? null;
    this.status = status ?? null;
  }
}

/** The HTTP status a tool error's text starts with (`HTTP 404: …`). */
export function statusOfToolText(text) {
  const match = /^HTTP (\d{3})\b/.exec(String(text ?? ""));
  return match ? Number(match[1]) : null;
}

/** What `fetch` gave for an unreachable host, as an OfflineError. */
function offline(error) {
  if (error instanceof OfflineError) return error;
  return new OfflineError();
}

export class CodePressClient {
  /**
   * @param {{ store: import("./account.mjs").AccountStore,
   *   fetch?: typeof fetch, now?: () => number }} options
   */
  constructor({ store, fetch: fetchImpl = globalThis.fetch, now = Date.now }) {
    this.store = store;
    this.fetch = fetchImpl;
    this.now = now;
    this.metadata = null;
    this.refreshing = null;
  }

  get base() {
    return this.store.base;
  }

  async #get(url) {
    let response;
    try {
      response = await this.fetch(url, {
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      throw offline(error);
    }
    if (!response.ok) {
      const error = new Error(`${url} answered ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  /** The OAuth endpoints and the MCP resource, from CodePress's discovery
   *  documents (RFC 9728, RFC 8414). */
  async discover() {
    if (this.metadata) return this.metadata;
    const protectedResource = await this.#get(
      `${this.base}/.well-known/oauth-protected-resource/mcp`,
    );
    const issuer = String(
      protectedResource.authorization_servers?.[0] ?? this.base,
    ).replace(/\/+$/, "");
    const server = await this.#get(
      `${issuer}/.well-known/oauth-authorization-server`,
    );
    this.metadata = {
      resource: String(protectedResource.resource ?? `${this.base}/mcp`),
      authorizationEndpoint: String(server.authorization_endpoint),
      tokenEndpoint: String(server.token_endpoint),
      registrationEndpoint: String(server.registration_endpoint),
    };
    return this.metadata;
  }

  /** A registered client whose redirect URIs include `redirectUri`:
   *  the one kept, or a new registration (all canvas ports at once when
   *  `redirectUri` is one of them). */
  async #clientFor(redirectUri, registerUris) {
    const kept = this.store.clientFor(redirectUri);
    if (kept) return kept;
    const { registrationEndpoint } = await this.discover();
    const redirectUris = registerUris?.includes(redirectUri)
      ? registerUris
      : [redirectUri];
    let response;
    try {
      response = await this.fetch(registrationEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          redirect_uris: redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          application_type: "native",
          scope: SHARE_SCOPES,
        }),
      });
    } catch (error) {
      throw offline(error);
    }
    if (!response.ok) {
      const error = new Error(
        `CodePress did not register this machine (HTTP ${response.status}).`,
      );
      error.status = response.status;
      throw error;
    }
    const body = await response.json();
    const client = {
      client_id: String(body.client_id),
      redirect_uris: Array.isArray(body.redirect_uris)
        ? body.redirect_uris
        : redirectUris,
    };
    this.store.addClient(client);
    return client;
  }

  /**
   * Starts a sign-in whose browser comes back to `redirectUri`. Resolves
   * `{ url, state, finish }`: open `url` in the browser; when the redirect
   * arrives, `finish(params)` (its query) exchanges the code for tokens and
   * keeps them. `finish` rejects with `SignInCancelled` when the person
   * cancelled or denied consent.
   */
  async beginSignIn({ redirectUri, registerUris, scope = SHARE_SCOPES }) {
    const metadata = await this.discover();
    const client = await this.#clientFor(redirectUri, registerUris);
    const { verifier, challenge } = pkcePair();
    const state = base64url(randomBytes(24));
    const url = new URL(metadata.authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: metadata.resource,
      scope,
      state,
    }).toString();
    const finish = async (params) => {
      const get = (name) =>
        params instanceof URLSearchParams ? params.get(name) : params[name];
      if (get("state") !== state)
        throw new Error("This sign-in answer is not for this sign-in.");
      const error = get("error");
      if (error) throw new SignInCancelled(error);
      const code = get("code");
      if (!code) throw new Error("CodePress sent no sign-in code.");
      const tokens = await this.#token({
        client_id: client.client_id,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: metadata.resource,
      });
      this.store.saveTokens({ ...tokens, client_id: client.client_id });
    };
    return { url: url.toString(), state, finish };
  }

  async #token(form) {
    const { tokenEndpoint } = await this.discover();
    let response;
    try {
      response = await this.fetch(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });
    } catch (error) {
      throw offline(error);
    }
    let body = {};
    try {
      body = await response.json();
    } catch {
      // Not JSON: judged by its status below.
    }
    if (!response.ok || typeof body.access_token !== "string") {
      const error = new Error(
        `CodePress refused the sign-in (${body.error ?? `HTTP ${response.status}`}).`,
      );
      error.oauthError = body.error ?? null;
      error.status = response.status;
      throw error;
    }
    const expiresIn = Number(body.expires_in);
    return {
      access_token: body.access_token,
      ...(typeof body.refresh_token === "string"
        ? { refresh_token: body.refresh_token }
        : {}),
      expires_at:
        this.now() + (Number.isFinite(expiresIn) ? expiresIn : 900) * 1000,
      ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
    };
  }

  /** Whether tokens are kept for this CodePress. */
  signedIn() {
    return this.store.tokens() !== null;
  }

  /** A current access token: the kept one, or a refreshed one. Throws
   *  `SignInRequired` when there is none or the refresh is refused. */
  async accessToken({ force = false } = {}) {
    const tokens = this.store.tokens();
    if (!tokens) throw new SignInRequired();
    if (!force && tokens.expires_at - REFRESH_EARLY_MS > this.now())
      return tokens.access_token;
    if (!tokens.refresh_token || !tokens.client_id) {
      this.store.dropTokens();
      throw new SignInRequired();
    }
    // One refresh at a time: a refresh token is used once.
    this.refreshing ??= (async () => {
      const metadata = await this.discover();
      try {
        const next = await this.#token({
          client_id: tokens.client_id,
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          resource: metadata.resource,
        });
        this.store.saveTokens({
          refresh_token: tokens.refresh_token,
          ...next,
          client_id: tokens.client_id,
        });
        return next.access_token;
      } catch (error) {
        if (error instanceof OfflineError) throw error;
        if (error.oauthError !== "invalid_grant") throw error;
        // Another process (the viewer and `canvas share` share the file)
        // may have used this refresh token first and kept new ones.
        const now = this.store.tokens();
        if (now && now.refresh_token !== tokens.refresh_token) {
          if (now.expires_at - REFRESH_EARLY_MS > this.now())
            return now.access_token;
          throw new SignInRequired();
        }
        this.store.dropTokens();
        throw new SignInRequired();
      }
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /**
   * Calls a Platform MCP tool. Resolves its JSON answer; rejects with
   * `ToolRefusal` for a refusal, `SignInRequired` when the tokens are no
   * longer accepted, or `OfflineError`.
   */
  async callTool(name, args) {
    const { resource } = await this.discover();
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.accessToken({ force: attempt > 0 });
      let response;
      try {
        response = await this.fetch(resource, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
      } catch (error) {
        throw offline(error);
      }
      if (response.status === 401) {
        if (attempt === 0) continue;
        this.store.dropTokens();
        throw new SignInRequired();
      }
      if (response.status === 403)
        throw new ToolRefusal({
          code: "insufficient_scope",
          status: 403,
          detail:
            "This sign-in cannot do that. Sign in again and allow it when CodePress asks.",
        });
      if (!response.ok)
        throw new ToolRefusal({
          status: response.status,
          detail: `CodePress answered HTTP ${response.status}. Try again in a moment.`,
        });
      const body = await response.json();
      if (body.error)
        throw new ToolRefusal({
          detail: String(
            body.error.message ?? "CodePress refused the request.",
          ),
        });
      const result = body.result ?? {};
      const text = String(result.content?.[0]?.text ?? "");
      if (result.isError) {
        const structured = result.structuredContent ?? {};
        throw new ToolRefusal({
          text: text.replace(/^HTTP \d{3}:\s*/, ""),
          code: structured.code,
          reason: structured.reason,
          detail: structured.detail,
          status: statusOfToolText(text),
        });
      }
      if (
        result.structuredContent &&
        typeof result.structuredContent === "object"
      )
        return result.structuredContent;
      try {
        return JSON.parse(text);
      } catch {
        return { text };
      }
    }
  }
}

/** The person cancelled sign-in or denied consent. */
export class SignInCancelled extends Error {
  constructor(error = "access_denied") {
    super("Sign-in cancelled");
    this.name = "SignInCancelled";
    this.oauthError = error;
  }
}
