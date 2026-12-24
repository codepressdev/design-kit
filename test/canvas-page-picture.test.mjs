import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCanvas } from "./helpers/canvas.mjs";

const canvas = await loadCanvas();

const FONT = {
  font: "italic 600 100px system-ui, sans-serif",
  width: 2100.5,
  ascent: 93,
  descent: 24,
};

const NAME = { path: [0, 2], is: "k3x9", of: 4 };
const FIELD = {
  kind: "text",
  x: 12.5,
  y: 40,
  width: 200,
  height: 32,
  control: NAME,
};
const CONTROL = {
  ...NAME,
  boxes: [[12.5, 40, 200, 32]],
  under: [[12.5, 60, 200, 12]],
};

/** Two tiles, `one` over `two`, of a 390×1500 page. */
const encode = (header = {}, tiles) =>
  canvas.encodePagePicture(
    {
      width: 390,
      height: 1500,
      scale: 3,
      scheme: "light",
      schemes: ["light"],
      layout: "fractional",
      fields: [FIELD],
      controls: [CONTROL],
      fonts: [FONT],
      ...header,
    },
    tiles ?? [
      { top: 0, height: 1000, webp: Buffer.from("one") },
      { top: 1000, height: 500, webp: Buffer.from("two!") },
    ],
  );

/** A file with its header rewritten and its tiles as they were. */
function withHeader(change) {
  const file = Buffer.from(encode());
  const start = 8 + file.readUInt32LE(4);
  const header = JSON.parse(file.subarray(8, start).toString());
  const json = Buffer.from(JSON.stringify(change(header) ?? header));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  return Buffer.concat([
    file.subarray(0, 4),
    length,
    json,
    file.subarray(start),
  ]);
}

test("a page picture reads back as it was written, from any place in a buffer", () => {
  const file = encode();
  const padded = new Uint8Array(file.length + 3);
  padded.set(file, 3);
  for (const bytes of [file, padded.subarray(3)]) {
    const picture = canvas.parsePagePicture(bytes);
    assert.deepEqual(picture.header, {
      version: 2,
      width: 390,
      height: 1500,
      scale: 3,
      scheme: "light",
      schemes: ["light"],
      tiles: [
        { top: 0, height: 1000, offset: 0, length: 3 },
        { top: 1000, height: 500, offset: 3, length: 4 },
      ],
      layout: "fractional",
      fields: [FIELD],
      controls: [CONTROL],
      fonts: [FONT],
    });
    assert.equal(Buffer.from(picture.tile(0)).toString(), "one");
    assert.equal(Buffer.from(picture.tile(1)).toString(), "two!");
    assert.throws(() => picture.tile(2), RangeError);
  }
});

test("a file that is not a whole page picture reads as none", () => {
  const file = Buffer.from(encode());
  const cases = {
    empty: Buffer.alloc(0),
    "another format": Buffer.from("RIFF0000WEBPVP8 "),
    "cut in the header": file.subarray(0, 40),
    "cut in the last tile": file.subarray(0, file.length - 1),
    "bytes after the last tile": Buffer.concat([file, Buffer.from("x")]),
    "a later version": withHeader((h) => void (h.version = 3)),
    "the version before controls were listed": withHeader(
      (h) => void (h.version = 1),
    ),
    "a layout this build does not know": withHeader(
      (h) => void (h.layout = "tight"),
    ),
    "layouts that leave out its own": withHeader(
      (h) => void (h.layouts = ["rounded-bars"]),
    ),
    "a layout among them this build does not know": withHeader(
      (h) => void (h.layouts = ["fractional", "tight"]),
    ),
    "no list of controls": withHeader((h) => void delete h.controls),
    "a control with no name": withHeader((h) => void delete h.controls[0].is),
    "a control with no box": withHeader(
      (h) => void (h.controls[0].boxes = [[]]),
    ),
    "a control whose covered parts are out of shape": withHeader(
      (h) => void (h.controls[0].under = [[1, 2]]),
    ),
    "more controls than the limit": withHeader(
      (h) => void (h.controls = Array(1501).fill(CONTROL)),
    ),
    "a header that is no object": withHeader(() => []),
    "an unknown scale": withHeader((h) => void (h.scale = 2)),
    "a scheme it was not captured in": withHeader(
      (h) => void (h.scheme = "dark"),
    ),
    "a wrong offset": withHeader((h) => void (h.tiles[1].offset = 2)),
    "a gap between tiles": withHeader((h) => void (h.tiles[1].top = 1001)),
    "a tile over the limit": withHeader((h) => {
      h.tiles[0].height = h.tiles[1].top = 1025;
      h.height = 1525;
    }),
    "tiles short of the page": withHeader((h) => void (h.height = 1600)),
    "a field with no box": withHeader((h) => void delete h.fields[0].x),
    "no list of fonts": withHeader((h) => void delete h.fonts),
    "a font with no name": withHeader((h) => void (h.fonts[0].font = "")),
    "a font's name over the limit": withHeader(
      (h) => void (h.fonts[0].font = "a".repeat(513)),
    ),
    "a font with no measurement": withHeader(
      (h) => void delete h.fonts[0].ascent,
    ),
    "more fonts than the limit": withHeader(
      (h) => void (h.fonts = Array(33).fill(FONT)),
    ),
  };
  for (const [name, bytes] of Object.entries(cases))
    assert.equal(canvas.parsePagePicture(bytes), null, name);
  assert.notEqual(canvas.parsePagePicture(withHeader(() => undefined)), null);
  assert.notEqual(canvas.parsePagePicture(encode({ fonts: [] })), null);
  // #33962: right for each layout, and still a picture to an older build,
  // which reads its own layout alone.
  const layouts = ["fractional", "rounded-bars"];
  const { header } = canvas.parsePagePicture(encode({ layouts }));
  assert.deepEqual([header.layout, header.layouts], ["fractional", layouts]);
});

test("a size listed in one scheme is for both", () => {
  const light = { scheme: "light" };
  const dark = { scheme: "dark" };
  assert.equal(canvas.pagePictureForScheme([light], "dark"), light);
  assert.equal(canvas.pagePictureForScheme([light, dark], "dark"), dark);
  assert.equal(canvas.pagePictureForScheme([light, dark], "light"), light);
  assert.equal(canvas.pagePictureForScheme([], "light"), null);
});
