import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { loadCanvas } from "./helpers/canvas.mjs";

const canvas = await loadCanvas();
const MB = 1024 * 1024;

/** Lets every promise already settled run its callbacks. */
const settle = async () => {
  for (let n = 0; n < 12; n += 1) await Promise.resolve();
};

const listed = (scale, width, height, scheme = "light") => ({
  scale,
  scheme,
  url: `https://pictures.test/${scale}/${scheme}`,
  width: Math.round(width * scale),
  height: Math.round(height * scale),
});

/** Tiles of uneven heights, as cuts between lines of text leave them. */
function cut(height) {
  const tiles = [];
  for (let top = 0, n = 0; top < height; n += 1) {
    const tall = Math.min(height - top, n % 2 ? 1_024 : 700);
    tiles.push({ top, height: tall });
    top += tall;
  }
  return tiles;
}

const fileOf = (size, { bytes = 100, fonts = [] } = {}) => {
  const width = Math.round(size.width / size.scale);
  const height = Math.round(size.height / size.scale);
  return canvas.encodePagePicture(
    {
      width,
      height,
      scale: size.scale,
      scheme: size.scheme,
      schemes: [size.scheme],
      fields: [],
      layout: "fractional",
      controls: [],
      fonts,
    },
    cut(height).map((tile) => ({ ...tile, webp: new Uint8Array(bytes) })),
  );
};

/** A store with counted object URLs, and loads the test answers. */
function harness(options = {}) {
  const urls = new Set();
  let made = 0;
  const store = canvas.createPictureStore({
    createUrl: () => {
      const url = `blob:${(made += 1)}`;
      urls.add(url);
      return url;
    },
    revokeUrl: (url) => assert.ok(urls.delete(url), `${url} revoked twice`),
    ...options,
  });
  const loads = [];
  const ask = (sha, size, { rank = 0, bytes } = {}) => {
    const seen = { files: [], failed: 0 };
    const picture = {
      contentSha: sha,
      sizes: [size],
      load: (wanted, signal) =>
        new Promise((resolve, reject) => {
          loads.push({
            sha,
            signal,
            answer: (file = fileOf(wanted, { bytes })) => resolve(file),
            refuse: () => reject(new Error("no")),
          });
        }),
    };
    seen.lease = store.lease({
      picture,
      size,
      rank: () => rank,
      onFile: (file) => seen.files.push(file),
      onFail: () => {
        seen.failed += 1;
      },
    });
    return seen;
  };
  return { store, urls, loads, ask };
}

test("the size drawn has a picture px for every screen px, from 25% to 100%", () => {
  const sizes = [3, 0.75, 1.5].map((scale) => listed(scale, 1_280, 800));
  for (const ratio of [1, 2, 3])
    for (let percent = 25; percent <= 100; percent += 1) {
      const { size, sharp } = canvas.pictureSizeFor(
        sizes,
        percent / 100,
        ratio,
      );
      assert.ok(sharp);
      assert.ok(size.scale >= (percent / 100) * ratio - 1e-6);
      // And the smallest such, since a sharper one costs four times as much.
      for (const other of sizes)
        if (other.scale < size.scale)
          assert.ok(other.scale < (percent / 100) * ratio);
    }
  const at = (scale) => canvas.pictureSizeFor(sizes, scale, 3).size.scale;
  assert.deepEqual([0.25, 0.26, 0.5, 0.51, 1].map(at), [0.75, 1.5, 1.5, 3, 3]);
});

test("under the largest size is the sharpest smaller one, and under the others none", () => {
  const sizes = [3, 0.75, 1.5].map((scale) => listed(scale, 1_280, 800));
  const under = (scale, from = sizes) =>
    canvas.pictureSizeUnder(
      from,
      sizes.find((size) => size.scale === scale),
    )?.scale ?? null;
  assert.deepEqual(
    [3, 1.5, 0.75].map((scale) => under(scale)),
    [1.5, null, null],
  );
  assert.equal(under(3, sizes.slice(0, 1)), null);
});

test("a tile is hidden only where the tiles over it leave no gap", () => {
  const tile = { top: 100, height: 200 };
  const covers = (...spans) =>
    canvas.pictureCovers(
      spans.map(([top, height]) => ({ top, height })),
      tile,
    );
  assert.equal(covers([0, 200], [200, 100]), true);
  assert.equal(covers([100, 200]), true);
  assert.equal(covers([0, 200], [201, 100]), false);
  assert.equal(covers([101, 300]), false);
  assert.equal(covers(), false);
});

test("a size missing from the listing: the sharpest there is, and not called sharp", () => {
  const sizes = [listed(0.75, 390, 844), listed(1.5, 390, 844)];
  const { size, sharp } = canvas.pictureSizeFor(sizes, 1, 3);
  assert.equal(size.scale, 1.5);
  assert.equal(sharp, false);
  assert.equal(canvas.pictureSizeFor([], 1, 3), null);
});

test("a picture of other content, another width or another scheme is not used", () => {
  const picture = {
    contentSha: "a",
    sizes: [0.75, 1.5, 3].map((scale) => listed(scale, 390, 844)),
    load: () => Promise.reject(new Error("unused")),
  };
  const page = { contentSha: "a", width: 390, scheme: "light" };
  const usable = (change, from = picture) =>
    canvas
      .usablePictureSizes(from, { ...page, ...change })
      .map((size) => `${size.scale} ${size.scheme}`);
  assert.deepEqual(usable({}), ["0.75 light", "1.5 light", "3 light"]);
  assert.deepEqual(usable({ contentSha: "b" }), []);
  assert.deepEqual(usable({ contentSha: null }), []);
  assert.deepEqual(usable({ width: 342 }), []);
  assert.deepEqual(canvas.usablePictureSizes(null, page), []);
  // One scheme listed looks the same in both; with two, each has its own.
  assert.equal(usable({ scheme: "dark" }).length, 3);
  const both = {
    ...picture,
    sizes: [listed(0.75, 390, 844), listed(0.75, 390, 844, "dark")],
  };
  assert.deepEqual(usable({ scheme: "dark" }, both), ["0.75 dark"]);
  // A width no multiple of 4 is rounded to image px, and still its own.
  const odd = { ...picture, sizes: [listed(0.75, 391, 844)] };
  assert.equal(usable({ width: 391 }, odd).length, 1);
});

test("the tiles near the view follow each tile's own height", () => {
  const tiles = cut(4_447);
  const page = { x: 100, y: 1_000, width: 1_280, height: 4_447 };
  const near = canvas.pictureWindow({ x: 0, y: 0, width: 400, height: 1_600 });
  assert.deepEqual(near, { x: -200, y: -800, width: 800, height: 3_200 });
  const band = canvas.pictureBand(page, near);
  assert.deepEqual(band, { top: 0, bottom: 1_400 });
  assert.deepEqual(canvas.pictureTiles(tiles, band), { first: 0, end: 2 });
  assert.deepEqual(canvas.pictureTiles(tiles, { top: 1_724, bottom: 1_725 }), {
    first: 2,
    end: 3,
  });
  assert.equal(canvas.pictureBand({ ...page, x: 600 }, near), null);
  assert.equal(canvas.pictureBand({ ...page, y: 2_400 }, near), null);
  assert.deepEqual(canvas.pictureTiles(tiles, null), { first: 0, end: 0 });
});

test("12, 120 and 600 pages: the same tiles at once, and the cache in its limit", async () => {
  const sweep = async (count) => {
    const limit = 2 * MB;
    const { store, urls, loads, ask } = harness({ maxBytes: limit });
    const boxes = Array.from({ length: count }, (_, n) => ({
      x: (n % 3) * 1_424,
      y: Math.floor(n / 3) * 4_600,
      width: 1_280,
      height: n % 3 ? 800 : 4_447,
    }));
    const held = new Map();
    let most = 0;
    const last = boxes[boxes.length - 1];
    // Down in steps of a third of the view, at 25% on a 390×844 phone.
    for (let y = 0; y < last.y + 800; y += 1_125) {
      const visible = { x: 0, y, width: 1_560, height: 3_376 };
      const near = canvas.pictureWindow(visible);
      boxes.forEach((box, n) => {
        const band = canvas.pictureBand(box, near);
        const size = listed(0.75, box.width, box.height);
        if (band && !held.has(n))
          held.set(n, ask(`page-${n}`, size, { bytes: 60_000 }));
        if (!band && held.has(n)) {
          held.get(n).lease.release();
          held.delete(n);
        }
      });
      // Reads start after the turn that asked for them, a few at a time.
      await settle();
      while (loads.length > 0) {
        for (const load of loads.splice(0)) load.answer();
        await settle();
      }
      for (const [n, page] of held) {
        const file = page.files[0];
        assert.ok(file, "every page near the view has its picture");
        const range = canvas.pictureTiles(
          file.header.tiles,
          canvas.pictureBand(boxes[n], near),
        );
        file.header.tiles.forEach((_, index) => {
          if (index >= range.first && index < range.end) page.lease.tile(index);
          else page.lease.releaseTile(index);
        });
      }
      most = Math.max(most, urls.size);
      assert.equal(store.stats.tiles, urls.size);
      assert.ok(store.stats.bytes <= limit, `${store.stats.bytes} bytes held`);
    }
    store.dispose();
    assert.equal(urls.size, 0);
    assert.equal(store.stats.bytes, 0);
    return most;
  };
  // Two columns meet the window here. One of tall pages shows at most eleven
  // tiles, one of short pages four; which show depends on where a scroll
  // stops, so a longer canvas comes nearer the bound but never past it.
  const bound = 15;
  for (const count of [12, 120, 600]) {
    const most = await sweep(count);
    assert.ok(most > 10 && most <= bound, `${count} pages: ${most} tiles`);
  }
});

test("a file larger than the whole cache draws while leased, then goes", async () => {
  const { store, urls, loads, ask } = harness({ maxBytes: 1_000 });
  const small = ask("small", listed(0.75, 390, 700), { bytes: 100 });
  await settle();
  loads.shift().answer();
  await settle();
  small.lease.release();
  assert.equal(store.stats.files, 1);
  const big = ask("big", listed(3, 390, 1_724), { bytes: 5_000 });
  await settle();
  loads.shift().answer();
  await settle();
  assert.equal(big.files.length, 1);
  assert.ok(store.stats.bytes > 10_000);
  big.lease.tile(0);
  big.lease.tile(1);
  assert.equal(urls.size, 2);
  big.lease.release();
  assert.equal(urls.size, 0);
  assert.equal(store.stats.bytes, 0);
});

test("a file in the cache holds nothing of the page it was read for", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc");
  const { store, loads } = harness();
  const size = listed(0.75, 390, 700);
  // As a canvas asks: every callback leads back to the page and its HTML.
  const visit = async () => {
    const page = { html: "x".repeat(1_000), files: 0 };
    const lease = store.lease({
      picture: {
        contentSha: "a",
        sizes: [size],
        load: () =>
          new Promise((resolve) => {
            loads.push(() => page.html && resolve(fileOf(size)));
          }),
      },
      size,
      rank: () => page.files,
      onFile: () => (page.files += 1),
      onFail: () => (page.files = -1),
    });
    await settle();
    loads.shift()();
    await settle();
    assert.equal(page.files, 1);
    lease.release();
    return new WeakRef(page);
  };
  const page = await visit();
  // A new WeakRef keeps its target until the turn ends.
  await new Promise((resolve) => setImmediate(resolve));
  collect();
  assert.equal(page.deref(), undefined);
  assert.equal(store.stats.files, 1);
});

test("the least recently used file goes first; one kept is not read again", async () => {
  const size = listed(0.75, 390, 700);
  const each = fileOf(size, { bytes: 1_000 }).byteLength;
  const { store, loads, ask } = harness({ maxBytes: each * 2 });
  const visit = async (sha) => {
    const page = ask(sha, size, { bytes: 1_000 });
    await settle();
    const read = loads.length > 0;
    loads.shift()?.answer();
    await settle();
    assert.equal(page.files.length, 1);
    page.lease.release();
    return read;
  };
  assert.equal(await visit("a"), true);
  assert.equal(await visit("b"), true);
  assert.equal(await visit("a"), false);
  assert.equal(await visit("c"), true);
  assert.equal(await visit("a"), false);
  assert.equal(await visit("b"), true);
  assert.equal(store.stats.files, 2);
});

test("reads: a few at once, one of them large, the nearest page first", async () => {
  const { store, loads, ask } = harness({ loads: 3, largeLoads: 1 });
  const small = listed(0.75, 390, 700);
  const large = listed(3, 390, 700);
  ask("far", small, { rank: 9 });
  ask("large-near", large, { rank: 1 });
  ask("large-far", large, { rank: 2 });
  ask("near", small, { rank: 3 });
  ask("middle", small, { rank: 4 });
  await settle();
  assert.deepEqual(
    loads.map((load) => load.sha),
    ["large-near", "near", "middle"],
  );
  loads[1].answer();
  await settle();
  // The second large file still waits for the first.
  assert.equal(loads[3].sha, "far");
  loads[0].answer();
  await settle();
  assert.equal(loads[4].sha, "large-far");
  assert.deepEqual([store.stats.loading, store.stats.queued], [3, 0]);
});

test("a page let go while its file loads: aborted, and a late answer dropped", async () => {
  const { store, loads, ask } = harness({ loads: 1 });
  const size = listed(0.75, 390, 700);
  const gone = ask("old", size);
  const queued = ask("queued", size);
  const next = ask("new", size);
  await settle();
  assert.equal(loads.length, 1);
  queued.lease.release();
  gone.lease.release();
  assert.equal(loads[0].signal.aborted, true);
  await settle();
  // Its slot went to the page still wanted, never to the one let go.
  assert.equal(loads[1].sha, "new");
  loads[0].answer();
  loads[1].answer();
  await settle();
  assert.deepEqual([gone.files.length, gone.failed], [0, 0]);
  assert.equal(queued.files.length, 0);
  assert.equal(next.files.length, 1);
  assert.equal(store.stats.files, 1);
});

test("two pages of one picture share a file, a read and its tiles", async () => {
  const { urls, loads, ask } = harness();
  const size = listed(0.75, 390, 700);
  const one = ask("same", size);
  const two = ask("same", size);
  await settle();
  assert.equal(loads.length, 1);
  one.lease.release();
  assert.equal(loads[0].signal.aborted, false);
  loads[0].answer();
  await settle();
  assert.equal(two.files.length, 1);
  const three = ask("same", size);
  assert.equal(three.files.length, 1);
  assert.equal(two.lease.tile(0), three.lease.tile(0));
  two.lease.release();
  assert.equal(urls.size, 1);
  three.lease.releaseTile(0);
  assert.equal(urls.size, 0);
});

test("a file that cannot be read, is damaged, or is another picture fails", async () => {
  const size = listed(0.75, 390, 700);
  const cases = {
    refused: (load) => load.refuse(),
    empty: (load) => load.answer(new Uint8Array(0)),
    damaged: (load) => load.answer(fileOf(size).subarray(0, 40)),
    "another size": (load) => load.answer(fileOf(listed(1.5, 390, 700))),
    "another width": (load) => load.answer(fileOf(listed(0.75, 400, 700))),
    "another scheme": (load) =>
      load.answer(fileOf(listed(0.75, 390, 700, "dark"))),
  };
  for (const [name, answer] of Object.entries(cases)) {
    const { store, loads, ask } = harness();
    const page = ask("page", size);
    await settle();
    answer(loads[0]);
    await settle();
    assert.deepEqual([page.files.length, page.failed], [0, 1], name);
    assert.deepEqual(
      store.stats,
      { files: 0, bytes: 0, tiles: 0, loading: 0, queued: 0 },
      name,
    );
  }
});

test("a read that never answers fails after its limit and frees its slot", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { loads, ask } = harness({ loads: 1, loadMs: 1_000 });
  const size = listed(0.75, 390, 700);
  const stuck = ask("stuck", size);
  const next = ask("next", size);
  await settle();
  t.mock.timers.tick(1_000);
  await settle();
  assert.equal(stuck.failed, 1);
  assert.equal(loads[0].signal.aborted, true);
  loads[1].answer();
  await settle();
  assert.equal(next.files.length, 1);
});

const SYSTEM = {
  font: "600 100px system-ui",
  width: 2_000,
  ascent: 95,
  descent: 24,
};

test("a picture's fonts match only where every one measures the same", () => {
  const read = (font) =>
    ({
      [SYSTEM.font]: { width: 2_000.4, ascent: 95, descent: 24 },
      "100px serif": { width: 1_900, ascent: 90, descent: 22 },
      // An engine without the bounding box measurements.
      "100px old": { width: 10, ascent: undefined, descent: undefined },
    })[font] ?? null;
  const match = (...fonts) => canvas.pictureFontsMatch(fonts, read);
  const serif = { font: "100px serif", width: 1_900, ascent: 90, descent: 22 };
  assert.equal(match(), true);
  assert.equal(match(SYSTEM, serif), true);
  for (const side of ["width", "ascent", "descent"])
    assert.equal(match(serif, { ...SYSTEM, [side]: SYSTEM[side] + 2 }), false);
  assert.equal(match({ ...serif, font: "not a font" }), false);
  assert.equal(match({ ...serif, font: "100px old", width: 10 }), false);
  // Nothing to measure on (this test's own Node): never taken as a match.
  assert.equal(canvas.pictureFontsMatch([SYSTEM]), false);
});

test("a page whose fonts differ here is refused, and not read again this session", async () => {
  const size = listed(0.75, 390, 700);
  const checked = [];
  const options = {
    fontsMatch: (fonts) => {
      checked.push(fonts);
      return fonts.length === 0;
    },
  };
  const first = harness(options);
  const page = first.ask("other-fonts", size);
  await settle();
  first.loads[0].answer(fileOf(size, { fonts: [SYSTEM] }));
  await settle();
  assert.deepEqual([page.files.length, page.failed], [0, 1]);
  assert.deepEqual(checked, [[SYSTEM]]);
  assert.equal(canvas.pictureRefused("other-fonts"), true);
  // Another canvas and another size of it: refused with nothing read.
  const second = harness(options);
  const again = second.ask("other-fonts", listed(3, 390, 700));
  const fine = second.ask("own-fonts", size);
  await settle();
  assert.deepEqual([again.files.length, again.failed], [0, 1]);
  assert.deepEqual(
    second.loads.map((load) => load.sha),
    ["own-fonts"],
  );
  second.loads[0].answer();
  await settle();
  assert.equal(fine.files.length, 1);
});
