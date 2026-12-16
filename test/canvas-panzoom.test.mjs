import assert from "node:assert/strict";
import test from "node:test";

import { loadCanvas } from "./helpers/canvas.mjs";

const {
  panZoom: { bindPanZoom, wheelZoomFactor },
} = await loadCanvas();

/**
 * The shared pan and zoom arithmetic under rules that are not the plan
 * canvas's: one piece of content that Fit fits whole and centres, 5%-800%,
 * 16px of room. The plan canvas's own rules are asserted through
 * `canvas-bridge.test.mjs`, which this module must leave green.
 */
const PAD = 16;
const STOPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8];
const image = bindPanZoom({
  minScale: 0.05,
  maxScale: 8,
  room: () => ({ left: PAD, right: PAD, top: PAD, bottom: PAD }),
  fitScale: (m) =>
    m.contentWidth <= 0 || m.contentHeight <= 0
      ? 1
      : Math.min(
          1,
          (m.viewWidth - 2 * PAD) / m.contentWidth,
          (m.viewHeight - 2 * PAD) / m.contentHeight,
        ),
  fitCentresHeight: true,
  stops: STOPS,
  stopTolerance: 1e-6,
});
const metrics = (contentWidth, contentHeight) => ({
  viewWidth: 800,
  viewHeight: 600,
  contentWidth,
  contentHeight,
});
const FIT = { fit: true, scale: 1, x: PAD, y: PAD };
/** The screen point a content point is drawn at. */
const screen = (drawn, point) => ({
  x: point.x * drawn.scale + drawn.x,
  y: point.y * drawn.scale + drawn.y,
});

test("Fit fits width and height, centred, and never above 100%", () => {
  assert.deepEqual(image.resolveView(FIT, metrics(1600, 800)), {
    scale: 0.48,
    x: 16,
    y: 108,
  });
  // The height decides for a tall image.
  assert.equal(image.fitScale(metrics(400, 2840)), 0.2);
  assert.deepEqual(image.resolveView(FIT, metrics(200, 100)), {
    scale: 1,
    x: 300,
    y: 250,
  });
  // Nothing to fit yet: 100%.
  assert.equal(image.fitScale(metrics(0, 0)), 1);
});

test("Fit centres inside asymmetric horizontal and vertical room when fitCentresHeight is true", () => {
  const asymmetric = bindPanZoom({
    minScale: 0.05,
    maxScale: 8,
    room: () => ({ left: 20, right: 80, top: 10, bottom: 90 }),
    fitScale: (m) =>
      m.contentWidth <= 0 || m.contentHeight <= 0
        ? 1
        : Math.min(
            1,
            (m.viewWidth - 100) / m.contentWidth,
            (m.viewHeight - 100) / m.contentHeight,
          ),
    fitCentresHeight: true,
    stops: STOPS,
    stopTolerance: 1e-6,
  });
  // Usable box is [20..720] (700 wide) x [10..510] (500 tall); a 200x100
  // subject centres at x = 20 + (700 - 200) / 2 = 270 and
  // y = 10 + (500 - 100) / 2 = 210, preserving the larger end rooms.
  assert.deepEqual(asymmetric.resolveView(FIT, metrics(200, 100)), {
    scale: 1,
    x: 270,
    y: 210,
  });
});

test("a zoom keeps the content under the pointer there, within 1px", () => {
  const m = metrics(1600, 800);
  const pointer = { x: 520, y: 260 };
  let view = FIT;
  for (const dy of [-50, -50, -30, 20, -50, -50]) {
    const before = image.resolveView(view, m);
    const under = {
      x: (pointer.x - before.x) / before.scale,
      y: (pointer.y - before.y) / before.scale,
    };
    view = image.zoomTo(view, m, before.scale * wheelZoomFactor(dy), pointer);
    const at = screen(image.resolveView(view, m), under);
    assert.ok(Math.abs(at.x - pointer.x) < 1, `x drifted to ${at.x}`);
    assert.ok(Math.abs(at.y - pointer.y) < 1, `y drifted to ${at.y}`);
    assert.equal(view.fit, false);
  }
});

test("the scale stays within 5%-800%", () => {
  const m = metrics(1600, 800);
  const centre = { x: 400, y: 300 };
  assert.equal(image.zoomTo(FIT, m, 100, centre).scale, 8);
  assert.equal(image.zoomTo(FIT, m, 0.0001, centre).scale, 0.05);
  assert.equal(image.clampScale(2), 2);
});

test("a pan stops with the content's ends at their room, or whole in view", () => {
  const m = metrics(1600, 800);
  const zoomed = image.zoomTo(FIT, m, 1, { x: 400, y: 300 });
  // Larger than the view: neither end passes its room.
  const far = image.panBy(zoomed, m, -1e6, -1e6);
  assert.deepEqual([far.x, far.y], [800 - 16 - 1600, 600 - 16 - 800]);
  const near = image.panBy(far, m, 1e6, 1e6);
  assert.deepEqual([near.x, near.y], [16, 16]);
  // Reversing within a frame moves back from the bound, even when the
  // sum of the two deltas would still be past it.
  const reversed = image.panBy(far, m, 80, 35);
  assert.deepEqual([reversed.x, reversed.y], [far.x + 80, far.y + 35]);
  assert.notDeepEqual(reversed, image.panBy(zoomed, m, -1e6 + 80, -1e6 + 35));
  // Smaller than the view: it stays whole inside it.
  const small = metrics(200, 100);
  const placed = image.zoomTo(FIT, small, 1, { x: 400, y: 300 });
  const pushed = image.panBy(placed, small, 1e6, -1e6);
  assert.deepEqual([pushed.x, pushed.y], [800 - 16 - 200, 16]);
});

test("the steps walk the stops from the current scale, to the range's ends", () => {
  assert.equal(image.zoomStep(0.48, 1), 0.5);
  assert.equal(image.zoomStep(0.48, -1), 0.25);
  assert.equal(image.zoomStep(1, 1), 1.5);
  assert.equal(image.zoomStep(1, -1), 0.75);
  assert.equal(image.zoomStep(8, 1), 8);
  // Below the lowest stop there is still the range's own end.
  assert.equal(image.zoomStep(0.1, -1), 0.05);
});

test("on a touch screen the content is centred in its scroller while it fits", () => {
  const fits = image.scrollLayout(metrics(200, 100), 1);
  assert.deepEqual(fits, {
    width: 800,
    height: 600,
    left: 300,
    top: 250,
    fitsWidth: true,
  });
  const m = metrics(1600, 800);
  const overflows = image.scrollLayout(m, 1);
  assert.deepEqual(overflows, {
    width: 1632,
    height: 832,
    left: 16,
    top: 16,
    fitsWidth: false,
  });
  // A view and its scroll convert both ways.
  const view = { fit: false, scale: 1, x: -400, y: -100 };
  const scroll = image.scrollForView(image.resolveView(view, m), m);
  assert.deepEqual(scroll, { left: 416, top: 116 });
  assert.deepEqual(image.viewAtScroll(view, m, scroll), view);
});

/**
 * #11912: a two-finger pinch. `start` is the view drawn when the second
 * finger landed, `from` the fingers' midpoint then and `to` their midpoint
 * now. The content point that was under `from` is the one drawn at `to`.
 */
const PINCH_RATIOS = [0.02, 0.3, 0.5, 0.8, 1, 1.25, 2, 3.7, 40];
const PINCH_POINTS = [
  { x: 0, y: 0 },
  { x: 400, y: 300 },
  { x: 137.5, y: 512.25 },
  { x: 799, y: 1 },
];
/** Start views a touch screen's canvas draws: Fit, and scrolled ones. */
function pinchStarts(m) {
  const views = [image.resolveView(FIT, m)];
  for (const scale of [0.05, 0.3, 0.5, 1, 2.5, 8]) {
    const layout = image.scrollLayout(m, scale);
    const max = {
      left: Math.max(0, layout.width - m.viewWidth),
      top: Math.max(0, layout.height - m.viewHeight),
    };
    for (const at of [0, 0.37, 1])
      views.push({
        scale,
        x: layout.left - max.left * at,
        y: layout.top - max.top * at,
      });
  }
  return views;
}

test("a pinch keeps the content under the fingers' start midpoint under their midpoint now, within 0.5px", () => {
  let checked = 0;
  for (const m of [metrics(1600, 800), metrics(200, 100), metrics(790, 4000)])
    for (const start of pinchStarts(m))
      for (const from of PINCH_POINTS)
        for (const to of [from, { x: from.x + 61, y: from.y - 38.5 }])
          for (const ratio of PINCH_RATIOS) {
            const content = {
              x: (from.x - start.x) / start.scale,
              y: (from.y - start.y) / start.scale,
            };
            const view = image.pinchTo(start, from, to, ratio);
            const at = screen(view, content);
            const where = JSON.stringify({ start, from, to, ratio });
            assert.ok(Math.abs(at.x - to.x) <= 0.5, where);
            assert.ok(Math.abs(at.y - to.y) <= 0.5, where);
            assert.equal(view.fit, false);
            assert.equal(
              view.scale,
              Math.min(8, Math.max(0.05, start.scale * ratio)),
            );
            checked += 1;
          }
  assert.ok(checked > 1000);
});

test("at a scale limit a pinch only pans: the fingers still hold the content", () => {
  for (const [scale, ratio] of [
    [8, 3],
    [0.05, 0.2],
  ]) {
    const start = { scale, x: -40, y: 25 };
    const from = { x: 300, y: 200 };
    // Spread (or closed) further, fingers still: nothing moves.
    assert.deepEqual(image.pinchTo(start, from, from, ratio), {
      fit: false,
      ...start,
    });
    // And moved together: a pan by the same vector, the scale held.
    assert.deepEqual(image.pinchTo(start, from, { x: 330, y: 180 }, ratio), {
      fit: false,
      scale,
      x: -10,
      y: 5,
    });
  }
});

test("fingers that move together without spreading pan by the same vector", () => {
  const start = { scale: 0.6, x: -120, y: -300 };
  assert.deepEqual(
    image.pinchTo(start, { x: 200, y: 400 }, { x: 245, y: 340 }, 1),
    { fit: false, scale: 0.6, x: -75, y: -360 },
  );
  // A ratio that is not a spread at all leaves the scale alone.
  for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY])
    assert.equal(
      image.pinchTo(start, { x: 1, y: 1 }, { x: 1, y: 1 }, bad).scale,
      0.6,
    );
});

test("a pinch across the width the content fits never jumps", () => {
  // 1600 wide content fits the 800 wide view up to 50%.
  const m = metrics(1600, 800);
  const fits = (scale) => image.scrollLayout(m, scale).fitsWidth;
  const start = image.resolveView(FIT, m);
  assert.equal(fits(start.scale), true);
  const from = { x: 620, y: 410 };
  const content = {
    x: (from.x - start.x) / start.scale,
    y: (from.y - start.y) / start.scale,
  };
  let before = image.pinchTo(start, from, from, 1);
  let crossed = 0;
  // Out past the boundary and back, in steps of well under a pixel.
  const ratios = [];
  for (let step = 0; step <= 400; step++) ratios.push(1 + step * 0.0005);
  for (const ratio of [...ratios, ...ratios.reverse()]) {
    const view = image.pinchTo(start, from, from, ratio);
    const at = screen(view, content);
    assert.ok(Math.abs(at.x - from.x) <= 0.5 && Math.abs(at.y - from.y) <= 0.5);
    // No step moves the content's corner by more than the zoom itself does.
    assert.ok(Math.abs(view.x - before.x) < 1, `x at ${ratio}`);
    assert.ok(Math.abs(view.y - before.y) < 1, `y at ${ratio}`);
    if (fits(view.scale) !== fits(before.scale)) crossed += 1;
    before = view;
  }
  assert.equal(crossed, 2);
});

test("a pinch is held to what the canvas draws at rest, so nothing moves when a finger lifts", () => {
  const m = metrics(1600, 800);
  const start = image.resolveView(FIT, m);
  /** The view the canvas rests at for `view`: the one its scroll draws. */
  const rest = (view) =>
    image.viewAtScroll(
      view,
      m,
      image.scrollForView(image.resolveView(view, m), m),
    );
  // Every step of a pinch out from Fit and back, around a finger off centre:
  // what is drawn is what the scroller would draw, within a px.
  for (let step = 0; step <= 300; step++) {
    const ratio = 0.5 + step * 0.02;
    const held = image.settleView(
      image.pinchTo(start, { x: 620, y: 410 }, { x: 600, y: 380 }, ratio),
      m,
    );
    const at = rest(held);
    assert.ok(Math.abs(at.x - held.x) <= 1, `x at ${ratio}`);
    assert.ok(Math.abs(at.y - held.y) <= 1, `y at ${ratio}`);
    assert.equal(at.scale, held.scale);
  }

  // Zoomed in around a point over the content, well past the view's width:
  // the canvas can rest there, so the fingers hold the content exactly.
  const inside = image.pinchTo(
    start,
    { x: 500, y: 300 },
    { x: 480, y: 310 },
    3,
  );
  assert.deepEqual(image.settleView(inside, m), inside);

  // Pinched small, off centre: it fits, so it stays in the centre.
  const small = image.pinchTo(
    start,
    { x: 100, y: 100 },
    { x: 100, y: 100 },
    0.5,
  );
  const layout = image.scrollLayout(m, small.scale);
  assert.equal(layout.fitsWidth, true);
  assert.notEqual(small.x, layout.left);
  assert.deepEqual(image.settleView(small, m), {
    fit: false,
    scale: small.scale,
    x: layout.left,
    y: layout.top,
  });

  // Dragged past the content's end: back to the end, its room kept.
  const past = image.settleView({ fit: false, scale: 1, x: 300, y: -5000 }, m);
  assert.deepEqual(past, { fit: false, scale: 1, x: 16, y: 600 - 16 - 800 });
});

test("held, a pinch across the width the content fits still never jumps", () => {
  // 1600 wide content fits the 800 wide view up to 50%; a finger well off
  // centre, so the content cannot both stay centred and stay under it.
  const m = metrics(1600, 800);
  const start = image.resolveView(FIT, m);
  const from = { x: 700, y: 300 };
  let before = image.settleView(image.pinchTo(start, from, from, 0.9), m);
  let crossed = 0;
  let followed = 0;
  for (let step = 1; step <= 4000; step++) {
    const ratio = 0.9 + step * 0.0005;
    const under = image.pinchTo(start, from, from, ratio);
    const view = image.settleView(under, m);
    assert.ok(Math.abs(view.x - before.x) < 1, `x at ${ratio}`);
    assert.ok(Math.abs(view.y - before.y) < 1, `y at ${ratio}`);
    if (
      image.scrollLayout(m, view.scale).fitsWidth !==
      image.scrollLayout(m, before.scale).fitsWidth
    )
      crossed += 1;
    if (view.x === under.x && view.y === under.y) followed += 1;
    before = view;
  }
  assert.equal(crossed, 1);
  // Once the content has outgrown the view, the fingers hold it again.
  assert.ok(followed > 2000);
  assert.deepEqual(before, image.pinchTo(start, from, from, 2.9));
});
