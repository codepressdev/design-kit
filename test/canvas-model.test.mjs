import { describe, expect, it } from "./helpers/expect.mjs";
import { loadCanvas } from "./helpers/canvas.mjs";

const {
  CANVAS_GAP,
  CANVAS_MIN_SCALE,
  CANVAS_PAD,
  CANVAS_PAGE_CLEARANCE,
  CANVAS_PLACEMENT_MAX,
  CANVAS_TOOLBAR_GUTTER,
  EMPTY_CANVAS_METRICS,
  PLAN_TOUCH_LIVE_BUDGET,
  PLAN_TOUCH_LOW_ZOOM_BELOW,
  PLAN_TOUCH_LOW_ZOOM_BUDGET,
  PLAN_TOUCH_LOW_ZOOM_SHARES,
  PLAN_TOUCH_MIN_CLIP_HEIGHT,
  fitScale,
  fitView,
  focusView,
  framePriority,
  gateFrames,
  layoutPages,
  liveFrames,
  mountWindow,
  movePage,
  pageBaseWidth,
  pageInView,
  pinchTo,
  rasterCost,
  resolveView,
  scrollForView,
  scrollLayout,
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
  PLAN_TOOLBAR_BUTTON,
  PLAN_TOOLBAR_BUTTON_COARSE,
  PLAN_TOOLBAR_GAP,
  toolbarHeight,
  toolbarPlacement,
  toolbarRightReserve,
  toolbarRooms,
  toolbarScale,
  toolbarWidth,
  CANVAS_LABEL,
  SCRATCHPAD_HEADER,
  SCRATCHPAD_HEAD_BAND,
  layoutCanvasAreas,
  scratchpadHeaderTop,
  scratchpadBelowView,
  scratchpadFoldView,
  scratchpadRevealView,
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

/** #30590, #30718: toolbar spacing, zoom-proportional sizing, and zero-overlap placement. */
describe("toolbar layout spacing, zoom scaling, and placement", () => {
  const GUTTER = CANVAS_GAP + CANVAS_TOOLBAR_GUTTER;

  it("layoutPages reserves CANVAS_GAP + CANVAS_TOOLBAR_GUTTER between auto-placed pages with toolbars, while preserving CANVAS_GAP = 48 without toolbars", () => {
    expect(CANVAS_GAP).toBe(48);
    expect(CANVAS_TOOLBAR_GUTTER).toBe(96);
    expect(GUTTER).toBe(144);

    // Negative: without hasToolbar (absent or false), exact legacy 48 px spacing is kept.
    const plain = layoutPages([
      { width: 1280, height: 800 },
      { width: 390, height: 844, hasToolbar: false },
      { width: 390, height: 844 },
    ]);
    expect(plain.positions).toEqual([
      { x: 0, y: 0 },
      { x: 1280 + 48, y: 0 },
      { x: 1280 + 48 + 390 + 48, y: 0 },
    ]);

    // With hasToolbar: true, horizontal clearance is CANVAS_GAP + CANVAS_TOOLBAR_GUTTER (144 px).
    const withBars = layoutPages([
      { width: 1280, height: 800, hasToolbar: true },
      { width: 390, height: 844, hasToolbar: true },
      { width: 390, height: 844, hasToolbar: true },
    ]);
    expect(withBars.positions).toEqual([
      { x: 0, y: 0 },
      { x: 1280 + GUTTER, y: 0 },
      { x: 1280 + GUTTER + 390 + GUTTER, y: 0 },
    ]);
  });

  it("layoutPages shifts tight explicitly placed rows right in-row (never dropping to a new row) for saved legacy layouts", () => {
    // Reproduces the 5-page mixed layout (Plan + 2 desktop on row 1, 2 phone on row 2)
    // saved with tight 80 px or 48 px horizontal gaps.
    const fivePage = layoutPages([
      { width: 1280, height: 800, placement: { x: 0, y: 0 }, hasToolbar: true },
      {
        width: 1280,
        height: 800,
        placement: { x: 1328, y: 0 },
        hasToolbar: true,
      },
      {
        width: 1280,
        height: 800,
        placement: { x: 2656, y: 0 },
        hasToolbar: true,
      },
      {
        width: 390,
        height: 844,
        placement: { x: 0, y: 960 },
        hasToolbar: true,
      },
      {
        width: 390,
        height: 844,
        placement: { x: 470, y: 960 },
        hasToolbar: true,
      },
    ]);
    // Row 1 stays on y = 0 with 144 px clearance between each pair.
    expect(fivePage.positions[0]).toEqual({ x: 0, y: 0 });
    expect(fivePage.positions[1]).toEqual({ x: 1280 + GUTTER, y: 0 });
    expect(fivePage.positions[2]).toEqual({ x: 2 * (1280 + GUTTER), y: 0 });
    // Row 2 stays on y = 960 with 144 px clearance between the two phone cards.
    expect(fivePage.positions[3]).toEqual({ x: 0, y: 960 });
    expect(fivePage.positions[4]).toEqual({ x: 390 + GUTTER, y: 960 });

    // Negative: truly overlapping explicit placement (at.x < earlier right) still drops below.
    const overlapDrop = layoutPages([
      { width: 400, height: 300, placement: { x: 0, y: 0 }, hasToolbar: true },
      {
        width: 400,
        height: 300,
        placement: { x: 200, y: 0 },
        hasToolbar: true,
      },
    ]);
    expect(overlapDrop.positions[1]).toEqual({
      x: 200,
      y: 300 + CANVAS_PAGE_CLEARANCE,
    });
  });

  it("movePage respects horizontal toolbar clearance and preserves round-trip placement", () => {
    const pages = [
      { width: 400, height: 300, placement: { x: 0, y: 0 }, hasToolbar: true },
      {
        width: 400,
        height: 300,
        placement: { x: 800, y: 0 },
        hasToolbar: true,
      },
    ];
    const laid = layoutPages(pages);
    // Dropping page 0 only 80 px to the left of page 1 (x = 320, right = 720, gap = 80 < 144)
    // settles below page 1 so page 0's toolbar never crowds page 1.
    const tight = movePage(pages, laid, 0, { x: 320, y: 0 });
    expect(tight?.placement).toEqual({
      x: 320,
      y: 300 + CANVAS_PAGE_CLEARANCE,
    });
    // Dropping page 0 with full 144 px clearance (x = 256, right = 656, gap = 144) lands in-row.
    const clear = movePage(pages, laid, 0, { x: 256, y: 0 });
    expect(clear?.placement).toEqual({ x: 256, y: 0 });
    // Re-laying out after the move keeps page 1 in place.
    const after = layoutPages([
      { ...pages[0], placement: clear.placement },
      pages[1],
    ]);
    expect(after.positions[1].x - after.positions[0].x).toBe(800 - 256);
    expect(after.positions[1].y).toBe(0);
  });

  it("button, toolbar, and zoom-proportional scale sizing", () => {
    expect(PLAN_TOOLBAR_BUTTON).toBe(24);
    expect(PLAN_TOOLBAR_BUTTON_COARSE).toBe(44);

    // Desktop at 100%: 30 × 78 px for 3 buttons (down from 36 × 96).
    expect(toolbarScale(1, false)).toBe(1);
    expect(toolbarScale(0.77, false)).toBe(1);
    expect(toolbarWidth(false, 1)).toBe(30);
    expect(toolbarHeight(3, false, 1)).toBe(78);

    // Desktop at 50%: ~0.825 scale → ~24.75 × 64.35 px.
    expect(toolbarScale(0.5, false)).toBeCloseTo(0.825, 4);
    expect(toolbarWidth(false, 0.5)).toBeCloseTo(24.75, 2);
    expect(toolbarHeight(3, false, 0.5)).toBeCloseTo(64.35, 2);

    // Desktop at 25%: ~0.6625 scale → ~19.88 × 51.68 px (buttons ~15.9 px).
    expect(toolbarScale(0.25, false)).toBeCloseTo(0.6625, 4);
    expect(toolbarWidth(false, 0.25)).toBeCloseTo(19.875, 3);
    expect(toolbarHeight(3, false, 0.25)).toBeCloseTo(51.675, 3);
    expect(PLAN_TOOLBAR_BUTTON * toolbarScale(0.25, false)).toBeCloseTo(
      15.9,
      2,
    );

    // Touch keeps full 44 px targets (50 × 138 px) at >= 50%, compact outside ⋯ at < 50%.
    expect(toolbarScale(1, true)).toBe(1);
    expect(toolbarScale(0.5, true)).toBe(1);
    expect(toolbarWidth(true, 1)).toBe(50);
    expect(toolbarHeight(3, true, 1)).toBe(138);
    expect(toolbarScale(0.25, true)).toBeCloseTo(0.44, 4);
    expect(toolbarWidth(true, 0.25)).toBeCloseTo(22, 2);
  });

  // A 5-page row laid out with hasToolbar: true (144 content px gaps).
  const rowLayout = layoutPages([
    { width: 1280, height: 800, hasToolbar: true },
    { width: 390, height: 844, hasToolbar: true },
    { width: 390, height: 844, hasToolbar: true },
    { width: 1280, height: 800, hasToolbar: true },
    {
      width: 1280,
      height: 800,
      placement: { x: 0, y: 1000 },
      hasToolbar: true,
    },
  ]);
  const row = [
    { ...rowLayout.positions[0], width: 1280, height: 800 },
    { ...rowLayout.positions[1], width: 390, height: 844 },
    { ...rowLayout.positions[2], width: 390, height: 844 },
    { ...rowLayout.positions[3], width: 1280, height: 800 },
    { ...rowLayout.positions[4], width: 1280, height: 800 },
  ];
  const span = (scale, coarse = false) =>
    row.map(
      () =>
        (coarse && touchLowZoom(scale)
          ? toolbarWidth(true, scale)
          : toolbarHeight(3, coarse, scale)) / scale,
    );
  /** An outside toolbar's screen box, as `PageToolbar` draws it, in content px. */
  const drawnOutsideBox = (box, scale, coarse = false) => {
    const width = toolbarWidth(coarse, scale) / scale;
    const height =
      (coarse && touchLowZoom(scale)
        ? toolbarWidth(true, scale)
        : toolbarHeight(3, coarse, scale)) / scale;
    const gap = PLAN_TOOLBAR_GAP / scale;
    return { x: box.x + box.width + gap, y: box.y, width, height };
  };
  const meets = (a, b) =>
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

  it("toolbarRooms measures room to the nearest page in the toolbar's band; Infinity for the row's last", () => {
    expect(toolbarRooms(row, span(1))).toEqual([
      GUTTER,
      GUTTER,
      GUTTER,
      Infinity,
      Infinity,
    ]);
  });

  it("a page above or below the band, or left of the box, takes no room; one reaching back over the edge leaves none", () => {
    const boxes = [
      { x: 0, y: 200, width: 100, height: 100 },
      { x: 150, y: 0, width: 100, height: 100 },
      { x: 150, y: 300, width: 100, height: 100 },
      { x: -200, y: 200, width: 100, height: 100 },
    ];
    expect(toolbarRooms(boxes, [50, 50, 50, 50])[0]).toBe(Infinity);
    expect(toolbarRooms(boxes, [50, 50, 50, 50], 60)[0]).toBe(50);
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

  it("with reserved toolbar gutters, every desktop toolbar sits cleanly outside at 25%, 50%, and 100% with zero overlap against own or neighbour pages", () => {
    for (const scale of [0.25, 0.5, 1]) {
      const rooms = toolbarRooms(row, span(scale));
      const places = row.map((box, index) =>
        toolbarPlacement({
          room: rooms[index],
          scale,
          width: toolbarWidth(false, scale),
          height: toolbarHeight(3, false, scale),
          boxHeight: box.height,
        }),
      );
      expect(places).toEqual([
        "outside",
        "outside",
        "outside",
        "outside",
        "outside",
      ]);
      row.forEach((box, index) => {
        const bar = drawnOutsideBox(box, scale, false);
        row.forEach((other) => {
          expect(meets(bar, other)).toBe(false);
        });
      });
    }
  });

  it("toolbarPlacement requires two-sided clearance between pages and never returns 'inside'", () => {
    const width = toolbarWidth(false, 1); // 30 px
    // Single-sided room (36 px = width + 1 gap) touches neighbour → outside-hover!
    expect(
      toolbarPlacement({
        room: width + PLAN_TOOLBAR_GAP,
        scale: 1,
        width,
        height: toolbarHeight(3, false, 1),
        boxHeight: 800,
      }),
    ).toBe("outside-hover");
    // Two-sided room (42 px = width + 2 gaps) fits cleanly → outside!
    expect(
      toolbarPlacement({
        room: width + PLAN_TOOLBAR_GAP * 2,
        scale: 1,
        width,
        height: toolbarHeight(3, false, 1),
        boxHeight: 800,
      }),
    ).toBe("outside");
    // Tight edge (canvas visible right edge cuts it) → outside-hover, never inside.
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: width + PLAN_TOOLBAR_GAP - 1,
        scale: 1,
        width,
        height: toolbarHeight(3, false, 1),
        boxHeight: 800,
      }),
    ).toBe("outside-hover");
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: width + PLAN_TOOLBAR_GAP,
        scale: 1,
        width,
        height: toolbarHeight(3, false, 1),
        boxHeight: 800,
      }),
    ).toBe("outside");
    // Even a very short box at 25% with zero room uses outside-hover (never inside).
    expect(
      toolbarPlacement({
        room: 0,
        scale: 0.25,
        width: toolbarWidth(false, 0.25),
        height: toolbarHeight(3, false, 0.25),
        boxHeight: 40,
      }),
    ).toBe("outside-hover");
  });

  it("touch folds to a single compact outside ⋯ button below 50%, full 44 px outside at >= 50%, and outside-hover if tight", () => {
    // At 25% with 144 px gutter (36 screen px), compact 22 px ⋯ fits with 6 px on both sides (34 <= 36).
    expect(
      toolbarPlacement({
        room: GUTTER,
        edge: 64,
        scale: 0.25,
        width: toolbarWidth(true, 0.25),
        coarse: true,
      }),
    ).toBe("collapsed-outside");
    // At 50% with 144 px gutter (72 screen px), full 50 px touch toolbar fits with 6 px on both sides (62 <= 72).
    expect(
      toolbarPlacement({
        room: GUTTER,
        edge: 64,
        scale: 0.5,
        width: toolbarWidth(true, 0.5),
        coarse: true,
      }),
    ).toBe("outside");
    // At 25% if a neighbour is too close (only 48 content px = 12 screen px), falls back to outside-hover.
    expect(
      toolbarPlacement({
        room: 48,
        edge: 64,
        scale: 0.25,
        width: toolbarWidth(true, 0.25),
        coarse: true,
      }),
    ).toBe("outside-hover");
  });

  it("Fit and focusView reserve right room via insetRight so the rightmost or focused page keeps its toolbar outside", () => {
    const reserve = toolbarRightReserve(false);
    const metrics = {
      ...EMPTY_CANVAS_METRICS,
      viewWidth: 1280,
      viewHeight: 800,
      contentWidth: rowLayout.width,
      contentHeight: rowLayout.height,
      insetRight: reserve,
    };
    // At Fit on a 3-card wide desktop row (~4128 px), rightmost page still leaves >= needAtEdge.
    const fitted = resolveView(
      { fit: true, scale: 1, x: CANVAS_PAD, y: 48 },
      metrics,
    );
    const threeWide = layoutPages([
      { width: 1280, height: 800, hasToolbar: true },
      { width: 1280, height: 800, hasToolbar: true },
      { width: 1280, height: 800, hasToolbar: true },
    ]);
    const threeMetrics = {
      ...metrics,
      contentWidth: threeWide.width,
      contentHeight: threeWide.height,
    };
    const threeFit = resolveView(
      { fit: true, scale: 1, x: CANVAS_PAD, y: 48 },
      threeMetrics,
    );
    const lastBox = { ...threeWide.positions[2], width: 1280, height: 800 };
    const fitEdge =
      threeMetrics.viewWidth -
      (threeFit.x + (lastBox.x + lastBox.width) * threeFit.scale);
    expect(fitEdge).toBeGreaterThanOrEqual(
      toolbarWidth(false, threeFit.scale) + PLAN_TOOLBAR_GAP,
    );
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: fitEdge,
        scale: threeFit.scale,
        width: toolbarWidth(false, threeFit.scale),
      }),
    ).toBe("outside");

    // Clicking the rightmost page's title (focusView) also keeps its toolbar outside.
    const focused = focusView(lastBox, threeMetrics);
    const focusEdge =
      threeMetrics.viewWidth -
      (focused.x + (lastBox.x + lastBox.width) * focused.scale);
    expect(focusEdge).toBeGreaterThanOrEqual(
      toolbarWidth(false, focused.scale) + PLAN_TOOLBAR_GAP,
    );
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: focusEdge,
        scale: focused.scale,
        width: toolbarWidth(false, focused.scale),
      }),
    ).toBe("outside");
    expect(fitScale(threeMetrics)).toBe(threeFit.scale);
    expect(fitted.scale).toBeGreaterThanOrEqual(CANVAS_MIN_SCALE);
  });

  it("narrow phone keeps single-column Fit at 100% while scrollable touch views and rightmost focus reserve full right room", () => {
    const reserve = toolbarRightReserve(true);
    // Single-column viewport-less phone page stays 342 px at 100% Fit (never squeezed to 94%).
    const singleMetrics = {
      ...EMPTY_CANVAS_METRICS,
      viewWidth: 390,
      viewHeight: 844,
      contentWidth: 342,
      contentHeight: 2400,
      insetRight: reserve,
    };
    expect(pageBaseWidth(singleMetrics)).toBe(342);
    expect(fitScale(singleMetrics)).toBe(1);

    // 2-column 390×844 phone grid: focusing the rightmost column scrolls all
    // the way past its 50 px touch toolbar with zero right clipping.
    const twoPhone = layoutPages([
      { width: 390, height: 844, hasToolbar: true },
      { width: 390, height: 844, hasToolbar: true },
    ]);
    const phoneMetrics = {
      ...EMPTY_CANVAS_METRICS,
      viewWidth: 390,
      viewHeight: 844,
      contentWidth: twoPhone.width,
      contentHeight: twoPhone.height,
      insetRight: reserve,
    };
    const rightmost = { ...twoPhone.positions[1], width: 390, height: 844 };
    const focused = focusView(rightmost, phoneMetrics, true);
    const extents = scrollLayout(phoneMetrics, focused.scale);
    const scrolled = scrollForView(focused, phoneMetrics);
    const rightmostRight =
      extents.left -
      scrolled.left +
      (rightmost.x + rightmost.width) * focused.scale;
    const focusEdge = phoneMetrics.viewWidth - rightmostRight;
    expect(focusEdge).toBeGreaterThanOrEqual(
      toolbarWidth(true, focused.scale) + PLAN_TOOLBAR_GAP,
    );
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: focusEdge,
        scale: focused.scale,
        width: toolbarWidth(true, focused.scale),
        coarse: true,
      }),
    ).toBe("outside");

    // Scrolling all the way right at 50% zoom also exposes the rightmost 50 px touch toolbar cleanly.
    const halfExtents = scrollLayout(phoneMetrics, 0.5);
    const maxScrollLeft = Math.max(
      0,
      halfExtents.width - phoneMetrics.viewWidth,
    );
    const halfRight =
      halfExtents.left - maxScrollLeft + (rightmost.x + rightmost.width) * 0.5;
    const halfEdge = phoneMetrics.viewWidth - halfRight;
    expect(halfEdge).toBeGreaterThanOrEqual(
      toolbarWidth(true, 0.5) + PLAN_TOOLBAR_GAP,
    );
    expect(
      toolbarPlacement({
        room: Infinity,
        edge: halfEdge,
        scale: 0.5,
        width: toolbarWidth(true, 0.5),
        coarse: true,
      }),
    ).toBe("outside");
  });
});

/** #31179: the Scratchpad's drafts as their own band below the Final pages. */
describe("layoutCanvasAreas", () => {
  const box = (width, height, placement = null, hasToolbar = false) => ({
    width,
    height,
    placement,
    hasToolbar,
  });
  const drafts = [box(1280, 900), box(1280, 700)];

  it("with no drafts is exactly layoutPages, with no area", () => {
    const final = [box(1280, 800, null, true), box(390, 844, null, true)];
    const laid = layoutCanvasAreas(final, [], false);
    expect(laid).toEqual({ ...layoutPages(final), scratchpad: null });
    expect(layoutCanvasAreas(final, [], true)).toEqual(laid);
  });

  // The Final pages, then whether the area's drafts and header keep clear.
  it.each([
    ["one desktop page", [box(1280, 800, null, true)]],
    [
      "a tall phone-viewport page beside a short one",
      [box(1280, 600, null, true), box(390, 2400, null, true)],
    ],
    [
      "a page the person dragged far down",
      [box(1280, 800, null, true), box(960, 700, { x: 200, y: 3_000 }, true)],
    ],
    [
      "a page dragged left and up of the first",
      [
        box(1280, 800, { x: 900, y: 600 }, true),
        box(800, 500, { x: 0, y: 0 }, true),
      ],
    ],
  ])("starts below the lowest Final page plus clearance: %s", (_, final) => {
    const alone = layoutPages(final);
    const laid = layoutCanvasAreas(final, drafts, true);
    // The Final pages keep their positions and the content's origin.
    expect(laid.positions.slice(0, final.length)).toEqual(alone.positions);
    expect(laid.origin).toEqual(alone.origin);
    const lowest = Math.max(
      ...alone.positions.map((at, i) => at.y + final[i].height),
    );
    const band = laid.scratchpad;
    expect(band.top).toBe(lowest + CANVAS_GAP);
    for (const at of laid.positions.slice(final.length))
      expect(at.y).toBeGreaterThanOrEqual(lowest + CANVAS_PAGE_CLEARANCE);
    // At every zoom the header (and the drafts' labels under it) stay below
    // every Final frame, so no title row or side toolbar beside one is met.
    for (const scale of [CANVAS_MIN_SCALE, 0.33, 0.5, 1, 2]) {
      const header = scratchpadHeaderTop(band, scale);
      expect(header).toBeGreaterThanOrEqual(lowest + CANVAS_GAP);
      expect(
        header + (SCRATCHPAD_HEADER + CANVAS_LABEL) / scale,
      ).toBeLessThanOrEqual(band.draftsTop + 0.001);
    }
    expect(laid.height).toBe(band.draftsTop + 900);
    expect(laid.width).toBe(Math.max(alone.width, 1280 + CANVAS_GAP + 1280));
  });

  it("with no Final pages starts the band at the top", () => {
    const laid = layoutCanvasAreas([], drafts, true);
    // Only the header's room is the content's; the drafts' labels sit in the
    // canvas's own top room, as a lone page's label does.
    const draftsTop = SCRATCHPAD_HEADER / CANVAS_MIN_SCALE;
    expect(laid.scratchpad).toEqual({
      top: draftsTop - SCRATCHPAD_HEAD_BAND,
      draftsTop,
      width: 1280 + CANVAS_GAP + 1280,
      draftsHeight: 900,
      open: true,
      count: 2,
    });
    expect(laid.positions).toEqual([
      { x: 0, y: draftsTop },
      { x: 1280 + CANVAS_GAP, y: draftsTop },
    ]);
    expect(laid.height).toBe(draftsTop + 900);
    // At every zoom, the header at the content's top-most pan stays inside
    // the canvas's top room (CANVAS_PAD + CANVAS_LABEL above the origin),
    // at the canvas's padding at 25% and just above the labels zoomed in.
    for (const scale of [CANVAS_MIN_SCALE, 0.47, 1, 2]) {
      const header = scratchpadHeaderTop(laid.scratchpad, scale) * scale;
      expect(header).toBeGreaterThanOrEqual(-CANVAS_LABEL - 0.001);
      expect(header + SCRATCHPAD_HEADER + CANVAS_LABEL).toBeCloseTo(
        draftsTop * scale,
        6,
      );
    }
  });

  it("folded, is one header line under the Final pages, as wide as they are", () => {
    const final = [box(1280, 800, null, true)];
    const laid = layoutCanvasAreas(final, drafts, false);
    expect(laid.positions).toEqual(layoutPages(final).positions);
    expect(laid.width).toBe(1280);
    expect(laid.height).toBe(
      800 + CANVAS_GAP + SCRATCHPAD_HEADER / CANVAS_MIN_SCALE,
    );
    expect(laid.scratchpad.open).toBe(false);
    expect(laid.scratchpad.count).toBe(2);
    expect(scratchpadHeaderTop(laid.scratchpad, 1)).toBe(800 + CANVAS_GAP);
  });
});

/** #31179: unfolding the Scratchpad brings it into view. */
describe("scratchpadRevealView", () => {
  const metrics = (viewHeight, contentHeight) => ({
    ...EMPTY_CANVAS_METRICS,
    viewWidth: 1000,
    viewHeight,
    contentWidth: 2608,
    contentHeight,
  });
  // Final pages taller than the view, so the pan has room to reach the band.
  const final = [{ width: 1280, height: 4_000 }];
  const drafts = [
    { width: 1280, height: 900 },
    { width: 1280, height: 700 },
  ];
  const laid = layoutCanvasAreas(final, drafts, true);
  const band = laid.scratchpad;

  it("keeps the zoom when the drafts fit, and puts the header at the room's top", () => {
    const at = metrics(800, laid.height);
    const view = { fit: false, scale: 0.33, x: 40, y: 72 };
    const shown = scratchpadRevealView(view, at, band);
    expect(shown.scale).toBe(0.33);
    expect(shown.x).toBe(40);
    // The header and every draft are in view (the band ends the content, so
    // the pan stops with its foot at the view's end).
    expect(
      shown.y + scratchpadHeaderTop(band, 0.33) * 0.33,
    ).toBeGreaterThanOrEqual(CANVAS_PAD);
    expect(shown.y + (band.draftsTop + 900) * 0.33).toBeLessThanOrEqual(800);
    // Before, the band was far below the view.
    expect(view.y + band.draftsTop * 0.33).toBeGreaterThan(800);
  });

  it("zooms out to fit the drafts when they do not fit, never under 25%", () => {
    const at = metrics(800, laid.height);
    const shown = scratchpadRevealView(
      { fit: false, scale: 1, x: 24, y: 48 },
      at,
      band,
    );
    expect(shown.scale).toBeLessThan(1);
    expect(shown.scale).toBeGreaterThanOrEqual(CANVAS_MIN_SCALE);
    expect(900 * shown.scale).toBeLessThanOrEqual(800);
    const short = scratchpadRevealView(
      { fit: false, scale: 1, x: 24, y: 48 },
      metrics(200, laid.height),
      band,
    );
    expect(short.scale).toBe(CANVAS_MIN_SCALE);
    // Its top shows: the drafts start under the header and their labels.
    expect(short.y + band.draftsTop * CANVAS_MIN_SCALE).toBeCloseTo(
      CANVAS_PAD + CANVAS_LABEL + SCRATCHPAD_HEADER,
      6,
    );
  });
});

/** #31179: a folded Scratchpad out of sight below the view is announced. */
describe("scratchpadBelowView", () => {
  const drafts = [{ width: 1280, height: 900 }];
  const folded = layoutCanvasAreas(
    [{ width: 1280, height: 800 }],
    drafts,
    false,
  ).scratchpad;
  // The canvas the review saw: 738 px tall, its composer covering none.
  const at = { viewHeight: 738, insetBottom: 0 };
  // The header's foot on screen at a view's scale and pan.
  const foot = (view) => view.y + folded.top * view.scale + SCRATCHPAD_HEADER;

  it.each([
    // The default fit of one 1280 × 800 Final page in a 1280 px canvas.
    ["below at the default fit", { scale: 0.96, y: 48 }, at, true],
    ["in view zoomed out", { scale: 0.5, y: 48 }, at, false],
    // The composer covers the line: it is not in sight.
    [
      "under the composer's cover",
      { scale: 0.75, y: 48 },
      { viewHeight: 738, insetBottom: 120 },
      true,
    ],
    ["panned past it, above the view", { scale: 0.96, y: -2_000 }, at, false],
  ])("%s", (_name, view, metrics, below) => {
    expect(scratchpadBelowView(folded, view, metrics)).toBe(below);
    expect(foot(view) > metrics.viewHeight - metrics.insetBottom).toBe(below);
  });

  it("is never below when open, absent, or before the canvas is measured", () => {
    const open = layoutCanvasAreas(
      [{ width: 1280, height: 800 }],
      drafts,
      true,
    ).scratchpad;
    const far = { scale: 1, y: 48 };
    expect(scratchpadBelowView(open, far, at)).toBe(false);
    expect(scratchpadBelowView(null, far, at)).toBe(false);
    expect(
      scratchpadBelowView(folded, far, { viewHeight: 0, insetBottom: 0 }),
    ).toBe(false);
  });
});

/** #31179: folding the Scratchpad after its reveal keeps its line in view. */
describe("scratchpadFoldView", () => {
  // QA's R8: one 1280 × 800 Final page, two drafts, a 738 px canvas.
  const final = [{ width: 1280, height: 800 }];
  const drafts = [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ];
  const open = layoutCanvasAreas(final, drafts, true);
  const folded = layoutCanvasAreas(final, drafts, false);
  const metrics = (laid) => ({
    ...EMPTY_CANVAS_METRICS,
    viewWidth: 1280,
    viewHeight: 738,
    contentWidth: laid.width,
    contentHeight: laid.height,
  });
  const revealed = scratchpadRevealView(
    { fit: false, scale: 0.96, x: 24, y: 72 },
    metrics(open),
    open.scratchpad,
  );
  const openTop = scratchpadHeaderTop(open.scratchpad, revealed.scale);
  const onScreen = (view, laid) =>
    view.y + scratchpadHeaderTop(laid.scratchpad, view.scale) * view.scale;

  it("keeps the zoom and both the line and the Final page in view", () => {
    const shown = scratchpadFoldView(
      revealed,
      metrics(folded),
      openTop,
      folded.scratchpad,
    );
    expect(shown.scale).toBe(revealed.scale);
    // Where it was (the room's top) is past the folded content's end, so the
    // pages' room holds the content's foot at the canvas's end instead.
    expect(onScreen(shown, folded)).toBeGreaterThanOrEqual(CANVAS_PAD);
    // The Final page above it shows too: the canvas is never empty.
    expect(shown.y + 800 * shown.scale).toBeGreaterThan(CANVAS_PAD);
    expect(
      scratchpadBelowView(folded.scratchpad, shown, {
        viewHeight: 738,
        insetBottom: 0,
      }),
    ).toBe(false);
  });

  it("is needed: the revealed view, kept, shows neither", () => {
    expect(onScreen(revealed, folded)).toBeLessThan(0);
    expect(revealed.y + 800 * revealed.scale).toBeLessThan(0);
  });

  it("keeps the header in place when that is within the room", () => {
    // Folded from a view that shows the Final page and the band's top.
    const view = { fit: false, scale: 0.3, x: 24, y: 72 };
    const top = scratchpadHeaderTop(open.scratchpad, 0.3);
    const shown = scratchpadFoldView(
      view,
      metrics(folded),
      top,
      folded.scratchpad,
    );
    expect(onScreen(shown, folded)).toBeCloseTo(onScreen(view, open), 6);
  });
});
