/** #33962: which pictures a device asks for, in the engines themselves: the
 *  WebKit here is iOS 26's, which rounds line heights down. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** What a new document of `engine` answers; `barWidth` is what a styled
 *  scrollbar takes there, when not what the engine gives it. */
async function layoutIn(engine, barWidth) {
  const { outputFiles } = await build({
    entryPoints: [join(root, "canvas/src/pictureFonts.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "fonts",
  });
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    // Of the page's own, which the test line and bar must not take.
    await page.setContent(
      "<!doctype html><style>div { line-height: 3; width: 7px }</style>",
    );
    if (barWidth !== undefined)
      await page.evaluate(
        (width) =>
          Object.defineProperty(Element.prototype, "clientWidth", {
            get() {
              return this.offsetWidth - width;
            },
          }),
        barWidth,
      );
    await page.addScriptTag({ content: outputFiles[0].text });
    const layout = await page.evaluate(() => fonts.pictureLayout());
    assert.equal(
      await page.evaluate(() => document.body.querySelectorAll("div").length),
      0,
      "nothing is left in the page",
    );
    return layout;
  } finally {
    await browser.close();
  }
}

for (const [name, engine, barWidth, layout] of [
  [
    "iOS 26: rounded lines, a styled bar takes its width",
    webkit,
    ,
    "rounded-bars",
  ],
  ["rounded lines and a bar that takes none: no picture", webkit, 0, null],
  ["iOS 27: whole lines, no bar", chromium, 0, "fractional"],
  [
    "Android: whole lines, a bar that takes its width",
    chromium,
    8,
    "fractional",
  ],
])
  test(name, async () =>
    assert.equal(await layoutIn(engine, barWidth), layout),
  );
