/**
 * The Static Twin (#30016): a page of the plan canvas drawn without a frame.
 *
 * A live page is an `<iframe>`: its own document, scripts, compositor
 * layers and memory. A canvas of forty designs cannot keep forty of them,
 * so the pages the person is not using are drawn as their twin instead: the
 * same HTML (or the DOM the live page last had, `cp-plan-dom-snapshot`),
 * compiled into an open shadow root that runs no script, isolated from the
 * host's CSS, at the page's own viewport, so a phone page's breakpoints and
 * `vh` lengths are the phone's whatever the window's width. The person never
 * sees the difference: a twin and its live page draw the same pixels, and
 * the canvas swaps one for the other under them.
 *
 * This file is the compiler and the DOM half, with no React (the component
 * is `ShadowTwinView.tsx`). It reads HTML with the canvas's own tag scanner
 * (`planBridgeHtml.ts`) and reimplements the kit's figure isolation
 * (`src/kit.mjs`, `pageFigureHtml`), which the canvas cannot import:
 *
 * - `<html>` and `<body>` become `<cp-page-html class="cp-page-root">` and
 *   `<cp-page-body>`, and the page's selectors follow them at the same
 *   specificity (`:root` → `.cp-page-root`, `html` → `cp-page-html`,
 *   `body` → `cp-page-body`, CSS nesting too);
 * - viewport units become px of the page's box, and width, height and
 *   orientation `@media` queries are decided against it;
 * - `position: fixed` stays: the twin's host (`contain: paint`) is what it is
 *   fixed to, as its frame's screen is, so a bar stands where it does live,
 *   scrolled or not, inside its card (#33435);
 * - animations, transitions and `will-change` are off while the page is a twin
 *   (WebKit's compositor).
 *   A flat twin (touch WebKit below 50%) scrolls nothing and has no 3D
 *   transform without depth, for the same reason (`setTwinFlat`, #33476);
 * - scripts, frames, plugins, `<meta>`, `<base>`, handlers and
 *   `javascript:` URLs are dropped, as text and again in the parsed tree;
 * - a kit figure (`kit figure --page`, #30585), a declarative shadow root
 *   (`<template shadowrootmode>`, its host's first element child), is kept,
 *   swept by the same rules, and attached by hand as a nested shadow root
 *   (`renderTwin`); its CSS, isolated at the figure's box by the kit, is
 *   left as it is. Every other `<template>` goes with its content;
 * - one constructable `CSSStyleSheet` per distinct transformed CSS is shared
 *   by every twin that uses it (`twinSheet`), and `@font-face` rules, which a
 *   shadow root does not load, go once into the document's head.
 */

import { callOwn, closestOwn, readElement, readOwn } from "./domRead.ts";
import { scanHtmlTags, type HtmlTag } from "./planBridgeHtml.ts";

/** The box a page is drawn in, in CSS px: its viewport. */
export interface TwinBox {
  width: number;
  height: number;
}

/** A page compiled for its twin (`compileTwin`). */
export interface CompiledTwin {
  /** The shadow root's CSS: the stand-ins' base layer and the page's. */
  css: string;
  /** `css`'s digest, the key its shared sheet is kept under. */
  cssKey: string;
  /** `@font-face` rules, for the document (`hoistTwinFonts`). */
  fonts: string[];
  /** `<cp-page-html …><cp-page-body …>…</cp-page-body></cp-page-html>`. */
  markup: string;
  /** The page draws nothing until a script runs (`isScriptRenderedHtml`). */
  scriptOnly: boolean;
  /** The canvas runtime the page names (`data-cpc-runtime`), or null. */
  runtime: string | null;
}

/** How many transformed stylesheets are kept for sharing (`twinSheet`). */
export const TWIN_SHEET_CACHE = 64;

/** Elements dropped from a twin with everything inside them. */
const DROPPED_WITH_CONTENT = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "applet",
  "noscript",
  "noembed",
  "noframes",
  "template",
  "title",
  "head",
  "style",
  "xmp",
  "set",
  "animate",
  "animatemotion",
  "animatetransform",
  "portal",
  "fencedframe",
]);

/** Elements dropped alone (they hold nothing, or what they hold stays). */
const DROPPED_TAG = new Set([
  "meta",
  "base",
  "link",
  "embed",
  "param",
  "html",
  "body",
  "!doctype",
]);

/** Elements the tag scanner reads as raw text; foreign content (SVG, MathML)
 *  can parse their text as markup, so one whose text looks like a tag goes.
 *  An HTML `<style>` (outside foreign content) is raw text to the browser
 *  too, and Tailwind's `syntax: "<length>"` is CSS there, so it stays. */
const RAW_TEXT = new Set(["textarea", "title", "style", "xmp"]);

/** Text that a browser parsing foreign content would read as a tag. */
const TAG_LIKE = /<[a-z!/?]/i;

/** Elements inside SVG or MathML whose content the browser parses as HTML. */
const INTEGRATION_POINTS = new Set([
  "foreignobject",
  "desc",
  "title",
  "mi",
  "mo",
  "mn",
  "ms",
  "mtext",
  "annotation-xml",
]);

/**
 * Whether the tags read so far may leave the browser inside `<svg>` or
 * `<math>` (#30680), where a `<style>`'s text is parsed as markup. An end
 * tag closes only an open element of its own name.
 * Failing closed: once an element opens inside an HTML integration point
 * (`<foreignObject><div>`), a later `</svg>` may be ignored by the browser,
 * so from there on everything counts as foreign. The scanner can still read
 * markup otherwise than the browser does, so a kept style's text is made
 * inert as well (`inertStyleText`); this decides which CSS is kept.
 */
class ForeignDepth {
  /** The open `<svg>` and `<math>`, innermost last. */
  private readonly open: string[] = [];
  private readonly integration: string[] = [];
  private stuck: boolean;
  constructor(foreign = false) {
    this.stuck = foreign;
  }
  get foreign(): boolean {
    return this.stuck || this.open.length > 0;
  }
  read(tag: HtmlTag): void {
    const { name, closing } = tag;
    if (closing) {
      // Only the integration point open last closes; the browser ignores
      // any other end tag there, so a stray one changes nothing here.
      if (this.integration.at(-1) === name) this.integration.pop();
      else if (name === "svg" || name === "math") {
        // `</math>` closes the innermost open `<math>` (and what it holds);
        // with none open the browser ignores it, so it changes nothing here.
        const at = this.open.lastIndexOf(name);
        if (at >= 0) this.open.length = at;
      }
      return;
    }
    if (this.integration.length > 0) this.stuck = true;
    if (
      this.open.length > 0 &&
      INTEGRATION_POINTS.has(name) &&
      !tag.selfClosing
    )
      this.integration.push(name);
    if ((name === "svg" || name === "math") && !tag.selfClosing)
      this.open.push(name);
  }
}

/** Attributes holding a URL. */
const URL_ATTRS = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "poster",
  "background",
  "cite",
  "data",
  "codebase",
  "ping",
  "lowsrc",
  "dynsrc",
  "longdesc",
  "manifest",
]);
const SRCSET_ATTRS = new Set(["srcset", "imagesrcset"]);
/** What a twin's `<html>` and `<body>` stand-ins keep. */
const ROOT_ATTR =
  /^(?:class|id|dir|lang|style|data-[a-z0-9_.:-]+|aria-[a-z]+)$/;
/** Attributes that act on insertion or take focus: never in a twin. */
const DROPPED_ATTRS = new Set([
  "srcdoc",
  "autofocus",
  "nonce",
  "integrity",
  "is",
  "popovertarget",
  "command",
  "commandfor",
  "interestfor",
]);

const NAMED_ENTITIES: Record<string, string> = {
  quot: '"',
  apos: "'",
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " ",
  colon: ":",
  sol: "/",
  lpar: "(",
  rpar: ")",
  tab: "\t",
  newline: "\n",
  comma: ",",
  period: ".",
  semi: ";",
  num: "#",
  bsol: "\\",
};

/** An attribute's text as the browser reads it: character references
 *  decoded. One this cannot read is kept, so `isRiskyUrl` refuses it. */
function decodeEntities(value: string): string {
  return value.replace(
    /&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));?/g,
    (whole, hex?: string, dec?: string, named?: string) => {
      if (named !== undefined)
        return NAMED_ENTITIES[named.toLowerCase()] ?? whole;
      const code = hex ? parseInt(hex, 16) : parseInt(dec!, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "�";
    },
  );
}

/** Whether a URL attribute would run script or a document: `javascript:`,
 *  `vbscript:`, an HTML or SVG `data:` URL, or a reference this cannot read. */
export function isRiskyUrl(raw: string): boolean {
  const decoded = decodeEntities(raw);
  if (/&[A-Za-z][A-Za-z0-9]*;/.test(decoded)) return true;
  const url = decoded.replace(/[\u0000- \u007f-\u009f]+/g, "").toLowerCase();
  if (/^(?:javascript|vbscript|livescript|mocha):/.test(url)) return true;
  return /^data:(?:text\/html|image\/svg|application\/(?:xhtml|xml)|text\/xml)/.test(
    url,
  );
}

/**
 * The one embedded SVG a twin keeps (#33435): an HTML `<img>`'s `src`, where
 * a browser draws it as a picture, with no script and no outside file. Not
 * `isRiskyUrl`'s to know: a link, an SVG `<image>`, a `srcset` or any other
 * attribute with the same URL still loses it.
 */
function isEmbeddedSvgPicture(
  tag: string,
  attribute: string,
  raw: string,
): boolean {
  if (tag !== "img" || attribute !== "src") return false;
  const decoded = decodeEntities(raw);
  if (/&[A-Za-z][A-Za-z0-9]*;/.test(decoded)) return false;
  return /^data:image\/svg\+xml[;,]/i.test(decoded.trim());
}

const escapeAttr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// ── CSS: the kit's figure isolation, reimplemented (src/kit.mjs) ───────────

const CSS_IDENT_CHAR = /[A-Za-z0-9_\-\u0080-￿]/;
/** At-rules whose blocks hold rules transformed like the top level. */
const CSS_WRAPPERS = new Set([
  "media",
  "supports",
  "layer",
  "container",
  "scope",
]);

/** Where the CSS token at `i` ends when its characters never count as
 *  structure (an escape, a comment, a string or an unquoted url()); else -1. */
function cssSkip(css: string, i: number): number {
  const ch = css[i];
  if (ch === "\\") return Math.min(i + 2, css.length);
  if (ch === "/" && css[i + 1] === "*") {
    const end = css.indexOf("*/", i + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (ch === '"' || ch === "'") {
    let j = i + 1;
    while (j < css.length) {
      const c = css[j];
      if (c === "\\") j += 2;
      else if (c === ch) return j + 1;
      else if (c === "\n") return j;
      else j += 1;
    }
    return css.length;
  }
  if (
    (ch === "u" || ch === "U") &&
    (i === 0 || !CSS_IDENT_CHAR.test(css[i - 1]!)) &&
    /^url\(\s*[^\s"')]/i.test(css.slice(i, i + 64))
  ) {
    let j = css.indexOf("(", i) + 1;
    while (j < css.length && css[j] !== ")") j += css[j] === "\\" ? 2 : 1;
    return Math.min(j + 1, css.length);
  }
  return -1;
}

function cssPreludeEnd(css: string, i: number, end: number): number {
  let nested = 0;
  while (i < end) {
    const skip = cssSkip(css, i);
    if (skip >= 0) {
      i = skip;
      continue;
    }
    const ch = css[i];
    if (ch === "(" || ch === "[") nested += 1;
    else if ((ch === ")" || ch === "]") && nested > 0) nested -= 1;
    else if (!nested && (ch === "{" || ch === ";" || ch === "}")) return i;
    i += 1;
  }
  return end;
}

function cssBlockEnd(css: string, open: number, end: number): number {
  let depth = 0;
  let i = open;
  while (i < end) {
    const skip = cssSkip(css, i);
    if (skip >= 0) {
      i = skip;
      continue;
    }
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}" && --depth === 0) return i + 1;
    i += 1;
  }
  return -1;
}

type CssNode =
  | { type: "rule"; prelude: string; text: string }
  | { type: "wrapper"; head: string; children: CssNode[] }
  | { type: "keep"; text: string };

function parseCssList(css: string, start: number, end: number): CssNode[] {
  const nodes: CssNode[] = [];
  let i = start;
  while (i < end) {
    const ch = css[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = cssSkip(css, i);
      continue;
    }
    const stop = cssPreludeEnd(css, i, end);
    if (stop >= end || css[stop] !== "{") {
      const through = Math.min(stop + 1, end);
      nodes.push({ type: "keep", text: css.slice(i, through) });
      i = through;
      continue;
    }
    const closedAt = cssBlockEnd(css, stop, end);
    const blockEnd = closedAt >= 0 ? closedAt : end;
    const prelude = css.slice(i, stop);
    const name = /^@([A-Za-z-]+)/.exec(prelude)?.[1]?.toLowerCase();
    if (name && CSS_WRAPPERS.has(name)) {
      nodes.push({
        type: "wrapper",
        head: css.slice(i, stop + 1),
        children: parseCssList(
          css,
          stop + 1,
          closedAt >= 0 ? blockEnd - 1 : blockEnd,
        ),
      });
    } else if (name) {
      nodes.push({ type: "keep", text: css.slice(i, blockEnd) });
    } else {
      nodes.push({ type: "rule", prelude, text: css.slice(i, blockEnd) });
    }
    i = blockEnd;
  }
  return nodes;
}

/** The parts of a selector list (or media query list), split on top-level
 *  commas. */
function selectorParts(prelude: string): string[] {
  const parts: string[] = [];
  let nested = 0;
  let from = 0;
  let i = 0;
  while (i < prelude.length) {
    const skip = cssSkip(prelude, i);
    if (skip >= 0) {
      i = skip;
      continue;
    }
    const ch = prelude[i];
    if (ch === "(" || ch === "[") nested += 1;
    else if ((ch === ")" || ch === "]") && nested > 0) nested -= 1;
    else if (ch === "," && !nested) {
      parts.push(prelude.slice(from, i));
      from = i + 1;
    }
    i += 1;
  }
  parts.push(prelude.slice(from));
  return parts;
}

function closeBracket(text: string, i: number): number {
  let depth = 0;
  while (i < text.length) {
    const skip = cssSkip(text, i);
    if (skip >= 0) {
      i = skip;
      continue;
    }
    const ch = text[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if ((ch === ")" || ch === "]") && --depth === 0) return i + 1;
    i += 1;
  }
  return text.length;
}

function unescapeCss(value: string): string {
  return value
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
    })
    .replace(/\\\n/g, "")
    .replace(/\\(.)/g, "$1");
}

/** The identifier at `i`, escapes resolved, and where it ends. */
function readCssIdent(text: string, i: number): [string, number] {
  let j = i;
  while (j < text.length) {
    if (text[j] === "\\" && j + 1 < text.length && text[j + 1] !== "\n") {
      const hex = /^[0-9a-fA-F]{1,6}\s?/.exec(text.slice(j + 1, j + 8));
      j += 1 + (hex ? hex[0].length : 1);
    } else if (CSS_IDENT_CHAR.test(text[j]!)) j += 1;
    else break;
  }
  return [unescapeCss(text.slice(i, j)), j];
}

const VIEWPORT_UNIT =
  /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(s|l|d)?(vh|vw|vmin|vmax|vb|vi)(?![A-Za-z0-9_-])/i;

const px = (value: number) => `${Number(value.toFixed(4))}px`;

/** `css` with every viewport length (`vw`, `vh`, their `s`/`l`/`d` forms,
 *  `vi`, `vb`, `vmin`, `vmax`) as px of the `width` × `height` box; class
 *  names (`.h-\[100vh\]`), strings and url()s are left as they are. */
export function twinViewportToPixels(
  css: string,
  width: number,
  height: number,
): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] === "\\" || css[i] === "[") {
      const end =
        css[i] === "[" ? closeBracket(css, i) : readCssIdent(css, i)[1];
      out += css.slice(i, Math.max(end, i + 1));
      i = Math.max(end, i + 1);
      continue;
    }
    const skip = cssSkip(css, i);
    if (skip >= 0) {
      out += css.slice(i, skip);
      i = skip;
      continue;
    }
    const ch = css[i]!;
    const prev = i > 0 ? css[i - 1]! : "";
    if (/[-.0-9]/.test(ch) && !CSS_IDENT_CHAR.test(prev) && prev !== ".") {
      const match = VIEWPORT_UNIT.exec(css.slice(i, i + 40));
      if (match) {
        const unit = match[3]!.toLowerCase();
        const base =
          unit === "vh" || unit === "vb"
            ? height
            : unit === "vw" || unit === "vi"
              ? width
              : unit === "vmin"
                ? Math.min(width, height)
                : Math.max(width, height);
        out += px((Number(match[1]) * base) / 100);
        i += match[0].length;
        continue;
      }
    }
    if (CSS_IDENT_CHAR.test(ch)) {
      const j = readCssIdent(css, i)[1];
      out += css.slice(i, j);
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * A selector with `:root`, `html` and `body` pointed at the twin's stand-ins
 * at the same specificity: `.cp-page-root` is a class as `:root` is a
 * pseudo-class, and the two custom elements are type selectors.
 */
export function twinSelector(selector: string): string {
  let out = "";
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i]!;
    if (ch === "[") {
      const end = closeBracket(selector, i);
      out += selector.slice(i, end);
      i = end;
      continue;
    }
    const skip = cssSkip(selector, i);
    if (skip >= 0) {
      out += selector.slice(i, skip);
      i = skip;
      continue;
    }
    if (ch === ":" || ch === "." || ch === "#") {
      let j = i + 1;
      if (ch === ":" && selector[j] === ":") j += 1;
      const [name, next] = readCssIdent(selector, j);
      if (ch === ":" && j === i + 1 && name.toLowerCase() === "root")
        out += ".cp-page-root";
      else out += selector.slice(i, next);
      i = Math.max(next, i + 1);
      continue;
    }
    if (CSS_IDENT_CHAR.test(ch)) {
      const [name, next] = readCssIdent(selector, i);
      const lower = name.toLowerCase();
      out +=
        lower === "html"
          ? "cp-page-html"
          : lower === "body"
            ? "cp-page-body"
            : selector.slice(i, next);
      i = Math.max(next, i + 1);
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** A rule's body with its nested rules' selectors (CSS nesting) pointed at
 *  the stand-ins as `twinSelector` points the rule's own, and its nested
 *  `@media` decided against the page's `box` as any other is (#33435). */
export function twinNestedSelectors(body: string, box?: TwinBox): string {
  return body.replace(/(?<=^|[{};])([^{};]*)\{/g, (match, prelude: string) => {
    if (!/^\s*@/.test(prelude)) return `${twinSelector(prelude)}{`;
    const holds =
      box && /^\s*@media\b/i.test(prelude)
        ? twinMediaMatches(prelude.trim(), box.width, box.height)
        : null;
    return holds === null ? match : `@media ${holds ? "all" : "not all"}{`;
  });
}

function mediaLength(text: string): number | null {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)?$/i.exec(text.trim());
  if (!match) return null;
  if (!match[2] && Number(match[1]) !== 0) return null;
  return (
    Number(match[1]) * (match[2] && match[2].toLowerCase() !== "px" ? 16 : 1)
  );
}

const COMPARE: Record<string, (a: number, b: number) => boolean> = {
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "=": (a, b) => a === b,
};
const FLIP: Record<string, string> = {
  "<": ">",
  "<=": ">=",
  ">": "<",
  ">=": "<=",
  "=": "=",
};

function mediaFeature(feature: string, width: number, height: number) {
  const size: Record<string, number> = { width, height };
  const text = feature.trim().toLowerCase();
  const colon = /^(min-|max-)?(width|height)\s*:\s*(.+)$/.exec(text);
  if (colon) {
    const value = mediaLength(colon[3]!);
    if (value === null) return null;
    const actual = size[colon[2]!]!;
    return colon[1] === "min-"
      ? actual >= value
      : colon[1] === "max-"
        ? actual <= value
        : actual === value;
  }
  const orientation = /^orientation\s*:\s*(portrait|landscape)$/.exec(text);
  if (orientation) return (orientation[1] === "portrait") === height >= width;
  const parts = text.split(/\s*(<=|>=|<|>|=)\s*/);
  if (parts.length !== 3 && parts.length !== 5) return null;
  const at = parts.findIndex((part) => part === "width" || part === "height");
  if (at < 0 || at % 2) return null;
  const actual = size[parts[at]!]!;
  const checks: [string, string][] = [];
  if (at > 0) checks.push([parts[at - 2]!, FLIP[parts[at - 1]!]!]);
  if (at + 2 < parts.length) checks.push([parts[at + 2]!, parts[at + 1]!]);
  let result = true;
  for (const [valueText, op] of checks) {
    const value = mediaLength(valueText);
    const compare = COMPARE[op];
    if (value === null || !compare) return null;
    result = result && compare(actual, value);
  }
  return result;
}

/**
 * Whether an `@media` prelude holds in a `width` × `height` box: true or
 * false when every query is of type all, screen or print with width, height
 * or orientation features; else null, and the browser decides (a colour
 * scheme, a pointer), as it does for the live page.
 */
export function twinMediaMatches(
  prelude: string,
  width: number,
  height: number,
): boolean | null {
  const queries = selectorParts(prelude.replace(/^@media\b/i, ""));
  let any = false;
  for (const raw of queries) {
    let query = raw
      .trim()
      .toLowerCase()
      .replace(/^only\s+/, "");
    const negated = /^not\s/.test(query);
    if (negated) query = query.replace(/^not\s+/, "");
    if (!query) return null;
    let holds = true;
    const type = /^(all|screen|print)\b\s*/.exec(query);
    if (type) {
      if (type[1] === "print") holds = false;
      query = query.slice(type[0].length);
      if (query && !/^and\b/.test(query)) return null;
      query = query.replace(/^and\s*/, "");
    }
    while (query) {
      const feature = /^\(([^()]*)\)\s*/.exec(query);
      if (!feature) return null;
      const value = mediaFeature(feature[1]!, width, height);
      if (value === null) return null;
      holds = holds && value;
      query = query.slice(feature[0].length);
      if (query) {
        if (!/^and\b/.test(query)) return null;
        query = query.replace(/^and\s*/, "");
        if (!query) return null;
      }
    }
    any = any || (negated ? !holds : holds);
  }
  return any;
}

/** A z offset of nothing: `0`, `0px`, `0.0rem`. */
const NO_DEPTH = /^[+-]?(?:0+(?:\.0*)?|\.0+)[a-z]*$/i;
/** An `overflow` value of plain keywords, one of which scrolls. */
const SCROLLS =
  /^(?=.*\b(?:auto|scroll|overlay)\b)(?:(?:auto|scroll|overlay|hidden|visible|clip)\b\s*){1,2}(?:!\s*important\s*)?$/i;

/**
 * CSS that gives a scroll area or a flat 3D transform no layer of its own
 * (#33476). iOS WebKit puts a scroll area, a `translateZ(0)` and whatever is
 * painted over them each on a layer it backs at full device resolution,
 * however small the page is drawn: twelve designs at 25% held 592 MB of them,
 * and 232 MB without. Nothing scrolls in an inert twin and a touch screen's
 * scrollbars take no room, so `auto` and `scroll` become `hidden` (a saved
 * scroll position still applies), and a 3D translate with no depth its 2D
 * equal, which looks the same. A transform with depth is left alone, and so
 * are strings, comments and url()s.
 */
export function twinFlatLayers(css: string): string {
  if (!/overflow|translate(?:3d|z)/i.test(css)) return css;
  let out = "";
  let i = 0;
  while (i < css.length) {
    const skip = cssSkip(css, i);
    if (skip >= 0) {
      out += css.slice(i, skip);
      i = skip;
      continue;
    }
    const ch = css[i]!;
    if (/[ot]/i.test(ch) && !(i > 0 && CSS_IDENT_CHAR.test(css[i - 1]!))) {
      const overflow =
        /^(overflow(?:-(?:x|y|inline|block))?\s*:\s*)([^;{}]*)/i.exec(
          css.slice(i, i + 96),
        );
      if (overflow && SCROLLS.test(overflow[2]!)) {
        out +=
          overflow[1]! +
          overflow[2]!.replace(/\b(?:auto|scroll|overlay)\b/gi, "hidden");
        i += overflow[0].length;
        continue;
      }
      const translate = /^translate(3d|z)\(/i.exec(css.slice(i, i + 12));
      if (translate) {
        const open = i + translate[0].length;
        const { parts, end } = cssArguments(css, open);
        const depth = parts.at(-1)?.trim() ?? "";
        const wanted = translate[1]!.toLowerCase() === "z" ? 1 : 3;
        if (end > 0 && parts.length === wanted && NO_DEPTH.test(depth)) {
          out +=
            wanted === 1
              ? "translate(0)"
              : `translate(${parts[0]!.trim()},${parts[1]!.trim()})`;
          i = end;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** A CSS function's arguments from `i` (past its open parenthesis), and the
 *  index past its close, or -1 when it never closes. */
function cssArguments(
  css: string,
  i: number,
): { parts: string[]; end: number } {
  const parts: string[] = [];
  let from = i;
  let nested = 0;
  while (i < css.length) {
    const skip = cssSkip(css, i);
    if (skip >= 0) {
      i = skip;
      continue;
    }
    const ch = css[i];
    if (ch === "(") nested += 1;
    else if (ch === ")" && nested > 0) nested -= 1;
    else if (ch === ")") {
      parts.push(css.slice(from, i));
      return { parts, end: i + 1 };
    } else if (ch === "," && nested === 0) {
      parts.push(css.slice(from, i));
      from = i + 1;
    } else if (ch === ";" || ch === "{" || ch === "}") break;
    i += 1;
  }
  return { parts, end: -1 };
}

/** An at-rule's name, escapes and all. */
const AT_KEYWORD = /@(?:[\w-]|\\(?:[0-9a-f]{1,6}\s?|[^0-9a-f\n\r\f]))+/gi;

/** CSS that fetches or runs nothing a twin should not: `@import` goes (a
 *  constructed sheet takes none), and a `url()` with a script scheme, a
 *  legacy `expression()` or `-moz-binding` becomes `none`. */
function quietCss(css: string): string {
  return css
    .replace(AT_KEYWORD, (at) => {
      const name = unescapeCss(at);
      return /^@import$/i.test(name) ? name : at;
    })
    .replace(/@import\b[^;{}]*;?/gi, " ")
    .replace(/url\(\s*(['"]?)\s*(?:javascript|vbscript):[^)]*\)/gi, "none")
    .replace(/expression\s*\(/gi, "none(")
    .replace(/-moz-binding\s*:[^;}]*/gi, "");
}

/**
 * A kept `<style>`'s text made inert as markup (#30680): every `<` a browser
 * could read as the start of a tag (`<` then a letter, `!`, `/` or `?`) is
 * rewritten to something the CSS reads the same, as is one that ends the text
 * (the caller writes more after it). In a string or an unquoted
 * `url()` it becomes the escape `\3c ` (Tailwind's `syntax: "<length>"`, a
 * data: SVG); an escaped `\<` becomes the same escape; in a comment or
 * between tokens a space follows it (`< div`), and a `<!--` between tokens,
 * which CSS ignores, becomes a space. Nothing is dropped, so no two pieces
 * join into a tag. So no reading of where the
 * style sits (SVG or MathML parse its text as markup, and the scanners can
 * misjudge that) lets its text make an element.
 */
export function inertStyleText(css: string): string {
  const tagStart = (at: number) =>
    at + 1 >= css.length || /[a-z!/?]/i.test(css[at + 1]!);
  let out = "";
  let i = 0;
  // Copies an escape at `i` (a backslash and what it escapes); `\<` as `\3c `.
  const escape = () => {
    if (css[i + 1] === "<") out += "\\3c ";
    else out += css.slice(i, i + 2);
    i += 2;
  };
  while (i < css.length) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      const end = close < 0 ? css.length : close + 2;
      out += css.slice(i, end).replace(/<(?=[a-z!/?]|$)/gi, "< ");
      i = end;
    } else if (ch === '"' || ch === "'") {
      out += ch;
      i += 1;
      while (i < css.length) {
        const c = css[i];
        if (c === "\\") escape();
        else if (c === ch) {
          out += c;
          i += 1;
          break;
        } else if (c === "\n" || c === "\r" || c === "\f") break;
        else {
          out += c === "<" && tagStart(i) ? "\\3c " : c;
          i += 1;
        }
      }
    } else if (ch === "\\") escape();
    else if (
      (ch === "u" || ch === "U") &&
      css.slice(i, i + 4).toLowerCase() === "url(" &&
      !/[a-z0-9_-]/i.test(css[i - 1] ?? "") &&
      !/^\s*["']/.test(css.slice(i + 4, i + 4 + 64))
    ) {
      // An unquoted url(): escapes hold there, a space would end it.
      out += css.slice(i, i + 4);
      i += 4;
      while (i < css.length && css[i] !== ")") {
        if (css[i] === "\\") escape();
        else {
          out += css[i] === "<" && tagStart(i) ? "\\3c " : css[i];
          i += 1;
        }
      }
    } else if (css.startsWith("<!--", i)) {
      // CDO: CSS ignores it. A space, not nothing: dropping it would join
      // what is on either side (`<<!--img` into `<img`).
      out += " ";
      i += 4;
    } else {
      out += ch === "<" && tagStart(i) ? "< " : ch;
      i += 1;
    }
  }
  return out;
}

/** One length-preserving inline `style` attribute's value for the twin. */
export function twinInlineStyle(style: string, box: TwinBox): string {
  return twinViewportToPixels(quietCss(style), box.width, box.height);
}

interface CssOut {
  fonts: string[];
  properties: { name: string; value: string; inherits: boolean }[];
}

/**
 * An `@property` rule's initial `value` as the browser computes it. A length
 * may be a bare `0` there, and computes to `0px`; set as it is written, it is
 * only the text `0`, and `calc(1px + 0)` is no length, so the declaration that
 * holds it is dropped (Tailwind's rings, #33435).
 */
function typedInitial(rule: string, value: string): string {
  const syntax = /syntax\s*:\s*(["'])(.*?)\1/i.exec(rule)?.[2] ?? "*";
  return /^[+-]?0+(?:\.0+)?$/.test(value) &&
    /\blength\b/i.test(syntax) &&
    !/\b(?:number|integer)\b/i.test(syntax)
    ? "0px"
    : value;
}

function shadowCss(nodes: CssNode[], box: TwinBox, out: CssOut): string[] {
  const lines: string[] = [];
  for (const node of nodes) {
    if (node.type === "rule") {
      const body = twinNestedSelectors(
        node.text.slice(node.prelude.length),
        box,
      );
      lines.push(twinSelector(node.prelude) + body);
    } else if (node.type === "wrapper") {
      const inner = shadowCss(node.children, box, out);
      const media = /^@media\b/i.test(node.head)
        ? twinMediaMatches(node.head.slice(0, -1), box.width, box.height)
        : null;
      if (media === true) lines.push(...inner);
      else if (media === null)
        lines.push(`${node.head}\n${inner.join("\n")}\n}`);
    } else if (/^@font-face\b/i.test(node.text)) {
      out.fonts.push(node.text);
    } else {
      // `@property` initial values do not apply inside a shadow root in
      // Chromium, so they are set on the stand-ins too (as the kit does).
      const property = /^@property\s+(--[^\s{]+)\s*\{([^}]*)\}/i.exec(
        node.text,
      );
      if (property) {
        const initial = /initial-value\s*:\s*([^;}]*)/i.exec(property[2]!);
        const inherits = /inherits\s*:\s*true/i.test(property[2]!);
        // Nor does `inherits: false`: one with no value of its own is unset on
        // each element (Tailwind's line heights, #33435). Only `"*"` may have
        // none; the browser ignores any other.
        const unset =
          /inherits\s*:\s*false/i.test(property[2]!) &&
          /syntax\s*:\s*(["'])\s*\*\s*\1/i.test(property[2]!);
        if (initial || unset)
          out.properties.push({
            name: property[1]!,
            value: initial
              ? typedInitial(property[2]!, initial[1]!.trim())
              : "initial",
            inherits,
          });
      }
      lines.push(node.text);
    }
  }
  return lines;
}

/** The rules a twin pauses its page with (#30016): nothing animates, nothing
 *  transitions, and nothing asks WebKit for a compositing layer of its own. */
export const TWIN_INERT_CSS =
  "cp-page-html,cp-page-html *,cp-page-html *::before,cp-page-html *::after{animation:none !important;transition:none !important;will-change:auto !important}";

/**
 * A page's `<style>` text (`css`) for inside its twin's shadow root, at
 * `box`: the stand-ins' base layer first (the lowest cascade layer), then the
 * page's rules transformed, then the inert override. `fonts` are the page's
 * `@font-face` rules, for the document.
 */
export function compileTwinCss(
  css: string,
  box: TwinBox,
  scheme = "",
): { css: string; fonts: string[] } {
  const quiet = quietCss(css);
  const out: CssOut = { fonts: [], properties: [] };
  const transformed = twinViewportToPixels(
    shadowCss(parseCssList(quiet, 0, quiet.length), box, out).join("\n"),
    box.width,
    box.height,
  );
  const declarations = (list: CssOut["properties"]) =>
    list.map((p) => `${p.name}:${p.value}`).join(";");
  const local = out.properties.filter((p) => !p.inherits);
  const inherited = out.properties.filter((p) => p.inherits);
  const base = [
    // A frame's document starts light unless its meta says otherwise, in
    // its scheme's text colour and the browser's own font; a shadow root
    // would take the canvas page's (WebKit's initial font and colour do).
    `cp-page-html{all:initial;color-scheme:${twinColorScheme(scheme)};color:CanvasText;font-family:-webkit-standard;display:flow-root}`,
    "cp-page-body{display:block;margin:8px}",
    inherited.length ? `cp-page-html{${declarations(inherited)}}` : "",
    local.length ? `*,::before,::after,::backdrop{${declarations(local)}}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    css: `@layer cp-page-base{\n${base}\n}\n${transformed}\n${TWIN_INERT_CSS}`,
    fonts: out.fonts,
  };
}

/**
 * A page's `<meta name="color-scheme">` content as the twin root's
 * `color-scheme`, read as the browser reads it (#30019): its `light` and
 * `dark`, `only` first or last, unknown words ignored; a value CSS would
 * refuse (commas, `normal` with others, `only` alone, twice or between) is
 * no scheme, so `light`, as a frame's document starts.
 */
export function twinColorScheme(content: string): string {
  const value = content.trim().toLowerCase();
  if (!value || value.includes(",")) return "light";
  const words = value.split(/\s+/);
  const only = words.filter((w) => w === "only").length;
  const placed =
    only === 0 ||
    (only === 1 && (words[0] === "only" || words.at(-1) === "only"));
  if (words.includes("normal") || !placed || words.length === only)
    return "light";
  const kept = words.filter((w) => w === "light" || w === "dark");
  if (kept.length === 0) return "light";
  const first = only && words[0] === "only" ? "only " : "";
  const last = only && words[0] !== "only" ? " only" : "";
  return `${first}${kept.join(" ")}${last}`;
}

/** The paper a live page frame is drawn on (`planPagePaper`). */
export interface PlanPagePaper {
  backgroundColor?: string;
}

const WHITE_PAPER: PlanPagePaper = { backgroundColor: "#fff" };
/** The page box's own colour (`.cpc-bg-background`), where the canvas
 *  defines it; outside a canvas (a page alone), none. */
const BOX_PAPER: PlanPagePaper = {
  backgroundColor: "var(--cpc-background, transparent)",
};

/**
 * The style a host gives a live page's `<iframe>` behind its page (#30289),
 * so the frame draws what its Static Twin does.
 *
 * - A page with no text (a URL-only frame) and a light or unstated one: white
 *   paper, as before (#29251). On a host whose dark theme sets no
 *   `color-scheme` (Terminal's), its frame would otherwise be transparent and
 *   draw black text on the dark box.
 * - A page that may be dark (`pageMayBeDark`): the page box's own colour,
 *   the one its twin shows through. The browser draws that page's own canvas
 *   colour over it on a host of another scheme, and nothing on one of the
 *   same, which is what the twin draws (`paintRootBackground`). White paper
 *   showed through a dark page on a dark host as white text on white; paper
 *   in the page's `Canvas` would be the browser's dark, not the box; and no
 *   paper leaves the frame transparent, where Chromium and WebKit draw light
 *   words heavier than the twin's, drawn over the opaque box.
 */
export function planPagePaper(html: string | null | undefined): PlanPagePaper {
  if (!html) return WHITE_PAPER;
  // A page that says no `scheme` anywhere (nor spells one in an attribute
  // with numeric entities, `&#`) takes no dark scheme: answered from one
  // native scan, not a hash of a document of megabytes (#33879).
  if (!MAY_SAY_SCHEME.test(html)) return WHITE_PAPER;
  const key = `${html.length}:${twinHash(html)}`;
  let dark = pagePaperRead.get(key);
  if (dark === undefined) {
    dark = pageMayBeDark(html);
  } else {
    pagePaperRead.delete(key);
  }
  pagePaperRead.set(key, dark);
  while (pagePaperRead.size > MAX_PAGE_PAPER_READ)
    pagePaperRead.delete(pagePaperRead.keys().next().value as string);
  return dark ? BOX_PAPER : WHITE_PAPER;
}

/** #33879: whether each of the last pages' HTML may be dark, by its key
 *  (`${html.length}:${twinHash(html)}`, as `planHtmlKey`; #30849): a page's
 *  tags and CSS are not parsed again on each render. Holds no page's HTML,
 *  and at most 64 entries, the least recently read going first. */
const pagePaperRead = new Map<string, boolean>();
const MAY_SAY_SCHEME = /scheme|&#/i;
const MAX_PAGE_PAPER_READ = 64;

/** #33879: what `planPagePaper`'s cache holds now, for tests: its keys (never
 *  a page's HTML), least recently read first. */
export function planPagePaperCacheForTest(): string[] {
  return [...pagePaperRead.keys()];
}

const ROOT_SELECTOR = /^\s*(?::root|html)\s*$/i;
/** `:root` or `html` qualified (`html.dark`, `:root[data-theme=dark]`). */
const QUALIFIED_ROOT_SELECTOR = /^\s*(?::root|html)[.#[:][^\s>+~]*\s*$/i;

/** The `color-scheme` values a declaration block sets, in order. */
function colorSchemesIn(block: string): string[] {
  return [...block.matchAll(/(?:^|[{;])\s*color-scheme\s*:\s*([^;}]*)/gi)].map(
    (match) => twinColorScheme(match[1]!.replace(/!\s*important\s*$/i, "")),
  );
}

const takesDark = (scheme: string) => scheme.split(" ").includes("dark");

/**
 * Whether a page's document may take a dark scheme, read as the twin reads it
 * (`twinColorScheme`): its scheme is the root's `color-scheme` (an inline
 * `<html style>`, else the last top-level `:root` or `html` rule), else its
 * `color-scheme` meta; and a root rule that only sometimes applies (a class
 * on `<html>`, a media query) may make it dark.
 */
function pageMayBeDark(html: string): boolean {
  const tags = [...scanHtmlTags(html)];
  let declared: string | undefined;
  let sometimes = false;
  const walk = (nodes: CssNode[], conditional: boolean) => {
    for (const node of nodes) {
      if (node.type === "wrapper") walk(node.children, true);
      if (node.type !== "rule") continue;
      const parts = selectorParts(node.prelude);
      const always = !conditional && parts.some((p) => ROOT_SELECTOR.test(p));
      const root = parts.some(
        (p) => ROOT_SELECTOR.test(p) || QUALIFIED_ROOT_SELECTOR.test(p),
      );
      if (!root) continue;
      for (const scheme of colorSchemesIn(node.text.slice(node.prelude.length)))
        if (always) declared = scheme;
        else sometimes ||= takesDark(scheme);
    }
  };
  for (const [n, tag] of tags.entries()) {
    const next = tags[n + 1];
    if (tag.closing || tag.name !== "style") continue;
    if (next?.closing !== true || next.name !== "style") continue;
    const css = html
      .slice(tag.end, next.start)
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const media = tag.attributes.some((a) => a.name === "media");
    walk(parseCssList(css, 0, css.length), media);
  }
  const htmlTag = tags.find((tag) => !tag.closing && tag.name === "html");
  const inline = colorSchemesIn(
    decodeEntities(
      htmlTag?.attributes.find((a) => a.name === "style")?.value ?? "",
    ),
  ).at(-1);
  if (inline !== undefined) return takesDark(inline);
  if (sometimes) return true;
  if (declared !== undefined) return takesDark(declared);
  const meta = tags.find(
    (tag) =>
      !tag.closing &&
      tag.name === "meta" &&
      tag.attributes.some(
        (a) =>
          a.name === "name" &&
          decodeEntities(a.value ?? "")
            .trim()
            .toLowerCase() === "color-scheme",
      ),
  );
  return takesDark(
    twinColorScheme(
      decodeEntities(
        meta?.attributes.find((a) => a.name === "content")?.value ?? "",
      ),
    ),
  );
}

// ── HTML ───────────────────────────────────────────────────────────────────

/** A tag rebuilt from its kept attributes, each value double-quoted, and
 *  self-closed where its source was (#30019): the parser honours `/>` on SVG
 *  and MathML elements, so `<rect/><rect/>` are siblings there, and ignores
 *  it on HTML ones, as in the live page. */
function writeTag(
  name: string,
  attributes: { name: string; value: string | null }[],
  selfClosing = false,
): string {
  const attrs = attributes
    .map((attribute) =>
      attribute.value === null
        ? ` ${attribute.name}`
        : ` ${attribute.name}="${attribute.value.replace(/"/g, "&quot;")}"`,
    )
    .join("");
  return `<${name}${attrs}${selfClosing ? "/" : ""}>`;
}

/** What a twin keeps of one element's attributes; values as written. `box`
 *  null: inside a kit figure, whose inline styles the kit already sized to
 *  the figure's box, so they are only quieted. */
function keptAttributes(
  tag: HtmlTag,
  box: TwinBox | null,
): { name: string; value: string | null }[] {
  const kept: { name: string; value: string | null }[] = [];
  for (const attribute of tag.attributes) {
    const name = attribute.name;
    // A name that is not a plain one (`"onerror`, `/onclick`) is no attribute
    // the twin needs.
    if (!/^[a-z_:][a-z0-9_.:-]*$/.test(name)) continue;
    if (name.startsWith("on") || DROPPED_ATTRS.has(name)) continue;
    const value = attribute.value;
    if (
      value !== null &&
      URL_ATTRS.has(name) &&
      isRiskyUrl(value) &&
      !isEmbeddedSvgPicture(tag.name, name, value)
    ) {
      if (name === "href") kept.push({ name, value: "#" });
      continue;
    }
    if (
      value !== null &&
      SRCSET_ATTRS.has(name) &&
      value.split(/[\s,]+/).some((part) => part && isRiskyUrl(part))
    )
      continue;
    if (name === "style" && value !== null) {
      const style = decodeEntities(value);
      kept.push({
        name,
        value: escapeAttr(box ? twinInlineStyle(style, box) : quietCss(style)),
      });
      continue;
    }
    if (
      (tag.name === "set" || tag.name.startsWith("animate")) &&
      name === "attributename"
    )
      continue;
    kept.push({ name, value });
  }
  return kept;
}

/** Elements that hold nothing, so a `<template>` after one is its sibling. */
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** Elements `attachShadow` takes as a host (and any custom element). */
const SHADOW_HOSTS = new Set([
  "article",
  "aside",
  "blockquote",
  "div",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "main",
  "nav",
  "p",
  "section",
  "span",
]);

const canHostShadow = (name: string) =>
  SHADOW_HOSTS.has(name) || /^[a-z][a-z0-9._]*-[a-z0-9._-]*$/.test(name);

const isShadowRootMode = (value: string | null | undefined) =>
  value != null && /^(?:open|closed)$/i.test(decodeEntities(value).trim());

/**
 * Whether the `<template>` at `tags[n]` is a kit figure's declarative shadow
 * root (#30585): `shadowrootmode` open or closed, the first element child of
 * a host that can take a shadow root, and closed by the next tag (the scanner
 * steps over a template's content).
 */
function isFigureTemplateTag(html: string, tags: HtmlTag[], n: number) {
  const tag = tags[n]!;
  const host = tags[n - 1];
  const close = tags[n + 1];
  if (
    !isShadowRootMode(
      tag.attributes.find((a) => a.name === "shadowrootmode")?.value,
    )
  )
    return false;
  if (!host || host.closing || host.selfClosing || VOID_TAGS.has(host.name))
    return false;
  if (!canHostShadow(host.name)) return false;
  if (close?.closing !== true || close.name !== "template") return false;
  return (
    html
      .slice(host.end, tag.start)
      .replace(/<!--[\s\S]*?-->/g, "")
      .trim() === ""
  );
}

const CDATA = "<![CDATA[";

/** Text between two tags, for the twin's markup. The browser ends a CDATA
 *  section at `]]>` in SVG and MathML and at the next `>` elsewhere, as the
 *  tag scanner does: one that may hold a tag for either is written as plain
 *  text, so both read the same tags after it. Any other is kept. */
function plainCdata(text: string): string {
  let end = 0;
  return text.replace(/<!\[CDATA\[[^>]*>?/g, (section, at: number) => {
    const from = at + CDATA.length;
    if (end >= 0 && end < from) end = text.indexOf("]]>", from);
    const kept =
      section.endsWith("]]>") ||
      (end >= 0 && !TAG_LIKE.test(text.slice(from, end)));
    return kept ? section : section.replace(/</g, "&lt;");
  });
}

/**
 * A page's body markup for its twin (#30016): scripts, frames, plugins,
 * `<meta>`, `<base>`, `<link>`, `<style>` (its CSS is the twin's sheet),
 * handlers, `srcdoc`, `autofocus` and script URLs dropped; inline styles'
 * viewport units as px of `box`. Text between tags is
 * kept exactly. The twin sweeps the parsed tree again (`sanitizeTwinTree`),
 * which is what holds against markup this reading takes differently.
 *
 * A kit figure's `<template shadowrootmode>` (#30585) is kept, as
 * `shadowrootmode="open"`, with its content swept the same way except that
 * its `<style>` stays (quieted, not rewritten) and its inline styles keep
 * their lengths: the kit isolated both at the figure's box. Any other
 * `<template>` goes with its content.
 */
export function sanitizeTwinMarkup(html: string, box: TwinBox): string {
  return sanitizeMarkup(html, box);
}

/** `sanitizeTwinMarkup`; `box` null for a kit figure's content. */
function sanitizeMarkup(
  html: string,
  box: TwinBox | null,
  foreign = false,
): string {
  let out = "";
  let at = 0;
  let skipUntil: { name: string; depth: number } | null = null;
  // Read from the tags written out, as the browser will parse them.
  const depth = new ForeignDepth(foreign);
  const tags = [...scanHtmlTags(html)];
  for (let n = 0; n < tags.length; n += 1) {
    const tag = tags[n]!;
    if (skipUntil) {
      if (tag.name === skipUntil.name) {
        skipUntil.depth += tag.closing ? -1 : 1;
        if (skipUntil.depth === 0) {
          skipUntil = null;
          at = tag.end;
        }
      }
      continue;
    }
    out += plainCdata(html.slice(at, tag.start));
    at = tag.end;
    if (tag.closing) {
      if (!DROPPED_TAG.has(tag.name) && !DROPPED_WITH_CONTENT.has(tag.name)) {
        out += `</${tag.name}>`;
        depth.read(tag);
      }
      continue;
    }
    const next = tags[n + 1];
    if (tag.name === "template" && isFigureTemplateTag(html, tags, n)) {
      const content = html.slice(tag.end, next!.start);
      out += `<template shadowrootmode="open">${sanitizeMarkup(content, null, depth.foreign)}</template>`;
      at = next!.end;
      n += 1;
      continue;
    }
    // An HTML `<style>` is CSS, whatever it holds (#30680); inside `<svg>` or
    // `<math>` the browser would parse a tag-like text as markup.
    const rawText =
      RAW_TEXT.has(tag.name) &&
      (tag.name !== "style" || depth.foreign) &&
      next?.closing === true &&
      next.name === tag.name &&
      TAG_LIKE.test(html.slice(tag.end, next.start));
    if (
      box === null &&
      tag.name === "style" &&
      !rawText &&
      next?.closing === true &&
      next.name === "style"
    ) {
      const quiet = inertStyleText(quietCss(html.slice(tag.end, next.start)));
      if (!/<\/style/i.test(quiet)) out += `<style>${quiet}</style>`;
      at = next.end;
      n += 1;
      continue;
    }
    if (DROPPED_WITH_CONTENT.has(tag.name) || rawText) {
      const selfClosing = /\/\s*>$/.test(html.slice(tag.start, tag.end));
      if (
        !selfClosing ||
        !["set", "animate"].some((s) => tag.name.startsWith(s))
      )
        skipUntil = { name: tag.name, depth: 1 };
      continue;
    }
    if (DROPPED_TAG.has(tag.name)) continue;
    out += writeTag(tag.name, keptAttributes(tag, box), tag.selfClosing);
    depth.read(tag);
  }
  if (!skipUntil) out += plainCdata(html.slice(at));
  // Text after an unclosed tag the scanner stopped inside is no markup.
  return out.replace(/<[a-z][^>]*$/i, "");
}

/** Elements that draw something with no text in them. */
const VISUAL_TAGS = new Set([
  "img",
  "svg",
  "canvas",
  "video",
  "audio",
  "picture",
  "input",
  "button",
  "select",
  "textarea",
  "table",
  "hr",
  "progress",
  "meter",
  "math",
]);

/** Whether body markup (already a twin's) draws anything: text, or an
 *  element that draws without text, or one styled to show a box. A kit
 *  figure's content counts as the page's (#30585); its CSS is no text. */
export function hasVisibleContent(markup: string): boolean {
  let text = "";
  let at = 0;
  let inside: string | null = null;
  for (const tag of scanHtmlTags(markup)) {
    if (inside === null) text += markup.slice(at, tag.start);
    else if (
      inside === "template" &&
      hasVisibleContent(markup.slice(at, tag.start))
    )
      return true;
    at = tag.end;
    inside = null;
    if (tag.closing) continue;
    if (tag.name === "template" || tag.name === "style") inside = tag.name;
    if (VISUAL_TAGS.has(tag.name)) return true;
    const style = tag.attributes.find((a) => a.name === "style")?.value ?? "";
    if (/\b(?:background|border|box-shadow|outline)\s*:/i.test(style))
      return true;
  }
  if (inside === null) text += markup.slice(at);
  const visible = decodeEntities(
    text.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, ""),
  ).replace(/[\s\u00a0\u200b]+/g, "");
  return visible.length > 0;
}

/** Script `type`s a browser runs (#30016): none, a JavaScript MIME type, or
 *  a module. Data blocks (JSON, import maps, templates) run nothing. */
const RUN_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "application/x-javascript",
  "application/x-ecmascript",
  "text/x-javascript",
  "text/x-ecmascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/jsx",
  "text/babel",
]);

/** A cold frame can create different controls before a tap is replayed.
 * Keep normal activation for startup code. A common static plan has just
 * one named function that its buttons call. Accept only that simple form,
 * falling back for imports, comments, regexps, escapes or templates. */
function declaresHandlerOnly(code: string): boolean {
  const head = /^function\s+[$\w]+\s*\([\w$,\s]*\)\s*\{/.exec(code);
  return !!head && afterBlock(code, head[0].length) === "";
}

/** What follows the block of `code` open at `from`, or null: comments,
 *  regexps, escapes and templates are not read. */
function afterBlock(code: string, from: number): string | null {
  if (/[\\/`]|<!--|-->/.test(code)) return null;
  let depth = 1;
  for (let i = from; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "'" || ch === '"') {
      i = code.indexOf(ch, i + 1);
      if (i < 0) return null;
    } else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return code.slice(i + 1);
  }
  return null;
}

/** What only the person sets off. */
const PERSON_EVENT =
  /^(?:click|submit|input|change|key(?:down|up)|(?:pointer|mouse|touch)\w+)$/;
const LISTENS =
  /^(?:window|document)\.addEventListener\(\s*(["'])(\w+)\1\s*,\s*function\s*\([\w$,\s]*\)\s*\{/;
/** #33435: whether a tag has a handler that runs without the person, as its
 *  page or picture loads or fails to. */
const runsOnLoad = ({ name: tag, attributes }: HtmlTag): boolean =>
  attributes.some(
    ({ name, value }) =>
      (name === "onload" ||
        name === "onerror" ||
        (name === "onpageshow" && tag === "body")) &&
      !!value?.trim(),
  );
/** Whether a script does nothing until the person does something, as far as
 *  its text shows it plainly (#33435): it only declares a function, or only
 *  listens for a click, a submit or the like. */
function waitsForPerson(code: string): boolean {
  if (!code || declaresHandlerOnly(code)) return true;
  const head = LISTENS.exec(code);
  if (!head || !PERSON_EVENT.test(head[2]!)) return false;
  const rest = afterBlock(code, head[0].length);
  return !!rest && /^\s*(?:,\s*(?:true|false)\s*)?\)\s*;?$/.test(rest);
}

export function hasStartupScript(html: string): boolean {
  let start = -1;
  for (const tag of scanHtmlTags(html)) {
    if (
      tag.attributes.some(
        ({ name }) =>
          name.startsWith("on") &&
          !["onclick", "oninput", "onchange"].includes(name),
      )
    )
      return true;
    if (tag.name !== "script") continue;
    if (!tag.closing) {
      if (tag.attributes.some(({ name }) => name === "src")) return true;
      start = tag.end;
    } else if (start >= 0) {
      const code = html.slice(start, tag.start).trim();
      if (code && !declaresHandlerOnly(code)) return true;
      start = -1;
    }
  }
  return start >= 0;
}

/**
 * Whether a page draws only once a script has run (#30016), so its twin has
 * to be baked from the live page's DOM: it names a canvas runtime
 * (`data-cpc-runtime`, a JSX or Mermaid page), or it has a script and its
 * body without scripts draws nothing (a bare `<div id="root"></div>`).
 * `runsScripts`: it has a script a browser would run (inline, `src`, or a
 * handler `runsOnLoad`), so what it draws may differ from its HTML even when
 * that draws something.
 * `runsAtStart`: one of them may do so before the person does anything.
 */
export function isScriptRenderedHtml(html: string): {
  scriptOnly: boolean;
  runtime: string | null;
  runsScripts: boolean;
  runsAtStart: boolean;
} {
  let runtime: string | null = null;
  let scripts = 0;
  let runs = 0;
  let starts = false;
  let code = -1;
  let bodyStart = -1;
  let bodyEnd = -1;
  for (const tag of scanHtmlTags(html)) {
    if (tag.name === "body") {
      if (!tag.closing && bodyStart < 0) bodyStart = tag.end;
      else if (tag.closing) bodyEnd = tag.start;
    }
    if (tag.name === "script" && tag.closing && code >= 0) {
      if (!waitsForPerson(html.slice(code, tag.start).trim())) starts = true;
      code = -1;
    }
    if (tag.closing) continue;
    if (
      tag.attributes.some(
        ({ name }) =>
          name.startsWith("on") && !PERSON_EVENT.test(name.slice(2)),
      )
    )
      starts = true;
    if (runsOnLoad(tag)) {
      scripts += 1;
      runs += 1;
    }
    if (tag.name === "script") {
      scripts += 1;
      const type = (tag.attributes.find((a) => a.name === "type")?.value ?? "")
        .trim()
        .toLowerCase();
      const bridge = tag.attributes.some(
        (a) => a.name === "data-codepress-plan-bridge",
      );
      if (!bridge && RUN_SCRIPT_TYPES.has(type)) {
        runs += 1;
        if (tag.attributes.some(({ name }) => name === "src")) starts = true;
        else code = tag.end;
      }
    }
    const named = tag.attributes.find((a) => a.name === "data-cpc-runtime");
    if (named && runtime === null) runtime = named.value?.trim() || "script";
  }
  const runsScripts = runs > 0 || runtime !== null;
  const runsAtStart = runsScripts && (starts || code >= 0 || runtime !== null);
  if (runtime !== null)
    return { scriptOnly: true, runtime, runsScripts, runsAtStart };
  if (scripts === 0)
    return { scriptOnly: false, runtime: null, runsScripts, runsAtStart };
  const body = html.slice(
    bodyStart >= 0 ? bodyStart : 0,
    bodyEnd > bodyStart ? bodyEnd : html.length,
  );
  const box = { width: 1280, height: 800 };
  return {
    scriptOnly: !hasVisibleContent(sanitizeTwinMarkup(body, box)),
    runtime: null,
    runsScripts,
    runsAtStart,
  };
}

const { imul } = Math;
/** A short digest of `text` (two FNV-1a passes and its length), for keys. */
export function twinHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let n = 0; n < text.length; n += 1) {
    const code = text.charCodeAt(n);
    a = imul(a ^ code, 0x01000193);
    b = imul(b ^ code, 0x5bd1e995) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${text.length.toString(36)}`;
}

/** The last twin compiled with each stylesheet, by the sheet's key, box and
 *  scheme. Keeps none of them: `ShadowTwinView` does, within its bytes. */
const lastOfSheet = new Map<string, WeakRef<CompiledTwin>>();

/**
 * A whole page (`<!doctype html>…`, a fragment, or a live page's
 * `cp-plan-dom-snapshot`) compiled for its twin at `box` (#30016): its
 * `<style>` text as the shadow root's CSS, its `<html>` and `<body>` as the
 * stand-ins with their safe attributes (`class`, `id`, `dir`, `lang`,
 * `style`, `data-*`, `aria-*`), and its body sanitized.
 */
export function compileTwin(html: string, box: TwinBox): CompiledTwin {
  const tags = [...scanHtmlTags(html)];
  const htmlTag = tags.find((tag) => !tag.closing && tag.name === "html");
  const bodyTag = tags.find((tag) => !tag.closing && tag.name === "body");
  const bodyClose = tags.findLast((tag) => tag.closing && tag.name === "body");
  const headClose = tags.findLast((tag) => tag.closing && tag.name === "head");
  const htmlClose = tags.findLast((tag) => tag.closing && tag.name === "html");
  const styles: string[] = [];
  const depth = new ForeignDepth();
  tags.forEach((tag, n) => {
    const foreign = depth.foreign;
    depth.read(tag);
    const next = tags[n + 1];
    if (tag.closing || tag.name !== "style") return;
    if (next?.closing !== true || next.name !== "style") return;
    const media = tag.attributes.find((a) => a.name === "media")?.value;
    const text = html.slice(tag.end, next.start);
    // An SVG or MathML style holding markup is dropped from the body; its
    // text is no CSS. An HTML style's is (`syntax: "<length>"`, #30680), and
    // it becomes a sheet, never parsed as HTML.
    if (foreign && TAG_LIKE.test(text)) return;
    styles.push(media ? `@media ${decodeEntities(media)}{${text}}` : text);
  });
  const start = bodyTag?.end ?? headClose?.end ?? htmlTag?.end ?? 0;
  const stop = bodyClose?.start ?? htmlClose?.start ?? html.length;
  let body = html.slice(start, Math.max(start, stop));
  if (!bodyTag) body = body.replace(/<!doctype[^>]*>/gi, "");
  const sanitized = sanitizeTwinMarkup(body, box);
  const rootAttributes = (tag: HtmlTag | undefined, extraClass: string) => {
    let classes = extraClass;
    const kept: string[] = [];
    for (const attribute of tag?.attributes ?? []) {
      if (!ROOT_ATTR.test(attribute.name)) continue;
      const value = decodeEntities(attribute.value ?? "");
      if (attribute.name === "class") {
        classes = [extraClass, value].filter(Boolean).join(" ");
        continue;
      }
      kept.push(
        ` ${attribute.name}="${escapeAttr(attribute.name === "style" ? twinInlineStyle(value, box) : value)}"`,
      );
    }
    return `${classes ? ` class="${escapeAttr(classes)}"` : ""}${kept.join("")}`;
  };
  const schemeMeta = tags.find(
    (tag) =>
      !tag.closing &&
      tag.name === "meta" &&
      tag.attributes.some(
        (a) =>
          a.name === "name" &&
          decodeEntities(a.value ?? "")
            .trim()
            .toLowerCase() === "color-scheme",
      ),
  );
  const scheme = decodeEntities(
    schemeMeta?.attributes.find((a) => a.name === "content")?.value ?? "",
  );
  const sheet = styles.join("\n");
  // #33435: designs of one kit carry the same megabyte of CSS. What it became
  // for the last of them still kept, at this size, is this one's too.
  const sheetKey = `${sheet.length}:${twinHash(sheet)}@${box.width}x${box.height} ${scheme}`;
  let same: Pick<CompiledTwin, "css" | "cssKey" | "fonts"> | undefined =
    lastOfSheet.get(sheetKey)?.deref();
  if (!same) {
    const made = compileTwinCss(sheet, box, scheme);
    same = { ...made, cssKey: twinHash(made.css) };
  }
  const { css, cssKey, fonts } = same;
  const { scriptOnly, runtime } = isScriptRenderedHtml(html);
  const twin: CompiledTwin = {
    css,
    cssKey,
    fonts,
    markup:
      `<cp-page-html${rootAttributes(htmlTag, "cp-page-root")}>` +
      `<cp-page-body${rootAttributes(bodyTag, "")}>${sanitized}</cp-page-body>` +
      "</cp-page-html>",
    scriptOnly,
    runtime,
  };
  lastOfSheet.delete(sheetKey);
  lastOfSheet.set(sheetKey, new WeakRef(twin));
  if (lastOfSheet.size > TWIN_SHEET_CACHE)
    lastOfSheet.delete(lastOfSheet.keys().next().value as string);
  return twin;
}

// ── DOM ────────────────────────────────────────────────────────────────────

const sheets = new Map<string, CSSStyleSheet>();

/**
 * The twin's own frame inside its shadow root: the host is the page's box
 * and clips to it; the box (`[data-cp-twin-box]`, inert) is the page's width
 * and takes no pointer, so nothing in the page hovers, focuses or selects.
 * Where the page declares its screen's height, the box is that tall
 * (`ShadowTwin` sets it) and stands for that screen: a height in percent, or
 * what is placed from its bottom, is of it, and a longer page runs past it
 * (#33435). It is no part of the page, so it is no `div`: a rule the page has
 * for those would clip it, or move the page in it. Nor is one for `*` to.
 * The host is a plain box with no more boxes of its own, as a live page has
 * none, and the pointer over it is the card's: `!important` in the first
 * layer, which has no name, is above any of the page's.
 */
export const TWIN_HOST_CSS =
  "@layer{:host{display:block!important;cursor:inherit!important;columns:auto!important;scroll-marker-group:none!important}" +
  ":host::before,:host::after{content:none!important}" +
  // On its own: an engine without it drops the rule.
  ":host::scroll-button(*){content:none!important}}" +
  ":host{display:block;overflow:hidden;contain:paint}" +
  "[data-cp-twin-box]{display:block !important;overflow:visible !important;margin:0 !important;border:0 !important;padding:0 !important;width:100%;position:relative;pointer-events:none;user-select:none;-webkit-user-select:none}";

let sharedHostSheet: CSSStyleSheet | null | undefined;
function hostSheet(): CSSStyleSheet | null {
  if (sharedHostSheet !== undefined) return sharedHostSheet;
  sharedHostSheet = null;
  if (!canAdoptTwinSheets()) return null;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(TWIN_HOST_CSS);
    sharedHostSheet = sheet;
  } catch {
    // An engine that cannot construct one draws with the <style> instead.
  }
  return sharedHostSheet;
}

/** Whether this engine can share constructed sheets between shadow roots. */
export function canAdoptTwinSheets(): boolean {
  return (
    typeof CSSStyleSheet !== "undefined" &&
    typeof ShadowRoot !== "undefined" &&
    "replaceSync" in CSSStyleSheet.prototype &&
    "adoptedStyleSheets" in ShadowRoot.prototype
  );
}

/**
 * The one constructable sheet for `css` (#30016), shared by every twin whose
 * transformed CSS is the same (two designs of a plan from one kit at the
 * same viewport): the most recent `TWIN_SHEET_CACHE` are kept. Null where
 * the engine has none (jsdom, happy-dom, older WebKit); the twin then puts
 * a `<style>` in its shadow root.
 */
export function twinSheet(
  css: string,
  key = twinHash(css),
): CSSStyleSheet | null {
  if (!canAdoptTwinSheets()) return null;
  const known = sheets.get(key);
  if (known) {
    sheets.delete(key);
    sheets.set(key, known);
    return known;
  }
  let sheet: CSSStyleSheet;
  try {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
  } catch {
    return null;
  }
  sheets.set(key, sheet);
  if (sheets.size > TWIN_SHEET_CACHE) {
    const oldest = sheets.keys().next().value as string;
    sheets.delete(oldest);
    sheetRoots.delete(oldest);
  }
  return sheet;
}

/** #31247: the shadow roots drawn with each shared sheet, so the sheets no
 *  twin on the page draws with can be let go (`releaseTwinSheets`). */
const sheetRoots = new Map<string, WeakRef<ShadowRoot>[]>();

function noteSheetRoot(key: string, root: ShadowRoot): void {
  const users = (sheetRoots.get(key) ?? []).filter((ref) => {
    const held = ref.deref();
    return held !== undefined && held !== root;
  });
  users.push(new WeakRef(root));
  sheetRoots.set(key, users);
}

/**
 * #31247: lets go of every shared sheet no twin on the page still draws
 * with (its root's host gone from the document, or drawn since with another
 * sheet). Called when the last plan canvas unmounts, so a phone that left
 * its canvases keeps no transformed CSS of theirs.
 */
export function releaseTwinSheets(): void {
  for (const [key, sheet] of [...sheets]) {
    const users = (sheetRoots.get(key) ?? []).filter((ref) => {
      const root = ref.deref();
      return (
        root !== undefined &&
        root.host.isConnected &&
        root.adoptedStyleSheets.includes(sheet)
      );
    });
    if (users.length > 0) {
      sheetRoots.set(key, users);
      continue;
    }
    sheets.delete(key);
    sheetRoots.delete(key);
  }
  for (const key of [...sheetRoots.keys()])
    if (!sheets.has(key)) sheetRoots.delete(key);
}

/** #31247: how many shadow roots are held as users of shared sheets, counted
 *  once per sheet (for tests). */
export function twinSheetRootCount(): number {
  let count = 0;
  for (const users of sheetRoots.values()) count += users.length;
  return count;
}

/** How many shared sheets are kept now (for tests). */
export function twinSheetCount(): number {
  return sheets.size;
}

/** #30849: how many `@font-face` rules the document's
 *  `<style data-cpc-twin-fonts>` holds at most: the oldest goes first. */
export const MAX_HOISTED_FONT_RULES = 32;
/** #30849: a rule longer than this (a font inlined as a multi-MB `data:`
 *  URI) is not hoisted: the twin draws in a fallback face rather than the
 *  document holding the font's text and the browser decoding it. */
export const MAX_HOISTED_FONT_RULE_CHARS = 256 * 1024;

/** The hoisted rules as the browser writes them, oldest first, by the hash of
 *  the page's own text (#30849). */
const hoistedFonts = new Map<string, string>();
/** The twin roots that drew with each rule, held weakly: a rule a twin on
 *  the page still draws with is never let go (#30849). */
const fontUsers = new Map<string, WeakRef<ShadowRoot>[]>();
/** The rules each twin root drew with last: a root drawn again with another
 *  page no longer holds the first page's rules. */
const rootFonts = new WeakMap<ShadowRoot, ReadonlySet<string>>();

/** Whether a twin still on the page draws with the rule `key`. Forgets the
 *  roots that have gone (collected, off the page, or drawn anew). */
function fontInUse(key: string): boolean {
  return liveFontUsers(key).length > 0;
}

/** The twin roots on the page still drawing with the rule `key`; the rest
 *  are forgotten, so the list never outgrows the twins on the page. */
function liveFontUsers(key: string): WeakRef<ShadowRoot>[] {
  const users = fontUsers.get(key);
  if (!users) return [];
  const live = users.filter((ref) => {
    const root = ref.deref();
    return (
      root !== undefined &&
      root.host.isConnected &&
      rootFonts.get(root)?.has(key) === true
    );
  });
  if (live.length === 0) fontUsers.delete(key);
  else fontUsers.set(key, live);
  return live;
}

/**
 * `rule` as the browser writes it, when the browser reads it as one
 * `@font-face` rule and reads what it wrote as the same rule again, also with
 * another after it; else null. Read in a document of its own, never shown,
 * which draws and loads nothing. The second read leaves out the middle of an
 * inlined font, whose letters end nothing, so a large one is read only once.
 */
function fontFaceText(rule: string, doc: Document): string | null {
  try {
    const aside = (fontReader ??= doc.implementation.createHTMLDocument(""));
    const read = (css: string): (string | null)[] => {
      const style = aside.createElement("style");
      style.textContent = css;
      aside.head.append(style);
      const texts = Array.from(style.sheet!.cssRules, (each) =>
        each.type === CSS_FONT_FACE_RULE ? each.cssText : null,
      );
      style.remove();
      return texts;
    };
    const [text, ...more] = read(rule);
    if (!text || more.length > 0) return null;
    const short = text.replace(LONG_DATA, "$1$2");
    const again = read(`${short}\n${short}`);
    return again.length === 2 && again.every((each) => each === short)
      ? text
      : null;
  } catch {
    return null;
  }
}
/** A long run of base64, but for its ends (what stands next to them can give
 *  those a meaning: an escape, a comment). */
const LONG_DATA =
  /([A-Za-z0-9+/=]{16})[A-Za-z0-9+/=]{64,}([A-Za-z0-9+/=]{16})/g;
/** The last rules `fontFaceText` refused, by `twinHash`: a page drawn again
 *  does not read them again. */
const notFontRules = new Set<string>();
/** The document `fontFaceText` reads in. */
let fontReader: Document | undefined;
/** `CSSRule.FONT_FACE_RULE`. */
const CSS_FONT_FACE_RULE = 5;

/** The document's `<style data-cpc-twin-fonts>`, made when absent. */
function twinFontsStyle(doc: Document): HTMLStyleElement {
  let style = doc.head?.querySelector<HTMLStyleElement>(
    "style[data-cpc-twin-fonts]",
  );
  if (!style) {
    style = doc.createElement("style");
    style.setAttribute("data-cpc-twin-fonts", "");
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  return style;
}

/**
 * `fonts` (`@font-face` rules, which a shadow root does not load) in the
 * document's `<style data-cpc-twin-fonts>`, each distinct rule once, at most
 * `MAX_HOISTED_FONT_RULES` of them (#30849): a rule used again moves to the
 * newest end, and the oldest go when new ones pass the cap, except a rule a
 * twin still on the page draws with (`root`, the twin drawing with `fonts`)
 * or one this call hoists: those stay, past the cap if they must. The sheet
 * is written again only when a rule new to it is added (or one goes), so a
 * twin that mounts again with fonts already there changes nothing in the
 * document's font set. A rule over `MAX_HOISTED_FONT_RULE_CHARS`, or one the
 * browser does not read as a font rule (`fontFaceText`), is skipped.
 */
export function hoistTwinFonts(
  fonts: readonly string[],
  doc: Document = document,
  root?: ShadowRoot,
): void {
  const existing = doc.head?.querySelector<HTMLStyleElement>(
    "style[data-cpc-twin-fonts]",
  );
  // The document's sheet went (a test, or a host that cleared its head):
  // what was hoisted is no longer there.
  if (!existing) {
    hoistedFonts.clear();
    fontUsers.clear();
  }
  const keys = new Set<string>();
  let changed = false;
  for (const rule of fonts) {
    if (rule.length > MAX_HOISTED_FONT_RULE_CHARS) continue;
    const key = twinHash(rule);
    const known = hoistedFonts.get(key);
    if (known !== undefined) {
      keys.add(key);
      hoistedFonts.delete(key);
      hoistedFonts.set(key, known);
      continue;
    }
    if (notFontRules.has(key)) continue;
    const text = fontFaceText(rule, doc);
    if (text === null) {
      if (notFontRules.size >= MAX_HOISTED_FONT_RULES) notFontRules.clear();
      notFontRules.add(key);
      continue;
    }
    keys.add(key);
    hoistedFonts.set(key, text);
    changed = true;
  }
  if (root) {
    rootFonts.set(root, keys);
    for (const key of keys) {
      const users = liveFontUsers(key).filter((ref) => ref.deref() !== root);
      users.push(new WeakRef(root));
      fontUsers.set(key, users);
    }
  }
  if (hoistedFonts.size > MAX_HOISTED_FONT_RULES) {
    for (const key of [...hoistedFonts.keys()]) {
      if (hoistedFonts.size <= MAX_HOISTED_FONT_RULES) break;
      if (keys.has(key) || fontInUse(key)) continue;
      hoistedFonts.delete(key);
      fontUsers.delete(key);
      changed = true;
    }
  }
  if (!changed) return;
  const style = existing ?? twinFontsStyle(doc);
  style.textContent = `${[...hoistedFonts.values()].join("\n")}\n`;
}

/** #30849: how many `@font-face` rules are hoisted now (for tests). */
export function hoistedTwinFontCount(): number {
  return hoistedFonts.size;
}

/** #30849: how many twin roots are held as users of hoisted rules, counted
 *  once per rule (for tests). */
export function hoistedTwinFontUserCount(): number {
  let count = 0;
  for (const users of fontUsers.values()) count += users.length;
  return count;
}

/** Whether a parsed `<template>` is a kit figure's shadow root (#30585),
 *  as `isFigureTemplateTag` reads one in text. */
function isFigureTemplate(element: Element): boolean {
  const host = readOwn(element, "parentElement");
  return (
    isShadowRootMode(callOwn(element, "getAttribute", "shadowrootmode")) &&
    host !== null &&
    readOwn(host, "firstElementChild") === element &&
    canHostShadow(readOwn(host, "localName").toLowerCase())
  );
}

/**
 * The parsed tree swept for anything that acts (#30016): what the text pass
 * keeps out, again, after the browser's own parse (SVG and MathML read some
 * text as markup that the scanner reads as text). A kit figure's template
 * (#30585) stays, its content swept the same way, its `<style>` kept and
 * quieted; any other `<template>` goes. Every read is the browser's own
 * (`domRead.ts`); an element that can't be read, or keeps an attribute it
 * must lose, goes whole.
 */
export function sanitizeTwinTree(root: ParentNode, figure = false): void {
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const read = readElement(element);
    if (!read) {
      callOwn(element, "remove");
      continue;
    }
    const { name } = read;
    // (A `<template>` inside SVG or MathML has no content of its own.)
    const content =
      name === "template" && isFigureTemplate(element)
        ? readOwn(element as HTMLTemplateElement, "content")
        : null;
    if (content) {
      for (const attribute of read.attributes)
        callOwn(element, "removeAttribute", attribute.name);
      callOwn(element, "setAttribute", "shadowrootmode", "open");
      sanitizeTwinTree(content, true);
      continue;
    }
    if (
      figure &&
      name === "style" &&
      readOwn(element, "children").length === 0 &&
      closestOwn(element, "svg, math") === null &&
      !/<\/style/i.test(element.textContent ?? "")
    ) {
      for (const attribute of read.attributes)
        if (attribute.name.toLowerCase() !== "media")
          callOwn(element, "removeAttribute", attribute.name);
      element.textContent = quietCss(element.textContent ?? "");
      continue;
    }
    if (
      DROPPED_WITH_CONTENT.has(name) ||
      (DROPPED_TAG.has(name) && name !== "html" && name !== "body")
    ) {
      callOwn(element, "remove");
      continue;
    }
    for (const attribute of read.attributes) {
      const attr = attribute.name.toLowerCase();
      if (
        attr.startsWith("on") ||
        DROPPED_ATTRS.has(attr) ||
        ((URL_ATTRS.has(attr) || attr.endsWith(":href")) &&
          isRiskyUrl(attribute.value) &&
          !(
            readOwn(element, "namespaceURI") ===
              "http://www.w3.org/1999/xhtml" &&
            isEmbeddedSvgPicture(name, attr, attribute.value)
          )) ||
        (SRCSET_ATTRS.has(attr) &&
          attribute.value
            .split(/[\s,]+/)
            .some((part) => part && isRiskyUrl(part)))
      ) {
        callOwn(element, "removeAttribute", attribute.name);
        if (readElement(element)?.attributes.includes(attribute) !== false) {
          callOwn(element, "remove");
          break;
        }
      }
    }
  }
}

/** A kit figure's own pause (#30585): its CSS is left as the kit wrote it,
 *  and this, after it, stops what `TWIN_INERT_CSS` stops in the page. */
export const TWIN_FIGURE_INERT_CSS =
  "*,*::before,*::after{animation:none !important;transition:none !important;will-change:auto !important}";

/**
 * Each kit figure's template under `root` (swept: `sanitizeTwinTree`) made
 * its host's open shadow root by hand (#30585), as the parser would have
 * made it: markup put in with `innerHTML` keeps a declarative shadow root as
 * a plain `<template>`. Nested figures in turn.
 */
export function attachTwinFigures(root: ParentNode): void {
  for (const template of Array.from(root.querySelectorAll("template"))) {
    const host = readOwn(template, "parentElement");
    const content = isFigureTemplate(template)
      ? readOwn(template, "content")
      : null;
    callOwn(template, "remove");
    if (!content || !host || readOwn(host, "shadowRoot")) continue;
    let shadow: ShadowRoot;
    try {
      shadow = callOwn(host, "attachShadow", { mode: "open" });
    } catch {
      continue;
    }
    const doc = readOwn(host, "ownerDocument");
    const pause = doc.createElement("style");
    pause.textContent = TWIN_FIGURE_INERT_CSS;
    shadow.append(doc.importNode(content, true), pause);
    attachTwinFigures(shadow);
  }
}

/** A page built by `renderTwin` and taken out again (`takeTwin`): put back,
 *  it is drawn as it was, with nothing parsed or built anew. */
export interface BuiltTwin {
  compiled: CompiledTwin;
  box: Element;
  flat: boolean;
}

/** What each root was drawn with last. */
const drawnTwins = new WeakMap<ShadowRoot, Omit<BuiltTwin, "box">>();

/** Takes the page out of a twin whose own page has left the document
 *  (#33479). Null where the browser shares no sheets: the box alone is not
 *  all of the page there. */
export function takeTwin(root: ShadowRoot): BuiltTwin | null {
  const drawn = drawnTwins.get(root);
  const box = root.querySelector("[data-cp-twin-box]");
  if (!drawn || !box || !root.adoptedStyleSheets?.length) return null;
  drawnTwins.delete(root);
  callOwn(box, "remove");
  // What the person typed in it while its field stood in for the page's
  // (#30096) is not in the HTML it is kept as.
  for (const field of Array.from(
    box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "textarea, input:not([type=checkbox], [type=radio], [type=file])",
    ),
  ))
    if (field.value !== field.defaultValue) field.value = field.defaultValue;
  root.adoptedStyleSheets = [];
  return { ...drawn, box };
}

/**
 * `compiled` drawn into `root` (a shadow root): its sheet adopted (or a
 * `<style>` where sheets cannot be shared), its fonts in the document, and
 * its markup parsed inert in a `<template>`, swept, then put in place, its
 * kit figures attached as nested shadow roots (#30585). `flat`: with no
 * layers of its own (`twinFlatLayers`). `built`: the same page as it was
 * built before, put back instead.
 */
export function renderTwin(
  root: ShadowRoot,
  compiled: CompiledTwin,
  { flat = false, built }: { flat?: boolean; built?: BuiltTwin } = {},
): void {
  const doc = root.ownerDocument;
  hoistTwinFonts(compiled.fonts, doc, root);
  const { key, sheet } = pageSheet(compiled, flat);
  const host = hostSheet();
  drawnTwins.set(root, { compiled, flat });
  if (built && sheet && host) {
    root.adoptedStyleSheets = [host, sheet];
    noteSheetRoot(key, root);
    root.replaceChildren(built.box);
    if (built.flat !== flat) flattenInline(root, flat);
    return;
  }
  const template = doc.createElement("template");
  // The box is a static, inert picture of the page (nothing in it is pressed,
  // focused or read out), so the UI recorder leaves it out of its layout
  // checks: a scaled-down copy of a 44px button is not an 11px tap target.
  const box = template.content.ownerDocument.createElement("cp-twin-box");
  for (const name of ["data-cp-twin-box", "data-layout-ignore", "inert"])
    box.setAttribute(name, "");
  // Read inside the box, so the page's markup stays in it whatever it closes.
  box.innerHTML = compiled.markup;
  template.content.append(box);
  sanitizeTwinTree(template.content);
  const nodes: Node[] = [];
  if (sheet && host) {
    root.adoptedStyleSheets = [host, sheet];
    noteSheetRoot(key, root);
  } else {
    if ("adoptedStyleSheets" in root) root.adoptedStyleSheets = [];
    const style = doc.createElement("style");
    style.textContent = `${TWIN_HOST_CSS}\n${compiled.css}`;
    nodes.push(style);
  }
  const content = doc.importNode(template.content, true);
  nodes.push(content);
  root.replaceChildren(...nodes);
  attachTwinFigures(root);
  passBodyOverflow(root);
  if (flat) flattenInline(root, true);
}

/** A body's `overflow` is its screen's, not its own, unless its `<html>` sets
 *  one: drawn as its own, a body `height: 100%` tall would clip the page to its
 *  first screen (#33435). */
function passBodyOverflow(root: ShadowRoot): void {
  const page = root.querySelector("cp-page-html");
  const body = page?.querySelector<HTMLElement>(":scope > cp-page-body");
  const view = root.ownerDocument.defaultView;
  if (!page || !body || !view) return;
  if (
    view.getComputedStyle(page).overflow === "visible" &&
    view.getComputedStyle(body).overflow !== "visible"
  )
    body.style.setProperty("overflow", "visible", "important");
}

/** The shared sheet of `compiled`'s page, flat (`twinFlatLayers`) or not. */
function pageSheet(compiled: CompiledTwin, flat: boolean) {
  const key = flat ? `${compiled.cssKey}:flat` : compiled.cssKey;
  const css = flat && !sheets.has(key) ? twinFlatLayers(compiled.css) : null;
  return { key, sheet: twinSheet(css ?? compiled.css, key) };
}

/** What a flat twin's inline styles and `<style>`s were (`flattenInline`). */
const unflattened = new WeakMap<Element, { was: string; flat: string }>();

/** `twinFlatLayers` over the inline styles and `<style>`s under `scope`, its
 *  kit figures' too, or each put back as it was. */
function flattenInline(scope: ParentNode, flat: boolean): void {
  const swap = (
    element: Element,
    read: string,
    write: (css: string) => void,
  ) => {
    if (flat) {
      const next = twinFlatLayers(read);
      if (next === read) return;
      unflattened.set(element, { was: read, flat: next });
      write(next);
      return;
    }
    const known = unflattened.get(element);
    unflattened.delete(element);
    if (known && known.flat === read) write(known.was);
  };
  for (const element of Array.from(scope.querySelectorAll("*"))) {
    const style = callOwn(element, "getAttribute", "style");
    if (style)
      swap(element, style, (css) =>
        callOwn(element, "setAttribute", "style", css),
      );
    if (readOwn(element, "localName") === "style")
      swap(element, element.textContent ?? "", (css) => {
        element.textContent = css;
      });
    const shadow = readOwn(element, "shadowRoot");
    if (shadow) flattenInline(shadow, flat);
  }
}

/**
 * A twin `renderTwin` drew made flat, or as its page wrote it again (#33476):
 * its sheet is swapped and the inline styles that ask for a layer are
 * rewritten in place, so a zoom across 50% draws no page anew and moves no
 * scroll position.
 */
export function setTwinFlat(
  root: ShadowRoot,
  compiled: CompiledTwin,
  flat: boolean,
): void {
  flattenInline(root, flat);
  drawnTwins.set(root, { compiled, flat });
  const host = hostSheet();
  // Where sheets cannot be shared, the page's is a `<style>`, done above.
  if (!host || !root.adoptedStyleSheets?.length) return;
  const { key, sheet } = pageSheet(compiled, flat);
  if (!sheet) return;
  root.adoptedStyleSheets = [host, sheet];
  noteSheetRoot(key, root);
}

/** A twin host's `content-visibility` put back after two frames (#30019). */
function restoreContentVisibility(host: HTMLElement, shown: string) {
  const view = host.ownerDocument.defaultView;
  const put = () => {
    if (host.style.contentVisibility === "visible")
      host.style.contentVisibility = shown;
  };
  if (!view?.requestAnimationFrame) return put();
  view.requestAnimationFrame(() => view.requestAnimationFrame(put));
}

/**
 * The element at a screen point in a twin (#30016). A twin's content takes
 * no pointer and no focus (`inert`), so a hit test passes through it; it is
 * made hittable for this one synchronous test and put back.
 */
export function twinElementAt(
  host: Element,
  clientX: number,
  clientY: number,
): Element | null {
  const root = host.shadowRoot;
  if (!root || typeof root.elementFromPoint !== "function") return null;
  const target =
    root.querySelector<HTMLElement>("[data-cp-twin-box]") ??
    (host as HTMLElement);
  const wasInert = target.hasAttribute("inert");
  const pointer = target.style.pointerEvents;
  // #30019: a twin just brought into view can still be skipped
  // (`content-visibility: auto`) until the next frame. Nothing in skipped
  // content is hit, and WebKit blurs a field focused there: a first tap
  // would miss its field, or the proxy would lose it at once. So the twin
  // is drawn through the next two frames (it is under the tap, so in view).
  const shown = host instanceof HTMLElement ? host.style.contentVisibility : "";
  target.removeAttribute("inert");
  target.style.pointerEvents = "auto";
  if (host instanceof HTMLElement) host.style.contentVisibility = "visible";
  try {
    const found = root.elementFromPoint(clientX, clientY);
    return found && root.contains(found) ? found : null;
  } finally {
    if (host instanceof HTMLElement) restoreContentVisibility(host, shown);
    target.style.pointerEvents = pointer;
    if (wasInert) target.setAttribute("inert", "");
  }
}

/** Element tags a scroll path or a snapshot's index skips: those a twin
 *  drops, so a path means the same element in the page and in its twin. */
export const TWIN_PATH_SKIP = [
  "script",
  "style",
  "link",
  "meta",
  "noscript",
  "template",
  "iframe",
  "frame",
  "object",
  "embed",
  "applet",
  "base",
  "title",
];

/** The children of `element` a scroll path counts. */
const pathKids = (element: Element): Element[] =>
  Array.from(readOwn(element, "children")).filter(
    (child) =>
      !TWIN_PATH_SKIP.includes(readOwn(child, "localName").toLowerCase()),
  );

/** The element a scroll path (child indexes from the body, skipping
 *  `TWIN_PATH_SKIP`) names under `body`, or null. */
export function elementAtPath(
  body: Element,
  path: readonly number[],
): Element | null {
  let node: Element | null = body;
  for (const index of path) {
    if (!node) return null;
    node = pathKids(node)[index] ?? null;
  }
  return node;
}

/** By a twin's host: the number of the snapshot it has drawn (#33435). A newer
 *  one can wait while it is held or covered. */
const shots = new WeakMap<Element, number>();
export const twinShot = (host: Element): number | undefined => shots.get(host);
export function drewShot(host: Element, shot: number | undefined): void {
  if (shot) shots.set(host, shot);
  else shots.delete(host);
}

/** The path (`elementAtPath`'s) of `element` under `body`, or null when it
 *  is not under it or sits in an element a path skips (#30096). */
export function pathOfElement(
  body: Element,
  element: Element,
): number[] | null {
  const path: number[] = [];
  let node: Element = element;
  while (node !== body) {
    const up: Element | null = readOwn(node, "parentElement");
    if (!up) return null;
    const at = pathKids(up).indexOf(node);
    if (at < 0) return null;
    path.unshift(at);
    node = up;
  }
  return path;
}

/** An empty `<canvas>` or `<svg>`: nothing until a script draws in it. */
const EMPTY_DRAWING =
  /<(canvas|svg)\b[^>]*>(?:\s|<!--[\s\S]*?-->)*<\/\1\s*>|<svg\b[^>]*\/>/gi;

/** Whether a page's own HTML draws anything before its scripts run (#33435):
 *  one whose body holds only an empty `<canvas>` or `<svg>` for a chart does
 *  not. */
export function drawsBeforeScripts(html: string): boolean {
  return bodyDraws(html, (markup) => markup.replace(EMPTY_DRAWING, ""));
}

/** Around an SVG style's CSS. */
const CDATA_MARKS = /<!\[CDATA\[|\]\]>/g;
const EMBEDS_PAGE = /<(?:iframe|object|embed)[\s>]/i;
const OPENS_LAYER = /\.\s*show(?:Modal|Popover)\s*\(/;
const FROZEN_SVG = /\bfill\s*=\s*["']?freeze\b/i;
const STAYING_ANIMATION =
  /animation(?:-fill-mode)?\s*:[^;}]*(?:\b(?:forwards|both)\b|\bvar\()/i;

/** Whether a page may show, live, what its still copy cannot (#33435), as far
 *  as its HTML tells: it embeds a page, has a script that opens a dialog or
 *  popover, or uses an animation that stays at its end. A rule for a
 *  class or attribute nothing in the page has does not count: a shared
 *  stylesheet names many. Too many is fine: its frame says whether it does
 *  (`PlanDomSnapshot.unlike`). */
export function mayBeUnlikeCopy(html: string): boolean {
  if (OPENS_LAYER.test(html)) return true;
  if (
    ![EMBEDS_PAGE, FROZEN_SVG, STAYING_ANIMATION].some((one) => one.test(html))
  )
    return false;
  const tags = [...scanHtmlTags(html)];
  // Its classes as ".name", its attributes as "[name".
  const used = new Set<string>();
  const sheets: string[] = [];
  for (const [n, tag] of tags.entries()) {
    if (tag.closing) continue;
    if (["iframe", "object", "embed"].includes(tag.name)) return true;
    if (tag.name === "style")
      sheets.push(
        html.slice(tag.end, tags[n + 1]?.start).replace(CDATA_MARKS, ""),
      );
    // A shadow root written out, with sheets and names of its own.
    if (
      tag.name === "template" &&
      isShadowRootMode(
        tag.attributes.find((a) => a.name === "shadowrootmode")?.value,
      ) &&
      mayBeUnlikeCopy(html.slice(tag.end, tags[n + 1]?.start))
    )
      return true;
    for (const { name, value } of tag.attributes) {
      used.add(`[${name.toLowerCase()}`);
      if (!value) continue;
      if (name === "fill" && value === "freeze") return true;
      if (name === "class")
        for (const one of decodeEntities(value).split(/\s+/))
          used.add(`.${one}`);
      else if (name === "style" && STAYING_ANIMATION.test(value)) return true;
    }
  }
  return sheets.some((css) =>
    stayingSelectors(css).some((part) => namesUsed(part, used)),
  );
}

/** The selectors of each of the last stylesheets' rules whose animation stays
 *  at its end, by the sheet's key (as `pagePaperRead`'s, #30849): designs of
 *  one kit carry the same megabyte of CSS. Holds no part of a page's text. */
const stayingRead = new Map<string, string[]>();
const MAX_STAYING_READ = 32;
function stayingSelectors(css: string): string[] {
  if (!STAYING_ANIMATION.test(css)) return [];
  const key = `${css.length}:${twinHash(css)}`;
  let found = stayingRead.get(key);
  if (!found) {
    const read = (nodes: CssNode[]): string[] =>
      nodes.flatMap((node) =>
        node.type === "wrapper"
          ? read(node.children)
          : node.type === "rule" && STAYING_ANIMATION.test(node.text)
            ? selectorParts(node.prelude)
            : [],
      );
    // Through JSON: a slice of the page's text would keep all of it.
    found = JSON.parse(
      JSON.stringify(read(parseCssList(css, 0, css.length))),
    ) as string[];
  }
  stayingRead.delete(key);
  stayingRead.set(key, found);
  if (stayingRead.size > MAX_STAYING_READ)
    stayingRead.delete(stayingRead.keys().next().value as string);
  return found;
}

/** Whether every class and attribute a selector names, but for those in a
 *  `:not()` or the like, is in `used`. */
function namesUsed(selector: string, used: Set<string>): boolean {
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === "." || ch === "[") {
      const [name] = readCssIdent(selector, i + 1);
      if (name && !used.has(ch + (ch === "[" ? name.toLowerCase() : name)))
        return false;
    }
    if (ch === "(" || ch === "[") i = closeBracket(selector, i);
    else i = Math.max(cssSkip(selector, i), i + 1);
  }
  return true;
}

/** Whether a whole page (a live page's snapshot, say) draws anything in its
 *  body without scripts (#30016): a baked script-rendered page has, once its
 *  runtime has drawn. */
export function twinDrawsSomething(html: string): boolean {
  return bodyDraws(html, (markup) => markup);
}

function bodyDraws(html: string, prepare: (markup: string) => string): boolean {
  let start = -1;
  let end = -1;
  for (const tag of scanHtmlTags(html)) {
    if (tag.name !== "body") continue;
    if (!tag.closing && start < 0) start = tag.end;
    else if (tag.closing) end = tag.start;
  }
  const body = html.slice(
    start >= 0 ? start : 0,
    end > start ? end : html.length,
  );
  return hasVisibleContent(
    prepare(sanitizeTwinMarkup(body, { width: 1280, height: 800 })),
  );
}
