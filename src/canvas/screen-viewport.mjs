/**
 * The screen a composed page says it was drawn for, on its own `<html>` tag
 * (`data-kit-viewport`, else the width that ends `data-kit-id`), or null.
 *
 * `htmlScreenViewport` of `canvas/src/canvasModel.ts` for the Node CLI, which
 * runs with no build and cannot import TypeScript. A test in
 * `test/canvas-cli.test.mjs` holds the two together.
 */
const ROOT_TAG_CHARS = 4_096;

function pxWithin(digits, least, most) {
  const px = Number(digits);
  return Number.isInteger(px) && px >= least && px <= most ? px : null;
}

export function htmlScreenViewport(html) {
  const tag =
    /^\s*(?:<!doctype[^>]*>\s*)?<html(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(
      html.slice(0, ROOT_TAG_CHARS).replace(/<!--[\s\S]*?(?:-->|$)/g, ""),
    );
  if (!tag) return null;
  const said = new Map();
  for (const [, name, double, single, bare] of tag[1].matchAll(
    /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
  )) {
    const key = name.toLowerCase();
    if (!said.has(key)) said.set(key, double ?? single ?? bare ?? "");
  }
  const size = /^(\d+)(?:x(\d+))?$/.exec(said.get("data-kit-viewport") ?? "");
  if (size) {
    const width = pxWithin(size[1], 240, 3_840);
    const height = pxWithin(size[2], 240, 8_000);
    if (width !== null && size[2] === undefined) return { width };
    if (width !== null && height !== null) return { width, height };
  }
  const width = pxWithin(
    /@(\d+)$/.exec(said.get("data-kit-id") ?? "")?.[1],
    240,
    3_840,
  );
  return width === null ? null : { width };
}
