import { describe, expect, it } from "./helpers/expect.mjs";
import { loadCanvas } from "./helpers/canvas.mjs";

const {
  CANVAS_MIN_SCALE,
  CANVAS_PAD,
  CANVAS_PAGE_CLEARANCE,
  CANVAS_PLACEMENT_MAX,
  EMPTY_CANVAS_METRICS,
  PLAN_TOUCH_LIVE_BUDGET,
  PLAN_TOUCH_LOW_ZOOM_BELOW,
  PLAN_TOUCH_LOW_ZOOM_BUDGET,
  PLAN_TOUCH_LOW_ZOOM_SHARES,
  PLAN_TOUCH_MIN_CLIP_HEIGHT,
  fitView,
  focusView,
  framePriority,
  gateFrames,
  layoutPages,
  liveFrames,
  mountWindow,
  movePage,
  pageInView,
  pinchTo,
  rasterCost,
  resolveView,
  shownPart,
  keepWindow,
  touchFrameHeight,
  touchFrames,
  touchLowZoom,
  zoomStep,
  zoomTo,
  visibleContent,
  PLAN_PAGE_TOUCH_MAX_HEIGHT,
  PLAN_LABEL_FULL_ROOM,
  PLAN_LABEL_LINE,
  PLAN_LABEL_RING_OUT,
  labelFit,
  labelRooms,
  PLAN_TOOLBAR_GAP,
  toolbarHeight,
  toolbarPlacement,
  toolbarRooms,
  toolbarWidth,
} = await loadCanvas();

/** #22281: a page dropped on the canvas, against the layout it was drawn in. */
describe("movePage", () => {
  const box = (placement, width = 400, height = 300) => ({
    width,
    height,
    placement,
  });

  /** No two laid-out pages' frames (with their label bands) overlap. */
  const clear = (pages) => {
    const laid = layoutPages(pages);
    laid.positions.forEach((a, i) =>
      laid.positions.forEach((b, j) => {
        if (i >= j) return;
        const overlap =
          a.x < b.x + pages[j].width &&
          b.x < a.x + pages[i].width &&
          a.y < b.y + pages[j].height &&
          b.y < a.y + pages[i].height;
        expect(overlap).toBe(false);
      }),
    );
    return laid;
  };

  it("lands where it is dropped on free canvas, in placement px", () => {
    const pages = [box({ x: 100, y: 50 }), box({ x: 800, y: 50 })];
    const laid = layoutPages(pages);
    expect(laid.origin).toEqual({ x: 100, y: 50 });
    // Dropped at content (200.4, 900): placement adds the origin back.
    expect(movePage(pages, laid, 0, { x: 200.4, y: 900 })).toEqual({
      placement: { x: 300, y: 950 },
      carried: [],
    });
  });

  it("a drop over another page settles in the nearest free spot below it, and no two pages overlap", () => {
    const pages = [box({ x: 0, y: 0 }), box({ x: 600, y: 0 })];
    const laid = layoutPages(pages);
    const moved = movePage(pages, laid, 0, { x: 650, y: 20 });
    expect(moved.placement).toEqual({
      x: 650,
      y: 300 + CANVAS_PAGE_CLEARANCE,
    });
    clear([box(moved.placement), pages[1]]);
  });

  it("pins the pages after it that would move with it, where they are drawn", () => {
    // `b` follows `a` in a row; `c` is placed, `d` follows `c`.
    const pages = [box(null), box(null), box({ x: 0, y: 1_000 }), box(null)];
    const laid = layoutPages(pages);
    const moved = movePage(pages, laid, 0, { x: 0, y: 3_000 });
    expect(moved.carried).toEqual([
      { index: 1, placement: { x: 448, y: 0 }, from: null },
      { index: 3, placement: { x: 448, y: 1_000 }, from: null },
    ]);
    // With them pinned, every other page stays where it was drawn.
    const after = clear([
      box(moved.placement),
      box(moved.carried[0].placement),
      pages[2],
      box(moved.carried[1].placement),
    ]);
    expect(after.positions.slice(1)).toEqual(laid.positions.slice(1));
  });

  it("keeps a placement within the canvas's range", () => {
    const pages = [box({ x: 0, y: 0 })];
    const laid = layoutPages(pages);
    expect(movePage(pages, laid, 0, { x: -50, y: 99_999 })?.placement).toEqual({
      x: 0,
      y: CANVAS_PLACEMENT_MAX,
    });
  });

  it("refuses a drop whose free spot lies past the range, rather than clamp it onto a page", () => {
    // A page near the bottom of the range: the spot below it is past it.
    const pages = [box({ x: 0, y: 19_500 }, 400, 800), box({ x: 2_000, y: 0 })];
    const laid = layoutPages(pages);
    expect(
      movePage(pages, laid, 1, { x: 0, y: 19_500 - laid.origin.y }),
    ).toBeNull();
  });
});

/** #22966: a touch screen keeps only a memory budget's worth of live frames. */
describe("liveFrames", () => {
  /** The plan that reloaded on phones: its pages' sizes (no taller than a
   *  touch screen's frame) and placements, laid out as the canvas does. */
  const SPECS = [
    [1232, 8000, 0, 0],
    [1280, 750, 1500, 0],
    [1280, 5687, 2930, 0],
    [390, 5867, 1500, 4400],
    [1024, 3266, 2050, 4400],
    [1280, 900, 0, 6600],
    [1280, 880, 1430, 6600],
    [1280, 920, 2860, 6600],
    [1280, 860, 0, 8700],
    [390, 2906, 1430, 8700],
  ];
  const laid = layoutPages(
    SPECS.map(([width, height, x, y]) => ({
      width,
      height,
      placement: { x, y },
    })),
  );
  const PLAN = SPECS.map(([width, height], index) => ({
    ...laid.positions[index],
    width,
    height,
  }));
  const PHONE = { ...EMPTY_CANVAS_METRICS, viewWidth: 390, viewHeight: 800 };
  const options = {
    budget: PLAN_TOUCH_LIVE_BUDGET,
    maxHeight: PLAN_PAGE_TOUCH_MAX_HEIGHT,
    pixelRatio: 3,
  };
  const at = (x, y, scale) =>
    visibleContent({ x: -x * scale, y: -y * scale }, scale, PHONE);
  const live = (on) => on.flatMap((each, index) => (each ? [index] : []));
  const spent = (boxes, on) =>
    live(on).reduce(
      (sum, index) =>
        sum + rasterCost(boxes[index], options.maxHeight, options.pixelRatio),
      0,
    );

  it("anywhere on the plan, at 50% and up, the live frames cost at most the budget, or the page in view is live alone", () => {
    for (const scale of [PLAN_TOUCH_LOW_ZOOM_BELOW, 1]) {
      let previous = [];
      for (let y = 0; y <= 14_000; y += 400)
        for (let x = 0; x <= 4_200; x += 300) {
          const visible = at(x, y, scale);
          const on = liveFrames(PLAN, visible, { ...options, previous });
          const inView = pageInView(PLAN, visible);
          if (spent(PLAN, on) > options.budget)
            expect(live(on)).toEqual([inView]);
          // Only the window's pages, or ones live just before.
          const near = mountWindow(PLAN, visible);
          for (const index of live(on))
            expect(near[index] || previous[index]).toBe(true);
          previous = on;
        }
    }
  });

  it("the page in view is always live, even one that alone costs more than the budget", () => {
    const visible = at(0, 2_000, 1);
    expect(pageInView(PLAN, visible)).toBe(0);
    const on = liveFrames(PLAN, visible, { ...options, budget: 1 });
    expect(live(on)).toEqual([0]);
  });

  it("fills the budget nearest first", () => {
    const row = [
      { x: 0, y: 0, width: 400, height: 400 },
      { x: 1200, y: 0, width: 400, height: 400 },
      { x: 500, y: 0, width: 400, height: 400 },
    ];
    const visible = { x: 0, y: 0, width: 400, height: 400 };
    // Room for two pages: the one in view and the nearer of the others.
    const on = liveFrames(row, visible, {
      budget: 2 * 400 * 400,
      maxHeight: 8_000,
      pixelRatio: 1,
    });
    expect(live(on)).toEqual([0, 2]);
  });

  it("a frame costs its area, no taller than the cap, at the screen's pixel ratio", () => {
    expect(
      rasterCost({ x: 0, y: 0, width: 1232, height: 8731 }, 8_000, 3),
    ).toBe(1232 * 8000 * 9);
  });

  it("a page live before stays live just past the window's edge, and goes once it is a viewport further", () => {
    const row = [
      { x: 0, y: 0, width: 400, height: 400 },
      { x: 2_500, y: 0, width: 400, height: 400 },
    ];
    const view = (x) => ({ x, y: 0, width: 1000, height: 700 });
    const opts = { budget: 1e12, maxHeight: 8_000, pixelRatio: 1 };
    // In the window (it reaches 2,000 past the view's right edge).
    const entered = liveFrames(row, view(600), opts);
    expect(entered[1]).toBe(true);
    // Back: out of the window, within one more viewport: still live.
    expect(mountWindow(row, view(0))[1]).toBe(false);
    const back = liveFrames(row, view(0), { ...opts, previous: entered });
    expect(back[1]).toBe(true);
    // A page never live there does not start.
    expect(liveFrames(row, view(0), opts)[1]).toBe(false);
    // Two viewports past it, it goes.
    expect(liveFrames(row, view(5_500), { ...opts, previous: back })[1]).toBe(
      false,
    );
  });

  it("a page kept past the window gives its room to a nearer page that needs it", () => {
    const row = [
      { x: 0, y: 0, width: 400, height: 400 },
      { x: 2_500, y: 0, width: 400, height: 400 },
      { x: 1_200, y: 0, width: 400, height: 400 },
    ];
    const view = { x: 0, y: 0, width: 1000, height: 700 };
    const on = liveFrames(row, view, {
      budget: 2 * 400 * 400,
      maxHeight: 8_000,
      pixelRatio: 1,
      previous: [true, true, false],
    });
    expect(live(on)).toEqual([0, 2]);
  });

  it("is settled: given its own answer as the last one, it answers the same", () => {
    let previous = [];
    for (let y = 0; y <= 14_000; y += 700) {
      const visible = at(1_000, y, CANVAS_MIN_SCALE);
      const on = liveFrames(PLAN, visible, { ...options, previous });
      expect(liveFrames(PLAN, visible, { ...options, previous: on })).toEqual(
        on,
      );
      previous = on;
    }
  });
});

/** #23055: every screen zooms 25–200% (a touch screen's 50% floor from
 *  #22966 is gone); below 50% a touch screen spends the low-zoom budget. */
describe("the zoom floor, touch and fine pointer alike", () => {
  /** A plan far wider than the phone: Fit would want under 25%. */
  const wide = {
    ...EMPTY_CANVAS_METRICS,
    viewWidth: 390,
    viewHeight: 800,
    contentWidth: 4_200,
    contentHeight: 11_000,
  };
  const view = { fit: false, scale: 1, x: 24, y: 48 };

  it("Fit stops at 25%, and no lower", () => {
    expect(resolveView(fitView(view, wide), wide).scale).toBe(CANVAS_MIN_SCALE);
    // A plan that wants exactly 50% fits at 50%.
    const two = { ...wide, contentWidth: (390 - 2 * CANVAS_PAD) * 2 };
    expect(resolveView(fitView(view, two), two).scale).toBeCloseTo(0.5);
  });

  it("the minus button's steps go 50%, 33%, 25%, then stop", () => {
    expect(zoomStep(0.5, -1)).toBe(0.33);
    expect(zoomStep(0.33, -1)).toBe(0.25);
    expect(zoomStep(0.25, -1)).toBe(0.25);
    expect(zoomTo(view, wide, 0.1, { x: 0, y: 0 }).scale).toBe(0.25);
  });

  it("a pinch out stops at 25%", () => {
    const start = { scale: 0.6, x: 0, y: 0 };
    const at = { x: 100, y: 100 };
    expect(pinchTo(start, at, at, 0.2).scale).toBe(CANVAS_MIN_SCALE);
    expect(pinchTo(start, at, at, 0.05).scale).toBe(CANVAS_MIN_SCALE);
  });

  it("a page wider than the phone even at 25% is drawn from its left edge; one that fits at 25% is centred", () => {
    const box = { x: 1500, y: 0, width: 2400, height: 600 };
    const shown = focusView(box, wide);
    expect(shown.scale).toBe(0.25);
    expect(shown.x + box.x * shown.scale).toBe(CANVAS_PAD);
    const fits = { ...box, width: 1200 };
    const whole = focusView(fits, wide);
    expect(whole.scale).toBeCloseTo((390 - 2 * CANVAS_PAD) / 1200);
    expect(whole.x + fits.x * whole.scale).toBeCloseTo(CANVAS_PAD);
  });

  it("a view held at 25% is drawn at 25%", () => {
    expect(resolveView({ ...view, scale: 0.25 }, wide).scale).toBe(0.25);
  });
});

/** #23116: below 50% a touch screen's frames are live within the low-zoom
 *  budget, each clipped to fit it alone, and a tapped page goes first. */
describe("liveFrames below 50%", () => {
  /** The probe's plan (#22966), as in `liveFrames` above. */
  const SPECS = [
    [1232, 8000, 0, 0],
    [1280, 750, 1500, 0],
    [1280, 5687, 2930, 0],
    [390, 5867, 1500, 4400],
    [1024, 3266, 2050, 4400],
    [1280, 900, 0, 6600],
    [1280, 880, 1430, 6600],
    [1280, 920, 2860, 6600],
    [1280, 860, 0, 8700],
    [390, 2906, 1430, 8700],
  ];
  const laid = layoutPages(
    SPECS.map(([width, height, x, y]) => ({
      width,
      height,
      placement: { x, y },
    })),
  );
  const PLAN = SPECS.map(([width, height], index) => ({
    ...laid.positions[index],
    width,
    height,
  }));
  const PHONE = { ...EMPTY_CANVAS_METRICS, viewWidth: 390, viewHeight: 844 };
  const LANDSCAPE = { ...PHONE, viewWidth: 844, viewHeight: 390 };
  const low = {
    budget: PLAN_TOUCH_LOW_ZOOM_BUDGET,
    maxHeight: PLAN_PAGE_TOUCH_MAX_HEIGHT,
    pixelRatio: 3,
    lowZoom: true,
  };
  const at = (x, y, scale, metrics = PHONE) =>
    visibleContent({ x: -x * scale, y: -y * scale }, scale, metrics);
  const live = (on) => on.flatMap((each, index) => (each ? [index] : []));
  /** What the live frames cost, each at its clipped height. */
  const spent = (on, options = low) =>
    live(on).reduce((sum, index) => {
      const box = PLAN[index];
      return (
        sum +
        rasterCost(
          box,
          touchFrameHeight(box.width, options),
          options.pixelRatio,
        )
      );
    }, 0);

  it("a frame is clipped so its page fits its share of the budget, by its width, and never below the floor", () => {
    expect(PLAN_TOUCH_LOW_ZOOM_SHARES).toBe(2);
    const fits = (width) =>
      Math.floor(PLAN_TOUCH_LOW_ZOOM_BUDGET / (2 * width * 9));
    expect(touchFrameHeight(1232, low)).toBe(
      Math.min(PLAN_PAGE_TOUCH_MAX_HEIGHT, fits(1232)),
    );
    // A wider page costs more per row, so its clip is lower.
    expect(touchFrameHeight(1400, low)).toBeLessThan(
      touchFrameHeight(1232, low),
    );
    // A phone-wide page fits whole, up to the touch cap.
    expect(touchFrameHeight(390, low)).toBe(
      Math.min(PLAN_PAGE_TOUCH_MAX_HEIGHT, fits(390)),
    );
    expect(touchFrameHeight(1232, { ...low, budget: 1 })).toBe(
      PLAN_TOUCH_MIN_CLIP_HEIGHT,
    );
    // At 50% and up nothing is clipped below the touch cap.
    expect(touchFrameHeight(1400, { ...low, lowZoom: false })).toBe(
      PLAN_PAGE_TOUCH_MAX_HEIGHT,
    );
    for (const width of [390, 1024, 1232, 1280, 1400])
      expect(
        rasterCost(
          { x: 0, y: 0, width, height: 8000 },
          touchFrameHeight(width, low),
          3,
        ),
      ).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET / 2);
  });

  it("anywhere on the plan at 25% and 33%, upright or on its side, the page in view is live and the live frames fit the budget", () => {
    for (const metrics of [PHONE, LANDSCAPE])
      for (const scale of [CANVAS_MIN_SCALE, 0.33]) {
        let previous = [];
        for (let y = 0; y <= 14_000; y += 400)
          for (let x = 0; x <= 4_200; x += 300) {
            const visible = at(x, y, scale, metrics);
            const on = liveFrames(PLAN, visible, { ...low, previous });
            const inView = pageInView(PLAN, visible);
            if (inView >= 0) expect(on[inView]).toBe(true);
            expect(spent(on)).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET);
            const near = mountWindow(PLAN, visible);
            for (const index of live(on))
              expect(near[index] || previous[index]).toBe(true);
            previous = on;
          }
      }
  });

  it("the tall page in view at 25% is live with its nearest neighbour, each clipped to its share; a third tall page waits for a tap", () => {
    const visible = at(0, 0, CANVAS_MIN_SCALE);
    expect(pageInView(PLAN, visible)).toBe(0);
    const on = liveFrames(PLAN, visible, low);
    expect(on[0]).toBe(true);
    const clip = touchFrameHeight(1232, low);
    expect(clip).toBeLessThan(8000);
    expect(rasterCost(PLAN[0], clip, 3)).toBeLessThanOrEqual(
      PLAN_TOUCH_LOW_ZOOM_BUDGET / 2,
    );
    // The short 1280 × 750 page beside it is live too.
    expect(on[1]).toBe(true);
    // The 1280 × 5687 page past it would go over: it waits for a tap.
    expect(on[2]).toBe(false);
    expect(spent(on)).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET);
  });

  it("a tapped page goes live beside the page in view, and others unload until the total fits", () => {
    const visible = at(0, 0, CANVAS_MIN_SCALE);
    const before = liveFrames(PLAN, visible, low);
    expect(live(before)).toEqual([0, 1]);
    const after = liveFrames(PLAN, visible, {
      ...low,
      previous: before,
      pinned: 2,
    });
    // The page in view keeps its frame; the neighbour gives its room up.
    expect(live(after)).toEqual([0, 2]);
    expect(spent(after)).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET);
  });

  it("several taps in a row: each tapped page is live and the total never goes over budget", () => {
    let previous = [];
    for (const y of [0, 4_000, 6_600, 8_700])
      for (const pinned of PLAN.keys()) {
        const visible = at(1_000, y, CANVAS_MIN_SCALE);
        if (!keepWindow(PLAN, visible)[pinned]) continue;
        const on = liveFrames(PLAN, visible, { ...low, previous, pinned });
        expect(on[pinned]).toBe(true);
        expect(spent(on)).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET);
        previous = on;
      }
  });

  it("negative: a tapped page out of the keep area ranks as any other", () => {
    const row = [
      { x: 0, y: 0, width: 400, height: 400 },
      { x: 50_000, y: 0, width: 400, height: 400 },
    ];
    const visible = { x: 0, y: 0, width: 1000, height: 700 };
    expect(keepWindow(row, visible)).toEqual([true, false]);
    const on = liveFrames(row, visible, {
      budget: 1e12,
      maxHeight: 8_000,
      pixelRatio: 1,
      lowZoom: true,
      pinned: 1,
    });
    expect(live(on)).toEqual([0]);
  });

  it("many small pages on screen: several are live while they fit, the rest are not", () => {
    const grid = Array.from({ length: 24 }, (_, index) => ({
      x: (index % 4) * 450,
      y: Math.floor(index / 4) * 900,
      width: 390,
      height: 844,
    }));
    const visible = at(0, 0, CANVAS_MIN_SCALE);
    const on = liveFrames(grid, visible, low);
    // 844 px is under a 390-wide page's clip: each costs its whole frame.
    expect(touchFrameHeight(390, low)).toBeGreaterThan(844);
    const each = 390 * 844 * 9;
    expect(live(on).length).toBe(
      Math.min(24, Math.floor(PLAN_TOUCH_LOW_ZOOM_BUDGET / each)),
    );
  });

  it("is settled: given its own answer as the last one, it answers the same", () => {
    let previous = [];
    for (let y = 0; y <= 14_000; y += 700) {
      const visible = at(1_000, y, CANVAS_MIN_SCALE);
      const on = liveFrames(PLAN, visible, { ...low, previous });
      expect(liveFrames(PLAN, visible, { ...low, previous: on })).toEqual(on);
      previous = on;
    }
  });
});

/** #25260: below 50% the pages on screen share the budget, so several
 *  are live at once and the total still never goes over it. */
describe("several live pages below 50%", () => {
  /** The reported plan: a narrow Overview page (the canvas's base width on
   *  a 461 px wide phone) beside a 1280 px Desktop mockup. */
  const OVERVIEW = { width: 413, height: 9_000 };
  const DESKTOP = { width: 1280, height: 5_000 };
  const boxesOf = (sizes) => {
    const laid = layoutPages(sizes);
    return sizes.map((size, index) => ({ ...laid.positions[index], ...size }));
  };
  const SETS = {
    "Overview beside a Desktop mockup": boxesOf([OVERVIEW, DESKTOP]),
    "a 390 px page beside a 1280 px one": boxesOf([
      { width: 390, height: 5_867 },
      { width: 1280, height: 5_687 },
    ]),
    "three tall pages in a row": boxesOf([
      { width: 390, height: 5_867 },
      { width: 1280, height: 5_687 },
      { width: 1280, height: 3_000 },
    ]),
    "five pages of mixed sizes": boxesOf([
      { width: 1232, height: 8_000 },
      { width: 390, height: 2_906 },
      { width: 1280, height: 750 },
      { width: 1024, height: 3_266 },
      { width: 390, height: 844 },
    ]),
  };
  /** The reported phone's canvas (461 × 678 less the app's bars), an
   *  upright 390 px phone, and one on its side. */
  const SCREENS = [
    { ...EMPTY_CANVAS_METRICS, viewWidth: 461, viewHeight: 430 },
    { ...EMPTY_CANVAS_METRICS, viewWidth: 390, viewHeight: 700 },
    { ...EMPTY_CANVAS_METRICS, viewWidth: 844, viewHeight: 330 },
  ];
  const options = (pixelRatio) => ({
    budget: PLAN_TOUCH_LOW_ZOOM_BUDGET,
    maxHeight: PLAN_PAGE_TOUCH_MAX_HEIGHT,
    pixelRatio,
    lowZoom: true,
  });
  const costOf = (box, pixelRatio) =>
    rasterCost(
      box,
      touchFrameHeight(box.width, options(pixelRatio)),
      pixelRatio,
    );
  const spent = (boxes, on, pixelRatio) =>
    boxes.reduce(
      (sum, box, index) => sum + (on[index] ? costOf(box, pixelRatio) : 0),
      0,
    );
  const onScreen = (boxes, visible) =>
    boxes.flatMap((box, index) =>
      Math.min(box.x + box.width, visible.x + visible.width) >
        Math.max(box.x, visible.x) &&
      Math.min(box.y + box.height, visible.y + visible.height) >
        Math.max(box.y, visible.y)
        ? [index]
        : [],
    );
  const live = (on) => on.flatMap((each, index) => (each ? [index] : []));

  it("panned anywhere at 44%, 33% and 25%, at 2x and 3x: the live frames never cost more than the budget, and every page on screen is live whenever they all fit", () => {
    let checked = 0;
    let several = 0;
    for (const [label, boxes] of Object.entries(SETS))
      for (const metrics of SCREENS)
        for (const scale of [0.44, 0.33, CANVAS_MIN_SCALE])
          for (const pixelRatio of [2, 3]) {
            const laid = boxes.reduce(
              (size, box) => ({
                width: Math.max(size.width, box.x + box.width),
                height: Math.max(size.height, box.y + box.height),
              }),
              { width: 0, height: 0 },
            );
            let previous = [];
            for (let y = 0; y <= laid.height; y += 500)
              for (let x = 0; x <= laid.width; x += 250) {
                const visible = visibleContent(
                  { x: -x * scale, y: -y * scale },
                  scale,
                  metrics,
                );
                const on = liveFrames(boxes, visible, {
                  ...options(pixelRatio),
                  previous,
                });
                const where = `${label}, ${metrics.viewWidth}×${metrics.viewHeight} at ${scale} ${pixelRatio}x, (${x}, ${y})`;
                expect(spent(boxes, on, pixelRatio), where).toBeLessThanOrEqual(
                  PLAN_TOUCH_LOW_ZOOM_BUDGET,
                );
                const shown = onScreen(boxes, visible);
                const fits =
                  shown.reduce(
                    (sum, index) => sum + costOf(boxes[index], pixelRatio),
                    0,
                  ) <= PLAN_TOUCH_LOW_ZOOM_BUDGET;
                if (fits)
                  for (const index of shown)
                    expect(on[index], `${where}: page ${index}`).toBe(true);
                if (live(on).length > 1) several += 1;
                checked += 1;
                previous = on;
              }
          }
    expect(checked).toBeGreaterThan(1_000);
    // Not one page at a time: the sweep had several live at once.
    expect(several).toBeGreaterThan(checked / 4);
  });

  it("the reported plan: the Overview page and the 1280 px Desktop mockup beside it are both live at 44% and at 25%, at 3x", () => {
    const [overview, desktop] = SETS["Overview beside a Desktop mockup"];
    const metrics = SCREENS[0];
    for (const scale of [0.44, CANVAS_MIN_SCALE]) {
      // Scrolled so the Overview's right half and the mockup's left show,
      // as in the report.
      const visible = visibleContent(
        { x: -(overview.width / 2) * scale, y: -400 * scale },
        scale,
        metrics,
      );
      expect(onScreen([overview, desktop], visible)).toEqual([0, 1]);
      const on = liveFrames([overview, desktop], visible, options(3));
      expect(on, `at ${scale}`).toEqual([true, true]);
      expect(spent([overview, desktop], on, 3)).toBeLessThanOrEqual(
        PLAN_TOUCH_LOW_ZOOM_BUDGET,
      );
    }
    // Each is clipped to half the budget: the mockup to 1,041 px.
    expect(touchFrameHeight(1280, options(3))).toBe(1_041);
    expect(touchFrameHeight(413, options(3))).toBe(3_228);
  });

  it("a tapped page joins the page in view, and a second tap keeps the first tapped page live while both fit", () => {
    // Four short 1280 × 900 mockups in a row (each well under its share)
    // and a fifth far to the right, in the keep area but off screen.
    const row = boxesOf(
      Array.from({ length: 5 }, () => ({ width: 1280, height: 900 })),
    );
    const metrics = SCREENS[1];
    const visible = visibleContent({ x: 0, y: 0 }, CANVAS_MIN_SCALE, metrics);
    const pixelRatio = 3;
    const each = costOf(row[0], pixelRatio);
    expect(each).toBe(1280 * 900 * 9);
    // Two of them fit the budget; a third does not.
    expect(2 * each).toBeLessThanOrEqual(PLAN_TOUCH_LOW_ZOOM_BUDGET);
    expect(3 * each).toBeGreaterThan(PLAN_TOUCH_LOW_ZOOM_BUDGET);
    const first = liveFrames(row, visible, options(pixelRatio));
    expect(live(first)).toEqual([0, 1]);
    // A tap on page 3: it and the page in view are live; page 1 gave way.
    const tapped = liveFrames(row, visible, {
      ...options(pixelRatio),
      previous: first,
      pinned: 3,
    });
    expect(live(tapped)).toEqual([0, 3]);
    // With room for four, a second tap keeps the page tapped first live,
    // and the two on screen too.
    const roomy = { ...options(pixelRatio), budget: 4 * each };
    const one = liveFrames(row, visible, { ...roomy, pinned: 2 });
    expect(live(one)).toEqual([0, 1, 2]);
    const two = liveFrames(row, visible, {
      ...roomy,
      previous: one,
      pinned: 3,
    });
    expect(live(two)).toEqual([0, 1, 2, 3]);
    expect(spent(row, two, pixelRatio)).toBeLessThanOrEqual(4 * each);
    // With room for three, the page tapped first (now off screen) is the
    // one that gives way: the pages on screen come first.
    const tight = { ...options(pixelRatio), budget: 3 * each };
    const three = liveFrames(row, visible, {
      ...tight,
      previous: live(one).length === 3 ? one : [],
      pinned: 3,
    });
    expect(live(three)).toEqual([0, 1, 3]);
  });

  it("negative: where the pages on screen cannot all fit, the overflow page is the titled Tap to load box and the budget holds", () => {
    const boxes = SETS["three tall pages in a row"];
    const metrics = SCREENS[2];
    // On its side at 25% all three tall pages are on screen.
    const visible = visibleContent({ x: 0, y: 0 }, CANVAS_MIN_SCALE, metrics);
    expect(onScreen(boxes, visible)).toEqual([0, 1, 2]);
    const frames = touchFrames(boxes, visible, options(3));
    // The mockups hold the view's centre; the narrow page at the edge is
    // the one left over, and draws its title and "Tap to load".
    expect(live(frames.live)).toEqual([1, 2]);
    expect(frames.tapToLoad).toEqual([true, false, false]);
    expect(spent(boxes, frames.live, 3)).toBeLessThanOrEqual(
      PLAN_TOUCH_LOW_ZOOM_BUDGET,
    );
  });

  it("a page on screen outranks a page live before but now off screen", () => {
    const row = [0, 150, 300].map((x) => ({
      x,
      y: 0,
      width: 100,
      height: 100,
    }));
    // The view shows the first two; the third was live and is just off it.
    const visible = { x: 0, y: 0, width: 260, height: 100 };
    const previous = [true, false, true];
    expect(framePriority(row, visible, { previous, lowZoom: true })).toEqual([
      0, 1, 2,
    ]);
    expect(
      liveFrames(row, visible, {
        budget: 2 * 100 * 100,
        maxHeight: 100,
        pixelRatio: 1,
        lowZoom: true,
        previous,
      }),
    ).toEqual([true, true, false]);
  });
});

/** #25260: where a "Tap to load" box draws its title. */
describe("shownPart", () => {
  const box = { x: 100, y: 200, width: 400, height: 3_000 };

  it("is the part of the box on screen, from the box's top-left", () => {
    // Its top in view: from its top.
    expect(shownPart(box, { x: 0, y: 0, width: 1_000, height: 1_000 })).toEqual(
      { x: 0, y: 0, width: 400, height: 800 },
    );
    // Scrolled past its top and left edge: from where the screen starts.
    expect(
      shownPart(box, { x: 300, y: 1_200, width: 1_000, height: 1_000 }),
    ).toEqual({ x: 200, y: 1_000, width: 200, height: 1_000 });
  });

  it("negative: a box off screen has no part shown", () => {
    expect(shownPart(box, { x: 0, y: 3_300, width: 1_000, height: 500 })).toBe(
      null,
    );
    expect(shownPart(box, { x: 500, y: 0, width: 300, height: 500 })).toBe(
      null,
    );
  });
});

/** #23116: what each page draws on a touch screen. */
describe("touchFrames", () => {
  const PHONE = { ...EMPTY_CANVAS_METRICS, viewWidth: 390, viewHeight: 844 };
  // Ten 1232 × 8000 pages in a row, then a far one no window reaches.
  const row = [
    ...Array.from({ length: 10 }, (_, index) => ({
      x: index * 1_300,
      y: 0,
      width: 1232,
      height: 8000,
    })),
    { x: 100_000, y: 0, width: 1232, height: 8000 },
  ];
  const visibleAt = (scale) =>
    visibleContent({ x: CANVAS_PAD, y: CANVAS_PAD }, scale, PHONE);
  const indices = (on) => on.flatMap((each, index) => (each ? [index] : []));

  for (const [label, scale, budget] of [
    [
      "below 50%",
      0.25,
      {
        budget: PLAN_TOUCH_LOW_ZOOM_BUDGET,
        maxHeight: PLAN_PAGE_TOUCH_MAX_HEIGHT,
        pixelRatio: 3,
        lowZoom: true,
      },
    ],
    [
      "at 50% and above",
      0.5,
      {
        budget: PLAN_TOUCH_LIVE_BUDGET,
        maxHeight: PLAN_PAGE_TOUCH_MAX_HEIGHT,
        pixelRatio: 3,
      },
    ],
  ])
    it(`${label}, the budget decides the live frames, the window's other pages are "Tap to load", and a page outside it is neither`, () => {
      const visible = visibleAt(scale);
      const frames = touchFrames(row, visible, budget);
      expect(frames.live).toEqual(liveFrames(row, visible, budget));
      expect(indices(frames.live).length).toBeGreaterThan(0);
      const near = mountWindow(row, visible);
      for (const index of row.keys())
        expect(frames.tapToLoad[index]).toBe(
          near[index] && !frames.live[index],
        );
      expect(indices(frames.tapToLoad).length).toBeGreaterThan(0);
      expect(frames.tapToLoad[10]).toBe(false);
      expect(frames.live[10]).toBe(false);
    });

  it("50% is not below 50%, however it was reached; 49.8% is", () => {
    expect(touchLowZoom(0.5)).toBe(false);
    expect(touchLowZoom(0.4999)).toBe(false);
    expect(touchLowZoom(0.498)).toBe(true);
    expect(touchLowZoom(0.25)).toBe(true);
  });
});

/** #23116: below 50% a live page keeps its place while it is in the keep
 *  area; a nearer page does not take its room. */
describe("framePriority below 50%", () => {
  // Three 100 × 100 pages in a row, all in view; the first is the page in
  // view (a tie goes to the first), the second is nearest the centre.
  const ROW = [0, 150, 300].map((x) => ({
    x,
    y: 0,
    width: 100,
    height: 100,
  }));
  const VIEW = { x: 0, y: 0, width: 400, height: 100 };
  const TWO = {
    budget: 2 * 100 * 100,
    maxHeight: 100,
    pixelRatio: 1,
    lowZoom: true,
  };

  it("with nothing live, the page in view then the nearest", () => {
    expect(framePriority(ROW, VIEW, { lowZoom: true })).toEqual([0, 1, 2]);
    expect(liveFrames(ROW, VIEW, TWO)).toEqual([true, true, false]);
  });

  it("a page live before ranks ahead of a nearer one, and keeps its frame", () => {
    const previous = [true, false, true];
    expect(framePriority(ROW, VIEW, { previous, lowZoom: true })).toEqual([
      0, 2, 1,
    ]);
    expect(liveFrames(ROW, VIEW, { ...TWO, previous })).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("negative: at 50% and up the nearest page wins, as #22966 had it", () => {
    const previous = [true, false, true];
    expect(
      framePriority(ROW, VIEW, { previous, lowZoom: false }).slice(0, 2),
    ).toEqual([0, 1]);
  });

  it("negative: a page live before but past the keep area is let go", () => {
    const far = { x: 5_000, y: 0, width: 100, height: 100 };
    const previous = [true, false, false, true];
    expect(
      framePriority([...ROW, far], VIEW, { previous, lowZoom: true }),
    ).toEqual([0, 1, 2]);
  });

  it("a tapped page in the keep area comes first", () => {
    expect(framePriority(ROW, VIEW, { pinned: 2, lowZoom: true })[0]).toBe(2);
  });
});

/** #23116: below 50% new frames start one at a time, once still. */
describe("gateFrames", () => {
  const ORDER = [1, 0, 2];
  const NONE = [false, false, false];

  it("starts the first wanted page in priority order, one only, once settled", () => {
    expect(
      gateFrames([true, true, true], ORDER, NONE, {
        loading: false,
        settled: true,
        pinned: -1,
      }),
    ).toEqual([false, true, false]);
  });

  it("keeps the wanted pages already mounted and starts the next", () => {
    expect(
      gateFrames([true, true, true], ORDER, [false, true, false], {
        loading: false,
        settled: true,
        pinned: -1,
      }),
    ).toEqual([true, true, false]);
  });

  it("negative: nothing starts while the canvas moves or a frame is loading", () => {
    for (const state of [
      { loading: false, settled: false },
      { loading: true, settled: true },
    ])
      expect(
        gateFrames([true, true, true], ORDER, [false, true, false], {
          ...state,
          pinned: -1,
        }),
      ).toEqual([false, true, false]);
  });

  it("a tapped page skips the stillness wait, not the frame loading", () => {
    const wanted = [true, true, true];
    const order = [2, 1, 0];
    expect(
      gateFrames(wanted, order, NONE, {
        loading: false,
        settled: false,
        pinned: 2,
      }),
    ).toEqual([false, false, true]);
    expect(
      gateFrames(wanted, order, [true, false, false], {
        loading: true,
        settled: false,
        pinned: 2,
      }),
    ).toEqual([true, false, false]);
  });

  it("unloads at once a mounted page no longer wanted, moving or loading", () => {
    expect(
      gateFrames([false, true, false], ORDER, [true, true, true], {
        loading: true,
        settled: false,
        pinned: -1,
      }),
    ).toEqual([false, true, false]);
  });
});

/** #30019: a label in a tight grid fits the room above its page. */
describe("labelRooms and labelFit", () => {
  it("the room above each page is to the nearest box above that its width meets", () => {
    const boxes = [
      { x: 0, y: 0, width: 390, height: 844 },
      { x: 460, y: 0, width: 390, height: 844 },
      { x: 0, y: 960, width: 390, height: 844 },
      { x: 200, y: 1900, width: 390, height: 844 },
      { x: 2000, y: 960, width: 390, height: 844 },
    ];
    expect(labelRooms(boxes)).toEqual([Infinity, Infinity, 116, 96, Infinity]);
  });

  it("a page beside another, or overlapping it, takes no room from it", () => {
    expect(
      labelRooms([
        { x: 0, y: 0, width: 100, height: 100 },
        { x: 100, y: 50, width: 100, height: 100 },
        { x: 0, y: 50, width: 50, height: 50 },
      ]),
    ).toEqual([Infinity, Infinity, Infinity]);
  });

  it("whole with room for all of it; compact, and no taller than the room a ring above leaves, without", () => {
    expect(labelFit(Infinity, 0.25)).toEqual({
      compact: false,
      maxHeight: null,
    });
    expect(labelFit(116, 1)).toEqual({ compact: false, maxHeight: null });
    expect(labelFit(PLAN_LABEL_FULL_ROOM, 1).compact).toBe(false);
    // 116 content px at 25% is 29 screen px: the label is compact, and its
    // own lift and a ring above (3 px each) keep 23 px for it.
    expect(labelFit(116, 0.25)).toEqual({
      compact: true,
      maxHeight: 29 - PLAN_LABEL_RING_OUT * 2,
    });
    // Never under its line.
    expect(labelFit(10, 0.25)).toEqual({
      compact: true,
      maxHeight: PLAN_LABEL_LINE,
    });
  });
});

/** #30590: a page's side toolbar beside its box, or in its corner. */
describe("toolbarRooms and toolbarPlacement", () => {
  // A row at CANVAS_GAP (48 content px) apart: a desktop page, two phone
  // pages and another desktop page, and a page alone in the next row.
  const row = [
    { x: 0, y: 0, width: 1280, height: 800 },
    { x: 1328, y: 0, width: 390, height: 844 },
    { x: 1766, y: 0, width: 390, height: 844 },
    { x: 2204, y: 0, width: 1280, height: 800 },
    { x: 0, y: 1000, width: 1280, height: 800 },
  ];
  const span = (scale) => row.map(() => toolbarHeight(3, false) / scale);
  /** A toolbar's screen box, as `PageToolbar` draws it, in content px. */
  const drawnBox = (box, place, scale) => {
    const width = toolbarWidth(false) / scale;
    const height = toolbarHeight(3, false) / scale;
    const gap = PLAN_TOOLBAR_GAP / scale;
    return place === "outside"
      ? { x: box.x + box.width + gap, y: box.y, width, height }
      : { x: box.x + box.width - gap - width, y: box.y + gap, width, height };
  };
  const meets = (a, b) =>
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

  it("the room to each page's right is to the nearest page in its toolbar's band; Infinity for the row's last", () => {
    expect(toolbarRooms(row, span(1))).toEqual([
      48,
      48,
      48,
      Infinity,
      Infinity,
    ]);
  });

  it("a page above or below the band, or left of the box, takes no room; one reaching back over the edge leaves none", () => {
    const boxes = [
      { x: 0, y: 200, width: 100, height: 100 },
      // Right of it, but wholly above the band (a 50 px span).
      { x: 150, y: 0, width: 100, height: 100 },
      // Right of it, below the band.
      { x: 150, y: 300, width: 100, height: 100 },
      // Left of it.
      { x: -200, y: 200, width: 100, height: 100 },
    ];
    expect(toolbarRooms(boxes, [50, 50, 50, 50])[0]).toBe(Infinity);
    // Its label above it counts: a page whose label reaches into the band.
    expect(toolbarRooms(boxes, [50, 50, 50, 50], 60)[0]).toBe(50);
    // A wide page whose box reaches back over the page's right edge.
    expect(
      toolbarRooms(
        [
          { x: 0, y: 0, width: 100, height: 40 },
          { x: 50, y: 30, width: 300, height: 100 },
        ],
        [50, 50],
      )[0],
    ).toBe(0);
  });

  it("negative: at 25% (12 screen px gaps) every toolbar with a close right neighbour goes in its corner and none meets another page; the row's last stays outside", () => {
    const scale = 0.25;
    const rooms = toolbarRooms(row, span(scale));
    const places = row.map((box, index) =>
      toolbarPlacement({
        room: rooms[index],
        scale,
        width: toolbarWidth(false),
        height: toolbarHeight(3, false),
        boxHeight: box.height,
      }),
    );
    expect(places).toEqual([
      "inside",
      "inside",
      "inside",
      "outside",
      "outside",
    ]);
    row.forEach((box, index) => {
      const bar = drawnBox(box, places[index], scale);
      row.forEach((other, at) => {
        if (at !== index) expect(meets(bar, other)).toBe(false);
      });
    });
  });

  it("outside at 100%, where the gap holds it; inside where the canvas's visible edge would cut it", () => {
    const at = (edge) =>
      toolbarPlacement({
        room: 48,
        edge,
        scale: 1,
        width: toolbarWidth(false),
        height: toolbarHeight(3, false),
        boxHeight: 800,
      });
    expect(at(Infinity)).toBe("outside");
    expect(at(toolbarWidth(false) + PLAN_TOOLBAR_GAP)).toBe("outside");
    expect(at(20)).toBe("inside");
  });

  it("negative: a box shorter than the toolbar and its inset folds it to one ⋯ button", () => {
    const place = (boxHeight, coarse = false) =>
      toolbarPlacement({
        room: 0,
        scale: 0.25,
        width: toolbarWidth(coarse),
        height: toolbarHeight(3, coarse),
        boxHeight,
      });
    // 3 buttons: 96 screen px, and 6 px inset above and below.
    expect(toolbarHeight(3, false)).toBe(96);
    expect(place(4 * 108)).toBe("inside");
    expect(place(4 * 107)).toBe("collapsed");
    // A finger's buttons are taller: the same box folds.
    expect(toolbarHeight(3, true)).toBe(144);
    expect(place(4 * 108, true)).toBe("collapsed");
  });

  it("button and toolbar sizes: 28 px buttons with a pointer, 44 px on touch", () => {
    expect(toolbarWidth(false)).toBe(36);
    expect(toolbarWidth(true)).toBe(52);
  });
});
