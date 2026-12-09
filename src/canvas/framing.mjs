/**
 * Whether a URL page can be framed on the canvas (`design-kit canvas`): the
 * CLI asks the site itself (a HEAD, or a GET when HEAD is refused) and reads
 * what its answer says of framing, `X-Frame-Options` and a
 * `Content-Security-Policy`'s `frame-ancestors`. A site that refuses, or
 * cannot be asked, is drawn as a link card with Open in browser, never as a
 * blank frame.
 *
 * A folder can come from someone else (a cloned repository), and its `.url`
 * files and canvas.json may name any URL. So the check never asks a private
 * address: each host, and each redirect's, is looked up first, a host with
 * any loopback, private, link-local, unspecified or carrier-grade NAT
 * address is not asked (`unknown`), and the request connects to the address
 * that was checked, so a second DNS answer cannot change it.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/** How long one check may take. */
export const FRAME_CHECK_TIMEOUT_MS = 6_000;

/** How many redirects one check follows. */
export const FRAME_CHECK_MAX_REDIRECTS = 5;

/** Why a private host was not asked, as the link card's reason says it. */
export const PRIVATE_ADDRESS_REASON =
  "the canvas doesn't check private network addresses";

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // unspecified ("this network")
  ["10.0.0.0", 8], // private (RFC 1918)
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private (RFC 1918)
  ["192.168.0.0", 16], // private (RFC 1918)
])
  PRIVATE.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback and IPv4-compatible
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
])
  PRIVATE.addSubnet(network, prefix, "ipv6");

/** The IPv4 address an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, or
 *  `::ffff:7f00:1`) carries, or null. */
function mappedIPv4(address) {
  const match = /^::ffff:(.+)$/i.exec(address);
  if (!match) return null;
  const tail = match[1];
  if (isIP(tail) === 4) return tail;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
  if (!hex) return null;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/**
 * Whether `address` (an IP address) is one the canvas never asks: loopback,
 * private (RFC 1918, fc00::/7), link-local (169.254.0.0/16, fe80::/10),
 * unspecified, or carrier-grade NAT (100.64.0.0/10), IPv4-mapped IPv6
 * included. Anything that is not an IP address counts as private.
 */
export function isPrivateAddress(address) {
  const value = String(address ?? "").replace(/^\[|\]$/g, "");
  // A zone (`fe80::1%en0`) only names an interface: check the address.
  const bare = value.replace(/%.*$/, "");
  const family = isIP(bare);
  if (family === 4) return PRIVATE.check(bare, "ipv4");
  if (family !== 6) return true;
  // The URL parser writes an IPv6 address one way (`0::FFFF:7F00:1` is
  // `::ffff:7f00:1`), so each form is read alike.
  const canonical = new URL(`http://[${bare}]/`).hostname.slice(1, -1);
  const mapped = mappedIPv4(canonical);
  if (mapped) return PRIVATE.check(mapped, "ipv4");
  return PRIVATE.check(canonical, "ipv6");
}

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

/** Looks up every address of `hostname` (`dns.lookup` with `all`). */
function systemLookup(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/**
 * A `lookup` for `http.request` that answers with `address` only: the
 * connection goes to the address that was checked, and DNS is not asked a
 * second time. Answers in both shapes Node asks for (`all` or not).
 */
export function pinnedLookup(address, family) {
  return (_hostname, options, callback) => {
    const done = typeof options === "function" ? options : callback;
    if (typeof options === "object" && options?.all)
      return done(null, [{ address, family }]);
    return done(null, address, family);
  };
}

/** Ends a check without asking further: `reason` is the card's. */
class FrameCheckStop extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const unbracket = (hostname) => hostname.replace(/^\[|\]$/g, "");

/** One request to `target` (a URL) pinned to `address`: Node connects to
 *  `address` whatever DNS says of the host, which is still sent as the
 *  `Host` (and TLS name). Resolves `{ status, headers, location }`; the body
 *  is never read. */
export function askPinned(
  target,
  { method, address, family, signal, connect },
) {
  return new Promise((resolve, reject) => {
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const hostname = unbracket(target.hostname);
    const port =
      Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const req = send(
      {
        method,
        hostname,
        port,
        path: `${target.pathname}${target.search}`,
        headers: { "User-Agent": "design-kit-canvas" },
        signal,
        lookup: pinnedLookup(address, family),
        // A fresh connection each time, so no pooled socket outlives the
        // check; a test's `connect` stands in for Node's own.
        ...(connect
          ? {
              createConnection: () =>
                connect({
                  address,
                  family,
                  port,
                  protocol: target.protocol,
                  hostname,
                }),
            }
          : { agent: false }),
      },
      (res) => {
        const { statusCode: status = 0, headers } = res;
        // Only the headers matter: the body is never read.
        res.destroy();
        resolve({ status, headers, location: headers.location ?? null });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** The address to connect to for `target`, or a stop when its host is not
 *  one the canvas asks. */
async function checkedAddress(target, lookup) {
  const hostname = unbracket(target.hostname).toLowerCase();
  const literal = isIP(hostname);
  if (literal) {
    if (isPrivateAddress(hostname))
      throw new FrameCheckStop(PRIVATE_ADDRESS_REASON);
    return { address: hostname, family: literal };
  }
  // Top-level names reserved never to resolve (RFC 2606): not looked up.
  if (/(^|\.)(example|test|invalid)\.?$/.test(hostname))
    throw new FrameCheckStop("the site could not be reached");
  let answers;
  try {
    answers = await lookup(hostname);
  } catch {
    throw new FrameCheckStop("the site could not be reached");
  }
  const list = (Array.isArray(answers) ? answers : [answers]).filter(
    (answer) => typeof answer?.address === "string",
  );
  if (!list.length) throw new FrameCheckStop("the site could not be reached");
  // Any private answer refuses the host: which address a connection would
  // use is not ours to choose.
  if (list.some((answer) => isPrivateAddress(answer.address)))
    throw new FrameCheckStop(PRIVATE_ADDRESS_REASON);
  const { address } = list[0];
  return { address, family: isIP(address) };
}

/** Asks `url` with `method`, following redirects by hand and checking each
 *  hop's host first. Resolves the last answer `{ status, headers }`. */
async function askFollowing(url, { method, lookup, connect, signal }) {
  let target = new URL(url);
  for (let hop = 0; ; hop += 1) {
    if (target.protocol !== "http:" && target.protocol !== "https:")
      throw new FrameCheckStop("not an http or https URL");
    const { address, family } = await checkedAddress(target, lookup);
    signal.throwIfAborted();
    const answer = await askPinned(target, {
      method,
      address,
      family,
      signal,
      connect,
    });
    const redirect = [301, 302, 303, 307, 308].includes(answer.status);
    if (!redirect || !answer.location) return answer;
    if (hop >= FRAME_CHECK_MAX_REDIRECTS)
      throw new FrameCheckStop("the site redirected too many times");
    try {
      target = new URL(String(answer.location), target);
    } catch {
      throw new FrameCheckStop("the site redirected to something not a URL");
    }
  }
}

/** Rejects with `signal`'s reason (a `TimeoutError`) once it aborts. */
function whenAborted(signal) {
  return new Promise((_, reject) => {
    const fail = () => reject(signal.reason);
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

/**
 * Asks `url` whether it may be framed. Resolves `{ frame, reason? }`:
 * `allowed`, `refused`, or `unknown` when the site could not be reached
 * (offline, a timeout) or was not asked (a private address), which the
 * viewer draws as a link card too.
 *
 * `lookup(hostname)` resolves the host's addresses as `dns.lookup` with
 * `all: true` does; `connect({ address, family, port, protocol, hostname })`
 * returns the socket a request uses (default: Node's own, to `address`).
 * Tests pass both, to answer offline.
 */
export async function checkFraming(
  url,
  { timeoutMs = FRAME_CHECK_TIMEOUT_MS, lookup = systemLookup, connect } = {},
) {
  try {
    new URL(url);
  } catch {
    return { frame: "unknown", reason: "not a URL" };
  }
  const ask = (method) => {
    const signal = AbortSignal.timeout(timeoutMs);
    return Promise.race([
      askFollowing(url, { method, lookup, connect, signal }),
      whenAborted(signal),
    ]);
  };
  try {
    let response;
    try {
      response = await ask("HEAD");
    } catch (error) {
      if (error instanceof FrameCheckStop) throw error;
      response = null;
    }
    // Some sites refuse HEAD, or answer it differently: ask with GET.
    if (!response || response.status >= 400) response = await ask("GET");
    return framingFromHeaders(response.headers, response.status);
  } catch (error) {
    if (error instanceof FrameCheckStop)
      return { frame: "unknown", reason: error.reason };
    return {
      frame: "unknown",
      reason:
        error?.name === "TimeoutError"
          ? "the site did not answer in time"
          : "the site could not be reached",
    };
  }
}
