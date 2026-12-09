/**
 * A stand-in CodePress for sharing tests: a `fetch` answering OAuth
 * discovery, registration, the code and refresh grants (checking S256
 * PKCE) and the Platform MCP tools sharing calls. No network.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const BASE = "https://api.codepress.test";

const b64url = (buffer) =>
  buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/**
 * A stand-in CodePress: OAuth discovery, registration, the code and refresh
 * grants (checking S256 PKCE), and the Platform MCP tools sharing calls.
 * `orgs` are the organizations the sign-in can act in, the first the
 * default; `canvases` holds what was published, by id.
 */
export function fakeCodePress({
  orgs = [{ slug: "acme", name: "Acme" }],
  ...options
} = {}) {
  const calls = [];
  const issued = { access: new Set(), refresh: new Set() };
  const codes = new Map();
  const canvases = new Map();
  let serial = 0;
  const fake = {
    calls,
    canvases,
    orgs,
    offline: false,
    linkDisabled: new Set(),
    /** Tokens CodePress gave out: none may appear in the project. */
    issued,
    /** The person's consent at the authorize URL: a code for it. */
    consent(url, { scope } = {}) {
      const params = new URL(url).searchParams;
      const code = `code-${(serial += 1)}`;
      codes.set(code, {
        challenge: params.get("code_challenge"),
        redirect: params.get("redirect_uri"),
        scope: scope ?? params.get("scope"),
      });
      return { code, state: params.get("state") };
    },
    expire() {
      issued.access.clear();
    },
  };
  const token = (scope) => {
    const access = `at-${(serial += 1)}-secret`;
    const refresh = `rt-${(serial += 1)}-secret`;
    issued.access.add(access);
    issued.refresh.add(refresh);
    fake.scopes.set(access, scope);
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: 900,
      scope,
      token_type: "Bearer",
    };
  };
  fake.scopes = new Map();
  fake.othersPages = new Set();
  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const toolResult = (body) =>
    json(200, {
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: JSON.stringify(body) }] },
    });
  const toolError = (status, detail, structured) =>
    json(200, {
      jsonrpc: "2.0",
      id: 1,
      result: {
        isError: true,
        content: [{ type: "text", text: `HTTP ${status}: ${detail}` }],
        ...(structured ? { structuredContent: { detail, ...structured } } : {}),
      },
    });
  fake.fetch = async (input, init = {}) => {
    if (fake.offline) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : "";
    calls.push({
      method,
      path: url.pathname,
      body,
      headers: init.headers ?? {},
    });
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json(200, {
        resource: `${BASE}/mcp`,
        authorization_servers: [BASE],
      });
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json(200, {
        issuer: BASE,
        authorization_endpoint: `${BASE}/authorize`,
        token_endpoint: `${BASE}/token`,
        registration_endpoint: `${BASE}/register`,
      });
    if (url.pathname === "/register") {
      const meta = JSON.parse(body);
      assert.ok(meta.redirect_uris.length <= 20);
      return json(201, {
        client_id: `client-${(serial += 1)}`,
        redirect_uris: meta.redirect_uris,
      });
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        const held = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        const challenge = b64url(
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest(),
        );
        if (
          !held ||
          held.challenge !== challenge ||
          held.redirect !== form.get("redirect_uri")
        )
          return json(400, { error: "invalid_grant" });
        return json(200, token(held.scope));
      }
      if (form.get("grant_type") === "refresh_token") {
        const old = form.get("refresh_token");
        if (!issued.refresh.has(old))
          return json(400, { error: "invalid_grant" });
        issued.refresh.delete(old);
        return json(200, token("apps:write offline_access"));
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/mcp") {
      const auth = String(init.headers?.Authorization ?? "");
      const bearer = auth.replace(/^Bearer /, "");
      if (!issued.access.has(bearer)) return new Response("", { status: 401 });
      const { params } = JSON.parse(body);
      const args = params.arguments;
      if (params.name === "list_organizations")
        return toolResult({
          default: orgs[0]?.slug ?? "",
          organizations: orgs,
        });
      if (params.name === "publish_canvas") {
        const org = args.organization ?? orgs[0].slug;
        if (options.publishStatus)
          return toolError(
            options.publishStatus.status,
            options.publishStatus.detail,
            options.publishStatus.structured,
          );
        if (args.canvas_id) {
          const held = canvases.get(args.canvas_id);
          // As CodePress answers a route's refusal over MCP: words only.
          if (!held || held.org !== org)
            return toolError(
              404,
              "No canvas with this id that you published in Acme. Publish without canvas_id to make a new one.",
            );
          if (fake.othersPages.has(args.canvas_id))
            return toolError(
              409,
              "A page of this canvas was published by someone else. Publish without canvas_id to make a new canvas.",
            );
          if (fake.linkDisabled.has(args.canvas_id))
            return toolError(
              409,
              `This canvas's link was turned off in CodePress, so sharing it again leaves it off and changes nothing. Turn sharing back on at https://codepress.test/dashboard/${org}/apps/canvas-1, then share again.`,
            );
          held.pages = args.pages;
          return toolResult({
            canvas_id: args.canvas_id,
            share_url: held.url,
            share_audience: "org",
            org_name: orgs.find((o) => o.slug === org)?.name ?? org,
            org_slug: org,
            page_count: args.pages.length,
            created: false,
            pages_changed: 1,
            pages_removed: 0,
            app_url: "",
          });
        }
        const id = `cv-${String((serial += 1)).padStart(32, "0")}`;
        const shareUrl = `https://codepress.test/share/${id.slice(-6)}`;
        canvases.set(id, { org, url: shareUrl, pages: args.pages });
        return toolResult({
          canvas_id: id,
          share_url: shareUrl,
          share_audience: "org",
          org_name: orgs.find((o) => o.slug === org)?.name ?? org,
          org_slug: org,
          page_count: args.pages.length,
          created: true,
          pages_changed: args.pages.length,
          pages_removed: 0,
          app_url: "",
        });
      }
      if (params.name === "invite_to_workspace") {
        if (!String(fake.scopes.get(bearer) ?? "").includes("org:admin"))
          return toolError(
            403,
            "Reconnect and tick Organization administration.",
            { code: "needs_org_admin" },
          );
        return toolResult({
          org_name: "Acme",
          results: args.emails.map((email) => ({ email, invited: true })),
          settings_url: "",
        });
      }
      return toolError(404, "no such tool");
    }
    return json(404, {});
  };
  return fake;
}
