/**
 * The HTML document each canvas page is drawn from, in its sandboxed frame:
 * an HTML page as it is (with a `<base>` so its relative files load), and a
 * small page around an SVG, an image or a rendered Markdown file. A link page
 * has no document; the viewer draws it as a card.
 *
 * For `design-kit canvas build` the same documents are made with every file
 * they use inlined (`inline: true`), so one file opens anywhere offline.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import nodePath from "node:path";

import { isPrivatePath } from "./account.mjs";
import { escapeHtml, renderMarkdown } from "./markdown.mjs";
import { isInside } from "./paths.mjs";
import { runtimeFor } from "./runtime.mjs";
import { scriptJson } from "./viewer-shell.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export function mimeType(file) {
  return (
    MIME[nodePath.extname(file).toLowerCase()] ?? "application/octet-stream"
  );
}

/** The biggest file `inline` turns into a data URL. */
const MAX_INLINE_BYTES = 8 * 1024 * 1024;

function dataUrl(file) {
  const bytes = readFileSync(file);
  return `data:${mimeType(file).replace(/;.*$/, "")};base64,${bytes.toString("base64")}`;
}

/** The page around an SVG or image, drawn at its own size, centred. */
function imageDocument(page, src) {
  const width = page.viewport?.width;
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>html,body{margin:0;background:#fff}img{display:block;margin:0 auto;max-width:100%;height:auto}</style>
</head><body><img src="${escapeHtml(src)}" alt="${escapeHtml(page.title)}"${width ? ` width="${width}"` : ""}></body></html>`;
}

const MARKDOWN_STYLE = `html{color-scheme:light}body{margin:0;background:#fff;color:#1f2328;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 40px}h1,h2,h3,h4{line-height:1.25;margin:1.4em 0 .5em}h1{font-size:1.9em;margin-top:0}h2{font-size:1.45em;border-bottom:1px solid #d1d9e0;padding-bottom:.3em}
code{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#eff1f3;border-radius:4px;padding:.15em .35em}pre{background:#f6f8fa;border-radius:6px;padding:14px 16px;overflow:auto}pre code{background:none;padding:0}
blockquote{margin:0;padding:0 1em;color:#59636e;border-left:4px solid #d1d9e0}img{max-width:100%}a{color:#0969da}hr{border:0;border-top:1px solid #d1d9e0;margin:24px 0}`;

function markdownDocument(page, source) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title><style>${MARKDOWN_STYLE}</style>
</head><body><main>${renderMarkdown(source)}</main></body></html>`;
}

/** The attribute that marks a page's runtime script. In an export the tag
 *  has no `src`: the viewer puts the runtime, held once in the file, in its
 *  place (`withRuntimes`). */
export const RUNTIME_ATTR = "data-cpc-runtime";

const RUNTIME_PAGE_STYLE = {
  jsx: "html,body{margin:0}",
  mermaid:
    'html{color-scheme:light}html,body{margin:0;background:#fff}#root{padding:24px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}#root>svg{display:block;margin:0 auto;max-width:100%;height:auto}',
};

/** The attribute that marks an exported JSX page's compiled code. */
export const ARTIFACT_ATTR = "data-cpc-artifact";

/** What the JSX runtime calls an exported page's compiled code. */
export const ARTIFACT_GLOBAL = "__designKitArtifact";

/** The parameters compiled code runs with (the runtime's `runArtifact`). */
const ARTIFACT_PARAMS = ["require", "module", "exports"];

/**
 * `code` (JavaScript) made safe inside an inline `<script>`: each `<` that
 * starts `<!--`, `<script` or `</script` is written `\x3C`, so the HTML
 * parser neither ends the script there nor reads the rest differently. In
 * a string, a template or a regular expression `\x3C` is `<`, so the code
 * means what it did; anywhere else the result no longer parses, which
 * `exportedJsx` checks.
 */
export function inlineScriptCode(code) {
  return String(code).replace(/<(?=!--|\/?script)/gi, "\\x3C");
}

/** The message parsing `code` as a function body gives, or null: `new
 *  Function` only parses it here, it never runs. */
function parseError(code) {
  try {
    // eslint-disable-next-line no-new-func
    new Function(...ARTIFACT_PARAMS, code);
    return null;
  } catch (error) {
    return String(error?.message ?? error);
  }
}

/**
 * A JSX page compiled for an export, with `compileArtifact` (the JSX
 * runtime's own compiler, in Node): `compiled`, what the runtime would have
 * found compiling it (a syntax error, unsupported imports, or code that
 * does not load), and `script`, the code as a function for the page's
 * inline script, or null when there is none to run. The runtime then shows
 * the same cards it shows live, without eval.
 */
export function exportedJsx(file, source, compileArtifact) {
  const typescript = /\.tsx?$/i.test(file);
  const result = compileArtifact(source, { typescript });
  if (!result.ok)
    return { compiled: { ok: false, error: result.error }, script: null };
  if (result.unsupported.length)
    return {
      compiled: { ok: true, unsupported: result.unsupported },
      script: null,
    };
  const loadError = parseError(result.code);
  if (loadError)
    return {
      compiled: { ok: true, unsupported: [], loadError },
      script: null,
    };
  const code = inlineScriptCode(result.code);
  if (parseError(code))
    return {
      compiled: {
        ok: true,
        unsupported: [],
        loadError: `${file} has "</script" or "<!--" outside a string, which an exported page cannot hold; put it in a string.`,
      },
      script: null,
    };
  return {
    compiled: { ok: true, unsupported: [] },
    script: `window.${ARTIFACT_GLOBAL} = function (${ARTIFACT_PARAMS.join(", ")}) {\n${code}\n};`,
  };
}

/**
 * The page a JSX or Mermaid file runs in: its source (as JSON, so no text
 * in it can end the script) and the runtime that draws it, from `src`
 * (live), or the export's placeholder. `compileArtifact` (an export) puts a
 * JSX page in compiled (`exportedJsx`).
 */
function runtimeDocument(page, source, runtimeSrc, compileArtifact) {
  const name = runtimeFor(page.kind);
  const file = page.file ? nodePath.basename(page.file) : page.key;
  const src = runtimeSrc ? ` src="${escapeHtml(runtimeSrc)}"` : "";
  const exported =
    name === "jsx" && compileArtifact
      ? exportedJsx(file, source, compileArtifact)
      : null;
  const data = exported
    ? { file, source, compiled: exported.compiled }
    : { file, source };
  const artifact = exported?.script
    ? `<script ${ARTIFACT_ATTR}>${exported.script}</script>\n`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>${RUNTIME_PAGE_STYLE[name]}</style>
<script type="application/json" id="cpc-page-source">${scriptJson(data)}</script>
</head><body><div id="root"></div>
${artifact}<script${src} ${RUNTIME_ATTR}="${name}"></script>
</body></html>`;
}

/** `html` with `tag` right after its `<head>` (or `<html>`), else first. */
export function insertAtHeadStart(html, tag) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) {
    const at = root.index + root[0].length;
    return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) {
    const at = doctype[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  return tag + html;
}

/**
 * `html` (a page at `file` in the root at `rootReal`) with the files it uses
 * by a relative `src`, a stylesheet's `href` or a CSS `url()` inlined as data
 * URLs, as far as they are inside the root. Anything else is left as it is.
 */
export function inlineAssets(html, file, rootReal) {
  const resolveAsset = (ref, fromDir = nodePath.dirname(file)) => {
    if (!ref || /^(?:[a-z][\w+.-]*:|\/\/|#|\/)/i.test(ref)) return null;
    const candidate = nodePath.resolve(
      fromDir,
      decodeSafe(ref.split(/[?#]/)[0]),
    );
    try {
      const real = realpathSync(candidate);
      if (!isInside(rootReal, real) || isPrivatePath(real)) return null;
      const stat = statSync(real);
      if (!stat.isFile() || stat.size > MAX_INLINE_BYTES) return null;
      return real;
    } catch {
      return null;
    }
  };
  const asDataUrl = (ref) => {
    const real = resolveAsset(ref);
    return real ? dataUrl(real) : null;
  };
  let out = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag))
      return /\brel\s*=\s*["']?(shortcut )?icon/i.test(tag)
        ? replaceAttr(tag, "href", asDataUrl)
        : tag;
    const real = resolveAsset(attrValue(tag, "href"));
    if (!real) return tag;
    const css = inlineCssUrls(
      readFileSync(real, "utf8"),
      nodePath.dirname(real),
      resolveAsset,
    );
    return `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`;
  });
  out = out.replace(/<(img|script|source|video|audio|image)\b[^>]*>/gi, (tag) =>
    replaceAttr(replaceAttr(tag, "src", asDataUrl), "poster", asDataUrl),
  );
  out = out.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_, open, css, close) =>
      open + inlineCssUrls(css, nodePath.dirname(file), resolveAsset) + close,
  );
  return out;
}

function decodeSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function attrValue(tag, name) {
  const match = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  ).exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3]) : null;
}

function replaceAttr(tag, name, map) {
  return tag.replace(
    new RegExp(`(\\s${name}\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
    (whole, lead, a, b, c) => {
      const mapped = map((a ?? b ?? c).replace(/&amp;/g, "&"));
      return mapped ? `${lead}"${mapped}"` : whole;
    },
  );
}

/** `css` with each relative `url()` (relative to `dir`) as a data URL. */
function inlineCssUrls(css, dir, resolveAsset) {
  return css.replace(
    /url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
    (whole, _quote, ref) => {
      const real = resolveAsset(ref.trim(), dir);
      return real ? `url("${dataUrl(real)}")` : whole;
    },
  );
}

/**
 * A page's document. `baseHref` (live) is the URL path its folder is served
 * at, put in a `<base>` so relative files load; `inline` (an export) puts
 * those files in the document instead. `rootReal` is the real path of the
 * page's root. `runtimeSrc(name)` (live) is where a JSX or Mermaid page
 * loads its runtime from. `compileArtifact` (an export) is the JSX
 * compiler (`jsxCompiler()`), which puts a JSX page in compiled.
 */
export function pageDocument(
  page,
  {
    baseHref,
    fileHref,
    inline = false,
    rootReal,
    runtimeSrc,
    compileArtifact,
  } = {},
) {
  // A page that has become the sign-in file since it was found is never read.
  if (page.file && isPrivatePath(page.file))
    throw new Error("This file is not a page.");
  switch (page.kind) {
    case "html": {
      let html = readFileSync(page.file, "utf8");
      if (inline && rootReal) html = inlineAssets(html, page.file, rootReal);
      else if (baseHref)
        html = insertAtHeadStart(html, `<base href="${escapeHtml(baseHref)}">`);
      return html;
    }
    case "svg":
    case "image":
      return imageDocument(page, inline ? dataUrl(page.file) : fileHref);
    case "markdown": {
      const source = readFileSync(page.file, "utf8");
      let html = markdownDocument(page, source);
      if (inline && rootReal) html = inlineAssets(html, page.file, rootReal);
      else if (baseHref)
        html = insertAtHeadStart(html, `<base href="${escapeHtml(baseHref)}">`);
      return html;
    }
    case "jsx":
    case "mermaid":
      return runtimeDocument(
        page,
        readFileSync(page.file, "utf8"),
        inline ? null : (runtimeSrc?.(runtimeFor(page.kind)) ?? null),
        inline ? compileArtifact : undefined,
      );
    default:
      return null;
  }
}
