/**
 * The text half of the plan bridge's injection (#14205), DOM-free and
 * ASCII-safe: a small tag-aware reading of a page's HTML, and the edits the
 * injector makes from it. The route injects into latin1 bytes and the view
 * into a string, so nothing here maps an index through a lower-cased copy or
 * assumes more than ASCII in what it matches.
 *
 * The reading is not an HTML parser. It tells a real tag from text that only
 * looks like one: comments, the raw text of `<script>` / `<style>` /
 * `<textarea>` and the like, `<template>` content, and quoted attribute
 * values (a `srcdoc` that holds a whole document, a `"</body>"` in a script's
 * string). That is all the injector asks of it.
 */

export interface HtmlAttribute {
  /** Lower-cased. */
  name: string;
  /** The value as written, quotes off and entities not decoded. */
  value: string | null;
  /** Where the attribute starts and ends (after its closing quote). */
  start: number;
  end: number;
}

export interface HtmlTag {
  /** Lower-cased. */
  name: string;
  closing: boolean;
  /** Where the tag starts (its `<`), and where it ends (after its `>`). */
  start: number;
  end: number;
  attributes: HtmlAttribute[];
  /** A `/` right before its `>` that is not the end of an unquoted value
   *  (`<rect/>`, `<circle hidden/>`; not `d=M0/>` nor `<g/ >`), as the HTML
   *  tokenizer reads it (#30019). */
  selfClosing: boolean;
}

/** Elements whose content is text, never tags. */
const RAW_TEXT = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
]);

const isSpace = (char: string) =>
  char === " " ||
  char === "\t" ||
  char === "\n" ||
  char === "\r" ||
  char === "\f";

const isAlpha = (char: string | undefined) =>
  char !== undefined && /^[A-Za-z]$/.test(char);

/** Reads a tag's name and attributes from `from` (just after its `<` or
 *  `</`); null when the text ends inside it. */
function readTag(
  html: string,
  start: number,
  from: number,
  closing: boolean,
): HtmlTag | null {
  const length = html.length;
  let i = from;
  while (i < length && !isSpace(html[i]!) && html[i] !== "/" && html[i] !== ">")
    i += 1;
  const name = html.slice(from, i).toLowerCase();
  const attributes: HtmlAttribute[] = [];
  let selfClosing = false;
  for (;;) {
    const between = i;
    while (i < length && (isSpace(html[i]!) || html[i] === "/")) i += 1;
    if (i >= length) return null;
    if (html[i] === ">") {
      selfClosing = i > between && html[i - 1] === "/";
      break;
    }
    const attributeStart = i;
    // A leading `=` is part of the name, as the HTML tokenizer has it.
    i += 1;
    while (
      i < length &&
      !isSpace(html[i]!) &&
      html[i] !== "/" &&
      html[i] !== ">" &&
      html[i] !== "="
    )
      i += 1;
    const attributeName = html.slice(attributeStart, i).toLowerCase();
    let j = i;
    while (j < length && isSpace(html[j]!)) j += 1;
    let value: string | null = null;
    if (html[j] === "=") {
      j += 1;
      while (j < length && isSpace(html[j]!)) j += 1;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        if (close === -1) return null;
        value = html.slice(j + 1, close);
        i = close + 1;
      } else {
        let k = j;
        while (k < length && !isSpace(html[k]!) && html[k] !== ">") k += 1;
        value = html.slice(j, k);
        i = k;
      }
    }
    attributes.push({
      name: attributeName,
      value,
      start: attributeStart,
      end: i,
    });
  }
  return { name, closing, start, end: i + 1, attributes, selfClosing };
}

/** The real tags of `html` in order, with comments, raw text and `<template>`
 *  content stepped over. Stops where the text ends inside a tag. */
export function* scanHtmlTags(html: string): Generator<HtmlTag> {
  const length = html.length;
  let i = 0;
  while (i < length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) return;
    if (html.startsWith("<!--", lt)) {
      // `<!-->` and `<!--->` close at once, as the tokenizer has it.
      if (html.startsWith("<!-->", lt)) i = lt + 5;
      else if (html.startsWith("<!--->", lt)) i = lt + 6;
      else {
        const close = html.indexOf("-->", lt + 4);
        i = close === -1 ? length : close + 3;
      }
      continue;
    }
    const next = html[lt + 1];
    if (next === "!" || next === "?") {
      // A doctype, CDATA or a bogus comment: to the next `>`.
      const close = html.indexOf(">", lt + 2);
      i = close === -1 ? length : close + 1;
      continue;
    }
    const closing = next === "/";
    const nameAt = closing ? lt + 2 : lt + 1;
    if (!isAlpha(html[nameAt])) {
      i = lt + 1;
      continue;
    }
    const tag = readTag(html, lt, nameAt, closing);
    if (!tag) return;
    yield tag;
    i = tag.end;
    if (closing) continue;
    if (tag.name === "template") {
      i = endOfTemplate(html, i);
    } else if (RAW_TEXT.has(tag.name)) {
      // The browser's delimiters only: NBSP or VT after the name is no end.
      const close = new RegExp(`</${tag.name}(?=[\\t\\n\\f\\r />])`, "gi");
      close.lastIndex = i;
      const found = close.exec(html);
      i = found ? found.index : length;
    }
  }
}

/** Where the `<template>` opened just before `from` ends: at its matching
 *  `</template>`, counting nested ones. */
function endOfTemplate(html: string, from: number): number {
  const tags = /<(\/?)template(?=[\s/>])/gi;
  tags.lastIndex = from;
  let depth = 1;
  for (let found = tags.exec(html); found; found = tags.exec(html)) {
    depth += found[1] ? -1 : 1;
    if (depth === 0) return found.index;
  }
  return html.length;
}

/** After a leading doctype (and the white space and comments before it); else
 *  the start. A script ahead of a doctype would put the page in quirks mode. */
export function afterDoctype(html: string): number {
  let i = 0;
  for (;;) {
    while (i < html.length && isSpace(html[i]!)) i += 1;
    if (!html.startsWith("<!--", i)) break;
    const close = html.indexOf("-->", i + 4);
    if (close === -1) return 0;
    i = close + 3;
  }
  const doctype = /^<!doctype[^>]*>/i.exec(html.slice(i, i + 4096));
  return doctype ? i + doctype[0].length : 0;
}

/** Where a page's pieces go. Each is an index into the page's text. */
export interface PlanInsertionPoints {
  /** Just inside the head, or as early as the page's opening allows: before
   *  any script of the page's own, so what the bridge listens for it hears
   *  first. */
  early: number;
  /** Where the scrollbar's style goes: the end of the head (or the start of
   *  the body), so it is in place before the page is first laid out. */
  style: number;
}

/** The two points, from the page's real tags. */
export function planInsertionPoints(html: string): PlanInsertionPoints {
  let afterHtml = -1;
  let afterHead = -1;
  let headEnd = -1;
  let bodyStart = -1;
  // The first real tag that is neither `<html>` nor `<head>`: the parser
  // starts the head's content there (a script before a late `<head>` is in
  // the head already), so nothing may be placed after it.
  let firstOther = -1;
  for (const tag of scanHtmlTags(html)) {
    if (tag.closing) {
      if (tag.name === "head" && headEnd === -1 && bodyStart === -1)
        headEnd = tag.start;
      continue;
    }
    if (tag.name === "html" && afterHtml === -1) afterHtml = tag.end;
    else if (tag.name === "head" && afterHead === -1) afterHead = tag.end;
    else if (tag.name !== "html" && tag.name !== "head" && firstOther === -1)
      firstOther = tag.start;
    if (tag.name === "body") {
      bodyStart = tag.start;
      break;
    }
  }
  const opening = afterDoctype(html);
  const base =
    afterHead !== -1 ? afterHead : afterHtml !== -1 ? afterHtml : opening;
  const early = firstOther !== -1 ? Math.min(base, firstOther) : base;
  const style =
    headEnd !== -1 ? headEnd : bodyStart !== -1 ? bodyStart : opening;
  return { early: Math.max(early, opening), style };
}

// ---- Content-Security-Policy ---------------------------------------------

/** What a page's own `<meta http-equiv="Content-Security-Policy">` needs to
 *  let the bridge's script and the scrollbar's style run. */
export interface PlanCspSources {
  /** `'sha256-...'` for the bridge's script. */
  script: string;
  /** `'sha256-...'` for the scrollbar's style. */
  style: string;
}

/** The policy with the source added to `names`' directives (the one that
 *  governs a script or style element), or to a copy of `default-src` under
 *  `fallback` when it has none of them. Everything else is kept. */
function withSource(
  directives: { name: string; values: string[] }[],
  names: string[],
  fallback: string,
  source: string,
): { name: string; values: string[] }[] {
  const governing = directives.filter((directive) =>
    names.includes(directive.name),
  );
  /** The list with the source added; the same list when it is left as is. */
  const add = (values: string[]): string[] => {
    const lower = values.map((value) => value.toLowerCase());
    if (lower.includes(source.toLowerCase())) return values;
    // With a hash or nonce in the list `'unsafe-inline'` is ignored, so a
    // list that relies on it is left to it: adding ours would shut the
    // page's own inline code out. `'strict-dynamic'` ignores it too.
    const hashed = lower.some(
      (value) => value.startsWith("'sha") || value.startsWith("'nonce-"),
    );
    if (
      lower.includes("'unsafe-inline'") &&
      !hashed &&
      !lower.includes("'strict-dynamic'")
    )
      return values;
    // `'none'` allows nothing; with the source beside it, it is dropped.
    return [
      ...values.filter((value) => value.toLowerCase() !== "'none'"),
      source,
    ];
  };
  if (governing.length > 0) {
    return directives.map((directive) => {
      if (!names.includes(directive.name)) return directive;
      const values = add(directive.values);
      return values === directive.values ? directive : { ...directive, values };
    });
  }
  const base = directives.find((directive) => directive.name === "default-src");
  if (!base) return directives;
  const values = add(base.values);
  return values === base.values
    ? directives
    : [...directives, { name: fallback, values }];
}

/** CSP's white space: ASCII only (a 0xA0 byte of a latin1 page is not one). */
const CSP_SPACE = /[ \t\n\r\f]+/;

/** One policy (no commas) with the bridge's sources added; the policy as it
 *  was written when it needs none. */
function editPolicy(policy: string, sources: PlanCspSources): string {
  const before = policy
    .split(";")
    .map((part) => part.split(CSP_SPACE).filter(Boolean))
    .filter((tokens) => tokens.length > 0)
    .map(([name, ...values]) => ({ name: name!.toLowerCase(), values }));
  let directives = withSource(
    before,
    ["script-src-elem", "script-src"],
    "script-src",
    sources.script,
  );
  directives = withSource(
    directives,
    ["style-src-elem", "style-src"],
    "style-src",
    sources.style,
  );
  if (directives === before) return policy;
  const same =
    directives.length === before.length &&
    directives.every((directive, n) => directive.values === before[n]!.values);
  if (same) return policy;
  return directives
    .map((directive) => [directive.name, ...directive.values].join(" "))
    .join("; ");
}

/** A policy's text with the bridge's sources added to each policy in it. */
export function editCspContent(content: string, sources: PlanCspSources) {
  return content
    .split(",")
    .map((policy) => {
      if (!policy.trim()) return policy;
      const edited = editPolicy(policy, sources);
      // An edited policy is written out whole; the space before it stays.
      return edited === policy
        ? policy
        : /^[ \t\n\r\f]*/.exec(policy)![0] + edited;
    })
    .join(",");
}

const ENTITIES: Record<string, string> = {
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&#x27;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
};

/** The attribute's text with the character references this reads decoded:
 *  the five named ones and ASCII numeric ones. Any other is left standing. */
const decodeAttribute = (value: string) =>
  value.replace(
    /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|(quot|apos|lt|gt|amp));/g,
    (entity, hex?: string, dec?: string, named?: string) => {
      if (named) return ENTITIES[`&${named};`]!;
      const code = hex ? parseInt(hex, 16) : parseInt(dec!, 10);
      return code > 0 && code < 128 ? String.fromCharCode(code) : entity;
    },
  );

const encodeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The edits (replace `[start, end)` with `text`) that give every
 *  `<meta http-equiv="Content-Security-Policy">` of the page the sources. A
 *  policy that holds an entity this does not read is left as the page wrote
 *  it, rather than written back changed. */
export function cspEdits(
  html: string,
  sources: PlanCspSources,
): { start: number; end: number; text: string }[] {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const tag of scanHtmlTags(html)) {
    if (tag.closing || tag.name !== "meta") continue;
    const equiv = tag.attributes.find((a) => a.name === "http-equiv");
    if (equiv?.value?.trim().toLowerCase() !== "content-security-policy")
      continue;
    const content = tag.attributes.find((a) => a.name === "content");
    if (content?.value == null) continue;
    const before = decodeAttribute(content.value);
    if (/&[#A-Za-z0-9]+;/.test(before)) continue;
    const after = editCspContent(before, sources);
    if (after === before) continue;
    edits.push({
      start: content.start,
      end: content.end,
      text: `content="${encodeAttribute(after)}"`,
    });
  }
  return edits;
}

// ---- SHA-256 --------------------------------------------------------------

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotr = (value: number, bits: number) =>
  (value >>> bits) | (value << (32 - bits));

/** SHA-256 of `bytes`. Synchronous, so the hashes are ready at module load in
 *  the browser (where Web Crypto's digest is async) and in Node alike. */
function sha256(bytes: Uint8Array): Uint8Array {
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ];
  const w = new Array<number>(64);
  for (let block = 0; block < padded.length; block += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(block + t * 4);
    for (let t = 16; t < 64; t += 1) {
      const a = w[t - 15]!;
      const b = w[t - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) | 0;
    }
    let [a, b, c, d, e, f, g, i] = h as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let t = 0; t < 64; t += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choose = (e & f) ^ (~e & g);
      const t1 = (i + s1 + choose + K[t]! + w[t]!) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + majority) | 0;
      i = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    const next = [a, b, c, d, e, f, g, i];
    for (let n = 0; n < 8; n += 1) h[n] = (h[n]! + next[n]!) | 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((word, n) => outView.setUint32(n * 4, word >>> 0));
  return out;
}

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(bytes: Uint8Array): string {
  let out = "";
  for (let n = 0; n < bytes.length; n += 3) {
    const chunk =
      (bytes[n]! << 16) | ((bytes[n + 1] ?? 0) << 8) | (bytes[n + 2] ?? 0);
    out += BASE64[(chunk >> 18) & 63]! + BASE64[(chunk >> 12) & 63]!;
    out += n + 1 < bytes.length ? BASE64[(chunk >> 6) & 63]! : "=";
    out += n + 2 < bytes.length ? BASE64[chunk & 63]! : "=";
  }
  return out;
}

/** A CSP source for an inline script's or style's exact text: `'sha256-…'`. */
export function cspHashSource(text: string): string {
  return `'sha256-${base64(sha256(new TextEncoder().encode(text)))}'`;
}
