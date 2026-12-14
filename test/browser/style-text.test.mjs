/**
 * #30680 in Chromium: a kept `<style>`'s text, from `kit.mjs`'s
 * `sanitizeMarkup` and from the twin's text pass (`sanitizeTwinMarkup`, a kit
 * figure's content) before any tree sweep, parsed by the browser's own HTML
 * parser makes no element that runs anything, wherever the scanners misread
 * where it sits; and the inert form of a Tailwind v4 sheet is the same CSS.
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";

import { inertStyleText, sanitizeMarkup } from "../../src/kit.mjs";
import { loadCanvas } from "../helpers/canvas.mjs";

const { sanitizeTwinMarkup } = await loadCanvas();

/** Markup whose `<style>` a browser parses as markup while a scanner may
 *  read it as CSS: foreign content, end tags the browser ignores, and tags,
 *  comments and CDATA the scanners read otherwise than the browser. */
const HOSTILE = [
  `<svg><style><img src=x onerror="window.__xss=1"></style></svg>`,
  `<svg><style><!--</style><img src=x onerror="window.__xss=1">--></style></svg>`,
  `<math><style><script>window.__xss=1</script></style></math>`,
  `<svg><path/><style><img src=x onerror=1></style>`,
  `<svg><foreignObject><div></svg></div></foreignObject><style><img src=x onerror=1></style>`,
  `<svg></math><style><img src=x onerror=1></style>`,
  `<math></svg><style><img src=x onerror=1></style>`,
  `<svg></ </svg><style><img src=x onerror=1></style>`,
  `<!-- --!> <svg> --> <style><img src=x onerror=1></style>`,
  `<svg><![CDATA[ > </svg> ]]><style><img src=x onerror=1></style>`,
  `<svg><![CDATA[</svg>]]><style><img src=x onerror=1></style>`,
  `<x a=b"><svg>"><style><img src=x onerror=1></style>`,
  `<select><style><input autofocus onfocus=x></style></select>`,
  // A lowercased copy longer than the text (\u0130), so raw text ended early
  // on a trailing "<"; and a dropped style never closed.
  `${"\u0130".repeat(9)}<svg></ </svg><style>x</style><img src=x onerror=1>`,
  `<svg><style><img src=x onerror=1>`,
  `\u0130<svg><style><img src=x onerror=1></style>`,
  // A dropped CDO must not join what is around it into a tag.
  `<style><<!--/style><<!--img src=x onerror=1></style>`,
  `<style><<!--img src=x onerror=1></style>`,
  `<svg></ </svg><style><<!--img src=x onerror=1></style>`,
  // A script never closed.
  `<p>a</p><script><img src=x onerror=1>`,
  // A self-closed raw-text element opens raw text in HTML.
  `<style/><x a="</style><img src=x onerror=1>">`,
  `<textarea/><x a="</textarea><img src=x onerror=1>">`,
  `<title/><x a="</title><img src=x onerror=1>">`,
  `<style a=b/><x a="</style><img src=x onerror=1>">`,
  `<svg><style/><img src=x onerror=1></style></svg>`,
  // A quote the tokenizer pairs that the browser reads as a character.
  `<style a=b" >x ='</style><img src=x onerror=1 q=' ">'>`,
  `<x a=b" >y='<img src=x onerror=1 q=' ">'>`,
  // An end tag holding a quote; white space the browser does not count.
  `<p>x</p a=b" ><img src=x onerror=1 q=' ">'>`,
  `<style>a{}</style a=b" ><img src=x onerror=1 q=' ">'>`,
  `<img src=x a=\u000b" onerror=1 ">`,
  `<img src=x a=\u00a0" onerror=1 ">`,
  // Raw text ends only at its name then white space, "/" or ">".
  `<style></stylefoo><x a="</style><img src=x onerror=1>">`,
  `<style>a{}</stylefoo><x a="</style><img src=x onerror=1>">`,
  `<textarea></textareafoo><x a="</textarea><img src=x onerror=1>">`,
  `<title></titlefoo><x a="</title><img src=x onerror=1>">`,
  `<textarea></textarea\u00a0><x a="</textarea><img src=x onerror=1>">`,
  // A tag name past 200 characters.
  `<${"a".repeat(199)}b="><img src=x onerror=1>">`,
  `<${"a".repeat(198)}b="><img src=x onerror=1>">`,
  `<${"a".repeat(200)}b="><img src=x onerror=1>">`,
];

/** Tags the text ends inside, which the browser drops: what a page writes
 *  after the markup must not finish them. */
const CUT_SHORT = [
  `<iframe src="javascript:alert(1)//`,
  `<img src=x onerror="alert(1)//`,
  `<img src=x onerror=alert(1)`,
];

const TAILWIND_CSS = `@property --tw-border-spacing-x { syntax: "<length>"; inherits: false; initial-value: 0; }
@property --tw-ring-color { syntax: "<color>"; inherits: false; initial-value: transparent; }
@property --tw-scale-x { syntax: "<number>"; inherits: false; initial-value: 1; }
/* <div> */
.check { background-image: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }
.bare { background-image: url(data:image/svg+xml,<svg/>); }
.content-\\[\\<a\\>\\] { content: "<b>"; }
@media (400px<width) { .wide { color: red; } }
<!-- .cdo { color: blue; } -->`;

let browser;
let page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.setContent("<!doctype html><html><body></body></html>");
});
after(async () => {
  await browser?.close();
});

/** What the browser builds from `markup` in an inert template: each element
 *  that would run something, and each `<style>`'s parent. */
const parse = (markup) =>
  page.evaluate((html) => {
    const template = document.createElement("template");
    template.innerHTML = html;
    const all = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("*")) {
        all.push(element);
        if (element.localName === "template") walk(element.content);
      }
    };
    walk(template.content);
    return {
      running: all
        .filter(
          (element) =>
            ["script", "iframe", "object", "embed"].includes(
              element.localName,
            ) || element.getAttributeNames().some((name) => /^on/i.test(name)),
        )
        .map((element) => element.outerHTML),
      styles: all
        .filter((element) => element.localName === "style")
        .map((element) => element.textContent),
    };
  }, markup);

test("negative: a kept style's text, parsed by Chromium, makes no element that runs anything (#30680)", async () => {
  for (const markup of HOSTILE) {
    const kit = await parse(sanitizeMarkup(markup));
    assert.deepEqual(kit.running, [], `kit.mjs: ${markup}`);
    const figure = await parse(
      sanitizeTwinMarkup(
        `<div data-kit-figure-page><template shadowrootmode="open">${markup}</template></div>`,
        { width: 1280, height: 800 },
      ),
    );
    assert.deepEqual(figure.running, [], `twin figure: ${markup}`);
  }
  for (const markup of CUT_SHORT) {
    // A script after it, holding a quote and a ">", as compose appends one.
    const kit = await parse(
      `${sanitizeMarkup(markup)}\n<script type="x">"a">b</script>`,
    );
    assert.deepEqual(
      kit.running.filter((html) => !/^<script type="x">/.test(html)),
      [],
      `kit.mjs cut short: ${markup}`,
    );
    assert.doesNotMatch(sanitizeMarkup(markup), /<(iframe|img)/, markup);
  }
});

test("a Tailwind v4 sheet's inert form is the same CSS to Chromium, and its style stays (#30680)", async () => {
  const inert = inertStyleText(TAILWIND_CSS);
  assert.doesNotMatch(inert, /<[a-z!/?]/i);
  // Text that would close the style, in a comment or a string, is inert too.
  assert.doesNotMatch(
    inertStyleText(`/* </style> */ .a{content:"</style><img onerror=1>"}`),
    /<[a-z!/?]/i,
  );
  const rules = (css) =>
    page.evaluate((text) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      return Array.from(sheet.cssRules, (rule) => rule.cssText);
    }, css);
  const original = await rules(TAILWIND_CSS);
  assert.ok(original.length >= 8, original.join("\n"));
  assert.deepEqual(await rules(inert), original);

  const kit = await parse(sanitizeMarkup(`<style>${TAILWIND_CSS}</style>`));
  assert.deepEqual(await rules(kit.styles[0]), original);
  const figure = await parse(
    sanitizeTwinMarkup(
      `<div data-kit-figure-page><template shadowrootmode="open"><style>${TAILWIND_CSS}</style></template></div>`,
      { width: 1280, height: 800 },
    ),
  );
  assert.deepEqual(await rules(figure.styles[0]), original);
});
