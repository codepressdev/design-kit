/**
 * Where the Static Twin browser tests draw: one browser an engine for a whole
 * test file, its pages used again, and waits that end in the frame something
 * happens in.
 *
 * Three things made these tests slow, none of them the canvas:
 *
 * - A browser and a page for each test: a WebKit page alone takes half a
 *   second. `stage` keeps both. Each test still loads the canvas anew, so
 *   nothing of the test before is in it, and a page whose test failed is
 *   thrown away.
 * - Playwright's `waitForSelector` looks again after 20, 50, 100, 100 and then
 *   every 500 ms, so it sees a design go live up to half a second late.
 *   `until` looks in every animation frame.
 * - Four calls to the browser to mount a canvas: `mount` is one.
 *
 * And WebKit's pages are drawn by Mesa's software renderer, which starts a
 * thread a core, up to 32, to draw one small window: most of what these tests
 * took of a processor was those threads. They have one here. It changes how
 * the same pixels are drawn, and no pixel.
 *
 * Importing this registers its clean-up with the test file.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import { chromium, webkit } from "@playwright/test";

import { ENTRY, root } from "./twin-canvas-entry.mjs";

export { root };
export const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-twin-stage-"),
);

/** Builds `entry` into a page of its own before the file's tests; its address
 *  is `page.url` from then on. */
export function buildPage(name, entry) {
  const page = { url: "" };
  before(async () => {
    const { build } = await import("esbuild");
    const source = join(scratch, `${name}.jsx`);
    writeFileSync(source, entry);
    const out = await build({
      entryPoints: [source],
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      // Half the size, and each test loads it.
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
      nodePaths: [join(root, "node_modules")],
      absWorkingDir: root,
    });
    const css = readFileSync(join(root, "canvas/src/canvas.css"), "utf8");
    const file = join(scratch, `${name}.html`);
    writeFileSync(
      file,
      `<!doctype html><html><head><style>html,body{margin:0;height:100%}${css}</style></head><body><div id="app"></div><script>${out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`,
    );
    page.url = pathToFileURL(file).href;
  });
  return page;
}

let twins = null;
/** Has the page built that `Canvas.mount` draws on: a file that uses it calls
 *  this once, at its top. */
export function drawTwins() {
  twins = buildPage("twin", ENTRY);
  return twins;
}

/** `[data-page-key]` of a design, and its still copy. */
export const cardOf = (key) => `[data-page-key="${key}"]`;
export const copyOf = (key) =>
  `${cardOf(key)} [data-testid="plan-canvas-twin"]`;
/** Its still copy once it has faded in over its placeholder (#30586): its
 *  pixels are its own. */
export const settledTwin = (key) => `${copyOf(key)}:not([data-fade-in])`;
/** Its frame, shown or not. (A touch layout keeps it beside the card.) */
export const frameOf = (key) =>
  `:is(${cardOf(key)}, [data-frame-key="${key}"]) iframe`;
/** Its live frame, once it is what is shown. */
export const liveFrame = (key) =>
  `[data-testid="plan-canvas"]:has(${cardOf(key)}[data-revealed="true"]) ${frameOf(key)}`;

/**
 * Waits, in the page or a frame, until `look(arg)` answers, and gives what it
 * answered as a handle. A wait that ends without an answer says what for.
 * It looks every 20 ms: a look at each frame keeps WebKit drawing. `polling`
 * is "raf" where the very frame counts.
 */
export async function until(
  where,
  what,
  look,
  arg,
  timeout = 30_000,
  polling = 20,
) {
  try {
    return await where.waitForFunction(look, arg, { timeout, polling });
  } catch (error) {
    throw new Error(`waited ${timeout} ms for ${what}: ${error.message}`, {
      cause: error,
    });
  }
}

/** Waits until the first element `selector` finds is one a person could see. */
export const seen = (where, selector, timeout) =>
  until(
    where,
    `${selector} to be seen`,
    (query) => {
      const element = document.querySelector(query);
      if (!element) return null;
      const { width, height } = element.getBoundingClientRect();
      return width > 0 &&
        height > 0 &&
        getComputedStyle(element).visibility === "visible"
        ? element
        : null;
    },
    selector,
    timeout,
  );

/** Waits until nothing is found by `selector`. */
export const gone = (where, selector, timeout) =>
  until(
    where,
    `${selector} to go`,
    (query) => !document.querySelector(query),
    selector,
    timeout,
  );

/** The next `count` animation frames. */
export const frames = (where, count = 2) =>
  where.evaluate(async (left) => {
    for (let n = 0; n < left; n += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

/** One canvas on a page of the stage, and what a person does with it. */
export class Canvas {
  constructor(page) {
    this.page = page;
  }

  /**
   * The canvas drawn anew with `config`, with its corner at `x`, `y` and at
   * `scale`. `theme`, if given, runs on the page first.
   */
  async mount(config, { scale = 1, x = 0, y = 0, theme } = {}) {
    await this.page.goto(twins.url);
    await theme?.();
    await this.page.evaluate((given) => window.__mount(given), config);
    await this.view({ scale, x, y });
  }

  /** The same canvas with other props: what it holds stays. */
  update(config) {
    return this.page.evaluate((given) => window.__update(given), config);
  }

  /** Puts the view there, and waits until the canvas is drawn at its scale. */
  view({ scale, x, y }) {
    return this.page
      .evaluate(
        async (to) => {
          const from = performance.now();
          const next = async (what) => {
            if (performance.now() - from > 30_000)
              throw new Error(`waited 30000 ms for ${what}`);
            await new Promise((done) => requestAnimationFrame(done));
          };
          const canvas = '[data-testid="plan-canvas"]';
          while (!window.__view || !document.querySelector(canvas))
            await next("the canvas");
          window.__view.update(() => ({ fit: false, ...to }));
          while (
            !document.querySelector(`${canvas}[data-scale="${to.scale}"]`) ||
            window.__drawn?.fit !== false
          )
            await next(`the canvas at ${to.scale}`);
        },
        { scale, x, y },
      )
      .catch((error) => {
        throw new Error(error.message, { cause: error });
      });
  }

  /** A design's box on screen, or null while it has none. */
  box(key) {
    return this.boxOf(cardOf(key));
  }

  boxOf(selector) {
    return this.page.evaluate((query) => {
      const element = document.querySelector(query);
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    }, selector);
  }

  /** Waits until a design is live, and gives its frame. */
  async live(key, timeout) {
    const frame = await seen(this.page, liveFrame(key), timeout);
    return frame.asElement().contentFrame();
  }

  /** A design's frame, shown or not. */
  async frame(key) {
    const frame = await until(
      this.page,
      `a frame of ${key}`,
      (query) => document.querySelector(query),
      frameOf(key),
    );
    return frame.asElement().contentFrame();
  }

  /** Waits until a design has no frame. */
  async letGo(key, timeout) {
    const box = await until(
      this.page,
      `${key} to be let go`,
      ([card, frame]) => {
        const it = document.querySelector(card);
        if (!it || document.querySelector(frame)) return null;
        const { x, y, width, height } = it.getBoundingClientRect();
        return { x, y, width, height };
      },
      [cardOf(key), frameOf(key)],
      timeout,
      "raf",
    );
    return box.jsonValue();
  }

  /** Every design that has a frame, in the page's order. */
  framed() {
    return this.page.evaluate(() =>
      [...document.querySelectorAll("[data-page-key]")]
        .filter((each) => each.querySelector("iframe"))
        .map((each) => each.dataset.pageKey),
    );
  }

  /** What `read` gives of a design's still copy: its shadow root, and `arg`. */
  copy(key, read, arg) {
    return this.page.evaluate(
      ([query, source, given]) => {
        const root = document.querySelector(query)?.shadowRoot;
        return root ? new Function(`return (${source})`)()(root, given) : null;
      },
      [copyOf(key), String(read), arg],
    );
  }

  /** Waits until `read` answers for a design's still copy. */
  untilCopy(key, what, read, arg, timeout) {
    return until(
      this.page,
      `${key}'s copy: ${what}`,
      ([query, source, given]) => {
        const root = document.querySelector(query)?.shadowRoot;
        return root && new Function(`return (${source})`)()(root, given);
      },
      [copyOf(key), String(read), arg],
      timeout,
    );
  }

  /** Moves the pointer onto a design, there from its corner. */
  async point(key, x = 20, y = 20) {
    const box = await this.box(key);
    await this.page.mouse.move(box.x + x, box.y + y);
  }

  /** The same, and waits until it is live. Its frame. */
  async reach(key, x, y, timeout) {
    await this.point(key, x, y);
    return this.live(key, timeout);
  }

  /** Waits until what is drawn at rest of each of `keys` is its own. */
  async rested(...keys) {
    for (const key of keys) await seen(this.page, settledTwin(key));
  }

  /** Taps a design, there from its corner. (Playwright's own box: a page of a
   *  phone is drawn at a scale of its own.) */
  async tap(key, x, y, on = cardOf(key)) {
    const box = await this.page.locator(on).boundingBox();
    await this.page.touchscreen.tap(
      box.x + (x < 0 ? box.width + x : x),
      box.y + (y < 0 ? box.height + y : y),
    );
  }

  /** Watches how tall a design's box is drawn, frame by frame; the call it
   *  gives ends the watch and gives every height. */
  async heights(key) {
    await this.page.evaluate((query) => {
      window.__heights = [];
      const box = document.querySelector(query);
      const step = () => {
        window.__heights.push(box.getBoundingClientRect().height);
        window.__watch = requestAnimationFrame(step);
      };
      step();
    }, cardOf(key));
    return () =>
      this.page.evaluate(async () => {
        // One more frame, which the watch looks at first.
        await new Promise((done) => requestAnimationFrame(done));
        cancelAnimationFrame(window.__watch);
        return window.__heights;
      });
  }

  /**
   * What the designs' frames said since `from` that `pick` takes, as `pick`
   * gives it. (Every page of the stage writes down each message of the
   * bridge, with the design it came from, before the canvas hears it.)
   */
  said(pick, arg, from = 0) {
    return this.page.evaluate(
      ([source, given, start]) => {
        const take = new Function(`return (${source})`)();
        return window.__bridge
          .slice(start)
          .map((each) => take(each, given))
          .filter((each) => each !== undefined && each !== false);
      },
      [String(pick), arg, from],
    );
  }

  /** How much was said so far. */
  heard() {
    return this.page.evaluate(() => window.__bridge.length);
  }

  /** Waits until a frame says something `pick` takes, since `from`. */
  untilSaid(what, pick, arg, from = 0, timeout) {
    return until(
      this.page,
      `a frame to say ${what}`,
      ([source, given, start]) => {
        const take = new Function(`return (${source})`)();
        for (const each of window.__bridge.slice(start)) {
          const taken = take(each, given);
          if (taken) return taken;
        }
        return null;
      },
      [String(pick), arg, from],
      timeout,
    );
  }
}

const browsers = new Map();
const idle = new Map();

/** Runs in every page before its scripts: writes down what the bridges say. */
const hear = () => {
  if (window !== window.top) return;
  window.__bridge = [];
  window.addEventListener("message", ({ data, source }) => {
    const type = String(data?.type);
    if (!type.startsWith("cp-plan-")) return;
    const frame = [...document.querySelectorAll("iframe")].find(
      (each) => each.contentWindow === source,
    );
    window.__bridge.push({
      ...data,
      type: type.slice(8),
      key:
        frame?.closest("[data-page-key]")?.dataset.pageKey ??
        frame?.closest("[data-frame-key]")?.dataset.frameKey,
      title: frame?.title,
      source,
    });
  });
};

async function browserOf(engine, launch) {
  const name = `${engine.name()} ${JSON.stringify(launch)}`;
  if (!browsers.has(name))
    browsers.set(
      name,
      engine.launch({
        env: { ...process.env, LP_NUM_THREADS: "1" },
        ...launch,
      }),
    );
  return [name, await browsers.get(name)];
}

/**
 * Runs `test(canvas, page)` on a page of `engine`, `width` × `height`.
 *
 * @param options `launch` for the browser, `init` to run in the page before its
 *   scripts, and anything else for the page's context. Pages are shared between
 *   tests that give the same ones, but for those of a test that is `alone`.
 */
export async function stage(
  engine,
  { width, height, launch = {}, init, alone = false, ...context },
  test,
) {
  const [browser, opened] = await browserOf(engine, launch);
  const kind = `${browser} ${JSON.stringify(context)} ${init ?? ""}`;
  const viewport = { width, height };
  let page = alone ? undefined : idle.get(kind)?.pop();
  if (!page) {
    const own = await opened.newContext({ ...context, viewport });
    await own.addInitScript(hear);
    if (init) await own.addInitScript(init);
    page = await own.newPage();
  }
  let passed = false;
  let given;
  try {
    const size = page.viewportSize();
    if (size.width !== width || size.height !== height)
      await page.setViewportSize(viewport);
    given = await test(new Canvas(page), page);
    passed = true;
  } finally {
    if (passed && !alone) {
      // As new: no pointer over it, no route, no listener, no document.
      await page.mouse.move(-100, -100);
      page.removeAllListeners();
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.goto("about:blank");
      idle.set(kind, [...(idle.get(kind) ?? []), page]);
    } else await page.context().close();
  }
  return given;
}

/**
 * Runs `run(on, item)` for each of `items`, which know nothing of each other,
 * on two pages at a time: most of a case is waiting for its canvas. `open`
 * opens a page and is given what to do on it. A case that fails ends the test.
 */
export async function eachOnTwo(items, open, run) {
  const left = [...items];
  let failed = false;
  const work = (...on) =>
    (async () => {
      while (left.length && !failed)
        try {
          await run(...on, left.shift());
        } catch (error) {
          failed = true;
          throw error;
        }
    })();
  const done = await Promise.allSettled([open(work), open(work)]);
  const error = done.find(({ status }) => status === "rejected");
  if (error) throw error.reason;
}

/** The same for items that open what they need themselves. */
export const twoAtATime = (items, run) =>
  eachOnTwo(items, (work) => work(), run);

after(async () => {
  // Each by itself: one that never launched keeps no other open.
  const closed = await Promise.allSettled(
    [...browsers.values()].map(async (browser) => (await browser).close()),
  );
  rmSync(scratch, { recursive: true, force: true });
  const errors = closed.flatMap(({ reason }) => (reason ? [reason] : []));
  if (errors.length)
    throw new AggregateError(errors, "a browser did not launch or close");
});

/** Both engines, with the name a test says. */
export const ENGINES = [
  ["Chromium", chromium],
  ["WebKit", webkit],
];
