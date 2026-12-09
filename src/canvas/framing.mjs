/**
 * Whether a URL page can be framed on the canvas (`design-kit canvas`): the
 * CLI asks the site itself (a HEAD, or a GET when HEAD is refused) and reads
 * what its answer says of framing, `X-Frame-Options` and a
 * `Content-Security-Policy`'s `frame-ancestors`. A site that refuses, or
 * cannot be asked, is drawn as a link card with Open in browser, never as a
 * blank frame.
 */

/** How long one check may take. */
export const FRAME_CHECK_TIMEOUT_MS = 6_000;

/** A site's framing answer: `allowed`, or `refused` with why. */
export function framingFromHeaders(headers, status = 200) {
  const get = (name) =>
    typeof headers?.get === "function"
      ? headers.get(name)
      : (headers?.[name] ?? null);
  if (status >= 400)
    return { frame: "refused", reason: `the site answered ${status}` };
  const xfo = String(get("x-frame-options") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const denied = xfo.find(
    (value) => value === "deny" || value === "sameorigin",
  );
  if (denied)
    return {
      frame: "refused",
      reason: `X-Frame-Options: ${denied.toUpperCase()}`,
    };
  // Several policies may arrive joined by commas; each one must allow it.
  const policies = String(get("content-security-policy") ?? "")
    .split(",")
    .map((policy) => policy.trim())
    .filter(Boolean);
  for (const policy of policies) {
    const directive = policy
      .split(";")
      .map((part) => part.trim())
      .find((part) => /^frame-ancestors(\s|$)/i.test(part));
    if (!directive) continue;
    const sources = directive.split(/\s+/).slice(1);
    if (!ancestorsAllowCanvas(sources))
      return {
        frame: "refused",
        reason: `Content-Security-Policy: ${directive}`,
      };
  }
  return { frame: "allowed" };
}

/** Whether `frame-ancestors` sources let the canvas (a loopback page, or a
 *  file) frame the site: `*`, a scheme the canvas is on, or a loopback
 *  host. `'self'` and `'none'` do not. */
function ancestorsAllowCanvas(sources) {
  return sources.some((source) => {
    const value = source.toLowerCase();
    if (value === "*" || value === "http:" || value === "file:") return true;
    return /^(https?:\/\/)?(127\.0\.0\.1|localhost)(:(\d+|\*))?\/?$/.test(
      value,
    );
  });
}

/**
 * Asks `url` whether it may be framed. Resolves `{ frame, reason? }`:
 * `allowed`, `refused`, or `unknown` when the site could not be reached
 * (offline, a timeout), which the viewer draws as a link card too.
 */
export async function checkFraming(
  url,
  { timeoutMs = FRAME_CHECK_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {},
) {
  const ask = async (method) => {
    const response = await fetchImpl(url, {
      method,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "design-kit-canvas" },
    });
    // Only the headers matter: a GET's body is never read.
    if (method === "GET") response.body?.cancel().catch(() => {});
    return response;
  };
  // Top-level names reserved never to resolve (RFC 2606): not looked up.
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { frame: "unknown", reason: "not a URL" };
  }
  if (/(^|\.)(example|test|invalid)$/.test(host))
    return { frame: "unknown", reason: "the site could not be reached" };
  try {
    let response;
    try {
      response = await ask("HEAD");
    } catch {
      response = null;
    }
    // Some sites refuse HEAD, or answer it differently: ask with GET.
    if (!response || response.status >= 400) response = await ask("GET");
    return framingFromHeaders(response.headers, response.status);
  } catch (error) {
    return {
      frame: "unknown",
      reason:
        error?.name === "TimeoutError"
          ? "the site did not answer in time"
          : "the site could not be reached",
    };
  }
}
